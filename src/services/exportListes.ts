import type { Boite } from '../types/boite';
import type { Person } from '../types/person';
import type { Rue } from '../types/rue';
import { adressesDeLaTournee, boitesDeLAdresse, comparerNoms, type AdresseVue } from './controle';

/**
 * EXPORT DES LISTES (PDF A4 et Excel .xlsx), générés SUR L'APPAREIL à partir
 * des données locales les plus récentes (hors connexion compris). Aucune
 * remarque, aucune réexpédition, aucune boîte vide dans les listes.
 */

export interface LigneExport {
  nom: string;
  prenom: string;
  numeroRue: number | null;
  rue: string;
  adresse: string;
  panneau: number | null;
  colonne: number | null;
  logement: string | null;
  verifieLe: string | null;
}

export interface AdresseExport {
  adresse: AdresseVue;
  lignes: LigneExport[];
  nbBoites: number;
  nbBoitesVides: number;
  nbBoitesVerifiees: number;
}

export interface DonneesExport {
  tournee: string;
  perimetre: 'adresse' | 'selection' | 'complete';
  adresses: AdresseExport[];
  genereLe: Date;
}

/** Données d'export : adresses par rue puis numéro, destinataires par nom puis prénom. */
export function preparerExport(
  tournee: string,
  cles: string[] | 'toutes',
  persons: Person[],
  boites: Boite[],
  rues: Rue[],
  genereLe = new Date(),
): DonneesExport {
  const toutes = adressesDeLaTournee(persons, boites, rues);
  const choisies = cles === 'toutes' ? toutes : toutes.filter((a) => cles.includes(a.cle));
  const adresses = choisies.map((a) => {
    const vues = boitesDeLAdresse(a.cle, persons, boites);
    const lignes: LigneExport[] = vues
      .flatMap((v) =>
        v.occupants.map((p) => ({
          nom: p.nom.toLocaleUpperCase('fr'),
          prenom: p.prenom ?? '',
          numeroRue: a.numero,
          rue: a.rue,
          adresse: a.adresse,
          panneau: v.panneau,
          colonne: v.colonne,
          logement: v.logement,
          verifieLe: v.etat !== 'a-verifier' ? v.verifieLe : null,
        })),
      )
      .sort((x, y) => comparerNoms({ nom: x.nom, prenom: x.prenom }, { nom: y.nom, prenom: y.prenom }));
    return {
      adresse: a,
      lignes,
      nbBoites: vues.length,
      nbBoitesVides: vues.filter((v) => v.occupants.length === 0).length,
      nbBoitesVerifiees: vues.filter((v) => v.etat !== 'a-verifier').length,
    };
  });
  return {
    tournee,
    perimetre: cles === 'toutes' ? 'complete' : choisies.length === 1 ? 'adresse' : 'selection',
    adresses,
    genereLe,
  };
}

const pad = (n: number) => String(n).padStart(2, '0');
export const dateFr = (iso: string | Date | null) => {
  if (!iso) return '';
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  return Number.isNaN(d.getTime()) ? '' : `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
};
const dateIsoJour = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function segment(texte: string): string {
  return texte
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/['’]/g, '_')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
}

/** Ex. Tournee_21_8_Rue_des_Lilas_2026-11-30.pdf */
export function nomFichierListe(d: DonneesExport, ext: 'pdf' | 'xlsx'): string {
  const perimetre =
    d.perimetre === 'adresse' && d.adresses[0]
      ? segment(d.adresses[0].adresse.adresse)
      : d.perimetre === 'complete'
        ? 'Complete'
        : 'Selection';
  return `${segment(d.tournee) || 'Tournee'}_${perimetre}_${dateIsoJour(d.genereLe)}.${ext}`;
}

/** Partage natif (iPhone : Enregistrer dans Fichiers, AirPrint…) ou téléchargement. */
export async function partagerFichier(blob: Blob, nomFichier: string): Promise<void> {
  const fichier = new File([blob], nomFichier, { type: blob.type });
  const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean };
  if (nav.canShare?.({ files: [fichier] }) && navigator.share) {
    try {
      await navigator.share({ files: [fichier], title: nomFichier });
      return;
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nomFichier;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// ---------------------------------------------------------------------------
// PDF A4 portrait
// ---------------------------------------------------------------------------

const JAUNE: [number, number, number] = [255, 213, 0];

export async function genererPdf(d: DonneesExport): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const { autoTable } = await import('jspdf-autotable');
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const L = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 12;
  const totalPages = '{total_pages}';
  const avecLignes = d.adresses.filter((a) => a.lignes.length > 0);
  const liste = avecLignes.length > 0 ? avecLignes : d.adresses.slice(0, 1);

  liste.forEach((a, index) => {
    if (index > 0) doc.addPage();
    const entete = () => {
      doc.setFillColor(...JAUNE);
      doc.rect(M, M, 3, 18, 'F');
      doc.setTextColor(0, 0, 0);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.text('TRI COURRIER', M + 6, M + 3.2);
      doc.setFont('helvetica', 'normal');
      doc.text(d.tournee, M + 30, M + 3.2);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(16);
      doc.text(doc.splitTextToSize(a.adresse.adresse, L - 2 * M - 8)[0] ?? '', M + 6, M + 10.5);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      const infos = [
        `${a.lignes.length} destinataire${a.lignes.length > 1 ? 's' : ''}`,
        a.adresse.dernierControleComplet ? `Dernier contrôle complet : ${dateFr(a.adresse.dernierControleComplet)}` : null,
        `Généré le ${dateFr(d.genereLe)}`,
      ].filter(Boolean);
      doc.text(infos.join('   ·   '), M + 6, M + 16.5);
    };
    autoTable(doc, {
      startY: M + 22,
      margin: { top: M + 22, left: M, right: M, bottom: M + 8 },
      head: [['NOM Prénom', 'Panneau', 'Colonne', 'Logement']],
      body: a.lignes.map((l) => [`${l.nom}\u0000${l.prenom}`, l.panneau ?? '–', l.colonne ?? '–', l.logement || '–']),
      showHead: 'everyPage',
      rowPageBreak: 'avoid',
      theme: 'plain',
      styles: { font: 'helvetica', fontSize: 9.5, cellPadding: { top: 1.6, bottom: 1.6, left: 2, right: 2 }, textColor: 0 },
      headStyles: { fontStyle: 'bold', fontSize: 8.5, textColor: 0, lineWidth: { bottom: 0.4 }, lineColor: 0 },
      alternateRowStyles: { fillColor: [244, 244, 244] },
      columnStyles: {
        0: { cellWidth: 'auto' },
        1: { cellWidth: 20, halign: 'center' },
        2: { cellWidth: 20, halign: 'center' },
        3: { cellWidth: 24, halign: 'center' },
      },
      didParseCell: (h) => {
        if (h.section === 'body' && h.column.index === 0) {
          // Hauteur calculée sur le texte complet ; dessin personnalisé ensuite.
          h.cell.text = [String(h.cell.raw).replace('\u0000', ' ')];
        }
      },
      willDrawCell: (h) => {
        if (h.section === 'body' && h.column.index === 0) h.cell.text = [];
      },
      didDrawCell: (h) => {
        if (h.section !== 'body' || h.column.index !== 0) return;
        const [nom, prenom] = String(h.cell.raw).split('\u0000');
        const x = h.cell.x + 2;
        const y = h.cell.y + h.cell.height / 2 + 1.2;
        const largeur = h.cell.width - 4;
        doc.setFontSize(9.5);
        doc.setFont('helvetica', 'bold');
        let n = nom;
        while (n.length > 1 && doc.getTextWidth(n) > largeur) n = n.slice(0, -2) + '…';
        doc.text(n, x, y);
        const w = doc.getTextWidth(n + ' ');
        doc.setFont('helvetica', 'normal');
        let p = prenom ?? '';
        while (p.length > 1 && w + doc.getTextWidth(p) > largeur) p = p.slice(0, -2) + '…';
        if (w < largeur) doc.text(p, x + w, y);
      },
      didDrawPage: () => {
        entete();
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        doc.setTextColor(80, 80, 80);
        doc.text('Usage professionnel interne', M, H - M + 2);
        const numero = `Page ${doc.getCurrentPageInfo().pageNumber} / ${totalPages}`;
        doc.text(numero, L - M, H - M + 2, { align: 'right' });
        doc.setTextColor(0, 0, 0);
      },
    });
  });
  doc.putTotalPages(totalPages);
  return doc.output('blob');
}

// ---------------------------------------------------------------------------
// Excel (.xlsx)
// ---------------------------------------------------------------------------

const COLONNES = [
  { header: 'Nom', key: 'nom', width: 22 },
  { header: 'Prénom', key: 'prenom', width: 18 },
  { header: 'Numéro de rue', key: 'numeroRue', width: 13 },
  { header: 'Rue', key: 'rue', width: 28 },
  { header: 'Adresse complète', key: 'adresse', width: 36 },
  { header: 'Panneau', key: 'panneau', width: 10 },
  { header: 'Colonne', key: 'colonne', width: 10 },
  { header: 'Logement', key: 'logement', width: 11 },
  { header: 'Date de dernière vérification', key: 'verifieLe', width: 16 },
];

/** Nom d'onglet Excel valide (31 caractères, caractères interdits, doublons). */
export function nomOnglet(base: string, pris: Set<string>): string {
  const propre = base.replace(/[[\]:*?/\\]/g, ' ').replace(/^'+|'+$/g, '').replace(/\s+/g, ' ').trim() || 'Adresse';
  let nom = propre.slice(0, 31);
  for (let i = 2; pris.has(nom.toLowerCase()); i++) {
    const suffixe = ` (${i})`;
    nom = propre.slice(0, 31 - suffixe.length) + suffixe;
  }
  pris.add(nom.toLowerCase());
  return nom;
}

export async function genererExcel(d: DonneesExport): Promise<Blob> {
  const { default: ExcelJS } = await import('exceljs');
  const classeur = new ExcelJS.Workbook();
  classeur.creator = 'Tri Courrier';
  classeur.created = d.genereLe;
  const pris = new Set<string>();

  const ajouterListe = (nom: string, lignes: LigneExport[]) => {
    const ws = classeur.addWorksheet(nomOnglet(nom, pris), { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = COLONNES.map((c) => ({ ...c }));
    for (const l of lignes) {
      ws.addRow({
        nom: l.nom,
        prenom: l.prenom,
        numeroRue: l.numeroRue,
        rue: l.rue,
        adresse: l.adresse,
        panneau: l.panneau,
        colonne: l.colonne,
        // Texte : les zéros initiaux sont conservés.
        logement: l.logement ?? '',
        verifieLe: l.verifieLe ? new Date(l.verifieLe) : null,
      });
    }
    styliser(ws, COLONNES.length, lignes.length);
    ws.getColumn('logement').numFmt = '@';
    ws.getColumn('verifieLe').numFmt = 'dd/mm/yyyy';
  };

  const toutes = d.adresses.flatMap((a) => a.lignes);
  if (d.perimetre === 'adresse' && d.adresses[0]) {
    ajouterListe(d.adresses[0].adresse.adresse, d.adresses[0].lignes);
  } else {
    ajouterListe('Liste complète', [...toutes].sort((x, y) => comparerNoms(x, y)));
    const ws = classeur.addWorksheet(nomOnglet('Synthèse', pris), { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = [
      { header: 'Adresse complète', key: 'adresse', width: 38 },
      { header: 'Destinataires', key: 'n', width: 14 },
      { header: 'Boîtes connues', key: 'b', width: 15 },
      { header: 'Boîtes vides', key: 'v', width: 13 },
      { header: 'Boîtes vérifiées', key: 'ok', width: 16 },
      { header: '% vérifié', key: 'pct', width: 11 },
      { header: 'Dernier contrôle complet', key: 'date', width: 22 },
    ];
    for (const a of d.adresses) {
      ws.addRow({
        adresse: a.adresse.adresse,
        n: a.lignes.length,
        b: a.nbBoites,
        v: a.nbBoitesVides,
        ok: a.nbBoitesVerifiees,
        pct: a.nbBoites > 0 ? a.nbBoitesVerifiees / a.nbBoites : 0,
        date: a.adresse.dernierControleComplet ? new Date(a.adresse.dernierControleComplet) : null,
      });
    }
    styliser(ws, 7, d.adresses.length);
    ws.getColumn('pct').numFmt = '0%';
    ws.getColumn('date').numFmt = 'dd/mm/yyyy';
    for (const a of d.adresses) ajouterListe(a.adresse.adresse, a.lignes);
  }
  const tampon = await classeur.xlsx.writeBuffer();
  return new Blob([tampon], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

function styliser(ws: import('exceljs').Worksheet, nbColonnes: number, nbLignes: number): void {
  const entete = ws.getRow(1);
  entete.font = { bold: true, color: { argb: 'FF000000' } };
  entete.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFD500' } };
  entete.alignment = { vertical: 'middle' };
  entete.height = 20;
  for (let r = 2; r <= nbLignes + 1; r++) {
    if (r % 2 === 1) {
      ws.getRow(r).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF4F4F4' } };
    }
  }
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, nbLignes + 1), column: nbColonnes } };
}
