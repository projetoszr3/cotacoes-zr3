// Cotações ZR3 — função "drive": o site guarda e lê os arquivos na pasta "Drive de compras"
// do Google Drive, sem ninguém entrar com conta Google.
//
// A função entra no Drive como UMA conta Google da empresa (a dona da pasta), com o
// "refresh token" guardado nos segredos do Supabase (Edge Functions → Secrets):
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN, DRIVE_RAIZ_ID
// Nenhum desses valores fica no código (o repositório é público).
//
// Quem chama tem de estar logado no site; a função confere o login e o papel na tabela
// "equipe", com as mesmas regras do site (supabase/equipe.sql):
//   compras, diretoria, dev ...... leem e gravam tudo, em qualquer obra
//   gerente_obras ................ lê tudo; grava só nota/foto de entrega
//   obra ......................... lê e grava só "3 Ordens de compra" e "4 Notas e entregas"
//                                  (sem preço de fornecedor), e só da obra dele (se tiver obra_id)
//   sem papel .................... nada
//
// Pastas (criadas sozinhas, sem duplicar) dentro de DRIVE_RAIZ_ID:
//   <Obra>/1 Mapas de cotação · 2 Orçamentos dos fornecedores · 3 Ordens de compra · 4 Notas e entregas
//
// Ações (POST ...?acao=...): estado · listar · baixar · enviar · renomear (renomeia e/ou muda de pasta)
//
// Publicar: Supabase → Edge Functions → Deploy a new function → Via Editor, nome "drive",
// colar este arquivo inteiro; depois DESLIGAR "Verify JWT" (a função confere o login sozinha).
// Ou: npx supabase functions deploy drive --no-verify-jwt
//
// Testes (sem internet, com Drive e Supabase de mentira): node supabase/testes/drive-teste.mjs

const PASTAS: Record<string, string> = {
  mapas: '1 Mapas de cotação',
  orcamentos: '2 Orçamentos dos fornecedores',
  oc: '3 Ordens de compra',
  notas: '4 Notas e entregas',
};
const PASTA_DO_TIPO: Record<string, string> = { mapa: 'mapas', orcamento: 'orcamentos', oc: 'oc', nota: 'notas' };
const PAPEIS = ['compras', 'diretoria', 'dev', 'gerente_obras', 'obra'];
const MONTAR = ['compras', 'diretoria', 'dev'];
const PASTA_TIPO = 'application/vnd.google-apps.folder';
const G = 'https://www.googleapis.com/drive/v3';
const GU = 'https://www.googleapis.com/upload/drive/v3';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const MAX = 32 * 1024 * 1024;   // o mesmo limite da pasta "anexos" do Supabase
const SEGREDOS = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN', 'DRIVE_RAIZ_ID'];
const ORIGENS = ['https://projetoszr3.github.io'];
const CAMPOS_ARQ = 'id,name,mimeType,size,createdTime,modifiedTime,webViewLink,parents,appProperties,trashed';

type Deps = { env: (k: string) => string | undefined, fetch: typeof fetch, agora?: () => number };
type Eu = { id: string, papel: string | null, obra: string | null, jwt: string, chave: string };

function erro(status: number, msg: string): Error {
  return Object.assign(new Error(msg), { status });
}
const esc = (s: string) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
export const normal = (s: string) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const limpa = (s: unknown, n: number) => String(s == null ? '' : s).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
  .replace(/\s+/g, ' ').trim().slice(0, n).trim();

/* ---------- nomes padrão dos arquivos ---------- */
const EXT_MIME: Record<string, string> = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/heic': '.heic', 'image/gif': '.gif' };
export function extensao(nomeOriginal: string, mime: string): string {
  const m = /\.(pdf|png|jpe?g|webp|heic|gif)$/i.exec(String(nomeOriginal || ''));
  if (m) return '.' + m[1].toLowerCase().replace('jpeg', 'jpg');
  return EXT_MIME[String(mime || '').toLowerCase()] || '';
}
function dataBR(iso: string, agora: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  const d = new Date(agora - 3 * 3600 * 1000);   // hora de Brasília
  return `${String(d.getUTCDate()).padStart(2, '0')}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${d.getUTCFullYear()}`;
}
/* "Cot 25 - Hidrante PPR - Mapa rev 1.pdf", "Cot 25 - FORNECEDOR A - Orçamento rev 2.pdf",
   "Cot 25 - OC 4410 - FORNECEDOR A.pdf", "Cot 25 - Nota FORNECEDOR A 10-12-2026.jpg" */
export function nomePadrao(tipo: string, d: any, ext: string, agora = Date.now()): string {
  d = d || {};
  const num = String(d.numero == null ? '' : d.numero).replace(/\D/g, '');
  const cot = num ? 'Cot ' + num : 'Cot sem nº';
  const rev = (n: unknown) => 'rev ' + (Number.isFinite(Number(n)) && Number(n) >= 0 ? Math.floor(Number(n)) : 0);
  const p = (s: unknown) => limpa(s, 60);
  let base: string;
  if (tipo === 'mapa') base = `${cot} - ${p(d.material) || 'Material'} - Mapa ${rev(d.rev)}`;
  else if (tipo === 'orcamento') base = `${cot} - ${p(d.fornecedor) || 'Fornecedor'} - Orçamento ${rev(d.rev)}`;
  else if (tipo === 'oc') base = `${cot} - OC ${p(d.oc) || 'sem nº'} - ${p(d.fornecedor) || 'Fornecedor'}`;
  else base = `${cot} - Nota ${[p(d.fornecedor), dataBR(d.data, agora)].filter(Boolean).join(' ')}`;
  return limpa(base, 150) + (ext || '');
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
const jaNoPadrao = (nome: string) => /^Cot\s+(\d+|sem nº)\s+-\s/i.test(String(nome || ''));

/* ---------- quem pode o quê ---------- */
export function podeLerPasta(eu: { papel: string | null }, pasta: string | null): boolean {
  if (!eu.papel) return false;
  if (eu.papel === 'obra') return pasta === 'oc' || pasta === 'notas';   // a obra não vê preço de fornecedor
  return true;
}
export function podeEnviar(eu: { papel: string | null }, tipo: string): boolean {
  if (!eu.papel) return false;
  if (MONTAR.includes(eu.papel)) return true;
  return tipo === 'nota';   // gerente_obras e obra: só a nota/foto da chegada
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
  async function nomeDaObra(eu: Eu, obraId: string): Promise<string> {
    if (!obraId) return 'Sem obra';
    const base = env('SUPABASE_URL').replace(/\/+$/, '');
    const h = { apikey: eu.chave, authorization: 'Bearer ' + eu.jwt };
    for (const t of ['obras', 'orcamentos']) {
      try {
        const r = await f(`${base}/rest/v1/${t}?select=nome&obra_id=eq.${encodeURIComponent(obraId)}`, { headers: h });
        if (!r.ok) continue;
        const l = await r.json();
        if (Array.isArray(l) && l[0] && String(l[0].nome || '').trim()) return limpa(l[0].nome, 80);
      } catch (_) { /* tenta a próxima */ }
    }
    return limpa(obraId, 80);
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

  /* Acha a pasta (pela marca "zr3" que a função põe nela ou pelo nome, sem acento/maiúscula);
     se não houver e criar = true, cria. Nunca cria duas: uma trava por pasta, e na dúvida vale a mais antiga. */
  async function pasta(pai: string, chave: string, nome: string, criar: boolean): Promise<string | null> {
    const k = pai + '|' + chave;
    const c = pastas.get(k);
    if (c && agora() - c.em < VIDA) return c.id;
    const kt = k + '|' + criar;
    const andando = travas.get(kt);
    if (andando) return andando;
    const p = (async () => {
      const filhas = await listar(`'${esc(pai)}' in parents and mimeType = '${PASTA_TIPO}' and trashed = false`, 'id,name,appProperties,createdTime', 'createdTime');
      let a = filhas.find(x => x.appProperties && x.appProperties.zr3 === chave)
        || filhas.find(x => normal(x.name) === normal(nome));
      if (a) {
        if (!(a.appProperties && a.appProperties.zr3 === chave)) {
          try {   // marca a pasta feita à mão: se alguém renomear, continua sendo achada
            await gj(G + '/files/' + encodeURIComponent(a.id) + '?' + qs({ fields: 'id' }), {
              method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ appProperties: { zr3: chave } }) });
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
  async function pastaDaObra(eu: Eu, obraId: string, chavePasta: string, criar: boolean): Promise<string | null> {
    const raiz = env('DRIVE_RAIZ_ID');
    const po = await pasta(raiz, 'obra:' + (obraId || '-'), await nomeDaObra(eu, obraId), criar);
    if (!po) return null;
    return pasta(po, 'pasta:' + chavePasta, PASTAS[chavePasta], criar);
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
  function chaveDaSub(sub: any): string | null {
    if (!sub) return null;
    const ap = (sub.appProperties && sub.appProperties.zr3) || '';
    if (/^pasta:/.test(ap) && PASTAS[ap.slice(6)]) return ap.slice(6);
    for (const [k, n] of Object.entries(PASTAS)) if (normal(n) === normal(sub.name)) return k;
    return null;
  }
  /* o arquivo pode ser lido/mexido por este login? (obra presa à obra dela; obra só OC e notas) */
  async function conferirArquivo(eu: Eu, onde: { obraPasta: any, sub: any }) {
    if (!podeLerPasta(eu, chaveDaSub(onde.sub))) throw erro(403, 'O seu acesso não abre este arquivo.');
    if (eu.papel === 'obra' && eu.obra) {
      const minha = await pasta(env('DRIVE_RAIZ_ID'), 'obra:' + eu.obra, await nomeDaObra(eu, eu.obra), false);
      if (!onde.obraPasta || onde.obraPasta.id !== minha) throw erro(403, 'Este arquivo é de outra obra.');
    }
  }
  const arquivoJson = (a: any) => ({
    id: a.id, nome: a.name, mime: a.mimeType || '', tam: a.size != null ? Number(a.size) : null,
    criado: a.createdTime || null, modificado: a.modifiedTime || null,
    link: a.webViewLink || `https://drive.google.com/file/d/${a.id}/view`,
  });
  async function hashCurto(s: string): Promise<string> {
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
    return [...new Uint8Array(b)].slice(0, 20).map(x => x.toString(16).padStart(2, '0')).join('');
  }
  const obraValida = (o: string) => o === '' || /^[a-z0-9]+(-[a-z0-9]+)*$/.test(o) && o.length <= 60;

  /* --- ações --- */
  async function estado(eu: Eu) {
    if (!eu.papel) throw erro(403, 'Seu login ainda não tem acesso liberado.');
    if (estadoOk && agora() - estadoOk.em < 5 * 60 * 1000) return estadoOk.j;
    const raiz = await meta(env('DRIVE_RAIZ_ID'), 'id,name,mimeType,trashed').catch((e: any) => {
      if (e.status === 404) throw erro(503, 'a pasta DRIVE_RAIZ_ID não existe ou a conta do Google não tem acesso a ela');
      throw e;
    });
    if (raiz.mimeType !== PASTA_TIPO || raiz.trashed) throw erro(503, 'o DRIVE_RAIZ_ID não é uma pasta (ou está na lixeira)');
    const j = { ligado: true, raiz: { nome: raiz.name, link: 'https://drive.google.com/drive/folders/' + raiz.id } };
    estadoOk = { em: agora(), j };
    return j;
  }
  async function acaoListar(eu: Eu, p: Record<string, string>) {
    const obra = String(p.obra || '').trim(), chavePasta = String(p.pasta || '');
    if (!PASTAS[chavePasta]) throw erro(400, 'Pasta inválida.');
    if (!obraValida(obra)) throw erro(400, 'Obra inválida.');
    if (!podeLerPasta(eu, chavePasta)) throw erro(403, 'O seu acesso não abre esta pasta.');
    if (!podeObra(eu, obra)) throw erro(403, 'Esta pasta é de outra obra.');
    const id = await pastaDaObra(eu, obra, chavePasta, MONTAR.includes(eu.papel || ''));
    if (!id) return { pasta: null, arquivos: [] };
    const arqs = await listar(`'${esc(id)}' in parents and mimeType != '${PASTA_TIPO}' and trashed = false`, CAMPOS_ARQ, 'createdTime desc');
    return { pasta: { id, nome: PASTAS[chavePasta], link: 'https://drive.google.com/drive/folders/' + id }, arquivos: arqs.map(arquivoJson) };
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
    const chavePasta = PASTA_DO_TIPO[tipo];
    const obra = String(p.obra || '').trim();
    if (!chavePasta) throw erro(400, 'Tipo de arquivo inválido.');
    if (!obraValida(obra)) throw erro(400, 'Obra inválida.');
    if (!podeEnviar(eu, tipo)) throw erro(403, 'O seu acesso não grava este tipo de arquivo.');
    if (!podeObra(eu, obra)) throw erro(403, 'Esta cotação é de outra obra.');
    if (eu.papel === 'obra' && eu.obra && !obra) throw erro(403, 'Cotação sem obra: o seu acesso não grava aqui.');
    let dados: any = {};
    try { dados = p.dados ? JSON.parse(p.dados) : {}; } catch (_) { throw erro(400, 'Dados do arquivo inválidos.'); }
    if (!dados || typeof dados !== 'object') dados = {};
    const mime = String(req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase() || 'application/octet-stream';
    if (!(mime === 'application/pdf' || /^image\//.test(mime) || (mime === 'application/octet-stream' && extensao(dados.nomeOriginal, '')))) {
      throw erro(415, 'Só PDF ou imagem.');
    }
    const tam0 = Number(req.headers.get('content-length') || 0);
    if (tam0 > MAX) throw erro(413, 'O arquivo passa de 32 MB.');
    const corpo = new Uint8Array(await req.arrayBuffer());
    if (!corpo.length) throw erro(400, 'Arquivo vazio.');
    if (corpo.length > MAX) throw erro(413, 'O arquivo passa de 32 MB.');
    const idPasta = await pastaDaObra(eu, obra, chavePasta, true) as string;
    // cópia de arquivo antigo (do Supabase): se já foi copiado antes, devolve o mesmo, sem duplicar
    const ap: Record<string, string> = {};
    if (typeof dados.origem === 'string' && dados.origem) {
      ap.zr3_origem = await hashCurto(dados.origem);
      const ja = await listar(`'${esc(idPasta)}' in parents and trashed = false and appProperties has { key='zr3_origem' and value='${ap.zr3_origem}' }`, CAMPOS_ARQ);
      if (ja.length) return Object.assign(arquivoJson(ja[0]), { pasta: chavePasta, jaExistia: true });
    }
    const num = String(dados.numero == null ? '' : dados.numero).replace(/\D/g, '');
    if (num) ap.zr3_cot = num;
    const existentes = (await listar(`'${esc(idPasta)}' in parents and mimeType != '${PASTA_TIPO}' and trashed = false`, 'name')).map(x => x.name);
    const mimeFinal = mime === 'application/octet-stream' ? (Object.entries(EXT_MIME).find(([, e]) => e === extensao(dados.nomeOriginal, ''))?.[0] || mime) : mime;
    const nome = nomeLivre(nomePadrao(tipo, dados, extensao(dados.nomeOriginal, mimeFinal), agora()), existentes);
    // envio "resumable": serve para qualquer tamanho (o simples vai só até 5 MB)
    const ini = await g(GU + '/files?' + qs({ uploadType: 'resumable', fields: CAMPOS_ARQ }), {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': mimeFinal, 'x-upload-content-length': String(corpo.length) },
      body: JSON.stringify({
        name: nome, parents: [idPasta], mimeType: mimeFinal, appProperties: ap,
        description: dados.nomeOriginal ? 'Arquivo original: ' + limpa(dados.nomeOriginal, 200) : undefined,
      }),
    });
    const destino = ini.ok ? ini.headers.get('location') : null;
    if (!destino) throw erro(502, 'O Google Drive não aceitou o envio (' + ini.status + ').');
    const fim = await g(destino, { method: 'PUT', headers: { 'content-type': mimeFinal }, body: corpo });
    if (!fim.ok) throw erro(502, 'O Google Drive não gravou o arquivo (' + fim.status + ').');
    const a = await fim.json();
    return Object.assign(arquivoJson(Object.assign({ name: nome, mimeType: mimeFinal, size: corpo.length }, a)), { pasta: chavePasta });
  }
  /* renomeia para o nome padrão (se ainda não estiver) e/ou leva para a pasta certa da obra */
  async function acaoRenomear(eu: Eu, p: any) {
    if (!MONTAR.includes(eu.papel || '')) throw erro(403, 'O seu acesso não arruma arquivos no Drive.');
    const id = String(p.id || '');
    if (!/^[A-Za-z0-9_-]{5,200}$/.test(id)) throw erro(400, 'Arquivo inválido.');
    const onde = await ondeEsta(id);
    if (!onde) throw erro(404, 'Este arquivo não está na pasta de compras do Drive.');
    const a = onde.arq;
    const corpo: Record<string, unknown> = {};
    const o: Record<string, string> = { fields: CAMPOS_ARQ };
    let pastaAlvo = (a.parents || [])[0];
    if (p.pasta != null && p.obra != null) {
      const obra = String(p.obra || '').trim(), chavePasta = String(p.pasta || '');
      if (!PASTAS[chavePasta] || !obraValida(obra)) throw erro(400, 'Pasta inválida.');
      const alvo = await pastaDaObra(eu, obra, chavePasta, true) as string;
      if (alvo !== pastaAlvo) { o.addParents = alvo; o.removeParents = (a.parents || []).join(','); pastaAlvo = alvo; }
    }
    let nome = typeof p.nome === 'string' ? limpa(p.nome, 150) : '';
    if (!nome && p.tipo && PASTA_DO_TIPO[p.tipo] && !jaNoPadrao(a.name)) {
      nome = nomePadrao(p.tipo, Object.assign({}, p.dados || {}, { nomeOriginal: a.name }), extensao(a.name, a.mimeType), agora());
    }
    if (nome && nome !== a.name) {
      const outros = (await listar(`'${esc(pastaAlvo)}' in parents and mimeType != '${PASTA_TIPO}' and trashed = false`, 'id,name'))
        .filter(x => x.id !== id).map(x => x.name);
      corpo.name = nomeLivre(nome, outros);
    }
    if (!corpo.name && !o.addParents) return arquivoJson(a);
    const r = await gj(G + '/files/' + encodeURIComponent(id) + '?' + qs(o), {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo),
    });
    return arquivoJson(Object.assign({}, a, r));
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
