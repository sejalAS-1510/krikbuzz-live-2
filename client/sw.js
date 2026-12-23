/* Krikbuzz Live — Production Offline App-Shell Service Worker
 * Generated at build time with versioned precache manifest.
 * Strictly caches public application shell assets only — never API responses,
 * auth traffic, non-GET requests, or WebSocket upgrades.
 */

const CACHE_PREFIX = 'krikbuzz-shell-';
const CACHE_NAME = `${CACHE_PREFIX}__CACHE_VERSION__`;
const PRECACHE_URLS = __PRECACHE_URLS__;
const PRECACHE_SET = new Set(PRECACHE_URLS);

const isApiOrPrivateRequest = (request, url) => {
  if (request.method !== 'GET') return true;
  if (url.origin !== self.location.origin) return true;
  if (url.pathname.startsWith('/api/') || url.pathname === '/api') return true;
  if (url.pathname.startsWith('/ws')) return true;
  if (request.headers.has('authorization')) return true;
  return false;
};

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(async (cache) => {
        // Fetch fresh bytes on install so new deployments never reuse stale HTTP cache entries
        await Promise.all(
          PRECACHE_URLS.map(async (assetUrl) => {
            const response = await fetch(new Request(assetUrl, { cache: 'reload' }));
            if (!response.ok || response.type !== 'basic') {
              throw new Error(`Failed to precache ${assetUrl} (status ${response.status})`);
            }
            await cache.put(assetUrl, response);
          })
        );
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (isApiOrPrivateRequest(request, url)) {
    return;
  }

  // SPA navigation (/, /?tab=scorecard, /login, /signup): network-first, offline shell fallback
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok && response.type === 'basic') {
            const clone = response.clone();
            caches
              .open(CACHE_NAME)
              .then((cache) => cache.put('/index.html', clone))
              .catch(() => {});
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_NAME);
          return (
            (await cache.match('/index.html')) ||
            (await cache.match('/')) ||
            new Response('Offline', {
              status: 503,
              headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            })
          );
        })
    );
    return;
  }

  // Public precached static assets (hashed JS/CSS, local Inter fonts, icons, manifest)
  const pathname = url.pathname;
  const isAllowedStatic =
    PRECACHE_SET.has(pathname) ||
    pathname.startsWith('/assets/') ||
    pathname.startsWith('/icons/') ||
    pathname === '/manifest.webmanifest';

  if (!isAllowedStatic) {
    return;
  }

  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(pathname);
      if (cached) {
        return cached;
      }

      const response = await fetch(request);
      if (response.ok && response.type === 'basic') {
        cache.put(pathname, response.clone()).catch(() => {});
      }
      return response;
    })
  );
});
