// Keeps the app shell available when Wi-Fi drops. API calls always go to the network.
const C = 'wh-shell-v8';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'api.js', 'scanner.js', 'config.js', 'demo-engine.js', 'demo-engine-more.js', 'pages-ops.js', 'pages-trade.js', 'pages-admin.js', 'pages-chat.js', 'main.js',
  'vendor/vue.runtime.global.prod.js', 'vendor/htm.umd.js', 'vendor/zxing.min.js', 'icon.svg', 'manifest.webmanifest'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(C).then((c) => c.addAll(SHELL))));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== C).map((k) => caches.delete(k))))));
self.addEventListener('fetch', (e) => {
  if (new URL(e.request.url).pathname.includes('/api/')) return;
  e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request)));
});
