import type { MotOcr } from './analyseNoms';

/**
 * Moteur OCR LOCAL (Tesseract.js, WebAssembly, dans un Web Worker) : les
 * photographies sont analysées sur le téléphone, jamais envoyées nulle part.
 * Moteur et modèle français sont hébergés avec l'application
 * (`ocr/<version>/`, voir vite.config.ts) — aucun CDN, aucune clé, aucune
 * API — et chargés UNIQUEMENT à la première analyse (import dynamique : le
 * démarrage de Tri Courrier n'est pas ralenti). Le service worker les garde
 * ensuite dans le cache « tri-courrier-ocr » : reconnaissance hors connexion.
 */

export const CACHE_OCR = 'tri-courrier-ocr';
const BASE = `${import.meta.env.BASE_URL}ocr/${__VERSION_OCR__}/`;

/** Variante du moteur adaptée au téléphone (instructions SIMD disponibles ou non). */
async function fichierMoteur(): Promise<string> {
  const { relaxedSimd, simd } = await import('wasm-feature-detect');
  if (await relaxedSimd().catch(() => false)) return 'tesseract-core-relaxedsimd-lstm.wasm.js';
  if (await simd().catch(() => false)) return 'tesseract-core-simd-lstm.wasm.js';
  return 'tesseract-core-lstm.wasm.js';
}

function absolue(chemin: string): string {
  return new URL(chemin, window.location.href).href;
}

async function ressources(): Promise<{ worker: string; moteur: string; langue: string; liste: string[] }> {
  const worker = absolue(`${BASE}worker.min.js`);
  const moteur = absolue(`${BASE}${await fichierMoteur()}`);
  const langue = absolue(`${BASE}lang`);
  return { worker, moteur, langue, liste: [worker, moteur, `${langue}/fra.traineddata.gz`] };
}

export type EtatRessources = 'disponibles' | 'a-telecharger' | 'cache-indisponible';

/** Ressources déjà gardées sur ce téléphone (reconnaissance possible hors connexion) ? */
export async function etatRessourcesOcr(): Promise<EtatRessources> {
  if (typeof caches === 'undefined') return 'cache-indisponible';
  try {
    const cache = await caches.open(CACHE_OCR);
    const { liste } = await ressources();
    const presents = await Promise.all(liste.map((u) => cache.match(u)));
    return presents.every(Boolean) ? 'disponibles' : 'a-telecharger';
  } catch {
    return 'cache-indisponible';
  }
}

/**
 * Téléchargement initial (environ 5 Mo) depuis le site de l'application,
 * gardé sur le téléphone. `onProgres` : fraction de 0 à 1.
 */
export async function telechargerRessourcesOcr(onProgres?: (f: number) => void): Promise<void> {
  const { liste } = await ressources();
  const cache = typeof caches === 'undefined' ? null : await caches.open(CACHE_OCR);
  let faits = 0;
  for (const url of liste) {
    if (cache && (await cache.match(url))) {
      onProgres?.(++faits / liste.length);
      continue;
    }
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`Ressource OCR indisponible (${r.status}).`);
    if (cache) await cache.put(url, r);
    onProgres?.(++faits / liste.length);
  }
}

export class AnalyseAnnulee extends Error {
  constructor() {
    super('Analyse annulée.');
  }
}

type WorkerTesseract = import('tesseract.js').Worker;

/**
 * Session d'analyse : UN moteur, libéré par `fermer()` (mémoire rendue au
 * téléphone). `annuler()` interrompt immédiatement l'analyse en cours.
 */
export class SessionOcr {
  private worker: WorkerTesseract | null = null;
  private annulee = false;
  private rejeter: ((e: Error) => void) | null = null;
  private progres: ((f: number) => void) | null = null;

  async ouvrir(): Promise<void> {
    // Module CommonJS : exports nommés ou export par défaut selon l'empaquetage.
    const module = await import('tesseract.js');
    const { createWorker, OEM, PSM } = ((module as unknown as { default?: typeof module }).default ?? module) as typeof module;
    const { worker, moteur, langue } = await ressources();
    if (this.annulee) throw new AnalyseAnnulee();
    this.worker = await createWorker('fra', OEM.LSTM_ONLY, {
      workerPath: worker,
      corePath: moteur,
      langPath: langue,
      gzip: true,
      // Worker chargé depuis l'adresse de l'application (pas un blob) : le
      // service worker le sert hors connexion.
      workerBlobURL: false,
      logger: (m) => {
        if (m.status === 'recognizing text') this.progres?.(m.progress);
      },
      errorHandler: () => {},
    });
    if (this.annulee) {
      await this.fermer();
      throw new AnalyseAnnulee();
    }
    await this.worker.setParameters({
      // Segmentation automatique : la plus fiable sur des colonnes
      // d'étiquettes (le mode « texte clairsemé » ne rendait rien lors des
      // essais sur panneaux fictifs).
      tessedit_pageseg_mode: PSM.AUTO,
      preserve_interword_spaces: '1',
      user_defined_dpi: '300',
    });
  }

  private modeLigne = false;

  /** Segmentation : page (colonnes d'étiquettes) ou une seule ligne déjà isolée. */
  private async segmentation(ligne: boolean): Promise<void> {
    if (!this.worker || this.modeLigne === ligne) return;
    // Valeurs de l'énumération PSM de Tesseract : 3 = automatique, 7 = une ligne.
    await this.worker.setParameters({ tessedit_pageseg_mode: (ligne ? '7' : '3') as never });
    this.modeLigne = ligne;
  }

  /**
   * Lecture COMPLÉMENTAIRE d'une ligne d'étiquette déjà isolée et redressée
   * (reconnaissance hybride). `confiance` : indice propre à Tesseract, non
   * comparable à celui d'un autre moteur.
   */
  async lireLigne(image: HTMLCanvasElement): Promise<{ texte: string; confiance: number }> {
    if (!this.worker || this.annulee) throw new AnalyseAnnulee();
    await this.segmentation(true);
    const annulation = new Promise<never>((_, reject) => {
      this.rejeter = reject;
    });
    try {
      const { data } = await Promise.race([this.worker.recognize(image, {}, { text: true }), annulation]);
      return { texte: (data.text ?? '').replace(/\s+/g, ' ').trim(), confiance: data.confidence ?? 0 };
    } finally {
      this.rejeter = null;
    }
  }

  /** Mots reconnus dans l'image (coordonnées en pixels de cette image). */
  async lire(image: HTMLCanvasElement, onProgres?: (f: number) => void): Promise<MotOcr[]> {
    if (!this.worker || this.annulee) throw new AnalyseAnnulee();
    await this.segmentation(false);
    this.progres = onProgres ?? null;
    const annulation = new Promise<never>((_, reject) => {
      this.rejeter = reject;
    });
    try {
      const { data } = await Promise.race([this.worker.recognize(image, {}, { blocks: true, text: false }), annulation]);
      const mots: MotOcr[] = [];
      for (const b of data.blocks ?? []) {
        for (const p of b.paragraphs) {
          for (const l of p.lines) {
            for (const w of l.words) {
              mots.push({ texte: w.text, confiance: w.confidence, cadre: { ...w.bbox } });
            }
          }
        }
      }
      return mots;
    } finally {
      this.rejeter = null;
      this.progres = null;
    }
  }

  annuler(): void {
    this.annulee = true;
    this.rejeter?.(new AnalyseAnnulee());
    void this.fermer();
  }

  async fermer(): Promise<void> {
    const w = this.worker;
    this.worker = null;
    if (w) await w.terminate().catch(() => {});
  }
}
