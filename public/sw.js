/*
 * Vialy UA — Service Worker.
 *
 * Стратегії:
 *  - /roads.geojson, /cameras.geojson, базові ассети застосунку та ресурси стилю карти —
 *    Stale-While-Revalidate: одразу віддаємо копію з кешу, у фоні оновлюємо її.
 *  - Тайли карти — окремий кеш `map-tiles-cache` (до 200 тайлів, найстаріші
 *    витісняються першими), щоб переглянуті ділянки працювали без мережі.
 *  - Навігація (HTML) — спочатку мережа з таймаутом, інакше збережена
 *    копія саме цієї сторінки (кожна SEO-сторінка кешується окремо).
 *
 * Запити до Supabase, OSRM і Photon та службова сторінка /admin не перехоплюються:
 * застосунок має сам показати українське повідомлення про помилку, коли мережі немає.
 */

const VERSION = 'v10';
const STATIC_CACHE = `vialy-static-${VERSION}`;
const TILES_CACHE = 'map-tiles-cache';

const MAX_TILES = 200;
const NAVIGATION_TIMEOUT_MS = 4000;

const PRECACHE_URLS = [
  '/',
  '/roads.geojson',
  '/cameras.geojson',
  '/manifest.webmanifest',
  '/logo.png',
  '/logo-full.png',
  '/icons/icon-192x192.png',
  '/maplibre-gl-worker.mjs',
];

/** Хости тайлів і супутніх ресурсів стилю карти (CARTO Positron, demotiles, OSM). */
const MAP_HOSTS = [
  'basemaps.cartocdn.com',
  'demotiles.maplibre.org',
  'tile.openstreetmap.org',
  'tiles.openstreetmap.org',
  'tiles.stadiamaps.com',
];

/** Шлях тайла: /{z}/{x}/{y}.mvt, /{z}/{x}/{y}.png тощо. */
const TILE_PATH_PATTERN = /\/\d+\/\d+\/\d+(?:@\d+x)?\.(?:mvt|pbf|png|jpe?g|webp|avif)$/i;

const OFFLINE_HTML = `<!doctype html>
<html lang="uk">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="theme-color" content="#0f172a" />
    <title>Vialy UA — немає з’єднання</title>
    <style>
      body {
        margin: 0;
        min-height: 100vh;
        display: grid;
        place-items: center;
        padding: 24px;
        box-sizing: border-box;
        background: #0f172a;
        color: #f8fafc;
        font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
        text-align: center;
      }
      main { max-width: 420px; }
      h1 { margin: 0 0 12px; font-size: 22px; }
      p { margin: 0; color: #cbd5e1; line-height: 1.55; font-size: 15px; }
    </style>
  </head>
  <body>
    <main>
      <h1>Немає з’єднання з інтернетом</h1>
      <p>Відкрийте застосунок Vialy UA, коли з’явиться мережа, або перевірте підключення та спробуйте ще раз.</p>
    </main>
  </body>
</html>`;

/** Черга записів у кеш, щоб одночасні запити не перевищили ліміт тайлів. */
let cacheMutationQueue = Promise.resolve();

function enqueueCacheMutation(task) {
  const run = cacheMutationQueue.then(task, task);
  cacheMutationQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function isCacheable(response) {
  if (!response) return false;
  if (response.status === 206) return false;
  return response.ok || response.type === 'opaque';
}

function isBackendRequest(url) {
  const path = url.pathname;
  return (
    path.startsWith('/api/') ||
    path === '/admin' ||
    path.startsWith('/admin/') ||
    path.includes('/rest/v1/') ||
    path.includes('/auth/v1/') ||
    path.includes('/rpc/')
  );
}

function isMapHost(url) {
  return MAP_HOSTS.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
}

function isTileRequest(url) {
  return isMapHost(url) && TILE_PATH_PATTERN.test(url.pathname);
}

function isStaticAssetRequest(url) {
  if (url.origin === self.location.origin) {
    const path = url.pathname;
    if (path === '/sw.js' || isBackendRequest(url)) return false;

    return (
      path === '/' ||
      path === '/roads.geojson' ||
      path === '/manifest.webmanifest' ||
      path === '/manifest.json' ||
      path === '/maplibre-gl-worker.mjs' ||
      path.startsWith('/_next/static/') ||
      path.startsWith('/icons/') ||
      /\.(?:js|mjs|css|json|geojson|png|jpe?g|svg|webp|ico|woff2?|ttf)$/i.test(path)
    );
  }

  // Стиль карти, спрайти та шрифти також кешуємо, щоб карта відкривалась офлайн.
  return isMapHost(url);
}

function offlineTileResponse() {
  return new Response('', { status: 504, statusText: 'Offline' });
}

function offlineHtmlResponse() {
  return new Response(OFFLINE_HTML, {
    status: 503,
    statusText: 'Service Unavailable',
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

/**
 * Завантажує відповідь із мережі та зберігає її в кеш.
 * Помилки кешування не заважають повернути мережеву відповідь користувачу.
 */
function fetchAndCache(request, cacheName, trimTo) {
  return fetch(request).then(async (response) => {
    if (isCacheable(response)) {
      const copy = response.clone();
      try {
        await enqueueCacheMutation(async () => {
          const cache = await caches.open(cacheName);
          await cache.put(request, copy);

          if (trimTo) {
            const keys = await cache.keys();
            if (keys.length > trimTo) {
              const excess = keys.slice(0, keys.length - trimTo);
              await Promise.all(excess.map((key) => cache.delete(key)));
            }
          }
        });
      } catch {
        // Квота або інша помилка кешу — відповідь усе одно віддаємо з мережі.
      }
    }

    return response;
  });
}

/** Stale-While-Revalidate для статики, /roads.geojson і ресурсів карти. */
function handleStaleWhileRevalidate(event, request, cacheName) {
  const network = fetchAndCache(request, cacheName);
  event.waitUntil(network.then(
    () => undefined,
    () => undefined,
  ));

  event.respondWith(
    (async () => {
      const cache = await caches.open(cacheName);
      const cached = await cache.match(request);
      if (cached) return cached;

      try {
        return await network;
      } catch {
        return new Response('', { status: 504, statusText: 'Offline' });
      }
    })(),
  );
}

/**
 * Network-first для /roads.geojson: свіжі дані важливіші за швидкість, тому
 * онлайн завжди віддаємо актуальну мережу (і оновлюємо кеш), а офлайн — копію.
 */
function handleNetworkFirst(event, request, cacheName) {
  const requestUrl = new URL(request.url);
  const cacheKeyWithoutQuery = requestUrl.origin + requestUrl.pathname;
  event.respondWith(
    (async () => {
      try {
        const response = await fetchAndCache(request, cacheName);
        if (response && response.ok) return response;
        const cache = await caches.open(cacheName);
        const cached =
          (await cache.match(request)) ?? (await cache.match(cacheKeyWithoutQuery));
        return cached ?? response;
      } catch {
        const cache = await caches.open(cacheName);
        const cached =
          (await cache.match(request)) ?? (await cache.match(cacheKeyWithoutQuery));
        return cached ?? new Response('', { status: 504, statusText: 'Offline' });
      }
    })(),
  );
}

/** Тайли карти: cache-first з фоновим оновленням і лімітом у 200 записів. */
function handleTileRequest(event) {
  const request = event.request;
  const network = fetchAndCache(request, TILES_CACHE, MAX_TILES);
  event.waitUntil(network.then(
    () => undefined,
    () => undefined,
  ));

  event.respondWith(
    (async () => {
      const cache = await caches.open(TILES_CACHE);
      const cached = await cache.match(request);
      if (cached) return cached;

      try {
        return await network;
      } catch {
        return offlineTileResponse();
      }
    })(),
  );
}

/** Ключ кешу для HTML-навігації — без query-параметрів, але окремо для кожного шляху. */
function htmlCacheKey(url) {
  return new URL(url).origin + new URL(url).pathname;
}

/** Навігація: мережа з таймаутом, за слабкого інтернету або офлайн — кеш цієї сторінки. */
function handleNavigationRequest(event) {
  const request = event.request;
  const url = new URL(request.url);
  const cacheKey = htmlCacheKey(request.url);

  const network = fetch(request).then(async (response) => {
    if (isCacheable(response) && response.type === 'basic') {
      try {
        const requestCopy = response.clone();
        const cache = await caches.open(STATIC_CACHE);
        await cache.put(cacheKey, requestCopy);
      } catch {
        // Не вдалося зберегти HTML — повертаємо відповідь мережі.
      }
    }
    return response;
  });

  event.waitUntil(network.then(
    () => undefined,
    () => undefined,
  ));

  event.respondWith(
    (async () => {
      const cache = await caches.open(STATIC_CACHE);
      const cachedForPage = await cache.match(cacheKey);
      const cached =
        cachedForPage ?? (url.pathname === '/' ? await cache.match('/') : undefined);

      if (!cached) {
        try {
          return await network;
        } catch {
          return offlineHtmlResponse();
        }
      }

      const timeout = new Promise((resolve) => {
        setTimeout(() => resolve(null), NAVIGATION_TIMEOUT_MS);
      });

      try {
        const response = await Promise.race([network, timeout]);
        if (response && response.ok) return response;
        if (response && response.status >= 400 && response.status < 500) return response;
        return cached;
      } catch {
        return cached;
      }
    })(),
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(STATIC_CACHE);

      await Promise.all(
        PRECACHE_URLS.map(async (url) => {
          try {
            const request = new Request(url, { cache: 'reload' });
            const response = await fetch(request);
            if (isCacheable(response)) {
              await cache.put(new URL(url, self.location.origin).href, response);
            }
          } catch {
            // Один недоступний ресурс не має зривати встановлення Service Worker.
          }
        }),
      );

      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.map((key) => {
          if (key.startsWith('vialy-') && key !== STATIC_CACHE) {
            return caches.delete(key);
          }
          return undefined;
        }),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  if (request.headers.has('range')) return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  if (isBackendRequest(url)) return;

  if (isTileRequest(url)) {
    handleTileRequest(event);
    return;
  }

  if (request.mode === 'navigate') {
    handleNavigationRequest(event);
    return;
  }

  if (url.origin === self.location.origin && url.pathname === '/roads.geojson') {
    handleNetworkFirst(event, request, STATIC_CACHE);
    return;
  }

  if (isStaticAssetRequest(url)) {
    handleStaleWhileRevalidate(event, request, STATIC_CACHE);
  }
});
