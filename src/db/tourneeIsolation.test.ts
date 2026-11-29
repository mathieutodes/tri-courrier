import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  lireBrut,
  personneBrute,
  reinitialiserIndexedDB,
  seedPersonV3,
  seedRueV3,
  tourneePrincipale,
} from './testSupport';
import {
  addPerson,
  addRue,
  bulkAddPersons,
  bulkAddPersonsResolvingRues,
  countTournee,
  createTournee,
  deleteAllPersons,
  deletePerson,
  deleteRue,
  deleteTournee,
  getPersons,
  getRues,
  getTourneeActiveId,
  listTournees,
  renameTournee,
  searchByNom,
  setTourneeActiveId,
  updatePerson,
  updateRue,
} from './database';
import {
  __resetPersonStoreForTests,
  getCurrentTourneeId,
  getPersonsSnapshot,
  refreshPersons,
  updatePersonSynced,
} from './personStore';
import { __resetRueStoreForTests } from './rueStore';
import type { PersonInput } from '../types/person';

/**
 * Cloisonnement des données entre tournées (couche de données v3).
 * Deux tournées fictives : A (« Tournée principale ») et B.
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

beforeEach(async () => {
  reinitialiserIndexedDB();
  __resetPersonStoreForTests();
  __resetRueStoreForTests();
  A = await tourneePrincipale();
  B = (await createTournee('Tournée 22')).id;
});

describe('Identifiant de tournée obligatoire et vérifié', () => {
  it.each([
    ['getPersons', () => getPersons('')],
    ['getRues', () => getRues('   ')],
    ['searchByNom', () => searchByNom(undefined as unknown as string, 'X')],
    ['addPerson', () => addPerson('', input('X'))],
    ['deleteAllPersons', () => deleteAllPersons(null as unknown as string)],
    ['addRue', () => addRue('', 'Rue X')],
  ])('%s refuse un identifiant vide ou absent', async (_nom, appel) => {
    await expect(appel()).rejects.toMatchObject({ code: 'tournee-invalide' });
  });

  it('refuse une tournée inexistante, en lecture comme en écriture, sans rien écrire', async () => {
    await expect(getPersons('inconnue')).rejects.toMatchObject({ code: 'tournee-introuvable' });
    await expect(addPerson('inconnue', input('X'))).rejects.toMatchObject({ code: 'tournee-introuvable' });
    await expect(addRue('inconnue', 'Rue X')).rejects.toMatchObject({ code: 'tournee-introuvable' });
    await expect(deleteAllPersons('inconnue')).rejects.toMatchObject({ code: 'tournee-introuvable' });
    expect(await lireBrut('persons')).toEqual([]);
    expect(await lireBrut('rues')).toEqual([]);
  });
});

describe('Lectures isolées', () => {
  it('destinataires, rues et recherche ne renvoient que la tournée demandée', async () => {
    await addPerson(A, input('DUPONT'));
    await addPerson(B, input('DUPOND'));
    await addRue(A, 'Rue Alpha');
    await addRue(B, 'Rue Beta');

    expect((await getPersons(A)).map((p) => p.nom)).toEqual(['DUPONT']);
    expect((await getPersons(B)).map((p) => p.nom)).toEqual(['DUPOND']);
    expect((await getRues(A)).map((r) => r.nom)).toEqual(['Rue Alpha']);
    expect((await getRues(B)).map((r) => r.nom)).toEqual(['Rue Beta']);
    expect((await searchByNom(A, 'DUPO')).map((p) => p.nom)).toEqual(['DUPONT']);
    expect((await searchByNom(B, 'DUPO')).map((p) => p.nom)).toEqual(['DUPOND']);
    expect(await countTournee(A)).toEqual({ destinataires: 1, rues: 1 });
  });

  it('chaque enregistrement lu porte sa tournée', async () => {
    await addPerson(B, input('MARTIN'));
    expect((await getPersons(B))[0].tourneeId).toBe(B);
  });
});

describe('Écritures cloisonnées', () => {
  it('modifier un destinataire de A en passant par B est refusé ; A reste intact', async () => {
    const p = await addPerson(A, input('DUPONT'));
    await expect(updatePerson(B, { ...p, nom: 'PIRATE' })).rejects.toMatchObject({ code: 'hors-tournee' });
    expect((await getPersons(A))[0].nom).toBe('DUPONT');
    expect(await getPersons(B)).toEqual([]);
  });

  it('impossible de déplacer un destinataire vers une autre tournée via son champ tourneeId', async () => {
    const p = await addPerson(A, input('DUPONT'));
    await expect(updatePerson(A, { ...p, tourneeId: B })).rejects.toMatchObject({ code: 'hors-tournee' });
    expect((await lireBrut('persons'))[0].tourneeId).toBe(A);
  });

  it('supprimer un destinataire de A en passant par B est refusé', async () => {
    const p = await addPerson(A, input('DUPONT'));
    await expect(deletePerson(B, p.id)).rejects.toMatchObject({ code: 'hors-tournee' });
    expect(await getPersons(A)).toHaveLength(1);
  });

  it('modifier / supprimer une rue de A en passant par B est refusé', async () => {
    const r = await addRue(A, 'Rue Alpha');
    await expect(updateRue(B, { ...r, nom: 'Rue Pirate' })).rejects.toMatchObject({ code: 'hors-tournee' });
    await expect(deleteRue(B, r.id)).rejects.toMatchObject({ code: 'hors-tournee' });
    expect((await getRues(A)).map((x) => x.nom)).toEqual(['Rue Alpha']);
  });

  it('modifier un destinataire supprimé entre-temps est refusé (pas de recréation)', async () => {
    const p = await addPerson(A, input('DUPONT'));
    await deletePerson(A, p.id);
    await expect(updatePerson(A, p)).rejects.toMatchObject({ code: 'destinataire-introuvable' });
    expect(await getPersons(A)).toEqual([]);
  });
});

describe('Relations entre deux tournées refusées', () => {
  it('ajout d’un destinataire de B pointant vers une rue de A', async () => {
    const rueA = await addRue(A, 'Rue Alpha');
    await expect(addPerson(B, input('X', { rueId: rueA.id }))).rejects.toMatchObject({
      code: 'relation-inter-tournees',
    });
    expect(await getPersons(B)).toEqual([]);
  });

  it('modification d’un destinataire pour pointer vers une rue d’une autre tournée', async () => {
    const rueB = await addRue(B, 'Rue Beta');
    const p = await addPerson(A, input('DUPONT'));
    await expect(updatePerson(A, { ...p, rueId: rueB.id })).rejects.toMatchObject({
      code: 'relation-inter-tournees',
    });
    expect((await getPersons(A))[0].rueId).toBeNull();
  });

  it('rue inexistante refusée à l’ajout', async () => {
    await expect(addPerson(A, input('X', { rueId: 'fantome' }))).rejects.toMatchObject({
      code: 'rue-introuvable',
    });
  });

  it('import en lot : une seule relation interdite annule TOUT le lot (aucune écriture partielle)', async () => {
    const rueA = await addRue(A, 'Rue Alpha');
    await expect(
      bulkAddPersonsResolvingRues(B, [
        input('OK1', { adresse: '3 Rue Beta' }),
        input('OK2'),
        input('KO', { rueId: rueA.id }),
      ]),
    ).rejects.toMatchObject({ code: 'relation-inter-tournees' });
    expect(await getPersons(B)).toEqual([]);
    expect(await getRues(B)).toEqual([]); // la rue « Rue Beta » n'a pas été créée non plus
    await expect(bulkAddPersons(B, [input('OK'), input('KO', { rueId: rueA.id })])).rejects.toBeDefined();
    expect(await getPersons(B)).toEqual([]);
  });
});

describe('Import : résolution des rues limitée à la tournée de destination', () => {
  it('même nom de rue dans A et B : l’import dans B utilise/crée la rue de B, A intacte', async () => {
    await seedRueV3(A, 'rue-a', 'Rue Commune');
    const { ruesCreated } = await bulkAddPersonsResolvingRues(B, [
      input('NOUVEAU', { adresse: '5 Rue Commune' }),
    ]);
    expect(ruesCreated).toBe(1);
    const [rueB] = await getRues(B);
    expect(rueB.nom).toBe('Rue Commune');
    expect(rueB.id).not.toBe('rue-a');
    expect((await getPersons(B))[0].rueId).toBe(rueB.id);
    expect((await getRues(A)).map((r) => r.id)).toEqual(['rue-a']);
  });
});

describe('Suppression totale limitée à une seule tournée', () => {
  it('vider A ne touche ni aux destinataires de B, ni aux rues de A et B', async () => {
    await addPerson(A, input('A1'));
    await addPerson(A, input('A2'));
    await addPerson(B, input('B1'));
    await addRue(A, 'Rue Alpha');
    await addRue(B, 'Rue Beta');

    expect(await deleteAllPersons(A)).toBe(2);

    expect(await getPersons(A)).toEqual([]);
    expect((await getPersons(B)).map((p) => p.nom)).toEqual(['B1']);
    expect(await getRues(A)).toHaveLength(1);
    expect(await getRues(B)).toHaveLength(1);
  });

  it('n’utilise jamais IDBObjectStore.clear()', async () => {
    const clear = vi.spyOn(IDBObjectStore.prototype, 'clear');
    await addPerson(A, input('A1'));
    await deleteAllPersons(A);
    await deleteTournee(B, 'Tournée 22');
    expect(clear).not.toHaveBeenCalled();
    clear.mockRestore();
  });
});

describe('Gestion des tournées (couche de données)', () => {
  it('noms libres, uniques sans tenir compte de la casse ni des accents', async () => {
    await createTournee('Secteur Nord');
    await createTournee('21');
    await expect(createTournee('tournee 22')).rejects.toMatchObject({ code: 'nom-tournee-existant' });
    await expect(createTournee('   ')).rejects.toMatchObject({ code: 'nom-tournee-invalide' });
    await expect(createTournee('x'.repeat(61))).rejects.toMatchObject({ code: 'nom-tournee-invalide' });
    expect((await listTournees()).map((t) => t.nom)).toEqual([
      '21',
      'Secteur Nord',
      'Tournée 22',
      'Tournée principale',
    ]);
  });

  it('renommer conserve l’identifiant et les données', async () => {
    await addPerson(A, input('DUPONT'));
    const t = await renameTournee(A, 'Tournée 21');
    expect(t.id).toBe(A);
    expect((await getPersons(A)).map((p) => p.nom)).toEqual(['DUPONT']);
    await expect(renameTournee(A, 'TOURNÉE 22')).rejects.toMatchObject({ code: 'nom-tournee-existant' });
    await expect(renameTournee(A, 'tournée 21')).resolves.toMatchObject({ nom: 'tournée 21' });
  });

  it('suppression : nom exact exigé, uniquement ses propres données', async () => {
    await addPerson(A, input('A1'));
    await addPerson(B, input('B1'));
    await addRue(B, 'Rue Beta');

    await expect(deleteTournee(B, 'tournée 22')).rejects.toMatchObject({ code: 'confirmation-invalide' });
    expect(await getPersons(B)).toHaveLength(1);

    expect(await deleteTournee(B, 'Tournée 22')).toEqual({ destinataires: 1, rues: 1 });
    expect((await listTournees()).map((t) => t.id)).toEqual([A]);
    expect((await getPersons(A)).map((p) => p.nom)).toEqual(['A1']);
    expect((await lireBrut('persons')).every((p) => p.tourneeId === A)).toBe(true);
    expect(await lireBrut('rues')).toEqual([]);
  });

  it('la dernière tournée ne peut pas être supprimée', async () => {
    await deleteTournee(B, 'Tournée 22');
    await expect(deleteTournee(A, 'Tournée principale')).rejects.toMatchObject({ code: 'derniere-tournee' });
    expect(await listTournees()).toHaveLength(1);
  });

  it('supprimer la tournée active efface la préférence (repli automatique)', async () => {
    await setTourneeActiveId(B);
    expect(await getTourneeActiveId()).toBe(B);
    await deleteTournee(B, 'Tournée 22');
    expect(await getTourneeActiveId()).toBeNull();
    await expect(setTourneeActiveId('inconnue')).rejects.toMatchObject({ code: 'tournee-introuvable' });
  });
});

describe('Stores : changement de tournée et opérations asynchrones', () => {
  beforeEach(async () => {
    await setTourneeActiveId(A);
  });

  it('le cache ne contient que la tournée active et suit son changement', async () => {
    await seedPersonV3(A, personneBrute('pa', 'ALPHA'));
    await seedPersonV3(B, personneBrute('pb', 'BRAVO'));

    await refreshPersons();
    expect(getCurrentTourneeId()).toBe(A);
    expect(getPersonsSnapshot().map((p) => p.nom)).toEqual(['ALPHA']);

    await setTourneeActiveId(B);
    await refreshPersons();
    expect(getCurrentTourneeId()).toBe(B);
    expect(getPersonsSnapshot().map((p) => p.nom)).toEqual(['BRAVO']);
  });

  it('une modification préparée dans A puis validée après un passage à B est refusée, jamais appliquée à B', async () => {
    await seedPersonV3(A, personneBrute('pa', 'ALPHA'));
    await refreshPersons();
    const fiche = getPersonsSnapshot()[0]; // fiche ouverte pendant que A était active

    await setTourneeActiveId(B);
    await refreshPersons();

    await expect(updatePersonSynced({ ...fiche, nom: 'MODIFIE' })).rejects.toMatchObject({
      code: 'hors-tournee',
    });
    const [brut] = await lireBrut('persons');
    expect(brut).toMatchObject({ id: 'pa', nom: 'ALPHA', tourneeId: A });
  });
});
