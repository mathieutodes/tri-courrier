import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  personneBrute,
  reinitialiserIndexedDB,
  seedPersonV3,
  seedRueV3,
  tourneePrincipale,
} from './testSupport';
import { createTournee, deleteAllPersons, getPersons, getRues } from './database';

let T = '';

beforeEach(async () => {
  reinitialiserIndexedDB();
  T = await tourneePrincipale();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('deleteAllPersons (v3 : une seule tournée)', () => {
  it('supprime toutes les personnes de la tournée et renvoie leur nombre', async () => {
    await seedPersonV3(T, personneBrute('p1', 'DUPONT'));
    await seedPersonV3(T, personneBrute('p2', 'MARTIN'));
    expect(await getPersons(T)).toHaveLength(2);

    expect(await deleteAllPersons(T)).toBe(2);

    expect(await getPersons(T)).toEqual([]);
  });

  it('ne touche jamais au store des rues', async () => {
    await seedPersonV3(T, personneBrute('p1', 'DUPONT'));
    await seedRueV3(T, 'r1', 'Rue Victor Hugo');
    await seedRueV3(T, 'r2', 'Rue Pasteur');

    await deleteAllPersons(T);

    const rues = await getRues(T);
    expect(rues.map((r) => r.nom).sort()).toEqual(['Rue Pasteur', 'Rue Victor Hugo']);
  });

  it('n’appelle JAMAIS clear() (aucun store vidé globalement)', async () => {
    const clear = vi.spyOn(IDBObjectStore.prototype, 'clear');
    await seedPersonV3(T, personneBrute('p1', 'DUPONT'));
    await deleteAllPersons(T);
    expect(clear).not.toHaveBeenCalled();
  });

  it('ne supprime rien dans une autre tournée', async () => {
    const autre = await createTournee('Tournée 22');
    await seedPersonV3(T, personneBrute('p1', 'DUPONT'));
    await seedPersonV3(autre.id, personneBrute('p2', 'MARTIN'));

    await deleteAllPersons(T);

    expect(await getPersons(T)).toEqual([]);
    expect((await getPersons(autre.id)).map((p) => p.id)).toEqual(['p2']);
  });

  it('fonctionne aussi quand la tournée est déjà vide', async () => {
    await expect(deleteAllPersons(T)).resolves.toBe(0);
    expect(await getPersons(T)).toEqual([]);
  });
});
