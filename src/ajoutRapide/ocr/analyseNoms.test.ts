import { describe, expect, it } from 'vitest';
import { grouperEnLignes, interpreterLigne, marquerDoublons, nettoyerTexte, type Candidat, type MotOcr } from './analyseNoms';

/** Textes FICTIFS, tels qu'un moteur OCR peut les rendre. */

const mot = (texte: string, x0: number, y0: number, x1: number, y1: number, confiance = 90): MotOcr => ({
  texte,
  confiance,
  cadre: { x0, y0, x1, y1 },
});

describe('Interprétation d’une étiquette', () => {
  it.each([
    ['DUPONT Jean', 'DUPONT', 'Jean'],
    ['Jean DUPONT', 'DUPONT', 'Jean'],
    ['LE GALL Anne-Marie', 'LE GALL', 'Anne-Marie'],
    ["D'ARTAGNAN Chloé", "D'ARTAGNAN", 'Chloé'],
    ['M. DURAND Paul', 'DURAND', 'Paul'],
    ['Mme BÉRANGER', 'BÉRANGER', ''],
    ['MARTIN', 'MARTIN', ''],
    ['DUPONT J.', 'DUPONT', 'J.'],
    ['Élodie MÜLLER-ÉTIENNE', 'MÜLLER-ÉTIENNE', 'Élodie'],
  ])('« %s » -> nom %s, prénom %s, sans incertitude', (texte, nom, prenom) => {
    expect(interpreterLigne(texte)).toMatchObject({ nom, prenom, incertain: false, ecarte: false });
  });

  it('tout en majuscules : rien n’est deviné, texte présenté pour correction', () => {
    expect(interpreterLigne('DUPONT JEAN')).toMatchObject({ nom: 'DUPONT JEAN', prenom: '', incertain: true, raisons: ['Distinction nom / prénom incertaine'] });
  });

  it('plusieurs occupants : jamais séparés automatiquement', () => {
    for (const t of ['DUPONT Jean et MARTIN Paul', 'DUPONT / MARTIN', 'Famille DUPONT - MARTIN']) {
      const r = interpreterLigne(t);
      expect(r.incertain).toBe(true);
      expect(r.prenom).toBe('');
      expect(r.raisons.join(' ')).toMatch(/Plusieurs occupants|incertaine/);
    }
    expect(interpreterLigne('M. et Mme DUPONT')).toMatchObject({ nom: 'DUPONT', incertain: false });
  });

  it('entreprise : texte conservé comme nom', () => {
    expect(interpreterLigne('SARL Boulangerie Fictive')).toMatchObject({ nom: 'SARL Boulangerie Fictive', prenom: '' });
  });

  it('textes étrangers aux noms écartés (récupérables), jamais supprimés', () => {
    for (const t of ['STOP PUB', 'Pas de publicité SVP', '12', 'Bât. B', 'N° 14', '|||', 'La Poste']) {
      const r = interpreterLigne(t);
      expect(r.ecarte, t).toBe(true);
      expect(r.motifEcart).toBeTruthy();
      expect(r.texteBrut).toBe(t);
    }
  });

  it('lecture peu sûre ou caractères suspects : à vérifier (orange)', () => {
    expect(interpreterLigne('DUPONT Jean', 40)).toMatchObject({ incertain: true, raisons: ['Lecture peu sûre'] });
    expect(interpreterLigne('DUP0NT Jean').raisons).toContain('Chiffres dans le nom');
  });

  it('nettoyage : apostrophes typographiques, signes parasites aux bords', () => {
    expect(nettoyerTexte('| D’ARTAGNAN  Chloé _')).toBe("D'ARTAGNAN Chloé");
  });
});

describe('Ordre physique des étiquettes', () => {
  it('mots regroupés en lignes, de haut en bas puis de gauche à droite', () => {
    const lignes = grouperEnLignes([
      mot('Sophie', 120, 210, 190, 240),
      mot('DUPONT', 10, 12, 100, 40),
      mot('BERNARD', 10, 208, 110, 242),
      mot('Jean', 110, 14, 160, 38),
      mot('MARTIN', 12, 110, 100, 140, 55),
    ]);
    expect(lignes.map((l) => l.texte)).toEqual(['DUPONT Jean', 'MARTIN', 'BERNARD Sophie']);
    expect(lignes[1].confiance).toBe(55);
  });

  it('deux étiquettes côte à côte : deux lignes distinctes', () => {
    const lignes = grouperEnLignes([mot('DUPONT', 0, 0, 90, 30), mot('MARTIN', 400, 2, 490, 30)]);
    expect(lignes.map((l) => l.texte)).toEqual(['DUPONT', 'MARTIN']);
  });
});

describe('Photographies qui se chevauchent', () => {
  const cand = (nom: string, prenom = '', colonne = 1): Candidat => ({
    ...interpreterLigne(`${nom} ${prenom}`.trim()),
    nom,
    prenom,
    id: `${nom}-${colonne}-${Math.random()}`,
    colonne,
    confiance: 90,
    selectionne: true,
    extrait: null,
    doublon: null,
  });

  it('nom strictement identique (casse, accents) déjà saisi ou lu deux fois : signalé et désélectionné, jamais supprimé', () => {
    const r = marquerDoublons([cand('Dupont', 'Jean'), cand('MARTIN', '', 2), cand('MARTIN', '', 2), cand('DUPONTE', 'Jean')], [
      { nom: 'DUPONT', prenom: 'Jéan', colonne: 1 },
    ]);
    expect(r.map((c) => [c.nom, c.selectionne, c.doublon])).toEqual([
      ['Dupont', false, 'Déjà dans le brouillon (colonne 1)'],
      ['MARTIN', true, null],
      ['MARTIN', false, 'Détecté deux fois sur cette photo'],
      ['DUPONTE', true, null],
    ]);
  });
});
