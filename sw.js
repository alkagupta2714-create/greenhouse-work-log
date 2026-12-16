// Version 2: refresh the app shell while leaving database and auth traffic uncached.
const BASE = self.registration.scope;
const CACHE_PREFIX = 'greenhouse-work-log-';
const CACHE_NAME = CACHE_PREFIX + 'v2';
const APP_FILES = [
  BASE, BASE + 'index.html', BASE + 'styles.css?v=2', BASE + 'app.js?v=2',
  BASE + 'config.js', BASE + 'manifest.webmanifest',
  BASE + 'assets/icon-192.png', BASE + 'assets/icon-512.png', BASE + 'assets/apple-touch-icon.png'
];
const CACHEABLE = new Set(APP_FILES);
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || !request.url.startsWith(BASE)) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(() => caches.match(BASE + 'index.html')));
    return;
  }
  if (!CACHEABLE.has(request.url)) return;
  event.respondWith(caches.open(CACHE_NAME).then(async cache => {
    try {
      const response = await fetch(request);
      if (response.ok) await cache.put(request, response.clone());
      return response;
    } catch (error) {
      const cached = await cache.match(request);
      if (cached) return cached;
      throw error;
    }
  }));
});
