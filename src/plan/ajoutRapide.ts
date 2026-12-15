import type { Panneau } from '../types/person';
import { idPlanColonne } from './identifiant';
import type { PlanColonne } from './modele';

/**
 * Plan des boîtes produit par l'AJOUT RAPIDE (pur, sans accès aux données).
 * Un plan existant est COMPLÉTÉ, jamais recréé ni écrasé : un emplacement
 * déjà occupé reste tel quel (le nom reviendra « à positionner »), une boîte
 * déjà placée ailleurs n'est jamais placée deux fois.
 */
export interface ColonneAjout {
  panneau: Panneau | null;
  colonne: number;
  hauteur: number;
  noms: { personId: string; position: number | null }[];
}

export interface BoiteAjout {
  id: string;
  personIds: string[];
  panneau: Panneau | null;
  colonne: number;
}

export function planDepuisAjout(o: {
  tourneeId: string;
  adresse: string;
  colonnes: ColonneAjout[];
  /** Colonnes de plan existantes de l'adresse. */
  existantes: PlanColonne[];
  /** Boîte réelle déjà associée à chaque destinataire (fiche existante complétée). */
  boiteDe: Map<string, string | null | undefined>;
  nouvelId: () => string;
}): { lignes: PlanColonne[]; boites: BoiteAjout[]; nonPlaces: number } {
  const parId = new Map(o.existantes.map((l) => [l.id, l]));
  const dejaPlacees = new Set(o.existantes.flatMap((l) => l.emplacements.filter((e): e is string => e !== null)));
  const lignes: PlanColonne[] = [];
  const boites: BoiteAjout[] = [];
  let nonPlaces = 0;
  for (const c of o.colonnes) {
    const id = idPlanColonne(o.tourneeId, o.adresse, c.panneau, c.colonne);
    const ancienne = parId.get(id);
    // Colonne existante : sa capacité PHYSIQUE est conservée telle quelle (ni
    // réduite ni agrandie ; seule la configuration du plan la change). Les
    // boîtes déjà présentes occupent ces cases, elles ne s'y ajoutent pas.
    const base: (string | null)[] = ancienne && ancienne.emplacements.length > 0 ? [...ancienne.emplacements] : Array.from({ length: c.hauteur }, () => null);
    const groupes = new Map<number, string[]>();
    for (const n of c.noms) {
      if (n.position === null || n.position < 1 || n.position > base.length) {
        nonPlaces++;
        continue;
      }
      groupes.set(n.position, [...(groupes.get(n.position) ?? []), n.personId]);
    }
    let change = !ancienne || base.length !== ancienne.emplacements.length;
    for (const [position, ids] of [...groupes].sort((a, b) => a[0] - b[0])) {
      const uniques = [...new Set(ids)];
      const deja = uniques.length === 1 ? (o.boiteDe.get(uniques[0]) ?? `implicite:${uniques[0]}`) : null;
      if (deja !== null && base[position - 1] === deja) continue; // déjà à cette place
      if (base[position - 1] !== null) {
        nonPlaces += uniques.length;
        continue;
      }
      let cle: string | null = null;
      let boite: BoiteAjout | null = null;
      if (uniques.length === 1) {
        cle = o.boiteDe.get(uniques[0]) ?? `implicite:${uniques[0]}`;
      } else if (uniques.every((p) => !o.boiteDe.get(p))) {
        // Plusieurs noms dans la même boîte : une boîte réelle les réunit.
        boite = { id: o.nouvelId(), personIds: uniques, panneau: c.panneau, colonne: c.colonne };
        cle = boite.id;
      }
      if (cle === null || dejaPlacees.has(cle)) {
        nonPlaces += uniques.length;
        continue;
      }
      if (boite) boites.push(boite);
      dejaPlacees.add(cle);
      base[position - 1] = cle;
      change = true;
    }
    if (!change || base.length === 0) continue;
    lignes.push(
      ancienne
        ? { ...ancienne, emplacements: base }
        : { id, tourneeId: o.tourneeId, adresse: o.adresse, panneau: c.panneau, colonne: c.colonne, designation: null, emplacements: base },
    );
  }
  return { lignes, boites, nonPlaces };
}
