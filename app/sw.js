// Service worker: maakt de app offline beschikbaar.
// Alleen de app-bestanden worden gecachet; je notities staan in IndexedDB, niet hier.
const VERSION = 'notitiekluis-v1.3.0';
const FILES = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/core/hlc.js', 'js/core/merge.js', 'js/core/crypto.js', 'js/core/repo.js', 'js/core/backends.js', 'js/core/sync.js',
  'js/net/codec.js', 'js/net/diagnose.js', 'js/net/link.js', 'js/net/relay.js', 'js/net/manager.js',
  'js/ui/dom.js', 'js/ui/icons.js', 'js/ui/markdown.js', 'js/ui/qr.js', 'js/ui/pair.js', 'js/ui/settings.js',
  'vendor/qrcode.mjs', 'vendor/jsQR.js',
  'icons/icon.svg', 'icons/icon-mask.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.includes('/v1/')) return;
  // Eerst uit de cache (snel en offline), op de achtergrond verversen.
  e.respondWith(
    caches.open(VERSION).then(async (cache) => {
      const cached = await cache.match(e.request, { ignoreSearch: true });
      const network = fetch(e.request)
        .then((res) => {
          if (res.ok) cache.put(e.request, res.clone());
          return res;
        })
        .catch(() => cached);
      return cached || network;
    }),
  );
});
