import type { Person } from '../types/person';
import { normalizeText } from './normalizeText';

/**
 * Recherche de destinataires par NOM et/ou PRÉNOM, dans une liste déjà
 * chargée (celle d'UNE tournée). Chaque mot saisi doit être le début d'un mot
 * différent du nom ou du prénom, dans n'importe quel ordre ; tirets et
 * apostrophes séparent les mots. N'utilise jamais adresse / colonne / panneau.
 */

interface Index {
  nom: string;
  prenom: string;
  motsNom: string[];
  mots: string[];
}

const SEPARATEURS = /[^\p{L}\p{N}]+/u;

function enMots(normalise: string): string[] {
  return normalise.split(SEPARATEURS).filter((m) => m !== '');
}

// Calculé une seule fois par fiche chargée : la saisie reste instantanée.
const cache = new WeakMap<Person, Index>();

function indexer(p: Person): Index {
  let i = cache.get(p);
  if (!i) {
    const nom = normalizeText(p.nom);
    const prenom = normalizeText(p.prenom);
    const motsNom = enMots(nom);
    i = { nom, prenom, motsNom, mots: [...motsNom, ...enMots(prenom)] };
    cache.set(p, i);
  }
  return i;
}

/** Chaque mot saisi trouve-t-il SON mot (jamais deux fois le même) ? */
function correspond(saisis: string[], mots: string[]): boolean {
  if (saisis.length === 0) return true;
  const [premier, ...reste] = saisis;
  return mots.some((m, i) => m.startsWith(premier) && correspond(reste, mots.filter((_, j) => j !== i)));
}

/** Rang de pertinence (0 = meilleur), `null` si la fiche ne correspond pas. */
function rang(i: Index, q: string, saisis: string[], partieDuNom: boolean): number | null {
  if (i.nom.startsWith(q)) return 0;
  if (saisis.length > 0 && correspond(saisis, i.mots)) {
    if (correspond(saisis, i.motsNom)) return 1;
    if (i.motsNom.some((m) => m.startsWith(saisis[0]))) return 2; // nom puis prénom
    if (saisis.some((s) => i.motsNom.some((m) => m.startsWith(s)))) return 3; // prénom puis nom
    return 4; // prénom seul
  }
  return partieDuNom && i.nom.includes(q) ? 5 : null;
}

/**
 * Fiches correspondantes, chacune UNE seule fois : nom de famille d'abord,
 * prénom ensuite, puis ordre alphabétique. `partieDuNom` (bouton RECHERCHER) :
 * accepte aussi, en dernier, une partie quelconque du nom.
 */
export function rechercherDestinataires(persons: Person[], query: string, partieDuNom = false): Person[] {
  const q = normalizeText(query);
  if (q === '') return [];
  const saisis = enMots(q);
  const trouves: { p: Person; i: Index; r: number }[] = [];
  for (const p of persons) {
    const i = indexer(p);
    const r = rang(i, q, saisis, partieDuNom);
    if (r !== null) trouves.push({ p, i, r });
  }
  trouves.sort((a, b) => a.r - b.r || a.i.nom.localeCompare(b.i.nom) || a.i.prenom.localeCompare(b.i.prenom));
  return trouves.map((t) => t.p);
}
