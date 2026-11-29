/**
 * Points d'injection de pannes, UNIQUEMENT pour les tests de migration
 * (aucun effet en usage normal : tout est `undefined`). Permettent de
 * vérifier l'annulation de la transaction et l'arrêt sur échec de
 * sauvegarde sans simuler tout IndexedDB.
 */
export const __migrationTestHooks: {
  /** Appelé entre la sauvegarde vérifiée et l'ouverture en v3. */
  afterBackup?: () => Promise<void>;
  /** Fausse la relecture de vérification de la sauvegarde. */
  corruptBackupReadback?: boolean;
  /** Lève une erreur APRÈS les écritures de migration, avant le journal. */
  failAfterMigrationWrites?: boolean;
  /** Lève une erreur après les écritures d'un import (atomicité). */
  failDuringImport?: boolean;
  /** Lève une erreur après les écritures d'une restauration (atomicité). */
  failDuringRestore?: boolean;
} = {};
