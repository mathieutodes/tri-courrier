import { normalizeText } from './normalizeText';

export interface Emplacement {
  adresse: string;
  panneau: number | null;
  colonne: number | null;
  logement: string | null;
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
