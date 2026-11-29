import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Simule IndexedDB (store `persons`) pour vérifier qu'une fiche enregistrée
 * AVANT l'ajout du champ `logement` (et avant que `colonne` devienne
 * facultative) reste parfaitement lisible et modifiable.
 */
vi.mock('idb', () => {
  const stores: Record<'persons' | 'rues', Map<string, Record<string, unknown>>> = {
    persons: new Map(),
    rues: new Map(),
  };
  const fakeDb = {
    async getAll(name: 'persons' | 'rues') {
      return [...stores[name].values()];
    },
    async put(name: 'persons' | 'rues', value: { id: string }) {
      stores[name].set(value.id, value);
    },
    async delete(name: 'persons' | 'rues', id: string) {
      stores[name].delete(id);
    },
    async clear(name: 'persons' | 'rues') {
      stores[name].clear();
    },
  };
  return { openDB: vi.fn(async () => fakeDb), __stores: stores };
});

import * as idb from 'idb';
import { getAllPersons, updatePerson } from './database';

type FakeStores = Record<'persons' | 'rues', Map<string, Record<string, unknown>>>;
const stores = () => (idb as unknown as { __stores: FakeStores }).__stores;

beforeEach(() => {
  stores().persons.clear();
  stores().rues.clear();
});

describe('Compatibilité ascendante — fiches enregistrées avant le champ logement', () => {
  it('9. une fiche sans numeroRue / rueId / logement reste lisible, colonne intacte, logement -> null', async () => {
    // Forme de stockage d'origine : aucune trace de numeroRue, rueId ou logement.
    stores().persons.set('legacy-1', {
      id: 'legacy-1',
      nom: 'LEGACY',
      prenom: 'Ancien',
      adresse: '99 Vieille Rue',
      colonne: 4,
      panneau: 3,
      nomNormalise: 'legacy',
    });

    const persons = await getAllPersons();
    expect(persons).toEqual([
      {
        id: 'legacy-1',
        nom: 'LEGACY',
        prenom: 'Ancien',
        adresse: '99 Vieille Rue',
        numeroRue: null,
        rueId: null,
        colonne: 4,
        panneau: 3,
        logement: null,
        reexpedition: false,
        reexpeditionDebut: null,
        reexpeditionFin: null,
        remarque: null,
      },
    ]);
  });

  it('une fiche ancienne sans champ remarque est lue avec remarque = null', async () => {
    stores().persons.set('legacy-remarque', {
      id: 'legacy-remarque',
      nom: 'SANSREMARQUE',
      prenom: null,
      adresse: '2 Rue Ancienne',
      colonne: 3,
      panneau: null,
      nomNormalise: 'sansremarque',
      // Pas de champ `remarque` du tout dans l'objet stocké.
    });

    const [person] = await getAllPersons();
    expect(person.remarque).toBeNull();
  });

  it('sauvegarde une remarque, puis modification, puis suppression -> null', async () => {
    stores().persons.set('legacy-4', {
      id: 'legacy-4',
      nom: 'QUATRIEME',
      prenom: null,
      adresse: '9 Rue Z',
      colonne: 1,
      panneau: null,
      nomNormalise: 'quatrieme',
    });

    const [before] = await getAllPersons();
    expect(before.remarque).toBeNull();

    await updatePerson({ ...before, remarque: 'Boîte au nom de MARTIN' });
    const [withRemarque] = await getAllPersons();
    expect(withRemarque.remarque).toBe('Boîte au nom de MARTIN');

    await updatePerson({ ...withRemarque, remarque: 'BAL derrière la porte' });
    const [modified] = await getAllPersons();
    expect(modified.remarque).toBe('BAL derrière la porte');

    await updatePerson({ ...modified, remarque: null });
    const [cleared] = await getAllPersons();
    expect(cleared.remarque).toBeNull();
  });

  it('une fiche ancienne sans champ reexpedition est lue avec reexpedition = false', async () => {
    stores().persons.set('legacy-reexp', {
      id: 'legacy-reexp',
      nom: 'SANSCHAMP',
      prenom: null,
      adresse: '1 Rue Ancienne',
      colonne: 2,
      panneau: null,
      nomNormalise: 'sanschamp',
      // Pas de champ `reexpedition` du tout dans l'objet stocké — simule une
      // fiche enregistrée avant l'ajout de ce champ.
    });

    const [person] = await getAllPersons();
    expect(person.reexpedition).toBe(false);
  });

  it('sauvegarde avec reexpedition = true, puis modification true -> false', async () => {
    stores().persons.set('legacy-3', {
      id: 'legacy-3',
      nom: 'TROISIEME',
      prenom: null,
      adresse: '7 Rue Y',
      colonne: 1,
      panneau: null,
      nomNormalise: 'troisieme',
    });

    const [before] = await getAllPersons();
    await updatePerson({ ...before, reexpedition: true });
    const [afterTrue] = await getAllPersons();
    expect(afterTrue.reexpedition).toBe(true);

    await updatePerson({ ...afterTrue, reexpedition: false });
    const [afterFalse] = await getAllPersons();
    expect(afterFalse.reexpedition).toBe(false);
  });

  it('une fiche ancienne reste modifiable (ex. bascule vers panneau + logement) sans rien perdre d’autre', async () => {
    stores().persons.set('legacy-2', {
      id: 'legacy-2',
      nom: 'ANCIEN2',
      prenom: null,
      adresse: '5 Rue X',
      colonne: 9,
      panneau: null,
      nomNormalise: 'ancien2',
    });

    const [before] = await getAllPersons();
    expect(before.logement).toBeNull();
    expect(before.colonne).toBe(9);

    await updatePerson({ ...before, colonne: null, panneau: 2, logement: '12B' });

    const [after] = await getAllPersons();
    expect(after).toMatchObject({
      id: 'legacy-2',
      nom: 'ANCIEN2',
      colonne: null,
      panneau: 2,
      logement: '12B',
    });
  });
});
