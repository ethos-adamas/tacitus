self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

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
