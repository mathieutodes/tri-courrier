/// <reference types="vitest/config" />
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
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
    __MDP_ADMIN_ESSAI__: JSON.stringify(
      command === 'serve' && mode !== 'test' ? (loadEnv(mode, process.cwd(), 'TRI_').TRI_MDP_ADMIN_ESSAI ?? '') : '',
    ),
  },
  plugins: [
    react(),
    ressourcesOcr(),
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
