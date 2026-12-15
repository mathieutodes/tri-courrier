import { cleAdresse, comparerNoms, type BoiteVue } from '../services/controle';
import { clePanneau, idPlanColonne } from './identifiant';
import type { Panneau } from '../types/person';
import { normaliserPanneau } from '../utils/emplacement';

/**
 * PLAN DES BOÎTES AUX LETTRES d'une adresse (facultatif).
 *
 * Le plan ne crée AUCUNE boîte : il range les boîtes existantes du contrôle
 * par adresse (boîte réelle `Boite`, ou boîte « implicite » d'un destinataire
 * sans boîte) dans leur ordre PHYSIQUE, de haut en bas.
 *
 * Stockage : une ligne par COLONNE (`PlanColonne`), synchronisée d'un bloc.
 * Son tableau `emplacements` est l'ordre physique complet de la colonne ;
 * chaque case contient la clé d'une boîte (`BoiteVue.cle`) ou `null`
 * (emplacement vide / sans nom). Un déplacement réécrit ce seul tableau :
 * jamais deux boîtes à la même position, jamais une position isolée.
 *
 * Distinctions imposées :
 *  - panneau et colonne : ceux de la boîte (jamais modifiés par le plan) ;
 *  - logement : propriété de la boîte, jamais remplacée par la position ;
 *  - position physique : rang dans `emplacements` (1 = en haut) ;
 *  - identité : la clé de la boîte, conservée par tout déplacement.
 */

import { MAX_DESIGNATION, MAX_EMPLACEMENTS_COLONNE } from './identifiant';

export { MAX_COLONNES_PLAN, MAX_DESIGNATION, MAX_EMPLACEMENTS_COLONNE, MAX_PANNEAUX_PLAN, MIN_COLONNE_PLAN } from './identifiant';

export interface PlanColonne {
  /** Identifiant DÉTERMINISTE (tournée + adresse + panneau + colonne). */
  id: string;
  tourneeId: string;
  adresse: string;
  panneau: Panneau | null;
  colonne: number;
  /** Désignation libre du panneau (répétée sur chacune de ses colonnes). */
  designation: string | null;
  /** Ordre physique, de haut en bas. Vide : colonne absente du plan. */
  emplacements: (string | null)[];
}

export { clePanneau, idPlanColonne };

export function nouvelleColonnePlan(
  tourneeId: string,
  adresse: string,
  panneau: Panneau | null,
  colonne: number,
  nbEmplacements: number,
  designation: string | null = null,
): PlanColonne {
  return {
    id: idPlanColonne(tourneeId, adresse, panneau, colonne),
    tourneeId,
    adresse,
    panneau: normaliserPanneau(panneau),
    colonne,
    designation: nettoyerDesignation(designation),
    emplacements: Array.from({ length: borner(nbEmplacements) }, () => null),
  };
}

export function nettoyerDesignation(d: string | null | undefined): string | null {
  const t = (d ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_DESIGNATION);
  return t === '' ? null : t;
}

const borner = (n: number) => Math.max(0, Math.min(MAX_EMPLACEMENTS_COLONNE, Math.floor(n) || 0));

// ---------------------------------------------------------------------------
// Vue du plan (lecture)
// ---------------------------------------------------------------------------

export interface EmplacementVue {
  /** Position physique, 1 = en haut. */
  position: number;
  boite: BoiteVue | null;
  /**
   * Clé enregistrée. Conservée même si la boîte n'est pas (encore) connue de
   * ce téléphone : une synchronisation incomplète n'efface jamais un placement.
   */
  cle: string | null;
}

export interface ColonneVue {
  ligne: PlanColonne;
  colonne: number;
  emplacements: EmplacementVue[];
  /** Boîtes de CETTE colonne sans position dans le plan. */
  aPositionner: BoiteVue[];
}

export interface PanneauVue {
  panneau: Panneau | null;
  cle: string;
  designation: string | null;
  colonnes: ColonneVue[];
}

export interface PlanVue {
  panneaux: PanneauVue[];
  /** Boîtes dont le panneau ou la colonne n'existe pas dans le plan. */
  horsPlan: BoiteVue[];
  nbEmplacements: number;
  nbPlacees: number;
}

const collateur = new Intl.Collator('fr', { sensitivity: 'base', numeric: true });

function comparerPanneaux(a: Panneau | null, b: Panneau | null): number {
  if ((a === null) !== (b === null)) return a === null ? 1 : -1;
  return collateur.compare(String(a ?? ''), String(b ?? ''));
}

/** Lignes de plan d'UNE adresse (colonnes actives seulement), dans l'ordre physique. */
export function lignesDeLAdresse(lignes: PlanColonne[], tourneeId: string, cle: string): PlanColonne[] {
  return lignes
    .filter((l) => l.tourneeId === tourneeId && l.emplacements.length > 0 && cleAdresse(l.adresse) === cle)
    .sort((a, b) => comparerPanneaux(a.panneau, b.panneau) || a.colonne - b.colonne);
}

export const aUnPlan = (lignes: PlanColonne[], tourneeId: string, cle: string) => lignesDeLAdresse(lignes, tourneeId, cle).length > 0;

/** La boîte appartient-elle à cette colonne de plan ? (panneau et colonne de la boîte, jamais modifiés ici) */
const dansColonne = (v: BoiteVue, l: PlanColonne) => v.colonne === l.colonne && clePanneau(v.panneau) === clePanneau(l.panneau);

/**
 * Plan d'une adresse : chaque emplacement résolu vers sa boîte ACTUELLE.
 * Une clé `implicite:<destinataire>` suit le destinataire s'il a depuis été
 * rattaché à une boîte réelle. Une boîte placée ailleurs que dans sa colonne
 * (emplacement modifié depuis, sur un autre écran) n'est pas affichée à cette
 * position : elle revient « à positionner » — jamais de position inventée.
 */
export function construirePlan(lignesAdresse: PlanColonne[], vues: BoiteVue[]): PlanVue {
  const parCle = new Map(vues.map((v) => [v.cle, v]));
  const parOccupant = new Map<string, BoiteVue>();
  for (const v of vues) for (const o of v.occupants) parOccupant.set(o.id, v);
  const resoudre = (cle: string): BoiteVue | null | undefined => {
    const v = parCle.get(cle);
    if (v) return v;
    if (cle.startsWith('implicite:')) return parOccupant.get(cle.slice('implicite:'.length));
    return undefined; // inconnue de ce téléphone
  };

  const placees = new Set<string>();
  const panneaux = new Map<string, PanneauVue>();
  let nbEmplacements = 0;
  for (const l of lignesAdresse) {
    const cp = clePanneau(l.panneau);
    let p = panneaux.get(cp);
    if (!p) {
      p = { panneau: l.panneau, cle: cp, designation: l.designation, colonnes: [] };
      panneaux.set(cp, p);
    }
    p.designation ??= l.designation;
    const emplacements: EmplacementVue[] = l.emplacements.map((cle, i) => {
      if (!cle) return { position: i + 1, boite: null, cle: null };
      const v = resoudre(cle);
      // Destinataire sans boîte retiré depuis : l'emplacement reste, VIDE
      // (jamais supprimé). Boîte réelle encore inconnue ici : place réservée.
      if (v === undefined || v === null) return { position: i + 1, boite: null, cle: cle.startsWith('implicite:') ? null : cle };
      if (!dansColonne(v, l) || placees.has(v.cle)) return { position: i + 1, boite: null, cle: null };
      placees.add(v.cle);
      return { position: i + 1, boite: v, cle: v.cle };
    });
    nbEmplacements += emplacements.length;
    p.colonnes.push({ ligne: l, colonne: l.colonne, emplacements, aPositionner: [] });
  }
  const horsPlan: BoiteVue[] = [];
  for (const v of vues) {
    if (placees.has(v.cle)) continue;
    const col = panneaux.get(clePanneau(v.panneau))?.colonnes.find((c) => c.colonne === v.colonne);
    if (col) col.aPositionner.push(v);
    else horsPlan.push(v);
  }
  const parNom = (a: BoiteVue, b: BoiteVue) =>
    a.occupants.length && b.occupants.length ? comparerNoms(a.occupants[0], b.occupants[0]) : a.occupants.length - b.occupants.length;
  const liste = [...panneaux.values()];
  for (const p of liste) for (const c of p.colonnes) c.aPositionner.sort(parNom);
  return { panneaux: liste, horsPlan: horsPlan.sort(parNom), nbEmplacements, nbPlacees: placees.size };
}

/**
 * Bilan d'une colonne : le nombre de cases est sa CAPACITÉ PHYSIQUE totale.
 * Les boîtes (physiques, distinctes : plusieurs destinataires d'une même boîte
 * = une case) occupent ces cases, elles ne s'y ajoutent jamais. Les boîtes
 * « à positionner » (position verticale inconnue) sont comptées à part ;
 * `excedent` : celles qui ne tiendraient pas dans les cases libres.
 */
export interface BilanColonne {
  total: number;
  occupees: number;
  vides: number;
  /** Cases sans aucune boîte (où une boîte à positionner peut aller). */
  libres: number;
  aPositionner: number;
  excedent: number;
}

export function bilanColonne(c: ColonneVue): BilanColonne {
  const total = c.emplacements.length;
  const occupees = c.emplacements.filter((e) => (e.boite ? e.boite.occupants.length > 0 : e.cle !== null)).length;
  const libres = c.emplacements.filter((e) => e.boite === null && e.cle === null).length;
  const aPositionner = c.aPositionner.length;
  return { total, occupees, vides: total - occupees, libres, aPositionner, excedent: Math.max(0, aPositionner - libres) };
}

const pluriel = (n: number, s: string, p = `${s}s`) => `${n} ${n > 1 ? p : s}`;

/** « 4 occupées · 1 vide · 5 au total » */
export function libelleBilan(b: Pick<BilanColonne, 'total' | 'occupees' | 'vides'>): string {
  return `${pluriel(b.occupees, 'occupée')} · ${pluriel(b.vides, 'vide')} · ${b.total} au total`;
}

/** Emplacements à ENREGISTRER pour une colonne, d'après sa vue (clés actuelles). */
export function emplacementsDe(c: ColonneVue): (string | null)[] {
  return c.emplacements.map((e) => e.cle);
}

/** Position d'un destinataire dans le plan (résultat de recherche), ou `null`. */
export function localiserDestinataire(
  plan: PlanVue,
  personId: string,
): { panneau: PanneauVue; colonne: ColonneVue; emplacement: EmplacementVue } | null {
  for (const panneau of plan.panneaux) {
    for (const colonne of panneau.colonnes) {
      for (const emplacement of colonne.emplacements) {
        if (emplacement.boite?.occupants.some((o) => o.id === personId)) return { panneau, colonne, emplacement };
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Modifications (pures) d'UNE colonne : nouveau tableau, jamais en place
// ---------------------------------------------------------------------------

/**
 * Déplacement VERTICAL : la case `de` va en `vers` ; les cases intermédiaires
 * (boîtes et emplacements vides) glissent d'un cran. Positions à partir de 0.
 */
export function deplacer<T>(emplacements: T[], de: number, vers: number): T[] {
  const n = emplacements.length;
  if (de < 0 || de >= n) return [...emplacements];
  const cible = Math.max(0, Math.min(n - 1, vers));
  const out = [...emplacements];
  const [x] = out.splice(de, 1);
  out.splice(cible, 0, x);
  return out;
}

/** Place une boîte dans un emplacement VIDE (elle quitte son ancienne case de la colonne). */
export function placer(emplacements: (string | null)[], index: number, cle: string): (string | null)[] {
  if (index < 0 || index >= emplacements.length || emplacements[index] !== null) return [...emplacements];
  const out = emplacements.map((e) => (e === cle ? null : e));
  out[index] = cle;
  return out;
}

/** Libère un emplacement : la boîte revient « à positionner » (rien n'est supprimé). */
export function liberer(emplacements: (string | null)[], index: number): (string | null)[] {
  return emplacements.map((e, i) => (i === index ? null : e));
}

/** Remplit les emplacements vides de haut en bas avec ces boîtes, dans l'ordre donné. */
export function remplirDeHautEnBas(emplacements: (string | null)[], cles: string[]): (string | null)[] {
  const out = [...emplacements];
  let k = 0;
  for (let i = 0; i < out.length && k < cles.length; i++) {
    if (out[i] === null) out[i] = cles[k++];
  }
  return out;
}

/** Ajoute un emplacement vide (en bas par défaut). */
export function ajouterEmplacement(emplacements: (string | null)[], index = emplacements.length): (string | null)[] {
  if (emplacements.length >= MAX_EMPLACEMENTS_COLONNE) return [...emplacements];
  const out = [...emplacements];
  out.splice(Math.max(0, Math.min(out.length, index)), 0, null);
  return out;
}

/**
 * Supprime un EMPLACEMENT physique (action explicite, confirmée par l'écran).
 * Sa boîte éventuelle revient « à positionner » ; aucune boîte ni aucun
 * destinataire n'est supprimé.
 */
export function supprimerEmplacement(emplacements: (string | null)[], index: number): (string | null)[] {
  return emplacements.filter((_, i) => i !== index);
}

/**
 * Nombre d'emplacements d'une colonne. En réduction, seuls des emplacements
 * VIDES du bas sont retirés ; les boîtes concernées sont signalées.
 */
export function redimensionner(emplacements: (string | null)[], n: number): { emplacements: (string | null)[]; retirees: string[] } {
  const cible = borner(n);
  if (cible >= emplacements.length) {
    return { emplacements: [...emplacements, ...Array.from({ length: cible - emplacements.length }, () => null)], retirees: [] };
  }
  return { emplacements: emplacements.slice(0, cible), retirees: emplacements.slice(cible).filter((e): e is string => e !== null) };
}
