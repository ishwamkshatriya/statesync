// Service worker: the app shell loads network-first so a new build shows up
// on the next reload; the cache is the offline fallback. API calls always go
// to the network (the outbox handles offline writes).
const CACHE = 'statesync-shell-v7';
const SHELL = ['/', '/index.html', '/styles.css', '/app.js', '/sync.js', '/idb.js', '/icons.js', '/crypto.js', '/logo.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.pathname.startsWith('/api/')) return; // network only
  e.respondWith(
    fetch(e.request).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request))
  );
});
