// Offline shell for the tech phone: caches the app files; GETs to /api/v1 are network-first with the last good copy as fallback
// (so "My day" opens with no signal). Status taps made offline are queued by app.js and sent when the phone is back online.
const PREFIX = new URL(self.registration.scope).pathname.replace(/\/$/, '');
const SHELL = 'fsm-shell-v40.30.1', API = 'fsm-api-v26';
const FILES = [PREFIX + '/', PREFIX + '/app.js?v=40.30.1', PREFIX + '/app.css?v=40.30.1', PREFIX + '/brand.js?v=40.30.1', PREFIX + '/list-controls.js?v=40.30.1', PREFIX + '/logo.svg', PREFIX + '/favicon.svg', PREFIX + '/manifest.webmanifest'];
self.addEventListener('install', e => { e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => e.waitUntil((async () => {
  const keep = new Set([SHELL, API]);
  const keys = await caches.keys();
  await Promise.all(keys.filter(k => !keep.has(k)).map(k => caches.delete(k)));
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (u.pathname.startsWith(PREFIX + '/api/v1/')) {
    if (/\/api\/v1\/(qb|webhooks|agents|audit|auth|users|techs|money|customers|locations|contacts)(\/|$)/.test(u.pathname)) return;   // sensitive: never kept offline (profiles hold gate codes, timelines hold history)
    e.respondWith(fetch(e.request).then(r => { const c = r.clone(); if (r.ok) caches.open(API).then(x => x.put(e.request, c)); return r; }).catch(() => caches.match(e.request)));
  } else e.respondWith(fetch(e.request).then(r => { const c = r.clone(); if (r.ok) caches.open(SHELL).then(x => x.put(e.request, c)); return r; }).catch(() => caches.match(e.request)));
});
