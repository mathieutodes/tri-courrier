import Papa from 'papaparse';
import type { Person, PersonInput } from '../types/person';
import { getPersons } from '../db/database';
import { normalizeText } from '../utils/normalizeText';
import { parseColonne, parsePanneau, validatePerson } from '../utils/validation';
import { formatCivilDateFr, normalizeStoredCivilDate } from '../utils/reexpedition';

/**
 * Nouveau format exporté. L'import reste compatible avec l'ancien ordre
 * (`nom,prenom,adresse,colonne,panneau`) et tout ordre de colonnes : le CSV
 * est lu par NOM d'en-tête (Papa.parse `header: true`), jamais par position.
 * Un ancien fichier sans colonne `logement`/`reexpedition`/`remarque` importe
 * donc exactement comme avant, avec `logement = null` / `reexpedition = false`
 * / `remarque = null`. Papa.parse gère nativement l'échappement CSV standard
 * (virgules, guillemets, retours à la ligne DANS une cellule) : aucun parsing
 * naïf par `split(',')` n'est utilisé, y compris pour `remarque` qui peut
 * contenir ces trois cas.
 *
 * V2 : colonnes `reexpedition_debut` / `reexpedition_fin`, exportées au
 * format français JJ/MM/AAAA. À l'import, JJ/MM/AAAA et AAAA-MM-JJ sont
 * acceptés ; un CSV sans ces colonnes importe comme avant (aucune période).
 * Une ancienne version de l'app ignore simplement ces colonnes inconnues.
 */
export const CSV_HEADER =
  'nom,prenom,adresse,panneau,colonne,logement,reexpedition,reexpedition_debut,reexpedition_fin,remarque';

const FIELDS = [
  'nom',
  'prenom',
  'adresse',
  'colonne',
  'panneau',
  'logement',
  'reexpedition',
  'reexpedition_debut',
  'reexpedition_fin',
  'remarque',
] as const;
type CsvField = (typeof FIELDS)[number];

export type ImportStatus = 'valid' | 'invalid' | 'duplicate';

export interface ImportRow {
  line: number;
  status: ImportStatus;
  errors: string[];
  display: {
    nom: string;
    prenom: string;
    adresse: string;
    colonne: string;
    panneau: string;
    logement: string;
    reexpedition: string;
    reexpeditionDebut: string;
    reexpeditionFin: string;
    remarque: string;
  };
  value?: PersonInput;
}

export interface ImportPreview {
  rows: ImportRow[];
  total: number;
  validCount: number;
  invalidCount: number;
  duplicateCount: number;
  toImport: PersonInput[];
}

function dupKey(nom: string, prenom: string | null, adresse: string): string {
  return [normalizeText(nom), normalizeText(prenom), normalizeText(adresse)].join('|');
}

function mapHeader(h: string): string {
  return normalizeText(h).replace(/\s+/g, '');
}

/**
 * Parse un fichier CSV et construit l'aperçu d'import (sans rien écrire).
 * Les doublons sont recherchés UNIQUEMENT dans la tournée `tourneeId`.
 */
export async function buildImportPreview(file: File, tourneeId: string): Promise<ImportPreview> {
  const text = await file.text();
  const parsed = Papa.parse<Record<string, string>>(text, {
    header: true,
    skipEmptyLines: 'greedy',
    transformHeader: mapHeader,
  });

  const existing = await getPersons(tourneeId);
  const seen = new Set<string>(existing.map((p) => dupKey(p.nom, p.prenom, p.adresse)));

  const rows: ImportRow[] = [];
  const toImport: PersonInput[] = [];

  parsed.data.forEach((record, index) => {
    const get = (f: CsvField): string => (record[f] ?? '').toString();
    // En-têtes saisis à la main (« Réexpédition début ») : `mapHeader` les
    // normalise sans espaces ni accents -> `reexpeditiondebut`.
    const getAlias = (f: CsvField, alias: string): string =>
      (record[f] ?? record[alias] ?? '').toString();
    const display = {
      nom: get('nom'),
      prenom: get('prenom'),
      adresse: get('adresse'),
      colonne: get('colonne'),
      panneau: get('panneau'),
      logement: get('logement'),
      // Colonne absente d'un ancien CSV : `record['reexpedition']` vaut alors
      // `undefined`, et `get()` le convertit en chaîne vide -> `false` via
      // `parseReexpedition` (voir validatePerson ci-dessous). Même principe
      // pour `remarque` -> `null` via `parseRemarque`.
      reexpedition: get('reexpedition'),
      reexpeditionDebut: getAlias('reexpedition_debut', 'reexpeditiondebut'),
      reexpeditionFin: getAlias('reexpedition_fin', 'reexpeditionfin'),
      remarque: get('remarque'),
    };

    const result = validatePerson({
      nom: display.nom,
      prenom: display.prenom,
      adresse: display.adresse,
      colonne: display.colonne,
      panneau: display.panneau,
      logement: display.logement,
      reexpedition: display.reexpedition,
      reexpeditionDebut: display.reexpeditionDebut,
      reexpeditionFin: display.reexpeditionFin,
      remarque: display.remarque,
    });

    const line = index + 2; // +1 en-tête, +1 pour un index humain

    if (!result.valid || !result.value) {
      rows.push({
        line,
        status: 'invalid',
        errors: Object.values(result.errors),
        display,
      });
      return;
    }

    // `numeroRue` / `rueId` restent à `null` à ce stade (l'aperçu ne doit rien
    // écrire). Leur résolution — réutilisation d'une rue existante ou création
    // des rues manquantes — se fait uniquement à la confirmation de l'import,
    // dans `bulkAddPersonsResolvingRues` (voir src/db/database.ts).
    const key = dupKey(result.value.nom, result.value.prenom, result.value.adresse);
    if (seen.has(key)) {
      rows.push({ line, status: 'duplicate', errors: [], display, value: result.value });
      return;
    }

    seen.add(key);
    toImport.push(result.value);
    rows.push({ line, status: 'valid', errors: [], display, value: result.value });
  });

  return {
    rows,
    total: rows.length,
    validCount: rows.filter((r) => r.status === 'valid').length,
    invalidCount: rows.filter((r) => r.status === 'invalid').length,
    duplicateCount: rows.filter((r) => r.status === 'duplicate').length,
    toImport,
  };
}

// Réexport pratique pour d'éventuels usages externes.
export { parseColonne, parsePanneau };

function csvCell(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return '"' + value.replace(/"/g, '""') + '"';
  }
  return value;
}

export function personsToCSV(persons: Person[]): string {
  const lines = [CSV_HEADER];
  for (const p of persons) {
    lines.push(
      [
        csvCell(p.nom),
        csvCell(p.prenom ?? ''),
        csvCell(p.adresse),
        p.panneau === null ? '' : String(p.panneau),
        p.colonne === null ? '' : String(p.colonne),
        csvCell(p.logement ?? ''),
        p.reexpedition ? 'oui' : '',
        formatCivilDateFr(p.reexpeditionDebut),
        formatCivilDateFr(p.reexpeditionFin),
        csvCell(p.remarque ?? ''),
      ].join(','),
    );
  }
  return lines.join('\r\n') + '\r\n';
}

export function personsToJSON(persons: Person[]): string {
  const clean = persons.map((p) => ({
    id: p.id,
    nom: p.nom,
    prenom: p.prenom,
    adresse: p.adresse,
    colonne: p.colonne,
    panneau: p.panneau,
    logement: p.logement,
    reexpedition: p.reexpedition,
    // V2 : ISO AAAA-MM-JJ (format machine, identique à une colonne Postgres
    // `date`), `null` si aucune période.
    reexpeditionDebut: normalizeStoredCivilDate(p.reexpeditionDebut),
    reexpeditionFin: normalizeStoredCivilDate(p.reexpeditionFin),
    remarque: p.remarque,
  }));
  return JSON.stringify(clean, null, 2);
}

/** Télécharge un contenu texte directement sur l'appareil (aucun serveur). */
export function downloadFile(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime + ';charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function timestampedName(prefix: string, ext: string): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
  return `${prefix}_${stamp}.${ext}`;
}
