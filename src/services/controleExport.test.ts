import { describe, expect, it } from 'vitest';
import type { Boite } from '../types/boite';
import type { Person } from '../types/person';
import { boitesDeLAdresse, comparerEmplacements, comparerNoms, signatureOccupants } from './controle';
import { genererExcel, genererPdf, nomFichierListe, nomOnglet, preparerExport } from './exportListes';

/** Contrôle d'adresse et exports (données FICTIVES). */

const T = 'aaaaaaaa-0000-4000-8000-000000000001';
let n = 0;
function p(nom: string, extra: Partial<Person> = {}): Person {
  n++;
  return {
    id: `dddddddd-0000-4000-8000-${String(n).padStart(12, '0')}`,
    tourneeId: T,
    nom,
    prenom: null,
    adresse: '8 Rue des Lilas',
    numeroRue: 8,
    rueId: null,
    colonne: null,
    panneau: null,
    logement: null,
    reexpedition: false,
    remarque: null,
    ...extra,
  };
}
function boite(id: string, extra: Partial<Boite> = {}): Boite {
  return {
    id,
    tourneeId: T,
    adresse: '8 Rue des Lilas',
    numeroRue: 8,
    rueId: null,
    panneau: null,
    colonne: null,
    logement: null,
    etat: 'a-verifier',
    verifieLe: null,
    signature: null,
    controleCompletLe: null,
    nbAjoutes: 0,
    nbModifies: 0,
    nbRetires: 0,
    ...extra,
  };
}

describe('Boîtes d’une adresse', () => {
  it('ordre physique : panneau, colonne, logement ; sans panneau à la fin', () => {
    const tri = [
      { panneau: 2, colonne: 1, logement: null },
      { panneau: null, colonne: 1, logement: null },
      { panneau: 1, colonne: 3, logement: null },
      { panneau: 1, colonne: 1, logement: '12' },
      { panneau: 1, colonne: 1, logement: '2' },
    ].sort(comparerEmplacements);
    expect(tri).toEqual([
      { panneau: 1, colonne: 1, logement: '2' },
      { panneau: 1, colonne: 1, logement: '12' },
      { panneau: 1, colonne: 3, logement: null },
      { panneau: 2, colonne: 1, logement: null },
      { panneau: null, colonne: 1, logement: null },
    ]);
  });

  it('aucun regroupement automatique ; occupants rattachés ; boîte vide conservée ; vérification invalidée si les occupants changent', () => {
    const B = 'eeeeeeee-0000-4000-8000-000000000001';
    const VIDE = 'eeeeeeee-0000-4000-8000-000000000002';
    const a = p('MARTIN', { panneau: 1, colonne: 2, boiteId: B });
    const b = p('DURAND', { panneau: 1, colonne: 2, boiteId: B });
    const c = p('PETIT', { panneau: 1, colonne: 2 }); // même emplacement, mais non rattaché
    const vues = boitesDeLAdresse('8 rue des lilas', [a, b, c], [
      boite(B, { panneau: 1, colonne: 2, etat: 'confirme', signature: signatureOccupants([a, b]) }),
      boite(VIDE, { panneau: 1, colonne: 3 }),
    ]);
    expect(vues.map((v) => v.occupants.map((o) => o.nom))).toEqual([['DURAND', 'MARTIN'], ['PETIT'], []]);
    expect(vues[0].etat).toBe('confirme');
    const modifie = boitesDeLAdresse('8 rue des lilas', [{ ...a, nom: 'MARTIN-DURAND' }, b], [
      boite(B, { panneau: 1, colonne: 2, etat: 'confirme', signature: signatureOccupants([a, b]) }),
    ]);
    expect(modifie[0].etat).toBe('a-verifier');
  });

  it('tri alphabétique français (accents, apostrophes, noms composés)', () => {
    const noms = ['ÉMILE', 'DUPONT', "D'ARTOIS", 'DE LA FONTAINE', 'DUPONT', 'EMERY'].map((nom, i) => ({
      nom,
      prenom: i === 4 ? 'Albert' : 'Zoé',
    }));
    expect(noms.sort(comparerNoms).map((x) => `${x.nom} ${x.prenom}`)).toEqual([
      "D'ARTOIS Zoé",
      'DE LA FONTAINE Zoé',
      'DUPONT Albert',
      'DUPONT Zoé',
      'EMERY Zoé',
      'ÉMILE Zoé',
    ]);
  });
});

describe('Exports', () => {
  const B = 'eeeeeeee-0000-4000-8000-000000000003';
  const persons = [
    ...Array.from({ length: 180 }, (_, i) => p(`NOM${String(i).padStart(3, '0')}`, { prenom: 'Fictif', colonne: (i % 16) + 1 })),
    p('=SOMME(1)', { prenom: '+33', logement: '007', boiteId: B }),
    p('BERNARD', { adresse: '2 Avenue Fictive', numeroRue: 2, prenom: 'Léa', panneau: 1, colonne: 4 }),
  ];
  const boites = [boite(B, { logement: '007' }), boite('eeeeeeee-0000-4000-8000-000000000004', { panneau: 3 })];

  it('données : alphabétique par adresse, boîtes vides exclues, nom de fichier', () => {
    const d = preparerExport('Tournée 21', 'toutes', persons, boites, [], new Date('2026-11-30T10:00:00'));
    expect(d.adresses.map((a) => a.adresse.adresse)).toEqual(['2 Avenue Fictive', '8 Rue des Lilas']);
    expect(d.adresses[1].lignes).toHaveLength(181);
    expect(d.adresses[1].lignes[0].nom).toBe('=SOMME(1)');
    expect(d.adresses[1].nbBoitesVides).toBe(1);
    expect(nomFichierListe(d, 'pdf')).toBe('Tournee_21_Complete_2026-11-30.pdf');
    const une = preparerExport('Tournée 21', ['8 rue des lilas'], persons, boites, [], new Date('2026-11-30T10:00:00'));
    expect(nomFichierListe(une, 'xlsx')).toBe('Tournee_21_8_Rue_des_Lilas_2026-11-30.xlsx');
  });

  it('PDF A4 : vrai PDF, plusieurs pages, chaque adresse sur une nouvelle page', async () => {
    const d = preparerExport('Tournée 21', 'toutes', persons, boites, []);
    const texte = await (await genererPdf(d)).text();
    expect(texte.startsWith('%PDF-')).toBe(true);
    const pages = (texte.match(/\/Type \/Page\b/g) ?? []).length;
    expect(pages).toBeGreaterThanOrEqual(4); // 1 page + ≥ 3 pages pour 181 lignes
    expect(texte).toContain('Usage professionnel interne');
    expect(texte).not.toContain('{total_pages}');
  });

  it('Excel : vrai .xlsx relisible, onglets, filtres, ligne figée, textes jamais interprétés comme formules', async () => {
    const d = preparerExport('Tournée 21', 'toutes', persons, boites, []);
    const blob = await genererExcel(d);
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await blob.arrayBuffer());
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Liste complète', 'Synthèse', '2 Avenue Fictive', '8 Rue des Lilas']);
    const ws = wb.getWorksheet('Liste complète')!;
    expect(ws.getRow(1).getCell(1).value).toBe('Nom');
    expect(ws.getRow(1).font?.bold).toBe(true);
    expect(ws.autoFilter).toBeTruthy();
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
    const ligne = ws.getRow(2);
    expect(ligne.getCell(1).value).toBe('=SOMME(1)'); // texte, pas une formule
    expect(ligne.getCell(1).formula).toBeUndefined();
    expect(ligne.getCell(8).value).toBe('007');
    expect(nomOnglet('a/b:c*d?e[f]g', new Set())).toBe('a b c d e f g');
    const pris = new Set<string>();
    expect([nomOnglet('X'.repeat(40), pris), nomOnglet('X'.repeat(40), pris)]).toEqual(['X'.repeat(31), `${'X'.repeat(27)} (2)`]);
  });
});
