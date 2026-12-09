import { describe, expect, it } from 'vitest';
import type { Person, PersonInput } from '../types/person';
import { validatePerson } from '../utils/validation';
import { fusionnerImport } from './fusionImport';
import { construireApercuGlobal, lireFichierImport } from './importExport';

/** Fusion des doublons à l'import, RFX et FSD — données FICTIVES. */

const TODAY = '2026-12-09';

/** Ligne d'import telle que validée (mêmes règles que CSV / JSON / Excel). */
function ligne(champs: Partial<Record<'nom' | 'prenom' | 'adresse' | 'panneau' | 'colonne' | 'logement' | 'reexpedition' | 'reexpeditionDebut' | 'reexpeditionFin' | 'remarque' | 'rfx', string>>): PersonInput {
  const r = validatePerson({
    nom: 'DUPONT',
    prenom: 'Jean',
    adresse: '12 Rue Victor Hugo',
    panneau: '',
    colonne: '',
    logement: '',
    reexpedition: '',
    remarque: '',
    ...champs,
  });
  if (!r.value) throw new Error(JSON.stringify(r.errors));
  return r.value;
}

function existant(extra: Partial<Person> = {}): Person {
  return {
    id: 'e1',
    tourneeId: 'T',
    nom: 'DUPONT',
    prenom: 'Jean',
    adresse: '12 Rue Victor Hugo',
    numeroRue: 12,
    rueId: 'r1',
    colonne: null,
    panneau: null,
    logement: null,
    reexpedition: false,
    reexpeditionDebut: null,
    reexpeditionFin: null,
    remarque: null,
    ...extra,
  };
}

function permutations<T>(t: T[]): T[][] {
  if (t.length <= 1) return [t];
  return t.flatMap((x, i) => permutations([...t.slice(0, i), ...t.slice(i + 1)]).map((p) => [x, ...p]));
}

const G2 = ligne({ panneau: 'G2' });
const RFX = ligne({ logement: 'RFX' });
const FSD = ligne({ panneau: 'FSD' });

describe('Détection RFX / FSD à l’import', () => {
  it('logement « RFX » (casse, espaces) : statut RFX, jamais un logement ; RFX2 / RFX A inchangés', () => {
    for (const v of ['RFX', 'rfx', '  Rfx  ']) expect(ligne({ logement: v, panneau: 'G1', colonne: '4' })).toMatchObject({ rfx: true, logement: null, panneau: 'G1', colonne: 4 });
    for (const v of ['RFX2', 'RFX A', 'R FX']) {
      const l = ligne({ logement: v });
      expect(l.rfx).toBeUndefined();
      expect(l.logement).toBe(v);
    }
  });

  it('panneau « FSD » : réexpédition activée sans date, jamais un panneau ; FSD2 inchangé', () => {
    for (const v of ['FSD', 'fsd', ' Fsd ']) {
      expect(ligne({ panneau: v, colonne: '3', logement: '12' })).toMatchObject({ reexpedition: true, reexpeditionDebut: null, reexpeditionFin: null, panneau: null, colonne: 3, logement: '12' });
    }
    expect(ligne({ panneau: 'FSD2' })).toMatchObject({ panneau: 'FSD2', reexpedition: false });
  });
});

describe('Fusion des doublons — résultat indépendant de l’ordre', () => {
  it('exemple 1 : panneau G2 + logement RFX -> une fiche, G2, RFX activé, logement vide', () => {
    for (const ordre of permutations([G2, RFX])) {
      const r = fusionnerImport(ordre, [], { today: TODAY });
      expect(r.nouveaux).toHaveLength(1);
      expect(r.nouveaux[0]).toMatchObject({ panneau: 'G2', rfx: true, logement: null, colonne: null });
      expect(r).toMatchObject({ doublonsFusionnes: 1, rfxActives: 1, conflits: [] });
    }
  });

  it('exemple complet : G2 + RFX + FSD (6 ordres) -> G2, RFX et réexpédition sans date', () => {
    const resultats = permutations([G2, RFX, FSD]).map((o) => fusionnerImport(o, [], { today: TODAY }).nouveaux);
    for (const n of resultats) {
      expect(n).toHaveLength(1);
      expect(n[0]).toMatchObject({ nom: 'DUPONT', prenom: 'Jean', panneau: 'G2', logement: null, rfx: true, reexpedition: true, reexpeditionDebut: null, reexpeditionFin: null });
    }
    expect(new Set(resultats.map((n) => JSON.stringify(n))).size).toBe(1);
  });

  it('identité normalisée (casse, accents, espaces) ; logement réel d’une autre ligne conservé', () => {
    const r = fusionnerImport([ligne({ nom: 'dupont', prenom: 'JEAN', logement: 'RFX' }), ligne({ adresse: '12  rue victor hugo', logement: 'A12' })], [], { today: TODAY });
    expect(r.nouveaux).toHaveLength(1);
    expect(r.nouveaux[0]).toMatchObject({ rfx: true, logement: 'A12' });
  });

  it('jamais deux personnes différentes fusionnées (prénom ou adresse différents)', () => {
    const r = fusionnerImport([G2, ligne({ prenom: 'Marie', logement: 'RFX' }), ligne({ adresse: '14 Rue Victor Hugo', panneau: 'FSD' })], [], { today: TODAY });
    expect(r.nouveaux).toHaveLength(3);
    expect(r.doublonsFusionnes).toBe(0);
  });

  it('deux véritables emplacements différents : conflit signalé, aucun choix arbitraire', () => {
    for (const ordre of permutations([ligne({ panneau: 'G2' }), ligne({ panneau: 'G3' }), RFX])) {
      const r = fusionnerImport(ordre, [], { today: TODAY });
      expect(r.nouveaux[0]).toMatchObject({ panneau: null, rfx: true });
      expect(r.nouveaux[0].remarque).toBe('À préciser : panneau G2 ou G3');
      expect(r.conflits).toEqual([expect.objectContaining({ type: 'emplacement' })]);
    }
  });

  it('périodes de réexpédition différentes : aucune date inventée ni choisie, conflit signalé', () => {
    const a = ligne({ reexpedition: 'oui', reexpeditionDebut: '01/01/2027', reexpeditionFin: '31/01/2027' });
    const b = ligne({ reexpedition: 'oui', reexpeditionDebut: '01/03/2027', reexpeditionFin: '31/03/2027' });
    const r = fusionnerImport([a, b], [], { today: TODAY });
    expect(r.nouveaux[0]).toMatchObject({ reexpedition: true, reexpeditionDebut: null, reexpeditionFin: null });
    expect(r.conflits.map((c) => c.type)).toEqual(['periode']);
  });
});

describe('Fusion avec les fiches existantes', () => {
  it('fiche existante complétée sans rien écraser : identifiant, remarque, boîte et dates conservés', () => {
    const e = existant({ colonne: 5, remarque: 'Boîte au nom de MARTIN' });
    for (const ordre of permutations([G2, RFX, FSD])) {
      const r = fusionnerImport(ordre, [e], { today: TODAY });
      expect(r.nouveaux).toEqual([]);
      expect(r.enrichissements).toEqual([{ id: 'e1', patch: { panneau: 'G2', rfx: true, reexpedition: true } }]);
      expect(r).toMatchObject({ doublonsFusionnes: 3, rfxActives: 1, reexpeditionsActivees: 1 });
    }
  });

  it('valeur vide jamais appliquée ; emplacement différent : fiche conservée, conflit signalé', () => {
    const r = fusionnerImport([ligne({ panneau: 'G3', colonne: '' })], [existant({ panneau: 'G2', colonne: 5 })], { today: TODAY });
    expect(r.enrichissements).toEqual([]);
    expect(r.conflits).toEqual([expect.objectContaining({ type: 'emplacement', detail: expect.stringContaining('G2 sur la fiche') })]);
  });

  it('nouvel import sans RFX : un statut RFX actif n’est jamais désactivé ; réimport identique sans effet', () => {
    const e = existant({ panneau: 'G2', rfx: true, reexpedition: true });
    expect(fusionnerImport([G2], [e], { today: TODAY }).enrichissements).toEqual([]);
    expect(fusionnerImport([G2, RFX, FSD], [e], { today: TODAY })).toMatchObject({ enrichissements: [], rfxActives: 0, reexpeditionsActivees: 0 });
  });

  it('réexpédition existante avec dates : jamais modifiées ; expirée + FSD : signalée, réactivable sans date inventée', () => {
    const enCours = existant({ reexpedition: true, reexpeditionDebut: '2026-12-01', reexpeditionFin: '2027-01-31' });
    expect(fusionnerImport([FSD], [enCours], { today: TODAY }).enrichissements).toEqual([]);

    const expiree = existant({ reexpedition: true, reexpeditionDebut: '2026-01-01', reexpeditionFin: '2026-02-01' });
    const sans = fusionnerImport([FSD], [expiree], { today: TODAY });
    expect(sans).toMatchObject({ enrichissements: [], reexpeditionsExpirees: 1, reexpeditionsActivees: 0 });
    expect(sans.conflits.map((c) => c.type)).toEqual(['reexpedition-expiree']);

    const avec = fusionnerImport([FSD], [expiree], { today: TODAY, reactiverExpirees: true });
    expect(avec.enrichissements).toEqual([{ id: 'e1', patch: { reexpedition: true, reexpeditionDebut: null, reexpeditionFin: null } }]);
    expect(avec.conflits).toEqual([]);
  });

  it('doublons historiques (deux fiches existantes) : rien n’est fusionné, vérification demandée', () => {
    const r = fusionnerImport([RFX], [existant(), existant({ id: 'e2' })], { today: TODAY });
    expect(r).toMatchObject({ nouveaux: [], enrichissements: [] });
    expect(r.conflits.map((c) => c.type)).toEqual(['fiches-multiples']);
  });

  it('occupant d’une boîte aux lettres : emplacement jamais modifié par l’import, statut RFX ajouté', () => {
    const r = fusionnerImport([G2, RFX], [existant({ boiteId: 'b1' })], { today: TODAY });
    expect(r.enrichissements).toEqual([{ id: 'e1', patch: { rfx: true } }]);
    expect(r.conflits.map((c) => c.type)).toEqual(['emplacement']);
  });

  it('remarques : ajoutées sans doublon ni perte de la remarque existante', () => {
    const e = existant({ remarque: 'BAL derrière la porte' });
    const r = fusionnerImport([ligne({ remarque: 'bal derrière la porte' }), ligne({ remarque: 'Chien' })], [e], { today: TODAY });
    expect(r.enrichissements).toEqual([{ id: 'e1', patch: { remarque: 'BAL derrière la porte\nChien' } }]);
  });
});

describe('Import multiple : fichiers CSV, JSON et Excel mélangés', () => {
  const f = (contenu: string, nom: string) => new File([contenu], nom);

  it('lignes réparties entre plusieurs fichiers, dans tous les ordres : même fiche fusionnée', async () => {
    const csv = await lireFichierImport(f('nom,prenom,adresse,panneau\nDUPONT,Jean,12 Rue Victor Hugo,G2\n', 'a.csv'));
    const json = await lireFichierImport(
      f(JSON.stringify([{ nom: 'DUPONT', prenom: 'Jean', adresse: '12 Rue Victor Hugo', logement: 'RFX', reexpedition: false }]), 'b.json'),
    );
    const fsd = await lireFichierImport(f('nom,prenom,adresse,panneau\nDupont,jean,12 rue Victor Hugo,fsd\n', 'c.csv'));
    for (const ordre of permutations([csv, json, fsd])) {
      const a = construireApercuGlobal(ordre, [], { today: TODAY });
      expect(a.toImport).toHaveLength(1);
      expect(a.toImport[0]).toMatchObject({ panneau: 'G2', rfx: true, reexpedition: true, logement: null });
      expect(a).toMatchObject({ duplicateCount: 2, validCount: 1, fusion: { rfxActives: 1, reexpeditionsActivees: 1 } });
    }
  });

  it('ancien JSON (RFX dans logement, FSD dans panneau) et nouveau JSON (rfx: true) compatibles', async () => {
    const ancien = await lireFichierImport(f(JSON.stringify([{ nom: 'A', adresse: '1 Rue X', logement: 'rfx', panneau: 'FSD', colonne: 2 }]), 'v1.json'));
    const nouveau = await lireFichierImport(f(JSON.stringify([{ nom: 'B', adresse: '1 Rue X', logement: '12', rfx: true }]), 'v2.json'));
    const a = construireApercuGlobal([ancien, nouveau], [], { today: TODAY });
    expect(a.toImport.map((p) => [p.nom, p.panneau, p.colonne, p.logement, p.rfx === true, p.reexpedition])).toEqual([
      ['A', null, 2, null, true, true],
      ['B', null, null, '12', true, false],
    ]);
  });
});
