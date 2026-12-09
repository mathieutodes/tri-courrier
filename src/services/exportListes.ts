import type { Boite } from '../types/boite';
import type { Panneau } from '../types/person';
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
  panneau: Panneau | null;
  colonne: number | null;
  logement: string | null;
  /** « RFX » si le statut est activé (l'emplacement reste exporté). */
  rfx: 'RFX' | null;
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
          rfx: p.rfx === true ? ('RFX' as const) : null,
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
// PDF A4 portrait — « annuaire de travail » compact
// ---------------------------------------------------------------------------

const JAUNE: [number, number, number] = [255, 213, 0];
const MM_PAR_PT = 0.3528;

// Géométrie (mm) : marges compatibles avec les imprimantes courantes.
const PAGE_L = 210;
const PAGE_H = 297;
const MARGE = 8;
const ENTETE_H = 8;
const PIED_H = 6;
const ECART_COLONNES = 5;
const HAUT = MARGE + ENTETE_H;
const BAS = PAGE_H - MARGE - PIED_H;

// Typographie
const PT_LIGNE = 9.5;
const INTERLIGNE = PT_LIGNE * MM_PAR_PT * 1.22;
const MARGE_LIGNE = 0.45;
const LETTRE_H = 4.4;
const ADRESSE_H = 10.6; // titre + infos + intitulés
const ADRESSE_ESPACE = 2.2; // séparation avec l'adresse précédente
const SUITE_H = 7.4; // rappel de l'adresse en haut de colonne
const ESPACE_PRENOM = 1.3; // espace entre NOM et Prénom

/** Lettre de regroupement : É avec E, Ç avec C ; « # » si le nom ne commence pas par une lettre. */
export function lettreDe(nom: string): string {
  const sans = nom.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
  return /[A-Z]/.exec(sans)?.[0] ?? '#';
}

interface Champ {
  cle: 'panneau' | 'colonne' | 'logement' | 'rfx';
  intitule: string;
  largeur: number;
}

interface LignePdf {
  nom: string;
  prenom: string;
  valeurs: string[];
  /** Lignes de texte du nom (sans jamais tronquer). */
  lignesNom: { texte: string; gras: boolean }[];
  hauteur: number;
}

interface AdressePdf {
  a: AdresseExport;
  champs: Champ[];
  groupes: { lettre: string; lignes: LignePdf[] }[];
}

type Doc = import('jspdf').jsPDF;

function texteLargeur(doc: Doc, texte: string, gras: boolean, pt: number): number {
  doc.setFont('helvetica', gras ? 'bold' : 'normal');
  doc.setFontSize(pt);
  return doc.getTextWidth(texte);
}

/** Prépare une adresse pour une largeur de colonne : champs visibles, lignes de nom. */
function preparerAdresse(doc: Doc, a: AdresseExport, largeurColonne: number): { adresse: AdressePdf; replis: number } {
  const champs: Champ[] = (
    [
      ['panneau', 'P.'],
      ['colonne', 'C.'],
      ['logement', 'L.'],
      ['rfx', 'RFX'],
    ] as const
  )
    // Colonne masquée seulement si AUCUN destinataire de l'adresse n'a de valeur.
    .filter(([cle]) => a.lignes.some((l) => l[cle] !== null && l[cle] !== ''))
    .map(([cle, intitule]) => {
      const valeurs = a.lignes.map((l) => (l[cle] === null ? '' : String(l[cle])));
      const largeur = Math.max(texteLargeur(doc, intitule, true, 7), ...valeurs.map((v) => texteLargeur(doc, v, false, PT_LIGNE)));
      return { cle, intitule, largeur: largeur + 2.4 };
    });
  const largeurNom = largeurColonne - champs.reduce((n, c) => n + c.largeur, 0) - 1.5;
  let replis = 0;
  const groupes: AdressePdf['groupes'] = [];
  for (const l of a.lignes) {
    const nomComplet = l.prenom ? `${l.nom} ${l.prenom}` : l.nom;
    let lignesNom: LignePdf['lignesNom'];
    if (texteLargeur(doc, l.nom, true, PT_LIGNE) + (l.prenom ? ESPACE_PRENOM + texteLargeur(doc, l.prenom, false, PT_LIGNE) : 0) <= largeurNom) {
      lignesNom = [{ texte: nomComplet, gras: true }];
    } else {
      replis++;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(PT_LIGNE);
      const nom = (doc.splitTextToSize(l.nom, largeurNom) as string[]).map((texte) => ({ texte, gras: true }));
      doc.setFont('helvetica', 'normal');
      const prenom = l.prenom
        ? (doc.splitTextToSize(l.prenom, largeurNom) as string[]).map((texte) => ({ texte, gras: false }))
        : [];
      lignesNom = [...nom, ...prenom];
    }
    const ligne: LignePdf = {
      nom: l.nom,
      prenom: l.prenom,
      valeurs: champs.map((c) => (l[c.cle] === null ? '' : String(l[c.cle]))),
      lignesNom,
      hauteur: lignesNom.length * INTERLIGNE + 2 * MARGE_LIGNE,
    };
    const lettre = lettreDe(l.nom);
    const dernier = groupes.at(-1);
    if (dernier && dernier.lettre === lettre) dernier.lignes.push(ligne);
    else groupes.push({ lettre, lignes: [ligne] });
  }
  return { adresse: { a, champs, groupes }, replis };
}

interface Curseur {
  page: number;
  colonne: number;
  y: number;
}

/**
 * Mise en page en flux continu (ordre de lecture : colonne par colonne, de
 * haut en bas). Si `dessiner` est faux, ne fait que mesurer : renvoie le
 * nombre de pages.
 */
function composer(doc: Doc, adresses: AdressePdf[], nbColonnes: number, dessiner: boolean): number {
  const largeurColonne = (PAGE_L - 2 * MARGE - (nbColonnes - 1) * ECART_COLONNES) / nbColonnes;
  const c: Curseur = { page: 1, colonne: 0, y: HAUT };
  const x = () => MARGE + c.colonne * (largeurColonne + ECART_COLONNES);
  const nouvelleColonne = () => {
    c.colonne++;
    if (c.colonne >= nbColonnes) {
      c.colonne = 0;
      c.page++;
      if (dessiner) doc.addPage();
    }
    c.y = HAUT;
  };
  const enHaut = () => c.y === HAUT;

  const intitules = (adr: AdressePdf, y: number) => {
    if (!dessiner) return;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.setTextColor(90, 90, 90);
    let xd = x() + largeurColonne;
    for (let i = adr.champs.length - 1; i >= 0; i--) {
      const ch = adr.champs[i];
      xd -= ch.largeur;
      doc.text(ch.intitule, xd + ch.largeur / 2, y, { align: 'center' });
    }
    doc.setTextColor(0, 0, 0);
  };

  const titreAdresse = (adr: AdressePdf) => {
    if (!enHaut()) {
      if (dessiner) {
        doc.setDrawColor(200, 200, 200);
        doc.setLineWidth(0.2);
        doc.line(x(), c.y + 0.8, x() + largeurColonne, c.y + 0.8);
      }
      c.y += ADRESSE_ESPACE;
    }
    if (dessiner) {
      doc.setFillColor(...JAUNE);
      doc.rect(x(), c.y + 0.6, 1.2, 4.4, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      const lignes = doc.splitTextToSize(adr.a.adresse.adresse, largeurColonne - 3) as string[];
      doc.text(lignes[0] ?? '', x() + 2.6, c.y + 4.3);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      const infos = [
        `${adr.a.lignes.length} destinataire${adr.a.lignes.length > 1 ? 's' : ''}`,
        adr.a.adresse.dernierControleComplet ? `contrôle complet le ${dateFr(adr.a.adresse.dernierControleComplet)}` : null,
      ]
        .filter(Boolean)
        .join(' · ');
      doc.text(infos, x() + 2.6, c.y + 7.6);
    }
    intitules(adr, c.y + 10.2);
    c.y += ADRESSE_H;
  };

  const suiteAdresse = (adr: AdressePdf) => {
    if (dessiner) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      const lignes = doc.splitTextToSize(`${adr.a.adresse.adresse} (suite)`, largeurColonne) as string[];
      doc.text(lignes[0] ?? '', x(), c.y + 3.6);
    }
    intitules(adr, c.y + 6.9);
    c.y += SUITE_H;
  };

  const bandeau = (lettre: string, suite: boolean) => {
    if (dessiner) {
      doc.setFillColor(232, 232, 232);
      doc.rect(x(), c.y + 0.3, largeurColonne, LETTRE_H - 0.6, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.text(suite ? `${lettre} (suite)` : lettre, x() + 1.5, c.y + 3.2);
    }
    c.y += LETTRE_H;
  };

  const ligne = (adr: AdressePdf, l: LignePdf) => {
    if (dessiner) {
      doc.setFontSize(PT_LIGNE);
      l.lignesNom.forEach((t, i) => {
        const yl = c.y + MARGE_LIGNE + INTERLIGNE * (i + 0.78);
        if (i === 0 && l.lignesNom.length === 1 && l.prenom) {
          doc.setFont('helvetica', 'bold');
          doc.text(l.nom, x(), yl);
          const w = doc.getTextWidth(l.nom) + ESPACE_PRENOM;
          doc.setFont('helvetica', 'normal');
          doc.text(l.prenom, x() + w, yl);
        } else {
          doc.setFont('helvetica', t.gras ? 'bold' : 'normal');
          doc.text(t.texte, x(), yl);
        }
      });
      doc.setFont('helvetica', 'normal');
      let xd = x() + largeurColonne;
      for (let i = adr.champs.length - 1; i >= 0; i--) {
        const ch = adr.champs[i];
        xd -= ch.largeur;
        const v = l.valeurs[i];
        doc.text(v === '' ? '–' : v, xd + ch.largeur / 2, c.y + MARGE_LIGNE + INTERLIGNE * 0.78, { align: 'center' });
      }
    }
    c.y += l.hauteur;
  };

  for (const adr of adresses) {
    const premier = adr.groupes[0]?.lignes[0];
    if (!premier) continue;
    // Jamais un titre d'adresse seul en bas : il faut la place du titre, d'une lettre et d'une ligne.
    const besoin = (enHaut() ? 0 : ADRESSE_ESPACE) + ADRESSE_H + LETTRE_H + premier.hauteur;
    if (c.y + besoin > BAS) nouvelleColonne();
    titreAdresse(adr);
    for (const g of adr.groupes) {
      g.lignes.forEach((l, i) => {
        const besoinLigne = (i === 0 ? LETTRE_H : 0) + l.hauteur;
        if (c.y + besoinLigne > BAS) {
          nouvelleColonne();
          suiteAdresse(adr);
          if (i > 0) bandeau(g.lettre, true); // groupe continué : titre répété
        }
        if (i === 0) bandeau(g.lettre, false);
        ligne(adr, l);
      });
    }
  }
  return c.page;
}

export interface MiseEnPagePdf {
  colonnes: number;
  pages: number;
}

/** Choix automatique de la disposition : le moins de pages, sans dégrader la lisibilité. */
function choisirDisposition(doc: Doc, adresses: AdresseExport[]): { mise: MiseEnPagePdf; preparees: AdressePdf[] } {
  let meilleur: { mise: MiseEnPagePdf; preparees: AdressePdf[] } | null = null;
  const total = adresses.reduce((n, a) => n + a.lignes.length, 0) || 1;
  for (const colonnes of [1, 2, 3]) {
    const largeur = (PAGE_L - 2 * MARGE - (colonnes - 1) * ECART_COLONNES) / colonnes;
    const preparations = adresses.map((a) => preparerAdresse(doc, a, largeur));
    const replis = preparations.reduce((n, p) => n + p.replis, 0) / total;
    // Lisibilité : 2 colonnes si peu de noms passent à la ligne, 3 seulement s'il n'y en a presque aucun.
    if (colonnes === 2 && replis > 0.12) continue;
    if (colonnes === 3 && replis > 0.02) continue;
    const preparees = preparations.map((p) => p.adresse);
    const pages = composer(doc, preparees, colonnes, false);
    if (!meilleur || pages < meilleur.mise.pages) meilleur = { mise: { colonnes, pages }, preparees };
  }
  return meilleur as { mise: MiseEnPagePdf; preparees: AdressePdf[] };
}

/** Dernière disposition choisie (vérifications). */
export let derniereMiseEnPage: MiseEnPagePdf | null = null;

export async function genererPdf(d: DonneesExport): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const { mise, preparees } = choisirDisposition(doc, d.adresses.filter((a) => a.lignes.length > 0));
  derniereMiseEnPage = mise;
  composer(doc, preparees, mise.colonnes, true);
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    // En-tête général compact
    doc.setFillColor(...JAUNE);
    doc.rect(MARGE, MARGE, 2.2, 4.6, 'F');
    doc.setTextColor(0, 0, 0);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text('TRI COURRIER', MARGE + 3.8, MARGE + 3.7);
    const wTitre = doc.getTextWidth('TRI COURRIER  ');
    doc.setFont('helvetica', 'normal');
    doc.text(d.tournee, MARGE + 3.8 + wTitre, MARGE + 3.7);
    doc.setFontSize(7.5);
    doc.text(`Généré le ${dateFr(d.genereLe)}`, PAGE_L - MARGE, MARGE + 3.7, { align: 'right' });
    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(0.3);
    doc.line(MARGE, MARGE + 6, PAGE_L - MARGE, MARGE + 6);
    // Pied de page discret
    doc.setFontSize(7);
    doc.setTextColor(80, 80, 80);
    doc.text('P. Panneau · C. Colonne · L. Logement · RFX — Usage professionnel interne', MARGE, PAGE_H - MARGE + 1);
    doc.text(`Page ${p} / ${pages}`, PAGE_L - MARGE, PAGE_H - MARGE + 1, { align: 'right' });
    doc.setTextColor(0, 0, 0);
  }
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
  { header: 'RFX', key: 'rfx', width: 7 },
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
        rfx: l.rfx ?? '',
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
