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
export const META_MIGRATION_STATUTS = 'migration-statuts-rfx-fsd';

/** Journal de la migration des mentions RFX (logement) / FSD (panneau). */
export interface JournalMigrationStatuts {
  date: string;
  /** Copie de sécurité complète faite AVANT la migration. */
  copieId: string;
  rfx: number;
  fsd: number;
  /** Réexpéditions activées par FSD mais dont la période est déjà terminée. */
  expirees: { id: string; nom: string }[];
}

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
  /** Statut RFX : présent uniquement lorsqu'il est activé. */
  rfx?: boolean;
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

/**
 * Historique d'une fusion de doublons faite SUR CET APPAREIL (mode local ou
 * tournée non partagée), dans le magasin `meta` existant (aucun changement
 * de structure) : lignes d'origine complètes, ligne finale, annulation.
 */
export interface HistoriqueFusionLocale {
  type: 'fusion-destinataires';
  id: string;
  tourneeId: string;
  le: string;
  conserve: string;
  retires: string[];
  originaux: Record<string, Record<string, unknown>>;
  apres: Record<string, unknown>;
  annuleeLe: string | null;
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
    value: JournalMigrationV3 | JournalMigrationStatuts | HistoriqueFusionLocale | string;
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

/**
 * UUID v4 TOUJOURS conforme (exigé par le serveur de synchronisation),
 * même hors contexte sécurisé (adresse http du réseau local), où
 * `crypto.randomUUID` n'existe pas : `crypto.getRandomValues` y est disponible.
 */
export function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const o = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(o);
  } else {
    for (let i = 0; i < 16; i++) o[i] = Math.floor(Math.random() * 256);
  }
  o[6] = (o[6] & 0x0f) | 0x40;
  o[8] = (o[8] & 0x3f) | 0x80;
  const h = [...o].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function estUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v);
}
