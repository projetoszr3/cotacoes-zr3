// Google Drive e Supabase "de mentira", em memória, para testar a função drive sem internet.
// Usado por drive-teste.mjs (e pela prévia do site). Só nomes genéricos de teste.

import { createHash } from 'node:crypto';

const PASTA = 'application/vnd.google-apps.folder';

/* Drive: uma árvore de arquivos em memória que responde às mesmas URLs da API v3 que a função usa. */
export function criarDriveFalso({ raizId = 'RAIZ0001', tokenValido = 'REFRESH-OK' } = {}) {
  const arqs = new Map();          // id -> {id,name,mimeType,parents,appProperties,createdTime,modifiedTime,trashed,bytes}
  const envios = new Map();        // upload_id -> metadados
  let seq = 0, relogio = Date.parse('2026-12-01T12:00:00Z');
  const chamadas = [], apagados = [];
  const novoId = p => (p || 'F') + String(++seq).padStart(6, '0');
  const tempo = () => new Date(relogio += 1000).toISOString();
  arqs.set(raizId, { id: raizId, name: 'ZR3 - COTAÇÃO', mimeType: PASTA, parents: ['root'], appProperties: {}, createdTime: tempo(), trashed: false });

  const pub = a => {
    const o = { id: a.id, name: a.name, mimeType: a.mimeType, parents: a.parents.slice(), appProperties: Object.assign({}, a.appProperties),
      createdTime: a.createdTime, modifiedTime: a.modifiedTime || a.createdTime, trashed: !!a.trashed,
      webViewLink: a.mimeType === PASTA ? `https://drive.google.com/drive/folders/${a.id}` : `https://drive.google.com/file/d/${a.id}/view` };
    if (a.bytes) { o.size = String(a.bytes.length); o.md5Checksum = createHash('md5').update(a.bytes).digest('hex'); }
    return o;
  };
  const resp = (status, corpo, headers = {}) => new Response(typeof corpo === 'string' || corpo instanceof Uint8Array ? corpo : JSON.stringify(corpo),
    { status, headers: Object.assign({ 'content-type': 'application/json' }, headers) });
  const autorizado = h => /^Bearer AT-/.test(h.get('authorization') || '');

  function filtrar(q) {
    const pai = (/'([^']+)' in parents/.exec(q) || [])[1];
    const mimeIgual = (/mimeType = '([^']+)'/.exec(q) || [])[1];
    const mimeDif = (/mimeType != '([^']+)'/.exec(q) || [])[1];
    const ap = /appProperties has \{ key='([^']+)' and value='([^']+)' \}/.exec(q);
    const semLixo = /trashed = false/.test(q);
    return [...arqs.values()].filter(a => (!pai || a.parents.includes(pai)) && (!mimeIgual || a.mimeType === mimeIgual) && (!mimeDif || a.mimeType !== mimeDif)
      && (!semLixo || !a.trashed) && (!ap || (a.appProperties || {})[ap[1]] === ap[2]));
  }

  async function fetchDrive(url, init = {}) {
    const u = new URL(url), h = new Headers(init.headers || {}), metodo = (init.method || 'GET').toUpperCase();
    chamadas.push(metodo + ' ' + u.pathname + (u.searchParams.get('uploadType') ? '?uploadType=' + u.searchParams.get('uploadType') : '') + (u.searchParams.get('alt') ? '?alt=media' : ''));
    if (u.host === 'oauth2.googleapis.com') {
      const p = new URLSearchParams(String(init.body || ''));
      if (p.get('refresh_token') !== tokenValido) return resp(400, { error: 'invalid_grant' });
      return resp(200, { access_token: 'AT-' + (++seq), expires_in: 3600 });
    }
    if (!autorizado(h)) return resp(401, { error: { code: 401 } });
    // envio resumable
    if (u.pathname === '/upload/drive/v3/files' && metodo === 'POST' && u.searchParams.get('uploadType') === 'resumable') {
      const id = 'UP' + (++seq);
      envios.set(id, { meta: JSON.parse(String(init.body || '{}')), mime: h.get('x-upload-content-type') });
      return resp(200, '', { location: `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=${id}` });
    }
    if (u.pathname === '/upload/drive/v3/files' && metodo === 'PUT') {
      const e = envios.get(u.searchParams.get('upload_id'));
      if (!e) return resp(404, { error: 'sem envio' });
      envios.delete(u.searchParams.get('upload_id'));
      const bytes = new Uint8Array(init.body instanceof ArrayBuffer ? init.body : init.body.buffer ? init.body : await new Response(init.body).arrayBuffer());
      const a = { id: novoId('F'), name: e.meta.name, mimeType: e.meta.mimeType || e.mime, parents: e.meta.parents || [], appProperties: e.meta.appProperties || {}, createdTime: tempo(), trashed: false, bytes };
      arqs.set(a.id, a);
      return resp(200, pub(a));
    }
    let m;
    if (u.pathname === '/drive/v3/files' && metodo === 'GET') {
      let l = filtrar(u.searchParams.get('q') || '');
      const ord = u.searchParams.get('orderBy') || '';
      if (/createdTime/.test(ord)) l.sort((x, y) => x.createdTime.localeCompare(y.createdTime) * (/desc/.test(ord) ? -1 : 1));
      return resp(200, { files: l.map(pub) });
    }
    if (u.pathname === '/drive/v3/files' && metodo === 'POST') {
      const meta = JSON.parse(String(init.body || '{}'));
      const a = { id: novoId(meta.mimeType === PASTA ? 'P' : 'F'), name: meta.name, mimeType: meta.mimeType, parents: meta.parents || [], appProperties: meta.appProperties || {}, createdTime: tempo(), trashed: false };
      arqs.set(a.id, a);
      return resp(200, pub(a));
    }
    // leitor do Google: copiar como Documento Google (OCR) -> exportar texto -> apagar
    if ((m = /^\/drive\/v3\/files\/([^/]+)\/copy$/.exec(u.pathname)) && metodo === 'POST') {
      const o = arqs.get(decodeURIComponent(m[1]));
      if (!o) return resp(404, { error: { code: 404 } });
      const meta = JSON.parse(String(init.body || '{}'));
      const a = { id: novoId('D'), name: meta.name, mimeType: meta.mimeType, parents: meta.parents || [], appProperties: {}, createdTime: tempo(), trashed: false, texto: o.ocr || '' };
      arqs.set(a.id, a);
      return resp(200, { id: a.id });
    }
    if ((m = /^\/drive\/v3\/files\/([^/]+)\/export$/.exec(u.pathname))) {
      const a = arqs.get(decodeURIComponent(m[1]));
      if (!a) return resp(404, { error: 'não achou' });
      if (u.searchParams.get('mimeType') === 'text/plain') return new Response(a.texto || '', { status: 200, headers: { 'content-type': 'text/plain' } });
      return new Response(new TextEncoder().encode('%PDF-exportado ' + a.name), { status: 200, headers: { 'content-type': 'application/pdf' } });
    }
    if ((m = /^\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname))) {
      const a = arqs.get(decodeURIComponent(m[1]));
      if (!a) return resp(404, { error: { code: 404 } });
      if (metodo === 'GET' && u.searchParams.get('alt') === 'media') {
        if (!a.bytes) return resp(403, { error: 'sem conteúdo' });
        return new Response(a.bytes, { status: 200, headers: { 'content-type': a.mimeType } });
      }
      if (metodo === 'GET') return resp(200, pub(a));
      if (metodo === 'DELETE') { arqs.delete(a.id); apagados.push(a.name); return new Response(null, { status: 204 }); }
      if (metodo === 'PATCH') {
        const corpo = JSON.parse(String(init.body || '{}'));
        if (corpo.name) a.name = corpo.name;
        if (corpo.appProperties) a.appProperties = Object.assign({}, a.appProperties, corpo.appProperties);
        if ('trashed' in corpo) a.trashed = !!corpo.trashed;
        const add = u.searchParams.get('addParents'), rem = u.searchParams.get('removeParents');
        if (rem) a.parents = a.parents.filter(p => !rem.split(',').includes(p));
        if (add) a.parents.push(add);
        a.modifiedTime = tempo();
        return resp(200, pub(a));
      }
    }
    return resp(404, { error: 'rota não existe no Drive falso: ' + metodo + ' ' + u.pathname });
  }

  /* ajudantes dos testes */
  function criar(nome, paiId, { mime = 'application/pdf', bytes = '%PDF-1.4 teste', pasta = false, app = {}, ocr = '' } = {}) {
    const a = { id: novoId(pasta ? 'P' : 'F'), name: nome, mimeType: pasta ? PASTA : mime, parents: [paiId], appProperties: app, createdTime: tempo(), trashed: false, ocr,
      bytes: pasta ? null : (bytes instanceof Uint8Array ? bytes : new TextEncoder().encode(bytes)) };
    arqs.set(a.id, a);
    return a;
  }
  const filhos = id => [...arqs.values()].filter(a => a.parents.includes(id) && !a.trashed);
  const achar = (paiId, nome) => filhos(paiId).filter(a => a.name === nome);
  const arvore = (id = raizId, n = 0) => filhos(id).sort((a, b) => a.name.localeCompare(b.name))
    .map(a => '  '.repeat(n) + (a.mimeType === PASTA ? '[' + a.name + ']' : a.name) + '\n' + (a.mimeType === PASTA ? arvore(a.id, n + 1) : '')).join('');
  const naLixeira = () => [...arqs.values()].filter(a => a.trashed);
  return { fetch: fetchDrive, raizId, arqs, chamadas, apagados, criar, filhos, achar, arvore, naLixeira, PASTA };
}

/* Supabase: /auth/v1/user e /rest/v1/{equipe,obras} conferindo o token de quem chama (como as regras do banco). */
export function criarSupabaseFalso({ base = 'https://teste.supabase.co', pessoas = {}, obras = [], semCodigo = false, servico = 'SR', cotacoes = [], auto = null } = {}) {
  // servico = a service_role (só a função usa: arrumação automática); cotacoes = [{id, doc}]; auto = a linha da tabela drive_auto
  // pessoas: token -> {id, papel, obra_id}; obras: [{obra_id, nome, codigo?}]; semCodigo = banco sem a coluna "codigo" (drive-pastas.sql não rodou)
  const resp = (status, corpo) => new Response(JSON.stringify(corpo), { status, headers: { 'content-type': 'application/json' } });
  async function fetchSb(url, init = {}) {
    const u = new URL(url), h = new Headers(init.headers || {});
    const tk = (h.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const p = pessoas[tk];
    if (!h.get('apikey')) return resp(401, { message: 'No API key found in request' });
    if (u.pathname === '/auth/v1/user') return p ? resp(200, { id: p.id, email: p.id + '@zr3.local' }) : resp(401, { msg: 'invalid JWT' });
    if (tk === servico && h.get('apikey') === servico) {
      const campos = (u.searchParams.get('select') || '*').split(',');
      if (u.pathname === '/rest/v1/obras') { const oid = (u.searchParams.get('obra_id') || '').replace(/^eq\./, '');
        return resp(200, obras.filter(o => !oid || o.obra_id === oid).map(o => Object.fromEntries(campos.map(c => [c, o[c] == null ? null : o[c]])))); }
      if (u.pathname === '/rest/v1/orcamentos') return resp(200, []);
      if (u.pathname === '/rest/v1/cotacoes') {
        let l = cotacoes.slice();
        const st = u.searchParams.get('doc->>status'), an = u.searchParams.get('doc->>anexos');
        if (st) { const v = /^in\.\((.*)\)$/.exec(st)[1].split(','); l = l.filter(c => v.includes(c.doc.status)); }
        if (an) { const v = an.replace(/^ilike\./, '').replace(/\*/g, ''); l = l.filter(c => JSON.stringify(c.doc.anexos || {}).includes(v)); }
        if (u.searchParams.get('limit')) l = l.slice(0, Number(u.searchParams.get('limit')));
        return resp(200, l.map(c => Object.fromEntries(campos.map(k => [k, c[k]]))));
      }
      if (u.pathname === '/rest/v1/drive_auto') {
        if (!auto) return resp(404, { code: 'PGRST205', message: 'tabela drive_auto não existe' });
        if ((init.method || 'GET') === 'GET') return resp(200, [Object.fromEntries(campos.map(c => [c, auto[c]]))]);
        const corpo = JSON.parse(String(init.body || '{}'));
        const or = u.searchParams.get('or');
        if (or) {
          const lt = (/rodando_ate\.lt\."([^"]+)"/.exec(or) || [])[1];
          const livre = auto.rodando_ate == null || (lt && auto.rodando_ate < lt);
          if (!livre) return resp(200, []);
        }
        Object.assign(auto, corpo);
        return resp(200, [Object.assign({}, auto)]);
      }
      return resp(404, { message: 'rota não existe no Supabase falso (serviço)' });
    }
    if (!p) return resp(401, { message: 'JWT expired' });
    if (u.pathname === '/rest/v1/equipe') {
      const uid = (u.searchParams.get('user_id') || '').replace(/^eq\./, '');
      return resp(200, uid === p.id && p.papel ? [{ papel: p.papel, obra_id: p.obra_id || null }] : []);   // cada um lê só a própria linha
    }
    if (u.pathname === '/rest/v1/obras') {
      const oid = (u.searchParams.get('obra_id') || '').replace(/^eq\./, '');
      const campos = (u.searchParams.get('select') || 'nome').split(',');
      if (semCodigo && campos.includes('codigo')) return resp(400, { code: '42703', message: 'column obras.codigo does not exist' });
      return resp(200, obras.filter(o => o.obra_id === oid).map(o => Object.fromEntries(campos.map(c => [c, o[c] == null ? null : o[c]]))));
    }
    if (u.pathname === '/rest/v1/orcamentos') return resp(200, []);
    return resp(404, { message: 'rota não existe no Supabase falso' });
  }
  return { fetch: fetchSb, base };
}

/* junta os dois num fetch só */
export function fetchJunto(drive, sb) {
  return (url, init) => String(url).startsWith(sb.base) ? sb.fetch(url, init) : drive.fetch(url, init);
}
