const shell = self.appShell;
const cachePrefix = 'tacitus-shell-';
const cacheName = shell && cachePrefix + shell.buildId;

const installShell = async () => {
  if (shell) {
    const cache = await caches.open(cacheName);
    await cache.addAll(shell.assets);
  }
  await self.skipWaiting();
};

const activateShell = async () => {
  if (shell) {
    const names = await caches.keys();
    await Promise.all(
      names
        .filter(name => name.startsWith(cachePrefix) && name !== cacheName)
        .map(name => caches.delete(name)),
    );
  }
  await self.clients.claim();
};

self.addEventListener('install', event => event.waitUntil(installShell()));
self.addEventListener('activate', event => event.waitUntil(activateShell()));

if (shell) {
  const allowed = new Set(shell.assets);
  const serveAsset = async (request, path) => {
    const cache = await caches.open(cacheName);
    if (path === '/index.html') {
      try {
        const fresh = await fetch(request);
        if (fresh.ok || fresh.status < 500) return fresh;
      } catch {
        // A navigation can fail even while the OS still reports connectivity.
      }
    }
    return (await cache.match(path)) ?? fetch(request);
  };
  self.addEventListener('fetch', event => {
    const { request } = event;
    if (request.method !== 'GET') return;
    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return;
    const path =
      request.mode === 'navigate' && url.pathname === '/'
        ? '/index.html'
        : url.pathname;
    if (allowed.has(path)) event.respondWith(serveAsset(request, path));
  });
}

self.addEventListener('push', event => {
  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then(windowClients => {
        const hasFocusedVisibleClient = windowClients.some(
          client =>
            client.visibilityState === 'visible' && client.focused === true,
        );
        if (hasFocusedVisibleClient) return undefined;
        return self.registration.showNotification('Tacitus', {
          body: 'Hai ricevuto un nuovo messaggio',
          icon: '/icons/icon-192.png',
          badge: '/icons/icon-192.png',
          tag: 'tacitus-new-message',
          renotify: true,
        });
      }),
  );
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then(windowClients => {
        const sameOriginClients = windowClients.filter(client => {
          try {
            return new URL(client.url).origin === self.location.origin;
          } catch {
            return false;
          }
        });
        const existingClient =
          sameOriginClients.find(client => client.focused) ??
          sameOriginClients[0];
        if (existingClient && 'focus' in existingClient) {
          return existingClient
            .focus()
            .then(focusedClient => {
              (focusedClient ?? existingClient).postMessage({
                type: 'tacitus.notification-click',
              });
            })
            .catch(() => self.clients.openWindow('/?openUnread=1'));
        }
        return self.clients.openWindow('/?openUnread=1');
      }),
  );
});
