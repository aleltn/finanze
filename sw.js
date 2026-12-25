// Copia l'app sul telefono, così funziona senza connessione.
// A ogni aggiornamento VERSION deve cambiare (uguale ad APP_VERSION in logic.js).
const VERSION = '1.5.0';
const CACHE = `finanze-${VERSION}`;
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'logic.js', 'db.js',
  'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', (e) => e.waitUntil(
  caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))));

self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('finanze-') && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('message', (e) => { if (e.data === 'aggiorna') self.skipWaiting(); });

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(e.request.mode === 'navigate' ? 'index.html' : e.request, { ignoreSearch: true });
    return hit || fetch(e.request);
  })());
});
