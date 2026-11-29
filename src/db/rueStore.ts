import { useSyncExternalStore } from 'react';
import type { Rue } from '../types/rue';
import { addRue, deleteRue, getRues, updateRue } from './database';
import { getTourneeActiveSnapshot, resoudreTourneeActive } from './tourneeStore';

/**
 * Store en mémoire des rues, même principe que `personStore` :
 * IndexedDB = source de vérité, `cache` = copie locale, resynchronisation +
 * notification après chaque écriture. Aucun timer, aucun polling, aucun réseau.
 */

// v3 : uniquement les rues de la tournée active (voir personStore).
let cache: Rue[] = [];
let cacheTourneeId: string | null = null;
let loaded = false;
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

async function reloadFromDB(): Promise<void> {
  const tourneeId = await resoudreTourneeActive();
  const rues = await getRues(tourneeId);
  if (getTourneeActiveSnapshot() !== tourneeId) return reloadFromDB();
  cache = rues;
  cacheTourneeId = tourneeId;
  loaded = true;
  emit();
}

/**
 * Tournée visée par une écriture : celle dont les données sont chargées ;
 * avant tout chargement, la tournée active résolue (sans notifier les
 * abonnés — le rechargement qui suit l'écriture s'en charge).
 */
async function tourneeCourante(): Promise<string> {
  return cacheTourneeId ?? (await resoudreTourneeActive());
}

export function refreshRues(): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = reloadFromDB().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

export function ensureRuesLoaded(): void {
  if (loaded || inFlight) return;
  void refreshRues();
}

/**
 * `true` dès que le premier chargement depuis IndexedDB s'est terminé (au
 * moins une fois). Sert à distinguer « pas encore chargé » de « chargé mais
 * vide » — voir `DatabasePage` : on n'ouvre jamais un formulaire de
 * modification tant que ce store n'est pas prêt, pour ne jamais lui passer
 * une liste de rues temporairement vide.
 */
export function areRuesLoaded(): boolean {
  return loaded;
}

export function subscribeRues(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getRuesSnapshot(): Rue[] {
  return cache;
}

/** Hook : liste des rues, toujours synchronisée avec IndexedDB. */
export function useRues(): Rue[] {
  return useSyncExternalStore(subscribeRues, getRuesSnapshot, getRuesSnapshot);
}

// ---- Écritures : IndexedDB d'abord, puis resynchronisation ----

export async function addRueSynced(nom: string): Promise<Rue> {
  const rue = await addRue(await tourneeCourante(), nom);
  await refreshRues();
  return rue;
}

export async function updateRueSynced(rue: Rue): Promise<void> {
  await updateRue(await tourneeCourante(), rue);
  await refreshRues();
}

export async function deleteRueSynced(id: string): Promise<void> {
  await deleteRue(await tourneeCourante(), id);
  await refreshRues();
}

/** Réinitialise l'état du store (tests uniquement). */
export function __resetRueStoreForTests(): void {
  cache = [];
  cacheTourneeId = null;
  loaded = false;
  inFlight = null;
  listeners.clear();
}
