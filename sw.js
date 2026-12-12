const buildId = '1.2.0+3e8726c74ae7';
const cacheName = `json-studio:${self.registration.scope}:${buildId}`;
const manifestUrl = new URL('./manifest.webmanifest', self.registration.scope).href;
const assets = [
  './', './index.html', './styles.css', './app.js', './json.js', './icons.js',
  './query.js', './schema.js', './updates.js', './vendor.js',
  './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png',
  './inter.woff2', './ibm-plex-mono.woff2',
];
const urls = new Set(assets.map((path) => new URL(path, self.registration.scope).href));

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(
    assets.map((asset) => new Request(new URL(asset, self.registration.scope), { cache: 'reload' })),
  )));
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'ACTIVATE_UPDATE' && event.source?.url?.startsWith(self.registration.scope)) {
    event.waitUntil(self.skipWaiting());
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    const prefix = `json-studio:${self.registration.scope}:`;
    await Promise.all(names.filter((name) => name.startsWith(prefix) && name !== cacheName).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  url.search = '';
  if (!urls.has(url.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    if (url.href === manifestUrl) {
      // Installations and OS file associations should use the live manifest when available.
      let response;
      try {
        response = await fetch(request, { cache: 'no-cache' });
      } catch {
        return (await cache.match(manifestUrl)) ?? Response.error();
      }
      if (response.ok) {
        await cache.put(manifestUrl, response.clone());
        return response;
      }
      return (await cache.match(manifestUrl)) ?? response;
    }
    return (await cache.match(url.href)) ?? fetch(request);
  })());
});
