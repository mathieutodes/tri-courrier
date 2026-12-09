import { describe, expect, it } from 'vitest';
import {
  parseColonne,
  parseLogement,
  parseNumero,
  parsePanneau,
  parseReexpedition,
  parseRemarque,
  validatePerson,
  validatePersonForm,
} from './validation';
import { estPanneauValide, normaliserPanneau } from './emplacement';
import type { Rue } from '../types/rue';

describe('parseColonne', () => {
  it('accepte 1 à 16', () => {
    expect(parseColonne('1')).toBe(1);
    expect(parseColonne('16')).toBe(16);
    expect(parseColonne(' 5 ')).toBe(5);
  });

  it('refuse hors plage', () => {
    expect(parseColonne('0')).toBeNull();
    expect(parseColonne('17')).toBeNull();
    expect(parseColonne('-3')).toBeNull();
  });

  it('refuse les valeurs non entières ou vides', () => {
    expect(parseColonne('')).toBeNull();
    expect(parseColonne('abc')).toBeNull();
    expect(parseColonne('5.5')).toBeNull();
  });
});

describe('parsePanneau', () => {
  it('accepte vide (facultatif)', () => {
    expect(parsePanneau('')).toEqual({ ok: true, value: null });
  });

  it('accepte un entier positif', () => {
    expect(parsePanneau('2')).toEqual({ ok: true, value: 2 });
  });

  it('texte libre conservé tel quel : chiffres, lettres, alphanumérique, mots, désignations', () => {
    for (const v of ['G', 'D', 'M', 'g', 'G1', 'D2', 'M3', 'A12', 'G214', 'Gauche', 'Droite', 'Milieu', 'Côté cour', 'Bât. B / n°2', '0', '-1', '1.5', '02']) {
      expect(parsePanneau(v)).toEqual({ ok: true, value: v });
    }
    expect(parsePanneau('  Côté   cour ')).toEqual({ ok: true, value: 'Côté cour' });
    expect([parsePanneau('1'), parsePanneau('3')]).toEqual([{ ok: true, value: 1 }, { ok: true, value: 3 }]);
    expect([normaliserPanneau('2'), normaliserPanneau(2), normaliserPanneau('D'), normaliserPanneau('02'), normaliserPanneau(null)]).toEqual([2, 2, 'D', '02', null]);
  });

  it('protections techniques seulement : longueur maximale, caractères de contrôle', () => {
    expect(parsePanneau('x'.repeat(50)).ok).toBe(true);
    expect(parsePanneau('x'.repeat(51)).ok).toBe(false);
    expect(parsePanneau('G\u00001').ok).toBe(false);
    expect([estPanneauValide('Gauche'), estPanneauValide('G1'), estPanneauValide(2), estPanneauValide(null)]).toEqual([true, true, true, true]);
    expect([estPanneauValide(''), estPanneauValide(0), estPanneauValide('x'.repeat(51))]).toEqual([false, false, false]);
  });
});

describe('parseNumero', () => {
  it('accepte un entier strictement positif', () => {
    expect(parseNumero('24')).toBe(24);
    expect(parseNumero(' 1 ')).toBe(1);
  });

  it('refuse 0, négatif, vide, non entier', () => {
    expect(parseNumero('0')).toBeNull();
    expect(parseNumero('-3')).toBeNull();
    expect(parseNumero('')).toBeNull();
    expect(parseNumero('12.5')).toBeNull();
  });

  it('refuse bis / ter / lettres', () => {
    expect(parseNumero('12bis')).toBeNull();
    expect(parseNumero('12 ter')).toBeNull();
    expect(parseNumero('12A')).toBeNull();
  });
});

describe('parseLogement', () => {
  it('accepte du texte court alphanumérique', () => {
    expect(parseLogement('314')).toBe('314');
    expect(parseLogement('A12')).toBe('A12');
    expect(parseLogement('12B')).toBe('12B');
  });

  it('normalise les espaces superflus', () => {
    expect(parseLogement('  314  ')).toBe('314');
    expect(parseLogement('A   12')).toBe('A 12');
  });

  it('renvoie null si vide (facultatif)', () => {
    expect(parseLogement('')).toBeNull();
    expect(parseLogement('   ')).toBeNull();
  });
});

describe('validatePerson (CSV — adresse libre)', () => {
  const base = {
    nom: 'DUPONT',
    prenom: 'Jean',
    adresse: '12 rue Victor Hugo',
    colonne: '5',
    panneau: '1',
    logement: '',
    reexpedition: '',
    remarque: '',
  };

  it('1. colonne uniquement : valide (numeroRue / rueId / logement null)', () => {
    const r = validatePerson({ ...base, panneau: '' });
    expect(r.valid).toBe(true);
    expect(r.value).toEqual({
      nom: 'DUPONT',
      prenom: 'Jean',
      adresse: '12 rue Victor Hugo',
      numeroRue: null,
      rueId: null,
      colonne: 5,
      panneau: null,
      logement: null,
      reexpedition: false,
      reexpeditionDebut: null,
      reexpeditionFin: null,
      remarque: null,
    });
  });

  it('2. panneau + colonne : valide', () => {
    const r = validatePerson(base);
    expect(r.valid).toBe(true);
    expect(r.value?.colonne).toBe(5);
    expect(r.value?.panneau).toBe(1);
    expect(r.value?.logement).toBeNull();
  });

  it.each([
    ['', '314'],
    ['G', '314'],
    ['2', ''],
    ['', ''],
  ])('3. colonne + panneau « %s » + logement « %s » : valide, rien d’effacé ni d’inventé', (panneau, logement) => {
    const r = validatePerson({ ...base, panneau, logement });
    expect(r.errors).toEqual({});
    expect(r.value).toMatchObject({
      colonne: 5,
      panneau: panneau === '' ? null : panneau === '2' ? 2 : panneau,
      logement: logement || null,
    });
  });

  it('4. les huit combinaisons sont valides, rien d’inventé', () => {
    for (const colonne of ['', '7']) for (const panneau of ['', 'G']) for (const logement of ['', '0014']) {
      const r = validatePerson({ ...base, colonne, panneau, logement });
      expect(r.errors).toEqual({});
      expect(r.value).toMatchObject({ colonne: colonne ? 7 : null, panneau: panneau || null, logement: logement || null });
    }
  });

  it.each([
    ['G', { panneau: 'G' }],
    ['droite', { panneau: 'D' }],
    ['Milieu', { panneau: 'M' }],
    ['G214', { logement: 'G214' }],
    ['D305', { logement: 'D305' }],
    ['M102', { logement: 'M102' }],
    ['Gauche, G214', { panneau: 'G', logement: 'G214' }],
    ['Panneau 2 / Colonne 5 / Logement 014', { panneau: 2, colonne: 5, logement: '014' }],
    ['214', { remarque: 'Emplacement à préciser : 214' }],
    ['G 214', { remarque: 'Emplacement à préciser : G 214' }],
    ['Colonne 20', { remarque: 'Emplacement à préciser : Colonne 20' }],
  ])('emplacement sans champ désigné « %s »', (emplacement, attendu) => {
    const r = validatePerson({ ...base, colonne: '', panneau: '', logement: '', emplacement });
    expect(r.value).toMatchObject({ panneau: null, colonne: null, logement: null, remarque: null, ...attendu });
  });

  it('champ explicite prioritaire ; valeur en désaccord conservée en remarque', () => {
    const r = validatePerson({ ...base, panneau: 'D', logement: '', remarque: 'Note', emplacement: 'G, G214' });
    expect(r.value).toMatchObject({ panneau: 'D', logement: 'G214', remarque: 'Note\nEmplacement à préciser : G' });
  });

  it('exige le nom', () => {
    expect(validatePerson({ ...base, nom: '   ' }).errors.nom).toBeDefined();
  });

  it('exige l’adresse', () => {
    expect(validatePerson({ ...base, adresse: '' }).errors.adresse).toBeDefined();
  });

  it('rejette une colonne hors 1..16', () => {
    expect(validatePerson({ ...base, colonne: '20' }).errors.colonne).toBeDefined();
  });

  it('accepte sans prénom ni panneau (colonne seule)', () => {
    const r = validatePerson({ ...base, prenom: '', panneau: '' });
    expect(r.valid).toBe(true);
    expect(r.value?.prenom).toBeNull();
    expect(r.value?.panneau).toBeNull();
  });

  it('normalise les espaces du logement', () => {
    const r = validatePerson({ ...base, panneau: '', logement: '  314  ' });
    expect(r.value?.logement).toBe('314');
  });
});

describe('validatePersonForm (numéro + rue + emplacement)', () => {
  const rues: Rue[] = [
    { id: 'r1', nom: 'Rue Victor Hugo' },
    { id: 'r2', nom: 'Avenue de Paris' },
  ];
  const base = {
    nom: 'DUPONT',
    prenom: 'Jean',
    numero: '24',
    rueId: 'r1',
    colonne: '5',
    panneau: '1',
    logement: '',
    reexpedition: false,
    remarque: '',
  };

  it('case RFX : statut indépendant, emplacement conservé ; « RFX » tapé en logement = la case', () => {
    expect(validatePersonForm({ ...base, rfx: true, logement: '12' }, rues).value).toMatchObject({ rfx: true, panneau: 1, colonne: 5, logement: '12' });
    expect(validatePersonForm({ ...base, rfx: false }, rues).value).not.toHaveProperty('rfx');
    expect(validatePersonForm({ ...base, logement: ' rfx ' }, rues).value).toMatchObject({ rfx: true, logement: null });
    expect(validatePersonForm({ ...base, logement: 'RFX2' }, rues).value).toMatchObject({ logement: 'RFX2' });
  });

  it('construit l’adresse et renseigne numeroRue / rueId, logement null', () => {
    const r = validatePersonForm(base, rues);
    expect(r.valid).toBe(true);
    expect(r.value).toEqual({
      nom: 'DUPONT',
      prenom: 'Jean',
      adresse: '24 Rue Victor Hugo',
      numeroRue: 24,
      rueId: 'r1',
      colonne: 5,
      panneau: 1,
      logement: null,
      reexpedition: false,
      reexpeditionDebut: null,
      reexpeditionFin: null,
      remarque: null,
    });
  });

  it('exige un numéro entier strictement positif', () => {
    expect(validatePersonForm({ ...base, numero: '0' }, rues).errors.numero).toBeDefined();
    expect(validatePersonForm({ ...base, numero: '12bis' }, rues).errors.numero).toBeDefined();
  });

  it('exige une rue existante', () => {
    expect(validatePersonForm({ ...base, rueId: '' }, rues).errors.rueId).toBeDefined();
    expect(validatePersonForm({ ...base, rueId: 'inconnue' }, rues).errors.rueId).toBeDefined();
  });

  it('colonne entre 1 et 16, panneau facultatif', () => {
    expect(validatePersonForm({ ...base, colonne: '17' }, rues).errors.colonne).toBeDefined();
    const r = validatePersonForm({ ...base, panneau: '' }, rues);
    expect(r.valid).toBe(true);
    expect(r.value?.panneau).toBeNull();
  });

  it('3. colonne + logement sans panneau : valide, même règle que l’import', () => {
    const r = validatePersonForm({ ...base, panneau: '', logement: '  A 12  ' }, rues);
    expect(r.value).toMatchObject({ colonne: 5, panneau: null, logement: 'A 12' });
    expect(validatePersonForm({ ...base, panneau: 'm', logement: '8' }, rues).value).toMatchObject({ colonne: 5, panneau: 'm', logement: '8' });
    expect(validatePersonForm({ ...base, panneau: 'G214', logement: 'G214' }, rues).value).toMatchObject({ panneau: 'G214', logement: 'G214' });
  });

  it('4. emplacement entièrement vide : valide ; Gauche saisi dans Panneau reste Gauche', () => {
    const r = validatePersonForm({ ...base, colonne: '', panneau: '', logement: '' }, rues);
    expect(r.value).toMatchObject({ colonne: null, panneau: null, logement: null });
    expect(validatePersonForm({ ...base, panneau: 'Gauche' }, rues).value?.panneau).toBe('Gauche');
    // Déjà enregistré : jamais réinterprété.
    expect(normaliserPanneau('GAUCHE')).toBe('GAUCHE');
  });

  it('la case Réexpédition cochée passe reexpedition = true', () => {
    const r = validatePersonForm({ ...base, reexpedition: true }, rues);
    expect(r.valid).toBe(true);
    expect(r.value?.reexpedition).toBe(true);
  });

  it('modification true -> false : la case décochée repasse reexpedition = false', () => {
    const r = validatePersonForm({ ...base, reexpedition: false }, rues);
    expect(r.valid).toBe(true);
    expect(r.value?.reexpedition).toBe(false);
  });

  it('création avec remarque : conservée telle quelle (espaces début/fin retirés)', () => {
    const r = validatePersonForm({ ...base, remarque: '  Boîte au nom de MARTIN  ' }, rues);
    expect(r.valid).toBe(true);
    expect(r.value?.remarque).toBe('Boîte au nom de MARTIN');
  });

  it('modification d’une remarque existante', () => {
    const r = validatePersonForm({ ...base, remarque: 'BAL derrière la porte' }, rues);
    expect(r.valid).toBe(true);
    expect(r.value?.remarque).toBe('BAL derrière la porte');
  });

  it('suppression d’une remarque (champ vidé) -> null', () => {
    const r = validatePersonForm({ ...base, remarque: '' }, rues);
    expect(r.valid).toBe(true);
    expect(r.value?.remarque).toBeNull();
  });

  it('ne transforme jamais la remarque en majuscules', () => {
    const r = validatePersonForm({ ...base, remarque: 'Nom effacé sur la boîte' }, rues);
    expect(r.value?.remarque).toBe('Nom effacé sur la boîte');
  });
});

describe('parseRemarque', () => {
  it('supprime uniquement les espaces au début/à la fin', () => {
    expect(parseRemarque('  Boîte au nom de MARTIN  ')).toBe('Boîte au nom de MARTIN');
  });

  it('conserve les espaces/retours à la ligne internes (contrairement à cleanStored)', () => {
    expect(parseRemarque('BAL  derrière\nla porte')).toBe('BAL  derrière\nla porte');
  });

  it('vide ou absente -> null', () => {
    expect(parseRemarque('')).toBeNull();
    expect(parseRemarque('   ')).toBeNull();
    expect(parseRemarque(undefined)).toBeNull();
  });

  it('ne modifie jamais la casse', () => {
    expect(parseRemarque('Nom effacé sur la boîte')).toBe('Nom effacé sur la boîte');
  });

  it('conserve accents et apostrophes', () => {
    expect(parseRemarque("BAL derrière la porte, à l'étage")).toBe(
      "BAL derrière la porte, à l'étage",
    );
  });
});

describe('parseReexpedition', () => {
  it('reconnaît "oui", "true", "1" (insensible à la casse et aux espaces)', () => {
    expect(parseReexpedition('oui')).toBe(true);
    expect(parseReexpedition('OUI')).toBe(true);
    expect(parseReexpedition('  oui  ')).toBe(true);
    expect(parseReexpedition('true')).toBe(true);
    expect(parseReexpedition('TRUE')).toBe(true);
    expect(parseReexpedition('1')).toBe(true);
  });

  it('cellule vide ou colonne absente -> false', () => {
    expect(parseReexpedition('')).toBe(false);
    expect(parseReexpedition(undefined)).toBe(false);
    expect(parseReexpedition('   ')).toBe(false);
  });

  it('toute autre valeur -> false (jamais bloquant)', () => {
    expect(parseReexpedition('non')).toBe(false);
    expect(parseReexpedition('0')).toBe(false);
    expect(parseReexpedition('n’importe quoi')).toBe(false);
  });
});

describe('validatePersonForm — legacyAddress (protection contre la perte silencieuse de données)', () => {
  const rues: Rue[] = [{ id: 'r1', nom: 'Rue Victor Hugo' }];
  const baseUnresolved = {
    nom: 'DUPONT',
    prenom: 'Jean',
    numero: '', // rue jamais résolue -> numéro non plus affiché
    rueId: '', // select resté sur "— Choisir une rue —"
    colonne: '5',
    panneau: '',
    logement: '',
    reexpedition: false,
    remarque: '',
  };
  const legacyAddress = { adresse: '35 Rue Claude Kogan', numeroRue: 35, rueId: null };

  it('rue non résolue + legacyAddress fourni : enregistre sans exiger de rue, adresse/numeroRue préservés', () => {
    const r = validatePersonForm(
      { ...baseUnresolved, remarque: 'Boîte derrière la porte' },
      rues,
      legacyAddress,
    );
    expect(r.valid).toBe(true);
    expect(r.value?.adresse).toBe('35 Rue Claude Kogan');
    expect(r.value?.numeroRue).toBe(35);
    expect(r.value?.rueId).toBeNull();
    expect(r.value?.remarque).toBe('Boîte derrière la porte');
    expect(r.errors.rueId).toBeUndefined();
    expect(r.errors.numero).toBeUndefined();
  });

  it('rue non résolue SANS legacyAddress (comportement normal, inchangé) : rue obligatoire', () => {
    const r = validatePersonForm(baseUnresolved, rues);
    expect(r.valid).toBe(false);
    expect(r.errors.rueId).toBeDefined();
  });

  it('rue effectivement choisie : legacyAddress est ignoré, adresse reconstruite normalement', () => {
    const r = validatePersonForm(
      { ...baseUnresolved, numero: '24', rueId: 'r1' },
      rues,
      legacyAddress,
    );
    expect(r.valid).toBe(true);
    expect(r.value?.adresse).toBe('24 Rue Victor Hugo');
    expect(r.value?.rueId).toBe('r1');
  });

  it('legacyAddress avec rueId déjà null (très ancienne fiche) : préservé tel quel, sans jamais devenir une rue inventée', () => {
    const r = validatePersonForm(baseUnresolved, rues, {
      adresse: '80 Avenue de Constantine',
      numeroRue: null,
      rueId: null,
    });
    expect(r.valid).toBe(true);
    expect(r.value?.adresse).toBe('80 Avenue de Constantine');
    expect(r.value?.numeroRue).toBeNull();
    expect(r.value?.rueId).toBeNull();
  });
});
