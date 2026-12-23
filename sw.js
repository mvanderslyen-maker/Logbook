// Service worker: caches the whole app so it works offline (in flight, abroad…).
const CACHE = 'carnet-v66';
const ASSETS = [
  './', './index.html', './manifest.webmanifest', './css/app.css',
  './js/app.js', './js/db.js', './js/airports.js', './js/types.js', './js/flight.js', './js/legacy.js',
  './js/roster.js', './js/logbook.js', './js/monthlog.js', './js/stats.js', './js/sun.js', './js/pay.js', './js/payslip.js', './js/slippdf.js', './js/ftl.js', './js/efb.js', './js/trip.js', './js/util.js',
  './data/airports.csv', './data/fleet.json',
  './vendor/pdf.min.mjs', './vendor/pdf.worker.min.mjs', './vendor/xlsx.full.min.js',
  './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png',
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// Network first (to get updates), cache fallback (offline).
// Android "Share → Carnet de vol": keep the shared PDF(s), then open the app which imports them.
const SHARE_CACHE = 'carnet-shared';
async function receiveShare(req) {
  try {
    const fd = await req.formData();
    const files = fd.getAll('files').filter((f) => f && typeof f !== 'string');
    const c = await caches.open(SHARE_CACHE);
    for (const k of await c.keys()) await c.delete(k);
    let i = 0;
    for (const f of files) {
      await c.put(new Request(`./shared/${Date.now()}-${i++}`), new Response(f, { headers: { 'content-type': f.type || 'application/octet-stream', 'x-name': encodeURIComponent(f.name || 'roster.pdf') } }));
    }
  } catch (err) { /* nothing to keep */ }
  return Response.redirect('./index.html?shared=1#home', 303);
}
self.addEventListener('fetch', (e) => {
  if (e.request.method === 'POST' && new URL(e.request.url).pathname.endsWith('/share-target')) { e.respondWith(receiveShare(e.request)); return; }
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' }).then((r) => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('./index.html')))
  );
});
