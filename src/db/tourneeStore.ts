import { listTournees, getTourneeActiveId } from './database';
import { DataLayerError } from './errors';

/**
 * Tournée active (étape 1 : résolution seulement, aucun écran de choix).
 *
 * Préférence LOCALE à l'appareil (store `meta`), jamais une donnée de
 * tournée. Si la tournée mémorisée n'existe plus (ou rien n'est mémorisé),
 * repli sur la première par ordre alphabétique — sans rien écrire.
 * Après la migration, il n'existe qu'une tournée (« Tournée principale ») :
 * l'application se comporte exactement comme avant.
 */

let tourneeActiveId: string | null = null;

export async function resoudreTourneeActive(): Promise<string> {
  const [tournees, memorisee] = await Promise.all([listTournees(), getTourneeActiveId()]);
  if (tournees.length === 0) {
    throw new DataLayerError('aucune-tournee', 'Aucune tournée disponible.');
  }
  const id = tournees.some((t) => t.id === memorisee) ? (memorisee as string) : tournees[0].id;
  tourneeActiveId = id;
  return id;
}

/** Dernière tournée active résolue (`null` avant le premier chargement). */
export function getTourneeActiveSnapshot(): string | null {
  return tourneeActiveId;
}

/** Tests uniquement. */
export function __resetTourneeStoreForTests(): void {
  tourneeActiveId = null;
}
