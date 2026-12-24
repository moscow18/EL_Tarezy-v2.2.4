// Offline shell. The page itself is fetched from the network first, and every
// asset URL carries the build version, so a cached asset can never be paired
// with markup from a different build. Data calls are never cached.
var VERSION = '59';
var CACHE = 'eltarzy-shell-v' + VERSION;
var SHELL = ['./', './index.html',
  './styles.css?v=' + VERSION, './app.js?v=' + VERSION, './realtime.js?v=' + VERSION, './config.js?v=' + VERSION,
  './manifest.webmanifest', './install.html', './logo-mark.png?v=' + VERSION, './logo-mark.svg?v=' + VERSION, './fonts/fonts.css?v=' + VERSION,
  './icon-192.png', './icon-512.png', './apple-touch-icon.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE)
    .then(function (c) { return c.addAll(SHELL); })
    .then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; })
      .map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  var url = new URL(req.url);
  if (url.origin !== location.origin) return;   // the shop's cloud calls always go to the network
  if (req.method !== 'GET') return;
  var accept = req.headers.get('accept') || '';
  var isPage = req.mode === 'navigate' || accept.indexOf('text/html') >= 0;

  if (isPage) {
    e.respondWith(
      fetch(req).then(function (res) {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put('./index.html', copy); });
        return res;
      }).catch(function () { return caches.match('./index.html'); })
    );
    return;
  }

  e.respondWith(
    // Network first, cache as the fallback. A cached asset used to win forever,
    // so a phone kept running the build it had first installed whenever a
    // release forgot to bump the version above: the customer app on his phone
    // was showing a day-old screen while the deploy was already live.
    fetch(req).then(function (res) {
      if (res && res.ok) {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put(req, copy); });
      }
      return res;
    }).catch(function () { return caches.match(req); })
  );
});

// ── Web Push ───────────────────────────────────────────────────────────────
// The payload carries what to show. The sound is the phone's own notification
// sound: the Notifications standard has no sound field, so we set vibrate and
// let Android/iOS play the channel sound the customer has chosen.
self.addEventListener('push', function (e) {
  var d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data && e.data.text() }; }
  var title = d.title || 'الترزي';
  var opts = {
    body: d.body || '',
    icon: './icon-192.png',
    badge: './icon-192.png',
    dir: 'rtl',
    lang: 'ar',
    tag: d.tag || 'eltarzy',
    renotify: true,
    vibrate: [180, 90, 180],
    data: { url: d.url || './index.html' }
  };
  e.waitUntil(self.registration.showNotification(title, opts));
});

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var url = (e.notification.data && e.notification.data.url) || './index.html';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) {
      if (list[i].url.indexOf(self.registration.scope) === 0) return list[i].focus();
    }
    return self.clients.openWindow(url);
  }));
});
