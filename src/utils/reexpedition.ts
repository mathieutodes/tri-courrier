/**
 * Réexpédition programmée — SOURCE UNIQUE des règles de statut.
 *
 * Tous les écrans (résultat, base de données, formulaire) et l'import CSV
 * passent par ce module : aucune comparaison de dates ne doit être écrite
 * ailleurs.
 *
 * Dates « civiles » : une date est une simple chaîne ISO `AAAA-MM-JJ`, sans
 * heure ni fuseau. C'est le format natif d'`<input type="date">`, celui d'une
 * colonne Postgres `date` (future synchronisation Supabase), et il se compare
 * directement par ordre lexicographique. La date du jour est calculée avec
 * l'heure LOCALE de l'appareil (`getFullYear/getMonth/getDate`), jamais via
 * `toISOString()` qui est en UTC et décalerait le jour autour de minuit.
 */

/** Date civile ISO `AAAA-MM-JJ`. */
export type CivilDate = string;

export type ReexpeditionStatus =
  /** Pas de réexpédition (case décochée). */
  | 'aucune'
  /** Réexpédition sans période : comportement historique, alerte permanente. */
  | 'permanente'
  /** Période renseignée, pas encore commencée. */
  | 'a_venir'
  /** Période renseignée et en cours (bornes incluses). */
  | 'active'
  /** Période renseignée et terminée (dates conservées, jamais effacées). */
  | 'expiree';

export interface ReexpeditionFields {
  reexpedition: boolean;
  reexpeditionDebut?: CivilDate | null;
  reexpeditionFin?: CivilDate | null;
}

/** Bornes raisonnables : protège contre une faute de frappe (ex. 0202). */
const MIN_YEAR = 1900;
const MAX_YEAR = 2100;

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** Ordre français J/M/AAAA, séparateurs « / », « . » ou « - » (Excel inclus). */
const FR_RE = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function buildIfValid(year: number, month: number, day: number): CivilDate | null {
  if (year < MIN_YEAR || year > MAX_YEAR) return null;
  if (month < 1 || month > 12 || day < 1) return null;
  // Jour 0 du mois suivant = dernier jour du mois (gère les années bissextiles).
  const daysInMonth = new Date(year, month, 0).getDate();
  if (day > daysInMonth) return null;
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** Vrai si `value` est une date civile ISO `AAAA-MM-JJ` existante. */
export function isValidCivilDate(value: unknown): value is CivilDate {
  if (typeof value !== 'string') return false;
  const m = ISO_RE.exec(value);
  return m !== null && buildIfValid(Number(m[1]), Number(m[2]), Number(m[3])) === value;
}

/**
 * Lit une date saisie ou importée : ISO `AAAA-MM-JJ` ou française
 * `JJ/MM/AAAA` (aussi `J/M/AAAA`, `JJ.MM.AAAA`, `JJ-MM-AAAA`).
 * Renvoie la date ISO, ou `null` si vide, mal formée ou inexistante
 * (ex. 31/02/2027, 29/02/2026).
 */
export function parseCivilDate(raw: string | null | undefined): CivilDate | null {
  const s = (raw ?? '').trim();
  if (s === '') return null;
  let m = ISO_RE.exec(s);
  if (m) return buildIfValid(Number(m[1]), Number(m[2]), Number(m[3]));
  m = FR_RE.exec(s);
  if (m) return buildIfValid(Number(m[3]), Number(m[2]), Number(m[1]));
  return null;
}

/** Valeur lue depuis IndexedDB / un fichier : date valide, sinon `null`. */
export function normalizeStoredCivilDate(value: unknown): CivilDate | null {
  return isValidCivilDate(value) ? value : null;
}

/** `2027-01-01` -> `01/01/2027`. Chaîne vide si la date est invalide. */
export function formatCivilDateFr(date: CivilDate | null | undefined): string {
  if (!isValidCivilDate(date)) return '';
  const [y, m, d] = date.split('-');
  return `${d}/${m}/${y}`;
}

/** Date civile LOCALE de l'appareil (jamais UTC). */
export function todayCivilDate(now: Date = new Date()): CivilDate {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

/**
 * Statut de réexpédition d'une fiche à la date `today`.
 *
 * - case décochée                     -> `aucune` (dates éventuelles ignorées
 *                                        mais conservées)
 * - cochée, sans aucune date          -> `permanente` (anciennes fiches :
 *                                        comportement inchangé)
 * - cochée, avant la date de début    -> `a_venir`
 * - cochée, de début à fin INCLUSES   -> `active`
 * - cochée, après la date de fin      -> `expiree`
 *
 * Chaque borne est évaluée indépendamment ; une borne absente ou invalide
 * est considérée comme ouverte (la validation impose de toute façon les deux
 * dates ensemble, ceci n'est qu'une lecture défensive).
 */
export function getReexpeditionStatus(
  fields: ReexpeditionFields,
  today: CivilDate,
): ReexpeditionStatus {
  if (!fields.reexpedition) return 'aucune';
  const debut = normalizeStoredCivilDate(fields.reexpeditionDebut);
  const fin = normalizeStoredCivilDate(fields.reexpeditionFin);
  if (debut === null && fin === null) return 'permanente';
  if (debut !== null && today < debut) return 'a_venir';
  if (fin !== null && today > fin) return 'expiree';
  return 'active';
}

/** L'alerte RÉEXPÉDITION doit-elle être affichée aujourd'hui ? */
export function isReexpeditionActive(fields: ReexpeditionFields, today: CivilDate): boolean {
  const status = getReexpeditionStatus(fields, today);
  return status === 'active' || status === 'permanente';
}

/**
 * Texte de la période, au format français :
 * « Du 01/01/2027 au 30/06/2027 », « Le 01/01/2027 » (une seule journée).
 * `null` si aucune période n'est renseignée.
 */
export function formatReexpeditionPeriode(
  debut: CivilDate | null | undefined,
  fin: CivilDate | null | undefined,
): string | null {
  const d = formatCivilDateFr(debut);
  const f = formatCivilDateFr(fin);
  if (d && f) return d === f ? `Le ${d}` : `Du ${d} au ${f}`;
  if (d) return `À partir du ${d}`;
  if (f) return `Jusqu’au ${f}`;
  return null;
}

export interface PeriodeResult {
  ok: boolean;
  debut: CivilDate | null;
  fin: CivilDate | null;
  errors: { debut?: string; fin?: string };
}

export const ERR_DATE_INVALIDE = 'Date invalide (format JJ/MM/AAAA).';
export const ERR_DEBUT_MANQUANT = 'Indiquez aussi la date de début (ou laissez les deux dates vides).';
export const ERR_FIN_MANQUANTE = 'Indiquez aussi la date de fin (ou laissez les deux dates vides).';
export const ERR_FIN_AVANT_DEBUT = 'La date de fin ne peut pas être antérieure à la date de début.';

/**
 * Valide une période saisie (formulaire) ou importée (CSV).
 * - deux dates vides             -> OK, réexpédition sans période
 * - une seule date               -> refusé
 * - date mal formée / inexistante -> refusé
 * - fin antérieure au début      -> refusé
 * - fin = début                  -> OK (réexpédition d'une seule journée)
 */
export function validateReexpeditionPeriode(
  debutRaw: string | null | undefined,
  finRaw: string | null | undefined,
): PeriodeResult {
  const errors: PeriodeResult['errors'] = {};
  const debutEmpty = (debutRaw ?? '').trim() === '';
  const finEmpty = (finRaw ?? '').trim() === '';
  const debut = parseCivilDate(debutRaw);
  const fin = parseCivilDate(finRaw);

  if (!debutEmpty && debut === null) errors.debut = ERR_DATE_INVALIDE;
  if (!finEmpty && fin === null) errors.fin = ERR_DATE_INVALIDE;
  if (debutEmpty && !finEmpty) errors.debut = ERR_DEBUT_MANQUANT;
  if (finEmpty && !debutEmpty) errors.fin = ERR_FIN_MANQUANTE;
  if (debut !== null && fin !== null && fin < debut) errors.fin = ERR_FIN_AVANT_DEBUT;

  const ok = Object.keys(errors).length === 0;
  return ok ? { ok, debut, fin, errors } : { ok, debut: null, fin: null, errors };
}
