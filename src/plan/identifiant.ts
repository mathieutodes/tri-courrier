import type { Panneau } from '../types/person';
import { normaliserPanneau } from '../utils/emplacement';
import { normalizeText } from '../utils/normalizeText';

/**
 * Identité d'une colonne de plan, sans dépendance aux magasins de données
 * (utilisable par la restauration sans cycle d'imports).
 */

export const MIN_COLONNE_PLAN = 1;
export const MAX_COLONNES_PLAN = 16;
export const MAX_EMPLACEMENTS_COLONNE = 40;
export const MAX_PANNEAUX_PLAN = 12;
export const MAX_DESIGNATION = 60;

/** Clé de comparaison d'un panneau (casse et accents indifférents). */
export function clePanneau(p: Panneau | null | undefined): string {
  const n = normaliserPanneau(p);
  return n === null ? '' : normalizeText(String(n));
}

/** Empreinte 128 bits (4 × FNV-1a 32 bits) mise en forme d'UUID v4. */
function uuidDeterministe(texte: string): string {
  const mots: number[] = [];
  for (let graine = 0; graine < 4; graine++) {
    let h = (0x811c9dc5 ^ Math.imul(graine + 1, 0x9e3779b1)) >>> 0;
    const s = `${graine}:${texte}`;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    // Brassage final : bits mieux répartis.
    h ^= h >>> 15;
    h = Math.imul(h, 0x2c1b3c6d) >>> 0;
    h ^= h >>> 12;
    mots.push(h >>> 0);
  }
  const hex = mots.map((m) => m.toString(16).padStart(8, '0')).join('');
  const octets = hex.match(/../g)!.map((x) => parseInt(x, 16));
  octets[6] = (octets[6] & 0x0f) | 0x40;
  octets[8] = (octets[8] & 0x3f) | 0x80;
  const h = octets.map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * Identifiant d'une colonne de plan : le même sur tous les téléphones pour la
 * même colonne (deux créations simultanées désignent la même ligne).
 */
export function idPlanColonne(tourneeId: string, adresse: string, panneau: Panneau | null, colonne: number): string {
  return uuidDeterministe(`plan|${tourneeId}|${normalizeText(adresse)}|${clePanneau(panneau)}|${colonne}`);
}

