import type { Person } from '../types/person';
import { cleDoublon } from '../utils/doublons';
import { normalizeText } from '../utils/normalizeText';

/**
 * DÉTECTION DES DOUBLONS (gestion ADMIN). Lecture seule : rien n'est jamais
 * fusionné ni modifié ici.
 *
 *  - EXACTS : même nom, même prénom, même adresse (règles de `cleDoublon` :
 *    casse, accents, espaces, apostrophes), même tournée ;
 *  - POTENTIELS : différence de ponctuation ou de trait d'union, prénom
 *    manquant, nom et prénom inversés, faute de frappe légère. Toujours
 *    soumis à une validation individuelle.
 *
 * Comparaisons limitées à une même tournée ET une même adresse. Deux fiches
 * ne sont jamais rapprochées sur le seul nom de famille (prénoms différents)
 * ni parce qu'elles partagent une boîte. Groupes de 3 fiches ou plus
 * détectés ; aucun plafond sur le nombre de groupes.
 */

export type TypeGroupe = 'exact' | 'potentiel';
export type Raison = 'identique' | 'ponctuation' | 'prenom-manquant' | 'inversion' | 'orthographe';

export const LIBELLES_RAISONS: Record<Raison, string> = {
  identique: 'Identiques',
  ponctuation: 'Ponctuation ou trait d’union',
  'prenom-manquant': 'Prénom manquant',
  inversion: 'Nom et prénom inversés',
  orthographe: 'Orthographe proche',
};

export interface GroupeDoublons {
  /** Identifiant stable (fiches du groupe), pour la sélection. */
  id: string;
  type: TypeGroupe;
  tourneeId: string;
  adresse: string;
  /** Fiches triées par identifiant (résultat indépendant de l'ordre de lecture). */
  fiches: Person[];
  raisons: Raison[];
}

/** Forme de comparaison : sans accents, casse, ponctuation, tirets ni espaces. */
export function forme(v: string | null | undefined): string {
  return normalizeText(v).replace(/[^a-z0-9]/g, '');
}

/** Adresse comparable : ponctuation et espaces ignorés (« 12, rue X » = « 12 Rue X »). */
function cleAdresse(adresse: string): string {
  return normalizeText(adresse).replace(/[^a-z0-9]+/g, ' ').trim();
}

/** Distance de Damerau-Levenshtein (transpositions adjacentes comprises), bornée. */
export function distance(a: string, b: string, max = 3): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const n = a.length;
  const m = b.length;
  let avant = new Array<number>(m + 1).fill(0);
  let prec = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    const cour = new Array<number>(m + 1).fill(0);
    cour[0] = i;
    let minLigne = cour[0];
    for (let j = 1; j <= m; j++) {
      const cout = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prec[j] + 1, cour[j - 1] + 1, prec[j - 1] + cout);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, avant[j - 2] + 1);
      cour[j] = v;
      if (v < minLigne) minLigne = v;
    }
    if (minLigne > max) return max + 1;
    avant = prec;
    prec = cour;
  }
  return prec[m];
}

/** Faute de frappe probable : 1 écart (2 pour un mot long), jamais sur un mot court. */
function proche(x: string, y: string): boolean {
  if (x === y || x.length < 4 || y.length < 4) return false;
  const seuil = Math.min(x.length, y.length) >= 8 ? 2 : 1;
  return distance(x, y, seuil) <= seuil;
}

/** Raison d'un rapprochement POTENTIEL entre deux fiches non identiques, ou null. */
export function lienPotentiel(a: Person, b: Person): Raison | null {
  const na = forme(a.nom);
  const nb = forme(b.nom);
  const pa = forme(a.prenom);
  const pb = forme(b.prenom);
  if (na === '' || nb === '') return null;
  if (na === nb && pa === pb) return 'ponctuation';
  // Nom et prénom saisis autrement (« DUPONT JEAN » sans prénom = « DUPONT » + « Jean »).
  if (na + pa === nb + pb) return 'ponctuation';
  if (pa !== '' && pb !== '' && na === pb && pa === nb) return 'inversion';
  if (na + pa === pb + nb && (pa !== '' || pb !== '')) return 'inversion';
  if ((pa === '') !== (pb === '') && (na === nb || proche(na, nb))) return 'prenom-manquant';
  if (pa !== '' && pb !== '' && ((proche(na, nb) && pa === pb) || (na === nb && proche(pa, pb)))) return 'orthographe';
  return null;
}

function idGroupe(fiches: Person[]): string {
  return fiches.map((p) => p.id).join('+');
}

/**
 * Groupes de doublons de toutes les fiches fournies (une ou plusieurs
 * tournées, jamais mélangées). Groupes reliés de proche en proche : un
 * groupe potentiel peut réunir plus de deux fiches (la validation
 * individuelle permet d'en écarter).
 */
export function detecterDoublons(persons: Person[]): GroupeDoublons[] {
  const parAdresse = new Map<string, Person[]>();
  for (const p of persons) {
    const k = `${p.tourneeId ?? ''}|${cleAdresse(p.adresse)}`;
    const l = parAdresse.get(k);
    if (l) l.push(p);
    else parAdresse.set(k, [p]);
  }
  const groupes: GroupeDoublons[] = [];
  for (const liste of parAdresse.values()) {
    if (liste.length < 2) continue;
    const fiches = [...liste].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    const parent = fiches.map((_, i) => i);
    const racine = (i: number): number => {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i]];
        i = parent[i];
      }
      return i;
    };
    const unir = (i: number, j: number) => {
      const a = racine(i);
      const b = racine(j);
      if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
    };
    const cles = fiches.map((p) => cleDoublon(p.nom, p.prenom, p.adresse));
    const raisons = new Map<number, Set<Raison>>();
    const noter = (i: number, r: Raison) => {
      const s = raisons.get(i) ?? new Set<Raison>();
      s.add(r);
      raisons.set(i, s);
    };
    for (let i = 0; i < fiches.length; i++) {
      for (let j = i + 1; j < fiches.length; j++) {
        if (cles[i] === cles[j]) {
          unir(i, j);
          noter(i, 'identique');
          continue;
        }
        const r = lienPotentiel(fiches[i], fiches[j]);
        if (r) {
          unir(i, j);
          noter(i, r);
        }
      }
    }
    const composantes = new Map<number, number[]>();
    fiches.forEach((_, i) => {
      const r = racine(i);
      composantes.set(r, [...(composantes.get(r) ?? []), i]);
    });
    for (const indices of composantes.values()) {
      if (indices.length < 2) continue;
      const membres = indices.map((i) => fiches[i]);
      const toutes = new Set<Raison>();
      for (const i of indices) for (const r of raisons.get(i) ?? []) toutes.add(r);
      const exact = indices.every((i) => cles[i] === cles[indices[0]]);
      groupes.push({
        id: idGroupe(membres),
        type: exact ? 'exact' : 'potentiel',
        tourneeId: membres[0].tourneeId ?? '',
        adresse: membres[0].adresse,
        fiches: membres,
        raisons: exact ? ['identique'] : [...toutes].sort((x, y) => Number(x === 'identique') - Number(y === 'identique')),
      });
    }
  }
  return groupes.sort(
    (a, b) => (a.type === b.type ? 0 : a.type === 'exact' ? -1 : 1) || a.adresse.localeCompare(b.adresse, 'fr', { numeric: true }) || (a.id < b.id ? -1 : 1),
  );
}
