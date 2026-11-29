import { useSyncExternalStore } from 'react';
import type { Rue } from '../types/rue';
import { addRue, deleteRue, getRues, updateRue } from './database';
import { DataLayerError } from './errors';
import {
  getTourneeActiveSnapshot,
  participerAuChangementDeTournee,
  resoudreTourneeActive,
} from './tourneeStore';

/**
 * Store en mémoire des rues, même principe que `personStore` :
 * IndexedDB = source de vérité, `cache` = copie locale, resynchronisation +
 * notification après chaque écriture. Aucun timer, aucun polling, aucun réseau.
 * v3 : uniquement les rues de la tournée active ; vidé au changement de
 * tournée ; écritures explicitement rattachées à leur tournée.
 */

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

export function refreshRues(): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = reloadFromDB().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

export function ensureRuesLoaded(): void {
  if (loaded || inFlight) return;
  void refreshRues().catch(() => {});
}

/** Vide le cache (changement de tournée). */
export function invalidateRues(): void {
  cache = [];
  cacheTourneeId = null;
  loaded = false;
  emit();
}

participerAuChangementDeTournee({
  avant: invalidateRues,
  apres: () => refreshRues().catch(() => {}),
});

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

/** Tournée dont les rues sont chargées (`null` sinon). */
export function getRuesTourneeId(): string | null {
  return cacheTourneeId;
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

function exigerTourneeActive(tourneeId: string): void {
  const active = getTourneeActiveSnapshot();
  if (active !== null && tourneeId !== active) {
    throw new DataLayerError(
      'tournee-changee',
      'La tournée active a changé depuis l’ouverture de cet écran : rien n’a été enregistré.',
    );
  }
}

// ---- Écritures : IndexedDB d'abord, puis resynchronisation ----

export async function addRueSynced(tourneeId: string, nom: string): Promise<Rue> {
  exigerTourneeActive(tourneeId);
  const rue = await addRue(tourneeId, nom);
  await refreshRues();
  return rue;
}

export async function updateRueSynced(tourneeId: string, rue: Rue): Promise<void> {
  exigerTourneeActive(tourneeId);
  await updateRue(tourneeId, rue);
  await refreshRues();
}

export async function deleteRueSynced(tourneeId: string, id: string): Promise<void> {
  exigerTourneeActive(tourneeId);
  await deleteRue(tourneeId, id);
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
