// Service worker: păstrează offline doar resursele statice publice (scripturi/stiluri cu hash, iconițe,
// pagina offline). Paginile autentificate și API-ul nu se pun niciodată în cache.
const STATIC_CACHE = 'statice-v1';
const PRECACHE = ['/offline.html', '/offline.css', '/icons/icon-192.png', '/logo/biserica-masca.png'];
const MAX_HASHED_ENTRIES = 200;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== STATIC_CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

async function trimHashed(cache) {
  const keys = (await cache.keys()).filter((request) => new URL(request.url).pathname.startsWith('/_astro/'));
  for (const request of keys.slice(0, Math.max(0, keys.length - MAX_HASHED_ENTRIES))) await cache.delete(request);
}

async function cacheFirst(request) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && response.type === 'basic') {
    await cache.put(request, response.clone());
    await trimHashed(cache);
  }
  return response;
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(request);
  const network = fetch(request)
    .then((response) => {
      if (response.ok && response.type === 'basic') cache.put(request, response.clone());
      return response;
    })
    .catch(() => cached);
  return cached ?? network;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(() => caches.match('/offline.html')));
    return;
  }
  // Fișierele din /_astro/ au hash în nume, deci nu se schimbă niciodată.
  if (url.pathname.startsWith('/_astro/')) {
    event.respondWith(cacheFirst(request));
    return;
  }
  if (url.pathname.startsWith('/icons/') || url.pathname.startsWith('/logo/') || url.pathname === '/offline.css') {
    event.respondWith(staleWhileRevalidate(request));
  }
});

// Notificări push: textul vine neutru de la server; se acceptă doar adrese din platformă.
function localPath(value) {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') ? value : '/bun-venit';
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const tag = typeof data.tag === 'string' ? data.tag : 'platforma';
  event.waitUntil(
    self.registration.showNotification(typeof data.title === 'string' ? data.title : 'Sf. Silvestru', {
      body: typeof data.body === 'string' ? data.body : 'Aveți o notificare nouă.',
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-96.png',
      lang: 'ro',
      tag,
      timestamp: Date.now(),
      silent: false,
      vibrate: tag === 'chemare' ? [300, 120, 300, 120, 300] : [200, 100, 200],
      renotify: true,
      requireInteraction: tag === 'chemare',
      data: { url: localPath(data.url) },
    }),
  );
});

// Fereastra aplicației instalate răspunde că rulează „standalone”; tab-urile browserului nu sunt alese.
function isAppWindow(client) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(false), 300);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      resolve(event.data === true);
    };
    try {
      client.postMessage({ type: 'mod-afisare' }, [channel.port2]);
    } catch {
      clearTimeout(timer);
      resolve(false);
    }
  });
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(localPath(event.notification.data && event.notification.data.url), self.location.origin);
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windows) => {
      const sameOrigin = windows.filter((client) => new URL(client.url).origin === target.origin);
      const flags = await Promise.all(sameOrigin.map(isAppWindow));
      const app = sameOrigin.find((_, index) => flags[index]);
      if (app) {
        const focused = await app.focus();
        try {
          await (focused || app).navigate(target.href);
        } catch {
          // Fereastra este deja adusă în față; navigarea poate fi refuzată pentru pagini necontrolate.
        }
        return undefined;
      }
      // Pe Android, o adresă din aplicația instalată se deschide în aplicație, nu în browser.
      return self.clients.openWindow(target.href);
    }),
  );
});
