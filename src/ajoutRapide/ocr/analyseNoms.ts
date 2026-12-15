/**
 * Reconnaissance photographique — interprétation PURE des textes reconnus
 * (aucun accès à l'image, testable sans moteur OCR).
 *
 * Principes : ne rien inventer (on ne fait que découper / nettoyer le texte
 * lu), ne jamais supposer qu'un texte est un destinataire (les textes
 * manifestement étrangers sont ÉCARTÉS mais récupérables), signaler toute
 * incertitude (nom / prénom, plusieurs occupants, lecture peu sûre) au
 * lieu de trancher. Les scores du moteur ne sont qu'un indice.
 */

export interface Cadre {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface MotOcr {
  texte: string;
  /** Indice de confiance du moteur, de 0 à 100 (jamais une garantie). */
  confiance: number;
  cadre: Cadre;
}

export interface LigneOcr {
  texte: string;
  confiance: number;
  cadre: Cadre;
}

export interface Interpretation {
  texteBrut: string;
  nom: string;
  prenom: string;
  /** Résultat à vérifier en priorité (affiché en orange). */
  incertain: boolean;
  raisons: string[];
  /** Texte probablement étranger aux noms : non sélectionné, récupérable. */
  ecarte: boolean;
  motifEcart: string | null;
}

/** En dessous : lecture signalée « peu sûre ». */
export const SEUIL_CONFIANCE = 70;

// ---------------------------------------------------------------------------
// Regroupement des mots en lignes, dans l'ordre physique
// ---------------------------------------------------------------------------

const hauteur = (c: Cadre) => Math.max(1, c.y1 - c.y0);

function mediane(v: number[]): number {
  if (v.length === 0) return 0;
  const t = [...v].sort((a, b) => a - b);
  return t[Math.floor(t.length / 2)];
}

/**
 * Regroupe les mots en lignes (recouvrement vertical), de haut en bas puis
 * de gauche à droite. Deux mots très éloignés sur une même hauteur (deux
 * étiquettes côte à côte) forment deux lignes distinctes.
 */
export function grouperEnLignes(mots: MotOcr[]): LigneOcr[] {
  const utiles = mots.filter((m) => m.texte.trim() !== '');
  if (utiles.length === 0) return [];
  const h = mediane(utiles.map((m) => hauteur(m.cadre)));
  const tries = [...utiles].sort((a, b) => (a.cadre.y0 + a.cadre.y1) / 2 - (b.cadre.y0 + b.cadre.y1) / 2);
  const rangs: MotOcr[][] = [];
  for (const m of tries) {
    const centre = (m.cadre.y0 + m.cadre.y1) / 2;
    const rang = rangs.find((r) => {
      const y0 = Math.min(...r.map((x) => x.cadre.y0));
      const y1 = Math.max(...r.map((x) => x.cadre.y1));
      return centre >= y0 && centre <= y1 && Math.abs(centre - (y0 + y1) / 2) < h * 0.6;
    });
    if (rang) rang.push(m);
    else rangs.push([m]);
  }
  const lignes: LigneOcr[] = [];
  for (const r of rangs) {
    r.sort((a, b) => a.cadre.x0 - b.cadre.x0);
    let morceau: MotOcr[] = [];
    const fermer = () => {
      if (morceau.length === 0) return;
      lignes.push({
        texte: morceau.map((x) => x.texte.trim()).join(' '),
        confiance: Math.min(...morceau.map((x) => x.confiance)),
        cadre: {
          x0: Math.min(...morceau.map((x) => x.cadre.x0)),
          y0: Math.min(...morceau.map((x) => x.cadre.y0)),
          x1: Math.max(...morceau.map((x) => x.cadre.x1)),
          y1: Math.max(...morceau.map((x) => x.cadre.y1)),
        },
      });
      morceau = [];
    };
    for (const m of r) {
      const precedent = morceau[morceau.length - 1];
      if (precedent && m.cadre.x0 - precedent.cadre.x1 > h * 3) fermer();
      morceau.push(m);
    }
    fermer();
  }
  return lignes.sort((a, b) => a.cadre.y0 - b.cadre.y0 || a.cadre.x0 - b.cadre.x0);
}

// ---------------------------------------------------------------------------
// Interprétation d'une ligne
// ---------------------------------------------------------------------------

const LETTRE = /\p{L}/u;
const LETTRES = /\p{L}/gu;

/** Nettoyage de la lecture : apostrophes, espaces, signes parasites aux bords. */
export function nettoyerTexte(brut: string): string {
  return brut
    .normalize('NFC')
    .replace(/[’‘`´]/g, "'")
    .replace(/[‐‑‒–—]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[^\p{L}\d]+/u, '')
    .replace(/[^\p{L}\d.)]+$/u, '')
    .trim();
}

/** Mots qui ne désignent pas un destinataire (consignes, repères, mentions). */
const ETRANGERS = [
  /^(stop|pas de|non merci)\b.*pub/i,
  /\bpub(licit[ée]s?)?\b/i,
  /^(la )?poste\b/i,
  /^(bo[iî]te|bal|courrier|colis|lettres?|journaux|imprim[ée]s?)\b/i,
  /^(n[°o]|num[ée]ro|appt?\.?|apt\.?|[ée]tage|esc(alier)?\.?|b[aâ]t(iment)?\.?|porte|digicode|interphone|code)\b/i,
  /^(merci|svp|s'il vous pla[iî]t|attention|interdit|priv[ée])\b/i,
];

const CIVILITE = /^(?:(?:m\.?|mr\.?|mme\.?|mlle\.?|mmes?|monsieur|madame|mademoiselle|dr\.?|docteur)\s+)+(?:(?:et|&)\s+(?:m\.?|mr\.?|mme\.?|mlle\.?|monsieur|madame|mademoiselle)\s+)?/iu;

const ENTREPRISE = /\b(sarl|sas|sasu|sci|eurl|snc|sa|cabinet|soci[ée]t[ée]|ets|[ée]tablissements?|association|agence|entreprise|groupe|selarl|scp)\b/i;

/** Séparateurs possibles entre plusieurs occupants d'une même étiquette. */
const PLUSIEURS = /\s(?:et|&|\+|\/|ou)\s|\s-\s|,|;/i;

function estMajuscules(mot: string): boolean {
  const lettres = mot.match(LETTRES)?.join('') ?? '';
  return lettres.length > 0 && lettres === lettres.toLocaleUpperCase('fr') && lettres !== lettres.toLocaleLowerCase('fr');
}

/** « Jean », « Anne-Marie », « Marie-Ève » : chaque partie commence par une majuscule. */
function estCapitalise(mot: string): boolean {
  if ((mot.match(LETTRES)?.length ?? 0) < 2) return false;
  return mot.split(/[-']/).every((partie) => {
    const l = partie.match(LETTRES)?.join('') ?? '';
    return l.length > 0 && l[0] === l[0].toLocaleUpperCase('fr') && l[0] !== l[0].toLocaleLowerCase('fr') && l.slice(1) === l.slice(1).toLocaleLowerCase('fr');
  });
}

/** Initiale de prénom : « J. », « J.-P. ». */
const INITIALE = /^\p{Lu}\.(?:-\p{Lu}\.)?$/u;

export function interpreterLigne(brut: string, confiance = 100): Interpretation {
  const texteBrut = brut.trim();
  const base: Interpretation = { texteBrut, nom: '', prenom: '', incertain: false, raisons: [], ecarte: false, motifEcart: null };
  const texte = nettoyerTexte(brut);
  const lettres = texte.match(LETTRES)?.length ?? 0;
  const signes = texte.replace(/\s/g, '').length;

  const ecarter = (motif: string): Interpretation => ({ ...base, nom: texte, ecarte: true, motifEcart: motif });
  if (lettres < 2) return ecarter('Pas assez de lettres');
  if (lettres / Math.max(1, signes) < 0.6) return ecarter('Surtout des chiffres ou des symboles');
  if (ETRANGERS.some((r) => r.test(texte))) return ecarter('Mention sans destinataire');

  const raisons: string[] = [];
  const sansCivilite = texte.replace(CIVILITE, '').trim();
  const reste = sansCivilite === '' || !LETTRE.test(sansCivilite) ? texte : sansCivilite;
  if (confiance < SEUIL_CONFIANCE) raisons.push('Lecture peu sûre');
  if (/\d/.test(reste)) raisons.push('Chiffres dans le nom');
  if (/[^\p{L}\p{M}\d\s'.\-&/,;+()]/u.test(reste)) raisons.push('Caractères inhabituels');

  const resultat = (nom: string, prenom: string, extra: string[] = []): Interpretation => {
    const toutes = [...raisons, ...extra];
    return { ...base, nom, prenom, incertain: toutes.length > 0, raisons: toutes };
  };

  if (ENTREPRISE.test(reste)) return resultat(reste, '');
  if (PLUSIEURS.test(reste)) return resultat(reste, '', ['Plusieurs occupants possibles : texte conservé tel quel']);

  const mots = reste.split(' ').filter(Boolean);
  if (mots.length === 1) return resultat(mots[0], '', estMajuscules(mots[0]) || estCapitalise(mots[0]) ? [] : ['Nom à vérifier']);

  const types = mots.map((m) => (INITIALE.test(m) ? 'i' : estMajuscules(m) ? 'M' : estCapitalise(m) ? 'c' : '?'));
  const motif = types.join('');
  // NOM(S) en majuscules puis prénom(s) capitalisé(s) ou initiales : « DUPONT Jean », « LE GALL Anne-Marie ».
  let m = /^(M+)([ci]+)$/.exec(motif);
  if (m) return resultat(mots.slice(0, m[1].length).join(' '), mots.slice(m[1].length).join(' '));
  // Prénom(s) puis NOM(S) : « Jean DUPONT », « J. DUPONT ».
  m = /^([ci]+)(M+)$/.exec(motif);
  if (m) return resultat(mots.slice(m[1].length).join(' '), mots.slice(0, m[1].length).join(' '));
  // Tout en majuscules ou en minuscules : distinction impossible, rien n'est deviné.
  return resultat(reste, '', ['Distinction nom / prénom incertaine']);
}

// ---------------------------------------------------------------------------
// Doublons avec le brouillon (photographies qui se chevauchent)
// ---------------------------------------------------------------------------

export function cleTexte(nom: string, prenom: string): string {
  return `${nom} ${prenom}`
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Nom détecté, présenté au facteur pour vérification. */
export interface Candidat extends Interpretation {
  id: string;
  colonne: number;
  confiance: number;
  /** Retenu pour l'ajout (jamais d'ajout sans validation du facteur). */
  selectionne: boolean;
  /** Extrait de l'étiquette (vérification uniquement, jamais enregistré). */
  extrait: string | null;
  /** Doublon possible (photographies qui se chevauchent) : jamais fusionné automatiquement. */
  doublon: string | null;
  // --- Reconnaissance hybride (facultatif : absent pour la saisie à la main) ---
  /** Moteur ayant produit la lecture principale. */
  moteur?: 'paddle' | 'paddle-leger' | 'tesseract';
  /** Accord entre les lectures de plusieurs moteurs (jamais une garantie). */
  accord?: 'seul' | 'concordant' | 'harmonise' | 'desaccord';
  /** Lectures distinctes au choix du facteur (la retenue en premier). */
  propositions?: string[];
  /** Correction proposée d'après les destinataires déjà enregistrés à l'adresse. */
  suggestion?: { nom: string; prenom: string; source: string } | null;
  /** Nom identique à un destinataire déjà enregistré à l'adresse. */
  connu?: boolean;
  /** Étiquette à cheval sur une limite de colonne : colonne à confirmer. */
  colonneIncertaine?: boolean;
  /** Zone de texte détectée mais illisible. */
  illisible?: boolean;
  /** Position de l'étiquette dans l'image analysée (relecture d'une seule étiquette). */
  quad?: [number, number][];
  /** Centre vertical de l'étiquette (0 = haut, 1 = bas de l'image analysée, inclinaison corrigée). */
  yRelatif?: number;
}

/**
 * Photographies qui se chevauchent : un nom STRICTEMENT identique (casse,
 * accents et ponctuation ignorés) déjà présent dans le brouillon pour ce
 * panneau, ou déjà détecté sur cette photo, est signalé et désélectionné —
 * le facteur peut toujours le garder. Les noms seulement ressemblants ne
 * sont jamais rapprochés.
 */
export function marquerDoublons(candidats: Candidat[], existants: { nom: string; prenom: string; colonne: number }[]): Candidat[] {
  const deja = new Map(existants.map((e) => [cleTexte(e.nom, e.prenom), e.colonne]));
  const vus = new Set<string>();
  return candidats.map((c) => {
    if (c.ecarte) return c;
    const k = cleTexte(c.nom, c.prenom);
    if (deja.has(k)) return { ...c, selectionne: false, doublon: `Déjà dans le brouillon (colonne ${deja.get(k)})` };
    if (vus.has(k)) return { ...c, selectionne: false, doublon: 'Détecté deux fois sur cette photo' };
    vus.add(k);
    return c;
  });
}
