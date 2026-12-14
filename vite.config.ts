/// <reference types="vitest/config" />
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// ---------------------------------------------------------------------------
// Reconnaissance photographique (AJOUT RAPIDE) : moteur Tesseract.js et
// modèle français HÉBERGÉS AVEC L'APPLICATION (aucun CDN, aucune API
// externe), copiés depuis node_modules sous `ocr/<version>/`. Jamais dans le
// précache du service worker (téléchargés seulement quand l'OCR est utilisé,
// puis gardés dans le cache dédié « tri-courrier-ocr »).
// ---------------------------------------------------------------------------
const exiger = createRequire(import.meta.url);
const dossierPaquet = (nom: string) => dirname(exiger.resolve(`${nom}/package.json`));
const VERSION_OCR = (JSON.parse(readFileSync(join(dossierPaquet('tesseract.js'), 'package.json'), 'utf8')) as { version: string }).version;
const FICHIERS_OCR: Record<string, string> = {
  'worker.min.js': join(dossierPaquet('tesseract.js'), 'dist/worker.min.js'),
  'tesseract-core-relaxedsimd-lstm.wasm.js': join(dossierPaquet('tesseract.js-core'), 'tesseract-core-relaxedsimd-lstm.wasm.js'),
  'tesseract-core-simd-lstm.wasm.js': join(dossierPaquet('tesseract.js-core'), 'tesseract-core-simd-lstm.wasm.js'),
  'tesseract-core-lstm.wasm.js': join(dossierPaquet('tesseract.js-core'), 'tesseract-core-lstm.wasm.js'),
  'lang/fra.traineddata.gz': join(dossierPaquet('@tesseract.js-data/fra'), '4.0.0_best_int/fra.traineddata.gz'),
};

// ---------------------------------------------------------------------------
// Reconnaissance AVANCÉE (PaddleOCR.js, ONNX Runtime WebAssembly) : modèles
// PP-OCRv6 versionnés dans `ressources-ocr/paddle/` (empreintes vérifiées)
// et moteur WebAssembly copié depuis node_modules, servis sous
// `ocr/paddle/<version>/`. Jamais précachés : téléchargés à la demande du
// facteur (taille réelle publiée dans `manifeste.json`).
// ---------------------------------------------------------------------------
function racinePaquet(nom: string): string {
  // Paquets « import » seuls (exports sans require) : recherche dans les node_modules.
  for (const d of exiger.resolve.paths(nom) ?? []) {
    if (existsSync(join(d, nom, 'package.json'))) return join(d, nom);
  }
  throw new Error(`Paquet introuvable : ${nom}`);
}
const versionDe = (nom: string) => (JSON.parse(readFileSync(join(racinePaquet(nom), 'package.json'), 'utf8')) as { version: string }).version;
const VERSION_PADDLE = `${versionDe('@paddleocr/paddleocr-js')}-ort${versionDe('onnxruntime-web')}-v6`;
const DOSSIER_MODELES = join(dirname(fileURLToPath(import.meta.url)), 'ressources-ocr/paddle');
const FICHIERS_PADDLE: Record<string, string> = {
  'ort-wasm-simd-threaded.wasm': join(racinePaquet('onnxruntime-web'), 'dist/ort-wasm-simd-threaded.wasm'),
  'PP-OCRv6_tiny_det.tar': join(DOSSIER_MODELES, 'PP-OCRv6_tiny_det.tar'),
  'PP-OCRv6_small_rec.tar': join(DOSSIER_MODELES, 'PP-OCRv6_small_rec.tar'),
  'PP-OCRv6_tiny_rec.tar': join(DOSSIER_MODELES, 'PP-OCRv6_tiny_rec.tar'),
};
/** Limite de Cloudflare Pages : 25 Mio par fichier. */
const TAILLE_MAX_FICHIER = 25 * 1024 * 1024;

function verifierModeles(): void {
  const attendues = readFileSync(join(DOSSIER_MODELES, 'SHA256SUMS'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => l.split(/\s+/));
  for (const [empreinte, nom] of attendues) {
    const reelle = createHash('sha256').update(readFileSync(join(DOSSIER_MODELES, nom))).digest('hex');
    if (reelle !== empreinte) throw new Error(`Modèle altéré : ${nom}`);
  }
}

function ressourcesPaddle(): Plugin {
  const prefixe = `ocr/paddle/${VERSION_PADDLE}/`;
  const tailles = () => Object.fromEntries(Object.entries(FICHIERS_PADDLE).map(([n, f]) => [n, statSync(f).size]));
  return {
    name: 'tri-courrier-ressources-paddle',
    enforce: 'post',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const chemin = (req.url ?? '').split('?')[0];
        const i = chemin.indexOf(`/${prefixe}`);
        if (i < 0) return next();
        const nom = chemin.slice(i + prefixe.length + 1);
        if (nom === 'manifeste.json') {
          res.setHeader('Content-Type', 'application/json');
          return res.end(JSON.stringify({ tailles: { ...tailles(), worker: 0 } }));
        }
        const fichier = FICHIERS_PADDLE[nom];
        if (!fichier) return next();
        res.setHeader('Content-Type', nom.endsWith('.wasm') ? 'application/wasm' : 'application/x-tar');
        res.end(readFileSync(fichier));
      });
    },
    buildStart() {
      verifierModeles();
    },
    generateBundle(_options, bundle) {
      const t: Record<string, number> = tailles();
      for (const [nom, fichier] of Object.entries(FICHIERS_PADDLE)) {
        if (t[nom] > TAILLE_MAX_FICHIER) throw new Error(`${nom} dépasse 25 Mio (limite Cloudflare Pages).`);
        this.emitFile({ type: 'asset', fileName: prefixe + nom, source: readFileSync(fichier) });
      }
      const worker = Object.values(bundle).find((f) => f.fileName.includes('paddle.worker'));
      if (!worker) throw new Error('Worker de reconnaissance avancée introuvable dans le build.');
      const taille = worker.type === 'asset' ? (typeof worker.source === 'string' ? Buffer.byteLength(worker.source) : worker.source.byteLength) : Buffer.byteLength(worker.code);
      if (taille > TAILLE_MAX_FICHIER) throw new Error('Worker de reconnaissance avancée > 25 Mio.');
      t.worker = taille;
      this.emitFile({ type: 'asset', fileName: `${prefixe}manifeste.json`, source: JSON.stringify({ tailles: t }) });
    },
  };
}

/**
 * Le SDK PaddleOCR.js référence son propre Worker (11 Mo) pour son mode
 * `worker: true`, que Tri Courrier n'utilise pas (il a son Worker, plus
 * léger côté fil principal), et ONNX Runtime une copie de secours de son
 * WebAssembly. Ces références sont retirées pour que ces fichiers ne soient
 * ni copiés dans le build ni déployés.
 */
function sansWorkerDuSdk(): Plugin {
  return {
    name: 'tri-courrier-sans-worker-sdk-paddle',
    enforce: 'pre',
    transform(code, id) {
      // ONNX Runtime : chemin du WebAssembly toujours fourni par l'application
      // (`wasmPaths`) ; la copie de secours (14,8 Mo) est inutile.
      if (id.includes('onnxruntime-web/dist/ort.wasm.bundle')) {
        const n = code.replaceAll('new URL("ort-wasm-simd-threaded.wasm",import.meta.url)', 'new URL("ort-wasm-simd-threaded.wasm",self.location.href)');
        if (n === code) throw new Error('ONNX Runtime : référence au WebAssembly introuvable (version changée ?).');
        return { code: n, map: null };
      }
      if (!id.includes('@paddleocr/paddleocr-js/dist/index.mjs')) return null;
      const n = code.replace(
        /new URL\("\.\/assets\/worker-entry-[^"]+\.js", import\.meta\.url\)/g,
        '(() => { throw new Error("Mode Worker du SDK non utilisé."); })()',
      );
      if (n === code) throw new Error('PaddleOCR.js : référence au Worker du SDK introuvable (version changée ?).');
      return { code: n, map: null };
    },
  };
}

function ressourcesOcr(): Plugin {
  const prefixe = `ocr/${VERSION_OCR}/`;
  return {
    name: 'tri-courrier-ressources-ocr',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const chemin = (req.url ?? '').split('?')[0];
        const i = chemin.indexOf(`/${prefixe}`);
        const fichier = i >= 0 ? FICHIERS_OCR[chemin.slice(i + prefixe.length + 1)] : undefined;
        if (!fichier) return next();
        res.setHeader('Content-Type', fichier.endsWith('.js') ? 'text/javascript' : 'application/octet-stream');
        res.end(readFileSync(fichier));
      });
    },
    generateBundle() {
      for (const [nom, fichier] of Object.entries(FICHIERS_OCR)) {
        this.emitFile({ type: 'asset', fileName: prefixe + nom, source: readFileSync(fichier) });
      }
    },
  };
}

// Base configurable pour GitHub Pages :
//   - en local / domaine racine : "/"
//   - sur https://<user>.github.io/<repo>/ : définir BASE_PATH="/<repo>/"
// Le workflow GitHub Actions le fait automatiquement.
const base = process.env.BASE_PATH ?? '/';

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => ({
  base,
  // Mot de passe ADMIN d'ESSAI (modes local et simulé) : lu dans un fichier
  // `.env.local` NON versionné (variable `TRI_MDP_ADMIN_ESSAI`, sans préfixe
  // VITE_ donc jamais exposée automatiquement). Injecté UNIQUEMENT par le
  // serveur de développement : chaîne vide pour le build et les tests.
  define: {
    __VERSION_OCR__: JSON.stringify(VERSION_OCR),
    __VERSION_PADDLE__: JSON.stringify(VERSION_PADDLE),
    __MDP_ADMIN_ESSAI__: JSON.stringify(
      command === 'serve' && mode !== 'test' ? (loadEnv(mode, process.cwd(), 'TRI_').TRI_MDP_ADMIN_ESSAI ?? '') : '',
    ),
  },
  resolve: {
    // PaddleOCR.js importe « onnxruntime-web » : variante WebAssembly SEULE.
    // La variante WebGPU (fichier .wasm de 29,5 Mo) dépasse la limite de
    // 25 Mio par fichier de Cloudflare Pages et n'est donc pas hébergeable.
    alias: [{ find: /^onnxruntime-web$/, replacement: 'onnxruntime-web/wasm' }],
  },
  plugins: [
    react(),
    ressourcesOcr(),
    ressourcesPaddle(),
    sansWorkerDuSdk(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'marque/*.svg'],
      manifest: {
        name: 'Tri Courrier',
        short_name: 'Tri Courrier',
        description: 'Retrouver rapidement la colonne de boîte aux lettres d’un destinataire.',
        lang: 'fr',
        theme_color: '#f2f2f7',
        background_color: '#f2f2f7',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '.',
        scope: '.',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        // Ressources OCR : jamais précachées (voir `ressourcesOcr`).
        globIgnores: ['ocr/**'],
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.includes('/ocr/'),
            handler: 'CacheFirst',
            options: { cacheName: 'tri-courrier-ocr', cacheableResponse: { statuses: [200] } },
          },
        ],
        navigateFallback: 'index.html',
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  // Worker de reconnaissance avancée : UN seul fichier (OpenCV.js, ONNX
  // Runtime, PaddleOCR.js), rangé avec les ressources OCR (hors précache).
  worker: {
    format: 'es',
    plugins: () => [sansWorkerDuSdk()],
    rollupOptions: {
      output: {
        entryFileNames: `ocr/paddle/${VERSION_PADDLE}/[name]-[hash].js`,
        inlineDynamicImports: true,
      },
    },
  },
  // Mode de test de la synchronisation (VITE_SYNC_MODE=simule, développement
  // uniquement) : PGlite charge son WebAssembly lui-même.
  optimizeDeps: {
    exclude: ['@electric-sql/pglite'],
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
  },
}));
