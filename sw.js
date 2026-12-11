/* Cotações ZR3 — service worker: deixa o celular instalar como app e entrega os avisos (🔔).
   Sempre busca a versão nova na internet; a cópia guardada só é usada sem conexão.
   Nada do Supabase (cotações, preços, PDFs) é guardado aqui. */
const CACHE = 'cotacoes-zr3-v3';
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

/* ---------- avisos (notificações push) ----------
   O aviso chega cifrado da Edge Function "notificar" (supabase/functions/notificar) e o navegador
   entrega aqui já aberto: {titulo, corpo, url: "#cot-<id>", tag, badge: quanto espera pela pessoa}. */
function lerAviso(dados){
  let d = {};
  try { d = dados ? dados.json() : {}; } catch (_) { try { d = {corpo: dados.text()}; } catch (__) { d = {}; } }
  if (!d || typeof d !== 'object') d = {};
  const n = Number(d.badge);
  return {
    titulo: String(d.titulo || 'Cotações ZR3').slice(0, 120),
    corpo: String(d.corpo || '').slice(0, 300),
    url: /^#cot-[A-Za-z0-9]+$/.test(d.url || '') ? d.url : '',
    tag: String(d.tag || 'cotacoes-zr3').slice(0, 80),
    badge: d.badge != null && isFinite(n) && n >= 0 ? Math.floor(n) : null,
  };
}
/* número no ícone do app (Android, iPhone pelo atalho, Windows/Mac instalado):
   quantos avisos chegaram desde a última vez que o app foi aberto, como no WhatsApp.
   A conta fica guardada no cache do próprio app; o js/app.js zera ao abrir. */
const CHAVE_NAO_ABERTOS = './__nao-abertos';
function numeroNoIcone(n){
  const nav = self.navigator;
  if (n == null || !nav || typeof nav.setAppBadge !== 'function') return Promise.resolve();
  return (n > 0 ? nav.setAppBadge(n) : nav.clearAppBadge()).catch(() => {});
}
async function somarNaoAberto(){
  try {
    const abertas = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
    if (abertas.some(c => c.visibilityState === 'visible')) return;   // a pessoa está com o app na tela
    const c = await caches.open(CACHE), r = await c.match(CHAVE_NAO_ABERTOS);
    const n = (r ? (parseInt(await r.text(), 10) || 0) : 0) + 1;
    await c.put(CHAVE_NAO_ABERTOS, new Response(String(n)));
    await numeroNoIcone(n);
  } catch (_) {}
}
self.addEventListener('push', e => {
  const a = lerAviso(e.data);
  e.waitUntil(Promise.all([
    self.registration.showNotification(a.titulo, {
      body: a.corpo, tag: a.tag, renotify: true, lang: 'pt-BR',
      icon: 'icones/icone-192.png', badge: 'icones/badge-96.png',
      data: {url: a.url},
    }),
    somarNaoAberto(),
  ]));
});
/* tocar no aviso: abre o site na cotação (ou traz para a frente a janela que já está aberta) */
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const hash = (e.notification.data && e.notification.data.url) || '';
  const alvo = new URL('./' + hash, self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({type: 'window', includeUncontrolled: true}).then(cs => {
    const c = cs.find(x => x.url.startsWith(self.registration.scope));
    if (c){ c.postMessage({tipo: 'abrir-cotacao', url: hash}); return c.focus().catch(() => {}); }
    return self.clients.openWindow(alvo);
  }));
});
