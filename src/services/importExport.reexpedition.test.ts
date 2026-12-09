import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Person } from '../types/person';

let mockExistingPersons: Person[] = [];

vi.mock('../db/database', () => ({
  getPersons: vi.fn(async (_t: string) => mockExistingPersons),
}));

import { buildImportPreview, personsToCSV, personsToJSON } from './importExport';

function csvFile(content: string): File {
  return new File([content], 'import.csv', { type: 'text/csv' });
}

const HEADER = 'nom,prenom,adresse,colonne,reexpedition,reexpedition_debut,reexpedition_fin';

function base(overrides: Partial<Person>): Person {
  return {
    id: '1',
    nom: 'DUPONT',
    prenom: 'Jean',
    adresse: '12 Rue Victor Hugo',
    numeroRue: 12,
    rueId: 'r1',
    colonne: 5,
    panneau: null,
    logement: null,
    reexpedition: true,
    remarque: null,
    ...overrides,
  };
}

beforeEach(() => {
  mockExistingPersons = [];
});

describe('Import CSV — dates de réexpédition', () => {
  it('ancien CSV sans colonnes de dates : importé comme avant, dates null', async () => {
    const csv =
      'nom,prenom,adresse,panneau,colonne,logement,reexpedition,remarque\n' +
      'DUPONT,Jean,12 Rue Victor Hugo,,5,,oui,\n';
    const preview = await buildImportPreview(csvFile(csv), 'T1');
    expect(preview.validCount).toBe(1);
    expect(preview.toImport[0]).toMatchObject({
      reexpedition: true,
      reexpeditionDebut: null,
      reexpeditionFin: null,
    });
  });

  it('très ancien CSV (nom,prenom,adresse,colonne,panneau) : dates null', async () => {
    const csv = 'nom,prenom,adresse,colonne,panneau\nDUPONT,Jean,12 Rue Victor Hugo,5,1\n';
    const preview = await buildImportPreview(csvFile(csv), 'T1');
    expect(preview.toImport[0]).toMatchObject({ reexpeditionDebut: null, reexpeditionFin: null });
  });

  it('dates au format français JJ/MM/AAAA', async () => {
    const csv = `${HEADER}\nDUPONT,Jean,12 Rue Victor Hugo,5,oui,01/01/2027,30/06/2027\n`;
    const preview = await buildImportPreview(csvFile(csv), 'T1');
    expect(preview.validCount).toBe(1);
    expect(preview.toImport[0]).toMatchObject({
      reexpeditionDebut: '2027-01-01',
      reexpeditionFin: '2027-06-30',
    });
  });

  it('dates ISO AAAA-MM-JJ et dates sans zéro (Excel : 1/1/2027)', async () => {
    const csv =
      `${HEADER}\n` +
      'DUPONT,Jean,12 Rue Victor Hugo,5,oui,2027-01-01,2027-06-30\n' +
      'MARTIN,Sophie,4 Avenue de Paris,2,oui,1/1/2027,1/2/2027\n';
    const preview = await buildImportPreview(csvFile(csv), 'T1');
    expect(preview.validCount).toBe(2);
    expect(preview.toImport[0].reexpeditionDebut).toBe('2027-01-01');
    expect(preview.toImport[1]).toMatchObject({
      reexpeditionDebut: '2027-01-01',
      reexpeditionFin: '2027-02-01',
    });
  });

  it('en-têtes saisis à la main avec accents et espaces', async () => {
    const csv =
      'nom,adresse,colonne,Réexpédition,Réexpédition début,Réexpédition fin\n' +
      'DUPONT,12 Rue Victor Hugo,5,oui,01/01/2027,30/06/2027\n';
    const preview = await buildImportPreview(csvFile(csv), 'T1');
    expect(preview.toImport[0]).toMatchObject({
      reexpeditionDebut: '2027-01-01',
      reexpeditionFin: '2027-06-30',
    });
  });

  it('une seule journée : acceptée', async () => {
    const csv = `${HEADER}\nDUPONT,Jean,12 Rue Victor Hugo,5,oui,15/03/2027,15/03/2027\n`;
    const preview = await buildImportPreview(csvFile(csv), 'T1');
    expect(preview.validCount).toBe(1);
  });

  it('29/02 d’une année bissextile : accepté ; d’une année non bissextile : refusé', async () => {
    const csv =
      `${HEADER}\n` +
      'DUPONT,Jean,12 Rue Victor Hugo,5,oui,29/02/2028,01/03/2028\n' +
      'MARTIN,Sophie,4 Avenue de Paris,2,oui,29/02/2027,01/03/2027\n';
    const preview = await buildImportPreview(csvFile(csv), 'T1');
    expect(preview.rows[0].status).toBe('valid');
    expect(preview.rows[1].status).toBe('invalid');
    expect(preview.rows[1].errors.join(' ')).toMatch(/Début de réexpédition : Date invalide/);
  });

  it('refuse les dates inexistantes, une fin antérieure au début, une date seule', async () => {
    const csv =
      `${HEADER}\n` +
      'A,,1 Rue Test,5,oui,31/02/2027,30/06/2027\n' +
      'B,,1 Rue Test,5,oui,30/06/2027,01/01/2027\n' +
      'C,,1 Rue Test,5,oui,01/01/2027,\n' +
      'D,,1 Rue Test,5,oui,n/a,30/06/2027\n';
    const preview = await buildImportPreview(csvFile(csv), 'T1');
    expect(preview.invalidCount).toBe(4);
    expect(preview.toImport).toHaveLength(0);
    expect(preview.rows[1].errors.join(' ')).toMatch(/antérieure à la date de début/);
    expect(preview.rows[2].errors.join(' ')).toMatch(/indiquez aussi la date de fin/i);
  });

  it('l’aperçu conserve les valeurs brutes des cellules', async () => {
    const csv = `${HEADER}\nDUPONT,Jean,12 Rue Victor Hugo,5,oui,01/01/2027,30/06/2027\n`;
    const preview = await buildImportPreview(csvFile(csv), 'T1');
    expect(preview.rows[0].display).toMatchObject({
      reexpeditionDebut: '01/01/2027',
      reexpeditionFin: '30/06/2027',
    });
  });
});

describe('Export CSV / JSON — dates de réexpédition', () => {
  const persons: Person[] = [
    base({ reexpeditionDebut: '2027-01-01', reexpeditionFin: '2027-06-30' }),
    base({ id: '2', nom: 'MARTIN', prenom: null, reexpedition: true }), // ancienne fiche
    base({ id: '3', nom: 'LEROY', prenom: null, reexpedition: false, reexpeditionDebut: null, reexpeditionFin: null }),
  ];

  it('CSV : dates au format JJ/MM/AAAA, cellules vides sans période', () => {
    const lines = personsToCSV(persons).trim().split('\r\n');
    expect(lines[1]).toBe('DUPONT,Jean,12 Rue Victor Hugo,,5,,,oui,01/01/2027,30/06/2027,');
    expect(lines[2]).toBe('MARTIN,,12 Rue Victor Hugo,,5,,,oui,,,');
    expect(lines[3]).toBe('LEROY,,12 Rue Victor Hugo,,5,,,,,,');
  });

  it('JSON : dates ISO AAAA-MM-JJ, null sans période (jamais absentes)', () => {
    const parsed = JSON.parse(personsToJSON(persons));
    expect(parsed[0].reexpeditionDebut).toBe('2027-01-01');
    expect(parsed[0].reexpeditionFin).toBe('2027-06-30');
    expect(parsed[1].reexpeditionDebut).toBeNull();
    expect(parsed[1].reexpeditionFin).toBeNull();
  });

  it('CSV : un export réimporté restitue exactement les mêmes dates (aller-retour)', async () => {
    const preview = await buildImportPreview(csvFile(personsToCSV(persons)), 'T1');
    expect(preview.validCount).toBe(3);
    expect(preview.toImport.map((p) => [p.reexpedition, p.reexpeditionDebut, p.reexpeditionFin])).toEqual([
      [true, '2027-01-01', '2027-06-30'],
      [true, null, null],
      [false, null, null],
    ]);
  });
});
