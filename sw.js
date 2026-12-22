// Service worker: rende l'app disponibile offline e la aggiorna in modo affidabile.
// Strategia: prima la rete (senza cache HTTP), con ripiego sulla copia salvata se la rete manca o è lenta.
const VERSION = 'palestra-v11';
const FILES = ['./', 'index.html', 'styles.css', 'app.js', 'manifest.webmanifest',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];
const TIMEOUT_MS = 3000; // con poco segnale in palestra non si aspetta oltre

self.addEventListener('install', e => {
  // cache: 'reload' evita di salvare file vecchi presi dalla cache HTTP del browser
  e.waitUntil(caches.open(VERSION)
    .then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const rete = fetch(req, { cache: 'no-cache' }).then(res => {
      if (res.ok) cache.put(req, res.clone());
      return res;
    });
    const salvata = () => cache.match(req, { ignoreSearch: true })
      .then(r => r || (req.mode === 'navigate' ? cache.match('index.html') : undefined));
    try {
      return await Promise.race([rete, new Promise((_, rej) => setTimeout(() => rej(new Error('lenta')), TIMEOUT_MS))]);
    } catch (err) {
      const c = await salvata();
      if (c) { e.waitUntil(rete.catch(() => {})); return c; }
      return rete.catch(() => Response.error());
    }
  })());
});
