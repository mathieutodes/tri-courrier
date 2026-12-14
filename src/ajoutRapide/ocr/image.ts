import type { Cadre } from './analyseNoms';

/**
 * Traitements LOCAUX de la photographie (canvas du navigateur) : rien ne
 * quitte le téléphone, rien n'est enregistré. Les canvas sont libérés
 * explicitement (`liberer`) dès qu'ils ne servent plus : la mémoire des
 * iPhone est limitée.
 */

/** Plus grand côté conservé : assez pour de très petits caractères, sans saturer la mémoire. */
export const COTE_MAX = 3200;
/** Plafond de pixels d'une zone envoyée au moteur (agrandissement compris). */
const PIXELS_MAX_ZONE = 9_000_000;

export interface Recadrage {
  /** Fractions (0 à 1) de l'image orientée. */
  x: number;
  y: number;
  l: number;
  h: number;
}

export interface Reglages {
  /** Quarts de tour dans le sens horaire. */
  quarts: 0 | 1 | 2 | 3;
  /** Inclinaison fine, en degrés (-15 à 15). */
  inclinaison: number;
  recadrage: Recadrage;
  /** Prétraitement (niveaux de gris, contraste automatique, netteté). Désactivé : image originale. */
  ameliorer: boolean;
  /** -50 à 50. */
  contraste: number;
  /** -50 à 50. */
  luminosite: number;
  nettete: boolean;
}

export const REGLAGES_INITIAUX: Reglages = {
  quarts: 0,
  inclinaison: 0,
  recadrage: { x: 0, y: 0, l: 1, h: 1 },
  ameliorer: true,
  contraste: 0,
  luminosite: 0,
  nettete: true,
};

function creerCanvas(l: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(l));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function contexte(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Traitement d’image indisponible sur cet appareil.');
  return ctx;
}

/** Rend la mémoire des canvas (taille réduite à zéro). */
export function liberer(...canvas: (HTMLCanvasElement | null | undefined)[]): void {
  for (const c of canvas) {
    if (!c) continue;
    c.width = 0;
    c.height = 0;
  }
}

/**
 * Photographie -> canvas. L'orientation enregistrée par l'appareil photo
 * (EXIF) est appliquée par le navigateur au décodage. Réduite seulement si
 * elle dépasse `COTE_MAX`.
 */
export async function chargerPhoto(fichier: Blob): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(fichier);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const echelle = Math.min(1, COTE_MAX / Math.max(img.naturalWidth, img.naturalHeight));
    const c = creerCanvas(img.naturalWidth * echelle, img.naturalHeight * echelle);
    const ctx = contexte(c);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, c.width, c.height);
    img.src = '';
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Image tournée (quarts de tour + inclinaison fine), fond neutre autour. */
export function orienter(source: HTMLCanvasElement, quarts: number, inclinaison: number, echelle = 1): HTMLCanvasElement {
  const angle = ((quarts * 90 + inclinaison) * Math.PI) / 180;
  const l = source.width * echelle;
  const h = source.height * echelle;
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  const c = creerCanvas(l * cos + h * sin, l * sin + h * cos);
  const ctx = contexte(c);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate(angle);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, -l / 2, -h / 2, l, h);
  return c;
}

export function recadrer(source: HTMLCanvasElement, r: Recadrage): HTMLCanvasElement {
  const x = Math.round(r.x * source.width);
  const y = Math.round(r.y * source.height);
  const c = creerCanvas(r.l * source.width, r.h * source.height);
  contexte(c).drawImage(source, x, y, c.width, c.height, 0, 0, c.width, c.height);
  return c;
}

/**
 * Amélioration locale : niveaux de gris, étirement automatique du contraste
 * (percentiles 1 % - 99 %), contraste et luminosité choisis, netteté
 * (masque flou 3 × 3). Modifie `c` sur place.
 */
export function ameliorer(c: HTMLCanvasElement, r: Pick<Reglages, 'contraste' | 'luminosite' | 'nettete'>): void {
  const ctx = contexte(c);
  const image = ctx.getImageData(0, 0, c.width, c.height);
  const d = image.data;
  const n = c.width * c.height;
  const gris = new Uint8ClampedArray(n);
  const histogramme = new Uint32Array(256);
  for (let i = 0; i < n; i++) {
    const v = (d[i * 4] * 299 + d[i * 4 + 1] * 587 + d[i * 4 + 2] * 114) / 1000;
    gris[i] = v;
    histogramme[gris[i]]++;
  }
  const percentile = (p: number) => {
    let cumul = 0;
    for (let v = 0; v < 256; v++) {
      cumul += histogramme[v];
      if (cumul >= n * p) return v;
    }
    return 255;
  };
  const bas = percentile(0.01);
  const haut = Math.max(bas + 1, percentile(0.99));
  const gain = (255 / (haut - bas)) * (1 + r.contraste / 50);
  const decalage = r.luminosite * 2.55;
  const table = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) table[v] = (v - bas) * gain - (r.contraste / 100) * 127 + decalage;
  for (let i = 0; i < n; i++) gris[i] = table[gris[i]];
  let sortie = gris;
  if (r.nettete && c.width > 2 && c.height > 2) {
    sortie = new Uint8ClampedArray(n);
    const l = c.width;
    for (let y = 0; y < c.height; y++) {
      for (let x = 0; x < l; x++) {
        const i = y * l + x;
        if (x === 0 || y === 0 || x === l - 1 || y === c.height - 1) {
          sortie[i] = gris[i];
          continue;
        }
        // Masque flou modéré : pixel + (pixel - moyenne de ses 4 voisins).
        sortie[i] = 2 * gris[i] - (gris[i - 1] + gris[i + 1] + gris[i - l] + gris[i + l]) / 4;
      }
    }
  }
  for (let i = 0; i < n; i++) {
    d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = sortie[i];
    d[i * 4 + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
}

/** Image prête pour l'analyse (orientée, recadrée, éventuellement améliorée). */
export function preparer(photo: HTMLCanvasElement, r: Reglages): HTMLCanvasElement {
  const oriente = orienter(photo, r.quarts, r.inclinaison);
  const c = recadrer(oriente, r.recadrage);
  liberer(oriente);
  if (r.ameliorer) ameliorer(c, r);
  return c;
}

/**
 * Découpe en zones de colonnes. `separateurs` : positions (fractions 0 à 1,
 * croissantes) des limites entre colonnes ; largeurs libres. AUCUNE
 * marge : un liseré de la colonne voisine faisait échouer la segmentation
 * du moteur (colonnes entières sans résultat lors des essais).
 */
export function decouperZones(image: HTMLCanvasElement, separateurs: number[]): { canvas: HTMLCanvasElement; x0: number }[] {
  const bornes = [0, ...separateurs, 1];
  const zones: { canvas: HTMLCanvasElement; x0: number }[] = [];
  for (let i = 0; i < bornes.length - 1; i++) {
    const x0 = Math.max(0, Math.round(bornes[i] * image.width));
    const x1 = Math.min(image.width, Math.round(bornes[i + 1] * image.width));
    const c = creerCanvas(x1 - x0, image.height);
    contexte(c).drawImage(image, x0, 0, c.width, c.height, 0, 0, c.width, c.height);
    zones.push({ canvas: c, x0 });
  }
  return zones;
}

/**
 * Zone très étroite (photo de faible résolution, petits caractères)
 * agrandie ×2 : nettement meilleure reconnaissance lors des essais sur
 * panneaux fictifs. Au-delà de 500 px, l'agrandissement DÉGRADAIT au
 * contraire la lecture (caractères trop grands pour le modèle).
 */
export const LARGEUR_AGRANDISSEMENT = 500;

export function agrandirSiUtile(zone: HTMLCanvasElement): { canvas: HTMLCanvasElement; echelle: number } {
  const echelle = zone.width < LARGEUR_AGRANDISSEMENT && zone.width * zone.height * 4 <= PIXELS_MAX_ZONE ? 2 : 1;
  if (echelle === 1) return { canvas: zone, echelle };
  const c = creerCanvas(zone.width * echelle, zone.height * echelle);
  const ctx = contexte(c);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(zone, 0, 0, c.width, c.height);
  return { canvas: c, echelle };
}

/** Petit extrait de l'étiquette (vérification uniquement, jamais enregistré). */
export function extrait(zone: HTMLCanvasElement, cadre: Cadre): string {
  const pad = Math.round((cadre.y1 - cadre.y0) * 0.35);
  const x0 = Math.max(0, cadre.x0 - pad);
  const y0 = Math.max(0, cadre.y0 - pad);
  const x1 = Math.min(zone.width, cadre.x1 + pad);
  const y1 = Math.min(zone.height, cadre.y1 + pad);
  const echelle = Math.min(1, 56 / Math.max(1, y1 - y0), 420 / Math.max(1, x1 - x0));
  const c = creerCanvas((x1 - x0) * echelle, (y1 - y0) * echelle);
  contexte(c).drawImage(zone, x0, y0, x1 - x0, y1 - y0, 0, 0, c.width, c.height);
  const url = c.toDataURL('image/jpeg', 0.75);
  liberer(c);
  return url;
}

/** Aperçu réduit pour l'écran (jamais la photo entière en mémoire d'affichage). */
export function apercu(source: HTMLCanvasElement, largeurMax = 1100): HTMLCanvasElement {
  const echelle = Math.min(1, largeurMax / source.width);
  const c = creerCanvas(source.width * echelle, source.height * echelle);
  const ctx = contexte(c);
  ctx.imageSmoothingQuality = 'medium';
  ctx.drawImage(source, 0, 0, c.width, c.height);
  return c;
}

// ---------------------------------------------------------------------------
// Reconnaissance avancée (PaddleOCR) : image en couleurs, lignes redressées,
// qualité de la photo
// ---------------------------------------------------------------------------

/**
 * Image pour le moteur neuronal : orientée et recadrée, couleurs
 * conservées (le modèle est entraîné sur des photos en couleurs). Seuls les
 * réglages MANUELS de contraste et de luminosité sont appliqués.
 */
export function preparerCouleurs(photo: HTMLCanvasElement, r: Reglages): HTMLCanvasElement {
  const oriente = orienter(photo, r.quarts, r.inclinaison);
  const c = recadrer(oriente, r.recadrage);
  liberer(oriente);
  if (r.ameliorer && (r.contraste !== 0 || r.luminosite !== 0)) {
    const ctx = contexte(c);
    const image = ctx.getImageData(0, 0, c.width, c.height);
    const d = image.data;
    const gain = 1 + r.contraste / 50;
    const decalage = r.luminosite * 2.55;
    for (let i = 0; i < d.length; i += 4) {
      for (let k = 0; k < 3; k++) d[i + k] = (d[i + k] - 128) * gain + 128 + decalage;
    }
    ctx.putImageData(image, 0, 0);
  }
  return c;
}

export interface Qualite {
  /** Luminosité moyenne (0 à 255). */
  luminosite: number;
  /** Écart-type des niveaux de gris (contraste global). */
  contraste: number;
  /** Netteté : variance du laplacien sur une version réduite (faible = flou). */
  nettete: number;
  /** Part des pixels saturés (reflets). */
  reflets: number;
}

/** Mesures simples de la photo, pour choisir les traitements utiles (aucun n'est systématique). */
export function qualiteImage(source: HTMLCanvasElement): Qualite {
  const echelle = Math.min(1, 800 / Math.max(source.width, source.height));
  const c = creerCanvas(source.width * echelle, source.height * echelle);
  const ctx = contexte(c);
  ctx.drawImage(source, 0, 0, c.width, c.height);
  const l = c.width || 1;
  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  liberer(c);
  const n = d.length / 4;
  const g = new Float32Array(n);
  let somme = 0;
  let satures = 0;
  for (let i = 0; i < n; i++) {
    const v = (d[i * 4] * 299 + d[i * 4 + 1] * 587 + d[i * 4 + 2] * 114) / 1000;
    g[i] = v;
    somme += v;
    if (d[i * 4] >= 250 && d[i * 4 + 1] >= 250 && d[i * 4 + 2] >= 250) satures++;
  }
  const moyenne = somme / Math.max(1, n);
  let variance = 0;
  for (let i = 0; i < n; i++) variance += (g[i] - moyenne) ** 2;
  let lap = 0;
  let lap2 = 0;
  let m = 0;
  const h = n / l;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < l - 1; x++) {
      const i = y * l + x;
      const v = g[i - 1] + g[i + 1] + g[i - l] + g[i + l] - 4 * g[i];
      lap += v;
      lap2 += v * v;
      m++;
    }
  }
  const mLap = lap / Math.max(1, m);
  return {
    luminosite: moyenne,
    contraste: Math.sqrt(variance / Math.max(1, n)),
    nettete: lap2 / Math.max(1, m) - mLap * mLap,
    reflets: satures / Math.max(1, n),
  };
}

type Pt = [number, number];

/** Sommets d'un quadrilatère dans l'ordre haut-gauche, haut-droite, bas-droite, bas-gauche. */
export function ordonnerSommets(q: Pt[]): [Pt, Pt, Pt, Pt] {
  const parY = [...q].sort((a, b) => a[1] - b[1]);
  const [h1, h2] = parY.slice(0, 2).sort((a, b) => a[0] - b[0]);
  const [b1, b2] = parY.slice(2, 4).sort((a, b) => a[0] - b[0]);
  return [h1, h2, b2, b1];
}

/**
 * Ligne d'étiquette redressée (inclinaison locale corrigée) : transformation
 * affine du quadrilatère détecté vers un rectangle de `hauteur` pixels, avec
 * une marge blanche. Aucun détail n'est inventé : simple rééchantillonnage.
 */
export function extraireLigne(image: HTMLCanvasElement, quad: Pt[], hauteur = 64, marge = 0.25): HTMLCanvasElement {
  const [hg, hd, , bg] = ordonnerSommets(quad);
  const ux: Pt = [hd[0] - hg[0], hd[1] - hg[1]];
  const uy: Pt = [bg[0] - hg[0], bg[1] - hg[1]];
  const lSrc = Math.hypot(...ux) || 1;
  const hSrc = Math.hypot(...uy) || 1;
  const echelle = hauteur / hSrc;
  const m = Math.round(hauteur * marge);
  const c = creerCanvas(lSrc * echelle + 2 * m, hauteur + 2 * m);
  const ctx = contexte(c);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, c.width, c.height);
  // Repère source -> destination : hg -> (m, m), hd -> (m + lSrc·e, m), bg -> (m, m + hauteur).
  const ax = ux[0] / lSrc;
  const ay = ux[1] / lSrc;
  const bx = uy[0] / hSrc;
  const by = uy[1] / hSrc;
  const det = ax * by - ay * bx || 1;
  // Inverse de [[ax, bx], [ay, by]] multiplié par l'échelle.
  const a = (by / det) * echelle;
  const b = (-ay / det) * echelle;
  const cc = (-bx / det) * echelle;
  const d = (ax / det) * echelle;
  ctx.setTransform(a, b, cc, d, m - (a * hg[0] + cc * hg[1]), m - (b * hg[0] + d * hg[1]));
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return c;
}

/** Pixels d'un canvas (transférables vers un Worker, sans copie supplémentaire). */
export function pixels(c: HTMLCanvasElement): ImageData {
  return contexte(c).getImageData(0, 0, c.width, c.height);
}

/**
 * Contraste local adaptatif (CLAHE : égalisation d'histogramme par tuiles,
 * écrêtée pour ne pas amplifier le bruit, interpolée entre tuiles). Agit
 * sur la luminance et conserve les teintes. Aucun détail n'est inventé :
 * les niveaux existants sont seulement redistribués. Modifie `c` sur place
 * et le renvoie.
 */
export function contrasteLocal(c: HTMLCanvasElement, tuiles = 8, ecretage = 2.5): HTMLCanvasElement {
  const ctx = contexte(c);
  const image = ctx.getImageData(0, 0, c.width, c.height);
  const d = image.data;
  const l = c.width;
  const h = c.height;
  const n = l * h;
  const lum = new Uint8Array(n);
  for (let i = 0; i < n; i++) lum[i] = (d[i * 4] * 299 + d[i * 4 + 1] * 587 + d[i * 4 + 2] * 114) / 1000;
  const tx = Math.max(1, Math.min(tuiles, Math.floor(l / 16)));
  const ty = Math.max(1, Math.min(tuiles, Math.floor(h / 16)));
  const lt = l / tx;
  const ht = h / ty;
  // Table de correspondance de chaque tuile.
  const tables: Uint8Array[] = [];
  for (let j = 0; j < ty; j++) {
    for (let i = 0; i < tx; i++) {
      const histo = new Uint32Array(256);
      const x0 = Math.floor(i * lt);
      const x1 = Math.floor((i + 1) * lt);
      const y0 = Math.floor(j * ht);
      const y1 = Math.floor((j + 1) * ht);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) histo[lum[y * l + x]]++;
      const total = Math.max(1, (x1 - x0) * (y1 - y0));
      const limite = Math.max(1, Math.floor((ecretage * total) / 256));
      let excedent = 0;
      for (let v = 0; v < 256; v++) {
        if (histo[v] > limite) {
          excedent += histo[v] - limite;
          histo[v] = limite;
        }
      }
      const ajout = excedent / 256;
      const table = new Uint8Array(256);
      let cumul = 0;
      for (let v = 0; v < 256; v++) {
        cumul += histo[v] + ajout;
        table[v] = Math.min(255, Math.round((cumul / total) * 255));
      }
      tables.push(table);
    }
  }
  for (let y = 0; y < h; y++) {
    const fy = Math.min(ty - 1, Math.max(0, y / ht - 0.5));
    const j0 = Math.floor(fy);
    const j1 = Math.min(ty - 1, j0 + 1);
    const ay = fy - j0;
    for (let x = 0; x < l; x++) {
      const fx = Math.min(tx - 1, Math.max(0, x / lt - 0.5));
      const i0 = Math.floor(fx);
      const i1 = Math.min(tx - 1, i0 + 1);
      const ax = fx - i0;
      const k = y * l + x;
      const v = lum[k];
      const nv =
        (tables[j0 * tx + i0][v] * (1 - ax) + tables[j0 * tx + i1][v] * ax) * (1 - ay) +
        (tables[j1 * tx + i0][v] * (1 - ax) + tables[j1 * tx + i1][v] * ax) * ay;
      const f = nv / Math.max(1, v);
      for (let q = 0; q < 3; q++) d[k * 4 + q] = Math.min(255, d[k * 4 + q] * f);
    }
  }
  ctx.putImageData(image, 0, 0);
  return c;
}
