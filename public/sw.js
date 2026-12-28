const CACHE_VERSION = 'homepulse-v1';
const STATIC_CACHE = `${CACHE_VERSION}-static`;
const WEATHER_CACHE = `${CACHE_VERSION}-weather`;

const PRECACHE_URLS = [
  '/',
  '/offline.html',
  '/favicon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
  '/site.webmanifest',
];

const SAFE_PUBLIC_WEATHER_PATHS = new Set([
  '/api/weather',
  '/api/weather/forecast',
  '/api/weather/history',
  '/api/weather/alerts',
  '/api/weather/snow-sensors',
  '/api/weather/hazards',
]);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then(async (cache) => {
      await Promise.all(
        PRECACHE_URLS.map((url) =>
          cache.add(new Request(url, { cache: 'reload' })).catch(() => null)
        )
      );
    })
  );
  // Activate immediately only on first install; on updates wait for SKIP_WAITING
  // so active tabs never hit mid-session chunk mismatches.
  if (!self.registration.active) {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => !key.startsWith(CACHE_VERSION))
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Only handle same-origin requests.
  if (url.origin !== self.location.origin) return;

  // Strict security bypass: never intercept/cache authenticated requests, Firebase Auth handlers,
  // or any non-public API routes (cameras, briefs, events, clips, family, nest, notify, snow, etc.).
  if (request.headers.has('authorization')) return;
  if (url.pathname.startsWith('/__/auth')) return;
  if (url.pathname.startsWith('/api/') && !SAFE_PUBLIC_WEATHER_PATHS.has(url.pathname)) return;

  // Public weather API: network-first with cached fallback for offline viewing.
  if (SAFE_PUBLIC_WEATHER_PATHS.has(url.pathname)) {
    event.respondWith(
      (async () => {
        try {
          const networkResponse = await fetch(request);
          if (networkResponse && networkResponse.ok) {
            const cache = await caches.open(WEATHER_CACHE);
            cache.put(request, networkResponse.clone()).catch(() => null);
          }
          return networkResponse;
        } catch {
          const cached = await caches.match(request);
          if (cached) return cached;
          return new Response(
            JSON.stringify({ error: 'Offline and no cached weather available.' }),
            {
              status: 503,
              headers: { 'Content-Type': 'application/json; charset=utf-8' },
            }
          );
        }
      })()
    );
    return;
  }

  // SPA navigation requests: network-first with cached shell / offline.html fallback.
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const networkResponse = await fetch(request);
          if (networkResponse && networkResponse.ok) {
            const cache = await caches.open(STATIC_CACHE);
            cache.put('/', networkResponse.clone()).catch(() => null);
          }
          return networkResponse;
        } catch {
          const cachedShell = await caches.match('/');
          if (cachedShell) return cachedShell;
          const offlineFallback = await caches.match('/offline.html');
          if (offlineFallback) return offlineFallback;
          return new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
        }
      })()
    );
    return;
  }

  // Static hashed assets, icons, and manifest: cache-first.
  event.respondWith(
    (async () => {
      const cached = await caches.match(request);
      if (cached) return cached;
      try {
        const networkResponse = await fetch(request);
        if (networkResponse && networkResponse.ok) {
          const cache = await caches.open(STATIC_CACHE);
          cache.put(request, networkResponse.clone()).catch(() => null);
        }
        return networkResponse;
      } catch {
        return new Response('', { status: 504 });
      }
    })()
  );
});
