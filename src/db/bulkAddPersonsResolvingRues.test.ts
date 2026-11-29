import { beforeEach, describe, expect, it } from 'vitest';
import { reinitialiserIndexedDB, seedPersonV3, seedRueV3, tourneePrincipale } from './testSupport';

/**
 * `bulkAddPersonsResolvingRues()` avec le VRAI code de `database.ts` sur un
 * IndexedDB simulé réaliste (fake-indexeddb). v3 : tout se passe dans la
 * tournée principale `T`.
 */

import { bulkAddPersonsResolvingRues, getPersons, getRues } from './database';
import type { PersonInput } from '../types/person';

let T = '';

async function seedRue(id: string, nom: string) {
  await seedRueV3(T, id, nom);
}

function csvInput(nom: string, adresse: string, colonne = 1): PersonInput {
  return {
    nom,
    prenom: null,
    adresse,
    numeroRue: null,
    rueId: null,
    colonne,
    panneau: null,
    logement: null,
    reexpedition: false,
    remarque: null,
  };
}

beforeEach(async () => {
  reinitialiserIndexedDB();
  T = await tourneePrincipale();
});

describe('bulkAddPersonsResolvingRues', () => {
  it('1. catalogue vide : "35 Rue Claude Kogan" crée la rue "Rue Claude Kogan"', async () => {
    const { count, ruesCreated } = await bulkAddPersonsResolvingRues(T, [
      csvInput('DUPONT', '35 Rue Claude Kogan'),
    ]);
    expect(count).toBe(1);
    expect(ruesCreated).toBe(1);

    const rues = await getRues(T);
    expect(rues.map((r) => r.nom)).toEqual(['Rue Claude Kogan']);
  });

  it('2. 100 destinataires à la même adresse ne créent la rue qu’une seule fois', async () => {
    const inputs = Array.from({ length: 100 }, (_, i) =>
      csvInput(`PERSONNE${i}`, '35 Rue Claude Kogan'),
    );

    const { count, ruesCreated } = await bulkAddPersonsResolvingRues(T, inputs);

    expect(count).toBe(100);
    expect(ruesCreated).toBe(1);
    expect(await getRues(T)).toHaveLength(1);
    expect(await getPersons(T)).toHaveLength(100);
  });

  it('3. un import ultérieur sur la même rue ("37 Rue Claude Kogan") ne recrée rien', async () => {
    await bulkAddPersonsResolvingRues(T, [csvInput('DUPONT', '35 Rue Claude Kogan')]);

    const { ruesCreated } = await bulkAddPersonsResolvingRues(T, [
      csvInput('MARTIN', '37 Rue Claude Kogan'),
    ]);

    expect(ruesCreated).toBe(0);
    const rues = await getRues(T);
    expect(rues).toHaveLength(1);
    expect(rues[0].nom).toBe('Rue Claude Kogan');
  });

  it('4. majuscules / minuscules / espaces différents : jamais de doublon', async () => {
    await bulkAddPersonsResolvingRues(T, [
      csvInput('A', '1 Rue Claude Kogan'),
      csvInput('B', '2 RUE CLAUDE KOGAN'),
      csvInput('C', '3 rue claude kogan'),
      csvInput('D', '4   Rue   Claude   Kogan  '),
    ]);

    const rues = await getRues(T);
    expect(rues).toHaveLength(1);
  });

  it('5. plusieurs rues différentes (dont un doublon interne au lot) : chacune créée une seule fois', async () => {
    const { ruesCreated } = await bulkAddPersonsResolvingRues(T, [
      csvInput('A', '35 Rue Claude Kogan'),
      csvInput('B', '12 Avenue de Constantine'),
      csvInput('C', '8 Rue Victor Hugo'),
      csvInput('D', '36 Rue Claude Kogan'), // même rue que A, numéro différent
    ]);

    expect(ruesCreated).toBe(3);
    const noms = (await getRues(T)).map((r) => r.nom).sort();
    expect(noms).toEqual(['Avenue de Constantine', 'Rue Claude Kogan', 'Rue Victor Hugo']);
  });

  it('6. numeroRue et rueId sont correctement renseignés sur la personne importée', async () => {
    await bulkAddPersonsResolvingRues(T, [csvInput('DUPONT', '35 Rue Claude Kogan')]);

    const [person] = await getPersons(T);
    const [rue] = await getRues(T);
    expect(person.numeroRue).toBe(35);
    expect(person.rueId).toBe(rue.id);
    expect(person.adresse).toBe('35 Rue Claude Kogan'); // compatibilité conservée
  });

  it('7. adresse non décomposable : la personne est importée, aucune rue invalide créée', async () => {
    const { count, ruesCreated } = await bulkAddPersonsResolvingRues(T, [
      csvInput('DUPONT', 'Chez le gardien, bâtiment C'),
    ]);

    expect(count).toBe(1);
    expect(ruesCreated).toBe(0);

    const [person] = await getPersons(T);
    expect(person.adresse).toBe('Chez le gardien, bâtiment C');
    expect(person.numeroRue).toBeNull();
    expect(person.rueId).toBeNull();
    expect(await getRues(T)).toHaveLength(0);
  });

  it('8. les rues déjà enregistrées avant l’import restent intactes (même id)', async () => {
    await seedRue('r1', 'Rue Pasteur');

    await bulkAddPersonsResolvingRues(T, [csvInput('DUPONT', '35 Rue Claude Kogan')]);

    const rues = await getRues(T);
    expect(rues.map((r) => r.nom).sort()).toEqual(['Rue Claude Kogan', 'Rue Pasteur']);
    expect(rues.find((r) => r.nom === 'Rue Pasteur')?.id).toBe('r1');
  });

  it('réutilise une rue déjà enregistrée (comparaison normalisée) au lieu d’en recréer une', async () => {
    await seedRue('r1', 'Rue Claude Kogan');

    const { ruesCreated } = await bulkAddPersonsResolvingRues(T, [
      csvInput('DUPONT', '35 rue   CLAUDE kogan'),
    ]);

    expect(ruesCreated).toBe(0);
    expect(await getRues(T)).toHaveLength(1);
    const [person] = await getPersons(T);
    expect(person.rueId).toBe('r1');
  });

  it('12. crée automatiquement la rue pour un import de fiches PANNEAU + LOGEMENT (sans colonne)', async () => {
    const inputs: PersonInput[] = [
      {
        nom: 'LEROY',
        prenom: null,
        adresse: '3 Rue des Tilleuls',
        numeroRue: null,
        rueId: null,
        colonne: null,
        panneau: 4,
        logement: '314',
        reexpedition: false,
        remarque: null,
      },
      {
        nom: 'PETIT',
        prenom: null,
        adresse: '5 Rue des Tilleuls',
        numeroRue: null,
        rueId: null,
        colonne: null,
        panneau: 4,
        logement: '315',
        reexpedition: false,
        remarque: null,
      },
    ];

    const { count, ruesCreated } = await bulkAddPersonsResolvingRues(T, inputs);

    expect(count).toBe(2);
    expect(ruesCreated).toBe(1); // une seule rue malgré 2 fiches logement différentes

    const rues = await getRues(T);
    expect(rues.map((r) => r.nom)).toEqual(['Rue des Tilleuls']);

    const persons = await getPersons(T);
    expect(persons.every((p) => p.rueId === rues[0].id)).toBe(true);
    expect(persons.every((p) => p.colonne === null)).toBe(true);
    expect(persons.find((p) => p.logement === '314')?.numeroRue).toBe(3);
    expect(persons.find((p) => p.logement === '315')?.numeroRue).toBe(5);
  });

  it('ne touche jamais aux personnes déjà enregistrées', async () => {
    await seedPersonV3(T, {
      id: 'p0',
      nom: 'EXISTANT',
      prenom: null,
      adresse: '1 Rue Ancienne',
      numeroRue: null,
      rueId: null,
      colonne: 1,
      panneau: null,
      nomNormalise: 'existant',
    });

    await bulkAddPersonsResolvingRues(T, [csvInput('DUPONT', '35 Rue Claude Kogan')]);

    const persons = await getPersons(T);
    expect(persons.map((p) => p.nom).sort()).toEqual(['DUPONT', 'EXISTANT']);
  });
});
