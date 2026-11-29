import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openDB } from 'idb';
import {
  creerBaseHeritee,
  lireBrut,
  personneBrute,
  redemarrerApplication,
  reinitialiserIndexedDB,
  rueBrute,
  tourneePrincipale,
} from './testSupport';
import { getDB, getEtatBase } from './connection';
import { addPerson, getPersons, getRues, listTournees, updatePerson } from './database';
import { isDataLayerError } from './errors';
import { BACKUP_DB_NAME, listerSauvegardes, sauvegardeEnJSON } from './backupStore';
import { DB_NAME, META_JOURNAL_MIGRATION_V3 } from './schema';
import { __migrationTestHooks } from './testHooks';
import { NOM_TOURNEE_INITIALE } from '../types/tournee';

/**
 * Migration IndexedDB v1/v2 -> v3 sur un IndexedDB simulé RÉALISTE
 * (fake-indexeddb : vraies transactions, vraies mises à niveau de version).
 * Données exclusivement FICTIVES.
 */

type Brut = Record<string, unknown>;

/** Jeu v2 fictif couvrant tous les champs connus (anciens et récents). */
const RUES_V2: Brut[] = [rueBrute('rue-a', 'Rue des Essais'), rueBrute('rue-b', 'Avenue Fictive')];
const PERSONS_V2: Brut[] = [
  personneBrute('11111111-1111-4111-8111-111111111111', 'TESTEUR', {
    prenom: 'Alice',
    adresse: '3 Rue des Essais',
    numeroRue: 3,
    rueId: 'rue-a',
    colonne: 7,
    panneau: 2,
  }),
  personneBrute('22222222-2222-4222-8222-222222222222', 'EXEMPLE', {
    adresse: '10 Avenue Fictive',
    numeroRue: 10,
    rueId: 'rue-b',
    colonne: null,
    panneau: 4,
    logement: 'A12',
    reexpedition: true,
    reexpeditionDebut: '2027-01-01',
    reexpeditionFin: '2027-06-30',
    remarque: 'Boîte « factice », ligne 1\nligne 2',
  }),
  // Fiche très ancienne : aucun des champs ajoutés après la V1.
  { id: 'ancienne-1', nom: 'VIEUX', nomNormalise: 'vieux', prenom: null, adresse: '1 Ancienne Rue', colonne: 1, panneau: null },
];

async function versionBrute(): Promise<number> {
  const db = await openDB(DB_NAME);
  const v = db.version;
  db.close();
  return v;
}

/** Lecture brute d'une base restée en v1/v2 (sans passer par l'application). */
async function lireBaseHeritee(): Promise<{ version: number; stores: string[]; persons: Brut[]; rues: Brut[] }> {
  const db = await openDB(DB_NAME);
  const stores = Array.from(db.objectStoreNames);
  const persons = stores.includes('persons') ? ((await db.getAll('persons')) as Brut[]) : [];
  const rues = stores.includes('rues') ? ((await db.getAll('rues')) as Brut[]) : [];
  const version = db.version;
  db.close();
  return { version, stores, persons, rues };
}

const parId = (a: Brut, b: Brut) => String(a.id).localeCompare(String(b.id));

beforeEach(() => {
  reinitialiserIndexedDB();
});

describe('Migration v2 -> v3', () => {
  it('conserve INTÉGRALEMENT chaque destinataire et chaque rue (champ par champ, UUID compris)', async () => {
    await creerBaseHeritee(2, { persons: PERSONS_V2, rues: RUES_V2 });

    const T = await tourneePrincipale();

    expect(await versionBrute()).toBe(3);
    const persons = (await lireBrut('persons')).sort(parId);
    const rues = (await lireBrut('rues')).sort(parId);
    // Seul `tourneeId` est ajouté ; tout le reste est strictement identique.
    expect(persons).toEqual(PERSONS_V2.map((p) => ({ ...p, tourneeId: T })).sort(parId));
    expect(rues).toEqual(RUES_V2.map((r) => ({ ...r, tourneeId: T })).sort(parId));

    const tournees = await listTournees();
    expect(tournees).toHaveLength(1);
    expect(tournees[0]).toMatchObject({ id: T, nom: NOM_TOURNEE_INITIALE });
  });

  it('relations valides : chaque destinataire pointe vers une rue de la même tournée', async () => {
    await creerBaseHeritee(2, { persons: PERSONS_V2, rues: RUES_V2 });
    const T = await tourneePrincipale();
    const rues = await getRues(T);
    for (const p of await getPersons(T)) {
      expect(p.tourneeId).toBe(T);
      if (p.rueId) expect(rues.find((r) => r.id === p.rueId)?.tourneeId).toBe(T);
    }
  });

  it('écrit un journal vérifiable et une sauvegarde préalable identique aux données d’origine', async () => {
    await creerBaseHeritee(2, { persons: PERSONS_V2, rues: RUES_V2 });
    const T = await tourneePrincipale();

    const etat = getEtatBase();
    expect(etat.phase).toBe('prete');
    expect(etat.anomalies).toEqual([]);
    expect(etat.journal).toMatchObject({
      version: 3,
      statut: 'terminee',
      versionSource: 2,
      installationVierge: false,
      tourneePrincipaleId: T,
      avant: { destinataires: 3, rues: 2 },
      apres: { destinataires: 3, rues: 2 },
    });

    const [sauvegarde] = await listerSauvegardes();
    expect(sauvegarde.id).toBe(etat.journal?.sauvegardeId);
    expect(sauvegarde.versionSource).toBe(2);
    expect([...sauvegarde.persons].sort(parId)).toEqual([...PERSONS_V2].sort(parId));
    expect([...sauvegarde.rues].sort(parId)).toEqual([...RUES_V2].sort(parId));
  });

  it('les données migrées restent lisibles et modifiables par l’application', async () => {
    await creerBaseHeritee(2, { persons: PERSONS_V2, rues: RUES_V2 });
    const T = await tourneePrincipale();
    const exemple = (await getPersons(T)).find((p) => p.nom === 'EXEMPLE');
    expect(exemple).toMatchObject({
      logement: 'A12',
      reexpedition: true,
      reexpeditionDebut: '2027-01-01',
      reexpeditionFin: '2027-06-30',
    });
    await updatePerson(T, { ...exemple!, remarque: 'Modifiée' });
    expect((await getPersons(T)).find((p) => p.nom === 'EXEMPLE')?.remarque).toBe('Modifiée');
  });

  it('référence de rue déjà introuvable en v2 : migrée telle quelle, signalée en avertissement, écritures permises', async () => {
    await creerBaseHeritee(2, {
      persons: [personneBrute('p-orph', 'SANSRUE', { rueId: 'rue-supprimee' })],
      rues: [],
    });
    const T = await tourneePrincipale();
    const etat = getEtatBase();
    expect(etat.phase).toBe('prete');
    expect(etat.journal?.avertissements).toEqual([
      expect.objectContaining({ code: 'rue-introuvable', id: 'p-orph' }),
    ]);
    const [brut] = await lireBrut('persons');
    expect(brut.rueId).toBe('rue-supprimee'); // jamais « réparé » en silence
    await expect(addPerson(T, { ...PERSON_INPUT })).resolves.toBeDefined();
  });
});

const PERSON_INPUT = {
  nom: 'NOUVEAU',
  prenom: null,
  adresse: '5 Rue Test',
  numeroRue: null,
  rueId: null,
  colonne: 2,
  panneau: null,
  logement: null,
  reexpedition: false,
  remarque: null,
};

describe('Migration v1 -> v3', () => {
  it('base v1 (store persons seul) : rues créé, fiches rattachées, intégralement conservées', async () => {
    const v1 = [
      { id: 'v1-a', nom: 'PREMIER', nomNormalise: 'premier', prenom: 'Zoé', adresse: '2 Rue Une', colonne: 3, panneau: 1 },
      { id: 'v1-b', nom: 'SECOND', nomNormalise: 'second', prenom: null, adresse: '4 Rue Deux', colonne: 16, panneau: null },
    ];
    await creerBaseHeritee(1, { persons: v1 });

    const T = await tourneePrincipale();

    expect(await versionBrute()).toBe(3);
    expect((await lireBrut('persons')).sort(parId)).toEqual(v1.map((p) => ({ ...p, tourneeId: T })));
    expect(await lireBrut('rues')).toEqual([]);
    expect(getEtatBase().journal).toMatchObject({ versionSource: 1, avant: { destinataires: 2, rues: 0 } });
    const [sauvegarde] = await listerSauvegardes();
    expect(sauvegarde.persons.sort(parId)).toEqual(v1);
  });
});

describe('Installation vierge', () => {
  it('crée la base v3 avec une « Tournée principale » vide, sauvegarde vide comprise', async () => {
    const T = await tourneePrincipale();
    expect(await versionBrute()).toBe(3);
    expect(await listTournees()).toEqual([expect.objectContaining({ id: T, nom: NOM_TOURNEE_INITIALE })]);
    expect(await getPersons(T)).toEqual([]);
    expect(getEtatBase()).toMatchObject({ phase: 'prete', anomalies: [] });
    expect(getEtatBase().journal).toMatchObject({ installationVierge: true, avant: { destinataires: 0, rues: 0 } });
    const sauvegardes = await listerSauvegardes();
    expect(sauvegardes).toHaveLength(1);
    expect(sauvegardes[0].persons).toEqual([]);
  });
});

describe('Échec de la sauvegarde préalable : la migration ne commence pas', () => {
  async function attendreEchec(code: string) {
    const err = await getDB().catch((e: unknown) => e);
    expect(isDataLayerError(err, code as never)).toBe(true);
    expect(getEtatBase().phase).toBe('echec');
  }

  async function verifierBaseIntacte() {
    const base = await lireBaseHeritee();
    expect(base.version).toBe(2);
    expect(base.stores.sort()).toEqual(['persons', 'rues']);
    expect(base.persons.sort(parId)).toEqual([...PERSONS_V2].sort(parId));
    expect(base.rues.sort(parId)).toEqual([...RUES_V2].sort(parId));
  }

  it('base de sauvegarde inutilisable (écriture impossible)', async () => {
    await creerBaseHeritee(2, { persons: PERSONS_V2, rues: RUES_V2 });
    // Base de sauvegarde occupée par une version plus récente : ouverture refusée.
    (await openDB(BACKUP_DB_NAME, 9)).close();

    await attendreEchec('sauvegarde-echec');
    await verifierBaseIntacte();
  });

  it('relecture de vérification non conforme', async () => {
    await creerBaseHeritee(2, { persons: PERSONS_V2, rues: RUES_V2 });
    __migrationTestHooks.corruptBackupReadback = true;

    await attendreEchec('sauvegarde-echec');
    await verifierBaseIntacte();
  });

  it('aucune lecture ni écriture n’est possible tant que la sauvegarde n’a pas réussi', async () => {
    await creerBaseHeritee(2, { persons: PERSONS_V2, rues: RUES_V2 });
    __migrationTestHooks.corruptBackupReadback = true;
    await getDB().catch(() => {});
    await expect(listTournees()).rejects.toMatchObject({ code: 'sauvegarde-echec' });
  });
});

describe('Échec de migration : annulation complète de la transaction', () => {
  it('panne après les écritures : base restée en v2, données inchangées, sauvegarde conservée', async () => {
    await creerBaseHeritee(2, { persons: PERSONS_V2, rues: RUES_V2 });
    __migrationTestHooks.failAfterMigrationWrites = true;

    const err = await getDB().catch((e: unknown) => e);
    expect(isDataLayerError(err, 'migration-echec')).toBe(true);

    const base = await lireBaseHeritee();
    expect(base.version).toBe(2);
    expect(base.stores.sort()).toEqual(['persons', 'rues']); // ni `tournees` ni `meta`
    expect(base.persons.sort(parId)).toEqual([...PERSONS_V2].sort(parId)); // aucun tourneeId
    expect(await listerSauvegardes()).toHaveLength(1);
  });

  it('nouvelle tentative au démarrage suivant : réussit, sans doublon, toutes les sauvegardes gardées', async () => {
    await creerBaseHeritee(2, { persons: PERSONS_V2, rues: RUES_V2 });
    __migrationTestHooks.failAfterMigrationWrites = true;
    await getDB().catch(() => {});

    delete __migrationTestHooks.failAfterMigrationWrites;
    redemarrerApplication();
    const T = await tourneePrincipale();

    expect(await listTournees()).toHaveLength(1);
    expect(await lireBrut('persons')).toHaveLength(3);
    expect((await lireBrut('persons')).every((p) => p.tourneeId === T)).toBe(true);
    expect(await listerSauvegardes()).toHaveLength(2);
  });

  it('données modifiées par un autre onglet entre la sauvegarde et la migration : annulation', async () => {
    await creerBaseHeritee(2, { persons: PERSONS_V2, rues: RUES_V2 });
    __migrationTestHooks.afterBackup = async () => {
      // Écriture « concurrente » d'une ancienne version de l'application.
      const autre = await openDB(DB_NAME, 2);
      await autre.put('persons', personneBrute('intrus', 'CONCURRENT'));
      autre.close();
    };

    const err = await getDB().catch((e: unknown) => e);
    expect(isDataLayerError(err, 'migration-echec')).toBe(true);
    expect((err as Error).message).toMatch(/modifiées depuis la sauvegarde/);
    const base = await lireBaseHeritee();
    expect(base.version).toBe(2);
    expect(base.persons).toHaveLength(4); // rien n'est perdu, l'ajout concurrent compris

    // Au démarrage suivant : nouvelle sauvegarde (qui inclut l'ajout), migration OK.
    delete __migrationTestHooks.afterBackup;
    redemarrerApplication();
    await tourneePrincipale();
    expect(await lireBrut('persons')).toHaveLength(4);
  });

  it('donnée v2 déjà rattachée à une tournée (incohérente) : migration refusée, rien n’est modifié', async () => {
    const bizarre = personneBrute('p-x', 'BIZARRE', { tourneeId: 'inconnue' });
    await creerBaseHeritee(2, { persons: [bizarre], rues: [] });

    const err = await getDB().catch((e: unknown) => e);
    expect(isDataLayerError(err, 'migration-echec')).toBe(true);
    const base = await lireBaseHeritee();
    expect(base.version).toBe(2);
    expect(base.persons).toEqual([bizarre]);
  });
});

describe('Redémarrages successifs', () => {
  it('ne recrée ni tournée, ni sauvegarde, ni doublon ; journal inchangé', async () => {
    await creerBaseHeritee(2, { persons: PERSONS_V2, rues: RUES_V2 });
    const T = await tourneePrincipale();
    const journal = getEtatBase().journal;
    const personsAvant = await lireBrut('persons');

    for (let i = 0; i < 3; i++) {
      redemarrerApplication();
      expect(await tourneePrincipale()).toBe(T);
    }

    expect(await listTournees()).toHaveLength(1);
    expect(await lireBrut('persons')).toEqual(personsAvant);
    expect(await lireBrut('rues')).toHaveLength(2);
    expect(getEtatBase().journal).toEqual(journal);
    expect(await listerSauvegardes()).toHaveLength(1);
  });
});

describe('Contrôle d’intégrité au démarrage : anomalies signalées, écritures bloquées', () => {
  async function corrompre(action: (db: Awaited<ReturnType<typeof openDB>>) => Promise<void>) {
    redemarrerApplication();
    const db = await openDB(DB_NAME, 3);
    await action(db);
    db.close();
    redemarrerApplication();
  }

  it('destinataire orphelin : signalé, JAMAIS rattaché silencieusement, écritures refusées, lectures possibles', async () => {
    await creerBaseHeritee(2, { persons: PERSONS_V2, rues: RUES_V2 });
    const T = await tourneePrincipale();
    const orphelin = { ...personneBrute('orph', 'ORPHELIN'), tourneeId: 'tournee-disparue' };
    await corrompre(async (db) => {
      await db.put('persons', orphelin);
    });

    await getDB();
    expect(getEtatBase().phase).toBe('ecritures-bloquees');
    expect(getEtatBase().anomalies).toEqual([
      expect.objectContaining({ code: 'destinataire-orphelin', id: 'orph' }),
    ]);
    await expect(addPerson(T, PERSON_INPUT)).rejects.toMatchObject({ code: 'ecritures-bloquees' });
    expect(await getPersons(T)).toHaveLength(3); // lecture toujours possible
    expect((await lireBrut('persons')).find((p) => p.id === 'orph')).toEqual(orphelin);
  });

  it('relation entre deux tournées : signalée et bloquante', async () => {
    await creerBaseHeritee(2, { persons: PERSONS_V2, rues: RUES_V2 });
    await tourneePrincipale();
    await corrompre(async (db) => {
      await db.put('tournees', { id: 'autre', nom: 'Autre', nomNormalise: 'autre', creeLe: '2027-01-01T00:00:00Z' });
      await db.put('rues', { ...rueBrute('rue-autre', 'Rue Ailleurs'), tourneeId: 'autre' });
      const [p] = (await db.getAll('persons')) as Brut[];
      await db.put('persons', { ...p, rueId: 'rue-autre' });
    });

    await getDB();
    expect(getEtatBase().phase).toBe('ecritures-bloquees');
    expect(getEtatBase().anomalies.map((a) => a.code)).toEqual(['relation-inter-tournees']);
  });

  it('journal de migration absent : signalé et bloquant', async () => {
    await tourneePrincipale();
    await corrompre(async (db) => {
      await db.delete('meta', META_JOURNAL_MIGRATION_V3);
    });
    await getDB();
    expect(getEtatBase().anomalies.map((a) => a.code)).toEqual(['journal-migration-absent']);
  });
});

describe('Autres onglets et mises à niveau bloquées', () => {
  it('ancien onglet ouvert : attente signalée, migration après sa fermeture', async () => {
    await creerBaseHeritee(2, { persons: PERSONS_V2, rues: RUES_V2 });
    const ancienOnglet = await openDB(DB_NAME, 2); // ne libère pas la base

    const ouverture = getDB();
    await vi.waitFor(() => expect(getEtatBase().phase).toBe('bloquee-par-autre-onglet'));
    expect((await listerSauvegardes()).length).toBe(1); // sauvegarde déjà faite

    ancienOnglet.close();
    await ouverture;
    expect(getEtatBase().phase).toBe('prete');
    expect(await versionBrute()).toBe(3);
  });

  it('version plus récente demandée par un autre onglet : la connexion est libérée', async () => {
    await tourneePrincipale();
    const plusRecente = await openDB(DB_NAME, 4);
    expect(plusRecente.version).toBe(4);
    expect(getEtatBase().phase).toBe('remplacee');
    plusRecente.close();
  });
});

describe('Procédure de récupération (docs/MIGRATION-V3.md)', () => {
  it('la sauvegarde exportée permet de reconstruire exactement la base d’origine', async () => {
    await creerBaseHeritee(2, { persons: PERSONS_V2, rues: RUES_V2 });
    await tourneePrincipale();

    // Étape 1 : lister les sauvegardes et exporter le fichier JSON de récupération.
    const [sauvegarde] = await listerSauvegardes();
    const fichier = JSON.parse(sauvegardeEnJSON(sauvegarde));
    expect(fichier).toMatchObject({ format: 'tri-courrier-sauvegarde-migration', version: 1 });

    // Étape 2 : reconstruire une base v2 à partir du fichier (appareil vierge).
    reinitialiserIndexedDB();
    await creerBaseHeritee(2, { persons: fichier.destinataires, rues: fichier.rues });
    const base = await lireBaseHeritee();
    expect(base.persons.sort(parId)).toEqual([...PERSONS_V2].sort(parId));
    expect(base.rues.sort(parId)).toEqual([...RUES_V2].sort(parId));
  });

  it('la sauvegarde n’est jamais supprimée (après succès, redémarrages et nouvelles écritures)', async () => {
    await creerBaseHeritee(2, { persons: PERSONS_V2, rues: RUES_V2 });
    const T = await tourneePrincipale();
    await addPerson(T, PERSON_INPUT);
    redemarrerApplication();
    await tourneePrincipale();
    const sauvegardes = await listerSauvegardes();
    expect(sauvegardes).toHaveLength(1);
    expect(sauvegardes[0].persons).toHaveLength(3);
  });
});
