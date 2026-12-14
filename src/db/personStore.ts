import { useSyncExternalStore } from 'react';
import type { Person, PersonInput } from '../types/person';
import {
  addPerson,
  bulkAddPersons,
  bulkAddPersonsResolvingRues,
  definirRfx,
  deleteAllPersons,
  deletePerson,
  deplacerOccupants,
  getPersons,
  importerDansTournee,
  searchByNom,
  updatePerson,
  type DeplacementOccupants,
  type DestinationImport,
  type ResultatImport,
} from './database';
import { DataLayerError } from './errors';
import type { OptionsFusion } from '../services/fusionImport';
import { refreshRues } from './rueStore';
import {
  chargerTournees,
  getEtatTournees,
  getTourneeActiveSnapshot,
  participerAuChangementDeTournee,
  resoudreTourneeActive,
} from './tourneeStore';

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
 * v3 — cloisonnement :
 * - le cache ne contient QUE la tournée active (`cacheTourneeId`) ;
 * - au changement de tournée, il est VIDÉ avant que la nouvelle tournée ne
 *   devienne active (voir tourneeStore) : jamais de données mélangées ;
 * - chaque écriture reçoit EXPLICITEMENT sa tournée (celle de l'écran qui
 *   l'a préparée) et est refusée si ce n'est plus la tournée active
 *   (`tournee-changee`) ; la couche de données revérifie tout ensuite.
 */

export type StatutChargement = 'chargement' | 'pret' | 'erreur';

export interface EtatPersons {
  tourneeId: string | null;
  persons: Person[];
  statut: StatutChargement;
  erreur: unknown;
}

const ETAT_INITIAL: EtatPersons = { tourneeId: null, persons: [], statut: 'chargement', erreur: null };

let etat: EtatPersons = ETAT_INITIAL;
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function maj(partiel: Partial<EtatPersons>): void {
  etat = { ...etat, ...partiel };
  emit();
}

async function reloadFromDB(): Promise<void> {
  const tourneeId = await resoudreTourneeActive();
  const persons = await getPersons(tourneeId);
  // Changement de tournée pendant le chargement : résultat obsolète, on
  // recharge plutôt que d'afficher les données de la mauvaise tournée.
  if (getTourneeActiveSnapshot() !== tourneeId) return reloadFromDB();
  maj({ tourneeId, persons, statut: 'pret', erreur: null });
}

/** Recharge le cache depuis IndexedDB (dédoublonne les appels concurrents). */
export function refreshPersons(): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = reloadFromDB()
    .catch((e: unknown) => {
      // Jamais une liste vide présentée comme valide : l'erreur est exposée.
      maj({ tourneeId: null, persons: [], statut: 'erreur', erreur: e });
      throw e;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** Charge le cache une seule fois si ce n'est pas déjà fait / en cours. */
export function ensurePersonsLoaded(): void {
  if (etat.statut === 'pret' || inFlight) return;
  void refreshPersons().catch(() => {});
}

/** Vide le cache (changement de tournée) : état « chargement ». */
export function invalidatePersons(): void {
  maj({ tourneeId: null, persons: [], statut: 'chargement', erreur: null });
}

participerAuChangementDeTournee({
  avant: invalidatePersons,
  apres: () => refreshPersons().catch(() => {}),
});

export function subscribePersons(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getPersonsSnapshot(): Person[] {
  return etat.persons;
}

export function getEtatPersons(): EtatPersons {
  return etat;
}

export function arePersonsLoaded(): boolean {
  return etat.statut === 'pret';
}

/** Tournée dont les données sont actuellement chargées (`null` sinon). */
export function getCurrentTourneeId(): string | null {
  return etat.tourneeId;
}

/** Hook : liste des personnes de la tournée active, synchronisée avec IndexedDB. */
export function usePersons(): Person[] {
  return useSyncExternalStore(subscribePersons, getPersonsSnapshot, getPersonsSnapshot);
}

/** Hook : liste + tournée + statut de chargement (pour distinguer vide / chargement / erreur). */
export function usePersonsState(): EtatPersons {
  return useSyncExternalStore(subscribePersons, getEtatPersons, getEtatPersons);
}

/** Refuse toute écriture préparée pour une tournée qui n'est plus active. */
function exigerTourneeActive(tourneeId: string): void {
  const active = getTourneeActiveSnapshot();
  if (active !== null && tourneeId !== active) {
    throw new DataLayerError(
      'tournee-changee',
      'La tournée active a changé depuis l’ouverture de cet écran : rien n’a été enregistré.',
    );
  }
}

// ---- Lecture / écritures : IndexedDB d'abord, puis resynchronisation du cache ----

/** Recherche principale dans la tournée indiquée. */
export async function searchPersonsByNom(tourneeId: string, query: string): Promise<Person[]> {
  return searchByNom(tourneeId, query);
}

export async function addPersonSynced(tourneeId: string, input: PersonInput): Promise<Person> {
  exigerTourneeActive(tourneeId);
  const person = await addPerson(tourneeId, input);
  await refreshPersons();
  return person;
}

/**
 * Ajout dans une tournée CHOISIE dans le formulaire (éventuellement autre que
 * l'active, qui ne change pas). La tournée doit être accessible sur ce
 * téléphone ; la couche de données vérifie ensuite tournée et rue.
 */
export async function addPersonDansTournee(tourneeId: string, input: PersonInput): Promise<Person> {
  if (!getEtatTournees().tournees.some((t) => t.id === tourneeId)) {
    throw new DataLayerError('tournee-introuvable', 'Cette tournée n’est pas accessible.');
  }
  const person = await addPerson(tourneeId, input);
  if (tourneeId === getTourneeActiveSnapshot()) await refreshPersons();
  return person;
}

export async function updatePersonSynced(tourneeId: string, person: Person): Promise<void> {
  exigerTourneeActive(tourneeId);
  await updatePerson(tourneeId, person);
  await refreshPersons();
}

/**
 * Statut RFX depuis l'écran résultat (facteur compris, sans mot de passe
 * ADMIN) : enregistré sur ce téléphone immédiatement, même hors connexion,
 * puis synchronisé ; le serveur n'accepte que la tournée autorisée.
 */
export async function definirRfxSynced(tourneeId: string, id: string, rfx: boolean): Promise<Person> {
  const person = await definirRfx(tourneeId, id, rfx);
  if (tourneeId === getTourneeActiveSnapshot()) await refreshPersons();
  return person;
}

/** Fusion / détachement de boîtes : tous les occupants en une transaction. */
export async function deplacerOccupantsSynced(tourneeId: string, d: DeplacementOccupants): Promise<void> {
  exigerTourneeActive(tourneeId);
  await deplacerOccupants(tourneeId, d);
}

export async function deletePersonSynced(tourneeId: string, id: string): Promise<void> {
  exigerTourneeActive(tourneeId);
  await deletePerson(tourneeId, id);
  await refreshPersons();
}

export async function bulkAddPersonsSynced(tourneeId: string, inputs: PersonInput[]): Promise<number> {
  exigerTourneeActive(tourneeId);
  const count = await bulkAddPersons(tourneeId, inputs);
  await refreshPersons();
  return count;
}

/**
 * Import CSV : ajoute plusieurs personnes dans la tournée en résolvant/créant
 * automatiquement leur rue (voir `bulkAddPersonsResolvingRues`), puis
 * resynchronise À LA FOIS le cache des personnes ET celui des rues.
 */
export async function bulkImportPersonsSynced(
  tourneeId: string,
  inputs: PersonInput[],
): Promise<{ count: number; ruesCreated: number }> {
  exigerTourneeActive(tourneeId);
  const result = await bulkAddPersonsResolvingRues(tourneeId, inputs);
  await Promise.all([refreshPersons(), refreshRues()]);
  return result;
}

/**
 * Import avec DESTINATION choisie (tournée existante, éventuellement autre
 * que l'active, ou nouvelle tournée créée à la confirmation). Ajout
 * uniquement, atomique (voir `importerDansTournee`). Les caches ne sont
 * rechargés que si la destination est la tournée affichée.
 */
export async function importerDansTourneeSynced(
  destination: DestinationImport,
  inputs: PersonInput[],
  ruesSupplementaires: string[] = [],
  onProgres?: (faits: number, total: number) => void,
  options: OptionsFusion = {},
): Promise<ResultatImport> {
  const resultat = await importerDansTournee(destination, inputs, ruesSupplementaires, onProgres, options);
  if (resultat.tourneeCreee) await chargerTournees();
  if (resultat.tourneeId === getTourneeActiveSnapshot()) {
    await Promise.all([refreshPersons(), refreshRues()]);
  }
  return resultat;
}

/**
 * AJOUT RAPIDE (facteur compris) : destinataires d'une même adresse ajoutés
 * à la tournée ACTIVE par le moteur d'import existant — UNE transaction
 * (tout ou rien), fusion des doublons stricts, aucune valeur vide n'écrase
 * une donnée, rue rapprochée ou créée dans cette tournée uniquement. Jamais
 * de suppression ni de boîte aux lettres créée.
 */
export async function ajoutRapideSynced(tourneeId: string, inputs: PersonInput[]): Promise<ResultatImport> {
  exigerTourneeActive(tourneeId);
  const resultat = await importerDansTournee({ kind: 'existante', tourneeId }, inputs);
  await Promise.all([refreshPersons(), refreshRues()]);
  return resultat;
}

/**
 * Supprime TOUS les destinataires de la tournée indiquée UNIQUEMENT (jamais
 * les rues, jamais une autre tournée), puis resynchronise le cache.
 */
export async function deleteAllPersonsSynced(tourneeId: string): Promise<void> {
  exigerTourneeActive(tourneeId);
  await deleteAllPersons(tourneeId);
  await refreshPersons();
}

/** Réinitialise l'état du store (tests uniquement). */
export function __resetPersonStoreForTests(): void {
  etat = ETAT_INITIAL;
  inFlight = null;
  listeners.clear();
}
