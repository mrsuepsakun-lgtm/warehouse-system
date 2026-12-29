// Keeps the app shell available when Wi-Fi drops. API calls always go to the network.
// Network first, so a new version shows on the next open; the cache is only the offline fallback.
const C = 'wh-shell-v19';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'api.js', 'scanner.js', 'config.js', 'i18n.js', 'demo-engine.js', 'demo-engine-more.js', 'pages-ops.js', 'pages-trade.js', 'pages-admin.js', 'pages-chat.js', 'barcode128.js', 'qrcode.js', 'pages-more.js', 'main.js',
  'vendor/vue.runtime.global.prod.js', 'vendor/htm.umd.js', 'vendor/zxing.min.js', 'icon.svg', 'manifest.webmanifest'];
self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(C).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))));
});
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== C).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.includes('/api/')) return;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(C).then((c) => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('index.html'))));
});
