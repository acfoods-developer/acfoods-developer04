const CACHE_NAME = 'ac-basket-shell-v47';
const PRINT_FONTS = ['/fonts/THSarabunNew-Regular.ttf', '/fonts/THSarabunNew-Bold.ttf'];
const BUILT_ASSETS = [];
const SHELL_URLS = [
  '/',
  '/manifest.webmanifest',
  '/ac-logo.png',
  '/apple-touch-icon.png',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  ...PRINT_FONTS,
  ...BUILT_ASSETS,
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never cache authenticated API calls or photo streams in the SW shell cache
  if (url.pathname.startsWith('/api/') || url.pathname === '/health') {
    return;
  }

  // Hashed static assets -> cache-first
  if (url.pathname.startsWith('/assets/') || PRINT_FONTS.includes(url.pathname)) {
    event.respondWith(
      caches.match(req).then(
        (cached) =>
          cached ||
          fetch(req).then((res) => {
            if (res.ok) {
              const clone = res.clone();
              caches.open(CACHE_NAME).then((c) => c.put(req, clone));
            }
            return res;
          }),
      ),
    );
    return;
  }

  // Navigation / shell -> network-first, fallback to cached shell when offline
  if (req.mode === 'navigate' || SHELL_URLS.includes(url.pathname)) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req.mode === 'navigate' ? '/' : req, clone));
          }
          return res;
        })
        .catch(() => caches.match(req.mode === 'navigate' ? '/' : req)),
    );
  }
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SHOW_NOTIFICATION' && self.registration) {
    event.waitUntil(
      self.registration.showNotification(String(data.title || 'A&C ระบบเบิกตะกร้าและวัสดุ'), {
        body: String(data.body || ''),
        icon: '/icon-192.png',
        badge: '/icon-192.png',
        tag: data.tag ? String(data.tag) : 'ac-basket-alert',
        renotify: true,
        data: { url: data.url || '/' },
      }),
    );
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    }),
  );
});
