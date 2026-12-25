// Keeps the app and already-seen covers working offline.
const SHELL = 'manga-list-shell-v3', COVERS = 'manga-list-covers-v1', MAX_COVERS = 500;
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'core.js', 'sync.js', 'latest.js', 'sources.js', 'firebase-config.js', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png'];

self.addEventListener('install', e => e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('manga-list-') && k !== SHELL && k !== COVERS) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin === location.origin) e.respondWith(shell(e.request));
  else if (e.request.destination === 'image') e.respondWith(cover(e));
});

// Newest version when online, saved copy when offline or slow.
async function shell(req) {
  const cache = await caches.open(SHELL);
  const saved = await cache.match(req, { ignoreSearch: true });
  const net = fetch(req).then(r => { if (r.ok) cache.put(req, r.clone()); return r; });
  if (!saved) return net;
  net.catch(() => {});
  return Promise.race([net, new Promise(r => setTimeout(r, 2500, saved))]).catch(() => saved);
}
async function cover(e) {
  const cache = await caches.open(COVERS);
  const saved = await cache.match(e.request);
  if (saved) return saved;
  const r = await fetch(e.request);
  if (r.ok || r.type === 'opaque') {
    const copy = r.clone();
    e.waitUntil((async () => {
      await cache.put(e.request, copy);
      const keys = await cache.keys();
      for (const k of keys.slice(0, Math.max(0, keys.length - MAX_COVERS))) await cache.delete(k);
    })().catch(() => {}));
  }
  return r;
}
