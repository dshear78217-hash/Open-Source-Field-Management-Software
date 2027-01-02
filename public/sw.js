// Offline shell only. Do not retain authenticated API, invoice, payment, or attachment responses.
const PREFIX = new URL(self.registration.scope).pathname.replace(/\/$/, '');
const SHELL = 'fsm-shell-v41.0.1';
const FILES = [PREFIX+'/',PREFIX+'/preferences.js?v=41.0.1',PREFIX+'/office.js?v=41.0.1',PREFIX+'/recovery.js?v=41.0.1',PREFIX+'/navigate.js?v=41.0.1',PREFIX+'/app.js?v=41.0.1',PREFIX+'/app.css?v=41.0.1',PREFIX+'/operations-ui.js?v=41.0.1',PREFIX+'/receipt-parser.js',PREFIX+'/brand.js?v=41.0.1',PREFIX+'/list-controls.js?v=41.0.1',PREFIX+'/logo.svg',PREFIX+'/favicon.svg',PREFIX+'/manifest.webmanifest'];
self.addEventListener('install', e => { e.waitUntil(caches.open(SHELL).then(c=>c.addAll(FILES)).then(()=>self.skipWaiting())); });
self.addEventListener('activate', e => e.waitUntil((async()=>{
  for (const k of await caches.keys()) if (k.startsWith('fsm-') && k!==SHELL) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', e=>{
  const u=new URL(e.request.url);
  if(e.request.method!=='GET'||u.origin!==location.origin) return;
  if(!FILES.includes(u.pathname+u.search) && !u.pathname.startsWith(PREFIX+'/vendor/')) return;
  e.respondWith(fetch(e.request).then(r=>{if(r.ok){const c=r.clone(); caches.open(SHELL).then(x=>x.put(e.request,c));}return r;}).catch(()=>caches.match(e.request)));
});
