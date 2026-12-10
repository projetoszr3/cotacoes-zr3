// Cotações ZR3 — Edge Function "notificar": entrega os avisos (Web Push) no celular e no computador.
//
// Quem chama: só o gatilho push_ao_mudar_etapa (supabase/push.sql), pela extensão pg_net, quando uma
// cotação muda de etapa. Ele manda {id, de, para, por} e o cabeçalho x-zr3-segredo.
// Esta função NÃO confia no que recebe: pede ao banco (push_mensagens) a lista de quem avisar, e o
// banco só responde se o segredo conferir. Sem o segredo certo, ninguém consegue mandar aviso.
//
// Segredos (Supabase → Edge Functions → Secrets), nunca no repositório:
//   VAPID_PUBLIC_KEY   a chave pública (a mesma de js/config.js)
//   VAPID_PRIVATE_KEY  a chave privada (só aqui!)
//   VAPID_SUBJECT      opcional; padrão = endereço do site
// O Supabase já põe sozinho SUPABASE_URL e a chave secreta (SUPABASE_SERVICE_ROLE_KEY).
// Ao publicar: deixe DESLIGADO "Verify JWT" (quem protege é o segredo, conferido no banco).
//
// Sem biblioteca de fora: a cifra do aviso (RFC 8291, aes128gcm) e a assinatura VAPID (RFC 8292)
// são feitas com o WebCrypto do próprio Deno.

const enc = new TextEncoder();

export function b64u(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function deB64u(s: string) {
  const t = String(s).replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function junta(...partes: Uint8Array[]) {
  const out = new Uint8Array(partes.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of partes) { out.set(p, i); i += p.length; }
  return out;
}

// ---- VAPID: o "carimbo" que prova ao serviço de avisos que somos nós ----
export async function chaveVapid(publica: string, privada: string): Promise<CryptoKey> {
  const pub = deB64u(publica);
  if (pub.length !== 65 || pub[0] !== 4) throw new Error('VAPID_PUBLIC_KEY inválida');
  const jwk = { kty: 'EC', crv: 'P-256', x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)), d: privada, ext: true };
  return await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
}
export async function jwtVapid(endpoint: string, sub: string, chave: CryptoKey): Promise<string> {
  const cab = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const corpo = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub })));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, chave, enc.encode(cab + '.' + corpo)));
  return cab + '.' + corpo + '.' + b64u(sig);
}

// ---- cifra do aviso (só o navegador da pessoa consegue ler) ----
async function hkdf(salt: BufferSource, ikm: BufferSource, info: BufferSource, bytes: number) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, bytes * 8));
}
export async function cifrar(texto: string, p256dh: string, auth: string) {
  const uaPub = deB64u(p256dh), segredo = deB64u(auth);
  const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, eph.privateKey, 256));
  const ikm = await hkdf(segredo, ecdh, junta(enc.encode('WebPush: info\0'), uaPub, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const k = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cifrado = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, k, junta(enc.encode(texto), new Uint8Array([2]))));
  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096);
  return junta(salt, rs, new Uint8Array([asPub.length]), asPub, cifrado);
}

export type Mensagem = { user_id: string; endpoint: string; p256dh: string; auth: string; titulo: string; corpo: string; url: string; tag: string; badge: number };
export type Vapid = { publica: string; chave: CryptoKey; sub: string };

export async function enviarUm(m: Mensagem, vapid: Vapid, buscar: typeof fetch = fetch): Promise<number> {
  const texto = JSON.stringify({ titulo: m.titulo, corpo: m.corpo, url: m.url, tag: m.tag, badge: m.badge });
  const corpo = await cifrar(texto, m.p256dh, m.auth);
  const jwt = await jwtVapid(m.endpoint, vapid.sub, vapid.chave);
  const r = await buscar(m.endpoint, {
    method: 'POST',
    headers: {
      'TTL': String(3 * 24 * 3600),          // guarda até 3 dias se o aparelho estiver desligado
      'Urgency': 'high',
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      'Authorization': `vapid t=${jwt}, k=${vapid.publica}`,
    },
    body: corpo,
  });
  try { await r.arrayBuffer(); } catch (_) { /* resposta sem corpo */ }
  return r.status;
}

// ---- conversa com o banco (com a chave secreta, que só existe aqui dentro do Supabase) ----
export type Ambiente = { url: string; chave: string; vapidPub: string; vapidPriv: string; sub: string };
export function ambiente(get: (k: string) => string | undefined): Ambiente {
  let chave = get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!chave) {   // projetos só com as chaves novas (sb_secret_…)
    try { const j = JSON.parse(get('SUPABASE_SECRET_KEYS') || '{}'); chave = j.default || Object.values(j)[0] || ''; } catch (_) { /* nada */ }
  }
  return {
    url: (get('SUPABASE_URL') || '').replace(/\/+$/, ''),
    chave: String(chave),
    vapidPub: (get('VAPID_PUBLIC_KEY') || '').trim(),
    vapidPriv: (get('VAPID_PRIVATE_KEY') || '').trim(),
    sub: (get('VAPID_SUBJECT') || 'https://projetoszr3.github.io/cotacoes-zr3/').trim(),
  };
}
function cabecalhosBanco(chave: string): Record<string, string> {
  const h: Record<string, string> = { 'apikey': chave, 'Content-Type': 'application/json' };
  if (chave.startsWith('eyJ')) h['Authorization'] = 'Bearer ' + chave;   // chave antiga (JWT)
  return h;
}
const resposta = (status: number, obj: unknown) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });

export async function tratar(req: Request, amb: Ambiente, buscar: typeof fetch = fetch): Promise<Response> {
  if (req.method !== 'POST') return resposta(405, { erro: 'use POST' });
  const segredo = req.headers.get('x-zr3-segredo') || '';
  if (!segredo) return resposta(401, { erro: 'sem segredo' });
  if (!amb.url || !amb.chave || !amb.vapidPub || !amb.vapidPriv) return resposta(500, { erro: 'faltam os segredos VAPID_PUBLIC_KEY e VAPID_PRIVATE_KEY (Edge Functions → Secrets)' });
  let p: { id?: unknown; de?: unknown; para?: unknown; por?: unknown };
  try { p = await req.json(); } catch (_) { return resposta(400, { erro: 'corpo inválido' }); }
  const txt = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length < 100;
  if (!p || !txt(p.id) || !txt(p.de) || !txt(p.para)) return resposta(400, { erro: 'faltam id, de e para' });
  const por = typeof p.por === 'string' && /^[0-9a-f-]{36}$/i.test(p.por) ? p.por : null;

  // a lista vem do banco, que confere o segredo
  const r = await buscar(amb.url + '/rest/v1/rpc/push_mensagens', {
    method: 'POST', headers: cabecalhosBanco(amb.chave),
    body: JSON.stringify({ p_segredo: segredo, p_id: p.id, p_de: p.de, p_para: p.para, p_por: por }),
  });
  if (!r.ok) {
    const t = await r.text();
    if (/segredo/.test(t)) return resposta(401, { erro: 'segredo errado' });
    console.error('push_mensagens', r.status, t);
    return resposta(502, { erro: 'banco respondeu ' + r.status });
  }
  const lista = (await r.json()) as Mensagem[];
  if (!Array.isArray(lista) || !lista.length) return resposta(200, { enviados: 0, vencidas: 0, falhas: 0 });

  const vapid: Vapid = { publica: amb.vapidPub, chave: await chaveVapid(amb.vapidPub, amb.vapidPriv), sub: amb.sub };
  let enviados = 0, falhas = 0;
  const vencidas: string[] = [];
  await Promise.all(lista.map(async (m) => {
    try {
      const st = await enviarUm(m, vapid, buscar);
      if (st >= 200 && st < 300) enviados++;
      else if (st === 404 || st === 410) vencidas.push(m.endpoint);   // o navegador desligou esta inscrição
      else { falhas++; console.error('aviso recusado', st, new URL(m.endpoint).host); }
    } catch (e) { falhas++; console.error('aviso não saiu', String(e)); }
  }));
  if (vencidas.length) {
    const x = await buscar(amb.url + '/rest/v1/rpc/push_tirar_vencidas', {
      method: 'POST', headers: cabecalhosBanco(amb.chave), body: JSON.stringify({ p_segredo: segredo, p_endpoints: vencidas }),
    });
    if (!x.ok) console.error('push_tirar_vencidas', x.status, await x.text());
  }
  return resposta(200, { enviados, vencidas: vencidas.length, falhas });
}

type DenoMin = { serve: (h: (req: Request) => Promise<Response>) => void; env: { get: (k: string) => string | undefined } };
const D = (globalThis as unknown as { Deno?: DenoMin }).Deno;
if (D) D.serve((req) => tratar(req, ambiente((k) => D.env.get(k))));
