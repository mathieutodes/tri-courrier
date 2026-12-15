import { describe, expect, it } from 'vitest';
import {
  activerPlan,
  capaciteFixe,
  cleColonneBrouillon,
  hauteurColonne,
  changerBoiteCourante,
  definirHauteur,
  definirHauteurParDefaut,
  definirPositionEntree,
  memeBoiteQuePrecedent,
  positionCourante,
  ajouterNomSaisi,
  ajouterNomsDetectes,
  ajouterPanneau,
  allerA,
  appliquerMemeNombre,
  brouillonVide,
  changerMode,
  definirColonnes,
  definirNombrePanneaux,
  deplacerEntree,
  doublonsDuBrouillon,
  emplacementPrecedent,
  emplacementSuivant,
  erreurOrganisation,
  libelleEmplacement,
  modifierEntree,
  panneauSuivant,
  renommerPanneau,
  resumeOrganisation,
  retirerEntree,
  versDestinataires,
  type Brouillon,
} from './modele';

/** Données FICTIVES uniquement. */
const ADRESSE = { adresse: '12 Rue des Essais', numeroRue: 12, rueId: 'r1', rueNom: 'Rue des Essais', nouvelle: false };

function sur<T extends { brouillon?: Brouillon; erreur?: string }>(r: T): Brouillon {
  if (!r.brouillon) throw new Error(r.erreur);
  return r.brouillon;
}

function saisir(b: Brouillon, nom: string, prenom = '', extra: Partial<Brouillon['saisie']> = {}): Brouillon {
  return sur(ajouterNomSaisi({ ...b, saisie: { ...b.saisie, nom, prenom, ...extra } }));
}

function troisPanneaux(): Brouillon {
  let b: Brouillon = { ...brouillonVide('T1'), adresse: ADRESSE };
  b = sur(definirNombrePanneaux(b, 3));
  const [p1, p2, p3] = b.panneaux;
  b = renommerPanneau(renommerPanneau(renommerPanneau(b, p1.id, 'G1'), p2.id, 'D2'), p3.id, 'Gauche');
  b = sur(definirColonnes(b, p2.id, 6));
  b = sur(definirColonnes(b, p3.id, 2));
  return b;
}

describe('Organisation du tri', () => {
  it('panneaux avec des nombres de colonnes différents, 4 colonnes par défaut, résumé dynamique', () => {
    const b = troisPanneaux();
    expect(b.panneaux.map((p) => [p.nom, p.colonnes])).toEqual([['G1', 4], ['D2', 6], ['Gauche', 2]]);
    expect(resumeOrganisation(b)).toBe('3 panneaux · 12 colonnes au total');
    expect(erreurOrganisation(b)).toBeNull();
  });

  it('« Appliquer le même nombre à tous » : nombre du premier panneau', () => {
    const b = sur(appliquerMemeNombre(troisPanneaux()));
    expect(b.panneaux.map((p) => p.colonnes)).toEqual([4, 4, 4]);
  });

  it('colonnes bornées de 1 à 16', () => {
    const b = troisPanneaux();
    expect(sur(definirColonnes(b, b.panneaux[0].id, 40)).panneaux[0].colonnes).toBe(16);
    expect(sur(definirColonnes(b, b.panneaux[0].id, 0)).panneaux[0].colonnes).toBe(1);
  });

  it('deux panneaux de même désignation (casse / accents / espaces ignorés) : configuration refusée', () => {
    let b = troisPanneaux();
    b = renommerPanneau(b, b.panneaux[1].id, ' g1 ');
    expect(erreurOrganisation(b)).toMatch(/même désignation/);
    b = renommerPanneau(b, b.panneaux[1].id, '');
    expect(erreurOrganisation(b)).toMatch(/obligatoire/);
  });

  it('mode par colonne : aucun panneau attribué', () => {
    let b = sur(changerMode({ ...brouillonVide('T1'), adresse: ADRESSE }, 'colonne'));
    b = sur(definirColonnes(b, null, 3));
    b = allerA(b, { panneauId: null, colonne: 2 });
    b = saisir(b, 'MARTIN');
    expect(versDestinataires(b)).toMatchObject([{ nom: 'MARTIN', panneau: null, colonne: 2 }]);
    expect(libelleEmplacement(b, b.actif)).toBe('COLONNE 2');
  });

  it('jamais de suppression silencieuse : colonne ou panneau contenant des noms non retirés', () => {
    let b = troisPanneaux();
    const d2 = b.panneaux[1].id;
    b = allerA(b, { panneauId: d2, colonne: 6 });
    b = saisir(b, 'DURAND');
    expect(definirColonnes(b, d2, 5).erreur).toMatch(/colonne 6 contient des noms/);
    b = allerA(b, { panneauId: b.panneaux[2].id, colonne: 1 });
    b = saisir(b, 'BERNARD');
    expect(definirNombrePanneaux(b, 2).erreur).toMatch(/contient 1 nom/);
    expect(changerMode(b, 'colonne').erreur).toBeDefined();
    expect(b.entrees).toHaveLength(2);
  });
});

describe('Saisie et navigation', () => {
  it('saisie : emplacement actif attribué, champs vidés, options réinitialisées, ordre physique conservé', () => {
    let b = troisPanneaux();
    const g1 = b.panneaux[0].id;
    b = allerA(b, { panneauId: g1, colonne: 2 });
    b = saisir(b, 'DUPONT', 'Jean', { logement: 'A12', rfx: true, optionsOuvertes: true });
    expect(b.saisie).toMatchObject({ nom: '', prenom: '', logement: '', rfx: false, optionsOuvertes: true });
    b = saisir(b, 'MARTIN');
    b = saisir(b, 'BERNARD', 'Sophie');
    expect(b.actif).toEqual({ panneauId: g1, colonne: 2 });
    expect(versDestinataires(b).map((p) => [p.nom, p.prenom, p.panneau, p.colonne])).toEqual([
      ['DUPONT', 'Jean', 'G1', 2],
      ['MARTIN', null, 'G1', 2],
      ['BERNARD', 'Sophie', 'G1', 2],
    ]);
    expect(versDestinataires(b)[0]).toMatchObject({ logement: 'A12', rfx: true, adresse: '12 Rue des Essais' });
  });

  it('NOM obligatoire', () => {
    const b = troisPanneaux();
    expect(ajouterNomSaisi({ ...b, saisie: { ...b.saisie, nom: '   ', prenom: 'Jean' } }).erreur).toMatch(/obligatoire/);
  });

  it('colonne suivante, panneau suivant, précédent', () => {
    let b = troisPanneaux();
    b = allerA(b, { panneauId: b.panneaux[0].id, colonne: 4 });
    expect(emplacementSuivant(b)).toEqual({ panneauId: b.panneaux[1].id, colonne: 1 });
    expect(panneauSuivant(b)?.nom).toBe('D2');
    expect(emplacementPrecedent(b)).toEqual({ panneauId: b.panneaux[0].id, colonne: 3 });
    b = allerA(b, { panneauId: b.panneaux[2].id, colonne: 2 });
    expect(emplacementSuivant(b)).toBeNull();
    expect(panneauSuivant(b)).toBeNull();
  });

  it('renommer un panneau pendant la saisie : répercuté sur ses noms', () => {
    let b = troisPanneaux();
    const g1 = b.panneaux[0].id;
    b = saisir(allerA(b, { panneauId: g1, colonne: 1 }), 'DUPONT');
    b = renommerPanneau(b, g1, 'G3');
    expect(versDestinataires(b)[0].panneau).toBe('G3');
    expect(libelleEmplacement(b, b.actif)).toBe('PANNEAU G3 · COLONNE 1');
  });

  it('modifier, déplacer, retirer un nom du brouillon', () => {
    let b = troisPanneaux();
    b = saisir(b, 'DUPONT');
    const id = b.entrees[0].id;
    b = sur(modifierEntree(b, id, { nom: 'DUPOND', prenom: 'Luc' }));
    b = sur(deplacerEntree(b, id, { panneauId: b.panneaux[1].id, colonne: 5 }));
    expect(versDestinataires(b)[0]).toMatchObject({ nom: 'DUPOND', prenom: 'Luc', panneau: 'D2', colonne: 5 });
    expect(deplacerEntree(b, id, { panneauId: b.panneaux[2].id, colonne: 3 }).erreur).toBeDefined();
    expect(retirerEntree(b, id).entrees).toHaveLength(0);
  });

  it('panneau numérique « 1 » : nombre (compatibilité) ; FSD -> réexpédition ; logement RFX -> statut RFX', () => {
    let b: Brouillon = { ...brouillonVide('T1'), adresse: ADRESSE };
    b = saisir(b, 'PETIT', '', { logement: 'rfx' });
    b = sur(ajouterPanneau(b, 'FSD'));
    b = saisir(allerA(b, { panneauId: b.panneaux[1].id, colonne: 1 }), 'GRAND');
    expect(versDestinataires(b)).toMatchObject([
      { nom: 'PETIT', panneau: 1, logement: null, rfx: true, reexpedition: false },
      { nom: 'GRAND', panneau: null, reexpedition: true, reexpeditionDebut: null, reexpeditionFin: null },
    ]);
  });
});

describe('Noms détectés sur photographie', () => {
  it('rejoignent le même brouillon que la saisie manuelle, colonnes contrôlées', () => {
    let b = troisPanneaux();
    const g1 = b.panneaux[0].id;
    b = saisir(allerA(b, { panneauId: g1, colonne: 1 }), 'DUPONT', 'Jean');
    b = sur(ajouterNomsDetectes(b, [
      { nom: 'MARTIN', prenom: '', panneauId: g1, colonne: 1 },
      { nom: 'DURAND', prenom: '', panneauId: g1, colonne: 2 },
    ]));
    expect(b.entrees.map((e) => [e.nom, e.source])).toEqual([['DUPONT', 'manuel'], ['MARTIN', 'photo'], ['DURAND', 'photo']]);
    expect(ajouterNomsDetectes(b, [{ nom: 'X', prenom: '', panneauId: g1, colonne: 9 }]).erreur).toMatch(/inexistante/);
  });

  it('doublons stricts du brouillon signalés (jamais fusionnés ici) ; noms seulement ressemblants ignorés', () => {
    let b = troisPanneaux();
    b = saisir(b, 'DUPONT', 'Jean');
    b = saisir(b, 'dupont', ' jean ');
    b = saisir(b, 'DUPONTE', 'Jean');
    const groupes = doublonsDuBrouillon(b);
    expect(groupes).toHaveLength(1);
    expect(groupes[0]).toHaveLength(2);
    expect(b.entrees).toHaveLength(3);
  });
});

describe('Plan des boîtes pendant l’ajout rapide', () => {
  const avecNom = (b: Brouillon, nom: string) => {
    const r = ajouterNomSaisi({ ...b, saisie: { ...b.saisie, nom } });
    if (r.erreur !== undefined) throw new Error(r.erreur);
    return r.brouillon;
  };
  it('sans plan : brouillon inchangé (aucune position)', () => {
    const b = avecNom(brouillonVide('T'), 'MARTIN');
    expect(b.entrees[0].position).toBeUndefined();
    expect(b.plan).toBeUndefined();
  });
  it('positions de haut en bas : boîte vide passée, deux noms dans une boîte, retour arrière, correction', () => {
    let b = definirHauteurParDefaut(activerPlan(brouillonVide('T'), true), 5);
    b = avecNom(b, 'MARTIN'); // boîte 1
    b = changerBoiteCourante(b, 1); // boîte 2 vide
    b = avecNom(b, 'PETIT'); // boîte 3
    b = memeBoiteQuePrecedent(b);
    b = avecNom(b, 'PETIT-DURAND'); // boîte 3 aussi
    b = avecNom(b, 'ROBERT'); // boîte 4
    expect(b.entrees.map((e) => [e.nom, e.position])).toEqual([
      ['MARTIN', 1],
      ['PETIT', 3],
      ['PETIT-DURAND', 3],
      ['ROBERT', 4],
    ]);
    expect(positionCourante(b)).toBe(5);
    b = changerBoiteCourante(b, -1);
    expect(positionCourante(b)).toBe(4);
    b = definirPositionEntree(b, b.entrees[3].id, 5);
    expect(b.entrees[3].position).toBe(5);
  });
  it('colonne pleine : les noms suivants restent à positionner ; hauteur propre à une colonne', () => {
    let b = definirHauteur(activerPlan(brouillonVide('T'), true), brouillonVide('T').panneaux[0].id, 1, 1);
    b = { ...b, actif: { ...b.actif, panneauId: b.panneaux[0].id } };
    b = definirHauteur(b, b.panneaux[0].id, 1, 1);
    b = avecNom(b, 'A');
    b = avecNom(b, 'B');
    expect(b.entrees.map((e) => e.position)).toEqual([1, null]);
  });
});

describe('plan existant repris par l’ajout rapide', () => {
  it('capacité des colonnes existantes conservée, même si « Boîtes par colonne » change', () => {
    const b0 = activerPlan({ ...brouillonVide('T'), mode: 'colonne' as const }, true);
    const b = { ...b0, plan: { ...b0.plan!, fixes: { [cleColonneBrouillon(null, 1)]: 4 }, existant: true } };
    const c = definirHauteurParDefaut(b, 7);
    expect(hauteurColonne(c, null, 1)).toBe(4);
    expect(hauteurColonne(c, null, 2)).toBe(7);
    expect(capaciteFixe(c, null, 1)).toBe(true);
    expect(hauteurColonne(definirHauteur(c, null, 1, 9), null, 1)).toBe(4);
  });
});

