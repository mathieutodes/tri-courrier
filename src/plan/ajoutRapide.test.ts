import { describe, expect, it } from 'vitest';
import { planDepuisAjout } from './ajoutRapide';
import { nouvelleColonnePlan } from './modele';

// Données FICTIVES.
const T = 'aaaaaaaa-0000-4000-8000-000000000027';
const ADR = '37 Rue Fictive';
let n = 0;
const nouvelId = () => `bbbbbbbb-0000-4000-8000-${String(++n).padStart(12, '0')}`;

describe('plan produit par l’ajout rapide', () => {
  it('nouvelle adresse : positions physiques, boîte vide conservée, deux noms = une boîte réelle', () => {
    const r = planDepuisAjout({
      tourneeId: T,
      adresse: ADR,
      colonnes: [
        {
          panneau: 1,
          colonne: 1,
          hauteur: 4,
          noms: [
            { personId: 'martin', position: 1 },
            { personId: 'petit', position: 3 },
            { personId: 'durand', position: 3 },
            { personId: 'sans', position: null },
          ],
        },
      ],
      existantes: [],
      boiteDe: new Map(),
      nouvelId,
    });
    expect(r.boites).toHaveLength(1);
    expect(r.boites[0].personIds).toEqual(['petit', 'durand']);
    expect(r.lignes[0].emplacements).toEqual(['implicite:martin', null, r.boites[0].id, null]);
    expect(r.nonPlaces).toBe(1);
  });

  it('plan existant : complété sans rien écraser ni dupliquer', () => {
    const existante = { ...nouvelleColonnePlan(T, ADR, 1, 1, 3), emplacements: ['implicite:ancien', null, null] };
    const r = planDepuisAjout({
      tourneeId: T,
      adresse: ADR,
      colonnes: [
        {
          panneau: 1,
          colonne: 1,
          hauteur: 3,
          noms: [
            { personId: 'nouveau', position: 1 }, // occupé : reste à positionner
            { personId: 'autre', position: 2 },
            { personId: 'ancien', position: 3 }, // déjà placé : jamais deux fois
          ],
        },
      ],
      existantes: [existante],
      boiteDe: new Map(),
      nouvelId,
    });
    expect(r.lignes).toEqual([{ ...existante, emplacements: ['implicite:ancien', 'implicite:autre', null] }]);
    expect(r.nonPlaces).toBe(2);
  });

  it('fiche existante complétée avec sa boîte réelle : la boîte est réutilisée', () => {
    const r = planDepuisAjout({
      tourneeId: T,
      adresse: ADR,
      colonnes: [{ panneau: null, colonne: 2, hauteur: 2, noms: [{ personId: 'p', position: 2 }] }],
      existantes: [],
      boiteDe: new Map([['p', 'boite-existante']]),
      nouvelId,
    });
    expect(r.lignes[0].emplacements).toEqual([null, 'boite-existante']);
    expect(r.boites).toEqual([]);
  });

  it('plan existant : capacité conservée (jamais agrandie), boîte déjà à sa place = rien à faire', () => {
    const existante = { ...nouvelleColonnePlan(T, ADR, 1, 1, 4), emplacements: ['implicite:a', null, null, null] };
    const r = planDepuisAjout({
      tourneeId: T,
      adresse: ADR,
      colonnes: [
        {
          panneau: 1,
          colonne: 1,
          hauteur: 6, // valeur du brouillon : ignorée pour une colonne existante
          noms: [
            { personId: 'a', position: 1 },
            { personId: 'b', position: 2 },
            { personId: 'c', position: 5 },
          ],
        },
      ],
      existantes: [existante],
      boiteDe: new Map(),
      nouvelId,
    });
    expect(r.lignes).toEqual([{ ...existante, emplacements: ['implicite:a', 'implicite:b', null, null] }]);
    expect(r.nonPlaces).toBe(1);
  });
});
