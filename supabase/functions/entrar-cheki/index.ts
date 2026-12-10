// Cotações ZR3 — Edge Function "entrar-cheki": entra no Cotações com o e-mail e a senha do Cheki.
//
// Quem chama: a tela de entrada do site (POST {email, senha}, por HTTPS).
// O que faz:
//   1. Confere o freio de tentativas erradas (tabela cheki_tentativas; o Cheki não tem freio no login).
//   2. Entra no Cheki pelo endereço HTTPS do site do Cheki (CHEKI_URL, padrão
//      https://www.zr3-checklist.com.br/api, que repassa para a API). Nunca manda senha por http://.
//   3. Com o token do Cheki lê: /v1/internal/auth/me (id, e-mail, nome, permissões),
//      /v1/internal/users/{id} (cargo, setor, grupo de acesso) e as obras da pessoa
//      (/v1/internal/users/{id}/enterprises: o Cheki só mostra a quem tem settings:manage;
//      para os outros, só com a conta de leitura opcional CHEKI_LEITOR_*). Depois sai do Cheki
//      (logout) e esquece o token. A senha não é guardada nem escrita em log.
//   4. Decide o papel pelas regras do banco (supabase/cheki.sql). Sem regra: NÃO entra.
//   5. Garante o login do Supabase com o mesmo e-mail (ou o login antigo ligado a ele),
//      grava o papel na tabela equipe e devolve uma sessão do Supabase (link mágico gerado e
//      confirmado aqui dentro; nenhum e-mail é enviado).
//
// Segredos (Supabase → Edge Functions → Secrets), nunca no repositório:
//   CHEKI_URL             opcional; padrão https://www.zr3-checklist.com.br/api (tem de ser https://)
//   CHEKI_TENANT_ID       opcional, recomendado: id da ZR3 no Cheki; quem for de outra empresa não entra
//   CHEKI_DOMINIOS        opcional: só e-mails destes domínios (ex.: zr3.com.br,zr3empreendimentos.com.br)
//   CHEKI_LEITOR_EMAIL    opcional: conta do Cheki com settings:manage, só para ler as obras de cada pessoa
//   CHEKI_LEITOR_SENHA    opcional: a senha dessa conta
//   CHEKI_TEMPO_MS        opcional; padrão 8000 (tempo máximo de cada chamada ao Cheki)
//   ENTRAR_ORIGENS        opcional: outros endereços do site, separados por vírgula
// O Supabase já põe sozinho SUPABASE_URL e a chave secreta (SUPABASE_SERVICE_ROLE_KEY / SUPABASE_SECRET_KEYS).
// Ao publicar: nome entrar-cheki e Verify JWT DESLIGADO (quem chama ainda não tem login).

const ORIGENS = ['https://projetoszr3.github.io'];
const CHEKI_PADRAO = 'https://www.zr3-checklist.com.br/api';
const PAPEIS_REGRA = ['compras', 'diretoria', 'gerente_obras', 'obra'];
const PAPEIS = PAPEIS_REGRA.concat('dev');
const FORCA: Record<string, number> = { diretoria: 0, compras: 1, gerente_obras: 2, obra: 3 };

export const MSG = {
  campos: 'Digite o e-mail e a senha do Cheki.',
  senha: 'E-mail ou senha incorretos.',
  semAcesso: 'Seu acesso ao Cotações ainda não foi liberado. Fale com o Pedro.',
  freio: 'Muitas tentativas erradas. Espere 15 minutos e tente de novo.',
  fora: 'O Cheki não respondeu. Tente de novo em alguns minutos.',
  erro: 'Não foi possível entrar agora. Tente de novo em alguns minutos.',
  origem: 'Endereço não permitido.',
};

export type Regra = { id: number, tipo: string, valor: string, papel: string, todas_obras?: boolean, obra_id?: string | null, prioridade?: number };
export type ObraLig = { obra_id: string, ativa?: boolean, cheki_enterprise_id: string };
export type Pessoa = {
  user_id: string, auth_email: string, tem_linha: boolean, ligado: boolean,
  papel: string | null, obra_id: string | null, nome?: string | null, cargo?: string | null,
  cheki_fixo: boolean, bloqueado: boolean,
};
export type DoCheki = {
  email?: string,
  permissoes: string[], cargos: string[], setor: string | null, grupo: string | null,
  obras: { id: string, name?: string, active?: boolean }[] | null,   // null = o Cheki não mostrou
};
export type Decisao =
  | { ok: true, papel: string, obra_id: string | null, motivo: 'regra' | 'fixo', regra_id?: number }
  | { ok: false, motivo: 'bloqueado' | 'sem_regra' | 'sem_obra' | 'varias_obras' | 'obra_desconhecida' };

type Deps = {
  env: (k: string) => string | undefined,
  fetch: typeof fetch,
  agora?: () => number,
  log?: (linha: string) => void,
};

function erro(status: number, msg: string): Error {
  return Object.assign(new Error(msg), { status });
}
export const normal = (s: unknown) => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

/* ---------- a decisão (pura: testada sem rede) ---------- */
export function decidir(cheki: DoCheki, regras: Regra[], obras: ObraLig[], pessoa: Pessoa | null): Decisao {
  if (pessoa && pessoa.bloqueado) return { ok: false, motivo: 'bloqueado' };
  // papel escolhido pelo Pedro (fixo) ou linha que já existia antes do Cheki: o Cheki só confirma quem é
  if (pessoa && pessoa.tem_linha && pessoa.papel && PAPEIS.includes(pessoa.papel) && (pessoa.cheki_fixo || !pessoa.ligado)) {
    return { ok: true, papel: pessoa.papel, obra_id: pessoa.papel === 'obra' ? (pessoa.obra_id || null) : null, motivo: 'fixo' };
  }
  const tem = (lista: string[], v: string) => lista.some(x => normal(x) === v);
  const serve = (r: Regra) => {
    const v = normal(r.valor);
    if (!v || !PAPEIS_REGRA.includes(r.papel)) return false;
    if (r.tipo === 'cargo') return tem(cheki.cargos, v);
    if (r.tipo === 'permissao') return tem(cheki.permissoes, v);
    if (r.tipo === 'setor') return normal(cheki.setor) === v;
    if (r.tipo === 'grupo') return normal(cheki.grupo) === v;
    if (r.tipo === 'email') return !!cheki.email && normal(cheki.email) === v;
    return false;
  };
  const boas = regras.filter(serve).sort((a, b) =>
    (a.prioridade ?? 100) - (b.prioridade ?? 100) || FORCA[a.papel] - FORCA[b.papel] || a.id - b.id);
  if (!boas.length) return { ok: false, motivo: 'sem_regra' };
  const r = boas[0];
  if (r.papel !== 'obra') return { ok: true, papel: r.papel, obra_id: null, motivo: 'regra', regra_id: r.id };
  if (r.obra_id) return { ok: true, papel: 'obra', obra_id: r.obra_id, motivo: 'regra', regra_id: r.id };
  if (r.todas_obras) return { ok: true, papel: 'obra', obra_id: null, motivo: 'regra', regra_id: r.id };
  if (!cheki.obras) return { ok: false, motivo: 'obra_desconhecida' };
  const ids = new Set(cheki.obras.filter(o => o && o.active !== false).map(o => normal(o.id)));
  const minhas = [...new Set(obras.filter(o => o.ativa !== false && ids.has(normal(o.cheki_enterprise_id))).map(o => o.obra_id))];
  if (!minhas.length) return { ok: false, motivo: 'sem_obra' };
  if (minhas.length > 1) return { ok: false, motivo: 'varias_obras' };
  return { ok: true, papel: 'obra', obra_id: minhas[0], motivo: 'regra', regra_id: r.id };
}

/* o login vale até a próxima meia-noite de Brasília (a mesma regra do Cheki); ou CHEKI_VALIDADE_HORAS */
export function validoAte(agora: number, horas?: number): string {
  if (horas && horas > 0) return new Date(agora + horas * 3600 * 1000).toISOString();
  const brt = new Date(agora - 3 * 3600 * 1000);
  const meiaNoite = Date.UTC(brt.getUTCFullYear(), brt.getUTCMonth(), brt.getUTCDate() + 1, 3, 0, 0);
  return new Date(meiaNoite).toISOString();
}

async function sha256(s: string): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return Array.from(h, b => b.toString(16).padStart(2, '0')).join('');
}

/* pega um cookie dos Set-Cookie da resposta (para sair do Cheki depois) */
function cookie(r: Response, nome: string): string | null {
  const h = r.headers as Headers & { getSetCookie?: () => string[] };
  const lista = typeof h.getSetCookie === 'function' ? h.getSetCookie() : (r.headers.get('set-cookie') || '').split(/,(?=\s*[A-Za-z_]+=)/);
  for (const c of lista) {
    const m = new RegExp('^\\s*' + nome + '=([^;]*)').exec(c);
    if (m && m[1]) return m[1];
  }
  return null;
}

/* ---------- a função ---------- */
export function criarApp(deps: Deps) {
  const env = (k: string) => (deps.env(k) || '').trim();
  const agora = deps.agora || (() => Date.now());
  const log = deps.log || ((l: string) => console.log(l));
  const registrar = (o: Record<string, unknown>) => log(JSON.stringify(Object.assign({ evt: 'entrar-cheki' }, o)));

  function origemOk(origem: string | null): boolean {
    if (!origem) return false;
    const extra = env('ENTRAR_ORIGENS').split(',').map(s => s.trim()).filter(Boolean);
    return ORIGENS.includes(origem) || extra.includes(origem) || /^http:\/\/127\.0\.0\.1(:\d+)?$/.test(origem);
  }
  function cors(origem: string | null): Record<string, string> {
    const h: Record<string, string> = {
      'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info',
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-max-age': '3600',
      'vary': 'Origin',
      'cache-control': 'no-store',
    };
    if (origemOk(origem)) h['access-control-allow-origin'] = origem as string;
    return h;
  }

  /* --- chamadas com tempo máximo --- */
  const tempo = () => { const n = Number(env('CHEKI_TEMPO_MS')); return n > 0 ? n : 8000; };
  async function buscar(url: string, init: RequestInit, ms: number): Promise<Response> {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    try { return await deps.fetch(url, Object.assign({}, init, { signal: ctl.signal })); }
    finally { clearTimeout(t); }
  }

  /* --- Cheki --- */
  function chekiBase(): string {
    const b = (env('CHEKI_URL') || CHEKI_PADRAO).replace(/\/+$/, '');
    let u: URL;
    try { u = new URL(b); } catch (_) { throw erro(503, MSG.erro); }
    const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
    if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw erro(503, MSG.erro);   // senha só por HTTPS
    return b;
  }
  async function chekiLogin(email: string, senha: string): Promise<{ st: number, token?: string, acesso?: string | null, refresh?: string | null }> {
    let r: Response;
    try {
      r = await buscar(chekiBase() + '/v1/internal/auth/login', {
        method: 'POST', headers: { 'content-type': 'application/json', 'accept': 'application/json' },
        body: JSON.stringify({ email, password: senha }), redirect: 'error',
      }, tempo());
    } catch (e: any) {
      if (e && e.status) throw e;
      return { st: 0 };
    }
    if (r.status !== 200) { try { await r.arrayBuffer(); } catch (_) { /* sem corpo */ } return { st: r.status }; }
    let j: any = null;
    try { j = await r.json(); } catch (_) { /* corpo ruim */ }
    if (!j || typeof j.access_token !== 'string' || !j.access_token) return { st: 502 };
    return { st: 200, token: j.access_token, acesso: cookie(r, 'access_token'), refresh: cookie(r, 'refresh_token') };
  }
  async function chekiGet(caminho: string, token: string): Promise<{ st: number, j: any }> {
    try {
      const r = await buscar(chekiBase() + caminho, { headers: { authorization: 'Bearer ' + token, accept: 'application/json' }, redirect: 'error' }, tempo());
      if (r.status !== 200) { try { await r.arrayBuffer(); } catch (_) { /* nada */ } return { st: r.status, j: null }; }
      return { st: 200, j: await r.json().catch(() => null) };
    } catch (_) { return { st: 0, j: null }; }
  }
  async function chekiSair(s: { acesso?: string | null, refresh?: string | null }) {
    if (!s.refresh) return;   // sem o cookie, a sessão do Cheki morre sozinha à meia-noite
    try {
      const c = (s.acesso ? 'access_token=' + s.acesso + '; ' : '') + 'refresh_token=' + s.refresh;
      const r = await buscar(chekiBase() + '/v1/internal/auth/logout', { method: 'POST', headers: { cookie: c }, redirect: 'error' }, 3000);
      try { await r.arrayBuffer(); } catch (_) { /* nada */ }
    } catch (_) { /* melhor esforço */ }
  }
  async function obrasDoCheki(id: string, token: string, perms: string[]): Promise<DoCheki['obras']> {
    const caminho = '/v1/internal/users/' + encodeURIComponent(id) + '/enterprises';
    const lista = (j: any) => Array.isArray(j && j.data) ? j.data.filter((o: any) => o && typeof o.id === 'string') : null;
    if (perms.includes('settings:manage')) {
      const r = await chekiGet(caminho, token);
      if (r.st === 200) return lista(r.j);
    }
    const le = env('CHEKI_LEITOR_EMAIL'), ls = deps.env('CHEKI_LEITOR_SENHA') || '';
    if (!le || !ls) return null;
    const s = await chekiLogin(le, ls);
    if (s.st !== 200 || !s.token) { registrar({ aviso: 'conta de leitura do Cheki não entrou', st: s.st }); return null; }
    try {
      const r = await chekiGet(caminho, s.token);
      return r.st === 200 ? lista(r.j) : null;
    } finally { await chekiSair(s); }
  }

  /* --- Supabase (chave secreta, só aqui dentro) --- */
  function chaveSecreta(): string {
    let c = env('SUPABASE_SERVICE_ROLE_KEY');
    if (!c) { try { const j = JSON.parse(env('SUPABASE_SECRET_KEYS') || '{}'); c = String(j.default || Object.values(j)[0] || ''); } catch (_) { /* nada */ } }
    return c;
  }
  const sbBase = () => env('SUPABASE_URL').replace(/\/+$/, '');
  function cab(): Record<string, string> {
    const c = chaveSecreta();
    const h: Record<string, string> = { apikey: c, 'content-type': 'application/json' };
    if (c.startsWith('eyJ')) h.authorization = 'Bearer ' + c;   // chave antiga (JWT)
    return h;
  }
  async function sb(caminho: string, corpo: unknown): Promise<any> {
    const r = await buscar(sbBase() + caminho, { method: 'POST', headers: cab(), body: JSON.stringify(corpo) }, 10000);
    const t = await r.text();
    if (!r.ok) throw Object.assign(new Error('supabase ' + caminho + ' ' + r.status), { sb: r.status, corpo: t.slice(0, 300) });
    return t ? JSON.parse(t) : null;
  }
  const rpc = (fn: string, args: Record<string, unknown>) => sb('/rest/v1/rpc/' + fn, args);

  async function garantirUsuario(email: string, nome: string, chekiId: string, p: Pessoa | null): Promise<{ id: string, email: string }> {
    if (p && p.user_id) return { id: p.user_id, email: p.auth_email };
    try {
      const u = await sb('/auth/v1/admin/users', {
        email, email_confirm: true,
        user_metadata: { nome },
        app_metadata: { cheki: true, cheki_id: chekiId },
      });
      const id = u && (u.id || (u.user && u.user.id));
      if (!id) throw new Error('admin/users sem id');
      return { id, email };
    } catch (e: any) {
      if (e && (e.sb === 422 || e.sb === 409)) {   // criado por outra entrada ao mesmo tempo
        const c = await rpc('cheki_contexto', { p_email: email });
        if (c && c.pessoa && c.pessoa.user_id) return { id: c.pessoa.user_id, email: c.pessoa.auth_email };
      }
      throw e;
    }
  }
  async function sessao(emailAuth: string): Promise<any> {
    const l = await sb('/auth/v1/admin/generate_link', { type: 'magiclink', email: emailAuth });
    const hash = l && (l.hashed_token || (l.properties && l.properties.hashed_token));
    if (!hash) throw new Error('generate_link sem hashed_token');
    const s = await sb('/auth/v1/verify', { type: 'magiclink', token_hash: hash });
    if (!s || !s.access_token || !s.refresh_token) throw new Error('verify sem sessão');
    return s;
  }

  /* --- o pedido --- */
  return async function atender(req: Request): Promise<Response> {
    const origem = req.headers.get('origin');
    const h = cors(origem);
    const json = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), {
      status, headers: Object.assign({}, h, { 'content-type': 'application/json; charset=utf-8' }) });
    if (!origemOk(origem)) return json({ erro: MSG.origem }, 403);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
    if (req.method !== 'POST') return json({ erro: 'Use POST.' }, 405);
    if (!sbBase() || !chaveSecreta()) { registrar({ erro: 'faltam SUPABASE_URL ou a chave secreta' }); return json({ erro: MSG.erro }, 503); }

    let email = '', senha = '';
    try {
      const t = await req.text();
      if (t.length > 4096) return json({ erro: MSG.campos }, 400);
      const b = JSON.parse(t);
      email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
      senha = typeof b.senha === 'string' ? b.senha : '';
    } catch (_) { return json({ erro: MSG.campos }, 400); }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !senha || senha.length > 200) return json({ erro: MSG.campos }, 400);

    const dominios = env('CHEKI_DOMINIOS').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
    if (dominios.length && !dominios.includes(email.split('@')[1])) {
      registrar({ resultado: 'negado', motivo: 'dominio' });
      return json({ erro: MSG.semAcesso }, 403);
    }

    try {
      const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || req.headers.get('cf-connecting-ip') || 'sem-ip';
      const ce = 'e:' + await sha256(email), ci = 'i:' + await sha256(ip);
      const fr = await rpc('cheki_freio', { p_chave_email: ce, p_chave_ip: ci, p_acao: 'conferir' });
      if (fr && fr.travado) { registrar({ resultado: 'freio' }); return json({ erro: MSG.freio }, 429); }

      /* 1) Cheki: entra, lê e sai */
      const login = await chekiLogin(email, senha);
      senha = '';
      if (login.st === 401 || login.st === 400 || login.st === 422) {
        await rpc('cheki_freio', { p_chave_email: ce, p_chave_ip: ci, p_acao: 'falhou' });
        registrar({ resultado: 'senha', st: login.st });
        return json({ erro: MSG.senha }, 401);
      }
      let inativo = login.st === 403;
      if (!inativo && (login.st !== 200 || !login.token)) {
        registrar({ resultado: 'cheki_fora', st: login.st });
        return json({ erro: MSG.fora }, login.st === 0 ? 504 : 502);
      }
      let me: any = null, ficha: any = null, obras: DoCheki['obras'] = null;
      if (!inativo) {
        try {
          const m = await chekiGet('/v1/internal/auth/me', login.token as string);
          if (m.st === 403) inativo = true;
          else if (m.st !== 200 || !m.j || typeof m.j.id !== 'string' || typeof m.j.email !== 'string') {
            registrar({ resultado: 'cheki_fora', st: m.st, etapa: 'me' });
            return json({ erro: MSG.fora }, 502);
          } else {
            me = m.j;
            const f = await chekiGet('/v1/internal/users/' + encodeURIComponent(me.id), login.token as string);
            if (f.st === 200 && f.j) ficha = f.j;
            const perms = Array.isArray(me.permissions) ? me.permissions.map(String) : [];
            obras = await obrasDoCheki(me.id, login.token as string, perms);
          }
        } finally { await chekiSair(login); }
      }

      const emailCheki = me ? String(me.email).trim().toLowerCase() : email;
      const ctx = await rpc('cheki_contexto', { p_email: emailCheki });
      const pessoa: Pessoa | null = ctx && ctx.pessoa ? ctx.pessoa : null;
      const doCheki: DoCheki = {
        email: emailCheki,
        permissoes: me && Array.isArray(me.permissions) ? me.permissions.map(String) : [],
        cargos: ficha && Array.isArray(ficha.role_names) ? ficha.role_names.map(String) : [],
        setor: ficha && ficha.sector_name ? String(ficha.sector_name) : null,
        grupo: ficha && ficha.access_group ? String(ficha.access_group) : null,
        obras,
      };
      const base = {
        email: emailCheki, cheki_id: me ? me.id : null, nome: me ? String(me.name || '') : null,
        cargos: doCheki.cargos, permissoes: doCheki.permissoes, setor: doCheki.setor, grupo: doCheki.grupo,
        obras_cheki: obras ? obras.map(o => ({ id: o.id, name: o.name || '' })) : null,
      };
      const tenant = env('CHEKI_TENANT_ID');
      let d: Decisao | { ok: false, motivo: 'inativo' | 'outra_empresa' };
      if (inativo) d = { ok: false, motivo: 'inativo' };
      else if (tenant && normal(me.tenant_id) !== normal(tenant)) d = { ok: false, motivo: 'outra_empresa' };
      else if (ficha && ficha.status && ficha.status !== 'ACTIVE') d = { ok: false, motivo: 'inativo' };
      else d = decidir(doCheki, Array.isArray(ctx && ctx.regras) ? ctx.regras : [], Array.isArray(ctx && ctx.obras) ? ctx.obras : [], pessoa);

      if (!d.ok) {
        await rpc('cheki_gravar', { p: Object.assign({}, base, {
          resultado: 'negado', motivo: d.motivo, user_id: pessoa && pessoa.ligado ? pessoa.user_id : null }) });
        registrar({ resultado: 'negado', motivo: d.motivo });
        return json({ erro: MSG.semAcesso }, 403);
      }

      /* 2) Supabase: login com o mesmo e-mail, papel na equipe e sessão */
      const u = await garantirUsuario(emailCheki, base.nome || emailCheki.split('@')[0], base.cheki_id || '', pessoa);
      const horas = Number(env('CHEKI_VALIDADE_HORAS'));
      const ate = validoAte(agora(), horas > 0 ? horas : undefined);
      await rpc('cheki_gravar', { p: Object.assign({}, base, {
        resultado: 'liberado', motivo: d.motivo, user_id: u.id, papel: d.papel, obra_id: d.obra_id,
        cargo: pessoa && pessoa.cargo ? pessoa.cargo : doCheki.setor, valido_ate: ate }) });
      await rpc('cheki_freio', { p_chave_email: ce, p_chave_ip: ci, p_acao: 'acertou' });
      const s = await sessao(u.email);
      registrar({ resultado: 'liberado', motivo: d.motivo, papel: d.papel });
      return json({
        access_token: s.access_token, refresh_token: s.refresh_token, expires_in: s.expires_in, expires_at: s.expires_at,
        token_type: s.token_type || 'bearer', valido_ate: ate,
      });
    } catch (e: any) {
      senha = '';
      if (e && e.status) return json({ erro: e.message }, e.status);
      registrar({ erro: String((e && e.message) || e).slice(0, 200), sb: e && e.sb });
      return json({ erro: MSG.erro }, 500);
    }
  };
}

/* No Supabase (Deno): liga a função. No Node (testes), só exporta. */
const DENO = (globalThis as any).Deno;
if (DENO && typeof DENO.serve === 'function') {
  DENO.serve(criarApp({ env: (k: string) => DENO.env.get(k), fetch: (u: any, i?: any) => fetch(u, i) }));
}
