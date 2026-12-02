import Papa from 'papaparse';
import type { Person, PersonInput } from '../types/person';
import type { Rue } from '../types/rue';
import type { Tournee } from '../types/tournee';
import { getPersons } from '../db/database';
import { normalizeText } from '../utils/normalizeText';
import { cleDoublon } from '../utils/doublons';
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

/** Format JSON d'export d'UNE tournée (V2). */
export const FORMAT_JSON_TOURNEE = 'tri-courrier-tournee';
export const VERSION_JSON_TOURNEE = 2;
/** Fichier de récupération d'une sauvegarde de migration (voir backupStore). */
const FORMAT_SAUVEGARDE_MIGRATION = 'tri-courrier-sauvegarde-migration';
/** Sauvegarde complète : jamais importée ici (voir « Restaurer »). */
const FORMAT_SAUVEGARDE_COMPLETE = 'tri-courrier-sauvegarde-complete';

/** Garde-fous contre un fichier anormal (le téléphone doit rester réactif). */
export const TAILLE_MAX_IMPORT = 10 * 1024 * 1024;
export const LIGNES_MAX_IMPORT = 20000;

const FIELDS = [
  'nom',
  'prenom',
  'adresse',
  'colonne',
  'panneau',
  'logement',
  'emplacement',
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
    /** Colonne facultative : emplacement sans champ désigné. */
    emplacement?: string;
    reexpedition: string;
    reexpeditionDebut: string;
    reexpeditionFin: string;
    remarque: string;
  };
  value?: PersonInput;
}

export type TypeFichierImport = 'csv' | 'xlsx' | 'json-v1' | 'json-tournee' | 'json-sauvegarde-migration';

export interface ImportPreview {
  /** Nature du fichier lu (CSV, ancien JSON, export de tournée…). */
  type: TypeFichierImport;
  rows: ImportRow[];
  total: number;
  validCount: number;
  invalidCount: number;
  duplicateCount: number;
  toImport: PersonInput[];
  /** Rues fournies par un export JSON (y compris sans destinataire). */
  ruesSupplementaires: string[];
}

/** Ligne d'import, sous forme de cellules texte (CSV ou JSON converti). */
interface LigneBrute {
  display: ImportRow['display'];
  /** Erreurs de forme (JSON : type de valeur inattendu, entrée illisible). */
  erreursForme: string[];
  /** Numéro de ligne réel dans la feuille Excel (lignes vides ignorées). */
  ligneSource?: number;
}

/** Fichier lu et vérifié, indépendant de la tournée de destination. */
export interface FichierImport {
  type: TypeFichierImport;
  lignes: LigneBrute[];
  ruesSupplementaires: string[];
  /** Nom de la tournée d'origine (export JSON de tournée), pour information. */
  tourneeOrigine: string | null;
}

/** Fichier refusé avant tout aperçu (message pour l'utilisateur). */
export class ErreurFichierImport extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ErreurFichierImport';
  }
}

function mapHeader(h: string): string {
  return normalizeText(h).replace(/\s+/g, '');
}

const VIDE: ImportRow['display'] = {
  nom: '',
  prenom: '',
  adresse: '',
  colonne: '',
  panneau: '',
  logement: '',
  reexpedition: '',
  reexpeditionDebut: '',
  reexpeditionFin: '',
  remarque: '',
};

function lignesCSV(text: string): LigneBrute[] {
  const parsed = Papa.parse<Record<string, string>>(text, {
    header: true,
    skipEmptyLines: 'greedy',
    transformHeader: mapHeader,
  });
  return parsed.data.map((record) => {
    const get = (f: CsvField): string => (record[f] ?? '').toString();
    // En-têtes saisis à la main (« Réexpédition début ») : `mapHeader` les
    // normalise sans espaces ni accents -> `reexpeditiondebut`.
    const getAlias = (f: CsvField, alias: string): string =>
      (record[f] ?? record[alias] ?? '').toString();
    return {
      display: {
        nom: get('nom'),
        prenom: get('prenom'),
        adresse: get('adresse'),
        colonne: get('colonne'),
        panneau: get('panneau'),
        logement: get('logement'),
        emplacement: get('emplacement') || undefined,
        // Colonne absente d'un ancien CSV : chaîne vide -> `false` / `null`.
        reexpedition: get('reexpedition'),
        reexpeditionDebut: getAlias('reexpedition_debut', 'reexpeditiondebut'),
        reexpeditionFin: getAlias('reexpedition_fin', 'reexpeditionfin'),
        remarque: get('remarque'),
      },
      erreursForme: [],
    };
  });
}

/**
 * Convertit une entrée JSON (export V1, export de tournée V2, sauvegarde de
 * migration) en cellules texte, pour passer par EXACTEMENT la même
 * validation que le CSV. Un type de valeur inattendu est une erreur.
 */
function ligneJSON(entree: unknown): LigneBrute {
  if (entree === null || typeof entree !== 'object' || Array.isArray(entree)) {
    return { display: { ...VIDE }, erreursForme: ['Entrée illisible (objet attendu).'] };
  }
  const o = entree as Record<string, unknown>;
  const erreursForme: string[] = [];
  const texte = (cle: string, libelle: string): string => {
    const v = o[cle];
    if (v === null || v === undefined) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    erreursForme.push(`${libelle} : valeur inattendue.`);
    return '';
  };
  const v = o.reexpedition;
  let reexpedition = '';
  if (v === true) reexpedition = 'oui';
  else if (typeof v === 'string') reexpedition = v;
  else if (v !== false && v !== null && v !== undefined) erreursForme.push('Réexpédition : valeur inattendue.');
  return {
    display: {
      nom: texte('nom', 'Nom'),
      prenom: texte('prenom', 'Prénom'),
      adresse: texte('adresse', 'Adresse'),
      colonne: texte('colonne', 'Colonne'),
      panneau: texte('panneau', 'Panneau'),
      logement: texte('logement', 'Logement'),
      emplacement: texte('emplacement', 'Emplacement') || undefined,
      reexpedition,
      reexpeditionDebut: texte('reexpeditionDebut', 'Début de réexpédition'),
      reexpeditionFin: texte('reexpeditionFin', 'Fin de réexpédition'),
      remarque: texte('remarque', 'Remarque'),
    },
    erreursForme,
  };
}

/** Cellule Excel -> texte, pour la MÊME validation que le CSV. */
function texteCellule(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) {
    // Excel stocke une date civile : lue en UTC, sans décalage de jour.
    if (Number.isNaN(v.getTime())) return '';
    const p = (n: number) => String(n).padStart(2, '0');
    return `${v.getUTCFullYear()}-${p(v.getUTCMonth() + 1)}-${p(v.getUTCDate())}`;
  }
  if (typeof v === 'boolean') return v ? 'oui' : '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  return String(v);
}

/**
 * Logement saisi comme nombre mais AFFICHÉ avec des zéros (format « 0000 ») :
 * la valeur affichée (« 0014 ») est rétablie.
 */
async function retablirZerosInitiaux(donnees: ArrayBuffer, tableau: unknown[][], colonne: number): Promise<void> {
  if (colonne < 0 || !tableau.slice(1).some((l) => typeof l[colonne] === 'number')) return;
  const { default: ExcelJS } = await import('exceljs');
  const classeur = new ExcelJS.Workbook();
  try {
    await classeur.xlsx.load(donnees);
  } catch {
    return; // Mise en forme illisible : les valeurs lues restent importables.
  }
  const feuille = classeur.worksheets[0];
  tableau.forEach((ligne, i) => {
    const v = ligne[colonne];
    const cellule = feuille?.getCell(i + 1, colonne + 1);
    const valeur = cellule?.result ?? cellule?.value;
    if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && valeur === v && /^0{2,}$/.test(cellule?.numFmt ?? '')) {
      ligne[colonne] = String(v).padStart(cellule!.numFmt.length, '0');
    }
  });
}

/**
 * Lignes d'un classeur .xlsx (première feuille, première ligne = en-têtes,
 * mêmes noms de colonnes que le CSV). Bibliothèque chargée à la demande.
 */
async function lignesXLSX(donnees: ArrayBuffer): Promise<LigneBrute[]> {
  const { default: readXlsxFile } = await import('read-excel-file');
  let tableau: unknown[][];
  try {
    tableau = (await readXlsxFile(donnees)) as unknown[][];
  } catch {
    throw new ErreurFichierImport('Le fichier Excel est illisible (format .xlsx attendu).');
  }
  if (tableau.length === 0) return [];
  const entetes = tableau[0].map((h) => mapHeader(texteCellule(h)));
  await retablirZerosInitiaux(donnees, tableau, entetes.indexOf('logement'));
  return tableau
    .map((ligne, i) => ({ ligne, numero: i + 1 }))
    .slice(1)
    .filter(({ ligne }) => ligne.some((c) => texteCellule(c).trim() !== ''))
    .map(({ ligne, numero }) => {
      const record: Record<string, string> = {};
      entetes.forEach((h, i) => {
        if (h) record[h] = texteCellule(ligne[i]);
      });
      const get = (f: string, alias?: string) => record[f] ?? (alias ? record[alias] : undefined) ?? '';
      return {
        display: {
          nom: get('nom'),
          prenom: get('prenom'),
          adresse: get('adresse'),
          colonne: get('colonne'),
          panneau: get('panneau'),
          logement: get('logement'),
          emplacement: get('emplacement') || undefined,
          reexpedition: get('reexpedition'),
          reexpeditionDebut: get('reexpedition_debut', 'reexpeditiondebut'),
          reexpeditionFin: get('reexpedition_fin', 'reexpeditionfin'),
          remarque: get('remarque'),
        },
        erreursForme: [],
        ligneSource: numero,
      };
    });
}

function nomsDeRues(rues: unknown): string[] {
  if (!Array.isArray(rues)) return [];
  return rues
    .map((r) => (r && typeof r === 'object' ? (r as Record<string, unknown>).nom : null))
    .filter((n): n is string => typeof n === 'string' && n.trim() !== '');
}

/**
 * Lit et vérifie un fichier d'import (CSV ou JSON), SANS rien écrire et
 * indépendamment de la destination. Lève `ErreurFichierImport` si le
 * fichier est inutilisable (illisible, format inconnu, trop volumineux…).
 */
export async function lireFichierImport(file: File): Promise<FichierImport> {
  if (file.size > TAILLE_MAX_IMPORT) {
    throw new ErreurFichierImport('Fichier trop volumineux (10 Mo maximum).');
  }
  if (/\.xlsx$/i.test(file.name)) {
    const lignes = await lignesXLSX(await file.arrayBuffer());
    if (lignes.length > LIGNES_MAX_IMPORT) {
      throw new ErreurFichierImport(`Trop de lignes (${LIGNES_MAX_IMPORT} maximum).`);
    }
    return { type: 'xlsx', lignes, ruesSupplementaires: [], tourneeOrigine: null };
  }
  if (/\.xls$/i.test(file.name)) {
    throw new ErreurFichierImport('Ancien format Excel (.xls) : enregistrez le fichier au format .xlsx.');
  }
  const text = await file.text();
  const debut = text.trimStart();
  const estJSON = /\.json$/i.test(file.name) || debut.startsWith('{') || debut.startsWith('[');

  let fichier: FichierImport;
  if (!estJSON) {
    fichier = { type: 'csv', lignes: lignesCSV(text), ruesSupplementaires: [], tourneeOrigine: null };
  } else {
    let donnees: unknown;
    try {
      donnees = JSON.parse(text);
    } catch {
      throw new ErreurFichierImport('Le fichier JSON est illisible ou incomplet.');
    }
    if (Array.isArray(donnees)) {
      // Export JSON V1 (simple tableau de destinataires).
      fichier = { type: 'json-v1', lignes: donnees.map(ligneJSON), ruesSupplementaires: [], tourneeOrigine: null };
    } else if (donnees && typeof donnees === 'object') {
      const o = donnees as Record<string, unknown>;
      if (o.format === FORMAT_SAUVEGARDE_COMPLETE) {
        throw new ErreurFichierImport(
          'Ce fichier est une sauvegarde complète : utilisez « Restaurer une sauvegarde » dans SAUVEGARDE ET RESTAURATION.',
        );
      }
      if (o.format === FORMAT_JSON_TOURNEE) {
        if (o.version !== VERSION_JSON_TOURNEE) {
          throw new ErreurFichierImport('Version de fichier de tournée non prise en charge.');
        }
        if (!Array.isArray(o.destinataires)) {
          throw new ErreurFichierImport('Fichier de tournée incomplet (destinataires manquants).');
        }
        const t = o.tournee as Record<string, unknown> | undefined;
        fichier = {
          type: 'json-tournee',
          lignes: o.destinataires.map(ligneJSON),
          ruesSupplementaires: nomsDeRues(o.rues),
          tourneeOrigine: typeof t?.nom === 'string' ? t.nom : null,
        };
      } else if (o.format === FORMAT_SAUVEGARDE_MIGRATION) {
        if (!Array.isArray(o.destinataires)) {
          throw new ErreurFichierImport('Fichier de sauvegarde incomplet (destinataires manquants).');
        }
        fichier = {
          type: 'json-sauvegarde-migration',
          lignes: o.destinataires.map(ligneJSON),
          ruesSupplementaires: nomsDeRues(o.rues),
          tourneeOrigine: null,
        };
      } else {
        throw new ErreurFichierImport('Format de fichier JSON non reconnu.');
      }
    } else {
      throw new ErreurFichierImport('Format de fichier JSON non reconnu.');
    }
  }
  if (fichier.lignes.length > LIGNES_MAX_IMPORT) {
    throw new ErreurFichierImport(`Trop de lignes (${LIGNES_MAX_IMPORT} maximum).`);
  }
  return fichier;
}

/**
 * Aperçu d'import pour une DESTINATION : `existants` = destinataires de la
 * tournée de destination UNIQUEMENT (vide pour une nouvelle tournée). Les
 * doublons sont recherchés dans cette tournée et au sein du fichier. Pur :
 * rien n'est lu ni écrit.
 */
export function construireApercu(fichier: FichierImport, existants: Person[]): ImportPreview {
  return apercuFichier(fichier, new Set(existants.map((p) => cleDoublon(p.nom, p.prenom, p.adresse))));
}

export interface ApercuGlobal {
  /** Aperçu de chaque fichier, dans l'ordre reçu. */
  parFichier: ImportPreview[];
  total: number;
  validCount: number;
  invalidCount: number;
  duplicateCount: number;
  nbAdresses: number;
  toImport: PersonInput[];
  ruesSupplementaires: string[];
}

/**
 * Aperçu d'un import de PLUSIEURS fichiers vers une même destination : mêmes
 * règles que pour un seul, les doublons étant aussi recherchés d'un fichier à
 * l'autre (le premier rencontré est gardé). L'emplacement n'intervient jamais.
 */
export function construireApercuGlobal(fichiers: FichierImport[], existants: Person[]): ApercuGlobal {
  const vus = new Set(existants.map((p) => cleDoublon(p.nom, p.prenom, p.adresse)));
  const parFichier = fichiers.map((f) => apercuFichier(f, vus));
  const somme = (c: 'total' | 'validCount' | 'invalidCount' | 'duplicateCount') =>
    parFichier.reduce((n, a) => n + a[c], 0);
  const adresses = new Set(parFichier.flatMap((a) => a.rows.map((r) => normalizeText(r.display.adresse))));
  adresses.delete('');
  return {
    parFichier,
    total: somme('total'),
    validCount: somme('validCount'),
    invalidCount: somme('invalidCount'),
    duplicateCount: somme('duplicateCount'),
    nbAdresses: adresses.size,
    toImport: parFichier.flatMap((a) => a.toImport),
    ruesSupplementaires: parFichier.flatMap((a) => a.ruesSupplementaires),
  };
}

/** `seen` : clés déjà présentes (destination, fichiers précédents), complété au passage. */
function apercuFichier(fichier: FichierImport, seen: Set<string>): ImportPreview {
  const rows: ImportRow[] = [];
  const toImport: PersonInput[] = [];

  fichier.lignes.forEach(({ display, erreursForme, ligneSource }, index) => {
    // Excel : ligne réelle de la feuille. CSV : +1 en-tête, +1 pour un index humain. JSON : numéro d’entrée.
    const line = ligneSource ?? (fichier.type === 'csv' ? index + 2 : index + 1);
    const result = validatePerson({
      nom: display.nom,
      prenom: display.prenom,
      adresse: display.adresse,
      colonne: display.colonne,
      panneau: display.panneau,
      logement: display.logement,
      emplacement: display.emplacement,
      reexpedition: display.reexpedition,
      reexpeditionDebut: display.reexpeditionDebut,
      reexpeditionFin: display.reexpeditionFin,
      remarque: display.remarque,
    });
    const errors = [...erreursForme, ...Object.values(result.errors)];
    if (errors.length > 0 || !result.valid || !result.value) {
      rows.push({ line, status: 'invalid', errors, display });
      return;
    }
    // `numeroRue` / `rueId` restent à `null` : leur résolution (rues de la
    // tournée de destination) se fait uniquement à la confirmation.
    const key = cleDoublon(result.value.nom, result.value.prenom, result.value.adresse);
    if (seen.has(key)) {
      rows.push({ line, status: 'duplicate', errors: [], display, value: result.value });
      return;
    }
    seen.add(key);
    toImport.push(result.value);
    rows.push({ line, status: 'valid', errors: [], display, value: result.value });
  });

  return {
    type: fichier.type,
    rows,
    total: rows.length,
    validCount: rows.filter((r) => r.status === 'valid').length,
    invalidCount: rows.filter((r) => r.status === 'invalid').length,
    duplicateCount: rows.filter((r) => r.status === 'duplicate').length,
    toImport,
    ruesSupplementaires: fichier.ruesSupplementaires,
  };
}

/**
 * Parse un fichier et construit l'aperçu d'import (sans rien écrire).
 * Les doublons sont recherchés UNIQUEMENT dans la tournée `tourneeId`.
 */
export async function buildImportPreview(file: File, tourneeId: string): Promise<ImportPreview> {
  return construireApercu(await lireFichierImport(file), await getPersons(tourneeId));
}

/**
 * Export JSON COMPLET d'une tournée (format V2) : la tournée, TOUTES ses
 * rues (y compris sans destinataire) et tous ses destinataires, identifiants
 * et relations compris. Réimportable via IMPORTER (ajout dans la tournée de
 * destination choisie).
 */
export function tourneeToJSON(tournee: Tournee, rues: Rue[], persons: Person[], date = new Date()): string {
  return JSON.stringify(
    {
      format: FORMAT_JSON_TOURNEE,
      version: VERSION_JSON_TOURNEE,
      exporteLe: date.toISOString(),
      tournee: { id: tournee.id, nom: tournee.nom, creeLe: tournee.creeLe },
      rues: rues.map((r) => ({ id: r.id, nom: r.nom })),
      destinataires: persons.map((p) => ({
        id: p.id,
        nom: p.nom,
        prenom: p.prenom,
        adresse: p.adresse,
        numeroRue: p.numeroRue,
        rueId: p.rueId,
        colonne: p.colonne,
        panneau: p.panneau,
        logement: p.logement,
        reexpedition: p.reexpedition,
        reexpeditionDebut: normalizeStoredCivilDate(p.reexpeditionDebut),
        reexpeditionFin: normalizeStoredCivilDate(p.reexpeditionFin),
        remarque: p.remarque,
      })),
    },
    null,
    2,
  );
}

/** Nom de tournée utilisable dans un nom de fichier (`Tournée 21` -> `tournee-21`). */
export function slugTournee(nom: string): string {
  const slug = normalizeText(nom)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug === '' ? 'tournee' : slug.slice(0, 40);
}

/** `tri-courrier_<tournée>_<AAAA-MM-JJ_HHMM>.<ext>` (date locale). */
export function nomFichierExport(nomTournee: string, ext: string, date = new Date()): string {
  return `tri-courrier_${slugTournee(nomTournee)}_${horodatage(date)}.${ext}`;
}

export function horodatage(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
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
