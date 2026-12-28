// Caches only the static app shell. API calls always go to the shop PC (never cached).
// __BUILD__ is replaced by the shop server with the build stamp of this release,
// so every release installs a brand-new worker and a brand-new cache: a phone
// that installed the app updates itself on the next open.
const V = 'v14-shell-__BUILD__', SHELL = ['/app.css', '/install.js', '/skeleton.js', '/worker.html', '/customer.html', '/owner.html', '/owner.js', '/owner.css'];
self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.pathname.startsWith('/api/')) return;
  e.respondWith(fetch(e.request).then(r => { const c = r.clone(); caches.open(V).then(x => x.put(e.request, c)); return r; }).catch(() => caches.match(e.request)));
});
