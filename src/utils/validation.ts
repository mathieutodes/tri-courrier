import type { PersonInput } from '../types/person';
import type { Rue } from '../types/rue';
import { buildAdresse } from './adresse';
import { estMentionRfx, extraireStatuts, repartirEmplacement, validerEmplacement } from './emplacement';
import { cleanStored } from './normalizeText';
import { parseCivilDate, validateReexpeditionPeriode } from './reexpedition';

export { parseColonne, parseLogement, parsePanneau } from './emplacement';

// ---------- Champs CSV (import) ----------

export interface RawPersonFields {
  nom: string;
  prenom: string;
  adresse: string;
  colonne: string;
  panneau: string;
  /** Emplacement sans champ désigné (voir `repartirEmplacement`). */
  emplacement?: string;
  logement: string;
  /** Colonne facultative `rfx` (oui / true / 1), absente des anciens fichiers. */
  rfx?: string;
  reexpedition: string;
  /** V2 — colonnes facultatives : absentes des anciens CSV. JJ/MM/AAAA ou AAAA-MM-JJ. */
  reexpeditionDebut?: string;
  reexpeditionFin?: string;
  remarque: string;
}

export type ValidationErrors = Partial<Record<keyof RawPersonFields, string>>;

export interface ValidationResult {
  valid: boolean;
  errors: ValidationErrors;
  value?: PersonInput;
}

// ---------- Champs du formulaire personne (numéro + rue) ----------

export interface RawPersonForm {
  nom: string;
  prenom: string;
  numero: string;
  rueId: string;
  colonne: string;
  panneau: string;
  logement: string;
  /** Case à cocher « RFX » (statut indépendant de l'emplacement). */
  rfx?: boolean;
  /** Case à cocher « Réexpédition » : valeur booléenne directe (pas de parsing texte). */
  reexpedition: boolean;
  /**
   * V2 — valeurs des sélecteurs de date (`AAAA-MM-JJ`, ou vide). Facultatives
   * dans le type pour rester compatible avec les appels existants.
   */
  reexpeditionDebut?: string;
  reexpeditionFin?: string;
  /** Note libre facultative. Texte brut de la textarea (non encore recadré). */
  remarque: string;
}

export type PersonFormErrors = Partial<Record<keyof RawPersonForm, string>>;

export interface PersonFormResult {
  valid: boolean;
  errors: PersonFormErrors;
  value?: PersonInput;
}

// ---------- Parseurs unitaires ----------

/**
 * Numéro de rue : entier STRICTEMENT positif, chiffres uniquement.
 * Pas de « bis », « ter », « A », « B »… `null` si invalide.
 */
export function parseNumero(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n < 1) return null;
  return n;
}

/** Valeurs CSV reconnues comme "vrai" pour `reexpedition` (casse/espaces ignorés). */
const REEXPEDITION_TRUE_VALUES = new Set(['oui', 'true', '1']);

/**
 * Colonne CSV `reexpedition` : cellule vide, colonne absente, ou toute autre
 * valeur non reconnue -> `false`. Jamais bloquant (aucune erreur possible),
 * pour garantir la compatibilité avec les anciens CSV sans cette colonne.
 */
export function parseReexpedition(raw: string | undefined): boolean {
  const normalized = (raw ?? '').trim().toLowerCase();
  return REEXPEDITION_TRUE_VALUES.has(normalized);
}

/**
 * Remarque libre : seuls les espaces/retours à la ligne superflus en DÉBUT et
 * FIN sont supprimés (`trim()`). Contrairement à `cleanStored`, les espaces
 * et sauts de ligne INTERNES sont conservés tels quels — c'est une note libre
 * multi-ligne, pas un champ d'identité. Jamais mise en majuscules : la casse
 * saisie par l'utilisateur est conservée. Vide (ou absente) -> `null`.
 */
export function parseRemarque(raw: string | undefined): string | null {
  const trimmed = (raw ?? '').trim();
  return trimmed === '' ? null : trimmed;
}

// ---------- Validation CSV (adresse libre) ----------

/** Valide une ligne CSV. L'adresse reste une chaîne libre (compatibilité). */
export function validatePerson(fields: RawPersonFields): ValidationResult {
  const errors: ValidationErrors = {};

  const nom = cleanStored(fields.nom);
  if (nom === '') errors.nom = 'Le nom est obligatoire.';

  const adresse = cleanStored(fields.adresse);
  if (adresse === '') errors.adresse = "L'adresse est obligatoire.";

  const { champs, reste } = repartirEmplacement(fields.emplacement ?? '', fields);
  const emplacement = validerEmplacement(champs);
  Object.assign(errors, emplacement.erreurs);

  const prenomClean = cleanStored(fields.prenom);
  const prenom = prenomClean === '' ? null : prenomClean;
  const reexpedition = parseReexpedition(fields.reexpedition);
  // Emplacement ambigu : conservé en clair plutôt que deviné ou perdu.
  const remarque = parseRemarque(
    reste === '' ? fields.remarque : `${fields.remarque ?? ''}\nEmplacement à préciser : ${reste}`,
  );

  // Période de réexpédition (V2) : mêmes règles que le formulaire. Colonnes
  // absentes (ancien CSV) -> deux dates vides -> aucune période.
  const periode = validateReexpeditionPeriode(fields.reexpeditionDebut, fields.reexpeditionFin);
  if (periode.errors.debut) errors.reexpeditionDebut = `Début de réexpédition : ${periode.errors.debut}`;
  if (periode.errors.fin) errors.reexpeditionFin = `Fin de réexpédition : ${periode.errors.fin}`;

  const valid = Object.keys(errors).length === 0;
  if (!valid) return { valid, errors };

  // Mentions « RFX » (logement) et « FSD » (panneau) : statuts, jamais des
  // emplacements (voir `extraireStatuts`). FSD n'impose aucune date.
  const st = extraireStatuts({ ...emplacement.valeur, rfx: parseReexpedition(fields.rfx), reexpedition });
  return {
    valid,
    errors,
    value: {
      nom,
      prenom,
      adresse,
      numeroRue: null,
      rueId: null,
      colonne: st.colonne,
      panneau: st.panneau,
      logement: st.logement,
      ...(st.rfx ? { rfx: true } : {}),
      reexpedition: st.reexpedition,
      reexpeditionDebut: periode.debut,
      reexpeditionFin: periode.fin,
      remarque,
    },
  };
}

// ---------- Validation du formulaire personne ----------

/**
 * Adresse d'une fiche EXISTANTE, conservée telle quelle lorsque sa rue n'a
 * pas pu être résolue automatiquement (voir `validatePersonForm` ci-dessous).
 */
export interface LegacyAddress {
  adresse: string;
  numeroRue: number | null;
  rueId: string | null;
}

/**
 * Valide le formulaire Ajouter / Modifier une personne (numéro + rue, puis
 * emplacement : voir `validerEmplacement`).
 *
 * `legacyAddress`, fourni UNIQUEMENT en modification d'une fiche existante
 * dont l'utilisateur n'a pas lui-même touché Numéro/Rue (voir `PersonForm`) :
 * si le select Rue est resté vide (rue non résolue — ancienne fiche sans
 * `rueId`, référence obsolète, ou nom de rue non reconnu), on n'exige JAMAIS
 * une rue pour pouvoir enregistrer les AUTRES champs (ex. Remarque), et on ne
 * reconstruit JAMAIS `adresse` à partir d'une rue non confirmée par
 * l'utilisateur — `adresse`/`numeroRue`/`rueId` d'origine sont alors
 * conservés à l'identique. Protection contre la perte silencieuse de
 * données : dès que l'utilisateur choisit lui-même une rue (ou modifie le
 * numéro), ce filet ne s'applique plus et la validation normale reprend.
 */
export function validatePersonForm(
  fields: RawPersonForm,
  rues: Rue[],
  legacyAddress?: LegacyAddress | null,
): PersonFormResult {
  const errors: PersonFormErrors = {};

  const nom = cleanStored(fields.nom);
  if (nom === '') errors.nom = 'Le nom est obligatoire.';

  const emplacement = validerEmplacement(fields);
  Object.assign(errors, emplacement.erreurs);

  const prenomClean = cleanStored(fields.prenom);
  const prenom = prenomClean === '' ? null : prenomClean;

  let numeroRue: number | null;
  let rueId: string | null;
  let adresse: string;

  const preserveLegacyAddress = legacyAddress != null && fields.rueId === '';

  if (preserveLegacyAddress) {
    // Rue non résolue et jamais touchée par l'utilisateur : on préserve
    // l'adresse d'origine mot pour mot, sans la reconstruire.
    numeroRue = legacyAddress.numeroRue;
    rueId = legacyAddress.rueId;
    adresse = legacyAddress.adresse;
  } else {
    const parsedNumero = parseNumero(fields.numero);
    if (parsedNumero === null) {
      errors.numero = 'Le numéro doit être un entier strictement positif (chiffres uniquement).';
    }
    const rue = rues.find((r) => r.id === fields.rueId);
    if (!rue) errors.rueId = 'La rue est obligatoire.';

    numeroRue = parsedNumero;
    rueId = rue?.id ?? null;
    adresse = rue && parsedNumero !== null ? buildAdresse(parsedNumero, rue.nom) : '';
  }

  // Période de réexpédition (V2). Case cochée : période validée (deux dates
  // ou aucune). Case décochée : les champs sont masqués, rien n'est exigé,
  // mais les dates déjà présentes sont CONSERVÉES telles quelles (jamais
  // d'effacement implicite) — elles réapparaissent si la case est recochée.
  let reexpeditionDebut: string | null;
  let reexpeditionFin: string | null;
  if (fields.reexpedition) {
    const periode = validateReexpeditionPeriode(fields.reexpeditionDebut, fields.reexpeditionFin);
    if (periode.errors.debut) errors.reexpeditionDebut = periode.errors.debut;
    if (periode.errors.fin) errors.reexpeditionFin = periode.errors.fin;
    reexpeditionDebut = periode.debut;
    reexpeditionFin = periode.fin;
  } else {
    reexpeditionDebut = parseCivilDate(fields.reexpeditionDebut);
    reexpeditionFin = parseCivilDate(fields.reexpeditionFin);
  }

  const valid = Object.keys(errors).length === 0;
  if (!valid) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors,
    value: {
      nom,
      prenom,
      adresse,
      numeroRue,
      rueId,
      ...emplacement.valeur,
      // « RFX » tapé dans le logement : c'est le statut, pas un logement.
      ...(estMentionRfx(emplacement.valeur.logement) ? { logement: null } : {}),
      ...(fields.rfx || estMentionRfx(emplacement.valeur.logement) ? { rfx: true } : {}),
      reexpedition: fields.reexpedition,
      reexpeditionDebut,
      reexpeditionFin,
      remarque: parseRemarque(fields.remarque),
    },
  };
}
