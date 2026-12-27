const CACHE_NAME = 'quarkblog-cache-v5';

const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/posts',
  '/assets/css/basic.css',
  '/assets/css/style.css',
  '/assets/css/index.css',
  '/assets/css/cursor.css',
  '/assets/css/dynamic-gallery.css',
  '/assets/js/index.js',
  '/assets/js/nav.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(PRECACHE_URLS).catch(() => {
        // 个别资源预缓存失败不影响 SW 激活
      });
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // 仅处理同源请求
  if (url.origin !== location.origin) return;

  // 静态资源（CSS、JS、图片、字体）— 缓存优先
  if (/\.(css|js|json|mjs)$/i.test(url.pathname)) {
    event.respondWith(staleWhileRevalidate(event));
    return;
  }

  if (/\.(png|jpg|jpeg|gif|svg|webp|avif|ico|woff2?|ttf|eot)$/i.test(url.pathname)) {
    event.respondWith(cacheFirst(request));
    return;
  }

  // HTML 导航 — 网络优先，离线降级到缓存
  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request));
    return;
  }

  // 其他请求（API 等）— 网络优先
  event.respondWith(networkFirst(request));
});

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open(CACHE_NAME);
      cache.put(request, response.clone());
    }
    return response;
  } catch {
    return new Response('', { status: 408, statusText: 'Offline' });
  }
}

async function networkFirst(request) {
  try {
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open(CACHE_NAME);
      cache.put(request, response.clone());
    }
    return response;
  } catch {
    const cached = await caches.match(request);
    if (cached) return cached;
    return new Response('', { status: 408, statusText: 'Offline' });
  }
}


async function staleWhileRevalidate(event) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(event.request);
  const update = fetch(event.request).then(async response => {
    if (response.ok) await cache.put(event.request, response.clone());
    return response;
  });
  event.waitUntil(update.then(() => {}).catch(() => {}));
  return cached || update;
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || '/';
  event.waitUntil((async () => {
    const resolved = new URL(targetUrl, self.location.origin).href;
    const allClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of allClients) {
      if (client.url.startsWith(self.location.origin) && 'focus' in client) {
        await client.focus();
        if ('navigate' in client && targetUrl !== '/') {
          await client.navigate(resolved).catch(() => {});
        }
        return;
      }
    }
    if (self.clients.openWindow) await self.clients.openWindow(resolved);
  })());
});
