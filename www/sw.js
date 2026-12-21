const CACHE_NAME = "as-aadhaar-desk-payment-fix-20261221-v3";
const ASSETS = [
  './',
  './index.html',
  './style.css',
  './ui-refresh.css',
  './crystal.css',
  './deep-crystal.css',
  './mobile-login-nav.css',
  './script.js',
  './entry-scroll-fit.js',
  './manifest.json',
  './A.S.jpg',
  './as-infotech-logo.png',
  './icon-192.jpg',
  './icon-512.jpg',
  './vendor/html2canvas.js',
  './vendor/jspdf.umd.min.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.pathname.includes('/api/')) { event.respondWith(fetch(event.request)); return; }
  if (
    url.hostname === 'script.google.com' ||
    url.hostname.endsWith('.script.google.com') ||
    url.hostname === 'script.googleusercontent.com' ||
    url.hostname.endsWith('.script.googleusercontent.com')
  ) {
    event.respondWith(fetch(event.request));
    return;
  }

  // Always check latest app shell/code online first; use cache only offline.
  const isAppFile = url.pathname.endsWith('/index.html') ||
    url.pathname.endsWith('/script.js') ||
    url.pathname.endsWith('.css') ||
    url.pathname.endsWith('/sw.js') ||
    url.pathname.endsWith('/A.S.jpg') ||
    url.pathname.endsWith('/as-infotech-logo.png') ||
    url.pathname.endsWith('/manifest.json') ||
    event.request.mode === 'navigate';

  if (isAppFile) {
    event.respondWith(
      fetch(event.request).then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return response;
      }).catch(() => caches.match(event.request).then((cached) => cached || caches.match('./index.html')))
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) =>
      cached || fetch(event.request).catch(() => caches.match('./index.html'))
    )
  );
});
