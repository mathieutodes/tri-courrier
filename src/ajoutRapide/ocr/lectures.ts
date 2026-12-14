/**
 * Reconnaissance hybride — logique PURE (aucun moteur, aucune image) :
 * géométrie des étiquettes détectées, attribution aux colonnes, fusion des
 * lectures de plusieurs moteurs, suggestions issues des destinataires déjà
 * enregistrés à l'adresse.
 *
 * Principes : ne jamais inventer (on choisit uniquement entre des lectures
 * réellement produites, on ne remplace jamais un nom par un destinataire
 * connu), ne jamais trancher silencieusement (toute divergence est conservée
 * et montrée au facteur), ne jamais comparer naïvement les scores de moteurs
 * différents (ils ne sont pas sur la même échelle).
 */

export type Point = [number, number];
/** Quadrilatère d'une étiquette (4 sommets, en pixels de l'image analysée). */
export type Quad = Point[];

// ---------------------------------------------------------------------------
// Géométrie
// ---------------------------------------------------------------------------

/** Angle (degrés) du bord supérieur d'un quadrilatère, ramené à ±45°. */
export function angleQuad(q: Quad): number {
  const [a, b] = haut(q);
  let deg = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
  while (deg > 45) deg -= 90;
  while (deg < -45) deg += 90;
  return deg;
}

/** Les deux sommets du bord supérieur, de gauche à droite. */
function haut(q: Quad): [Point, Point] {
  const tries = [...q].sort((p, r) => p[1] - r[1]);
  const [p, r] = [tries[0], tries[1]];
  return p[0] <= r[0] ? [p, r] : [r, p];
}

export function centre(q: Quad): Point {
  return [q.reduce((s, p) => s + p[0], 0) / q.length, q.reduce((s, p) => s + p[1], 0) / q.length];
}

export function boite(q: Quad): { x0: number; y0: number; x1: number; y1: number } {
  const xs = q.map((p) => p[0]);
  const ys = q.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

function longueur(a: Point, b: Point): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

/** Hauteur approximative de la ligne de texte (pixels). */
export function hauteurQuad(q: Quad): number {
  const [a, b] = haut(q);
  const autres = q.filter((p) => p !== a && p !== b);
  if (autres.length < 2) return boite(q).y1 - boite(q).y0;
  const bas = [...autres].sort((p, r) => p[0] - r[0]);
  return (longueur(a, bas[0]) + longueur(b, bas[1])) / 2;
}

/**
 * Inclinaison dominante de la photo, d'après les lignes de texte
 * suffisamment allongées (médiane, robuste aux étiquettes de travers).
 * `null` : pas assez d'indices pour conclure.
 */
export function inclinaisonDominante(quads: Quad[]): number | null {
  const angles = quads
    .filter((q) => {
      const b = boite(q);
      return b.x1 - b.x0 > 2.5 * Math.max(1, hauteurQuad(q));
    })
    .map(angleQuad)
    .sort((a, b) => a - b);
  if (angles.length < 3) return null;
  return angles[Math.floor(angles.length / 2)];
}

function tourner([x, y]: Point, [cx, cy]: Point, deg: number): Point {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c];
}

export interface Attribution {
  /** Numéro de colonne (numérotation du panneau). */
  colonne: number;
  /** Étiquette nettement à l'intérieur d'une seule zone. */
  sure: boolean;
  /** Ordre physique de haut en bas (coordonnée verticale redressée). */
  y: number;
}

/**
 * Colonne d'une étiquette. `separateurs` : limites (fractions croissantes
 * de la largeur) placées par le facteur ; `colonnes[i]` : numéro de la
 * i-ème zone en partant de la gauche. Si la photo est inclinée
 * (`inclinaison` en degrés), les positions sont d'abord redressées autour du
 * centre de l'image. Une étiquette à cheval sur une limite n'est JAMAIS
 * attribuée arbitrairement : `sure` vaut false et le facteur confirme.
 */
export function attribuerColonne(
  q: Quad,
  dims: { largeur: number; hauteur: number },
  separateurs: number[],
  colonnes: number[],
  inclinaison = 0,
): Attribution {
  const c: Point = [dims.largeur / 2, dims.hauteur / 2];
  const redresse = inclinaison ? q.map((p) => tourner(p, c, -inclinaison)) : q;
  const b = boite(redresse);
  const x0 = b.x0 / dims.largeur;
  const x1 = b.x1 / dims.largeur;
  const bornes = [0, ...separateurs, 1];
  let meilleure = 0;
  let part = -1;
  for (let i = 0; i < bornes.length - 1; i++) {
    const p = Math.max(0, Math.min(x1, bornes[i + 1]) - Math.max(x0, bornes[i])) / Math.max(1e-6, x1 - x0);
    if (p > part) {
      part = p;
      meilleure = i;
    }
  }
  return { colonne: colonnes[meilleure] ?? meilleure + 1, sure: part >= 0.8, y: centre(redresse)[1] };
}

// ---------------------------------------------------------------------------
// Casse et accents
// ---------------------------------------------------------------------------

/** Lettres accentuées usuelles en français (et noms courants d'origine voisine). */
const ACCENTS_USUELS = new Set([...'àâäéèêëîïôöùûüÿçœæñãõ'].flatMap((c) => [c, c.toUpperCase()]));

/** Sans accents, en minuscules : comparaison « à l'œil ». */
export function replier(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
}

const estLettre = (c: string) => /\p{L}/u.test(c);
const estMaj = (c: string) => c !== c.toLowerCase() && c === c.toUpperCase();
const estMin = (c: string) => c !== c.toUpperCase() && c === c.toLowerCase();

/** Mot à casse régulière : TOUT EN MAJUSCULES, Capitalisé ou minuscules (par partie : Anne-Marie, D'ARTAGNAN). */
function casseReguliere(mot: string): boolean {
  return mot
    .split(/[-'’]/)
    .filter(Boolean)
    .every((p) => {
      const l = [...p].filter(estLettre);
      if (l.length === 0) return true;
      const reste = l.slice(1);
      return reste.every(estMaj) ? true : reste.every(estMin);
    });
}

/**
 * Casse irrégulière d'un moteur (« HugO », « ROUsSEL », « LUcie ») ramenée
 * à la forme dominante du mot. Aucune lettre n'est ajoutée ni retirée.
 * `modifie` : signalé au facteur.
 */
export function harmoniserCasse(texte: string): { texte: string; modifie: boolean } {
  let modifie = false;
  const sortie = texte
    .split(' ')
    .map((mot) => {
      if (casseReguliere(mot)) return mot;
      const parties = mot.split(/([-'’])/);
      return parties
        .map((p) => {
          const l = [...p];
          const lettres = l.filter(estLettre);
          if (lettres.length < 2) return p;
          const reste = lettres.slice(1);
          const maj = reste.filter(estMaj).length;
          const min = reste.filter(estMin).length;
          if (maj === 0 || min === 0) return p;
          modifie = true;
          // Majorité de majuscules : NOM ; sinon : Prénom.
          if (maj >= min) return p.toUpperCase();
          let premier = true;
          return l
            .map((c) => {
              if (!estLettre(c)) return c;
              const r = premier ? c.toUpperCase() : c.toLowerCase();
              premier = false;
              return r;
            })
            .join('');
        })
        .join('');
    })
    .join(' ');
  return { texte: sortie, modifie };
}

// ---------------------------------------------------------------------------
// Fusion des lectures de deux moteurs
// ---------------------------------------------------------------------------

export type Accord = 'seul' | 'concordant' | 'harmonise' | 'desaccord';

export interface Fusion {
  texte: string;
  accord: Accord;
  /** Lectures distinctes réellement produites (la retenue en premier). */
  propositions: string[];
}

const nfc = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim();

/**
 * Deux lectures d'une même étiquette : `principale` (moteur le plus fiable
 * lors des essais) et `seconde` (lecture complémentaire). Identiques :
 * concordance (jamais une garantie). Identiques aux accents et à la casse
 * près : chaque lettre est prise dans la lecture qui porte un accent usuel
 * en français, la casse régulière l'emporte ; les deux lectures restent
 * proposées. Différentes : désaccord, la lecture principale est présentée en
 * premier et l'autre reste au choix du facteur.
 */
export function fusionnerLectures(principale: string, seconde: string | null): Fusion {
  const p = nfc(principale);
  const s = seconde == null ? '' : nfc(seconde);
  if (!s || replier(s).replace(/[^\p{L}]/gu, '').length < 2) return { texte: p, accord: 'seul', propositions: [p] };
  if (!p) return { texte: s, accord: 'seul', propositions: [s] };
  if (p === s) return { texte: p, accord: 'concordant', propositions: [p] };
  const cp = [...p];
  const cs = [...s];
  if (cp.length === cs.length && replier(p) === replier(s)) {
    const lettres = cp.map((a, i) => {
      const b = cs[i];
      if (a === b) return a;
      const aAccent = ACCENTS_USUELS.has(a);
      const bAccent = ACCENTS_USUELS.has(b);
      const aBase = replier(a) === a.toLowerCase();
      const bBase = replier(b) === b.toLowerCase();
      // Accent usuel contre lettre nue ou accent inhabituel (ē) : l'accent usuel.
      if (replier(a) === replier(b)) {
        if (aAccent && !bAccent) return a;
        if (bAccent && !aAccent) return b;
        if (!aBase && bBase && !aAccent) return b;
      }
      return a;
    });
    // Casse : mot par mot, la forme régulière l'emporte.
    const fusion = lettres.join('');
    const motsF = fusion.split(' ');
    const motsS = s.split(' ');
    const texte = motsF
      .map((m, i) => {
        if (casseReguliere(m)) return m;
        const autre = motsS[i];
        if (autre && casseReguliere(autre) && replier(autre) === replier(m)) {
          // Lettres de la fusion, casse de l'autre lecture.
          return [...m].map((c, k) => (estMaj([...autre][k] ?? '') ? c.toUpperCase() : estMin([...autre][k] ?? '') ? c.toLowerCase() : c)).join('');
        }
        return m;
      })
      .join(' ');
    return { texte, accord: 'harmonise', propositions: [...new Set([texte, p, s])] };
  }
  return { texte: p, accord: 'desaccord', propositions: [p, s] };
}

// ---------------------------------------------------------------------------
// Ressemblance adaptée aux erreurs de lecture (OCR)
// ---------------------------------------------------------------------------

/** Confusions fréquentes d'un moteur de lecture (symétriques). */
const CONFUSIONS: [string, string][] = [
  ['0', 'o'],
  ['1', 'l'],
  ['1', 'i'],
  ['l', 'i'],
  ['5', 's'],
  ['8', 'b'],
  ['2', 'z'],
  ['6', 'g'],
  ['o', 'd'],
  ['o', 'q'],
  ['c', 'e'],
  ['u', 'v'],
  ['n', 'h'],
  ['b', 'h'],
  ['f', 't'],
];
const PAIRES = new Set(CONFUSIONS.flatMap(([a, b]) => [a + b, b + a]));
/** Une lettre lue comme deux (ou l'inverse). */
const MULTIPLES: [string, string][] = [
  ['m', 'rn'],
  ['d', 'cl'],
  ['w', 'vv'],
  ['u', 'ii'],
  ['n', 'ri'],
  ['m', 'nn'],
];

/** Forme comparée : sans accents, minuscules, sans espaces autour des traits d'union / apostrophes. */
export function formeComparee(s: string): string {
  return replier(s)
    .replace(/[’`]/g, "'")
    .replace(/\s*([-'])\s*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Distance d'édition pondérée : confusions fréquentes et accents coûtent
 * moins qu'une vraie différence ; espaces, traits d'union et apostrophes
 * presque rien.
 */
export function distanceOcr(a: string, b: string): number {
  const x = [...formeComparee(a)];
  const y = [...formeComparee(b)];
  const sep = (c: string) => c === ' ' || c === '-' || c === "'";
  const d: number[][] = Array.from({ length: x.length + 1 }, () => Array<number>(y.length + 1).fill(0));
  for (let i = 1; i <= x.length; i++) d[i][0] = d[i - 1][0] + (sep(x[i - 1]) ? 0.3 : 1);
  for (let j = 1; j <= y.length; j++) d[0][j] = d[0][j - 1] + (sep(y[j - 1]) ? 0.3 : 1);
  for (let i = 1; i <= x.length; i++) {
    for (let j = 1; j <= y.length; j++) {
      const a1 = x[i - 1];
      const b1 = y[j - 1];
      const sub = a1 === b1 ? 0 : PAIRES.has(a1 + b1) ? 0.4 : sep(a1) && sep(b1) ? 0.1 : 1;
      let v = Math.min(d[i - 1][j] + (sep(a1) ? 0.3 : 1), d[i][j - 1] + (sep(b1) ? 0.3 : 1), d[i - 1][j - 1] + sub);
      for (const [un, deux] of MULTIPLES) {
        if (i >= 1 && j >= 2 && a1 === un && y[j - 2] + b1 === deux) v = Math.min(v, d[i - 1][j - 2] + 0.5);
        if (j >= 1 && i >= 2 && b1 === un && x[i - 2] + a1 === deux) v = Math.min(v, d[i - 2][j - 1] + 0.5);
      }
      d[i][j] = v;
    }
  }
  return d[x.length][y.length];
}

/** Écart toléré pour proposer une correction (noms courts : très peu). */
function seuil(longueurNom: number): number {
  if (longueurNom <= 3) return 0.5;
  // Nom court : confusions de lecture seulement (FABRE n'est pas FAURE).
  if (longueurNom <= 5) return 0.8;
  // Deux vraies lettres différentes ne suffisent plus (AUBERT n'est pas
  // LAMBERT) ; les confusions de lecture (0/O, l/I, O/D : 0,4) passent.
  if (longueurNom <= 10) return 1.5;
  return 2;
}

export interface Existant {
  nom: string;
  prenom: string;
}

export interface Suggestion {
  nom: string;
  prenom: string;
  /** Destinataire enregistré dont la suggestion est tirée. */
  source: string;
}

/**
 * Correction proposée d'après les destinataires DÉJÀ ENREGISTRÉS à cette
 * adresse (et seulement eux). Jamais appliquée automatiquement ; un nouveau
 * destinataire au nom proche reste ajoutable tel quel. Le prénom n'est
 * proposé que s'il a été lu (jamais inventé) : seule sa graphie peut être
 * corrigée. `null` : rien de proche, ou nom déjà identique.
 */
export function suggererCorrection(nom: string, prenom: string, existants: Existant[]): Suggestion | null {
  const n = formeComparee(nom);
  if (!n) return null;
  let meilleure: { s: Suggestion; d: number } | null = null;
  for (const e of existants) {
    const en = formeComparee(e.nom);
    if (!en) continue;
    // Même écriture (seuls les espaces autour d'un trait d'union ou d'une
    // apostrophe diffèrent) : destinataire connu, pas une correction.
    if (memeEcriture(nom, e.nom) && (!prenom.trim() || !e.prenom.trim() || memeEcriture(prenom, e.prenom))) return null;
    // Lettres ajoutées ou perdues en nombre : autre nom (MARTINEZ n'est pas MARTIN).
    const lettres = (t: string) => t.replace(/[\s'-]/g, '').length;
    if (Math.abs(lettres(n) - lettres(en)) > 1) continue;
    const dn = distanceOcr(nom, e.nom);
    if (dn > seuil(Math.min(n.length, en.length))) continue;
    let prenomPropose = prenom;
    let dp = 0;
    if (prenom.trim() && e.prenom.trim()) {
      dp = distanceOcr(prenom, e.prenom);
      if (dp <= seuil(formeComparee(e.prenom).length)) prenomPropose = e.prenom;
      else dp = 0; // prénom différent : seul le nom est rapproché.
    }
    const nomPropose = dn === 0 && nfc(nom) === nfc(e.nom) ? nom : e.nom;
    if (nomPropose === nom && prenomPropose === prenom) continue;
    const d = dn + dp;
    if (!meilleure || d < meilleure.d) {
      meilleure = { s: { nom: nomPropose, prenom: prenomPropose, source: `${e.nom} ${e.prenom}`.trim() }, d };
    }
  }
  return meilleure?.s ?? null;
}

/** Écriture identique (casse et accents compris), espaces autour de « - » et « ' » mis à part. */
function memeEcriture(a: string, b: string): boolean {
  const f = (t: string) => nfc(t).replace(/[’`]/g, "'").replace(/\s*([-'])\s*/g, '$1').replace(/\s+/g, ' ').trim();
  return f(a) === f(b);
}

/** Nom lu identique (casse et accents compris) à un destinataire enregistré. */
export function estConnu(nom: string, prenom: string, existants: Existant[]): boolean {
  return existants.some((e) => memeEcriture(e.nom, nom) && memeEcriture(e.prenom, prenom));
}

/**
 * Seconde lecture assez vraisemblable pour être proposée au facteur :
 * caractères de nom uniquement et ressemblance raisonnable avec la lecture
 * principale. Sinon (« [more | »), elle est ignorée plutôt que d'afficher un
 * faux désaccord.
 */
export function lectureSecondairePlausible(seconde: string, principale: string): boolean {
  const t = seconde.trim();
  if (!t || !/^[\p{L}\s'’.\-/&]+$/u.test(t)) return false;
  const a = formeComparee(principale);
  if (!a) return true;
  return distanceOcr(t, principale) <= Math.max(1, 0.5 * Math.max(a.length, formeComparee(t).length));
}
