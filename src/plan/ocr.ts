/**
 * PLAN DES BOÎTES depuis une photo : proposition de POSITION verticale pour
 * chaque étiquette reconnue, d'après ses COORDONNÉES dans l'image (jamais
 * d'après l'ordre de lecture).
 *
 * Chaque colonne a ses propres limites haute et basse (ajustables à la main
 * sur la photo) et son propre nombre de boîtes : les colonnes de hauteurs
 * différentes sont donc prises en compte. L'inclinaison est déjà corrigée
 * par la reconnaissance (centre de l'étiquette redressé).
 *
 * Une étiquette proche de la limite entre deux boîtes est INCERTAINE : sa
 * position est seulement proposée, jamais retenue sans confirmation. Deux
 * étiquettes dans la même boîte : boîte à plusieurs noms (signalée).
 * Boîtes sans étiquette lisible : simplement vides.
 */

export interface LimitesColonne {
  /** Haut de la première boîte, 0 = haut de l'image analysée. */
  haut: number;
  /** Bas de la dernière boîte. */
  bas: number;
}

export interface EtiquettePlacee {
  id: string;
  colonne: number;
  /** Centre vertical relatif (0..1), absent si inconnu. */
  yRelatif?: number;
}

export interface PropositionPosition {
  /** Position proposée (1 = en haut), `null` : aucune proposition fiable. */
  position: number | null;
  /** À confirmer par le facteur (jamais enregistrée automatiquement). */
  incertaine: boolean;
  /** Une autre étiquette est proposée dans la même boîte. */
  partagee: boolean;
}

export const LIMITES_PAR_DEFAUT: LimitesColonne = { haut: 0.02, bas: 0.98 };
/** Part de la hauteur d'une boîte, de chaque côté, considérée comme incertaine. */
export const MARGE_INCERTITUDE = 0.18;

export function proposerPositions(
  etiquettes: EtiquettePlacee[],
  hauteurs: Map<number, number>,
  limites: Map<number, LimitesColonne>,
): Map<string, PropositionPosition> {
  const out = new Map<string, PropositionPosition>();
  const parBoite = new Map<string, string[]>();
  for (const e of etiquettes) {
    const n = hauteurs.get(e.colonne) ?? 0;
    const l = limites.get(e.colonne) ?? LIMITES_PAR_DEFAUT;
    const h = l.bas - l.haut;
    if (n <= 0 || e.yRelatif === undefined || !Number.isFinite(e.yRelatif) || h <= 0.01) {
      out.set(e.id, { position: null, incertaine: true, partagee: false });
      continue;
    }
    const f = ((e.yRelatif - l.haut) / h) * n;
    if (f < -MARGE_INCERTITUDE || f > n + MARGE_INCERTITUDE) {
      // Hors des limites de la colonne : jamais de position inventée.
      out.set(e.id, { position: null, incertaine: true, partagee: false });
      continue;
    }
    const i = Math.max(0, Math.min(n - 1, Math.floor(f)));
    const reste = f - Math.floor(f);
    const auBord = f < 0 || f > n || (reste < MARGE_INCERTITUDE && i > 0) || (reste > 1 - MARGE_INCERTITUDE && i < n - 1);
    out.set(e.id, { position: i + 1, incertaine: auBord, partagee: false });
    const k = `${e.colonne}|${i}`;
    parBoite.set(k, [...(parBoite.get(k) ?? []), e.id]);
  }
  for (const ids of parBoite.values()) {
    if (ids.length < 2) continue;
    for (const id of ids) {
      const p = out.get(id)!;
      out.set(id, { ...p, partagee: true });
    }
  }
  return out;
}

/** Limites des boîtes de chaque colonne (pour la superposition sur la photo). */
export function limitesDesBoites(l: LimitesColonne, n: number): number[] {
  return Array.from({ length: n + 1 }, (_, i) => l.haut + ((l.bas - l.haut) * i) / Math.max(1, n));
}
