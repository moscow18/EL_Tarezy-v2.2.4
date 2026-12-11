// Offline shell. The page itself is fetched from the network first, and every
// asset URL carries the build version, so a cached asset can never be paired
// with markup from a different build. Data calls are never cached.
var VERSION = '13';
var CACHE = 'eltarzy-shell-v' + VERSION;
var SHELL = ['./', './index.html',
  './styles.css?v=' + VERSION, './app.js?v=' + VERSION, './config.js?v=' + VERSION,
  './manifest.webmanifest', './logo-mark.png?v=' + VERSION, './fonts/fonts.css?v=' + VERSION];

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
    caches.match(req).then(function (hit) {
      return hit || fetch(req).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, copy); });
        }
        return res;
      });
    })
  );
});
