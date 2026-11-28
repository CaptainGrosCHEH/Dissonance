// Service worker: keeps the app shell available offline and makes the app installable.
// Uploaded files, the XMPP WebSocket and the media relay are never cached.
const VERSION = '__BUILD__';
const CACHE = 'xmppchat-' + VERSION;
// note: '/' and not '/index.html' (the server redirects the latter; redirected responses can't serve navigations)
const SHELL = ['/', '/styles.css', '/app/main.js', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('xmppchat-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/upload/') || url.pathname.startsWith('/media') || url.pathname.startsWith('/xmpp-websocket') || url.pathname.startsWith('/.well-known/')) return;
  if (url.pathname.startsWith('/lang/')) {
    // translations: network first (the administrator may change them), last copy when offline
    event.respondWith(fetch(req).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
      }
      return res;
    }).catch(() => caches.match(req)));
    return;
  }
  if (req.mode === 'navigate') {
    // network first for the page so updates are picked up, cached shell when offline
    event.respondWith(fetch(req).catch(() => caches.match('/')));
    return;
  }
  event.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok && SHELL.includes(url.pathname)) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
      }
      return res;
    })),
  );
});

// push notifications sent by the server while the user is offline (payload decrypted by the browser)
self.addEventListener('push', (event) => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch {
    d = { title: 'Dissonance', body: event.data ? event.data.text() : '' };
  }
  const options = {
    body: d.body || '',
    tag: d.tag || undefined,
    renotify: !!d.tag,
    icon: '/icons/icon-192.png',
    badge: '/icons/maskable-192.png',
    data: { url: d.url || '/' },
    requireInteraction: d.t === 'call',
    vibrate: d.t === 'call' ? [300, 150, 300, 150, 300] : [100],
  };
  event.waitUntil(self.registration.showNotification(d.title || 'Dissonance', options));
});

// open (or focus) the app on the right conversation when a notification is clicked
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  let url = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin);
  if (url.origin !== self.location.origin) url = new URL('/', self.location.origin); // only pages of the app
  url = url.href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const win = list.find((c) => new URL(c.url).origin === self.location.origin);
      if (win) return win.focus().then((w) => (w && 'navigate' in w ? w.navigate(url) : w));
      return self.clients.openWindow(url);
    }),
  );
});
