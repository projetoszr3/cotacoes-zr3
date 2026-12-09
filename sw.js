/* Cotações ZR3 — service worker mínimo, só para o celular instalar como app.
   Sempre busca a versão nova na internet; a cópia guardada só é usada sem conexão.
   Nada do Supabase (cotações, preços, PDFs) é guardado aqui. */
const CACHE = 'cotacoes-zr3-v2';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())
));
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    fetch(req, {cache: 'no-cache'}).then(res => {   // no-cache: confere com o servidor sempre (o GitHub manda guardar 10 min)
      if (res.ok) { const copia = res.clone(); caches.open(CACHE).then(c => c.put(req, copia)); }
      return res;
    }).catch(() => caches.match(req))
  );
});
