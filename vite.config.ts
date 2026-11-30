/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// Base configurable pour GitHub Pages :
//   - en local / domaine racine : "/"
//   - sur https://<user>.github.io/<repo>/ : définir BASE_PATH="/<repo>/"
// Le workflow GitHub Actions le fait automatiquement.
const base = process.env.BASE_PATH ?? '/';

// https://vite.dev/config/
export default defineConfig({
  base,
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png'],
      manifest: {
        name: 'Tri Courrier',
        short_name: 'Tri Courrier',
        description: 'Retrouver rapidement la colonne de boîte aux lettres d’un destinataire.',
        lang: 'fr',
        theme_color: '#d1e3fb',
        background_color: '#d1e3fb',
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
});
