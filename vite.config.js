import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { renameSync, existsSync } from 'node:fs';
import { VitePWA } from 'vite-plugin-pwa';
import { MANIFEST } from './src/pwaManifest.js';

// Two build targets share one codebase:
//   • web (default)  → the public CLIENT viewer, served from GitHub Pages at
//     https://<user>.github.io/RoxysPOI/  (base '/RoxysPOI/', PWA on). The admin
//     is NOT published here — the agency's list stays off the public web.
//   • desktop (`--mode desktop`) → the ADMIN, bundled into the Tauri desktop app
//     (relative base, no service worker, output dist-desktop/).
const BASE = '/RoxysPOI/';

// Desktop bundles a single admin entry; Tauri serves the frontend root, so emit
// it as index.html (the source page is admin.html).
function emitAdminAsIndex(outDir) {
  return {
    name: 'rename-admin-to-index',
    apply: 'build',
    closeBundle() {
      const from = resolve(__dirname, outDir, 'admin.html');
      const to = resolve(__dirname, outDir, 'index.html');
      if (existsSync(from)) renameSync(from, to);
    },
  };
}

// The page must not link the manifest itself: on an iPhone the Home Screen icon
// would then start at the manifest's address and lose the client's link, whatever
// the page does afterwards. main-client.js links it (linkManifest). This takes out
// the link the PWA plugin puts into index.html.
function noManifestLink() {
  return {
    name: 'no-manifest-link',
    apply: 'build',
    enforce: 'post',
    transformIndexHtml: {
      order: 'post',
      handler: (html) => html.replace(/[ \t]*<link rel="manifest"[^>]*>\r?\n?/g, ''),
    },
  };
}

export default defineConfig(({ mode }) => {
  const isDesktop = mode === 'desktop';
  const outDir = isDesktop ? 'dist-desktop' : 'dist';

  return {
    base: isDesktop ? './' : BASE,
    // The day of the build, for the small support line on the welcome screen.
    define: { __APP_BUILD__: JSON.stringify(new Date().toISOString().slice(0, 10)) },
    build: {
      target: 'es2020',
      outDir,
      rollupOptions: {
        // Web: client entry only. Desktop: admin entry only.
        input: isDesktop ? { admin: resolve(__dirname, 'admin.html') } : { main: resolve(__dirname, 'index.html') },
      },
    },
    plugins: isDesktop
      ? [emitAdminAsIndex(outDir)]
      : [
          VitePWA({
            registerType: 'autoUpdate',
            // Every file is listed once, by the glob below. (Listing the logos and icons
            // here as well put them in the offline list twice, and Workbox then stopped
            // before storing anything: the app did not open without internet.)
            includeAssets: [],
            includeManifestIcons: false,
            // One manifest for the build and for the page (src/pwaManifest.js).
            manifest: MANIFEST,
            workbox: {
              // Precache the client shell. The admin and the agency master.json are
              // no longer part of the public build, so they are never cached here.
              globPatterns: ['**/*.{html,js,css,png,svg,json,ico,woff2}'],
              globIgnores: ['**/data/packs/**', '**/data/ne_countries.json'],
              maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
              navigateFallback: null,
              // Only files whose name carries Vite's content code never change; the
              // others (logos, icons, texts) get a revision so an update reaches phones.
              dontCacheBustURLsMatching: /-[A-Za-z0-9_-]{8}\.(js|css)$/,
              runtimeCaching: [
                {
                  // OpenFreeMap vector basemap — PASSIVE cache of what was viewed.
                  urlPattern: ({ url }) => url.hostname === 'tiles.openfreemap.org',
                  handler: 'CacheFirst',
                  options: {
                    cacheName: 'openfreemap',
                    expiration: { maxEntries: 1500, maxAgeSeconds: 7 * 24 * 60 * 60 },
                    cacheableResponse: { statuses: [0, 200] },
                  },
                },
                {
                  // OSM raster — only the internal admin map uses it. Passive.
                  urlPattern: ({ url }) => /(^|\.)tile\.openstreetmap\.org$/.test(url.hostname),
                  handler: 'CacheFirst',
                  options: {
                    cacheName: 'osm-raster-tiles',
                    expiration: { maxEntries: 400, maxAgeSeconds: 7 * 24 * 60 * 60 },
                    cacheableResponse: { statuses: [0, 200] },
                  },
                },
              ],
            },
            devOptions: { enabled: false },
          }),
          noManifestLink(),
        ],
  };
});
