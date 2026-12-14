import { describe, expect, it } from 'vitest';
import {
  angleQuad,
  attribuerColonne,
  distanceOcr,
  estConnu,
  lectureSecondairePlausible,
  fusionnerLectures,
  harmoniserCasse,
  inclinaisonDominante,
  suggererCorrection,
  type Quad,
} from './lectures';

/** Données FICTIVES. */
const rect = (x0: number, y0: number, x1: number, y1: number): Quad => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];
const dims = { largeur: 1000, hauteur: 600 };

describe('Attribution des étiquettes aux colonnes', () => {
  it('étiquette dans une zone : colonne sûre, numérotation du panneau respectée', () => {
    expect(attribuerColonne(rect(20, 10, 200, 40), dims, [0.25, 0.5, 0.75], [1, 2, 3, 4])).toMatchObject({ colonne: 1, sure: true });
    expect(attribuerColonne(rect(780, 10, 950, 40), dims, [0.25, 0.5, 0.75], [1, 2, 3, 4])).toMatchObject({ colonne: 4, sure: true });
    // Colonnes numérotées de droite à gauche.
    expect(attribuerColonne(rect(20, 10, 200, 40), dims, [0.25, 0.5, 0.75], [4, 3, 2, 1]).colonne).toBe(4);
  });

  it('largeurs inégales : les limites placées par le facteur font foi', () => {
    expect(attribuerColonne(rect(420, 10, 560, 40), dims, [0.4, 0.6], [1, 2, 3])).toMatchObject({ colonne: 2, sure: true });
  });

  it('étiquette à cheval sur une limite : jamais attribuée arbitrairement', () => {
    expect(attribuerColonne(rect(200, 10, 320, 40), dims, [0.25, 0.5, 0.75], [1, 2, 3, 4]).sure).toBe(false);
  });

  it('photo inclinée : positions redressées avant l’attribution', () => {
    // Étiquette en haut à droite de la colonne 1, déplacée vers la droite par une rotation de 10°.
    const r = (deg: number, [x, y]: [number, number]): [number, number] => {
      const a = (deg * Math.PI) / 180;
      return [500 + (x - 500) * Math.cos(a) - (y - 300) * Math.sin(a), 300 + (x - 500) * Math.sin(a) + (y - 300) * Math.cos(a)];
    };
    const q = rect(60, 20, 230, 50).map((p) => r(-10, p)) as Quad;
    expect(Math.round(angleQuad(q))).toBe(-10);
    expect(attribuerColonne(q, dims, [0.25, 0.5, 0.75], [1, 2, 3, 4], -10)).toMatchObject({ colonne: 1, sure: true });
  });

  it('inclinaison dominante : médiane des lignes allongées, rien sans indices suffisants', () => {
    const inclinee = (dy: number, y: number): Quad => [
      [0, y],
      [200, y + dy],
      [200, y + dy + 30],
      [0, y + 30],
    ];
    expect(inclinaisonDominante([inclinee(10, 0), inclinee(11, 50)])).toBeNull();
    expect(inclinaisonDominante([inclinee(10, 0), inclinee(11, 50), inclinee(9, 100), inclinee(80, 150)])).toBeCloseTo(2.86, 1);
  });
});

describe('Casse irrégulière d’un moteur', () => {
  it('ramenée à la forme dominante, sans ajouter ni retirer de lettre', () => {
    expect(harmoniserCasse('SAINT-AMAND HugO')).toEqual({ texte: 'SAINT-AMAND Hugo', modifie: true });
    expect(harmoniserCasse('ROUsSEL Théo')).toEqual({ texte: 'ROUSSEL Théo', modifie: true });
    expect(harmoniserCasse("D'ARTAGNAN Anne-Marie")).toEqual({ texte: "D'ARTAGNAN Anne-Marie", modifie: false });
  });
});

describe('Fusion des lectures de deux moteurs', () => {
  it('identiques : concordance', () => {
    expect(fusionnerLectures('DUPONT Jean', 'DUPONT Jean')).toEqual({ texte: 'DUPONT Jean', accord: 'concordant', propositions: ['DUPONT Jean'] });
  });

  it('accents perdus par un moteur : l’accent usuel est repris, les deux lectures restent proposées', () => {
    const f = fusionnerLectures('JOLY Benoit', 'JOLY Benoît');
    expect(f.texte).toBe('JOLY Benoît');
    expect(f.accord).toBe('harmonise');
    expect(f.propositions).toEqual(['JOLY Benoît', 'JOLY Benoit']);
    // Accent inhabituel (ē) contre accent usuel (ë).
    expect(fusionnerLectures('LEROY Raphaēl', 'LEROY Raphaël').texte).toBe('LEROY Raphaël');
  });

  it('casse irrégulière : la forme régulière l’emporte', () => {
    expect(fusionnerLectures('SAINT-AMAND HugO', 'SAINT-AMAND Hugo').texte).toBe('SAINT-AMAND Hugo');
  });

  it('désaccord réel : rien n’est tranché, les deux propositions sont conservées', () => {
    expect(fusionnerLectures('DURAND', 'DURANT')).toEqual({ texte: 'DURAND', accord: 'desaccord', propositions: ['DURAND', 'DURANT'] });
  });

  it('seconde lecture vide ou inexploitable : lecture seule', () => {
    expect(fusionnerLectures('MARTIN', '')).toMatchObject({ accord: 'seul', texte: 'MARTIN' });
    expect(fusionnerLectures('MARTIN', '|')).toMatchObject({ accord: 'seul' });
  });
});

describe('Suggestions issues des destinataires de l’adresse', () => {
  const existants = [
    { nom: 'DUPONT', prenom: 'Jean' },
    { nom: 'MARTIN', prenom: '' },
    { nom: 'BERNARD', prenom: 'Sophie' },
    { nom: 'LE GALL', prenom: 'Anne-Marie' },
  ];

  it('confusions fréquentes : DUP0NT, MARTlN, BERNARO', () => {
    expect(suggererCorrection('DUP0NT', 'Jean', existants)).toEqual({ nom: 'DUPONT', prenom: 'Jean', source: 'DUPONT Jean' });
    expect(suggererCorrection('MARTlN', '', existants)?.nom).toBe('MARTIN');
    expect(suggererCorrection('BERNARO', 'Sophie', existants)?.nom).toBe('BERNARD');
    expect(distanceOcr('DUP0NT', 'DUPONT')).toBeLessThan(distanceOcr('DUPANT', 'DUPONT'));
  });

  it('prénom jamais inventé : seul le nom est proposé quand aucun prénom n’a été lu', () => {
    expect(suggererCorrection('DUP0NT', '', existants)).toEqual({ nom: 'DUPONT', prenom: '', source: 'DUPONT Jean' });
  });

  it('accents, espaces et traits d’union : LEGALL Anne Marie -> LE GALL Anne-Marie', () => {
    expect(suggererCorrection('LEGALL', 'Anne Marie', existants)).toMatchObject({ nom: 'LE GALL', prenom: 'Anne-Marie' });
  });

  it('nom différent : aucune suggestion (un nouveau destinataire reste un nouveau destinataire)', () => {
    expect(suggererCorrection('DURAND', 'Paul', existants)).toBeNull();
    expect(suggererCorrection('MARTINEZ', '', existants)).toBeNull();
    // Nom court : tolérance minimale.
    expect(suggererCorrection('ROY', '', [{ nom: 'REY', prenom: '' }])).toBeNull();
    // Deux vrais noms distincts : jamais rapprochés.
    expect(suggererCorrection('AUBERT', 'Théo', [{ nom: 'LAMBERT', prenom: 'Théo' }])).toBeNull();
    // Même écriture à un espace près : connu, pas une suggestion.
    expect(suggererCorrection('MÜLLER-ÉTIENNE', '', [{ nom: 'MÜLLER- ÉTIENNE', prenom: '' }])).toBeNull();
    expect(estConnu('MÜLLER-ÉTIENNE', '', [{ nom: 'MÜLLER- ÉTIENNE', prenom: '' }])).toBe(true);
  });

  it('nom déjà identique : pas de suggestion, mais reconnu comme déjà enregistré', () => {
    expect(suggererCorrection('DUPONT', 'Jean', existants)).toBeNull();
    expect(estConnu('DUPONT', 'Jean', existants)).toBe(true);
    expect(estConnu('DUPONT', 'Paul', existants)).toBe(false);
  });
});

describe('lectureSecondairePlausible', () => {
  it('écarte les lectures parasites et garde les variantes proches', () => {
    expect(lectureSecondairePlausible('[more |', "L'HÔTE")).toBe(false);
    expect(lectureSecondairePlausible('XQWZ PLKM', 'MOREL Anne')).toBe(false);
    expect(lectureSecondairePlausible("L'HOTE", "L'HÔTE")).toBe(true);
    expect(lectureSecondairePlausible('DUP0NT Jean', 'DUPONT Jean')).toBe(false); // chiffre : pas un nom
    expect(lectureSecondairePlausible('BERNARO Sophie', 'BERNARD Sophie')).toBe(true);
  });
});
