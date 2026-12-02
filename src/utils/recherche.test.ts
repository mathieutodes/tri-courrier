import { describe, expect, it } from 'vitest';
import { rechercherDestinataires } from './recherche';
import type { Person } from '../types/person';

const mk = (id: string, nom: string, prenom: string | null, colonne: number): Person => ({
  id,
  nom,
  prenom,
  adresse: `${colonne} rue Test`,
  numeroRue: null,
  rueId: null,
  colonne,
  panneau: null,
  logement: null,
  reexpedition: false,
  remarque: null,
});

const persons: Person[] = [
  mk('1', 'DUPONT', 'Jean', 5),
  mk('2', 'DUPONT', 'Marie', 3),
  mk('3', 'DURAND', 'Michel', 8),
  mk('4', 'DUVAL', 'Anaïs', 2),
  mk('5', 'DUMONT', 'Élise', 9),
  mk('6', 'MARTIN', 'Sophie', 2),
  mk('7', 'Dùpré', null, 7),
];

const noms = (list: Person[]) => list.map((p) => p.id).sort();

describe('rechercherDestinataires', () => {
  it('vide si la requête est vide', () => {
    expect(rechercherDestinataires(persons, '')).toEqual([]);
    expect(rechercherDestinataires(persons, '   ')).toEqual([]);
  });

  it('"D" → tous les noms commençant par D', () => {
    expect(noms(rechercherDestinataires(persons, 'D'))).toEqual(['1', '2', '3', '4', '5', '7']);
  });

  it('"DU" → tous les noms commençant par DU (dont Dùpré → "dupre")', () => {
    expect(noms(rechercherDestinataires(persons, 'DU'))).toEqual(['1', '2', '3', '4', '5', '7']);
  });

  it('"DUP" → DUPONT et Dùpré', () => {
    expect(noms(rechercherDestinataires(persons, 'DUP'))).toEqual(['1', '2', '7']);
  });

  it('"DUPO" → uniquement DUPONT', () => {
    expect(noms(rechercherDestinataires(persons, 'DUPO'))).toEqual(['1', '2']);
  });

  it('"DUPONT" → tous les DUPONT', () => {
    expect(noms(rechercherDestinataires(persons, 'DUPONT'))).toEqual(['1', '2']);
  });

  it('insensible à la casse', () => {
    expect(noms(rechercherDestinataires(persons, 'dupont'))).toEqual(['1', '2']);
  });

  it('insensible aux accents (préfixe et nom)', () => {
    expect(noms(rechercherDestinataires(persons, 'dup'))).toEqual(['1', '2', '7']); // inclut Dùpré
    expect(noms(rechercherDestinataires(persons, 'dùp'))).toEqual(['1', '2', '7']);
  });

  it('ne cherche pas dans l’adresse', () => {
    expect(rechercherDestinataires(persons, 'rue')).toEqual([]);
  });

  const isley = mk('g', 'GEDEON', 'Isley', 1);
  it.each(['G', 'GED', 'GEDEON', 'ISL', 'ISLEY', 'GEDEON ISLEY', 'ISLEY GEDEON', 'gédéon', 'isl ged'])(
    'GEDEON Isley retrouvé, une seule fois, avec « %s »',
    (q) => {
      expect(noms(rechercherDestinataires([...persons, isley], q))).toEqual(['g']);
    },
  );

  it('noms et prénoms composés : préfixe de chaque mot', () => {
    const p = mk('c', 'LE GOFF-D’ANGELO', 'Jean-Élie', 1);
    for (const q of ['goff', 'angelo', 'elie', 'jean-elie', 'elie goff', "d'ang"]) {
      expect(noms(rechercherDestinataires([p], q))).toEqual(['c']);
    }
    expect(rechercherDestinataires([p], 'goff goff')).toEqual([]); // un mot = une correspondance
  });

  it('nom de famille d’abord, prénom ensuite, sans doublon', () => {
    const liste = [mk('p', 'ALBA', 'Martin', 1), mk('n', 'MARTIN', 'Martine', 1), mk('m', 'LE MARTIN', null, 1)];
    expect(rechercherDestinataires(liste, 'mart').map((p) => p.id)).toEqual(['n', 'm', 'p']);
  });

  it('« partie du nom » : seulement si demandé, en dernier', () => {
    expect(rechercherDestinataires(persons, 'pont')).toEqual([]);
    expect(noms(rechercherDestinataires(persons, 'pont', true))).toEqual(['1', '2']);
  });
});
