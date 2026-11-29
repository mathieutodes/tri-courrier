import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * IndexedDB simulé (même principe que legacyCompatibility.test.ts) : vérifie
 * que les fiches enregistrées AVANT les dates de réexpédition restent
 * lisibles à l'identique, sans migration ni réécriture.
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
  };
  return { openDB: vi.fn(async () => fakeDb), __stores: stores };
});

import * as idb from 'idb';
import { getAllPersons, updatePerson } from './database';

type FakeStores = Record<'persons' | 'rues', Map<string, Record<string, unknown>>>;
const stores = () => (idb as unknown as { __stores: FakeStores }).__stores;

const LEGACY = {
  id: 'legacy-r',
  nom: 'DUPONT',
  nomNormalise: 'dupont',
  prenom: 'Jean',
  adresse: '12 Rue Victor Hugo',
  numeroRue: 12,
  rueId: 'r1',
  colonne: 5,
  panneau: null,
  logement: null,
  reexpedition: true,
  remarque: null,
};

beforeEach(() => {
  stores().persons.clear();
});

describe('Compatibilité — fiches antérieures aux dates de réexpédition', () => {
  it('une fiche en réexpédition sans dates se lit avec des dates null, sans être réécrite', async () => {
    stores().persons.set(LEGACY.id, { ...LEGACY });
    const [p] = await getAllPersons();
    expect(p.reexpedition).toBe(true);
    expect(p.reexpeditionDebut).toBeNull();
    expect(p.reexpeditionFin).toBeNull();
    // Lecture seule : l'objet stocké est strictement inchangé.
    expect(stores().persons.get(LEGACY.id)).toEqual(LEGACY);
  });

  it('les dates enregistrées sont relues à l’identique (aller-retour IndexedDB)', async () => {
    stores().persons.set(LEGACY.id, { ...LEGACY });
    const [p] = await getAllPersons();
    await updatePerson({ ...p, reexpeditionDebut: '2027-01-01', reexpeditionFin: '2027-06-30' });
    const [relu] = await getAllPersons();
    expect(relu).toMatchObject({
      reexpedition: true,
      reexpeditionDebut: '2027-01-01',
      reexpeditionFin: '2027-06-30',
      nom: 'DUPONT',
      colonne: 5,
    });
  });

  it('une valeur de date corrompue est lue comme null, sans planter ni être effacée', async () => {
    stores().persons.set(LEGACY.id, { ...LEGACY, reexpeditionDebut: 'abc', reexpeditionFin: 42 });
    const [p] = await getAllPersons();
    expect(p.reexpeditionDebut).toBeNull();
    expect(p.reexpeditionFin).toBeNull();
    expect(stores().persons.get(LEGACY.id)?.reexpeditionDebut).toBe('abc');
  });
});
