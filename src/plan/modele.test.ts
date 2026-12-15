import { describe, expect, it } from 'vitest';
import { boitesDeLAdresse, cleAdresse } from '../services/controle';
import type { Boite } from '../types/boite';
import type { Person } from '../types/person';
import {
  ajouterEmplacement,
  bilanColonne,
  construirePlan,
  libelleBilan,
  deplacer,
  emplacementsDe,
  idPlanColonne,
  liberer,
  lignesDeLAdresse,
  localiserDestinataire,
  nouvelleColonnePlan,
  placer,
  redimensionner,
  remplirDeHautEnBas,
  supprimerEmplacement,
  type PlanColonne,
} from './modele';

// Données FICTIVES.
const T = 'aaaaaaaa-0000-4000-8000-000000000001';
const ADR = '9 Rue Fictive';
let n = 0;
function personne(nom: string, champs: Partial<Person> = {}): Person {
  n++;
  return {
    id: `dddddddd-0000-4000-8000-${String(n).padStart(12, '0')}`,
    nom,
    prenom: null,
    adresse: ADR,
    numeroRue: 9,
    rueId: null,
    colonne: 1,
    panneau: null,
    logement: null,
    reexpedition: false,
    reexpeditionDebut: null,
    reexpeditionFin: null,
    remarque: null,
    ...champs,
  } as Person;
}
function boite(id: string, champs: Partial<Boite> = {}): Boite {
  return {
    id,
    tourneeId: T,
    adresse: ADR,
    numeroRue: 9,
    rueId: null,
    panneau: null,
    colonne: 1,
    logement: null,
    etat: 'a-verifier',
    verifieLe: null,
    signature: null,
    controleCompletLe: null,
    nbAjoutes: 0,
    nbModifies: 0,
    nbRetires: 0,
    ...champs,
  };
}

describe('déplacement vertical', () => {
  it('exemple : DUPONT de la position 2 vers la 4', () => {
    const avant = ['MARTIN', 'DUPONT', 'PETIT', 'ROBERT', 'DURAND'];
    expect(deplacer(avant, 1, 3)).toEqual(['MARTIN', 'PETIT', 'ROBERT', 'DUPONT', 'DURAND']);
    expect(avant).toEqual(['MARTIN', 'DUPONT', 'PETIT', 'ROBERT', 'DURAND']); // jamais modifié en place
  });
  it('les emplacements vides glissent aussi ; bornes respectées', () => {
    expect(deplacer(['A', null, 'B'], 0, 2)).toEqual([null, 'B', 'A']);
    expect(deplacer(['A', 'B'], 0, 99)).toEqual(['B', 'A']);
    expect(deplacer(['A', 'B'], 5, 0)).toEqual(['A', 'B']);
  });
});

describe('modifications de colonne', () => {
  it('placer, libérer, remplir, ajouter, supprimer, redimensionner', () => {
    expect(placer([null, 'X', null], 2, 'X')).toEqual([null, null, 'X']);
    expect(placer(['Y', null], 0, 'X')).toEqual(['Y', null]); // jamais sur une boîte
    expect(liberer(['X', 'Y'], 0)).toEqual([null, 'Y']);
    expect(remplirDeHautEnBas([null, 'Y', null, null], ['A', 'B'])).toEqual(['A', 'Y', 'B', null]);
    expect(ajouterEmplacement(['A'])).toEqual(['A', null]);
    expect(supprimerEmplacement(['A', 'B', 'C'], 1)).toEqual(['A', 'C']);
    expect(redimensionner(['A', null], 4).emplacements).toEqual(['A', null, null, null]);
    expect(redimensionner(['A', null, 'B'], 1)).toEqual({ emplacements: ['A'], retirees: ['B'] });
  });
  it('16 colonnes × 5 boîtes = 80 emplacements créés en une fois', () => {
    const cols = Array.from({ length: 16 }, (_, i) => nouvelleColonnePlan(T, ADR, 2, i + 1, 5));
    expect(cols.reduce((s, c) => s + c.emplacements.length, 0)).toBe(80);
    expect(new Set(cols.map((c) => c.id)).size).toBe(16);
  });
});

describe('identifiant déterministe', () => {
  it('même colonne -> même identifiant, quel que soit le téléphone ou la graphie', () => {
    const a = idPlanColonne(T, '9 rue fictive', 'g1', 3);
    expect(a).toBe(idPlanColonne(T, '9 RUE FICTIVE', 'G1', 3));
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a).not.toBe(idPlanColonne(T, ADR, 'G1', 4));
    expect(a).not.toBe(idPlanColonne(T, ADR, 'G2', 3));
  });
});

describe('construction du plan', () => {
  const martin = personne('MARTIN');
  const dupont = personne('DUPONT', { boiteId: 'b-partagee' });
  const dupontB = personne('DUPONT', { prenom: 'Léa', boiteId: 'b-partagee' });
  const petit = personne('PETIT');
  const ailleurs = personne('ROBERT', { colonne: 2 });
  const boites = [boite('b-partagee'), boite('b-vide')];
  const vues = boitesDeLAdresse(cleAdresse(ADR), [martin, dupont, dupontB, petit, ailleurs], boites);
  const col1: PlanColonne = { ...nouvelleColonnePlan(T, ADR, null, 1, 4), emplacements: [`implicite:${martin.id}`, 'b-partagee', null, 'b-vide'] };

  it('résout les boîtes, garde ensemble les occupants d’une même boîte, et liste les boîtes à positionner', () => {
    const plan = construirePlan(lignesDeLAdresse([col1], T, cleAdresse(ADR)), vues);
    const c = plan.panneaux[0].colonnes[0];
    expect(c.emplacements.map((e) => e.boite?.occupants.map((o) => o.nom).join('+') ?? null)).toEqual(['MARTIN', 'DUPONT+DUPONT', null, '']);
    expect(c.aPositionner.map((v) => v.occupants[0].nom)).toEqual(['PETIT']);
    expect(plan.horsPlan.map((v) => v.occupants[0].nom)).toEqual(['ROBERT']); // colonne 2 absente du plan
    expect(localiserDestinataire(plan, dupontB.id)?.emplacement.position).toBe(2);
    expect(localiserDestinataire(plan, petit.id)).toBeNull(); // jamais de position inventée
  });

  it('suit un destinataire rattaché depuis à une boîte réelle', () => {
    const rattache = { ...martin, boiteId: 'b-vide' };
    const v2 = boitesDeLAdresse(cleAdresse(ADR), [rattache, dupont, dupontB, petit], boites);
    const plan = construirePlan([{ ...col1, emplacements: [`implicite:${martin.id}`, null, null, null] }], v2);
    expect(plan.panneaux[0].colonnes[0].emplacements[0].boite?.cle).toBe('b-vide');
  });

  it('boîte changée de colonne ailleurs : retirée de la position (à positionner dans sa colonne)', () => {
    const deplace = { ...petit, colonne: 2 };
    const v2 = boitesDeLAdresse(cleAdresse(ADR), [martin, deplace], boites);
    const col2 = nouvelleColonnePlan(T, ADR, null, 2, 1);
    const plan = construirePlan(lignesDeLAdresse([{ ...col1, emplacements: [`implicite:${petit.id}`] }, col2], T, cleAdresse(ADR)), v2);
    expect(plan.panneaux[0].colonnes[0].emplacements[0]).toMatchObject({ boite: null, cle: null });
    expect(plan.panneaux[0].colonnes[1].aPositionner.map((v) => v.occupants[0].nom)).toEqual(['PETIT']);
  });

  it('boîte encore inconnue de ce téléphone : son placement est conservé à l’enregistrement', () => {
    const plan = construirePlan([{ ...col1, emplacements: ['b-pas-encore-recue', null] }], vues);
    expect(emplacementsDe(plan.panneaux[0].colonnes[0])).toEqual(['b-pas-encore-recue', null]);
  });

  it('destinataire retiré : son emplacement reste, vide', () => {
    const plan = construirePlan([{ ...col1, emplacements: ['implicite:inconnu', 'b-vide'] }], vues);
    expect(emplacementsDe(plan.panneaux[0].colonnes[0])).toEqual([null, 'b-vide']);
  });

  it('une même boîte n’occupe jamais deux positions', () => {
    const plan = construirePlan([{ ...col1, emplacements: ['b-vide', 'b-vide'] }], vues);
    expect(emplacementsDe(plan.panneaux[0].colonnes[0])).toEqual(['b-vide', null]);
  });

  it('colonnes vides ou d’une autre tournée ignorées', () => {
    expect(lignesDeLAdresse([{ ...col1, emplacements: [] }], T, cleAdresse(ADR))).toEqual([]);
    expect(lignesDeLAdresse([{ ...col1, tourneeId: 'autre' }], T, cleAdresse(ADR))).toEqual([]);
  });
});


describe('capacité physique des colonnes (5 cases = 5 boîtes au total)', () => {
  const vueColonne = (nbBoites: number, placees: number) => {
    const ps = Array.from({ length: nbBoites }, (_, i) => personne(`NOM${i}`));
    const vues = boitesDeLAdresse(cleAdresse(ADR), ps, []);
    const l = nouvelleColonnePlan(T, ADR, null, 1, 5);
    l.emplacements = remplirDeHautEnBas(l.emplacements, vues.slice(0, placees).map((v) => v.cle));
    return construirePlan([l], vues);
  };
  for (const k of [5, 4, 3, 2, 1, 0]) {
    it(`${k} boîte(s) occupée(s) : ${5 - k} vide(s), toujours 5 cases`, () => {
      const plan = vueColonne(k, k);
      const c = plan.panneaux[0].colonnes[0];
      expect(c.emplacements).toHaveLength(5);
      expect(plan.nbEmplacements).toBe(5);
      expect(bilanColonne(c)).toMatchObject({ total: 5, occupees: k, vides: 5 - k, aPositionner: 0, excedent: 0 });
    });
  }
  it('boîtes existantes non positionnées : elles occupent les cases, jamais en plus', () => {
    const plan = vueColonne(3, 0);
    const c = plan.panneaux[0].colonnes[0];
    expect(c.emplacements).toHaveLength(5);
    expect(bilanColonne(c)).toMatchObject({ total: 5, occupees: 0, libres: 5, aPositionner: 3, excedent: 0 });
    // Chaque boîte positionnée prend une case vide : la colonne reste à 5.
    const e = remplirDeHautEnBas(emplacementsDe(c), c.aPositionner.map((v) => v.cle));
    expect(e).toHaveLength(5);
    expect(e.filter((x) => x === null)).toHaveLength(2);
  });
  it('plusieurs destinataires dans une même boîte : une seule case', () => {
    const b = boite('bbbbbbbb-0000-4000-8000-0000000000b1');
    const ps = [personne('A', { boiteId: b.id }), personne('B', { boiteId: b.id }), personne('C')];
    const vues = boitesDeLAdresse(cleAdresse(ADR), ps, [b]);
    expect(vues).toHaveLength(2);
    const l = { ...nouvelleColonnePlan(T, ADR, null, 1, 5), emplacements: [b.id, null, null, null, null] };
    const c = construirePlan([l], vues).panneaux[0].colonnes[0];
    expect(bilanColonne(c)).toMatchObject({ total: 5, occupees: 1, vides: 4, aPositionner: 1 });
    expect(libelleBilan(bilanColonne(c))).toBe('1 occupée · 4 vides · 5 au total');
  });
  it('plus de boîtes que de cases : excédent signalé, rien supprimé, capacité inchangée', () => {
    const plan = vueColonne(7, 5);
    const c = plan.panneaux[0].colonnes[0];
    expect(c.emplacements).toHaveLength(5);
    expect(bilanColonne(c)).toMatchObject({ total: 5, occupees: 5, vides: 0, aPositionner: 2, excedent: 2 });
    expect(remplirDeHautEnBas(emplacementsDe(c), c.aPositionner.map((v) => v.cle))).toEqual(emplacementsDe(c));
  });
  it('boîte devenue vide (destinataire retiré) : son emplacement reste présent', () => {
    const ps = [personne('X'), personne('Y')];
    const vues = boitesDeLAdresse(cleAdresse(ADR), ps, []);
    const l = { ...nouvelleColonnePlan(T, ADR, null, 1, 5), emplacements: [vues[0].cle, vues[1].cle, null, null, null] };
    const apres = construirePlan([l], boitesDeLAdresse(cleAdresse(ADR), [ps[1]], [])).panneaux[0].colonnes[0];
    expect(apres.emplacements).toHaveLength(5);
    expect(bilanColonne(apres)).toMatchObject({ total: 5, occupees: 1, vides: 4 });
  });
  it('panneau de 16 colonnes × 5 : exactement 80 cases, quel que soit le nombre de destinataires', () => {
    const ps = Array.from({ length: 120 }, (_, i) => personne(`P${i}`, { colonne: (i % 16) + 1 }));
    const vues = boitesDeLAdresse(cleAdresse(ADR), ps, []);
    const lignes = Array.from({ length: 16 }, (_, i) => nouvelleColonnePlan(T, ADR, null, i + 1, 5));
    const plan = construirePlan(lignes, vues);
    expect(plan.nbEmplacements).toBe(80);
    expect(plan.panneaux[0].colonnes.every((c) => c.emplacements.length === 5)).toBe(true);
  });
});
