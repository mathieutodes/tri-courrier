/// <reference lib="webworker" />
/**
 * Worker de reconnaissance avancée (PaddleOCR.js, ONNX Runtime en
 * WebAssembly). Tout est calculé ICI, sur le téléphone : aucune image ni
 * aucun texte ne sort de ce Worker autrement que vers l'écran de
 * l'application. Les modèles et le moteur sont servis par Tri Courrier
 * (jamais par un CDN). Le Worker est simplement arrêté pour annuler une
 * analyse ou rendre la mémoire au téléphone.
 */
import { PaddleOCR } from '@paddleocr/paddleocr-js';
import cvModule from '@techstark/opencv-js';

type Cv = typeof cvModule;
// Types volontairement minimaux : seules les fonctions utilisées sont décrites.
interface Mat {
  delete(): void;
  data: Uint8Array;
}
interface CvMin {
  Mat: new (lignes?: number, colonnes?: number, type?: number) => Mat;
  CV_8UC4: number;
}

interface Item {
  poly: number[][];
  text: string;
  score: number;
}
interface Moteur {
  predict(source: unknown, params?: Record<string, unknown>): Promise<{ items: Item[]; metrics?: Record<string, number> }[]>;
  dispose(): Promise<void>;
  recModel?: { predict(cv: unknown, mats: unknown[]): Promise<{ text: string; score: number }[]> } | null;
}

export type RequetePaddle =
  | { id: number; type: 'ouvrir'; det: { nom: string; url: string }; rec: { nom: string; url: string }; wasm: string }
  | { id: number; type: 'lire'; image: ImageData; cote: number }
  | { id: number; type: 'relire'; lignes: ImageData[] };

export type ReponsePaddle =
  | { id: number; ok: true; items?: Item[]; lectures?: { text: string; score: number }[]; mesures?: Record<string, number> }
  | { id: number; ok: false; erreur: string };

let moteur: Moteur | null = null;

/**
 * OpenCV prêt. Renvoyé DANS un objet : le module Emscripten possède une
 * méthode `then`, et le renvoyer directement depuis une fonction `async`
 * ferait attendre indéfiniment.
 */
async function cvPret(): Promise<{ cv: CvMin }> {
  const m = cvModule as unknown as CvMin & { onRuntimeInitialized?: () => void };
  if (typeof m.Mat !== 'function') {
    await new Promise<void>((resolve) => {
      m.onRuntimeInitialized = () => resolve();
    });
  }
  return { cv: m };
}

function matDe(cv: CvMin, image: ImageData): Mat {
  const rgba = new cv.Mat(image.height, image.width, cv.CV_8UC4);
  rgba.data.set(image.data);
  return rgba;
}

async function traiter(r: RequetePaddle): Promise<ReponsePaddle> {
  if (r.type === 'ouvrir') {
    if (moteur) await moteur.dispose();
    moteur = (await PaddleOCR.create({
      textDetectionModelName: r.det.nom,
      textDetectionModelAsset: { url: r.det.url },
      textRecognitionModelName: r.rec.nom,
      textRecognitionModelAsset: { url: r.rec.url },
      // WebAssembly seul, un fil : fonctionne sans en-têtes d'isolation
      // (COOP/COEP), donc sans toucher aux en-têtes HTTP de l'application.
      ortOptions: { backend: 'wasm', wasmPaths: { wasm: r.wasm } },
    } as unknown as Parameters<typeof PaddleOCR.create>[0])) as unknown as Moteur;
    return { id: r.id, ok: true };
  }
  if (!moteur) throw new Error('Moteur non ouvert.');
  const { cv } = await cvPret();
  if (r.type === 'lire') {
    const mat = matDe(cv, r.image);
    try {
      const [res] = await moteur.predict(mat, {
        textDetLimitSideLen: r.cote,
        textDetLimitType: 'max',
        // Tout est rendu, même les lectures très incertaines : l'application
        // signale les zones détectées mais illisibles au lieu de les taire.
        textRecScoreThresh: 0,
      });
      return { id: r.id, ok: true, items: res?.items ?? [], mesures: res?.metrics };
    } finally {
      mat.delete();
    }
  }
  // Relecture de lignes déjà isolées et redressées (sans nouvelle détection).
  const mats = r.lignes.map((l) => matDe(cv, l));
  try {
    const rec = moteur.recModel;
    if (rec && typeof rec.predict === 'function') {
      return { id: r.id, ok: true, lectures: await rec.predict(cv as unknown as Cv, mats) };
    }
    const lectures: { text: string; score: number }[] = [];
    for (const m of mats) {
      const [res] = await moteur.predict(m, { textRecScoreThresh: 0 });
      const items = res?.items ?? [];
      lectures.push({ text: items.map((i) => i.text).join(' '), score: items.length ? Math.min(...items.map((i) => i.score)) : 0 });
    }
    return { id: r.id, ok: true, lectures };
  } finally {
    for (const m of mats) m.delete();
  }
}

self.onmessage = (e: MessageEvent<RequetePaddle>) => {
  traiter(e.data).then(
    (rep) => self.postMessage(rep),
    (err: unknown) => self.postMessage({ id: e.data.id, ok: false, erreur: err instanceof Error ? err.message : String(err) } satisfies ReponsePaddle),
  );
};
