import { describe, expect, it } from 'vitest';
import { limitesDesBoites, proposerPositions } from './ocr';

// Colonne 1 : 5 boîtes entre 0,1 et 0,9 (une boîte = 0,16) ; colonne 2 : 3 boîtes, plus courte.
const hauteurs = new Map([
  [1, 5],
  [2, 3],
]);
const limites = new Map([
  [1, { haut: 0.1, bas: 0.9 }],
  [2, { haut: 0.1, bas: 0.5 }],
]);

describe('proposition de positions depuis la photo', () => {
  it('centre de l’étiquette -> position dans SA colonne, colonnes de hauteurs différentes', () => {
    const r = proposerPositions(
      [
        { id: 'a', colonne: 1, yRelatif: 0.18 },
        { id: 'b', colonne: 1, yRelatif: 0.82 },
        { id: 'c', colonne: 2, yRelatif: 0.43 },
      ],
      hauteurs,
      limites,
    );
    expect(r.get('a')).toEqual({ position: 1, incertaine: false, partagee: false });
    expect(r.get('b')).toEqual({ position: 5, incertaine: false, partagee: false });
    expect(r.get('c')).toEqual({ position: 3, incertaine: false, partagee: false });
  });

  it('jamais l’ordre de lecture : seule la hauteur compte (boîte vide entre deux noms)', () => {
    const r = proposerPositions(
      [
        { id: 'haut', colonne: 1, yRelatif: 0.18 },
        { id: 'troisieme', colonne: 1, yRelatif: 0.5 },
      ],
      hauteurs,
      limites,
    );
    expect(r.get('troisieme')?.position).toBe(3); // la boîte 2 reste vide
  });

  it('étiquette près d’une limite : proposée mais INCERTAINE', () => {
    const r = proposerPositions([{ id: 'x', colonne: 1, yRelatif: 0.26 + 0.005 }], hauteurs, limites);
    expect(r.get('x')).toMatchObject({ position: 2, incertaine: true });
  });

  it('deux noms dans la même boîte : signalé ; hors limites ou coordonnées inconnues : aucune position', () => {
    const r = proposerPositions(
      [
        { id: 'm1', colonne: 1, yRelatif: 0.33 },
        { id: 'm2', colonne: 1, yRelatif: 0.37 },
        { id: 'loin', colonne: 2, yRelatif: 0.8 },
        { id: 'inconnu', colonne: 1 },
        { id: 'sansplan', colonne: 7, yRelatif: 0.3 },
      ],
      hauteurs,
      limites,
    );
    expect([r.get('m1')?.partagee, r.get('m2')?.partagee]).toEqual([true, true]);
    expect(r.get('m1')?.position).toBe(r.get('m2')?.position);
    for (const id of ['loin', 'inconnu', 'sansplan']) expect(r.get(id)).toMatchObject({ position: null, incertaine: true });
  });

  it('limites des boîtes pour la superposition', () => {
    expect(limitesDesBoites({ haut: 0, bas: 1 }, 4)).toEqual([0, 0.25, 0.5, 0.75, 1]);
  });
});
