// Custom Service Worker extension imported into Workbox generated sw.js

self.addEventListener('push', function (event) {
  let data = {
    title: '11:11 Live Walkie',
    body: 'Someone is talking to you on 11:11! Tap to listen.',
    senderPin: '',
    icon: '/pwa-192x192.png',
  };

  try {
    if (event.data) {
      const parsed = event.data.json();
      data = { ...data, ...parsed };
    }
  } catch {
    if (event.data) {
      data.body = event.data.text();
    }
  }

  const options = {
    body: data.body,
    icon: data.icon || '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    vibrate: [200, 100, 200],
    tag: data.senderPin ? 'tenten-speaking-' + data.senderPin : 'tenten-speaking',
    renotify: true,
    requireInteraction: true,
    data: { senderPin: data.senderPin, url: '/' },
    actions: [
      { action: 'reply', title: 'Open & Talk' },
      { action: 'mute-5m', title: 'Mute 5 mins' },
    ],
  };

  event.waitUntil(self.registration.showNotification(data.title, options));
});

self.addEventListener('notificationclick', function (event) {
  const notif = event.notification;
  const senderPin = notif.data && notif.data.senderPin ? notif.data.senderPin : '';
  const action = event.action || 'open';
  notif.close();

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clientList) {
      if (action === 'mute-5m' && senderPin) {
        for (let i = 0; i < clientList.length; i++) {
          clientList[i].postMessage({ type: 'sw-mute-5m', pin: senderPin });
        }
        return;
      }

      for (let i = 0; i < clientList.length; i++) {
        const client = clientList[i];
        if ('focus' in client) {
          client.postMessage({ type: 'sw-open-speaker', pin: senderPin });
          return client.focus();
        }
      }

      if (self.clients.openWindow) {
        const url = senderPin ? '/?speaker=' + encodeURIComponent(senderPin) : '/';
        return self.clients.openWindow(url);
      }
    })
  );
});
