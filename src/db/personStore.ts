import { useSyncExternalStore } from 'react';
import type { Person, PersonInput } from '../types/person';
import {
  addPerson,
  bulkAddPersons,
  bulkAddPersonsResolvingRues,
  deleteAllPersons,
  deletePerson,
  getPersons,
  searchByNom,
  updatePerson,
} from './database';
import { refreshRues } from './rueStore';
import { getTourneeActiveSnapshot, resoudreTourneeActive } from './tourneeStore';

/**
 * Store en mémoire au-dessus d'IndexedDB.
 *
 * - IndexedDB = source de vérité (toutes les écritures y passent).
 * - `cache` = copie locale utilisée par le preshot pour rester instantané.
 *
 * Après CHAQUE écriture (ajout / modification / suppression / import), le cache
 * est rechargé depuis IndexedDB puis tous les abonnés (SearchPage, DatabasePage)
 * sont notifiés — la recherche voit donc la nouvelle base immédiatement, sans
 * rechargement de page, sans timer et sans polling.
 *
 * v3 : le cache ne contient QUE la tournée active (`cacheTourneeId`). Les
 * écritures visent cette même tournée, celle dont les données sont
 * affichées ; la couche de données revérifie tout dans sa transaction.
 */

let cache: Person[] = [];
let cacheTourneeId: string | null = null;
let loaded = false;
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

async function reloadFromDB(): Promise<void> {
  const tourneeId = await resoudreTourneeActive();
  const persons = await getPersons(tourneeId);
  // Changement de tournée pendant le chargement : résultat obsolète, on
  // recharge plutôt que d'afficher les données de la mauvaise tournée.
  if (getTourneeActiveSnapshot() !== tourneeId) return reloadFromDB();
  cache = persons;
  cacheTourneeId = tourneeId;
  loaded = true;
  emit();
}

/** Tournée dont les données sont actuellement chargées (`null` avant chargement). */
export function getCurrentTourneeId(): string | null {
  return cacheTourneeId;
}

/**
 * Tournée visée par une écriture : celle dont les données sont chargées ;
 * avant tout chargement, la tournée active résolue (sans notifier les
 * abonnés — le rechargement qui suit l'écriture s'en charge).
 */
async function tourneeCourante(): Promise<string> {
  return cacheTourneeId ?? (await resoudreTourneeActive());
}

/** Recharge le cache depuis IndexedDB (dédoublonne les appels concurrents). */
export function refreshPersons(): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = reloadFromDB().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/** Charge le cache une seule fois si ce n'est pas déjà fait / en cours. */
export function ensurePersonsLoaded(): void {
  if (loaded || inFlight) return;
  void refreshPersons();
}

export function subscribePersons(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getPersonsSnapshot(): Person[] {
  return cache;
}

export function arePersonsLoaded(): boolean {
  return loaded;
}

/** Hook : liste des personnes, toujours synchronisée avec IndexedDB. */
export function usePersons(): Person[] {
  return useSyncExternalStore(subscribePersons, getPersonsSnapshot, getPersonsSnapshot);
}

// ---- Écritures : IndexedDB d'abord, puis resynchronisation du cache ----

/** Recherche principale dans la tournée chargée. */
export async function searchPersonsByNom(query: string): Promise<Person[]> {
  return searchByNom(await tourneeCourante(), query);
}

export async function addPersonSynced(input: PersonInput): Promise<Person> {
  const person = await addPerson(await tourneeCourante(), input);
  await refreshPersons();
  return person;
}

export async function updatePersonSynced(person: Person): Promise<void> {
  await updatePerson(await tourneeCourante(), person);
  await refreshPersons();
}

export async function deletePersonSynced(id: string): Promise<void> {
  await deletePerson(await tourneeCourante(), id);
  await refreshPersons();
}

export async function bulkAddPersonsSynced(inputs: PersonInput[]): Promise<number> {
  const count = await bulkAddPersons(await tourneeCourante(), inputs);
  await refreshPersons();
  return count;
}

/**
 * Import CSV : ajoute plusieurs personnes en résolvant/créant automatiquement
 * leur rue à partir de l'adresse (voir `bulkAddPersonsResolvingRues`), puis
 * resynchronise À LA FOIS le cache des personnes ET celui des rues — les
 * nouvelles rues apparaissent donc immédiatement dans « Gérer les rues » et
 * dans le sélecteur du formulaire « Ajouter une personne », sans rechargement
 * de page.
 */
export async function bulkImportPersonsSynced(
  inputs: PersonInput[],
): Promise<{ count: number; ruesCreated: number }> {
  const result = await bulkAddPersonsResolvingRues(await tourneeCourante(), inputs);
  await Promise.all([refreshPersons(), refreshRues()]);
  return result;
}

/**
 * Supprime TOUTES les personnes de la tournée chargée UNIQUEMENT (jamais les
 * rues, jamais une autre tournée), puis resynchronise le cache.
 */
export async function deleteAllPersonsSynced(): Promise<void> {
  await deleteAllPersons(await tourneeCourante());
  await refreshPersons();
}

/** Réinitialise l'état du store (tests uniquement). */
export function __resetPersonStoreForTests(): void {
  cache = [];
  cacheTourneeId = null;
  loaded = false;
  inFlight = null;
  listeners.clear();
}
