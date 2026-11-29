import type { DBSchema, IDBPDatabase, IDBPTransaction, StoreNames } from 'idb';
import type { Person } from '../types/person';
import type { Rue } from '../types/rue';
import type { Tournee } from '../types/tournee';

export const DB_NAME = 'tri-courrier';
/**
 * v1 : store `persons`
 * v2 : ajout du store `rues`
 * v3 : tournées — stores `tournees` et `meta`, index `tourneeId` sur
 *      `persons` et `rues`, rattachement des données existantes à la
 *      « Tournée principale » (voir src/db/connection.ts et
 *      docs/MIGRATION-V3.md). Strictement additif : aucun store n'est
 *      supprimé, vidé ni renommé.
 */
export const DB_VERSION = 3;

export const META_JOURNAL_MIGRATION_V3 = 'migration-v3';
export const META_TOURNEE_ACTIVE = 'tournee-active';

/**
 * Personne stockée. `tourneeId` est OBLIGATOIRE en v3. Les champs ajoutés
 * au fil des versions restent facultatifs (anciennes fiches), normalisés en
 * lecture par `fromStored`.
 */
export interface StoredPerson
  extends Omit<
    Person,
    | 'numeroRue'
    | 'rueId'
    | 'logement'
    | 'reexpedition'
    | 'remarque'
    | 'reexpeditionDebut'
    | 'reexpeditionFin'
    | 'tourneeId'
  > {
  tourneeId: string;
  nomNormalise: string;
  numeroRue?: number | null;
  rueId?: string | null;
  logement?: string | null;
  reexpedition?: boolean;
  reexpeditionDebut?: unknown;
  reexpeditionFin?: unknown;
  remarque?: string | null;
}

export interface StoredRue extends Omit<Rue, 'tourneeId'> {
  tourneeId: string;
  nomNormalise: string;
}

export interface StoredTournee extends Tournee {
  nomNormalise: string;
}

export interface CompteurEnregistrements {
  destinataires: number;
  rues: number;
}

export interface AvertissementIntegrite {
  code: 'rue-introuvable';
  id: string;
  detail: string;
}

/** Journal écrit DANS la transaction de migration (preuve vérifiable). */
export interface JournalMigrationV3 {
  version: 3;
  statut: 'terminee';
  date: string;
  versionSource: number;
  installationVierge: boolean;
  tourneePrincipaleId: string;
  sauvegardeId: string;
  avant: CompteurEnregistrements;
  apres: CompteurEnregistrements;
  /** Références de rue déjà introuvables AVANT la migration (état toléré par la V1). */
  avertissements: AvertissementIntegrite[];
}

export interface TriCourrierDB extends DBSchema {
  persons: {
    key: string;
    value: StoredPerson;
    indexes: { nomNormalise: string; tourneeId: string };
  };
  rues: {
    key: string;
    value: StoredRue;
    indexes: { nomNormalise: string; tourneeId: string };
  };
  tournees: {
    key: string;
    value: StoredTournee;
    indexes: { nomNormalise: string };
  };
  /** Clés hors ligne : journal de migration, tournée active (préférence locale). */
  meta: {
    key: string;
    value: JournalMigrationV3 | string;
  };
}

export type TriCourrierDatabase = IDBPDatabase<TriCourrierDB>;

/**
 * Crée ce qui manque du schéma v3, de façon IDEMPOTENTE (selon ce qui
 * existe réellement, pas selon le numéro de version) : couvre une
 * installation vierge, une base v1 (sans `rues`) et une base v2.
 */
export function creerSchemaV3(
  db: TriCourrierDatabase,
  tx: IDBPTransaction<TriCourrierDB, StoreNames<TriCourrierDB>[], 'versionchange'>,
): void {
  const persons = db.objectStoreNames.contains('persons')
    ? tx.objectStore('persons')
    : db.createObjectStore('persons', { keyPath: 'id' });
  if (!persons.indexNames.contains('nomNormalise')) persons.createIndex('nomNormalise', 'nomNormalise');
  if (!persons.indexNames.contains('tourneeId')) persons.createIndex('tourneeId', 'tourneeId');

  const rues = db.objectStoreNames.contains('rues')
    ? tx.objectStore('rues')
    : db.createObjectStore('rues', { keyPath: 'id' });
  if (!rues.indexNames.contains('nomNormalise')) rues.createIndex('nomNormalise', 'nomNormalise');
  if (!rues.indexNames.contains('tourneeId')) rues.createIndex('tourneeId', 'tourneeId');

  if (!db.objectStoreNames.contains('tournees')) {
    const tournees = db.createObjectStore('tournees', { keyPath: 'id' });
    tournees.createIndex('nomNormalise', 'nomNormalise');
  }
  if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
}

export function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
}
