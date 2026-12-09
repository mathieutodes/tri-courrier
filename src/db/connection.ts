import { openDB, type IDBPDatabase, type IDBPTransaction, type StoreNames } from 'idb';
import { NOM_TOURNEE_INITIALE } from '../types/tournee';
import { normalizeText } from '../utils/normalizeText';
import { creerSauvegardeVerifiee, type InstantaneDonnees } from './backupStore';
import { DataLayerError } from './errors';
import {
  comparerEnregistrements,
  verifierRelations,
  type Anomalie,
  type RapportIntegrite,
} from './integrity';
import {
  DB_NAME,
  DB_VERSION,
  META_JOURNAL_MIGRATION_V3,
  creerSchemaV3,
  newId,
  type AvertissementIntegrite,
  type JournalMigrationV3,
  type StoredTournee,
  type TriCourrierDB,
  type TriCourrierDatabase,
} from './schema';
import { __migrationTestHooks } from './testHooks';

/**
 * Ouverture de la base et migration v3 — voir docs/MIGRATION-V3.md.
 *
 * Séquence (à CHAQUE démarrage) :
 *  1. Sonde : ouverture SANS numéro de version pour lire la version réelle.
 *  2. Si version < 3 : lecture intégrale (persons + rues), SAUVEGARDE dans
 *     une base séparée, RELECTURE et comparaison champ par champ. Tout échec
 *     interrompt ici : la migration ne commence pas, la base reste intacte.
 *  3. Ouverture en v3 : la migration se déroule ENTIÈREMENT dans la
 *     transaction de mise à niveau (atomique). Toute incohérence => abandon
 *     de la transaction => la base reste en v2, données inchangées.
 *  4. Contrôle d'intégrité (relations tournée/rue/destinataire). La moindre
 *     anomalie BLOQUE les écritures (lecture toujours possible) ; aucun
 *     orphelin n'est rattaché silencieusement.
 */

export type PhaseBase =
  | 'fermee'
  | 'ouverture'
  | 'sauvegarde'
  | 'migration'
  | 'bloquee-par-autre-onglet'
  | 'prete'
  | 'ecritures-bloquees'
  | 'remplacee'
  | 'echec';

export interface EtatBase {
  phase: PhaseBase;
  erreur: DataLayerError | null;
  anomalies: Anomalie[];
  avertissements: AvertissementIntegrite[];
  journal: JournalMigrationV3 | null;
  /** Résultat de `navigator.storage.persist()` (indicatif, jamais une garantie). */
  stockagePersistant: boolean | null;
}

const ETAT_INITIAL: EtatBase = {
  phase: 'fermee',
  erreur: null,
  anomalies: [],
  avertissements: [],
  journal: null,
  stockagePersistant: null,
};

let etat: EtatBase = ETAT_INITIAL;
const ecouteurs = new Set<() => void>();

function majEtat(partiel: Partial<EtatBase>): void {
  etat = { ...etat, ...partiel };
  for (const e of ecouteurs) e();
}

export function getEtatBase(): EtatBase {
  return etat;
}

export function subscribeEtatBase(ecouteur: () => void): () => void {
  ecouteurs.add(ecouteur);
  return () => {
    ecouteurs.delete(ecouteur);
  };
}

/** Lève une erreur si les écritures ne sont pas autorisées (base non prête ou anomalie). */
export function exigerEcrituresAutorisees(): void {
  if (etat.phase === 'prete') return;
  if (etat.phase === 'ecritures-bloquees') {
    throw new DataLayerError(
      'ecritures-bloquees',
      `Écritures bloquées : ${etat.anomalies.length} anomalie(s) d'intégrité à résoudre.`,
    );
  }
  throw new DataLayerError('base-indisponible', `Base indisponible (état : ${etat.phase}).`);
}

let dbPromise: Promise<TriCourrierDatabase> | null = null;
let connexion: TriCourrierDatabase | null = null;

/** Connexion unique, ouverte (et migrée si nécessaire) au premier appel. */
export function getDB(): Promise<TriCourrierDatabase> {
  if (!dbPromise) dbPromise = ouvrirEtMigrer();
  return dbPromise;
}

function echec(erreur: DataLayerError): DataLayerError {
  majEtat({ phase: 'echec', erreur });
  return erreur;
}

async function lireInstantane(db: IDBPDatabase): Promise<InstantaneDonnees> {
  const noms = Array.from(db.objectStoreNames);
  const stores = ['persons', 'rues'].filter((n) => noms.includes(n));
  if (stores.length === 0) {
    return { versionSource: db.version, installationVierge: true, persons: [], rues: [] };
  }
  const tx = db.transaction(stores, 'readonly');
  const persons = noms.includes('persons') ? await tx.objectStore('persons').getAll() : [];
  const rues = noms.includes('rues') ? await tx.objectStore('rues').getAll() : [];
  await tx.done;
  return {
    versionSource: db.version,
    installationVierge: false,
    persons: persons as Record<string, unknown>[],
    rues: rues as Record<string, unknown>[],
  };
}

interface ContexteMigration {
  instantane: InstantaneDonnees;
  sauvegardeId: string;
}

type TxUpgrade = IDBPTransaction<TriCourrierDB, StoreNames<TriCourrierDB>[], 'versionchange'>;

function erreurMigration(message: string): DataLayerError {
  return new DataLayerError('migration-echec', message);
}

/** Migration v2 (ou v1, ou vierge) -> v3, dans la transaction de mise à niveau. */
async function migrerVersV3(tx: TxUpgrade, ctx: ContexteMigration): Promise<void> {
  const { instantane } = ctx;
  const personsStore = tx.objectStore('persons');
  const ruesStore = tx.objectStore('rues');

  // 1. Les données n'ont pas changé depuis la sauvegarde (ex. écriture d'un
  //    autre onglet entre-temps) : sinon la sauvegarde ne serait pas fidèle.
  const persons = (await personsStore.getAll()) as unknown as Record<string, unknown>[];
  const rues = (await ruesStore.getAll()) as unknown as Record<string, unknown>[];
  const ecarts = [
    ...comparerEnregistrements('Destinataire', instantane.persons, persons),
    ...comparerEnregistrements('Rue', instantane.rues, rues),
  ];
  if (ecarts.length > 0) {
    throw erreurMigration(`Données modifiées depuis la sauvegarde : ${ecarts.slice(0, 5).join(' ; ')}`);
  }

  // 2. Contrôles préalables : identifiants valides, aucun rattachement
  //    préexistant (une donnée v2 ne peut pas déjà avoir de tournée).
  for (const [libelle, liste] of [
    ['Destinataire', persons],
    ['Rue', rues],
  ] as const) {
    for (const r of liste) {
      if (typeof r.id !== 'string' || r.id === '') {
        throw erreurMigration(`${libelle} sans identifiant valide`);
      }
      if (r.tourneeId !== undefined && r.tourneeId !== null) {
        throw erreurMigration(`${libelle} ${r.id} déjà rattaché à une tournée avant migration`);
      }
    }
  }
  if ((await tx.objectStore('tournees').count()) !== 0) {
    throw erreurMigration('Des tournées existent déjà avant la migration');
  }

  // 3. Tournée initiale + rattachement. Seul le champ `tourneeId` est ajouté :
  //    UUID, `nomNormalise` et tous les autres champs sont repris tels quels.
  const tournee: StoredTournee = {
    id: newId(),
    nom: NOM_TOURNEE_INITIALE,
    nomNormalise: normalizeText(NOM_TOURNEE_INITIALE),
    creeLe: new Date().toISOString(),
  };
  await tx.objectStore('tournees').add(tournee);
  for (const p of persons) {
    await personsStore.put({ ...p, tourneeId: tournee.id } as never);
  }
  for (const r of rues) {
    await ruesStore.put({ ...r, tourneeId: tournee.id } as never);
  }

  if (__migrationTestHooks.failAfterMigrationWrites) {
    throw erreurMigration('Panne simulée après les écritures de migration');
  }

  // 4. Vérification APRÈS : chaque enregistrement = sauvegarde + tourneeId,
  //    champ par champ ; relations valides ; une seule tournée.
  const apresPersons = (await personsStore.getAll()) as unknown as Record<string, unknown>[];
  const apresRues = (await ruesStore.getAll()) as unknown as Record<string, unknown>[];
  const tournees = (await tx.objectStore('tournees').getAll()) as unknown as Record<string, unknown>[];
  const ecartsApres = [
    ...comparerEnregistrements(
      'Destinataire',
      instantane.persons.map((p) => ({ ...p, tourneeId: tournee.id })),
      apresPersons,
    ),
    ...comparerEnregistrements(
      'Rue',
      instantane.rues.map((r) => ({ ...r, tourneeId: tournee.id })),
      apresRues,
    ),
  ];
  if (ecartsApres.length > 0) {
    throw erreurMigration(`Vérification après migration : ${ecartsApres.slice(0, 5).join(' ; ')}`);
  }
  if (tournees.length !== 1) throw erreurMigration('Nombre de tournées inattendu après migration');
  const rapport = verifierRelations({ tournees, persons: apresPersons, rues: apresRues });
  if (rapport.erreurs.length > 0) {
    throw erreurMigration(`Relations invalides : ${rapport.erreurs.map((e) => e.detail).join(' ; ')}`);
  }

  // 5. Journal, écrit en DERNIER dans la même transaction (preuve vérifiable).
  const journal: JournalMigrationV3 = {
    version: 3,
    statut: 'terminee',
    date: new Date().toISOString(),
    versionSource: instantane.versionSource,
    installationVierge: instantane.installationVierge,
    tourneePrincipaleId: tournee.id,
    sauvegardeId: ctx.sauvegardeId,
    avant: { destinataires: instantane.persons.length, rues: instantane.rues.length },
    apres: { destinataires: apresPersons.length, rues: apresRues.length },
    avertissements: rapport.avertissements,
  };
  await tx.objectStore('meta').put(journal, META_JOURNAL_MIGRATION_V3);
}

/** Contrôle d'intégrité complet de la base v3 (lecture seule). */
export async function controlerIntegrite(
  db: TriCourrierDatabase,
): Promise<RapportIntegrite & { journal: JournalMigrationV3 | null }> {
  const tx = db.transaction(['tournees', 'persons', 'rues', 'meta'], 'readonly');
  const [tournees, persons, rues, journal] = await Promise.all([
    tx.objectStore('tournees').getAll(),
    tx.objectStore('persons').getAll(),
    tx.objectStore('rues').getAll(),
    tx.objectStore('meta').get(META_JOURNAL_MIGRATION_V3),
  ]);
  await tx.done;
  const rapport = verifierRelations({
    tournees: tournees as unknown as Record<string, unknown>[],
    persons: persons as unknown as Record<string, unknown>[],
    rues: rues as unknown as Record<string, unknown>[],
  });
  const j = journal && typeof journal === 'object' && 'version' in journal ? journal : null;
  if (!j) {
    rapport.erreurs.push({
      code: 'journal-migration-absent',
      detail: 'Journal de migration v3 absent : origine des données non vérifiable',
    });
  }
  return { ...rapport, journal: j };
}

async function demanderStockagePersistant(): Promise<void> {
  // Indicatif seulement : le navigateur peut refuser, et même accordé ce
  // n'est PAS une garantie absolue de conservation (voir docs/MIGRATION-V3.md).
  try {
    const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined;
    if (!storage?.persist) return;
    const deja = (await storage.persisted?.()) ?? false;
    majEtat({ stockagePersistant: deja || (await storage.persist()) });
  } catch {
    majEtat({ stockagePersistant: false });
  }
}

async function ouvrirEtMigrer(): Promise<TriCourrierDatabase> {
  majEtat({ ...ETAT_INITIAL, phase: 'ouverture' });

  // 1. Sonde (sans version : n'entraîne aucune mise à niveau ; sur une
  //    installation vierge, crée une base v1 VIDE, sans aucun store).
  let contexte: ContexteMigration | null = null;
  let sonde: IDBPDatabase;
  try {
    sonde = await openDB(DB_NAME);
  } catch (e) {
    throw echec(new DataLayerError('base-indisponible', 'Ouverture de la base impossible', { cause: e }));
  }

  if (sonde.version < DB_VERSION) {
    // 2. Sauvegarde préalable, terminée et vérifiée AVANT toute migration.
    let instantane: InstantaneDonnees;
    try {
      instantane = await lireInstantane(sonde);
    } finally {
      sonde.close();
    }
    majEtat({ phase: 'sauvegarde' });
    try {
      const sauvegarde = await creerSauvegardeVerifiee(instantane);
      contexte = { instantane, sauvegardeId: sauvegarde.id };
    } catch (e) {
      throw echec(
        new DataLayerError(
          'sauvegarde-echec',
          'Sauvegarde préalable impossible : migration interrompue, aucune donnée modifiée.',
          { cause: e },
        ),
      );
    }
    await __migrationTestHooks.afterBackup?.();
  } else {
    sonde.close();
  }

  // 3. Ouverture v3 (+ migration atomique si nécessaire). L'état
  //    « migration » n'est affiché que si une migration a réellement lieu.
  majEtat({ phase: contexte ? 'migration' : 'ouverture' });
  let erreurUpgrade: unknown = null;
  let db: TriCourrierDatabase;
  try {
    db = await openDB<TriCourrierDB>(DB_NAME, DB_VERSION, {
      upgrade(database, oldVersion, _newVersion, tx) {
        // L'échec éventuel est propagé par `openDB` (voir le `catch` plus bas).
        tx.done.catch(() => {});
        const abandonner = (e: unknown) => {
          erreurUpgrade = e;
          try {
            tx.abort();
          } catch {
            // transaction déjà terminée : signalé ci-dessous (journal absent)
          }
        };
        try {
          creerSchemaV3(database, tx);
        } catch (e) {
          abandonner(e);
          return;
        }
        if (oldVersion < DB_VERSION) {
          if (!contexte) {
            abandonner(erreurMigration('Migration sans sauvegarde préalable : refusée'));
            return;
          }
          migrerVersV3(tx, contexte).catch(abandonner);
        }
      },
      blocked() {
        // Un autre onglet garde la base ouverte en ancienne version :
        // l'ouverture attend qu'il se ferme (aucune donnée touchée).
        majEtat({ phase: 'bloquee-par-autre-onglet' });
      },
      blocking() {
        // Une version plus récente demande la base : on libère la connexion.
        connexion?.close();
        connexion = null;
        dbPromise = null;
        majEtat({ phase: 'remplacee' });
      },
      terminated() {
        connexion = null;
        dbPromise = null;
        majEtat({ phase: 'fermee' });
      },
    });
  } catch (e) {
    const cause = erreurUpgrade ?? e;
    const message =
      cause instanceof Error ? cause.message : 'Échec de la mise à niveau de la base';
    throw echec(
      new DataLayerError('migration-echec', `Migration annulée, données inchangées : ${message}`, {
        cause,
      }),
    );
  }
  connexion = db;

  if (erreurUpgrade) {
    // Garde-fou : l'erreur est survenue trop tard pour annuler. On ne fait
    // AUCUNE écriture et on bloque, le contrôle ci-dessous détaillera.
    majEtat({
      erreur: new DataLayerError('migration-echec', 'Migration incomplète', { cause: erreurUpgrade }),
    });
  }

  // 4. Contrôle d'intégrité (à chaque démarrage).
  const rapport = await controlerIntegrite(db);
  if (erreurUpgrade) {
    rapport.erreurs.push({ code: 'migration-incomplete', detail: String(erreurUpgrade) });
  }
  majEtat({
    phase: rapport.erreurs.length > 0 ? 'ecritures-bloquees' : 'prete',
    anomalies: rapport.erreurs,
    avertissements: rapport.avertissements,
    journal: rapport.journal,
  });
  void demanderStockagePersistant();
  return db;
}

/** Tests uniquement : ferme la connexion et simule un redémarrage de l'application. */
export function __resetConnexionForTests(): void {
  connexion?.close();
  connexion = null;
  dbPromise = null;
  etat = ETAT_INITIAL;
  ecouteurs.clear();
}
