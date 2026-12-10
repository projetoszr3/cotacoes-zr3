// Cheki e Supabase de mentira para os testes da função entrar-cheki (sem internet).
// Os nomes, e-mails e ids são inventados.

const json = (st, obj, extra = {}) => new Response(obj == null ? null : JSON.stringify(obj), {
  status: st, headers: Object.assign({ 'content-type': 'application/json' }, extra) });

/* ---------- Cheki ----------
   pessoas: { email: { senha, id, nome, tenant, status, perms[], cargos[], setor, grupo, obras[]|undefined } }
   O /enterprises só responde a quem tem settings:manage (como no Cheki de verdade). */
export function criarChekiFalso({ base, pessoas, demora = 0, fora = false }) {
  const tokens = new Map();              // token -> email
  const sessoes = new Set();             // refresh tokens vivos
  const pedidos = [];                    // {metodo, caminho, corpo, auth, cookie}
  let n = 0;
  async function atender(url, init = {}) {
    const u = new URL(url);
    const caminho = u.pathname.slice(new URL(base).pathname.replace(/\/$/, '').length);
    const corpo = init.body ? String(init.body) : '';
    const hdr = new Headers(init.headers || {});
    pedidos.push({ metodo: init.method || 'GET', caminho, corpo, auth: hdr.get('authorization'), cookie: hdr.get('cookie'), url });
    if (fora) throw new TypeError('fetch failed');
    if (demora) await new Promise((ok, falha) => {
      const t = setTimeout(ok, demora);
      if (init.signal) init.signal.addEventListener('abort', () => { clearTimeout(t); falha(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
    });
    const quem = () => tokens.get(String(hdr.get('authorization') || '').replace(/^Bearer /, ''));
    if (caminho === '/v1/internal/auth/login' && init.method === 'POST') {
      let b; try { b = JSON.parse(corpo); } catch (_) { return json(400, { code: 'invalid_body' }); }
      if (!b.email || !b.password) return json(422, { code: 'validation_failed' });
      const p = pessoas[String(b.email).toLowerCase()];
      if (!p || p.senha !== b.password) return json(401, { code: 'invalid_credentials', detail: 'invalid email or password' });
      if (p.status && p.status !== 'ACTIVE') return json(403, { code: 'account_inactive' });
      const at = 'cheki-at-' + (++n), rt = 'cheki-rt-' + n;
      tokens.set(at, String(b.email).toLowerCase()); sessoes.add(rt);
      const h = new Headers({ 'content-type': 'application/json' });
      h.append('set-cookie', `access_token=${at}; Path=/; Max-Age=900; HttpOnly; Secure; SameSite=Lax`);
      h.append('set-cookie', `refresh_token=${rt}; Path=/; HttpOnly; Secure; SameSite=Lax`);
      return new Response(JSON.stringify({ access_token: at, token_type: 'Bearer', expires_in: 900,
        user: { id: p.id, tenant_id: p.tenant, name: p.nome, email: b.email, permissions: p.perms } }), { status: 200, headers: h });
    }
    if (caminho === '/v1/internal/auth/logout' && init.method === 'POST') {
      const m = /refresh_token=([^;]+)/.exec(hdr.get('cookie') || '');
      if (m) sessoes.delete(m[1]);
      return new Response(null, { status: 204 });
    }
    const em = quem();
    if (!em) return json(401, { code: 'missing_token' });
    const p = pessoas[em];
    if (caminho === '/v1/internal/auth/me') {
      if (p.meFalha) return json(500, { code: 'internal' });
      return json(200, { id: p.id, tenant_id: p.tenant, name: p.nome, email: em, permissions: p.perms, last_seen_release_version: null });
    }
    let m = /^\/v1\/internal\/users\/([^/]+)$/.exec(caminho);
    if (m) {
      const alvo = Object.entries(pessoas).find(([, x]) => x.id === m[1]);
      if (!alvo) return json(404, { code: 'not_found' });
      const [e2, x] = alvo;
      return json(200, { id: x.id, tenant_id: x.tenant, name: x.nome, email: e2, status: x.status || 'ACTIVE',
        sector_name: x.setor || null, role_names: x.cargos || [], access_group: x.grupo || 'NONE' });
    }
    m = /^\/v1\/internal\/users\/([^/]+)\/enterprises$/.exec(caminho);
    if (m) {
      if (!(p.perms || []).includes('settings:manage')) return json(403, { code: 'forbidden' });
      const alvo = Object.values(pessoas).find(x => x.id === m[1]);
      return json(200, { data: (alvo && alvo.obras || []).map(o => ({ id: o.id, name: o.name, active: o.active !== false })) });
    }
    return json(404, { code: 'not_found' });
  }
  return { atender, pedidos, sessoes, tokens };
}

/* ---------- Supabase (admin + as 3 funções do cheki.sql, em memória) ---------- */
export function criarSupabaseFalso({ base, chave, usuarios = [], equipe = [], regras = [], obras = [] }) {
  const st = { usuarios: usuarios.map(u => Object.assign({}, u)), equipe: equipe.map(e => Object.assign({ cheki_fixo: false, bloqueado: false }, e)),
    regras, obras, acessos: new Map(), tentativas: [], links: new Map(), sessoes: [] };
  const pedidos = [];
  let n = 0;
  const pessoaDe = (em) => {
    const e = st.equipe.find(x => x.cheki_email && x.cheki_email.toLowerCase() === em);
    if (e) {
      const u = st.usuarios.find(x => x.id === e.user_id);
      return { user_id: e.user_id, auth_email: u.email, tem_linha: true, ligado: true, papel: e.papel, obra_id: e.obra_id || null,
        nome: e.nome, cargo: e.cargo || null, cheki_fixo: !!e.cheki_fixo, bloqueado: !!e.bloqueado };
    }
    const u = st.usuarios.find(x => x.email.toLowerCase() === em);
    if (!u) return null;
    const l = st.equipe.find(x => x.user_id === u.id);
    return { user_id: u.id, auth_email: u.email, tem_linha: !!l, ligado: !!(l && l.cheki_email), papel: l ? l.papel : null,
      obra_id: l ? l.obra_id || null : null, nome: l ? l.nome : null, cargo: l ? l.cargo || null : null,
      cheki_fixo: !!(l && l.cheki_fixo), bloqueado: !!(l && l.bloqueado) };
  };
  const rpcs = {
    cheki_freio({ p_chave_email, p_chave_ip, p_acao }) {
      if (p_acao === 'falhou') st.tentativas.push(p_chave_email, p_chave_ip);
      if (p_acao === 'acertou') st.tentativas = st.tentativas.filter(c => c !== p_chave_email);
      const ne = st.tentativas.filter(c => c === p_chave_email).length, ni = st.tentativas.filter(c => c === p_chave_ip).length;
      return { travado: ne >= 5 || ni >= 20, email: ne, ip: ni };
    },
    cheki_contexto({ p_email }) {
      return { pessoa: pessoaDe(String(p_email).toLowerCase()), regras: st.regras.filter(r => r.ativo !== false),
        obras: st.obras.filter(o => o.cheki_enterprise_id) };
    },
    cheki_gravar({ p }) {
      const lib = p.resultado === 'liberado';
      if (lib) {
        let l = st.equipe.find(x => x.user_id === p.user_id);
        if (!l) { l = { user_id: p.user_id, nome: p.nome, cargo: p.cargo || null, papel: p.papel, obra_id: p.papel === 'obra' ? p.obra_id : null, cheki_fixo: false, bloqueado: false }; st.equipe.push(l); }
        else if (!(l.cheki_fixo || !l.cheki_email)) { l.papel = p.papel; l.obra_id = p.papel === 'obra' ? p.obra_id : null; }
        else if (!l.cheki_email) l.cheki_fixo = true;
        l.cheki_email = p.email; l.cheki_id = p.cheki_id; l.valido_ate = p.valido_ate;
      } else if (p.user_id) {
        const l = st.equipe.find(x => x.user_id === p.user_id && x.cheki_email);
        if (l) l.valido_ate = 'agora';
      }
      st.acessos.set(p.email, Object.assign({}, p));
      return null;
    },
  };
  async function atender(url, init = {}) {
    const u = new URL(url);
    const hdr = new Headers(init.headers || {});
    const corpo = init.body ? JSON.parse(String(init.body)) : null;
    pedidos.push({ caminho: u.pathname, corpo: init.body ? String(init.body) : '' });
    if (hdr.get('apikey') !== chave) return json(401, { message: 'Invalid API key' });
    let m = /^\/rest\/v1\/rpc\/(\w+)$/.exec(u.pathname);
    if (m) {
      if (!rpcs[m[1]]) return json(404, { code: 'PGRST202' });
      return json(200, rpcs[m[1]](corpo));
    }
    if (u.pathname === '/auth/v1/admin/users' && init.method === 'POST') {
      if (st.usuarios.some(x => x.email.toLowerCase() === corpo.email)) return json(422, { code: 'email_exists' });
      const novo = { id: '00000000-0000-4000-8000-' + String(++n).padStart(12, '0'), email: corpo.email, user_metadata: corpo.user_metadata, app_metadata: corpo.app_metadata };
      st.usuarios.push(novo);
      return json(200, novo);
    }
    if (u.pathname === '/auth/v1/admin/generate_link') {
      const us = st.usuarios.find(x => x.email.toLowerCase() === String(corpo.email).toLowerCase());
      if (!us || corpo.type !== 'magiclink') return json(422, { code: 'bad' });
      const h = 'hash-' + (++n);
      st.links.set(h, us.id);
      return json(200, Object.assign({}, us, { action_link: 'https://x/verify?token=' + h, email_otp: '123456', hashed_token: h, verification_type: 'magiclink', redirect_to: '' }));
    }
    if (u.pathname === '/auth/v1/verify') {
      const id = st.links.get(corpo.token_hash);
      if (!id || corpo.type !== 'magiclink') return json(403, { code: 'otp_expired' });
      st.links.delete(corpo.token_hash);
      const s = { access_token: 'sb-at-' + id, refresh_token: 'sb-rt-' + (++n), expires_in: 3600, expires_at: 1, token_type: 'bearer', user: { id } };
      st.sessoes.push(s);
      return json(200, s);
    }
    return json(404, {});
  }
  return { atender, st, pedidos };
}

export function fetchJunto(cheki, chekiBase, sb, sbBase) {
  return (url, init) => {
    const s = String(url);
    if (s.startsWith(chekiBase)) return cheki.atender(s, init);
    if (s.startsWith(sbBase)) return sb.atender(s, init);
    return Promise.reject(new TypeError('fetch failed: ' + s));
  };
}
