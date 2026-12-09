import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  lireBrut,
  personneBrute,
  reinitialiserIndexedDB,
  seedPersonV3,
  tourneePrincipale,
} from './testSupport';
import {
  createTournee,
  definirRfx,
  getPersons,
  importerDansTournee,
  lireJournalMigrationStatuts,
  lireToutesLesDonnees,
  migrerStatutsLocaux,
  updatePerson,
} from './database';
import { listerCopiesSecurite } from './backupStore';
import { __resetPersonStoreForTests } from './personStore';
import { __resetRueStoreForTests } from './rueStore';
import { restaurerSauvegarde } from './tourneeStore';
import { analyserSauvegarde, genererSauvegardeComplete, serialiserSauvegarde } from '../services/sauvegardeComplete';
import { migrerStatuts } from '../services/migrationStatuts';
import { validatePerson } from '../utils/validation';
import { groupesModifies, ligneDestinataire, rebaser, destinataireDepuisLigne } from '../sync/modele';
import type { Person, PersonInput } from '../types/person';

/** Statut RFX indépendant, migration RFX / FSD, import fusionné — données FICTIVES. */

let A = '';
let B = '';

beforeEach(async () => {
  reinitialiserIndexedDB();
  __resetPersonStoreForTests();
  __resetRueStoreForTests();
  A = await tourneePrincipale();
  B = (await createTournee('Tournée 22')).id;
});

const brut = async (id: string) => (await lireBrut('persons')).find((p) => p.id === id);

function ligne(champs: Record<string, string>): PersonInput {
  const r = validatePerson({ nom: 'DUPONT', prenom: 'Jean', adresse: '12 Rue Victor Hugo', panneau: '', colonne: '', logement: '', reexpedition: '', remarque: '', ...champs });
  return r.value as PersonInput;
}

describe('Statut RFX : bascule depuis l’écran résultat', () => {
  it('désactiver RFX ne supprime aucune information d’emplacement ; boîte et remarque conservées', async () => {
    await seedPersonV3(A, personneBrute('p1', 'DUPONT', { panneau: 'G2', colonne: 7, logement: '12', remarque: 'Chien', boiteId: 'b1', reexpedition: true }));
    expect(await definirRfx(A, 'p1', true)).toMatchObject({ rfx: true, panneau: 'G2', colonne: 7, logement: '12', boiteId: 'b1' });
    expect(await brut('p1')).toMatchObject({ rfx: true, panneau: 'G2', colonne: 7, logement: '12', remarque: 'Chien', boiteId: 'b1', reexpedition: true });
    const p = await definirRfx(A, 'p1', false);
    expect(p.rfx).toBeUndefined();
    const b = await brut('p1');
    expect(b).toMatchObject({ panneau: 'G2', colonne: 7, logement: '12', remarque: 'Chien', boiteId: 'b1', reexpedition: true });
    expect('rfx' in (b as object)).toBe(false);
  });

  it('fiche d’une autre tournée : refusé, rien modifié', async () => {
    await seedPersonV3(B, personneBrute('p2', 'MARTIN'));
    await expect(definirRfx(A, 'p2', true)).rejects.toMatchObject({ code: 'hors-tournee' });
    expect((await brut('p2'))?.rfx).toBeUndefined();
  });

  it('formulaire de modification : la case RFX décochée retire le statut, l’emplacement reste', async () => {
    await seedPersonV3(A, personneBrute('p1', 'DUPONT', { panneau: 'G2', rfx: true }));
    const [p] = await getPersons(A);
    expect(p.rfx).toBe(true);
    const { rfx: _rfx, ...sans } = p;
    await updatePerson(A, sans);
    expect((await getPersons(A))[0]).toMatchObject({ panneau: 'G2' });
    expect((await getPersons(A))[0].rfx).toBeUndefined();
  });
});

describe('Migration des anciennes mentions RFX / FSD (IndexedDB)', () => {
  it('sauvegarde d’abord, migre, ne supprime rien, signale les réexpéditions expirées ; rejouable', async () => {
    await seedPersonV3(A, personneBrute('r1', 'RFXA', { panneau: 'G2', colonne: 4, logement: ' rfx ', remarque: 'Garder' }));
    await seedPersonV3(A, personneBrute('f1', 'FSDA', { panneau: 'FSD', logement: '12' }));
    await seedPersonV3(B, personneBrute('f2', 'FSDB', { panneau: 'fsd', reexpedition: false, reexpeditionDebut: '2020-01-01', reexpeditionFin: '2020-02-01' }));
    await seedPersonV3(A, personneBrute('n1', 'NORMAL', { panneau: 'FSD2', logement: 'RFX A' }));
    const avant = (await lireBrut('persons')).length;
    const sauvegarder = vi.fn(async () => 'copie-1');

    const journal = await migrerStatutsLocaux(sauvegarder);
    expect(sauvegarder).toHaveBeenCalledTimes(1);
    expect(journal).toMatchObject({ copieId: 'copie-1', rfx: 1, fsd: 2, expirees: [{ id: 'f2', nom: 'FSDB' }] });
    expect((await lireBrut('persons')).length).toBe(avant);
    expect(await brut('r1')).toMatchObject({ rfx: true, logement: null, panneau: 'G2', colonne: 4, remarque: 'Garder' });
    expect(await brut('f1')).toMatchObject({ reexpedition: true, panneau: null, logement: '12' });
    expect(await brut('f2')).toMatchObject({ reexpedition: true, panneau: null, reexpeditionDebut: '2020-01-01', reexpeditionFin: '2020-02-01' });
    expect(await brut('n1')).toMatchObject({ panneau: 'FSD2', logement: 'RFX A' });
    expect('rfx' in ((await brut('n1')) as object)).toBe(false);
    expect(await lireJournalMigrationStatuts()).toMatchObject({ rfx: 1, fsd: 2 });

    const photo = JSON.stringify(await lireBrut('persons'));
    expect(await migrerStatutsLocaux(sauvegarder)).toBeNull();
    expect(sauvegarder).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(await lireBrut('persons'))).toBe(photo);
  });

  it('échec de la copie de sécurité : aucune donnée modifiée', async () => {
    await seedPersonV3(A, personneBrute('r1', 'RFXA', { logement: 'RFX' }));
    await expect(migrerStatutsLocaux(async () => Promise.reject(new Error('stockage plein')))).rejects.toThrow('stockage plein');
    expect(await brut('r1')).toMatchObject({ logement: 'RFX' });
  });

  it('copie de sécurité réelle (sauvegarde complète vérifiée) avant migration', async () => {
    await seedPersonV3(A, personneBrute('r1', 'RFXA', { logement: 'RFX' }));
    const journal = await migrerStatuts();
    const copies = await listerCopiesSecurite();
    expect(copies.find((c) => c.id === journal?.copieId)).toMatchObject({ type: 'avant-migration', resume: { destinataires: 1 } });
    expect(JSON.parse(copies[0].json).destinataires[0].logement).toBe('RFX');
    expect(await migrerStatuts()).toBeNull();
  });

  it('restauration d’une ancienne sauvegarde (RFX dans logement) : statuts convertis après restauration', async () => {
    const tourneeId = '11111111-1111-4111-8111-111111111111';
    const ancienne = serialiserSauvegarde({
      tournees: [{ id: tourneeId, nom: 'Ancienne', creeLe: '2026-01-01T00:00:00.000Z' }],
      rues: [],
      destinataires: [
        { id: '22222222-2222-4222-8222-222222222222', tourneeId, nom: 'VIEUX', prenom: null, adresse: '1 Rue X', numeroRue: null, rueId: null, colonne: 2, panneau: 'G1', logement: 'RFX', reexpedition: false, reexpeditionDebut: null, reexpeditionFin: null, remarque: null },
      ],
    });
    reinitialiserIndexedDB();
    await tourneePrincipale();
    const analyse = analyserSauvegarde(ancienne);
    expect(analyse.ok).toBe(true);
    await restaurerSauvegarde(analyse.donnees!);
    expect((await lireToutesLesDonnees()).destinataires[0]).toMatchObject({ rfx: true, logement: null, panneau: 'G1', colonne: 2 });
  });
});

describe('Sauvegardes et import fusionné', () => {
  it('sauvegarde complète : RFX et réexpédition conservés séparément de l’emplacement', async () => {
    await seedPersonV3(A, personneBrute('p1', 'DUPONT', { panneau: 'G2', logement: '12', rfx: true, reexpedition: true }));
    const s = await genererSauvegardeComplete();
    const d = analyserSauvegarde(s.json).donnees!.destinataires[0];
    expect(d).toMatchObject({ panneau: 'G2', logement: '12', rfx: true, reexpedition: true });
  });

  it('import vers une tournée : fiche existante enrichie (identifiant, boîte, remarque conservés), aucune autre tournée touchée', async () => {
    await seedPersonV3(A, personneBrute('e1', 'DUPONT', { prenom: 'Jean', adresse: '12 Rue Victor Hugo', colonne: 5, remarque: 'Boîte au nom de MARTIN', boiteId: 'b1' }));
    await seedPersonV3(B, personneBrute('x1', 'DUPONT', { prenom: 'Jean', adresse: '12 Rue Victor Hugo' }));
    const r = await importerDansTournee({ kind: 'existante', tourneeId: A }, [ligne({ logement: 'RFX' }), ligne({ panneau: 'FSD' }), ligne({ nom: 'NOUVEAU', panneau: 'G2' })]);
    expect(r).toMatchObject({ count: 1, enrichies: 1, fusion: { doublonsFusionnes: 2, rfxActives: 1, reexpeditionsActivees: 1 } });
    expect(await brut('e1')).toMatchObject({ id: 'e1', colonne: 5, remarque: 'Boîte au nom de MARTIN', boiteId: 'b1', rfx: true, reexpedition: true, panneau: null });
    expect(await brut('x1')).not.toHaveProperty('rfx');
    expect(r.ids).toContain('e1');
  });
});

describe('Synchronisation du statut RFX', () => {
  const p = (extra: Partial<Person> = {}): Person & { tourneeId: string } => ({
    id: 'p1', tourneeId: 'T', nom: 'DUPONT', prenom: null, adresse: '1 Rue X', numeroRue: null, rueId: null,
    colonne: 3, panneau: 'G2', logement: '12', reexpedition: false, reexpeditionDebut: null, reexpeditionFin: null, remarque: null, ...extra,
  });

  it('base connue avant ce champ (sans rfx) : aucune modification fantôme envoyée', () => {
    const base = { ...ligneDestinataire(p()) } as Record<string, unknown>;
    delete base.rfx;
    expect(groupesModifies('destinataires', ligneDestinataire(p()), base)).toEqual([]);
    expect(groupesModifies('destinataires', ligneDestinataire(p({ rfx: true })), base)).toEqual([['rfx']]);
  });

  it('désactivé pendant un envoi : l’ancienne valeur du serveur ne le réactive pas', () => {
    const prepare = ligneDestinataire(p({ rfx: true }));
    const actuelle = ligneDestinataire(p());
    const serveur = { ...ligneDestinataire(p({ rfx: true })), colonne: 9 };
    const fusion = rebaser('destinataires', actuelle, prepare, serveur);
    expect(fusion).toMatchObject({ rfx: false, colonne: 9, panneau: 'G2', logement: '12' });
  });

  it('ligne serveur -> fiche locale : rfx présent uniquement s’il est activé', () => {
    expect(destinataireDepuisLigne({ ...ligneDestinataire(p()), rfx: false }).rfx).toBeUndefined();
    expect(destinataireDepuisLigne({ ...ligneDestinataire(p()), rfx: true }).rfx).toBe(true);
  });
});
