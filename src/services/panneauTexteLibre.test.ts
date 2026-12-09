import { describe, expect, it, vi } from 'vitest';
import type { Person } from '../types/person';

vi.mock('../db/database', () => ({
  getPersons: vi.fn(async () => []),
}));

import { comparerEmplacements } from './controle';
import { genererExcel, genererPdf, preparerExport } from './exportListes';
import { construireApercu, construireApercuGlobal, lireFichierImport, personsToCSV, personsToJSON } from './importExport';
import { analyserSauvegarde, serialiserSauvegarde } from './sauvegardeComplete';

/** Panneau en texte libre et logement RFX, de l'import à l'export (données FICTIVES). */

const T = 'aaaaaaaa-0000-4000-8000-000000000009';
let n = 0;
function p(nom: string, extra: Partial<Person> = {}): Person {
  n++;
  return {
    id: `eeeeeeee-0000-4000-8000-${String(n).padStart(12, '0')}`,
    tourneeId: T,
    nom,
    prenom: 'Test',
    adresse: '5 Rue Fictive',
    numeroRue: 5,
    rueId: null,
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

const fichier = (contenu: string, nom: string) => new File([contenu], nom);

describe('Panneau en texte libre : imports', () => {
  it('CSV, JSON et ancien JSON numérique en une seule importation multiple : valeurs conservées telles quelles', async () => {
    const csv = [
      'nom,prenom,adresse,panneau,colonne,logement',
      'ALPHA,A,1 Rue Une,G1,3,',
      'BETA,B,1 Rue Une,D2,,G214',
      'GAMMA,C,1 Rue Une,G214,16,',
      'DELTA,D,1 Rue Une,Gauche,,RFX',
      'EPSILON,E,1 Rue Une,"Côté cour, bât. B",,',
      'ZETA,F,1 Rue Une,m,,',
      'ETA,G,1 Rue Une,,,',
    ].join('\n');
    const json = JSON.stringify({
      format: 'tri-courrier-tournee',
      version: 2,
      destinataires: [
        { nom: 'THETA', prenom: 'H', adresse: '2 Rue Deux', panneau: 'Droite', colonne: null, logement: 'rfx' },
        { nom: 'IOTA', prenom: 'I', adresse: '2 Rue Deux', panneau: 'A12', colonne: 1, logement: '007' },
      ],
    });
    const ancien = JSON.stringify([{ id: 'x', nom: 'KAPPA', prenom: null, adresse: '3 Rue Trois', colonne: 3, panneau: 2, reexpedition: false, remarque: null }]);
    const fichiers = await Promise.all([
      lireFichierImport(fichier(csv, 'a.csv')),
      lireFichierImport(fichier(json, 'b.json')),
      lireFichierImport(fichier(ancien, 'c.json')),
    ]);
    const global = construireApercuGlobal(fichiers, []);
    expect(global.invalidCount).toBe(0);
    const lus = global.parFichier.flatMap((a) => a.toImport.map((x) => [x.nom, x.panneau, x.colonne, x.logement, x.rfx === true]));
    // « RFX » en logement : statut RFX, plus un logement.
    expect(lus).toEqual([
      ['ALPHA', 'G1', 3, null, false],
      ['BETA', 'D2', null, 'G214', false],
      ['GAMMA', 'G214', 16, null, false],
      ['DELTA', 'Gauche', null, null, true],
      ['EPSILON', 'Côté cour, bât. B', null, null, false],
      ['ZETA', 'm', null, null, false],
      ['ETA', null, null, null, false],
      ['THETA', 'Droite', null, null, true],
      ['IOTA', 'A12', 1, '007', false],
      ['KAPPA', 2, 3, null, false],
    ]);
  });

  it('colonne « emplacement » sans champ désigné : anciennes règles ; champ désigné : jamais déplacé', async () => {
    const csv = ['nom,adresse,panneau,logement,emplacement', 'UN,1 Rue Une,,,Gauche', 'DEUX,1 Rue Une,,,G214', 'TROIS,1 Rue Une,G214,,'].join('\n');
    const a = construireApercu(await lireFichierImport(fichier(csv, 'e.csv')), []);
    expect(a.toImport.map((x) => [x.panneau, x.logement])).toEqual([['G', null], [null, 'G214'], ['G214', null]]);
  });
});

describe('Panneau en texte libre : tri, exports, sauvegardes', () => {
  const liste = [
    p('DIX', { panneau: 'G10', colonne: 1 }),
    p('DEUX', { panneau: 'G2', colonne: 1 }),
    p('UN', { panneau: 'G1', colonne: 1 }),
    p('NUM', { panneau: 3, colonne: 2 }),
    p('MOT', { panneau: 'Gauche', colonne: null }),
    p('RFX', { panneau: 'G1', colonne: 4, logement: '12', rfx: true }),
    p('CLASSIQUE', { panneau: null, colonne: 5, logement: 'A12' }),
  ];

  it('ordre naturel G1, G2, G10, sans erreur', () => {
    const tri = ['G10', 'G2', 'Gauche', 'G1', 3, null, 'D2'].map((panneau) => ({ panneau, colonne: null, logement: null })).sort(comparerEmplacements);
    expect(tri.map((e) => e.panneau)).toEqual([3, 'D2', 'G1', 'G2', 'G10', 'Gauche', null]);
  });

  it('PDF et Excel : panneaux textuels et RFX conservés', async () => {
    const d = preparerExport('T', 'toutes', liste, [], []);
    const pdf = await (await genererPdf(d)).text();
    for (const v of ['(G10)', '(G2)', '(Gauche)', '(RFX)', '(A12)']) expect(pdf).toContain(v);
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await (await genererExcel(d)).arrayBuffer());
    const lignes = wb.getWorksheet('Liste complète')!.getRows(2, liste.length)!.map((r) => [1, 6, 7, 8, 9].map((i) => r.getCell(i).value || null));
    // Statut RFX identifiable, emplacement conservé.
    expect(lignes).toContainEqual(['RFX', 'G1', 4, '12', 'RFX']);
    expect(lignes).toContainEqual(['MOT', 'Gauche', null, null, null]);
    expect(lignes).toContainEqual(['NUM', 3, 2, null, null]);
  });

  it('CSV et JSON : réimport identique', async () => {
    for (const [contenu, nom] of [[personsToCSV(liste), 'x.csv'], [personsToJSON(liste), 'x.json']] as const) {
      const a = construireApercu(await lireFichierImport(fichier(contenu, nom)), []);
      expect(a.toImport.map((x) => [x.panneau, x.colonne, x.logement, x.rfx === true])).toEqual(liste.map((x) => [x.panneau, x.colonne, x.logement, x.rfx === true]));
    }
  });

  it('sauvegarde complète puis restauration : aucune valeur modifiée', () => {
    const donnees = {
      tournees: [{ id: T, nom: 'Tournée fictive', creeLe: '2026-12-01T00:00:00.000Z' }],
      rues: [],
      destinataires: liste.map((x) => ({ ...x, tourneeId: T })),
    };
    const analyse = analyserSauvegarde(serialiserSauvegarde(donnees));
    expect(analyse.erreurs).toEqual([]);
    expect(analyse.ok).toBe(true);
    const restaures = analyse.donnees!.destinataires;
    expect(restaures.map((x) => [x.nom, x.panneau, x.colonne, x.logement, x.rfx === true])).toEqual(liste.map((x) => [x.nom, x.panneau, x.colonne, x.logement, x.rfx === true]));
  });
});
