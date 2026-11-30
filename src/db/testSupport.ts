/**
 * Outils de TEST de la couche de données (jamais importés par l'application).
 * IndexedDB réaliste (transactions, mises à niveau de version, index) via
 * `fake-indexeddb`, réinitialisé avant chaque test. Données FICTIVES uniquement.
 */
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { openDB } from 'idb';
import { normalizeText } from '../utils/normalizeText';
import { __resetConnexionForTests, getDB, getEtatBase } from './connection';
import { DB_NAME, type StoredPerson, type StoredRue } from './schema';
import { __migrationTestHooks } from './testHooks';
import { __resetTourneeStoreForTests } from './tourneeStore';
import { __resetBoitesForTests } from './boiteStore';

type Brut = Record<string, unknown>;

/** Nouvel IndexedDB vide + état des modules remis à zéro (= appareil neuf). */
export function reinitialiserIndexedDB(): void {
  __resetConnexionForTests();
  __resetTourneeStoreForTests();
  for (const k of Object.keys(__migrationTestHooks)) {
    delete (__migrationTestHooks as Record<string, unknown>)[k];
  }
  __resetBoitesForTests();
  globalThis.indexedDB = new IDBFactory();
}

/** Simule un redémarrage de l'application (même IndexedDB, modules réinitialisés). */
export function redemarrerApplication(): void {
  __resetConnexionForTests();
  __resetTourneeStoreForTests();
}

/**
 * Crée une base HÉRITÉE exactement comme la V1 (store `persons`) ou la V2
 * (`persons` + `rues`) l'auraient fait, avec des enregistrements bruts.
 */
export async function creerBaseHeritee(
  version: 1 | 2,
  donnees: { persons?: Brut[]; rues?: Brut[] } = {},
): Promise<void> {
  const db = await openDB(DB_NAME, version, {
    upgrade(d, oldVersion) {
      if (oldVersion < 1) {
        d.createObjectStore('persons', { keyPath: 'id' }).createIndex('nomNormalise', 'nomNormalise');
      }
      if (oldVersion < 2 && version >= 2) {
        d.createObjectStore('rues', { keyPath: 'id' }).createIndex('nomNormalise', 'nomNormalise');
      }
    },
  });
  const stores = version >= 2 ? ['persons', 'rues'] : ['persons'];
  const tx = db.transaction(stores, 'readwrite');
  for (const p of donnees.persons ?? []) await tx.objectStore('persons').put(p);
  if (version >= 2) for (const r of donnees.rues ?? []) await tx.objectStore('rues').put(r);
  await tx.done;
  db.close();
}

/** Ouvre la base (migration comprise) et renvoie l'id de la tournée principale. */
export async function tourneePrincipale(): Promise<string> {
  await getDB();
  const journal = getEtatBase().journal;
  if (!journal) throw new Error('Journal de migration absent');
  return journal.tourneePrincipaleId;
}

/** Fiche brute au format historique (sans tournée). */
export function personneBrute(id: string, nom: string, extra: Brut = {}): Brut {
  return {
    id,
    nom,
    nomNormalise: normalizeText(nom),
    prenom: null,
    adresse: `1 Rue ${nom}`,
    colonne: 1,
    panneau: null,
    ...extra,
  };
}

export function rueBrute(id: string, nom: string): Brut {
  return { id, nom, nomNormalise: normalizeText(nom) };
}

/** Écrit DIRECTEMENT une rue v3 (préparation de test, hors API). */
export async function seedRueV3(tourneeId: string, id: string, nom: string): Promise<void> {
  const db = await getDB();
  const rue: StoredRue = { id, nom, nomNormalise: normalizeText(nom), tourneeId };
  await db.put('rues', rue);
}

/** Écrit DIRECTEMENT une fiche v3 (préparation de test, hors API). */
export async function seedPersonV3(tourneeId: string, brut: Brut): Promise<void> {
  const db = await getDB();
  await db.put('persons', { ...brut, tourneeId } as unknown as StoredPerson);
}

/** Lecture brute d'un store v3 (vérifications champ par champ). */
export async function lireBrut(store: 'persons' | 'rues' | 'tournees'): Promise<Brut[]> {
  const db = await getDB();
  return (await db.getAll(store)) as unknown as Brut[];
}
