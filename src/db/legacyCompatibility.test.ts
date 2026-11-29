import { beforeEach, describe, expect, it } from 'vitest';
import { creerBaseHeritee, reinitialiserIndexedDB, tourneePrincipale } from './testSupport';
import { getPersons, updatePerson } from './database';

/**
 * Une fiche enregistrée AVANT l'ajout du champ `logement` (et avant que
 * `colonne` devienne facultative) reste parfaitement lisible et modifiable.
 * v3 : la fiche est écrite dans une VRAIE base v2 héritée, puis lue après
 * la migration automatique vers la tournée principale `T`.
 */

beforeEach(() => {
  reinitialiserIndexedDB();
});

async function seedLegacy(record: Record<string, unknown>) {
  await creerBaseHeritee(2, { persons: [record] });
}

describe('Compatibilité ascendante — fiches enregistrées avant le champ logement', () => {
  it('9. une fiche sans numeroRue / rueId / logement reste lisible, colonne intacte, logement -> null', async () => {
    // Forme de stockage d'origine : aucune trace de numeroRue, rueId ou logement.
    await seedLegacy({
      id: 'legacy-1',
      nom: 'LEGACY',
      prenom: 'Ancien',
      adresse: '99 Vieille Rue',
      colonne: 4,
      panneau: 3,
      nomNormalise: 'legacy',
    });

    const persons = await getPersons(await tourneePrincipale());
    expect(persons).toEqual([
      {
        id: 'legacy-1',
        tourneeId: await tourneePrincipale(),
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
    await seedLegacy({
      id: 'legacy-remarque',
      nom: 'SANSREMARQUE',
      prenom: null,
      adresse: '2 Rue Ancienne',
      colonne: 3,
      panneau: null,
      nomNormalise: 'sansremarque',
      // Pas de champ `remarque` du tout dans l'objet stocké.
    });

    const [person] = await getPersons(await tourneePrincipale());
    expect(person.remarque).toBeNull();
  });

  it('sauvegarde une remarque, puis modification, puis suppression -> null', async () => {
    await seedLegacy({
      id: 'legacy-4',
      nom: 'QUATRIEME',
      prenom: null,
      adresse: '9 Rue Z',
      colonne: 1,
      panneau: null,
      nomNormalise: 'quatrieme',
    });

    const [before] = await getPersons(await tourneePrincipale());
    expect(before.remarque).toBeNull();

    await updatePerson(await tourneePrincipale(), { ...before, remarque: 'Boîte au nom de MARTIN' });
    const [withRemarque] = await getPersons(await tourneePrincipale());
    expect(withRemarque.remarque).toBe('Boîte au nom de MARTIN');

    await updatePerson(await tourneePrincipale(), { ...withRemarque, remarque: 'BAL derrière la porte' });
    const [modified] = await getPersons(await tourneePrincipale());
    expect(modified.remarque).toBe('BAL derrière la porte');

    await updatePerson(await tourneePrincipale(), { ...modified, remarque: null });
    const [cleared] = await getPersons(await tourneePrincipale());
    expect(cleared.remarque).toBeNull();
  });

  it('une fiche ancienne sans champ reexpedition est lue avec reexpedition = false', async () => {
    await seedLegacy({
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

    const [person] = await getPersons(await tourneePrincipale());
    expect(person.reexpedition).toBe(false);
  });

  it('sauvegarde avec reexpedition = true, puis modification true -> false', async () => {
    await seedLegacy({
      id: 'legacy-3',
      nom: 'TROISIEME',
      prenom: null,
      adresse: '7 Rue Y',
      colonne: 1,
      panneau: null,
      nomNormalise: 'troisieme',
    });

    const [before] = await getPersons(await tourneePrincipale());
    await updatePerson(await tourneePrincipale(), { ...before, reexpedition: true });
    const [afterTrue] = await getPersons(await tourneePrincipale());
    expect(afterTrue.reexpedition).toBe(true);

    await updatePerson(await tourneePrincipale(), { ...afterTrue, reexpedition: false });
    const [afterFalse] = await getPersons(await tourneePrincipale());
    expect(afterFalse.reexpedition).toBe(false);
  });

  it('une fiche ancienne reste modifiable (ex. bascule vers panneau + logement) sans rien perdre d’autre', async () => {
    await seedLegacy({
      id: 'legacy-2',
      nom: 'ANCIEN2',
      prenom: null,
      adresse: '5 Rue X',
      colonne: 9,
      panneau: null,
      nomNormalise: 'ancien2',
    });

    const [before] = await getPersons(await tourneePrincipale());
    expect(before.logement).toBeNull();
    expect(before.colonne).toBe(9);

    await updatePerson(await tourneePrincipale(), { ...before, colonne: null, panneau: 2, logement: '12B' });

    const [after] = await getPersons(await tourneePrincipale());
    expect(after).toMatchObject({
      id: 'legacy-2',
      nom: 'ANCIEN2',
      colonne: null,
      panneau: 2,
      logement: '12B',
    });
  });
});
