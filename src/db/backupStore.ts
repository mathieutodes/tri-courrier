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
// v1 : store `sauvegardes` (copies d'avant migration)
// v2 : ajout ADDITIF du store `copies` (copies complètes d'avant suppression)
const BACKUP_DB_VERSION = 2;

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

/**
 * Copie de sécurité COMPLÈTE conservée sur l'appareil (fichier de
 * sauvegarde complète, tel quel), créée avant une opération destructive.
 * Récupérable depuis « Sauvegarde et restauration ». Jamais supprimée.
 */
export interface CopieSecurite {
  id: string;
  type: 'avant-suppression' | 'avant-synchronisation' | 'avant-migration';
  creeLe: string;
  /** Contenu exact du fichier de sauvegarde complète (JSON). */
  json: string;
  /** Empreinte des données sauvegardées (voir db/empreintes.ts). */
  empreinte: string;
  /** Contexte lisible (ex. tournée dont la suppression est préparée). */
  contexte: { tourneeId: string; nomTournee: string } | { raison: string } | null;
  resume: { tournees: number; destinataires: number; rues: number };
}

interface BackupDB extends DBSchema {
  sauvegardes: { key: string; value: SauvegardeMigration };
  copies: { key: string; value: CopieSecurite };
}

function ouvrir(): Promise<IDBPDatabase<BackupDB>> {
  return openDB<BackupDB>(BACKUP_DB_NAME, BACKUP_DB_VERSION, {
    upgrade(db) {
      // Strictement additif : rien n'est jamais supprimé ni vidé.
      if (!db.objectStoreNames.contains('sauvegardes')) {
        db.createObjectStore('sauvegardes', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('copies')) {
        db.createObjectStore('copies', { keyPath: 'id' });
      }
    },
  });
}

/**
 * Enregistre une copie de sécurité complète puis la RELIT depuis une
 * nouvelle connexion et la compare à l'identique. Lève une erreur si
 * l'écriture ou la relecture échoue : l'opération protégée ne doit alors
 * pas avoir lieu.
 */
export async function enregistrerCopieSecuriteVerifiee(
  copie: Omit<CopieSecurite, 'id' | 'creeLe'>,
): Promise<CopieSecurite> {
  const creeLe = new Date().toISOString();
  const complete: CopieSecurite = {
    ...copie,
    id: `${copie.type}_${creeLe}_${Math.random().toString(36).slice(2, 8)}`,
    creeLe,
  };
  const db = await ouvrir();
  try {
    const tx = db.transaction('copies', 'readwrite');
    await tx.store.add(complete);
    await tx.done;
  } finally {
    db.close();
  }
  const relue = await lireCopieSecurite(complete.id);
  if (__migrationTestHooks.corruptBackupReadback && relue) relue.json = '';
  if (!relue || canonicalJSON(relue) !== canonicalJSON(complete)) {
    throw new Error('La relecture de la copie de sécurité ne correspond pas à la copie enregistrée.');
  }
  return complete;
}

export async function lireCopieSecurite(id: string): Promise<CopieSecurite | undefined> {
  const db = await ouvrir();
  try {
    return await db.get('copies', id);
  } finally {
    db.close();
  }
}

/** Copies de sécurité de l'appareil, de la plus récente à la plus ancienne. */
export async function listerCopiesSecurite(): Promise<CopieSecurite[]> {
  const db = await ouvrir();
  try {
    const all = await db.getAll('copies');
    return all.sort((a, b) => b.creeLe.localeCompare(a.creeLe));
  } finally {
    db.close();
  }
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
