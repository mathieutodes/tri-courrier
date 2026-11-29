import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { canonicalJSON, empreinte } from './integrity';
import { __migrationTestHooks } from './testHooks';

/**
 * Sauvegardes de sécurité, dans une base IndexedDB SÉPARÉE
 * (`tri-courrier-sauvegardes`) : jamais ouverte en écriture par le reste de
 * l'application, et AUCUNE fonction de suppression n'existe — une sauvegarde
 * de migration n'est jamais effacée automatiquement.
 */
export const BACKUP_DB_NAME = 'tri-courrier-sauvegardes';
const BACKUP_DB_VERSION = 1;

type Brut = Record<string, unknown>;

export interface InstantaneDonnees {
  versionSource: number;
  installationVierge: boolean;
  persons: Brut[];
  rues: Brut[];
}

export interface SauvegardeMigration extends InstantaneDonnees {
  id: string;
  type: 'pre-migration-v3';
  base: 'tri-courrier';
  creeLe: string;
  empreinte: string;
}

interface BackupDB extends DBSchema {
  sauvegardes: { key: string; value: SauvegardeMigration };
}

function ouvrir(): Promise<IDBPDatabase<BackupDB>> {
  return openDB<BackupDB>(BACKUP_DB_NAME, BACKUP_DB_VERSION, {
    upgrade(db) {
      if (!db.objectStoreNames.contains('sauvegardes')) {
        db.createObjectStore('sauvegardes', { keyPath: 'id' });
      }
    },
  });
}

/**
 * Écrit une copie COMPLÈTE et brute (tous les champs, UUID compris) des
 * données, puis la RELIT depuis une nouvelle connexion et la compare champ
 * par champ. Lève une erreur si l'écriture ou la vérification échoue : la
 * migration ne doit alors pas commencer.
 */
export async function creerSauvegardeVerifiee(
  instantane: InstantaneDonnees,
): Promise<SauvegardeMigration> {
  const creeLe = new Date().toISOString();
  const sauvegarde: SauvegardeMigration = {
    ...instantane,
    id: `pre-migration-v3_${creeLe}_${Math.random().toString(36).slice(2, 8)}`,
    type: 'pre-migration-v3',
    base: 'tri-courrier',
    creeLe,
    empreinte: empreinte({ persons: instantane.persons, rues: instantane.rues }),
  };

  const db = await ouvrir();
  try {
    const tx = db.transaction('sauvegardes', 'readwrite');
    await tx.store.add(sauvegarde);
    await tx.done;
  } finally {
    db.close();
  }

  const relecture = await lireSauvegarde(sauvegarde.id);
  if (__migrationTestHooks.corruptBackupReadback && relecture) relecture.persons = [];
  if (!relecture || canonicalJSON(relecture) !== canonicalJSON(sauvegarde)) {
    throw new Error('La relecture de la sauvegarde ne correspond pas aux données sauvegardées.');
  }
  return sauvegarde;
}

export async function lireSauvegarde(id: string): Promise<SauvegardeMigration | undefined> {
  const db = await ouvrir();
  try {
    return await db.get('sauvegardes', id);
  } finally {
    db.close();
  }
}

/** Toutes les sauvegardes, de la plus ancienne à la plus récente. */
export async function listerSauvegardes(): Promise<SauvegardeMigration[]> {
  const db = await ouvrir();
  try {
    const all = await db.getAll('sauvegardes');
    return all.sort((a, b) => a.creeLe.localeCompare(b.creeLe));
  } finally {
    db.close();
  }
}

/**
 * Fichier JSON de récupération (voir docs/MIGRATION-V3.md) : contenu brut
 * intégral de la sauvegarde. `destinataires` reprend le format d'export V1
 * (tableau d'objets), réimportable tel quel.
 */
export function sauvegardeEnJSON(sauvegarde: SauvegardeMigration): string {
  return JSON.stringify(
    {
      format: 'tri-courrier-sauvegarde-migration',
      version: 1,
      sauvegardeId: sauvegarde.id,
      creeLe: sauvegarde.creeLe,
      versionSource: sauvegarde.versionSource,
      empreinte: sauvegarde.empreinte,
      destinataires: sauvegarde.persons,
      rues: sauvegarde.rues,
    },
    null,
    2,
  );
}
