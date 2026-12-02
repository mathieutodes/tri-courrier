import { describe, expect, it, vi } from 'vitest';
import type { Person } from '../types/person';

vi.mock('../db/database', () => ({
  getPersons: vi.fn(async () => []),
}));

import {
  ErreurFichierImport,
  construireApercu,
  lireFichierImport,
  nomFichierExport,
  personsToCSV,
  personsToJSON,
  slugTournee,
  tourneeToJSON,
} from './importExport';

/** Formats d'import / export (données FICTIVES). */

function fichier(contenu: string, nom = 'import.csv'): File {
  return new File([contenu], nom);
}

function personne(overrides: Partial<Person> = {}): Person {
  return {
    id: 'p1',
    tourneeId: 'T1',
    nom: 'TESTEUR',
    prenom: 'Alice',
    adresse: '3 Rue des Essais',
    numeroRue: 3,
    rueId: 'r1',
    colonne: 6,
    panneau: null,
    logement: 'A12',
    reexpedition: true,
    reexpeditionDebut: '2027-01-01',
    reexpeditionFin: '2027-06-30',
    remarque: 'Boîte « factice », ligne 1\nligne 2, avec virgule',
    ...overrides,
  };
}

const TOURNEE = { id: 'T1', nom: 'Tournée 21', creeLe: '2027-01-01T00:00:00.000Z' };

describe('Lecture des fichiers d’import', () => {
  it('ancien CSV (nom,prenom,adresse,colonne,panneau)', async () => {
    const f = await lireFichierImport(fichier('nom,prenom,adresse,colonne,panneau\nDUPONT,Jean,12 Rue Victor Hugo,5,1\n'));
    expect(f.type).toBe('csv');
    const a = construireApercu(f, []);
    expect(a.validCount).toBe(1);
    expect(a.toImport[0]).toMatchObject({ colonne: 5, panneau: 1, logement: null, reexpedition: false, reexpeditionDebut: null });
  });

  it('nouveau CSV exporté : remarque multi-ligne, logement, dates conservés (aller-retour)', async () => {
    const csv = personsToCSV([personne()]);
    const a = construireApercu(await lireFichierImport(fichier(csv)), []);
    expect(a.validCount).toBe(1);
    expect(a.toImport[0]).toMatchObject({
      nom: 'TESTEUR',
      prenom: 'Alice',
      panneau: null,
      logement: 'A12',
      colonne: 6,
      reexpedition: true,
      reexpeditionDebut: '2027-01-01',
      reexpeditionFin: '2027-06-30',
      remarque: 'Boîte « factice », ligne 1\nligne 2, avec virgule',
    });
  });

  it('panneau alphabétique : aller-retour CSV et JSON ; colonne absente acceptée, jamais inventée', async () => {
    const liste = [personne({ panneau: 'G' }), personne({ nom: 'SANS', colonne: null, panneau: 4 }), personne({ nom: 'RIEN', colonne: null, panneau: null, logement: null })];
    for (const f of [fichier(personsToCSV(liste)), fichier(tourneeToJSON(TOURNEE, [], liste), 't.json')]) {
      const a = construireApercu(await lireFichierImport(f), []);
      expect(a.toImport).toHaveLength(3);
      expect(a.toImport[0]).toMatchObject({ colonne: 6, panneau: 'G', logement: 'A12' });
      expect(a.toImport[1]).toMatchObject({ colonne: null, panneau: 4, logement: 'A12' });
      expect(a.toImport[2]).toMatchObject({ colonne: null, panneau: null, logement: null });
    }
  });

  it('ancien export JSON V1 (tableau, sans dates ni logement)', async () => {
    const v1 = JSON.stringify([
      { id: 'x', nom: 'ANCIEN', prenom: null, adresse: '1 Rue Une', colonne: 3, panneau: null, reexpedition: true, remarque: 'Note' },
    ]);
    const f = await lireFichierImport(fichier(v1, 'tri-courrier.json'));
    expect(f.type).toBe('json-v1');
    const a = construireApercu(f, []);
    expect(a.toImport[0]).toMatchObject({
      nom: 'ANCIEN',
      colonne: 3,
      reexpedition: true,
      reexpeditionDebut: null,
      remarque: 'Note',
    });
  });

  it('export JSON V1 récent (avec dates de réexpédition)', async () => {
    const a = construireApercu(await lireFichierImport(fichier(personsToJSON([personne()]), 'a.json')), []);
    expect(a.toImport[0]).toMatchObject({ reexpeditionDebut: '2027-01-01', reexpeditionFin: '2027-06-30', logement: 'A12' });
  });

  it('export JSON de tournée V2 : destinataires et rues (y compris sans destinataire)', async () => {
    const json = tourneeToJSON(TOURNEE, [{ id: 'r1', nom: 'Rue des Essais' }, { id: 'r2', nom: 'Impasse Vide' }], [personne()]);
    const f = await lireFichierImport(fichier(json, 'tournee.json'));
    expect(f.type).toBe('json-tournee');
    expect(f.tourneeOrigine).toBe('Tournée 21');
    expect(f.ruesSupplementaires).toEqual(['Rue des Essais', 'Impasse Vide']);
    const a = construireApercu(f, []);
    expect(a.toImport[0]).toMatchObject({ colonne: 6, panneau: null, logement: 'A12', remarque: personne().remarque });
  });

  it('fichier de récupération d’une sauvegarde de migration', async () => {
    const json = JSON.stringify({
      format: 'tri-courrier-sauvegarde-migration',
      version: 1,
      destinataires: [{ id: 'a', nom: 'RECUP', adresse: '2 Rue Deux', colonne: 1 }],
      rues: [{ id: 'r', nom: 'Rue Deux' }],
    });
    const f = await lireFichierImport(fichier(json, 'recup.json'));
    expect(f.type).toBe('json-sauvegarde-migration');
    expect(construireApercu(f, []).toImport[0].nom).toBe('RECUP');
  });

  it.each([
    ['{ pas du json', 'Le fichier JSON est illisible ou incomplet.'],
    ['{"format":"autre"}', 'Format de fichier JSON non reconnu.'],
    ['{"format":"tri-courrier-tournee","version":9,"destinataires":[]}', 'Version de fichier de tournée non prise en charge.'],
    ['{"format":"tri-courrier-sauvegarde-complete"}', /utilisez « Restaurer une sauvegarde »/],
  ])('fichier refusé avant tout aperçu : %s', async (contenu, message) => {
    const err = await lireFichierImport(fichier(contenu, 'x.json')).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ErreurFichierImport);
    expect((err as Error).message).toMatch(message);
  });

  it('fichier trop volumineux refusé', async () => {
    const gros = { size: 11 * 1024 * 1024, name: 'gros.csv', text: async () => '' } as unknown as File;
    await expect(lireFichierImport(gros)).rejects.toThrow('trop volumineux');
  });

  it('JSON : types inattendus -> lignes invalides, jamais importées', async () => {
    const json = JSON.stringify([
      { nom: 'OK', adresse: '1 Rue A', colonne: 2 },
      { nom: { pirate: true }, adresse: '1 Rue A', colonne: 2 },
      { nom: 'X', adresse: '1 Rue A', colonne: 'abc' },
      { nom: 'Y', adresse: '1 Rue A', colonne: 2, reexpedition: 42 },
      'pas un objet',
      { nom: 'Z', adresse: '1 Rue A', colonne: 2, reexpedition: true, reexpeditionDebut: '31/02/2027', reexpeditionFin: '01/03/2027' },
    ]);
    const a = construireApercu(await lireFichierImport(fichier(json, 'x.json')), []);
    expect(a.validCount).toBe(1);
    expect(a.invalidCount).toBe(5);
    expect(a.toImport.map((p) => p.nom)).toEqual(['OK']);
  });
});

describe('Doublons : uniquement dans la tournée de destination (et dans le fichier)', () => {
  const csv = 'nom,prenom,adresse,colonne\nDUPONT,Jean,12 Rue Victor Hugo,5\nMARTIN,,4 Rue B,2\nMARTIN,,4 Rue B,2\n';

  it('destination contenant DUPONT : doublon ; autre destination : aucun', async () => {
    const f = await lireFichierImport(fichier(csv));
    const dansA = construireApercu(f, [personne({ nom: 'DUPONT', prenom: 'Jean', adresse: '12 rue victor hugo' })]);
    expect(dansA.duplicateCount).toBe(2); // DUPONT (destination) + MARTIN répété dans le fichier
    expect(dansA.toImport.map((p) => p.nom)).toEqual(['MARTIN']);
    const dansB = construireApercu(f, []);
    expect(dansB.duplicateCount).toBe(1);
    expect(dansB.toImport.map((p) => p.nom)).toEqual(['DUPONT', 'MARTIN']);
  });
});

describe('Noms des fichiers d’export', () => {
  it('incluent le nom de la tournée et la date', () => {
    const d = new Date(2027, 2, 5, 9, 7);
    expect(nomFichierExport('Tournée 21', 'csv', d)).toBe('tri-courrier_tournee-21_2027-03-05_0907.csv');
    expect(nomFichierExport('Secteur Nord / Ouest', 'json', d)).toBe('tri-courrier_secteur-nord-ouest_2027-03-05_0907.json');
    expect(slugTournee('***')).toBe('tournee');
  });
});
