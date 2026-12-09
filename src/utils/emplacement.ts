import { MAX_COLONNE, MIN_COLONNE, type Panneau } from '../types/person';
import { cleanStored, normalizeText } from './normalizeText';

/**
 * RÈGLE UNIQUE des emplacements (formulaires, imports, vérification
 * d'adresse, boîtes, sauvegardes, synchronisation) :
 *  - panneau, colonne et logement : tous facultatifs et indépendants ; toutes
 *    les combinaisons sont valides, y compris les trois champs vides ;
 *  - seule une valeur RENSEIGNÉE est contrôlée : colonne de 1 à 16 ; panneau
 *    et logement en TEXTE LIBRE (1, G, G1, Gauche, « Côté cour »…), conservés
 *    tels quels (seuls les espaces superflus sont retirés) ; protections
 *    techniques uniquement : longueur maximale, pas de caractère de contrôle.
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
export const MAX_PANNEAU = 50;
export const ERREUR_PANNEAU = `Le panneau ne peut pas dépasser ${MAX_PANNEAU} caractères.`;

/** Colonne : entier compris entre 1 et 16. `null` si invalide (ou vide). */
export function parseColonne(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return n >= MIN_COLONNE && n <= MAX_COLONNE ? n : null;
}

// eslint-disable-next-line no-control-regex
const CONTROLE = /[\u0000-\u001f\u007f]/;

/**
 * Forme unique d'un panneau, SANS interprétation : un entier écrit sans zéro
 * initial (« 2 ») est le nombre 2 (compatibilité avec les anciennes données
 * numériques) ; tout autre texte est conservé tel quel (« 02 », « G1 »,
 * « Gauche »). `null` si techniquement inacceptable.
 */
function formePanneau(texte: string): Panneau | null {
  if (texte === '' || texte.length > MAX_PANNEAU || CONTROLE.test(texte)) return null;
  return /^[1-9]\d{0,14}$/.test(texte) ? Number(texte) : texte;
}

/** Panneau SAISI ou importé : texte libre facultatif, conservé tel quel. */
export function parsePanneau(raw: string): { ok: boolean; value: Panneau | null } {
  const texte = cleanStored(raw ?? '');
  if (texte === '') return { ok: true, value: null };
  const forme = formePanneau(texte);
  return { ok: forme !== null, value: forme };
}

/**
 * Numéro de logement : texte court FACULTATIF (ex. "314", "12", "A12", "12B").
 * Espaces superflus normalisés. `null` si vide.
 */
export function parseLogement(raw: string): string | null {
  const trimmed = cleanStored(raw ?? '');
  return trimmed === '' ? null : trimmed;
}

/** Panneau déjà enregistré ou reçu : forme unique (« 2 » et 2 sont identiques) ; jamais effacé ni modifié. */
export function normaliserPanneau(v: unknown): Panneau | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return v;
  const texte = String(v).trim();
  if (texte === '') return null;
  return /^[1-9]\d{0,14}$/.test(texte) ? Number(texte) : texte;
}

/** Valeur acceptable dans une sauvegarde (`null` compris). */
export function estPanneauValide(v: unknown): boolean {
  if (v === null) return true;
  if (typeof v === 'number') return Number.isSafeInteger(v) && v >= 1;
  return typeof v === 'string' && formePanneau(v.trim()) !== null;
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

/**
 * Mention « RFX » saisie dans le LOGEMENT (valeur COMPLÈTE, casse et espaces
 * indifférents ; « RFX2 », « RFX A » ne comptent pas). RFX est un STATUT
 * indépendant (`Person.rfx`), jamais un numéro de logement : voir
 * `extraireStatuts`.
 */
export function estMentionRfx(valeur: unknown): boolean {
  return typeof valeur === 'string' && valeur.trim().toUpperCase() === 'RFX';
}

/**
 * Mention « FSD » saisie dans le PANNEAU (valeur complète, casse et espaces
 * indifférents) : le destinataire fait l'objet d'une RÉEXPÉDITION. Jamais un
 * véritable panneau : voir `extraireStatuts`.
 */
export function estMentionFsd(valeur: unknown): boolean {
  return typeof valeur === 'string' && valeur.trim().toUpperCase() === 'FSD';
}

export interface ChampsStatuts {
  panneau: Panneau | null;
  logement: string | null;
  rfx?: boolean;
  reexpedition: boolean;
}

/**
 * RÈGLE UNIQUE (imports, ancienne donnée, migration, serveur : voir
 * 0012_statut_rfx.sql) : logement « RFX » -> statut RFX activé, logement
 * vidé ; panneau « FSD » -> réexpédition activée (sans date), panneau vidé.
 * Les autres informations sont conservées ; un statut déjà actif n'est
 * jamais désactivé. `rfxDetecte` / `fsdDetecte` : une mention a été retirée.
 */
export function extraireStatuts<T extends ChampsStatuts>(p: T): T & { rfxDetecte: boolean; fsdDetecte: boolean } {
  const rfxDetecte = estMentionRfx(p.logement);
  const fsdDetecte = estMentionFsd(p.panneau);
  return {
    ...p,
    ...(rfxDetecte ? { logement: null, rfx: true } : {}),
    ...(fsdDetecte ? { panneau: null, reexpedition: true } : {}),
    rfxDetecte,
    fsdDetecte,
  };
}

/** Aucune des trois informations n'est renseignée. */
export function emplacementVide(e: EmplacementSaisi): boolean {
  return (e.panneau ?? null) === null && (e.colonne ?? null) === null && !e.logement?.trim();
}

type ChampsTexte = { colonne: string; panneau: string; logement: string };

/** Ancienne règle, réservée aux éléments SANS champ désigné : Gauche -> G, etc. */
const PANNEAUX_NOMMES = new Map([['G', 'G'], ['D', 'D'], ['M', 'M'], ['GAUCHE', 'G'], ['DROITE', 'D'], ['MILIEU', 'M']]);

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
  const nommeSansChamp = PANNEAUX_NOMMES.get(element.toUpperCase());
  if (nommeSansChamp) return ['panneau', nommeSansChamp];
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
