import { beforeEach, describe, expect, it } from 'vitest';
import {
  creerBaseHeritee,
  lireBrut,
  reinitialiserIndexedDB,
  tourneePrincipale,
} from './testSupport';
import { getPersons, updatePerson } from './database';

/**
 * Fiches enregistrées AVANT les dates de réexpédition : lisibles à
 * l'identique après la migration v3 (VRAIE base v2 héritée, fake-indexeddb).
 */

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
  reinitialiserIndexedDB();
});

describe('Compatibilité — fiches antérieures aux dates de réexpédition', () => {
  it('une fiche en réexpédition sans dates se lit avec des dates null, sans être réécrite', async () => {
    await creerBaseHeritee(2, { persons: [{ ...LEGACY }] });
    const T = await tourneePrincipale();
    const [p] = await getPersons(T);
    expect(p.reexpedition).toBe(true);
    expect(p.reexpeditionDebut).toBeNull();
    expect(p.reexpeditionFin).toBeNull();
    // Seul `tourneeId` a été ajouté par la migration ; aucun autre champ ne change.
    const [brut] = await lireBrut('persons');
    expect(brut).toEqual({ ...LEGACY, tourneeId: T });
  });

  it('les dates enregistrées sont relues à l’identique (aller-retour IndexedDB)', async () => {
    await creerBaseHeritee(2, { persons: [{ ...LEGACY }] });
    const T = await tourneePrincipale();
    const [p] = await getPersons(T);
    await updatePerson(T, { ...p, reexpeditionDebut: '2027-01-01', reexpeditionFin: '2027-06-30' });
    const [relu] = await getPersons(T);
    expect(relu).toMatchObject({
      reexpedition: true,
      reexpeditionDebut: '2027-01-01',
      reexpeditionFin: '2027-06-30',
      nom: 'DUPONT',
      colonne: 5,
    });
  });

  it('une valeur de date corrompue est lue comme null, sans planter ni être effacée', async () => {
    await creerBaseHeritee(2, { persons: [{ ...LEGACY, reexpeditionDebut: 'abc', reexpeditionFin: 42 }] });
    const T = await tourneePrincipale();
    const [p] = await getPersons(T);
    expect(p.reexpeditionDebut).toBeNull();
    expect(p.reexpeditionFin).toBeNull();
    const [brut] = await lireBrut('persons');
    expect(brut.reexpeditionDebut).toBe('abc');
  });
});
