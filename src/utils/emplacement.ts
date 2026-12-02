import { MAX_COLONNE, MIN_COLONNE, type Panneau } from '../types/person';
import { cleanStored, normalizeText } from './normalizeText';

/**
 * RÈGLE UNIQUE des emplacements (formulaires, imports, vérification
 * d'adresse, boîtes, sauvegardes, synchronisation) :
 *  - colonne : obligatoire, de 1 à 16 ;
 *  - panneau : facultatif, numérique ou alphabétique (G, D, M…) ;
 *  - logement : facultatif, indépendamment du panneau.
 * Les données DÉJÀ enregistrées sans colonne restent lisibles, synchronisées
 * et restaurables : la colonne n'est exigée que pour un emplacement saisi.
 * Côté serveur : contraintes `panneau` de 0001_tri_courrier.sql.
 */

export interface EmplacementSaisi {
  panneau: Panneau | null;
  colonne: number | null;
  logement: string | null;
}

export interface Emplacement extends EmplacementSaisi {
  adresse: string;
}

export const ERREUR_COLONNE = `La colonne est obligatoire : un nombre entier compris entre ${MIN_COLONNE} et ${MAX_COLONNE}.`;
export const ERREUR_PANNEAU = 'Le panneau doit être un nombre (1, 2…) ou des lettres (G, D, M…).';

/** Colonne : entier compris entre 1 et 16. `null` si invalide (ou vide). */
export function parseColonne(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return n >= MIN_COLONNE && n <= MAX_COLONNE ? n : null;
}

/** Panneau : facultatif ; entier >= 1, ou 1 à 10 lettres (mises en majuscules). */
export function parsePanneau(raw: string): { ok: boolean; value: Panneau | null } {
  const texte = raw.trim();
  if (texte === '') return { ok: true, value: null };
  if (/^0*[1-9]\d{0,9}$/.test(texte)) return { ok: true, value: Number(texte) };
  if (/^[A-Za-z]{1,10}$/.test(texte)) return { ok: true, value: texte.toUpperCase() };
  return { ok: false, value: null };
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
  const { ok, value } = parsePanneau(String(v));
  return ok ? value : (v as Panneau);
}

/** Valeur acceptable dans une sauvegarde (`null` compris). */
export function estPanneauValide(v: unknown): boolean {
  return v === null || ((typeof v === 'number' || typeof v === 'string') && normaliserPanneau(v) === v && parsePanneau(String(v)).ok);
}

export function validerEmplacement(saisie: { colonne: string; panneau: string; logement: string }): {
  erreurs: { colonne?: string; panneau?: string };
  valeur: EmplacementSaisi;
} {
  const colonne = parseColonne(saisie.colonne);
  const panneau = parsePanneau(saisie.panneau);
  return {
    erreurs: {
      ...(colonne === null ? { colonne: ERREUR_COLONNE } : {}),
      ...(panneau.ok ? {} : { panneau: ERREUR_PANNEAU }),
    },
    valeur: { colonne, panneau: panneau.value, logement: parseLogement(saisie.logement) },
  };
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
