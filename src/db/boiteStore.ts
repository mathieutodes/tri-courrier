import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { useSyncExternalStore } from 'react';
import type { Boite } from '../types/boite';
import type { PlanColonne } from '../plan/modele';
import { estUuid, newId } from './schema';
import { signalerModificationLocale } from './database';

/**
 * Boîtes aux lettres (contrôle par adresse), dans une base IndexedDB
 * SÉPARÉE (`tri-courrier-boites`) : la base des destinataires, son schéma et
 * sa version ne sont jamais modifiés (aucune migration de production).
 * Les occupants restent des destinataires ordinaires (`boiteId`).
 *
 * Version 2 (ADDITIVE) : store `planColonnes`, le plan facultatif des boîtes
 * d'une adresse (une ligne par colonne). Le store `boites` est inchangé.
 */

export const BOITES_DB_NAME = 'tri-courrier-boites';

interface BoitesDB extends DBSchema {
  boites: { key: string; value: Boite; indexes: { tourneeId: string } };
  planColonnes: { key: string; value: PlanColonne; indexes: { tourneeId: string } };
}

let dbPromise: Promise<IDBPDatabase<BoitesDB>> | null = null;

function ouvrir(): Promise<IDBPDatabase<BoitesDB>> {
  dbPromise ??= openDB<BoitesDB>(BOITES_DB_NAME, 2, {
    upgrade(db) {
      if (!db.objectStoreNames.contains('boites')) {
        db.createObjectStore('boites', { keyPath: 'id' }).createIndex('tourneeId', 'tourneeId');
      }
      if (!db.objectStoreNames.contains('planColonnes')) {
        db.createObjectStore('planColonnes', { keyPath: 'id' }).createIndex('tourneeId', 'tourneeId');
      }
    },
    blocking() {
      void dbPromise?.then((d) => d.close());
      dbPromise = null;
    },
  });
  return dbPromise;
}

export async function lireToutesLesBoites(): Promise<Boite[]> {
  const db = await ouvrir();
  return db.getAll('boites');
}

export async function lireBoites(tourneeId: string): Promise<Boite[]> {
  const db = await ouvrir();
  return db.getAllFromIndex('boites', 'tourneeId', tourneeId);
}

/** Écriture faite par l'utilisateur (déclenche la synchronisation). */
export async function enregistrerBoite(b: Boite): Promise<Boite> {
  if (!estUuid(b.id) || !estUuid(b.tourneeId)) throw new Error('Identifiant de boîte invalide.');
  const db = await ouvrir();
  const existante = await db.get('boites', b.id);
  if (existante && existante.tourneeId !== b.tourneeId) throw new Error('Une boîte ne peut pas changer de tournée.');
  await db.put('boites', b);
  signalerModificationLocale();
  await rafraichirBoites();
  return b;
}

/** Fusion / détachement : boîtes écrites et boîtes retirées en UNE transaction. */
export async function remplacerBoites(ecrire: Boite[], retirer: string[]): Promise<void> {
  const db = await ouvrir();
  const tx = db.transaction('boites', 'readwrite');
  for (const b of ecrire) await tx.store.put(b);
  for (const id of retirer) await tx.store.delete(id);
  await tx.done;
  signalerModificationLocale();
  await rafraichirBoites();
}

export function nouvelleBoite(tourneeId: string, champs: Partial<Boite> & { adresse: string }): Boite {
  return {
    id: newId(),
    tourneeId,
    numeroRue: null,
    rueId: null,
    panneau: null,
    colonne: null,
    logement: null,
    etat: 'a-verifier',
    verifieLe: null,
    signature: null,
    controleCompletLe: null,
    nbAjoutes: 0,
    nbModifies: 0,
    nbRetires: 0,
    ...champs,
  };
}

/**
 * Restauration (sauvegarde complète) : boîtes écrites en une transaction,
 * relues et vérifiées, puis signalées pour synchronisation.
 */
export async function restaurerBoites(boites: Boite[]): Promise<void> {
  if (boites.length === 0) return;
  const db = await ouvrir();
  const tx = db.transaction('boites', 'readwrite');
  for (const b of boites) await tx.store.put(b);
  await tx.done;
  const relues = await Promise.all(boites.map((b) => db.get('boites', b.id)));
  if (relues.some((r, i) => !r || JSON.stringify(r) !== JSON.stringify(boites[i]))) {
    throw new Error('Vérification des boîtes aux lettres restaurées échouée.');
  }
  signalerModificationLocale();
  await rafraichirBoites();
}

/** Données reçues du serveur (synchronisation) : jamais signalées comme modification locale. */
export async function appliquerBoitesSynchronisees(
  ecrire: Boite[],
  supprimer: string[],
  tourneesSupprimees: string[],
  plans: { ecrire: PlanColonne[]; supprimer: string[] } = { ecrire: [], supprimer: [] },
): Promise<void> {
  if (ecrire.length + supprimer.length + tourneesSupprimees.length + plans.ecrire.length + plans.supprimer.length === 0) return;
  const db = await ouvrir();
  const tx = db.transaction(['boites', 'planColonnes'], 'readwrite');
  const sb = tx.objectStore('boites');
  const sp = tx.objectStore('planColonnes');
  for (const b of ecrire) await sb.put(b);
  for (const id of supprimer) await sb.delete(id);
  for (const l of plans.ecrire) await sp.put(l);
  for (const id of plans.supprimer) await sp.delete(id);
  for (const t of tourneesSupprimees) {
    for (const id of await sb.index('tourneeId').getAllKeys(t)) await sb.delete(id);
    for (const id of await sp.index('tourneeId').getAllKeys(t)) await sp.delete(id);
  }
  await tx.done;
  await rafraichirBoites();
}

// ---------- Plan des boîtes (colonnes) ----------

export async function lireToutesLesColonnesPlan(): Promise<PlanColonne[]> {
  const db = await ouvrir();
  return db.getAll('planColonnes');
}

/**
 * Écriture faite par l'utilisateur : toutes les colonnes données en UNE
 * transaction (un déplacement ou une configuration n'est jamais à moitié
 * enregistré), puis synchronisation.
 */
export async function enregistrerColonnesPlan(lignes: PlanColonne[]): Promise<void> {
  if (lignes.length === 0) return;
  for (const l of lignes) {
    if (!estUuid(l.id) || !estUuid(l.tourneeId)) throw new Error('Identifiant de plan invalide.');
    if (!Number.isInteger(l.colonne) || l.colonne < 1 || l.colonne > 16) throw new Error('Colonne de plan invalide.');
  }
  const db = await ouvrir();
  const tx = db.transaction('planColonnes', 'readwrite');
  for (const l of lignes) {
    const existante = await tx.store.get(l.id);
    if (existante && existante.tourneeId !== l.tourneeId) throw new Error('Un plan ne peut pas changer de tournée.');
    await tx.store.put(l);
  }
  await tx.done;
  signalerModificationLocale();
  await rafraichirBoites();
}

/** Restauration (sauvegarde complète) : colonnes écrites puis relues et vérifiées. */
export async function restaurerColonnesPlan(lignes: PlanColonne[]): Promise<void> {
  if (lignes.length === 0) return;
  const db = await ouvrir();
  const tx = db.transaction('planColonnes', 'readwrite');
  for (const l of lignes) await tx.store.put(l);
  await tx.done;
  const relues = await Promise.all(lignes.map((l) => db.get('planColonnes', l.id)));
  if (relues.some((r, i) => !r || JSON.stringify(r) !== JSON.stringify(lignes[i]))) {
    throw new Error('Vérification du plan des boîtes restauré échouée.');
  }
  signalerModificationLocale();
  await rafraichirBoites();
}

// ---------- État réactif (écrans) ----------

let cache: Boite[] = [];
let cachePlans: PlanColonne[] = [];
let charge = false;
const ecouteurs = new Set<() => void>();

export async function rafraichirBoites(): Promise<void> {
  try {
    [cache, cachePlans] = await Promise.all([lireToutesLesBoites(), lireToutesLesColonnesPlan()]);
  } catch {
    cache = [];
    cachePlans = [];
  }
  charge = true;
  for (const e of ecouteurs) e();
}

function abonner(e: () => void): () => void {
  ecouteurs.add(e);
  if (!charge) void rafraichirBoites();
  return () => {
    ecouteurs.delete(e);
  };
}

const lireCache = () => cache;
const lireCachePlans = () => cachePlans;

/** Toutes les boîtes connues de ce téléphone (filtrer par tournée à l'usage). */
export function useBoites(): Boite[] {
  return useSyncExternalStore(abonner, lireCache, lireCache);
}

/** Colonnes de plan connues de ce téléphone (filtrer par tournée et adresse à l'usage). */
export function useColonnesPlan(): PlanColonne[] {
  return useSyncExternalStore(abonner, lireCachePlans, lireCachePlans);
}

/** Tests uniquement. */
export function __resetBoitesForTests(): void {
  cache = [];
  cachePlans = [];
  charge = false;
  void dbPromise?.then((d) => d.close());
  dbPromise = null;
}
