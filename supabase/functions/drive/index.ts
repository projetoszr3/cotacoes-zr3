// Cotações ZR3 — função "drive": o site guarda e lê os arquivos na pasta "ZR3 - COTAÇÃO"
// do Google Drive, sem ninguém entrar com conta Google.
//
// A função entra no Drive como UMA conta Google da empresa (a dona da pasta), com o
// "refresh token" guardado nos segredos do Supabase (Edge Functions → Secrets):
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN, DRIVE_RAIZ_ID
// Nenhum desses valores fica no código (o repositório é público).
//
// Quem chama tem de estar logado no site; a função confere o login e o papel na tabela
// "equipe", com as mesmas regras do site (supabase/equipe.sql):
//   compras, diretoria, dev ...... leem e gravam tudo, em qualquer obra (as planilhas, só eles)
//   gerente_obras ................ lê tudo; grava só nota/foto de entrega
//   obra ......................... lê e grava só OC e NF (sem preço de fornecedor), e só da obra dele (se tiver obra_id)
//   sem papel .................... nada
//
// Pastas (criadas sozinhas, sem duplicar) dentro de DRIVE_RAIZ_ID:
//   00 Base/Histórico UAU/                              o "Feedback de compras" do UAU: "HISTORICO UAU - 2026-12-10.xlsx"
//   P15 - Studio G8/                                   "<código> - <nome>" (obra sem código: só "<nome>")
//     00 Orçamento da obra/                          a planilha do orçamento: "P15 - ORCAMENTO - rev2 - 2026-12-10.xlsm"
//     01 Mapas de cotação/                             todos os mapas da obra; Compras põe aqui o PDF novo do UAU
//       P15-COT-025 - MAPA - rev0 - 2026-12-08.pdf
//     02 Cotações/
//       P15-COT-025 - Joelho, tubo e curva/            uma pasta por cotação
//         P15-COT-025 - ORC - FORNECEDOR A - rev1 - 2026-12-09.pdf
//         P15-COT-025 - OC-4410 - FORNECEDOR A.pdf
//         P15-COT-025 - NF - FORNECEDOR A - 2026-12-20.pdf
//     03 Prévios/
//       P15-PREV - 2026-12-10 - Porcelanato/           orçamento prévio sem nº do UAU; quando ganha nº,
//                                                      a pasta vai sozinha para "02 Cotações" com o nome novo
// O código da obra (P15) vem da coluna "codigo" de public.obras (supabase/drive-pastas.sql).
// Cada pasta ganha uma marca (appProperties.zr3): renomeada à mão, continua sendo achada.
// As pastas do jeito antigo ("1 Mapas de cotação", "2 Orçamentos…", "3 Ordens…", "4 Notas…")
// continuam valendo para abrir arquivo; "arrumar" + "reorganizar" levam tudo para o padrão novo.
//
// Ações (POST ...?acao=...): estado · listar · baixar · enviar · renomear (renomeia e/ou muda de pasta)
//   e, só para o dev: arrumar (leva um arquivo conhecido para o lugar e o nome padrão)
//   · reorganizar (renomeia a pasta da obra, cria as pastas novas, leva os mapas soltos e
//     põe na lixeira as pastas antigas que ficaram VAZIAS; arquivo nenhum é apagado)
//
// Publicar: Supabase → Edge Functions → drive → Code: colar este arquivo inteiro → Deploy,
// com "Verify JWT" DESLIGADO (a função confere o login sozinha).
// Ou: npx supabase functions deploy drive --no-verify-jwt
//
// Testes (sem internet, com Drive e Supabase de mentira): node supabase/testes/drive-teste.mjs

const PASTAS_NOVAS: Record<string, string> = { orcobra: '00 Orçamento da obra', mapas: '01 Mapas de cotação', cotacoes: '02 Cotações', previos: '03 Prévios', historico: 'Histórico UAU' };
const BASE_NOME = '00 Base';   // na raiz: "00 Base/Histórico UAU" (o Feedback de compras do UAU)
const PASTAS_ANTIGAS: Record<string, string> = {
  mapas: '1 Mapas de cotação',
  orcamentos: '2 Orçamentos dos fornecedores',
  oc: '3 Ordens de compra',
  notas: '4 Notas e entregas',
};
const TIPO_DA_ANTIGA: Record<string, string> = { mapas: 'mapa', orcamentos: 'orcamento', oc: 'oc', notas: 'nota' };
const TIPOS = ['mapa', 'orcamento', 'oc', 'nota'];
/* planilhas: orçamento da obra (.xlsm) e histórico do UAU (.xlsx). Os DADOS ficam no Supabase; aqui, só o arquivo. */
const PLANILHAS = ['orcobra', 'historico'];
const EXT_PLAN: Record<string, string> = { '.xlsm': 'application/vnd.ms-excel.sheet.macroEnabled.12', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xls': 'application/vnd.ms-excel', '.csv': 'text/csv' };
const PAPEIS = ['compras', 'diretoria', 'dev', 'gerente_obras', 'obra'];
const MONTAR = ['compras', 'diretoria', 'dev'];
const PASTA_TIPO = 'application/vnd.google-apps.folder';
const G = 'https://www.googleapis.com/drive/v3';
const GU = 'https://www.googleapis.com/upload/drive/v3';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const MAX = 32 * 1024 * 1024;   // o mesmo limite da pasta "anexos" do Supabase
const SEGREDOS = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN', 'DRIVE_RAIZ_ID'];
const ORIGENS = ['https://projetoszr3.github.io'];
const CAMPOS_ARQ = 'id,name,mimeType,size,md5Checksum,createdTime,modifiedTime,webViewLink,parents,appProperties,trashed';

type Deps = { env: (k: string) => string | undefined, fetch: typeof fetch, agora?: () => number };
type Eu = { id: string, papel: string | null, obra: string | null, jwt: string, chave: string };
type Obra = { id: string, nome: string, codigo: string, pasta: string };

function erro(status: number, msg: string): Error {
  return Object.assign(new Error(msg), { status });
}
const esc = (s: string) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
export const normal = (s: string) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/* tira o que o Drive/Windows não aceitam em nome (/ \ : * ? " < > |), junta espaços e corta */
const limpa = (s: unknown, n: number) => String(s == null ? '' : s).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
  .replace(/\s+/g, ' ').trim().slice(0, n).trim();

/* ---------- nomes padrão das pastas e dos arquivos ---------- */
const EXT_MIME: Record<string, string> = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/heic': '.heic', 'image/gif': '.gif' };
export function extensao(nomeOriginal: string, mime: string): string {
  const m = /\.(pdf|png|jpe?g|webp|heic|gif)$/i.exec(String(nomeOriginal || ''));
  if (m) return '.' + m[1].toLowerCase().replace('jpeg', 'jpg');
  return EXT_MIME[String(mime || '').toLowerCase()] || '';
}
export function extensaoPlanilha(nomeOriginal: string, mime: string): string {
  const m = /\.(xlsm|xlsx|xls|csv)$/i.exec(String(nomeOriginal || ''));
  if (m) return '.' + m[1].toLowerCase();
  return Object.entries(EXT_PLAN).find(([, t]) => t === String(mime || '').toLowerCase())?.[0] || '';
}
/* "P15 - ORCAMENTO - rev2 - 2026-12-10.xlsm" (sem código: "ORCAMENTO - rev2 - …") · "HISTORICO UAU - 2026-12-10.xlsx" */
export function nomePlanilha(tipo: string, d: any, ext: string, agora = Date.now()): string {
  d = d || {};
  const data = dataPadrao(d.data, agora);
  if (tipo === 'historico') return `HISTORICO UAU - ${data}` + (ext || '');
  const rev = Number.isFinite(Number(d.rev)) && Number(d.rev) >= 1 ? Math.floor(Number(d.rev)) : 1;
  return (codigoValido(d.codigo) ? d.codigo + ' - ' : '') + `ORCAMENTO - rev${rev} - ${data}` + (ext || '');
}
/* data "2026-12-10" (aaaa-mm-dd). Data e hora ISO vira o dia de Brasília; sem data, hoje em Brasília. */
export function dataPadrao(iso: unknown, agora = Date.now()): string {
  const s = String(iso == null ? '' : iso).trim();
  let t = NaN;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) t = Date.parse(s);
  const br = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(s);
  if (br) return `${br[3]}-${br[2]}-${br[1]}`;
  const d = new Date((Number.isFinite(t) ? t : agora) - 3 * 3600 * 1000);   // hora de Brasília
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}
export const codigoValido = (c: unknown) => /^P\d{2,3}$/.test(String(c || ''));
const numeroDe = (d: any) => String(d && d.numero != null ? d.numero : '').replace(/\D/g, '').replace(/^0+(?=\d)/, '').slice(0, 9);
const cotIdDe = (d: any) => { const c = String(d && d.cot != null ? d.cot : ''); return /^[A-Za-z0-9_-]{1,80}$/.test(c) ? c : ''; };
const assuntoDe = (d: any) => limpa(d && (d.assunto || d.material), 40);
/* "P15-COT-025" · sem código: "COT-025" · prévio sem nº: "P15-PREV" */
export function prefixo(codigo: string, numero: unknown): string {
  const c = codigoValido(codigo) ? codigo + '-' : '';
  const n = String(numero == null ? '' : numero).replace(/\D/g, '').replace(/^0+(?=\d)/, '');
  return n ? `${c}COT-${n.padStart(3, '0')}` : `${c}PREV`;
}
export const nomePastaObra = (nome: string, codigo: string) => codigoValido(codigo) ? `${codigo} - ${limpa(nome, 80)}` : limpa(nome, 80) || 'Sem obra';
/* pasta da cotação "P15-COT-025 - Joelho, tubo e curva"; do prévio "P15-PREV - 2026-12-10 - Porcelanato" */
export function nomePastaCot(codigo: string, d: any, agora = Date.now()): string {
  d = d || {};
  const num = numeroDe(d), a = assuntoDe(d);
  if (num) return limpa([prefixo(codigo, num), a].filter(Boolean).join(' - '), 120);
  if (cotIdDe(d)) return limpa([prefixo(codigo, ''), dataPadrao(d.previoData, agora), a].filter(Boolean).join(' - '), 120);
  return (codigoValido(codigo) ? codigo + '-' : '') + 'COT-sem nº';
}
/* "P15-COT-025 - MAPA - rev0 - 2026-12-08.pdf"        "P15-COT-025 - ORC - FORNECEDOR A - rev1 - 2026-12-09.pdf"
   "P15-COT-025 - OC-4410 - FORNECEDOR A.pdf"           "P15-COT-025 - NF - FORNECEDOR A - 2026-12-20.jpg"
   d: {codigo, numero, fornecedor, rev, oc, data}. Sem código: "COT-025 - …". Prévio sem nº: "P15-PREV - …". */
export function nomePadrao(tipo: string, d: any, ext: string, agora = Date.now()): string {
  d = d || {};
  const num = numeroDe(d);
  const pref = num || cotIdDe(d) ? prefixo(d.codigo, num) : (codigoValido(d.codigo) ? d.codigo + '-' : '') + 'COT-sem nº';
  const rev = (n: unknown) => 'rev' + (Number.isFinite(Number(n)) && Number(n) >= 0 ? Math.floor(Number(n)) : 0);
  const forn = limpa(d.fornecedor, 60) || 'FORNECEDOR';
  const data = dataPadrao(d.data, agora);
  let partes: string[];
  if (tipo === 'mapa') partes = [pref, 'MAPA', rev(d.rev), data];
  else if (tipo === 'orcamento') partes = [pref, 'ORC', forn, rev(d.rev), data];
  else if (tipo === 'oc') partes = [pref, 'OC-' + (limpa(d.oc, 30).replace(/\s+/g, '') || 'sem nº'), forn];
  else partes = [pref, 'NF', limpa(d.fornecedor, 60), data].filter(Boolean);
  return limpa(partes.join(' - '), 150) + (ext || '');
}
/* mesmo nome já na pasta: "… (2).pdf", "… (3).pdf" */
export function nomeLivre(nome: string, existentes: string[]): string {
  const tem = new Set(existentes.map(x => String(x).toLowerCase()));
  if (!tem.has(nome.toLowerCase())) return nome;
  const m = /^(.*?)(\.[a-z0-9]{2,5})?$/i.exec(nome) || [nome, nome, ''];
  for (let i = 2; i < 1000; i++) {
    const n = `${m[1]} (${i})${m[2] || ''}`;
    if (!tem.has(n.toLowerCase())) return n;
  }
  return nome;
}
/* já tem nome padrão (o novo ou o antigo "Cot 25 - …"): o arquivo escolhido não é renomeado de novo */
export const jaNoPadrao = (nome: string) => /^Cot\s+(\d+|sem nº)\s+-\s/i.test(String(nome || ''))
  || /^(P\d{2,3}-)?(COT-(\d{3,}|sem nº)|PREV)\s-\s/.test(String(nome || ''));
/* tipo do arquivo pelo nome padrão novo (quando não tem a marca zr3_tipo) */
function tipoPeloNome(nome: string): string | null {
  const n = String(nome || '');
  if (!/^(P\d{2,3}-)?(COT-|PREV)/.test(n)) return null;
  if (/ - OC-/.test(n)) return 'oc';
  if (/ - NF( - |\.|$)/.test(n)) return 'nota';
  if (/ - MAPA - /.test(n)) return 'mapa';
  if (/ - ORC - /.test(n)) return 'orcamento';
  return null;
}

/* ---------- quem pode o quê ---------- */
/* ler um arquivo deste tipo (mapa, orcamento, oc, nota): a obra não vê preço de fornecedor */
export function podeLerTipo(eu: { papel: string | null }, tipo: string | null): boolean {
  if (!eu.papel) return false;
  if (PLANILHAS.includes(tipo || '')) return MONTAR.includes(eu.papel);   // planilhas: quem importa (compras, diretoria, dev)
  if (eu.papel === 'obra') return tipo === 'oc' || tipo === 'nota';
  return true;
}
export function podeEnviar(eu: { papel: string | null }, tipo: string): boolean {
  if (!eu.papel) return false;
  if (MONTAR.includes(eu.papel)) return true;
  return tipo === 'nota';   // (planilhas: só MONTAR)   // gerente_obras e obra: só a nota/foto da chegada
}
export function podeObra(eu: { papel: string | null, obra: string | null }, obraId: string): boolean {
  return eu.papel !== 'obra' || !eu.obra || eu.obra === obraId;
}

/* ---------- a função ---------- */
export function criarApp(deps: Deps) {
  const env = (k: string) => (deps.env(k) || '').trim();
  const f = deps.fetch;
  const agora = deps.agora || (() => Date.now());
  let token: { valor: string, ate: number } | null = null;
  let estadoOk: { em: number, j: any } | null = null;
  const pastas = new Map<string, { id: string, em: number }>();       // pai|chave -> pasta
  const travas = new Map<string, Promise<string | null>>();
  const metas = new Map<string, { m: any, em: number }>();           // metadados de pastas (para subir até a raiz)
  const VIDA = 10 * 60 * 1000;

  function cors(origem: string | null): Record<string, string> {
    const extra = env('DRIVE_ORIGENS').split(',').map(s => s.trim()).filter(Boolean);
    const ok = !!origem && (ORIGENS.includes(origem) || extra.includes(origem) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origem));
    const h: Record<string, string> = {
      'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info',
      'access-control-allow-methods': 'POST, GET, OPTIONS',
      'access-control-expose-headers': 'x-drive-nome, x-drive-id, content-type',
      'access-control-max-age': '3600',
      'vary': 'Origin',
    };
    if (ok) h['access-control-allow-origin'] = origem as string;
    return h;
  }

  /* --- login e papel, pelo próprio Supabase (com o token de quem chamou) --- */
  async function quem(req: Request): Promise<Eu> {
    const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
    const base = env('SUPABASE_URL').replace(/\/+$/, '');
    const chave = (req.headers.get('apikey') || '').trim() || env('SUPABASE_ANON_KEY');
    if (!jwt || !base) throw erro(401, 'Entre com o seu login.');
    const h = { apikey: chave, authorization: 'Bearer ' + jwt };
    const r = await f(base + '/auth/v1/user', { headers: h });
    if (!r.ok) throw erro(401, 'Sua sessão expirou. Entre de novo.');
    const u = await r.json();
    if (!u || !u.id) throw erro(401, 'Sua sessão expirou. Entre de novo.');
    const rr = await f(base + '/rest/v1/equipe?select=papel,obra_id&user_id=eq.' + encodeURIComponent(u.id), { headers: h });
    const linhas = rr.ok ? await rr.json() : [];
    const l = Array.isArray(linhas) ? linhas[0] : null;
    const papel = l && PAPEIS.includes(l.papel) ? l.papel : null;
    const obra = papel === 'obra' ? (String(l.obra_id || '').trim() || null) : null;
    return { id: u.id, papel, obra, jwt, chave };
  }
  /* nome e código (P15) da obra. Sem a coluna "codigo" (drive-pastas.sql não rodou), só o nome. Nunca falha. */
  async function obraInfo(eu: Eu, obraId: string): Promise<Obra> {
    if (!obraId) return { id: '', nome: 'Sem obra', codigo: '', pasta: 'Sem obra' };
    const base = env('SUPABASE_URL').replace(/\/+$/, '');
    const h = { apikey: eu.chave, authorization: 'Bearer ' + eu.jwt };
    const tentar = async (t: string, campos: string) => {
      try {
        const r = await f(`${base}/rest/v1/${t}?select=${campos}&obra_id=eq.${encodeURIComponent(obraId)}`, { headers: h });
        if (!r.ok) return undefined;
        const l = await r.json();
        return Array.isArray(l) ? (l[0] || null) : undefined;
      } catch (_) { return undefined; }
    };
    let l = await tentar('obras', 'nome,codigo');
    if (l === undefined) l = await tentar('obras', 'nome');
    if (!l || !String(l.nome || '').trim()) {
      const o = await tentar('orcamentos', 'nome');
      if (o && String(o.nome || '').trim()) l = Object.assign({}, l || {}, { nome: o.nome });
    }
    const nome = l && String(l.nome || '').trim() ? limpa(l.nome, 80) : limpa(obraId, 80);
    const cod = l && codigoValido(String(l.codigo || '').trim().toUpperCase()) ? String(l.codigo).trim().toUpperCase() : '';
    return { id: obraId, nome, codigo: cod, pasta: nomePastaObra(nome, cod) };
  }

  /* --- Google --- */
  async function acesso(): Promise<string> {
    if (token && token.ate > agora() + 60000) return token.valor;
    const r = await f(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: env('GOOGLE_CLIENT_ID'), client_secret: env('GOOGLE_CLIENT_SECRET'),
        refresh_token: env('GOOGLE_REFRESH_TOKEN'), grant_type: 'refresh_token',
      }).toString(),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) {
      token = null;
      throw erro(503, j.error === 'invalid_grant'
        ? 'a autorização do Google venceu ou foi tirada: gere o token de novo (guia, passo 5)'
        : j.error === 'invalid_client' ? 'o Google não reconheceu o GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET'
        : 'o Google recusou a chave da conta (' + (j.error || r.status) + ')');
    }
    token = { valor: j.access_token, ate: agora() + (Number(j.expires_in) || 3600) * 1000 };
    return token.valor;
  }
  async function g(url: string, init: RequestInit = {}): Promise<Response> {
    const t = await acesso();
    return f(url, Object.assign({}, init, { headers: Object.assign({}, init.headers || {}, { authorization: 'Bearer ' + t }) }));
  }
  async function gj(url: string, init: RequestInit = {}): Promise<any> {
    const r = await g(url, init);
    if (!r.ok) {
      const txt = await r.text().catch(() => '');
      console.error('Google', r.status, url.replace(/\?.*/, ''), txt.slice(0, 300));
      if (r.status === 404) throw erro(404, 'Arquivo não encontrado no Drive.');
      throw erro(502, 'O Google Drive respondeu com erro ' + r.status + '.');
    }
    return r.json();
  }
  const qs = (o: Record<string, string>) => new URLSearchParams(Object.assign({ supportsAllDrives: 'true' }, o)).toString();
  async function listar(q: string, campos: string, ordem?: string): Promise<any[]> {
    const out: any[] = [];
    let pagina = '';
    for (let i = 0; i < 20; i++) {
      const o: Record<string, string> = { q, fields: `nextPageToken,files(${campos})`, pageSize: '1000', includeItemsFromAllDrives: 'true' };
      if (ordem) o.orderBy = ordem;
      if (pagina) o.pageToken = pagina;
      const j = await gj(G + '/files?' + qs(o));
      out.push(...(j.files || []));
      if (!j.nextPageToken) break;
      pagina = j.nextPageToken;
    }
    return out;
  }
  const arquivosDe = (pai: string, campos = CAMPOS_ARQ, ordem?: string) =>
    listar(`'${esc(pai)}' in parents and mimeType != '${PASTA_TIPO}' and trashed = false`, campos, ordem);
  async function meta(id: string, campos = CAMPOS_ARQ): Promise<any> {
    return gj(G + '/files/' + encodeURIComponent(id) + '?' + qs({ fields: campos }));
  }
  async function metaPasta(id: string): Promise<any> {
    const c = metas.get(id);
    if (c && agora() - c.em < VIDA) return c.m;
    const m = await meta(id, 'id,name,parents,appProperties,mimeType,trashed');
    metas.set(id, { m, em: agora() });
    return m;
  }
  async function patch(id: string, corpo: Record<string, unknown>, extra: Record<string, string> = {}): Promise<any> {
    metas.delete(id);
    return gj(G + '/files/' + encodeURIComponent(id) + '?' + qs(Object.assign({ fields: CAMPOS_ARQ }, extra)), {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) });
  }

  /* Acha a pasta (pela marca "zr3" que a função põe nela ou pelo nome, sem acento/maiúscula);
     se não houver e criar = true, cria. Nunca cria duas: uma trava por pasta, e na dúvida vale a mais antiga.
     outrosNomes: nomes que também valem (ex.: a obra antes de ganhar o código). casa: regra própria de nome
     (null = só pela marca). */
  async function pasta(pai: string, chave: string, nome: string, criar: boolean,
    op: { outrosNomes?: string[], casa?: ((n: string) => boolean) | null } = {}): Promise<string | null> {
    const k = pai + '|' + chave;
    const c = pastas.get(k);
    if (c && agora() - c.em < VIDA) return c.id;
    const kt = k + '|' + criar;
    const andando = travas.get(kt);
    if (andando) return andando;
    const p = (async () => {
      const filhas = await listar(`'${esc(pai)}' in parents and mimeType = '${PASTA_TIPO}' and trashed = false`, 'id,name,appProperties,createdTime', 'createdTime');
      const nomes = [nome, ...(op.outrosNomes || [])].map(normal).filter(Boolean);
      const casa = op.casa === null ? () => false : op.casa || ((n: string) => nomes.includes(n));
      let a = filhas.find(x => x.appProperties && x.appProperties.zr3 === chave)
        || filhas.find(x => !(x.appProperties && x.appProperties.zr3) && casa(normal(x.name)));
      if (a) {
        if (!(a.appProperties && a.appProperties.zr3 === chave)) {
          try {   // marca a pasta feita à mão: se alguém renomear, continua sendo achada
            await patch(a.id, { appProperties: { zr3: chave } });
          } catch (_) { /* sem marca, acha pelo nome */ }
        }
        pastas.set(k, { id: a.id, em: agora() });
        return a.id as string;
      }
      if (!criar) return null;
      const nova = await gj(G + '/files?' + qs({ fields: 'id' }), {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: nome, mimeType: PASTA_TIPO, parents: [pai], appProperties: { zr3: chave } }),
      });
      pastas.set(k, { id: nova.id, em: agora() });
      return nova.id as string;
    })();
    travas.set(kt, p);
    try { return await p; } finally { travas.delete(kt); }
  }
  const esquecer = (pai: string, chave: string) => pastas.delete(pai + '|' + chave);
  async function pastaObra(ob: Obra, criar: boolean): Promise<string | null> {
    return pasta(env('DRIVE_RAIZ_ID'), 'obra:' + (ob.id || '-'), ob.pasta, criar, { outrosNomes: [ob.nome] });
  }
  async function pastaNova(ob: Obra, k: string, criar: boolean): Promise<string | null> {
    const po = await pastaObra(ob, criar);
    if (!po) return null;
    return pasta(po, 'n:' + k, PASTAS_NOVAS[k], criar);
  }
  async function pastaAntiga(ob: Obra, k: string): Promise<string | null> {
    const po = await pastaObra(ob, false);
    if (!po) return null;
    return pasta(po, 'pasta:' + k, PASTAS_ANTIGAS[k], false);
  }
  /* onde moram os arquivos da cotação: DIRETO em "02 Cotações" (prévio: "03 Prévios"), sem subpasta por cotação
     (pedido do Pedro 14/12). Os arquivos da cotação são achados pela marca (zr3_cot / zr3_doc) ou pelo nome "P15-COT-025 - …".
     A subpasta antiga ("02 Cotações/P15-COT-025 - Hidrante"), se houver, é esvaziada para cima e vai para a lixeira.
     Prévio que ganhou nº: os arquivos dele em "03 Prévios" vêm para "02 Cotações". */
  const achatadas = new Set<string>();
  async function pastaDaCotacao(ob: Obra, dados: any, criar: boolean, _renomear = false): Promise<string | null> {
    const num = numeroDe(dados), cot = cotIdDe(dados);
    const pai = await pastaNova(ob, num || !cot ? 'cotacoes' : 'previos', criar);
    if (!pai) return null;
    const k = pai + '|' + num + '|' + cot;
    if (!achatadas.has(k)) { await achatarCotacao(ob, pai, num, cot); achatadas.add(k); }
    return pai;
  }
  async function achatarCotacao(ob: Obra, pai: string, num: string, cot: string) {
    if (num) {
      const pr = normal(prefixo(ob.codigo, num)), sem = normal(prefixo('', num));
      const casa = (n: string) => n === pr || n.startsWith(pr + ' ') || n === sem || n.startsWith(sem + ' ');
      const sub = await pasta(pai, 'cot:' + num, '', false, { casa });
      // "P15-PREV - ORC - …" que vem do prévio ganha o nº: "P15-COT-040 - ORC - …"
      const comNumero = { pref: prefixo(ob.codigo, num), num };
      if (sub) { await achatar(sub, pai, comNumero); esquecer(pai, 'cot:' + num); }
      if (cot) {
        const p03 = await pastaNova(ob, 'previos', false);
        if (p03) {
          const pv = await pasta(p03, 'prev:' + cot, '', false, { casa: null });
          if (pv) { await achatar(pv, pai, comNumero); esquecer(p03, 'prev:' + cot); }
          const doPrevio = await listar(`'${esc(p03)}' in parents and trashed = false and appProperties has { key='zr3_doc' and value='${cot}' }`, 'id,name,mimeType,parents,appProperties');
          await subir(doPrevio, pai, comNumero);
        }
      }
      return;
    }
    const chave = cot ? 'prev:' + cot : 'cot:sem';
    const sub = await pasta(pai, chave, '', false, { casa: null });
    if (sub) { await achatar(sub, pai); esquecer(pai, chave); }
  }
  /* leva os arquivos para "para" (nome livre: "… (2).pdf" se já existir) */
  async function subir(arqs: any[], para: string, comNumero?: { pref: string, num: string }): Promise<number> {
    const so = arqs.filter(a => a.mimeType !== PASTA_TIPO);
    if (!so.length) return 0;
    const nomes = (await arquivosDe(para, 'name')).map(x => x.name);
    for (const a of so) {
      const nome = comNumero ? String(a.name || '').replace(/^(P\d{2,3}-)?PREV - /, comNumero.pref + ' - ') : a.name;
      const livre = nomeLivre(nome, nomes);
      nomes.push(livre);
      const corpo: Record<string, unknown> = livre !== a.name ? { name: livre } : {};
      if (comNumero && (a.appProperties || {}).zr3_cot !== comNumero.num) corpo.appProperties = { zr3_cot: comNumero.num };
      await patch(a.id, corpo, { addParents: para, removeParents: (a.parents || []).join(',') });
    }
    return so.length;
  }
  /* esvazia a subpasta para cima; vazia, vai para a lixeira. Subpasta dentro dela (feita à mão) fica: a pasta não é apagada. */
  async function achatar(sub: string, para: string, comNumero?: { pref: string, num: string }): Promise<{ movidos: number, apagada: boolean }> {
    const movidos = await subir(await listar(`'${esc(sub)}' in parents and trashed = false`, 'id,name,mimeType,parents,appProperties'), para, comNumero);
    const resto = await listar(`'${esc(sub)}' in parents and trashed = false`, 'id');
    if (!resto.length) await patch(sub, { trashed: true });
    return { movidos, apagada: !resto.length };
  }
  async function renomearPasta(id: string, pai: string, nome: string): Promise<boolean> {
    const m = await meta(id, 'id,name');
    if (m.name === nome) return false;
    const irmas = (await listar(`'${esc(pai)}' in parents and mimeType = '${PASTA_TIPO}' and trashed = false`, 'id,name')).filter(x => x.id !== id).map(x => x.name);
    const livre = nomeLivre(nome, irmas);
    if (livre === m.name) return false;
    await patch(id, { name: livre });
    return true;
  }
  async function pastaHistorico(criar: boolean): Promise<string | null> {
    const base = await pasta(env('DRIVE_RAIZ_ID'), 'base', BASE_NOME, criar);
    return base ? pasta(base, 'n:historico', PASTAS_NOVAS.historico, criar) : null;
  }
  /* onde o arquivo deste tipo mora */
  async function destino(ob: Obra, tipo: string, dados: any, criar: boolean, renomear = false): Promise<string | null> {
    if (tipo === 'mapa') return pastaNova(ob, 'mapas', criar);
    if (tipo === 'orcobra') return pastaNova(ob, 'orcobra', criar);
    if (tipo === 'historico') return pastaHistorico(criar);
    return pastaDaCotacao(ob, dados, criar, renomear);
  }

  /* Sobe do arquivo até a raiz. null = o arquivo não está dentro da pasta de compras. */
  async function ondeEsta(id: string): Promise<{ arq: any, obraPasta: any, sub: any } | null> {
    const raiz = env('DRIVE_RAIZ_ID');
    const arq = await meta(id);
    if (arq.trashed) return null;
    const cadeia: any[] = [];
    let atual = arq;
    for (let i = 0; i < 10; i++) {
      const pai = (atual.parents || [])[0];
      if (!pai) return null;
      if (pai === raiz) {
        if (!cadeia.length) return { arq, obraPasta: null, sub: null };
        return { arq, obraPasta: cadeia[cadeia.length - 1], sub: cadeia.length >= 2 ? cadeia[cadeia.length - 2] : null };
      }
      atual = await metaPasta(pai);
      cadeia.push(atual);
    }
    return null;
  }
  /* "a:oc" (pasta antiga) · "n:mapas" / "n:cotacoes" / "n:previos" (pasta nova) · null */
  function chaveDaSub(sub: any): string | null {
    if (!sub) return null;
    const ap = (sub.appProperties && sub.appProperties.zr3) || '';
    if (/^pasta:/.test(ap) && PASTAS_ANTIGAS[ap.slice(6)]) return 'a:' + ap.slice(6);
    if (/^n:/.test(ap) && PASTAS_NOVAS[ap.slice(2)]) return ap;
    for (const [k, n] of Object.entries(PASTAS_NOVAS)) if (normal(n) === normal(sub.name)) return 'n:' + k;
    for (const [k, n] of Object.entries(PASTAS_ANTIGAS)) if (normal(n) === normal(sub.name)) return 'a:' + k;
    return null;
  }
  /* tipo do arquivo: pela pasta antiga, pela "01 Mapas", pela marca zr3_tipo ou pelo nome padrão.
     Na dúvida, "orcamento" (o mais fechado: a obra não abre). */
  function tipoDoArquivo(arq: any, sub: any): string {
    const k = chaveDaSub(sub);
    if (k && k.startsWith('a:')) return TIPO_DA_ANTIGA[k.slice(2)];
    if (k === 'n:mapas') return 'mapa';
    if (k === 'n:orcobra') return 'orcobra';
    if (k === 'n:historico') return 'historico';
    const t = arq && arq.appProperties && arq.appProperties.zr3_tipo;
    if (TIPOS.includes(t)) return t;
    return tipoPeloNome(arq && arq.name) || 'orcamento';
  }
  /* o arquivo pode ser lido/mexido por este login? (obra presa à obra dela; obra só OC e NF) */
  async function conferirArquivo(eu: Eu, onde: { arq: any, obraPasta: any, sub: any }) {
    if (!podeLerTipo(eu, tipoDoArquivo(onde.arq, onde.sub))) throw erro(403, 'O seu acesso não abre este arquivo.');
    if (eu.papel === 'obra' && eu.obra) {
      const minha = await pastaObra(await obraInfo(eu, eu.obra), false);
      if (!onde.obraPasta || onde.obraPasta.id !== minha) throw erro(403, 'Este arquivo é de outra obra.');
    }
  }
  const arquivoJson = (a: any) => ({
    id: a.id, nome: a.name, mime: a.mimeType || '', tam: a.size != null ? Number(a.size) : null,
    criado: a.createdTime || null, modificado: a.modifiedTime || null, md5: a.md5Checksum || null,
    link: a.webViewLink || `https://drive.google.com/file/d/${a.id}/view`,
  });
  async function hashCurto(s: string): Promise<string> {
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
    return [...new Uint8Array(b)].slice(0, 20).map(x => x.toString(16).padStart(2, '0')).join('');
  }
  const obraValida = (o: string) => o === '' || /^[a-z0-9]+(-[a-z0-9]+)*$/.test(o) && o.length <= 60;
  function lerDados(v: unknown): any {
    if (v && typeof v === 'object') return v;
    if (typeof v !== 'string' || !v) return {};
    try { const d = JSON.parse(v); return d && typeof d === 'object' ? d : {}; } catch (_) { throw erro(400, 'Dados do arquivo inválidos.'); }
  }
  /* marcas que vão no arquivo: tipo e cotação (para achar e conferir acesso mesmo se renomearem) */
  function marcasDoArquivo(tipo: string, dados: any): Record<string, string> {
    const ap: Record<string, string> = { zr3_tipo: tipo };
    const num = numeroDe(dados), cot = cotIdDe(dados);
    if (num) ap.zr3_cot = num;
    if (cot) ap.zr3_doc = cot;
    return ap;
  }

  /* --- ações --- */
  async function estado(eu: Eu) {
    if (!eu.papel) throw erro(403, 'Seu login ainda não tem acesso liberado.');
    if (estadoOk && agora() - estadoOk.em < 5 * 60 * 1000) return estadoOk.j;
    const raiz = await meta(env('DRIVE_RAIZ_ID'), 'id,name,mimeType,trashed').catch((e: any) => {
      if (e.status === 404) throw erro(503, 'a pasta DRIVE_RAIZ_ID não existe ou a conta do Google não tem acesso a ela');
      throw e;
    });
    if (raiz.mimeType !== PASTA_TIPO || raiz.trashed) throw erro(503, 'o DRIVE_RAIZ_ID não é uma pasta (ou está na lixeira)');
    const j = { ligado: true, padrao: 2, raiz: { nome: raiz.name, link: 'https://drive.google.com/drive/folders/' + raiz.id } };
    estadoOk = { em: agora(), j };
    return j;
  }
  /* listar: pasta = "mapas" (01 Mapas de cotação da obra) ou "cotacao" (a pasta da cotação; dados = {numero, cot, assunto, previoData};
     tipo = "orcamento" mostra só os orçamentos). "orcamentos", "oc" e "notas" (site antigo): a pasta antiga, sem criar. */
  async function acaoListar(eu: Eu, p: Record<string, any>) {
    const obra = String(p.obra || '').trim(), qual = String(p.pasta || '');
    if (!['mapas', 'cotacao', 'soltos', 'orcobra', 'historico', 'orcamentos', 'oc', 'notas'].includes(qual)) throw erro(400, 'Pasta inválida.');
    if (qual === 'soltos' && !MONTAR.includes(eu.papel || '')) throw erro(403, 'O seu acesso não abre esta pasta.');
    if (PLANILHAS.includes(qual) && !podeLerTipo(eu, qual)) throw erro(403, 'O seu acesso não abre esta pasta.');
    if (!obraValida(obra)) throw erro(400, 'Obra inválida.');
    if (qual === 'mapas' && !podeLerTipo(eu, 'mapa')) throw erro(403, 'O seu acesso não abre esta pasta.');
    if (TIPO_DA_ANTIGA[qual] && qual !== 'mapas' && !podeLerTipo(eu, TIPO_DA_ANTIGA[qual])) throw erro(403, 'O seu acesso não abre esta pasta.');
    if (!podeObra(eu, obra)) throw erro(403, 'Esta pasta é de outra obra.');
    const criar = MONTAR.includes(eu.papel || '');
    const ob = await obraInfo(eu, obra);
    let id: string | null, nome: string, filtro = (t: string) => podeLerTipo(eu, t), daCot = (_a: any) => true;
    if (qual === 'mapas' || qual === 'orcobra') { id = await pastaNova(ob, qual, criar); nome = ob.pasta + ' / ' + PASTAS_NOVAS[qual]; }
    // arquivos soltos direto em "02 Cotações" (fora da pasta de uma cotação): o site descobre de qual cotação são pelo conteúdo
    else if (qual === 'soltos') { id = await pastaNova(ob, 'cotacoes', false); nome = ob.pasta + ' / ' + PASTAS_NOVAS.cotacoes; filtro = () => true; }
    else if (qual === 'historico') { id = await pastaHistorico(criar); nome = BASE_NOME + ' / ' + PASTAS_NOVAS.historico; }
    else if (qual === 'cotacao') {
      const dados = lerDados(p.dados);
      id = await pastaDaCotacao(ob, dados, criar);
      nome = ob.pasta + ' / ' + (numeroDe(dados) || !cotIdDe(dados) ? PASTAS_NOVAS.cotacoes : PASTAS_NOVAS.previos);
      const num = numeroDe(dados), cot = cotIdDe(dados);
      const pr = normal(num || cot ? prefixo(ob.codigo, num) : (codigoValido(ob.codigo) ? ob.codigo + '-' : '') + 'COT-sem nº');
      const sem = num ? normal(prefixo('', num)) : pr;
      daCot = (a: any) => {
        const ap = a.appProperties || {};
        if (num && ap.zr3_cot === num) return true;
        if (cot && ap.zr3_doc === cot) return true;
        if (!num && cot) return false;   // prévio sem nº: só pela marca (o nome "P15-PREV - …" se repete)
        const n = normal(a.name);
        return n.startsWith(pr + ' ') || n.startsWith(sem + ' ');
      };
      const so = String(p.tipo || '');
      filtro = t => podeLerTipo(eu, t) && (!TIPOS.includes(so) || t === so);
    } else { id = await pastaAntiga(ob, qual); nome = ob.pasta + ' / ' + PASTAS_ANTIGAS[qual]; }
    if (!id) return { pasta: null, arquivos: [] };
    const sub = qual === 'soltos' ? null : qual === 'mapas' || PLANILHAS.includes(qual) ? { appProperties: { zr3: 'n:' + qual } } : qual === 'cotacao' ? null : { appProperties: { zr3: 'pasta:' + qual } };
    const arqs = (await arquivosDe(id, CAMPOS_ARQ, 'createdTime desc'))
      .filter(a => qual === 'soltos' ? !jaNoPadrao(a.name) : daCot(a))
      .map(a => Object.assign(arquivoJson(a), { tipo: tipoDoArquivo(a, sub) }))
      .filter(a => filtro(a.tipo));
    return { pasta: { id, nome, caminho: nome, link: 'https://drive.google.com/drive/folders/' + id }, arquivos: arqs };
  }
  async function acaoBaixar(eu: Eu, p: Record<string, string>, h: Record<string, string>) {
    const id = String(p.id || '');
    if (!/^[A-Za-z0-9_-]{5,200}$/.test(id)) throw erro(400, 'Arquivo inválido.');
    const onde = await ondeEsta(id);
    if (!onde) throw erro(404, 'Este arquivo não está na pasta de compras do Drive.');
    await conferirArquivo(eu, onde);
    const a = onde.arq;
    if (a.mimeType === PASTA_TIPO) throw erro(400, 'Isto é uma pasta, não um arquivo.');
    const nativo = /^application\/vnd\.google-apps\./.test(a.mimeType || '');
    const url = nativo
      ? G + '/files/' + encodeURIComponent(id) + '/export?mimeType=application%2Fpdf'
      : G + '/files/' + encodeURIComponent(id) + '?' + qs({ alt: 'media' });
    const r = await g(url);
    if (!r.ok) throw erro(r.status === 404 ? 404 : 502, nativo ? 'O Google não exportou este documento em PDF.' : 'O Google Drive não entregou o arquivo (' + r.status + ').');
    return new Response(r.body, {
      status: 200,
      headers: Object.assign({}, h, {
        'content-type': nativo ? 'application/pdf' : (a.mimeType || 'application/octet-stream'),
        'x-drive-nome': encodeURIComponent(a.name || 'arquivo'),
        'x-drive-id': a.id,
        'cache-control': 'private, no-store',
      }),
    });
  }
  async function acaoEnviar(eu: Eu, p: Record<string, string>, req: Request) {
    const tipo = String(p.tipo || '');
    const obra = String(p.obra || '').trim();
    const plan = PLANILHAS.includes(tipo);
    if (!TIPOS.includes(tipo) && !plan) throw erro(400, 'Tipo de arquivo inválido.');
    if (!obraValida(obra)) throw erro(400, 'Obra inválida.');
    if (!podeEnviar(eu, tipo) || (plan && !podeLerTipo(eu, tipo))) throw erro(403, 'O seu acesso não grava este tipo de arquivo.');
    if (tipo === 'orcobra' && !obra) throw erro(400, 'Escolha a obra do orçamento.');
    if (!podeObra(eu, obra)) throw erro(403, 'Esta cotação é de outra obra.');
    if (eu.papel === 'obra' && eu.obra && !obra) throw erro(403, 'Cotação sem obra: o seu acesso não grava aqui.');
    const dados = lerDados(p.dados);
    const mime = String(req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase() || 'application/octet-stream';
    const extPlan = plan ? extensaoPlanilha(dados.nomeOriginal, mime) : '';
    if (plan ? !extPlan : !(mime === 'application/pdf' || /^image\//.test(mime) || (mime === 'application/octet-stream' && extensao(dados.nomeOriginal, '')))) {
      throw erro(415, plan ? 'Só planilha do Excel (.xlsm, .xlsx, .xls ou .csv).' : 'Só PDF ou imagem.');
    }
    const tam0 = Number(req.headers.get('content-length') || 0);
    if (tam0 > MAX) throw erro(413, 'O arquivo passa de 32 MB.');
    const corpo = new Uint8Array(await req.arrayBuffer());
    if (!corpo.length) throw erro(400, 'Arquivo vazio.');
    if (corpo.length > MAX) throw erro(413, 'O arquivo passa de 32 MB.');
    const ob = await obraInfo(eu, obra);
    const idPasta = await destino(ob, tipo, dados, true) as string;
    // cópia de arquivo antigo (do Supabase): se já foi copiado antes, devolve o mesmo, sem duplicar
    const ap = plan ? { zr3_tipo: tipo } : marcasDoArquivo(tipo, dados);
    if (typeof dados.origem === 'string' && dados.origem) {
      ap.zr3_origem = await hashCurto(dados.origem);
      const ja = await listar(`'${esc(idPasta)}' in parents and trashed = false and appProperties has { key='zr3_origem' and value='${ap.zr3_origem}' }`, CAMPOS_ARQ);
      if (ja.length) return Object.assign(arquivoJson(ja[0]), { tipo, jaExistia: true });
    }
    const existentes = (await arquivosDe(idPasta, 'name')).map(x => x.name);
    let mimeFinal = mime === 'application/octet-stream' ? (Object.entries(EXT_MIME).find(([, e]) => e === extensao(dados.nomeOriginal, ''))?.[0] || mime) : mime;
    let nome: string;
    if (plan) {
      mimeFinal = EXT_PLAN[extPlan];
      // orçamento da obra: rev = a maior da pasta + 1
      const rev = 1 + existentes.reduce((m, n) => Math.max(m, Number((/ORCAMENTO - rev(\d+)/i.exec(n) || [])[1]) || 0), 0);
      nome = nomeLivre(nomePlanilha(tipo, { codigo: ob.codigo, rev, data: dados.data }, extPlan, agora()), existentes);
    } else nome = nomeLivre(nomePadrao(tipo, Object.assign({}, dados, { codigo: ob.codigo }), extensao(dados.nomeOriginal, mimeFinal), agora()), existentes);
    // envio "resumable": serve para qualquer tamanho (o simples vai só até 5 MB)
    const ini = await g(GU + '/files?' + qs({ uploadType: 'resumable', fields: CAMPOS_ARQ }), {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': mimeFinal, 'x-upload-content-length': String(corpo.length) },
      body: JSON.stringify({
        name: nome, parents: [idPasta], mimeType: mimeFinal, appProperties: ap,
        description: dados.nomeOriginal ? 'Arquivo original: ' + limpa(dados.nomeOriginal, 200) : undefined,
      }),
    });
    const destinoUp = ini.ok ? ini.headers.get('location') : null;
    if (!destinoUp) throw erro(502, 'O Google Drive não aceitou o envio (' + ini.status + ').');
    const fim = await g(destinoUp, { method: 'PUT', headers: { 'content-type': mimeFinal }, body: corpo });
    if (!fim.ok) throw erro(502, 'O Google Drive não gravou o arquivo (' + fim.status + ').');
    const a = await fim.json();
    return Object.assign(arquivoJson(Object.assign({ name: nome, mimeType: mimeFinal, size: corpo.length }, a)), { tipo });
  }
  /* renomeia para o nome padrão (se ainda não estiver) e/ou leva para a pasta certa da obra.
     Com tipo e obra: vai para o lugar do tipo (mapa → 01 Mapas; o resto → pasta da cotação).
     forcar (arrumar): o nome padrão sempre, mesmo que já tenha um nome padrão (o antigo ou outro). */
  async function moverArquivo(eu: Eu, p: any, forcar: boolean) {
    const id = String(p.id || '');
    if (!/^[A-Za-z0-9_-]{5,200}$/.test(id)) throw erro(400, 'Arquivo inválido.');
    const onde = await ondeEsta(id);
    if (!onde) throw erro(404, 'Este arquivo não está na pasta de compras do Drive.');
    const a = onde.arq;
    if (a.mimeType === PASTA_TIPO) throw erro(400, 'Isto é uma pasta, não um arquivo.');
    const tipo = TIPOS.includes(p.tipo) ? p.tipo : (p.pasta === 'mapas' ? 'mapa' : '');
    if (forcar && !tipo) throw erro(400, 'Tipo de arquivo inválido.');
    const dados = Object.assign({}, lerDados(p.dados));
    const corpo: Record<string, unknown> = {};
    const o: Record<string, string> = {};
    let pastaAlvo = (a.parents || [])[0];
    let ob: Obra | null = null;
    if (p.obra != null && (tipo || p.pasta != null)) {
      const obra = String(p.obra || '').trim();
      if (!obraValida(obra) || (!tipo && p.pasta != null)) throw erro(400, 'Pasta inválida.');
      ob = await obraInfo(eu, obra);
      const alvo = await destino(ob, tipo, dados, true, forcar) as string;
      if (alvo !== pastaAlvo) { o.addParents = alvo; o.removeParents = (a.parents || []).join(','); pastaAlvo = alvo; }
    }
    let nome = typeof p.nome === 'string' ? limpa(p.nome, 150) : '';
    if (!nome && tipo && (forcar || !jaNoPadrao(a.name))) {
      if (!ob) {   // sem obra: usa o código da obra onde o arquivo já está
        const oid = onde.obraPasta && onde.obraPasta.appProperties && String(onde.obraPasta.appProperties.zr3 || '').replace(/^obra:/, '');
        ob = oid && oid !== '-' && obraValida(oid) ? await obraInfo(eu, oid) : { id: '', nome: '', codigo: '', pasta: '' };
      }
      if (!dados.data && (tipo === 'mapa' || tipo === 'orcamento' || tipo === 'nota') && forcar) dados.data = a.createdTime;
      nome = nomePadrao(tipo, Object.assign(dados, { codigo: ob.codigo }), extensao(a.name, a.mimeType), agora());
    }
    if (nome) {
      const outros = (await arquivosDe(pastaAlvo, 'id,name')).filter(x => x.id !== id).map(x => x.name);
      const livre = nomeLivre(nome, outros);
      if (livre !== a.name) corpo.name = livre;
    }
    if (tipo) {
      const ap = marcasDoArquivo(tipo, dados), velho = a.appProperties || {};
      if (Object.entries(ap).some(([k, v]) => velho[k] !== v)) corpo.appProperties = ap;
    }
    if (!corpo.name && !o.addParents && !corpo.appProperties) return Object.assign(arquivoJson(a), { movido: false, renomeado: false });
    const r = await patch(id, corpo, o);
    return Object.assign(arquivoJson(Object.assign({}, a, r)), { movido: !!o.addParents, renomeado: !!corpo.name });
  }
  async function acaoRenomear(eu: Eu, p: any) {
    if (!MONTAR.includes(eu.papel || '')) throw erro(403, 'O seu acesso não arruma arquivos no Drive.');
    return moverArquivo(eu, p, false);
  }
  /* cópia repetida para a lixeira do Drive (fica 30 dias lá). Só quando o conteúdo é IDÊNTICO (md5 e tamanho)
     a outro arquivo da mesma obra que fica, e só se o que sai está fora do padrão ou é uma cópia "… (2).pdf". */
  async function acaoRepetido(eu: Eu, p: any) {
    if (!MONTAR.includes(eu.papel || '')) throw erro(403, 'O seu acesso não arruma arquivos no Drive.');
    const id = String(p.id || ''), igual = String(p.igual || '');
    if (!/^[A-Za-z0-9_-]{5,200}$/.test(id) || !/^[A-Za-z0-9_-]{5,200}$/.test(igual) || id === igual) throw erro(400, 'Arquivo inválido.');
    const [sai, fica] = [await ondeEsta(id), await ondeEsta(igual)];
    if (!sai || !fica) throw erro(404, 'Este arquivo não está na pasta de compras do Drive.');
    if (sai.arq.mimeType === PASTA_TIPO || fica.arq.mimeType === PASTA_TIPO) throw erro(400, 'Isto é uma pasta, não um arquivo.');
    if (!sai.obraPasta || !fica.obraPasta || sai.obraPasta.id !== fica.obraPasta.id) throw erro(400, 'Os dois arquivos não são da mesma obra.');
    const m1 = sai.arq.md5Checksum, m2 = fica.arq.md5Checksum;
    if (!m1 || m1 !== m2 || String(sai.arq.size) !== String(fica.arq.size)) throw erro(409, 'Os arquivos não são iguais: nada foi apagado.');
    const copia = /\s\(\d+\)(\.[a-z0-9]{2,5})?$/i.test(sai.arq.name || '');
    if (jaNoPadrao(sai.arq.name) && !copia) throw erro(409, 'Este arquivo já está no padrão: nada foi apagado.');
    await patch(id, { trashed: true }, {});
    return { lixeira: true, id, nome: sai.arq.name, igual: fica.arq.name };
  }
  async function acaoArrumar(eu: Eu, p: any) {
    if (eu.papel !== 'dev') throw erro(403, 'Só o desenvolvedor reorganiza o Drive.');
    if (p.obra == null) p.obra = '';
    return moverArquivo(eu, p, true);
  }
  /* reorganizar uma obra no padrão novo: pasta "P15 - Nome", 00/01/02/03 criadas, PDFs soltos de "1 Mapas de cotação"
     para "01 Mapas de cotação", e as pastas antigas VAZIAS para a lixeira. Nunca apaga nem mexe em arquivo desconhecido
     das pastas antigas 2, 3 e 4: a pasta fica, e a lista diz o que sobrou. Pode rodar de novo. */
  async function acaoReorganizar(eu: Eu, p: any) {
    if (eu.papel !== 'dev') throw erro(403, 'Só o desenvolvedor reorganiza o Drive.');
    const obra = String(p.obra || '').trim();
    if (!obraValida(obra)) throw erro(400, 'Obra inválida.');
    const ob = await obraInfo(eu, obra);
    const raiz = env('DRIVE_RAIZ_ID');
    const res: any = { obra, pasta: ob.pasta, achou: false, renomeada: false, mapasMovidos: 0, subpastas: 0, arquivosSubiram: 0, lixeira: [] as string[], mantidas: [] as any[] };
    const po = await pastaObra(ob, false);
    if (!po) return res;
    res.achou = true;
    res.renomeada = await renomearPasta(po, raiz, ob.pasta);
    await pasta(po, 'n:orcobra', PASTAS_NOVAS.orcobra, true);
    const p01 = await pasta(po, 'n:mapas', PASTAS_NOVAS.mapas, true) as string;
    const p02 = await pasta(po, 'n:cotacoes', PASTAS_NOVAS.cotacoes, true) as string;
    const p03 = await pasta(po, 'n:previos', PASTAS_NOVAS.previos, true) as string;
    // sem subpasta por cotação: o que está em "02 Cotações/P15-COT-025 - …" sobe para "02 Cotações" (prévio: "03 Prévios")
    res.subpastas = 0; res.arquivosSubiram = 0;
    for (const pp of [p02, p03]) {
      const subs = await listar(`'${esc(pp)}' in parents and mimeType = '${PASTA_TIPO}' and trashed = false`, 'id,name,appProperties');
      for (const sp of subs) {
        const ap = String((sp.appProperties && sp.appProperties.zr3) || '');
        if (!/^(cot|prev):/.test(ap) && !/^(p\d{2,3} )?(cot \d+|cot sem|prev)( |$)/.test(normal(sp.name))) continue;   // pasta de outra coisa: fica
        const r = await achatar(sp.id, pp);
        res.arquivosSubiram += r.movidos;
        if (r.apagada) res.subpastas++; else res.mantidas.push({ nome: sp.name, itens: -1, exemplos: [] });
        if (ap) esquecer(pp, ap);
      }
    }
    for (const k of Object.keys(PASTAS_ANTIGAS)) {
      const id = await pasta(po, 'pasta:' + k, PASTAS_ANTIGAS[k], false);
      if (!id) continue;
      if (k === 'mapas') {
        const soltos = (await arquivosDe(id, 'id,name,mimeType,parents', 'createdTime')).filter(x => /pdf/i.test(x.mimeType || '') || /\.pdf$/i.test(x.name || ''));
        if (soltos.length) {
          const nomes = (await arquivosDe(p01, 'name')).map(x => x.name);
          for (const s of soltos) {
            const livre = nomeLivre(s.name, nomes);
            nomes.push(livre);
            await patch(s.id, livre !== s.name ? { name: livre } : {}, { addParents: p01, removeParents: (s.parents || [id]).join(',') });
            res.mapasMovidos++;
          }
        }
      }
      const resto = await listar(`'${esc(id)}' in parents and trashed = false`, 'id,name,mimeType');
      if (!resto.length) {
        await patch(id, { trashed: true });
        esquecer(po, 'pasta:' + k);
        res.lixeira.push(PASTAS_ANTIGAS[k]);
      } else {
        res.mantidas.push({ nome: PASTAS_ANTIGAS[k], itens: resto.length, exemplos: resto.slice(0, 5).map(x => x.name) });
      }
    }
    return res;
  }

  return async function atender(req: Request): Promise<Response> {
    const h = cors(req.headers.get('origin'));
    const json = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), {
      status, headers: Object.assign({}, h, { 'content-type': 'application/json; charset=utf-8' }) });
    if (req.method === 'OPTIONS') return new Response('ok', { headers: h });
    const url = new URL(req.url);
    const acao = url.searchParams.get('acao') || '';
    const p: Record<string, any> = Object.fromEntries(url.searchParams);
    try {
      if (req.method !== 'POST' && req.method !== 'GET') throw erro(405, 'Método não aceito.');
      const faltam = SEGREDOS.filter(k => !env(k));
      if (faltam.length) {
        if (acao === 'estado') return json({ ligado: false, motivo: 'faltam os segredos ' + faltam.join(', ') + ' no Supabase' });
        throw erro(503, 'O Drive ainda não foi ligado (faltam segredos no Supabase).');
      }
      const eu = await quem(req);
      if (acao !== 'enviar' && /json/i.test(req.headers.get('content-type') || '')) {
        const b = await req.json().catch(() => null);
        if (b && typeof b === 'object') Object.assign(p, b);
      }
      if (acao === 'estado') {
        try { return json(await estado(eu)); }
        catch (e: any) {
          if (e.status === 403 || e.status === 401) throw e;
          return json({ ligado: false, motivo: e.message });
        }
      }
      if (!eu.papel) throw erro(403, 'Seu login ainda não tem acesso liberado.');
      if (acao === 'listar') return json(await acaoListar(eu, p));
      if (acao === 'baixar') return await acaoBaixar(eu, p, h);
      if (acao === 'enviar') return json(await acaoEnviar(eu, p, req));
      if (acao === 'renomear') return json(await acaoRenomear(eu, p));
      if (acao === 'repetido') return json(await acaoRepetido(eu, p));
      if (acao === 'arrumar') return json(await acaoArrumar(eu, p));
      if (acao === 'reorganizar') return json(await acaoReorganizar(eu, p));
      throw erro(400, 'Ação desconhecida.');
    } catch (e: any) {
      const st = Number(e && e.status) || 500;
      if (st >= 500) console.error('drive:', acao, e && (e.stack || e.message));
      return json({ erro: st >= 500 && !e.status ? 'Erro no Drive: ' + ((e && e.message) || e) : (e && e.message) || 'Erro.' }, st);
    }
  };
}

/* No Supabase (Deno): liga a função. No Node (testes), só exporta. */
const DENO = (globalThis as any).Deno;
if (DENO && typeof DENO.serve === 'function') {
  DENO.serve(criarApp({ env: (k: string) => DENO.env.get(k), fetch: (u: any, i?: any) => fetch(u, i) }));
}
