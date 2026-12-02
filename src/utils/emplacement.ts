import { MAX_COLONNE, MIN_COLONNE, type Panneau } from '../types/person';
import { cleanStored, normalizeText } from './normalizeText';

/**
 * RÈGLE UNIQUE des emplacements (formulaires, imports, vérification
 * d'adresse, boîtes, sauvegardes, synchronisation) :
 *  - panneau, colonne et logement : tous facultatifs et indépendants ; toutes
 *    les combinaisons sont valides, y compris les trois champs vides ;
 *  - seule une valeur RENSEIGNÉE est contrôlée : colonne de 1 à 16, panneau
 *    en chiffres ou en lettres (G, D, M…), logement libre (zéros conservés).
 * Les données déjà enregistrées ne sont jamais réinterprétées.
 * Côté serveur : contraintes équivalentes dans 0001_tri_courrier.sql.
 */

export interface EmplacementSaisi {
  panneau: Panneau | null;
  colonne: number | null;
  logement: string | null;
}

export interface Emplacement extends EmplacementSaisi {
  adresse: string;
}

export const ERREUR_COLONNE = `La colonne doit être un nombre entier compris entre ${MIN_COLONNE} et ${MAX_COLONNE} (ou rester vide).`;
export const ERREUR_PANNEAU = 'Le panneau doit être un nombre (1, 2…) ou des lettres (G, D, M…).';

/** Colonne : entier compris entre 1 et 16. `null` si invalide (ou vide). */
export function parseColonne(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return n >= MIN_COLONNE && n <= MAX_COLONNE ? n : null;
}

/** Forme unique d'un panneau, sans interprétation : entier >= 1 ou 1 à 10 lettres majuscules. */
function formePanneau(texte: string): Panneau | null {
  if (/^0*[1-9]\d{0,9}$/.test(texte)) return Number(texte);
  return /^[A-Za-z]{1,10}$/.test(texte) ? texte.toUpperCase() : null;
}

const PANNEAUX_NOMMES: Record<string, string> = { GAUCHE: 'G', DROITE: 'D', MILIEU: 'M' };

/** Panneau SAISI ou importé : facultatif ; Gauche, Droite, Milieu -> G, D, M. */
export function parsePanneau(raw: string): { ok: boolean; value: Panneau | null } {
  const texte = raw.trim();
  if (texte === '') return { ok: true, value: null };
  const forme = formePanneau(texte);
  return { ok: forme !== null, value: typeof forme === 'string' ? (PANNEAUX_NOMMES[forme] ?? forme) : forme };
}

/**
 * Numéro de logement : texte court FACULTATIF (ex. "314", "12", "A12", "12B").
 * Espaces superflus normalisés. `null` si vide.
 */
export function parseLogement(raw: string): string | null {
  const trimmed = cleanStored(raw ?? '');
  return trimmed === '' ? null : trimmed;
}

/** Panneau déjà enregistré ou reçu : forme unique (« 2 » et 2 sont identiques) ; jamais effacé. */
export function normaliserPanneau(v: unknown): Panneau | null {
  if (v === null || v === undefined || v === '') return null;
  return formePanneau(String(v).trim()) ?? (v as Panneau);
}

/** Valeur acceptable dans une sauvegarde (`null` compris). */
export function estPanneauValide(v: unknown): boolean {
  return v === null || ((typeof v === 'number' || typeof v === 'string') && formePanneau(String(v)) === v);
}

export function validerEmplacement(saisie: { colonne: string; panneau: string; logement: string }): {
  erreurs: { colonne?: string; panneau?: string };
  valeur: EmplacementSaisi;
} {
  const colonne = parseColonne(saisie.colonne);
  const panneau = parsePanneau(saisie.panneau);
  return {
    erreurs: {
      ...(colonne === null && saisie.colonne.trim() !== '' ? { colonne: ERREUR_COLONNE } : {}),
      ...(panneau.ok ? {} : { panneau: ERREUR_PANNEAU }),
    },
    valeur: { colonne, panneau: panneau.value, logement: parseLogement(saisie.logement) },
  };
}

/** Aucune des trois informations n'est renseignée. */
export function emplacementVide(e: EmplacementSaisi): boolean {
  return (e.panneau ?? null) === null && (e.colonne ?? null) === null && !e.logement?.trim();
}

type ChampsTexte = { colonne: string; panneau: string; logement: string };

/** Un élément sans champ désigné : `null` si sa destination est ambiguë (jamais devinée). */
function interpreterElement(element: string): [keyof ChampsTexte, string] | null {
  const nomme = /^(panneau|colonne|col\.?|logement|log\.?|appartement|appt?\.?)(?![a-zà-ÿ])\s*(?:n°|:)?\s*(\S.*)$/i.exec(element);
  if (nomme) {
    const libelle = nomme[1].toLowerCase();
    const valeur = nomme[2].trim();
    if (libelle === 'panneau') return parsePanneau(valeur).ok ? ['panneau', valeur] : null;
    if (libelle.startsWith('col')) return parseColonne(valeur) !== null ? ['colonne', valeur] : null;
    return ['logement', valeur];
  }
  if (/^(g|d|m|gauche|droite|milieu)$/i.test(element)) return ['panneau', element];
  // Référence alphanumérique (G214, A12, 12B) : logement, jamais découpée.
  if (/^(?=.*\d)(?=.*[a-z])[a-z\d]{2,20}$/i.test(element)) return ['logement', element];
  return null;
}

/**
 * Colonne d'import « emplacement » (texte sans champ désigné). Les champs
 * explicites sont prioritaires ; ce qui est ambigu ou en désaccord avec eux
 * n'est ni deviné ni perdu : rendu dans `reste`.
 */
export function repartirEmplacement(libre: string, explicites: ChampsTexte): { champs: ChampsTexte; reste: string } {
  const champs = { ...explicites };
  const reste: string[] = [];
  for (const element of libre.split(/[,;/|·\n]+/).map(cleanStored).filter(Boolean)) {
    const lu = interpreterElement(element);
    if (lu && champs[lu[0]].trim() === '') champs[lu[0]] = lu[1];
    else if (!lu || normalizeText(champs[lu[0]]) !== normalizeText(lu[1])) reste.push(element);
  }
  return { champs, reste: reste.join(', ') };
}

/** Même emplacement physique (adresse, panneau, colonne, logement). */
export function memeEmplacement(a: Emplacement, b: Emplacement): boolean {
  return (
    normalizeText(a.adresse) === normalizeText(b.adresse) &&
    (a.panneau ?? null) === (b.panneau ?? null) &&
    (a.colonne ?? null) === (b.colonne ?? null) &&
    normalizeText(a.logement) === normalizeText(b.logement)
  );
}
