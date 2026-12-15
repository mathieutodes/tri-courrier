import type { BoiteVue } from '../services/controle';
import type { Panneau } from '../types/person';
import { normaliserPanneau } from '../utils/emplacement';
import { clePanneau, MAX_COLONNES_PLAN, MAX_EMPLACEMENTS_COLONNE } from './identifiant';
import { nettoyerDesignation, nouvelleColonnePlan, redimensionner, type PlanColonne } from './modele';

/**
 * Configuration d'un plan : panneaux, nombre de colonnes, nombre de boîtes de
 * chaque colonne. Aucune boîte n'est créée une à une : « 16 colonnes × 5 »
 * suffit à produire les 80 emplacements.
 */
export interface PanneauConfig {
  /** Identifiant local stable (édition de l'écran). */
  ref: string;
  /** Panneau des boîtes (le même que dans leurs fiches) ; `null` : sans panneau. */
  panneau: Panneau | null;
  designation: string;
  /** Nombre de boîtes de chaque colonne, colonne 1 en premier. */
  hauteurs: number[];
  /** Panneau déjà présent dans le plan : son identifiant ne change plus. */
  existant: boolean;
}

export const bornerHauteur = (n: number) => Math.max(1, Math.min(MAX_EMPLACEMENTS_COLONNE, Math.round(n) || 1));
export const bornerColonnes = (n: number) => Math.max(1, Math.min(MAX_COLONNES_PLAN, Math.round(n) || 1));

let refs = 0;
const nouvelleRef = () => `p${++refs}`;

/**
 * Proposition initiale. Plan existant : sa configuration. Sinon, d'après les
 * boîtes déjà connues (leurs panneaux et colonnes) ; aucune position n'est
 * déduite de l'ordre alphabétique ou d'import.
 */
export function configurationInitiale(vues: BoiteVue[], existantes: PlanColonne[]): PanneauConfig[] {
  if (existantes.length > 0) {
    const m = new Map<string, PanneauConfig>();
    for (const l of existantes) {
      const k = clePanneau(l.panneau);
      let p = m.get(k);
      if (!p) {
        p = { ref: nouvelleRef(), panneau: l.panneau, designation: l.designation ?? '', hauteurs: [], existant: true };
        m.set(k, p);
      }
      if (!p.designation && l.designation) p.designation = l.designation;
      p.hauteurs[l.colonne - 1] = l.emplacements.length;
    }
    return [...m.values()].map((p) => ({ ...p, hauteurs: completer(p.hauteurs) }));
  }
  const parPanneau = new Map<string, { panneau: Panneau | null; colonnes: Map<number, number> }>();
  for (const v of vues) {
    if (v.colonne === null) continue;
    const k = clePanneau(v.panneau);
    const p = parPanneau.get(k) ?? { panneau: v.panneau, colonnes: new Map<number, number>() };
    p.colonnes.set(v.colonne, (p.colonnes.get(v.colonne) ?? 0) + 1);
    parPanneau.set(k, p);
  }
  if (parPanneau.size === 0) return [{ ref: nouvelleRef(), panneau: null, designation: '', hauteurs: Array(4).fill(5), existant: false }];
  return [...parPanneau.values()].map(({ panneau, colonnes }) => {
    const n = Math.max(...colonnes.keys());
    const regulier = bornerHauteur(Math.max(...colonnes.values()));
    return { ref: nouvelleRef(), panneau, designation: '', hauteurs: Array(n).fill(regulier), existant: false };
  });
}

/** Colonnes absentes d'un plan existant (trou) : 0 emplacement. */
function completer(h: (number | undefined)[]): number[] {
  const out = Array.from({ length: h.length }, (_, i) => h[i] ?? 0);
  while (out.length > 1 && out[out.length - 1] === 0) out.pop();
  return out;
}

/** Boîtes physiques DISTINCTES connues de chaque colonne (clé `panneau|colonne`). */
export function boitesParColonne(vues: BoiteVue[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const v of vues) {
    if (v.colonne === null) continue;
    const k = `${clePanneau(v.panneau)}|${v.colonne}`;
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return m;
}

/** Colonnes dont la capacité est inférieure au nombre de boîtes connues. */
export function colonnesTropPetites(ps: PanneauConfig[], connues: Map<string, number>): { panneau: Panneau | null; colonne: number; capacite: number; boites: number }[] {
  const out: { panneau: Panneau | null; colonne: number; capacite: number; boites: number }[] = [];
  for (const p of ps) {
    p.hauteurs.forEach((h, i) => {
      const n = connues.get(`${clePanneau(normaliserPanneau(p.panneau))}|${i + 1}`) ?? 0;
      if (h > 0 && n > h) out.push({ panneau: p.panneau, colonne: i + 1, capacite: h, boites: n });
    });
  }
  return out;
}

export function panneauVide(): PanneauConfig {
  return { ref: nouvelleRef(), panneau: null, designation: '', hauteurs: Array(4).fill(5), existant: false };
}

/** Raccourci : même nombre de boîtes pour toutes les colonnes. */
export const memeHauteur = (p: PanneauConfig, n: number): PanneauConfig => ({ ...p, hauteurs: p.hauteurs.map(() => bornerHauteur(n)) });

/** Raccourci : nombre de colonnes (les nouvelles reprennent la hauteur de la dernière). */
export function nombreColonnes(p: PanneauConfig, n: number): PanneauConfig {
  const c = bornerColonnes(n);
  const h = p.hauteurs.slice(0, c);
  while (h.length < c) h.push(h[h.length - 1] || 5);
  return { ...p, hauteurs: h };
}

/** Raccourci : même configuration (colonnes et hauteurs) pour tous les panneaux. */
export const memeConfiguration = (ps: PanneauConfig[], modele: PanneauConfig): PanneauConfig[] =>
  ps.map((p) => ({ ...p, hauteurs: [...modele.hauteurs] }));

export function totalEmplacements(ps: PanneauConfig[]): number {
  return ps.reduce((n, p) => n + p.hauteurs.reduce((a, b) => a + b, 0), 0);
}

/** Problème bloquant de la configuration, ou `null`. */
export function erreurConfiguration(ps: PanneauConfig[]): string | null {
  if (ps.length === 0) return 'Ajoutez au moins un panneau.';
  const vus = new Set<string>();
  for (const p of ps) {
    const k = clePanneau(p.panneau);
    if (vus.has(k)) return p.panneau === null ? 'Un seul panneau peut rester sans identifiant.' : `Le panneau « ${p.panneau} » apparaît deux fois.`;
    vus.add(k);
  }
  if (totalEmplacements(ps) === 0) return 'Le plan ne contient aucune boîte.';
  return null;
}

/**
 * Lignes à enregistrer. Colonnes existantes : placements conservés ; si une
 * colonne raccourcit, les boîtes du bas reviennent « à positionner » (elles
 * ne sont jamais supprimées). Colonne ou panneau retiré : ligne conservée,
 * vide (absente du plan), synchronisée comme les autres.
 */
export function lignesDepuisConfiguration(
  ps: PanneauConfig[],
  existantes: PlanColonne[],
  tourneeId: string,
  adresse: string,
): { lignes: PlanColonne[]; boitesARepositionner: number } {
  const parId = new Map(existantes.map((l) => [l.id, l]));
  const ecrites = new Set<string>();
  const lignes: PlanColonne[] = [];
  let boitesARepositionner = 0;
  for (const p of ps) {
    const panneau = normaliserPanneau(p.panneau);
    const designation = nettoyerDesignation(p.designation);
    p.hauteurs.forEach((h, i) => {
      const neuve = nouvelleColonnePlan(tourneeId, adresse, panneau, i + 1, h, designation);
      const ancienne = parId.get(neuve.id);
      ecrites.add(neuve.id);
      if (!ancienne) {
        if (h > 0) lignes.push(neuve);
        return;
      }
      const r = redimensionner(ancienne.emplacements, h);
      boitesARepositionner += r.retirees.length;
      if (designation !== ancienne.designation || r.emplacements.length !== ancienne.emplacements.length) {
        lignes.push({ ...ancienne, designation, emplacements: r.emplacements });
      }
    });
  }
  for (const l of existantes) {
    if (ecrites.has(l.id) || l.emplacements.length === 0) continue;
    boitesARepositionner += l.emplacements.filter((e) => e !== null).length;
    lignes.push({ ...l, emplacements: [] });
  }
  return { lignes, boitesARepositionner };
}
