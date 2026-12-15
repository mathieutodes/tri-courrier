import type { PlanColonne } from '../plan/modele';
import type { Boite } from '../types/boite';
import type { Person } from '../types/person';
import type { Rue } from '../types/rue';
import type { Tournee } from '../types/tournee';
import { empreinte } from './integrity';

/**
 * Empreintes de contenu (FNV-1a du JSON canonique), indépendantes de
 * l'ordre de lecture. Utilisées pour prouver qu'une copie de sécurité ou un
 * export correspond EXACTEMENT aux données au moment d'une suppression —
 * vérification faite dans la transaction même de la suppression.
 */

export interface DonneesCompletes {
  tournees: Tournee[];
  rues: (Rue & { tourneeId: string })[];
  destinataires: (Person & { tourneeId: string })[];
  /** Boîtes aux lettres (base séparée) : hors empreintes et sauvegardes. */
  boites?: Boite[];
  /** Plan des boîtes (même base séparée) : hors empreintes, sauvegardé à part. */
  planColonnes?: PlanColonne[];
}

const parId = <T extends { id: string }>(a: T, b: T) => a.id.localeCompare(b.id);

export function trierDonnees(d: DonneesCompletes): DonneesCompletes {
  return {
    tournees: [...d.tournees].sort(parId),
    rues: [...d.rues].sort(parId),
    destinataires: [...d.destinataires].sort(parId),
  };
}

/** Empreinte de TOUTE la base (tournées, rues, destinataires). */
export function empreinteDonnees(d: DonneesCompletes): string {
  const t = trierDonnees(d);
  return empreinte({ tournees: t.tournees, rues: t.rues, destinataires: t.destinataires });
}

/** Empreinte du contenu d'UNE tournée (tournée, rues, destinataires). */
export function empreinteTournee(tournee: Tournee, rues: Rue[], persons: Person[]): string {
  return empreinte({
    tournee: { id: tournee.id, nom: tournee.nom, creeLe: tournee.creeLe },
    rues: [...rues].sort(parId),
    destinataires: [...persons].sort(parId),
  });
}
