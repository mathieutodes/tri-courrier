import { describe, expect, it } from 'vitest';
import type { Boite } from '../types/boite';
import type { Person } from '../types/person';
import { boitesDeLAdresse, comparerEmplacements, comparerNoms, signatureOccupants } from './controle';
import { derniereMiseEnPage, genererExcel, genererPdf, lettreDe, nomFichierListe, nomOnglet, preparerExport } from './exportListes';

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

  it('PDF A4 compact : vrai PDF, pied de page, aucun texte tronqué', async () => {
    const d = preparerExport('Tournée 21', 'toutes', persons, boites, []);
    const texte = await (await genererPdf(d)).text();
    expect(texte.startsWith('%PDF-')).toBe(true);
    expect(texte).toContain('Usage professionnel interne');
    expect(texte).toContain('P. Panneau');
    // Chaque nom apparaît en entier (jamais de « … »).
    const pdfTexte = (v: string) => v.replace(/[()\\]/g, (c) => `\\${c}`);
    for (const l of d.adresses.flatMap((a) => a.lignes)) expect(texte).toContain(`(${pdfTexte(l.nom)})`);
    expect(texte).not.toContain('…');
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

describe('Emplacements sans panneau ou à panneau alphabétique', () => {
  it('ordre : 2, 10, D, G, sans panneau ; logement présent dans PDF et Excel', async () => {
    const liste = [
      p('SANS', { colonne: 3, logement: 'B77' }),
      p('AUCUN', { colonne: null, panneau: null, logement: null }),
      p('GAUCHE', { colonne: 1, panneau: 'G', logement: 'C88' }),
      p('DROITE', { colonne: 1, panneau: 'D' }),
      p('DIX', { colonne: 1, panneau: 10 }),
      p('DEUX', { colonne: 1, panneau: 2 }),
    ];
    expect(boitesDeLAdresse('8 rue des lilas', liste, []).map((v) => v.occupants[0].nom)).toEqual(['DEUX', 'DIX', 'DROITE', 'GAUCHE', 'SANS', 'AUCUN']);
    const d = preparerExport('T', 'toutes', liste, [], []);
    const pdf = await (await genererPdf(d)).text();
    for (const v of ['AUCUN', '(B77)', '(C88)', '(G)', '(D)']) expect(pdf).toContain(v);
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await (await genererExcel(d)).arrayBuffer());
    const lignes = wb.getWorksheet('Liste complète')!.getRows(2, 6)!.map((r) => [1, 6, 7, 8].map((i) => r.getCell(i).value || null));
    expect(lignes).toContainEqual(['AUCUN', null, null, null]);
    expect(lignes).toContainEqual(['SANS', null, 3, 'B77']);
    expect(lignes).toContainEqual(['GAUCHE', 'G', 1, 'C88']);
  });
});

describe('PDF : annuaire alphabétique compact', () => {
  const prenoms = ['Léa', 'Jean', 'Hugo', 'Marie', 'Paul', 'Lucas', 'Julie', 'Zoé'];
  const nomsBase = ['ANDRÉ', 'ARNAUD', 'BERNARD', 'BLANC', 'BONNET', 'CHEVALIER', 'DAVID', 'DUBOIS', 'DUPONT', 'DURAND',
    'ÉMILE', 'FAURE', 'GARNIER', 'GIRARD', 'LEFEBVRE', 'MARTIN', 'MOREAU', 'PETIT', 'ROUSSEAU', "D'ARTOIS"];
  // Données fictives représentatives : 30 immeubles de 4 à 30 destinataires.
  const tous = Array.from({ length: 30 }, (_, a) =>
    Array.from({ length: 4 + ((a * 7) % 27) }, (_, i) =>
      p(nomsBase[(a + i * 3) % nomsBase.length], {
        prenom: prenoms[(a + i) % prenoms.length],
        adresse: `${a + 1} Rue Fictive`,
        numeroRue: a + 1,
        panneau: a % 3 === 0 ? null : 1 + (i % 2),
        colonne: 1 + (i % 16),
        logement: a % 4 === 0 ? String(100 + i) : null,
      }),
    ),
  ).flat();

  /** Textes du PDF dans l'ordre de dessin (= ordre de lecture). */
  async function textes(): Promise<string[]> {
    const d = preparerExport('Tournée 21', 'toutes', tous, [], []);
    const brut = await (await genererPdf(d)).text();
    return [...brut.matchAll(/\((.*?)\) Tj/g)].map((m) => m[1]);
  }

  it('lettres regroupées sans accent ; tri alphabétique par adresse ; ordre de lecture naturel', async () => {
    expect([lettreDe('ÉMILE'), lettreDe("D'ARTOIS"), lettreDe('ÇA'), lettreDe('123')]).toEqual(['E', 'D', 'C', '#']);
    const t = await textes();
    // Pour la première adresse : bandeaux dans l'ordre alphabétique, sans doublon hors « (suite) ».
    const debut = t.indexOf('1 Rue Fictive');
    const fin = t.indexOf('2 Rue Fictive');
    const segment = t.slice(debut, fin);
    const lettres = segment.filter((x) => /^[A-Z]( \(suite\))?$/.test(x)).filter((x) => !x.includes('suite'));
    expect(lettres).toEqual([...lettres].sort());
    expect(new Set(lettres).size).toBe(lettres.length);
    expect(lettres).not.toContain('É');
    // Adresses dans l'ordre (rue puis numéro), lues en continu.
    const ordre = t.filter((x) => /^\d+ Rue Fictive$/.test(x)).map((x) => Number.parseInt(x, 10));
    expect(ordre).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
  });

  it('nombre de feuilles fortement réduit par rapport à l’ancien format (une page par adresse)', async () => {
    await textes();
    expect(derniereMiseEnPage).not.toBeNull();
    const ancien = 30; // ancien format : au moins une page par adresse
    expect(derniereMiseEnPage!.pages).toBeLessThanOrEqual(Math.ceil(ancien / 3));
    expect(derniereMiseEnPage!.colonnes).toBeGreaterThanOrEqual(2);
  });
});

