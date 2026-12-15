import { describe, expect, it } from 'vitest';
import { boitesDeLAdresse, cleAdresse } from '../services/controle';
import type { Person } from '../types/person';
import {
  configurationInitiale,
  erreurConfiguration,
  lignesDepuisConfiguration,
  memeConfiguration,
  memeHauteur,
  nombreColonnes,
  panneauVide,
  totalEmplacements,
} from './configuration';
import { nouvelleColonnePlan } from './modele';

// Données FICTIVES.
const T = 'aaaaaaaa-0000-4000-8000-000000000027';
const ADR = '37 Rue Fictive';
const p = (id: string, nom: string, panneau: number | string | null, colonne: number | null) =>
  ({ id, nom, prenom: null, adresse: ADR, numeroRue: 37, rueId: null, colonne, panneau, logement: null, reexpedition: false, reexpeditionDebut: null, reexpeditionFin: null, remarque: null }) as Person;

describe('configuration du plan', () => {
  it('16 colonnes × 5 boîtes : 80 emplacements générés d’un coup', () => {
    let c = nombreColonnes(panneauVide(), 16);
    c = memeHauteur(c, 5);
    expect(totalEmplacements([c])).toBe(80);
    const { lignes } = lignesDepuisConfiguration([c], [], T, ADR);
    expect(lignes).toHaveLength(16);
    expect(lignes.every((l) => l.emplacements.length === 5 && l.emplacements.every((e) => e === null))).toBe(true);
  });

  it('proposition d’après les boîtes existantes : panneaux et colonnes respectés, jamais de position déduite', () => {
    const vues = boitesDeLAdresse(cleAdresse(ADR), [p('1', 'B', 'G', 1), p('2', 'A', 'G', 1), p('3', 'C', 'G', 3), p('4', 'D', 'D', 2), p('5', 'E', null, null)], []);
    const conf = configurationInitiale(vues, []);
    expect(conf.map((x) => [x.panneau, x.hauteurs])).toEqual([
      ['D', [1, 1]],
      ['G', [2, 2, 2]],
    ]);
  });

  it('panneaux multiples, colonnes irrégulières, même configuration pour tous', () => {
    const a = { ...nombreColonnes(panneauVide(), 3), panneau: 1, hauteurs: [5, 3, 6] };
    const b = { ...panneauVide(), panneau: 2 };
    const [, b2] = memeConfiguration([a, b], a);
    expect(b2.hauteurs).toEqual([5, 3, 6]);
    expect(erreurConfiguration([a, { ...b2, panneau: 1 }])).toMatch(/deux fois/);
    expect(erreurConfiguration([a, b2])).toBeNull();
  });

  it('modification : placements conservés, boîtes du bas « à positionner », colonne retirée conservée vide', () => {
    const c1 = { ...nouvelleColonnePlan(T, ADR, null, 1, 3), emplacements: ['X', null, 'Y'] };
    const c2 = { ...nouvelleColonnePlan(T, ADR, null, 2, 2), emplacements: ['Z', null] };
    const conf = configurationInitiale([], [c1, c2]);
    expect(conf[0].hauteurs).toEqual([3, 2]);
    const r = lignesDepuisConfiguration([{ ...conf[0], hauteurs: [2] }], [c1, c2], T, ADR);
    expect(r.lignes).toEqual([
      { ...c1, emplacements: ['X', null] },
      { ...c2, emplacements: [] },
    ]);
    expect(r.boitesARepositionner).toBe(2);
  });
});
