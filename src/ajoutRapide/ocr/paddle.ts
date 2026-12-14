import { AnalyseAnnulee, CACHE_OCR } from './moteur';
import type { ReponsePaddle, RequetePaddle } from './paddle.worker';
import urlWorker from './paddle.worker.ts?worker&url';

/**
 * Reconnaissance AVANCÉE : PaddleOCR.js (modèles PP-OCRv6, ONNX Runtime en
 * WebAssembly) dans un Web Worker. Tout est HÉBERGÉ PAR TRI COURRIER
 * (`ocr/paddle/<version>/`, voir vite.config.ts) : aucun CDN, aucune API,
 * aucun envoi de photo. Téléchargé une seule fois, à la demande du facteur
 * (taille affichée), puis gardé dans le cache « tri-courrier-ocr » pour
 * fonctionner hors connexion.
 *
 * Choix des modèles (mesures sur panneaux fictifs, voir le compte rendu) :
 * détection PP-OCRv6_tiny_det (aussi précise que la « small », 5 fois plus
 * légère), reconnaissance PP-OCRv6_small_rec ; PP-OCRv6_tiny_rec seulement en
 * repli (téléphone modeste ou échec du modèle principal).
 */

const BASE = `${import.meta.env.BASE_URL}ocr/paddle/${__VERSION_PADDLE__}/`;
const absolue = (chemin: string) => new URL(chemin, window.location.href).href;

export type ModeleLecture = 'small' | 'tiny';

const FICHIERS = {
  wasm: 'ort-wasm-simd-threaded.wasm',
  det: 'PP-OCRv6_tiny_det.tar',
  small: 'PP-OCRv6_small_rec.tar',
  tiny: 'PP-OCRv6_tiny_rec.tar',
} as const;

/** Fichiers nécessaires pour un modèle de lecture donné (Worker compris). */
export function ressourcesPaddle(modele: ModeleLecture): string[] {
  return [absolue(urlWorker), absolue(BASE + FICHIERS.wasm), absolue(BASE + FICHIERS.det), absolue(BASE + FICHIERS[modele])];
}

interface Manifeste {
  /** Taille (octets) de chaque fichier, par nom. */
  tailles: Record<string, number>;
}

let manifeste: Promise<Manifeste | null> | null = null;
function lireManifeste(): Promise<Manifeste | null> {
  manifeste ??= (async () => {
    try {
      const url = absolue(`${BASE}manifeste.json`);
      const cache = typeof caches === 'undefined' ? null : await caches.open(CACHE_OCR);
      const enCache = await cache?.match(url);
      const r = enCache ?? (await fetch(url, { cache: 'no-cache' }));
      if (!r.ok) return null;
      if (!enCache && cache) await cache.put(url, r.clone());
      return (await r.json()) as Manifeste;
    } catch {
      return null;
    }
  })();
  return manifeste;
}

/** Taille RÉELLE (octets) du téléchargement initial de la reconnaissance avancée, ou null si inconnue. */
export async function tailleTelechargement(modele: ModeleLecture = 'small'): Promise<number | null> {
  const m = await lireManifeste();
  if (!m) return null;
  const noms = [FICHIERS.wasm, FICHIERS.det, FICHIERS[modele], 'worker'];
  return noms.reduce((s, n) => s + (m.tailles[n] ?? 0), 0);
}

export async function paddleDisponible(modele: ModeleLecture): Promise<boolean> {
  if (typeof caches === 'undefined') return false;
  try {
    const cache = await caches.open(CACHE_OCR);
    const tailles = (await lireManifeste())?.tailles ?? {};
    const complets = await Promise.all(
      ressourcesPaddle(modele).map(async (u) => {
        const r = await cache.match(u);
        if (!r) return false;
        const prevue = u === absolue(urlWorker) ? tailles.worker : tailles[u.split('/').pop() ?? ''];
        // Taille vérifiée (fichier sur disque, non relu) : un fichier abîmé sera retéléchargé.
        return !prevue || (await r.blob()).size === prevue;
      }),
    );
    return complets.every(Boolean);
  } catch {
    return false;
  }
}

/**
 * Téléchargement (depuis Tri Courrier uniquement), octet par octet pour une
 * progression exacte, puis mise en cache sur le téléphone.
 */
export async function telechargerPaddle(modele: ModeleLecture, onProgres?: (fait: number, total: number | null) => void): Promise<void> {
  const liste = ressourcesPaddle(modele);
  const cache = typeof caches === 'undefined' ? null : await caches.open(CACHE_OCR);
  const total = await tailleTelechargement(modele);
  const tailles = (await lireManifeste())?.tailles ?? {};
  // Taille attendue de chaque fichier (manifeste du build) : un fichier
  // tronqué ou abîmé n'est jamais gardé sur le téléphone.
  const attendue = (url: string): number | undefined => (url === absolue(urlWorker) ? tailles.worker : tailles[url.split('/').pop() ?? '']) || undefined;
  let fait = 0;
  for (const url of liste) {
    const deja = await cache?.match(url);
    if (deja) {
      const taille = (await deja.clone().arrayBuffer()).byteLength;
      if (attendue(url) === undefined || taille === attendue(url)) {
        fait += taille;
        onProgres?.(fait, total);
        continue;
      }
      await cache?.delete(url);
    }
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok || !r.body) throw new Error(`Ressource indisponible (${r.status}).`);
    const morceaux: Uint8Array[] = [];
    const lecteur = r.body.getReader();
    for (;;) {
      const { done, value } = await lecteur.read();
      if (done) break;
      morceaux.push(value);
      fait += value.byteLength;
      onProgres?.(fait, total);
    }
    const corps = new Blob(morceaux as BlobPart[], { type: r.headers.get('content-type') ?? 'application/octet-stream' });
    const prevue = attendue(url);
    if (prevue !== undefined && corps.size !== prevue) {
      await cache?.delete(url);
      throw new Error('Téléchargement incomplet : réessayez avec une meilleure connexion.');
    }
    if (cache) {
      await cache.put(
        url,
        new Response(corps, { status: 200, headers: { 'content-type': corps.type, 'content-length': String(corps.size) } }),
      );
    }
  }
  if (cache) await purgerAnciennesVersions(cache);
}

/**
 * Fichiers de reconnaissance avancée d'une version précédente (ancien Worker,
 * anciens modèles) retirés du téléphone après une mise à jour.
 */
async function purgerAnciennesVersions(cache: Cache): Promise<void> {
  const actuels = new Set([absolue(urlWorker), ...[...Object.values(FICHIERS), 'manifeste.json'].map((f) => absolue(BASE + f))]);
  for (const requete of await cache.keys()) {
    if (new URL(requete.url).pathname.includes('/ocr/paddle/') && !actuels.has(requete.url)) await cache.delete(requete);
  }
}

/** Téléphone modeste : modèle de lecture léger d'emblée (mémoire). */
export function telephoneModeste(): boolean {
  const n = navigator as Navigator & { deviceMemory?: number };
  return (n.deviceMemory !== undefined && n.deviceMemory < 4) || (navigator.hardwareConcurrency ?? 4) <= 2;
}

/** Requête sans identifiant (distributif sur l'union). */
type SansId<T> = T extends unknown ? Omit<T, 'id'> : never;

export interface LigneDetectee {
  quad: [number, number][];
  texte: string;
  /** Indice du modèle (0 à 1) : propre à ce moteur, jamais une garantie. */
  score: number;
}

/**
 * Session : UN Worker, arrêté par `fermer()` (mémoire rendue) ou
 * `annuler()` (interruption immédiate, même au milieu d'un calcul).
 */
export class SessionPaddle {
  private worker: Worker | null = null;
  private suivant = 0;
  private attente = new Map<number, { ok: (r: ReponsePaddle) => void; ko: (e: Error) => void }>();
  private annulee = false;
  modele: ModeleLecture = 'small';
  /** Durées de la dernière lecture (détection, reconnaissance), pour le compte rendu de performances. */
  mesures: Record<string, number> | null = null;

  private envoyer(r: SansId<RequetePaddle>, transferts: Transferable[] = []): Promise<ReponsePaddle> {
    const w = this.worker;
    if (!w || this.annulee) return Promise.reject(new AnalyseAnnulee());
    const id = ++this.suivant;
    return new Promise((ok, ko) => {
      this.attente.set(id, { ok, ko });
      w.postMessage({ ...r, id } as RequetePaddle, transferts);
    });
  }

  private echouerTout(e: Error): void {
    for (const { ko } of this.attente.values()) ko(e);
    this.attente.clear();
  }

  async ouvrir(modele: ModeleLecture): Promise<void> {
    this.modele = modele;
    this.worker = new Worker(urlWorker, { type: 'module', name: 'reconnaissance-avancee' });
    this.worker.onmessage = (e: MessageEvent<ReponsePaddle>) => {
      const a = this.attente.get(e.data.id);
      if (!a) return;
      this.attente.delete(e.data.id);
      a.ok(e.data);
    };
    // Arrêt brutal du Worker (mémoire épuisée, navigateur) : jamais bloquant.
    this.worker.onerror = (e) => {
      e.preventDefault();
      this.echouerTout(new Error('Le moteur de reconnaissance avancée s’est arrêté.'));
    };
    const r = await this.envoyer({
      type: 'ouvrir',
      det: { nom: 'PP-OCRv6_tiny_det', url: absolue(BASE + FICHIERS.det) },
      rec: { nom: `PP-OCRv6_${modele}_rec`, url: absolue(BASE + FICHIERS[modele]) },
      wasm: absolue(BASE + FICHIERS.wasm),
    });
    if (!r.ok) throw new Error(r.erreur);
  }

  /** Détection et lecture de toute l'image. `cote` : plus grand côté pour la détection. */
  async lire(image: ImageData, cote: number): Promise<LigneDetectee[]> {
    const r = await this.envoyer({ type: 'lire', image, cote }, [image.data.buffer]);
    if (!r.ok) throw new Error(r.erreur);
    this.mesures = r.mesures ?? null;
    return (r.items ?? []).map((i) => ({ quad: i.poly.map((p) => [p[0], p[1]] as [number, number]), texte: i.text, score: i.score }));
  }

  /** Relecture de lignes déjà isolées et redressées. */
  async relire(lignes: ImageData[]): Promise<{ texte: string; score: number }[]> {
    if (lignes.length === 0) return [];
    const r = await this.envoyer({ type: 'relire', lignes }, lignes.map((l) => l.data.buffer));
    if (!r.ok) throw new Error(r.erreur);
    return (r.lectures ?? []).map((l) => ({ texte: l.text, score: l.score }));
  }

  annuler(): void {
    this.annulee = true;
    this.echouerTout(new AnalyseAnnulee());
    this.fermer();
  }

  fermer(): void {
    this.worker?.terminate();
    this.worker = null;
  }
}

/**
 * Moteur avancé GARDÉ pendant l'écran de reconnaissance : la toute
 * première lecture d'un Worker est lente (compilation optimisée du
 * WebAssembly par le navigateur, plusieurs secondes), les suivantes
 * rapides. Le moteur est donc ouvert et « préchauffé » en arrière-plan dès
 * que la photo est choisie (pendant que le facteur ajuste le cadrage), puis
 * réutilisé pour les photos suivantes et les relectures d'étiquette. Il
 * est arrêté en quittant l'écran (mémoire rendue).
 */
export class ReservePaddle {
  private session: SessionPaddle | null = null;
  private ouverture: Promise<SessionPaddle> | null = null;

  /** Session prête (ouverte et préchauffée) pour ce modèle. */
  obtenir(modele: ModeleLecture): Promise<SessionPaddle> {
    if (this.ouverture && this.session?.modele === modele) return this.ouverture;
    this.fermer();
    const s = new SessionPaddle();
    this.session = s;
    const ouverture = (async () => {
      await s.ouvrir(modele);
      await s.lire(imageDeChauffe(), 640).catch(() => []);
      return s;
    })();
    this.ouverture = ouverture;
    // Échec : la prochaine demande repartira de zéro.
    ouverture.catch(() => {
      if (this.ouverture === ouverture) this.fermer();
    });
    return ouverture;
  }

  /** Préchauffage en arrière-plan (sans effet si les ressources ne sont pas sur le téléphone). */
  async prechauffer(modele: ModeleLecture): Promise<void> {
    if (!(await paddleDisponible(modele))) return;
    await this.obtenir(modele).catch(() => {});
  }

  /** Interrompt le calcul en cours ; la prochaine demande rouvrira un moteur. */
  annuler(): void {
    this.session?.annuler();
    this.session = null;
    this.ouverture = null;
  }

  fermer(): void {
    this.session?.fermer();
    this.session = null;
    this.ouverture = null;
  }
}

/** Petite image d'étiquette FICTIVE pour préchauffer le moteur (rien de réel). */
function imageDeChauffe(): ImageData {
  const c = document.createElement('canvas');
  c.width = 640;
  c.height = 200;
  const ctx = c.getContext('2d');
  if (!ctx) return new ImageData(1, 1);
  ctx.fillStyle = '#b4b9bf';
  ctx.fillRect(0, 0, 640, 200);
  ctx.fillStyle = '#fbfbf4';
  ctx.fillRect(30, 40, 420, 56);
  ctx.fillRect(30, 120, 300, 56);
  ctx.fillStyle = '#141414';
  ctx.font = '34px Arial';
  ctx.fillText('ESSAI Prénom', 42, 80);
  ctx.fillText('EXEMPLE', 42, 160);
  const d = ctx.getImageData(0, 0, 640, 200);
  c.width = 0;
  c.height = 0;
  return d;
}
