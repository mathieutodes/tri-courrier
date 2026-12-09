import { beforeEach, describe, expect, it } from 'vitest';
import {
  lireBrut,
  personneBrute,
  redemarrerApplication,
  reinitialiserIndexedDB,
  seedPersonV3,
  seedRueV3,
  tourneePrincipale,
} from './testSupport';
import {
  createTournee,
  estBaseVierge,
  getPersons,
  getRues,
  importerDansTournee,
  listTournees,
  lireToutesLesDonnees,
  restaurerSurBaseVierge,
} from './database';
import { __migrationTestHooks } from './testHooks';
import { analyserSauvegarde, genererSauvegardeComplete } from '../services/sauvegardeComplete';
import { __resetPersonStoreForTests, getEtatPersons, refreshPersons } from './personStore';
import { __resetRueStoreForTests } from './rueStore';
import { getEtatTournees, restaurerSauvegarde } from './tourneeStore';
import type { PersonInput } from '../types/person';

/**
 * Import vers une destination, sauvegarde complète et restauration, sur un
 * IndexedDB simulé réaliste. Deux tournées FICTIVES : A et B.
 */

let A = '';
let B = '';

function input(nom: string, extra: Partial<PersonInput> = {}): PersonInput {
  return {
    nom,
    prenom: null,
    adresse: `1 Rue ${nom}`,
    numeroRue: null,
    rueId: null,
    colonne: 1,
    panneau: null,
    logement: null,
    reexpedition: false,
    remarque: null,
    ...extra,
  };
}

async function preparer() {
  A = await tourneePrincipale();
  B = (await createTournee('Tournée 22')).id;
  await seedRueV3(A, 'ra', 'Rue Alpha');
  await seedRueV3(B, 'rb', 'Rue Alpha'); // même nom, autre tournée
  await seedPersonV3(A, personneBrute('a1', 'DUPONT', { prenom: 'Jean', adresse: '3 Rue Alpha', rueId: 'ra', numeroRue: 3 }));
  await seedPersonV3(B, personneBrute('b1', 'DURAND', { adresse: '8 Rue Alpha', rueId: 'rb', numeroRue: 8 }));
}

beforeEach(async () => {
  reinitialiserIndexedDB();
  __resetPersonStoreForTests();
  __resetRueStoreForTests();
  await preparer();
});

describe('Import vers une tournée existante', () => {
  it('ajoute uniquement dans la destination ; rues rapprochées dans la destination seulement', async () => {
    const r = await importerDansTournee({ kind: 'existante', tourneeId: B }, [
      input('NOUVEAU', { adresse: '5 Rue Alpha' }),
    ]);
    expect(r).toMatchObject({ tourneeId: B, count: 1, ruesCreated: 0, tourneeCreee: false });
    const nouveau = (await getPersons(B)).find((p) => p.nom === 'NOUVEAU');
    expect(nouveau?.rueId).toBe('rb'); // jamais 'ra' (tournée A)
    expect((await getPersons(A)).map((p) => p.id)).toEqual(['a1']);
    expect((await getRues(A)).map((x) => x.id)).toEqual(['ra']);
  });

  it('doublons revérifiés dans la destination à la confirmation (données changées depuis l’aperçu)', async () => {
    const r = await importerDansTournee({ kind: 'existante', tourneeId: A }, [
      input('DUPONT', { prenom: 'Jean', adresse: '3 rue alpha' }), // déjà dans A
      input('DURAND', { adresse: '8 Rue Alpha' }), // existe dans B seulement : pas un doublon ici
      input('MARTIN'),
      input('MARTIN'), // répété dans le lot
    ]);
    // Doublons FUSIONNÉS (fiche existante conservée, ligne répétée réunie).
    expect(r).toMatchObject({ count: 2, fusion: { doublonsFusionnes: 2 } });
    expect((await getPersons(A)).map((p) => p.nom).sort()).toEqual(['DUPONT', 'DURAND', 'MARTIN']);
  });

  it('rues fournies par un export de tournée créées même sans destinataire', async () => {
    const r = await importerDansTournee({ kind: 'existante', tourneeId: A }, [], ['Impasse Vide', 'Rue Alpha']);
    expect(r.ruesCreated).toBe(1);
    expect((await getRues(A)).map((x) => x.nom).sort()).toEqual(['Impasse Vide', 'Rue Alpha']);
  });

  it('conserve remarques, panneaux, colonnes, logements et périodes de réexpédition', async () => {
    await importerDansTournee({ kind: 'existante', tourneeId: A }, [
      input('COMPLET', {
        colonne: null,
        panneau: 4,
        logement: 'A12',
        reexpedition: true,
        reexpeditionDebut: '2027-01-01',
        reexpeditionFin: '2027-06-30',
        remarque: 'Ligne 1\nLigne 2',
      }),
    ]);
    expect((await getPersons(A)).find((p) => p.nom === 'COMPLET')).toMatchObject({
      colonne: null,
      panneau: 4,
      logement: 'A12',
      reexpedition: true,
      reexpeditionDebut: '2027-01-01',
      reexpeditionFin: '2027-06-30',
      remarque: 'Ligne 1\nLigne 2',
    });
  });
});

describe('Import vers une nouvelle tournée', () => {
  it('la tournée est créée À LA CONFIRMATION, avec ses destinataires et ses rues', async () => {
    expect(await listTournees()).toHaveLength(2);
    const r = await importerDansTournee({ kind: 'nouvelle', nom: 'Tournée 23' }, [
      input('DUPONT', { prenom: 'Jean', adresse: '3 Rue Alpha' }), // existe dans A : pas un doublon ici
    ]);
    expect(r).toMatchObject({ count: 1, ruesCreated: 1, tourneeCreee: true });
    const t23 = (await listTournees()).find((t) => t.nom === 'Tournée 23')!;
    expect(r.tourneeId).toBe(t23.id);
    expect((await getRues(t23.id)).map((x) => x.nom)).toEqual(['Rue Alpha']);
    expect((await getPersons(A)).map((p) => p.id)).toEqual(['a1']);
  });

  it('nom déjà utilisé : refus, AUCUNE tournée ni donnée créée', async () => {
    await expect(
      importerDansTournee({ kind: 'nouvelle', nom: 'tournee 22' }, [input('X')]),
    ).rejects.toMatchObject({ code: 'nom-tournee-existant' });
    expect(await listTournees()).toHaveLength(2);
    expect(await lireBrut('persons')).toHaveLength(2);
  });
});

describe('Atomicité de l’import', () => {
  it('panne pendant l’import : ni tournée, ni rue, ni destinataire écrits', async () => {
    const avant = await lireToutesLesDonnees();
    __migrationTestHooks.failDuringImport = true;
    await expect(
      importerDansTournee({ kind: 'nouvelle', nom: 'Tournée 24' }, [input('A', { adresse: '1 Rue Neuve' }), input('B')]),
    ).rejects.toThrow('Panne simulée');
    await expect(
      importerDansTournee({ kind: 'existante', tourneeId: A }, [input('C', { adresse: '2 Rue Neuve' })]),
    ).rejects.toThrow('Panne simulée');
    delete __migrationTestHooks.failDuringImport;
    expect(await lireToutesLesDonnees()).toEqual(avant);
  });
});

describe('Sauvegarde complète', () => {
  it('contient tout : tournées, rues (même sans destinataire), destinataires, identifiants, relations', async () => {
    await seedRueV3(A, 'rue-vide', 'Impasse Vide');
    const s = await genererSauvegardeComplete(new Date(2027, 0, 2, 3, 4));
    const fichier = JSON.parse(s.json);
    expect(fichier).toMatchObject({ format: 'tri-courrier-sauvegarde-complete', version: 1 });
    expect(fichier.sauvegardeLe).toBe(new Date(2027, 0, 2, 3, 4).toISOString());
    expect(fichier.tournees.map((t: { nom: string }) => t.nom).sort()).toEqual(['Tournée 22', 'Tournée principale']);
    expect(fichier.rues.map((r: { id: string }) => r.id).sort()).toEqual(['ra', 'rb', 'rue-vide']);
    expect(fichier.destinataires.find((p: { id: string }) => p.id === 'a1')).toMatchObject({ tourneeId: A, rueId: 'ra' });
    expect(s.nomFichier).toBe('tri-courrier_sauvegarde-complete_2027-01-02_0304.json');
    expect(s.resume.totalDestinataires).toBe(2);
  });
});

describe('Restauration complète', () => {
  it('sur une base vierge : données retrouvées EXACTEMENT (identifiants et relations compris)', async () => {
    await seedPersonV3(
      A,
      personneBrute('a2', 'COMPLET', {
        colonne: null,
        panneau: 4,
        logement: 'A12',
        reexpedition: true,
        reexpeditionDebut: '2027-01-01',
        reexpeditionFin: '2027-06-30',
        remarque: 'Ligne 1\nLigne 2',
        rueId: 'rue-disparue', // référence déjà introuvable : conservée telle quelle
      }),
    );
    const origine = await lireToutesLesDonnees();
    const { json } = await genererSauvegardeComplete();

    // Nouvel appareil : installation vierge (« Tournée principale » vide).
    reinitialiserIndexedDB();
    await tourneePrincipale();
    expect((await estBaseVierge()).vierge).toBe(true);

    const analyse = analyserSauvegarde(json);
    expect(analyse.ok).toBe(true);
    expect(analyse.avertissements).toEqual([expect.stringMatching(/COMPLET.*rue référencée introuvable/)]);
    await restaurerSurBaseVierge(analyse.donnees!);

    expect(await lireToutesLesDonnees()).toEqual(origine);
    redemarrerApplication();
    expect(await lireToutesLesDonnees()).toEqual(origine);
  });

  it('base contenant déjà des données : refus, rien n’est modifié', async () => {
    const { json } = await genererSauvegardeComplete();
    const avant = await lireToutesLesDonnees();
    await expect(restaurerSurBaseVierge(analyserSauvegarde(json).donnees!)).rejects.toMatchObject({
      code: 'restauration-refusee',
    });
    expect(await lireToutesLesDonnees()).toEqual(avant);
  });

  it('panne pendant la restauration : annulation complète, base vierge intacte', async () => {
    const { json } = await genererSauvegardeComplete();
    reinitialiserIndexedDB();
    await tourneePrincipale();
    const vierge = await lireToutesLesDonnees();
    __migrationTestHooks.failDuringRestore = true;
    await expect(restaurerSurBaseVierge(analyserSauvegarde(json).donnees!)).rejects.toThrow('Panne simulée');
    delete __migrationTestHooks.failDuringRestore;
    expect(await lireToutesLesDonnees()).toEqual(vierge);
  });

  it('via le store : la tournée active devient une tournée de la sauvegarde et ses données sont chargées', async () => {
    const { json } = await genererSauvegardeComplete();
    reinitialiserIndexedDB();
    __resetPersonStoreForTests();
    await tourneePrincipale();
    await refreshPersons();
    await restaurerSauvegarde(analyserSauvegarde(json).donnees!);
    expect(getEtatTournees().activeId).toBe(B); // « Tournée 22 » < « Tournée principale »
    expect(getEtatPersons()).toMatchObject({ tourneeId: B, statut: 'pret' });
    expect(getEtatPersons().persons.map((p) => p.id)).toEqual(['b1']);
  });
});

describe('Vérification intégrale du fichier de sauvegarde', () => {
  async function sauvegarde(): Promise<Record<string, unknown> & { destinataires: Record<string, unknown>[]; rues: Record<string, unknown>[]; tournees: Record<string, unknown>[] }> {
    return JSON.parse((await genererSauvegardeComplete()).json);
  }

  it.each([
    ['JSON invalide', () => '{ incomplet', /illisible/],
    ['autre format', () => JSON.stringify({ format: 'autre' }), /pas une sauvegarde complète/],
    ['version inconnue', () => JSON.stringify({ format: 'tri-courrier-sauvegarde-complete', version: 7 }), /Version de sauvegarde non prise en charge/],
  ])('%s : refusé', (_cas, contenu, message) => {
    const a = analyserSauvegarde(contenu());
    expect(a.ok).toBe(false);
    expect(a.erreurs[0]).toMatch(message);
  });

  it('fichier modifié (empreinte) : refusé', async () => {
    const f = await sauvegarde();
    f.destinataires[0].nom = 'MODIFIE';
    const a = analyserSauvegarde(JSON.stringify(f));
    expect(a.ok).toBe(false);
    expect(a.erreurs).toEqual([expect.stringMatching(/Empreinte de contrôle incorrecte/)]);
  });

  it('identifiants en double, relations invalides, dates incohérentes, noms de tournée identiques : tous signalés', async () => {
    const f = await sauvegarde();
    f.destinataires.push({ ...f.destinataires[0] }); // id en double
    f.destinataires[1] = { ...f.destinataires[1], rueId: 'ra', tourneeId: B }; // rue de A pour un destinataire de B
    f.rues.push({ id: 'r-orph', nom: 'Rue Orpheline', tourneeId: 'inconnue' });
    f.destinataires.push({ ...f.destinataires[0], id: 'd-dates', reexpeditionDebut: '2027-06-30', reexpeditionFin: '2027-01-01' });
    f.destinataires.push({ ...f.destinataires[0], id: 'd-date-inexistante', reexpeditionDebut: '2027-02-30' });
    f.tournees.push({ id: 'T-bis', nom: 'TOURNÉE 22', creeLe: '2027-01-01T00:00:00Z' });
    const a = analyserSauvegarde(JSON.stringify(f));
    expect(a.ok).toBe(false);
    const tout = a.erreurs.join('\n');
    expect(tout).toMatch(/identifiant en double/);
    expect(tout).toMatch(/rue d’une autre tournée/);
    expect(tout).toMatch(/Rue « Rue Orpheline » : rattachée à aucune tournée/);
    expect(tout).toMatch(/fin avant début/);
    expect(tout).toMatch(/date de début de réexpédition invalide/);
    expect(tout).toMatch(/même nom/);
    expect(a.donnees).toBeNull();
  });
});
