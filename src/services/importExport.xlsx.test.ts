// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../db/database', () => ({
  getPersons: vi.fn(async () => []),
}));

import { ErreurFichierImport, construireApercu, lireFichierImport } from './importExport';

/**
 * Import Excel (.xlsx) : MÊME validation que le CSV. Classeur FICTIF généré
 * par scripts/generer-xlsx-fictif.py (aucune donnée réelle).
 */

const CLASSEUR = readFileSync(join(process.cwd(), 'src/services/__fixtures__/destinataires-fictifs.xlsx'));

function fichierXlsx(octets: Uint8Array = CLASSEUR, nom = 'destinataires.xlsx'): File {
  return new File([new Uint8Array(octets)], nom);
}

describe('Import Excel (.xlsx)', () => {
  it('lit la première feuille : en-têtes saisis à la main, dates, booléens et nombres convertis', async () => {
    const f = await lireFichierImport(fichierXlsx());
    expect(f.type).toBe('xlsx');
    expect(f.lignes).toHaveLength(3); // la ligne vide est ignorée
    expect(f.lignes[0].display).toEqual({
      nom: 'TESTEUR',
      prenom: 'Alice',
      adresse: '3 Rue des Essais',
      colonne: '4',
      panneau: '',
      logement: '',
      reexpedition: 'oui',
      reexpeditionDebut: '2027-01-01',
      reexpeditionFin: '2027-06-30',
      remarque: 'Boîte fictive',
    });
    expect(f.lignes[1].display).toMatchObject({ nom: 'EXEMPLE', panneau: '2', logement: 'B12', reexpedition: '' });
  });

  it('aperçu : mêmes règles que le CSV (ligne invalide signalée, numéro de ligne Excel)', async () => {
    const apercu = construireApercu(await lireFichierImport(fichierXlsx()), []);
    expect(apercu.total).toBe(3);
    expect(apercu.validCount).toBe(2);
    expect(apercu.invalidCount).toBe(1);
    expect(apercu.toImport[0]).toMatchObject({
      nom: 'TESTEUR',
      colonne: 4,
      reexpedition: true,
      reexpeditionDebut: '2027-01-01',
      reexpeditionFin: '2027-06-30',
    });
    const invalide = apercu.rows.find((r) => r.errors.length > 0);
    expect(invalide?.line).toBe(5); // ligne 5 de la feuille (en-tête = ligne 1)
  });

  it('fichier non Excel portant l’extension .xlsx : refus clair, rien n’est lu', async () => {
    await expect(lireFichierImport(fichierXlsx(new TextEncoder().encode('nom;prenom'), 'faux.xlsx'))).rejects.toThrow(
      ErreurFichierImport,
    );
  });

  it('ancien format .xls : refus avec explication', async () => {
    await expect(lireFichierImport(fichierXlsx(new Uint8Array([1, 2, 3]), 'ancien.xls'))).rejects.toThrow(/\.xlsx/);
  });
});
