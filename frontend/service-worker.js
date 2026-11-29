// KinderGuard service worker: web push + the minimal fetch handler Chrome
// requires before it offers "Install app". No offline caching: the app is a
// live client of the server, so pages and API always come from the network.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = {}; }
  event.waitUntil(self.registration.showNotification(data.title || 'KinderGuard', {
    body: data.body || '',
    icon: 'icon-192.png',
    // Monochrome badge: this is the small icon Android puts in the status bar.
    badge: 'icon-badge-96.png',
    // The server tags each push with its topic (topic:licenses / topic:rent /
    // topic:tasks / topic:alerts), so a new alert REPLACES the previous one of
    // the same topic instead of stacking; renotify keeps the replacement loud.
    tag: data.tag || 'kinderguard',
    renotify: true,
    dir: 'rtl',
    lang: 'he',
    data: { url: data.url || '/' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if (client.url.startsWith(self.location.origin)) {
          client.focus();
          return client.navigate(url);
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
