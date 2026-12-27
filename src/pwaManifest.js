// =============================================================================
// The web app's manifest: what a phone needs to put the app on its Home Screen.
// The build writes it out as manifest.webmanifest (vite.config.js). The page does
// NOT link it itself: main-client.js does (linkManifest), and never on an iPhone,
// whose Home Screen icon has to start at the client's own link.
// =============================================================================

export const MANIFEST = {
  name: 'Roxys Travel Plan',
  short_name: 'Roxys',
  description: 'Your expert for unique adventure — curated travel points of interest, offline.',
  lang: 'en',
  start_url: '.',
  scope: '.',
  display: 'standalone',
  orientation: 'portrait',
  background_color: '#101010',
  theme_color: '#B8902F',
  icons: [
    { src: 'assets/pwa-192.png', sizes: '192x192', type: 'image/png' },
    { src: 'assets/pwa-512.png', sizes: '512x512', type: 'image/png' },
    { src: 'assets/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
};
