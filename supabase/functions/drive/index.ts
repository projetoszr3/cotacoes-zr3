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

/* dentro de "02 Cotações": a Joci põe em "abertas" e, fechado com o fornecedor, arrasta para "fechadas" (pedido 14/12) */
const SUB_COT: Record<string, string> = { abertas: 'Cotações abertas', fechadas: 'Cotações fechadas' };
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

/* lerPdf: bytes do PDF -> páginas [[{s,x,y,w}]] (nos testes, um leitor falso; no Supabase, o unpdf/pdf.js) */
type Deps = { env: (k: string) => string | undefined, fetch: typeof fetch, agora?: () => number, lerPdf?: (b: Uint8Array) => Promise<any[]> };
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

// ==== LEITURA: gerado por leitura-gerar.mjs a partir de js/app.js e js/drive.js. NÃO EDITE AQUI. ====
// deno-lint-ignore-file
// @ts-ignore: código do site (JavaScript), sem tipos
const LEITURA: any = (() => {
function parseNum(s){
  s = String(s==null?'':s).trim().replace(/R\$|\s/g,'');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g,'').replace(',','.');
  const n = Number(s);
  return isFinite(n) ? n : NaN;
}
const semAcentoMin = s => String(s||'').normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase();
const PARADAS = new Set(['de','da','do','das','dos','para','com','em','e','a','o','x','c','p','ou','na','no','tipo','ref']);
function tokens(s){
  const t = semAcentoMin(s).replace(/[º°ª]/g,' ').split(/[^a-z0-9.,/]+/).flatMap(w=>{
    w = w.replace(/^[.,/]+|[.,/]+$/g,''); if (!w) return [];
    const nums = w.match(/\d+(?:[.,]\d+)?/g) || [];          // 75mm -> 75mm + 75 ; 75x50mm -> 75x50mm + 75 + 50
    return nums.length && nums.join('')!==w ? [w, ...new Set(nums)] : [w];
  });
  return t.filter(w=>!PARADAS.has(w));
}
function parecido(a, b){
  const A = new Set(tokens(a)), B = new Set(tokens(b));
  if (!A.size || !B.size) return 0;
  // palavra pesa mais; número pesa 1; "75mm" quase nada (o 75 já conta sozinho)
  let s = 0; for (const w of A) if (B.has(w)) s += /^\d+(?:[.,]\d+)?$/.test(w) ? 1 : /\d/.test(w) ? 0.3 : 1.5;
  return s / Math.sqrt(A.size * B.size);
}
const OBRA_PARADAS = new Set(['residencial','obra','material','materiais','studio','edificio','scp','ltda','me','zr3','empreendimentos','administradora','bens','comercial','marketing','r0','r1','r2','r3']);
function linhasDoTexto(paginas){
  const out = [];
  for (const its of paginas){
    const ord = its.slice().sort((a,b)=>b.y-a.y || a.x-b.x);
    let lin = [];
    const fecha = ()=>{ if(!lin.length) return; lin.sort((a,b)=>a.x-b.x); let s='', fim=null;
      for (const i of lin){ s += fim==null ? i.s : (i.x-fim > 6 ? '  ' : ' ') + i.s; fim = i.x + (i.w || i.s.length*4); }
      out.push(s); lin=[]; };
    for (const i of ord){ if (lin.length && Math.abs(lin[0].y-i.y) > 2.5) fecha(); lin.push(i); }
    fecha();
  }
  return out;
}
const RX_NUM_BR = /^(?:R\$)?(\d{1,3}(?:\.\d{3})+|\d+),(\d{1,6})$/;
const RX_UNID = /^(un|und|unid|pc|pç|pca|m|mt|mts|cx|kg|br|cj|rl|rolo|pct|jg|l|lt|par|sc|gl)$/i;
function linhasFornecedor(texto, ocr){
  const linhas = [], fim = {};
  let ultima = null, cont = 0;   // linha de produto anterior: a descrição pode continuar nas linhas de baixo (ex.: Luxcenter)
  for (const bruta of String(texto||'').split(/\r?\n/)){
    const l = bruta.replace(/R\$\s+/g,'R$').replace(/[|\[\]{}]/g,' ').replace(/(\d)\)/g,'$1 ').trim();
    if (!l) continue;
    const tot = /^(sub-?total|desconto|acr[eé]scimo|total|frete|valor l[ií]quido)\b[^\d]*?(?:R\$)?\s*([\d.]+,\d{2})\s*$/i.exec(l);
    if (/^subtot\b|^sub-?total\s*:/i.test(l) && !tot){ ultima = null; continue; }
    if (tot){ const k = semAcentoMin(tot[1]).replace('-','').replace(/^valor liquido$/,'total'); if (fim[k]==null) fim[k] = parseNum(tot[2]); ultima = null; continue; }
    const pal = l.split(/\s+/);
    const nums = [];
    // número com vírgula; inteiro (quantidade "225"); e, da leitura de foto, a vírgula que sumiu ("135" = 1,35) ou virou barra ("3/73")
    pal.forEach((w,i)=>{
      if (RX_NUM_BR.test(w)) nums.push({i, v:parseNum(w)});
      else if (/^\d{1,5}$/.test(w)) nums.push({i, v:Number(w), int:true, alt: ocr && w.length >= 3 ? Number(w)/100 : null});
      else if (ocr && /^\d{1,4}\/\d{2}$/.test(w)) nums.push({i, v:null, int:true, alt:parseNum(w.replace('/',','))});
    });
    const decs = nums.filter(n=>!n.int);
    // procura quant × preço = total entre os últimos números (pula colunas de desconto/IPI no meio);
    // a quantidade pode vir sem vírgula ("225") e no começo da linha, antes da descrição.
    // Preço e total corrigidos (alt) só valem se a conta fechar.
    const ult = nums.slice(-8); let ach = null;
    const valores = n => n.int ? (n.alt!=null ? [n.alt] : []) : [n.v];
    if (decs.length >= 1)
      for (let c=ult.length-1; c>=2 && !ach; c--) for (let b=c-1; b>=1 && !ach; b--) for (let a=b-1; a>=0 && !ach; a--){
        const q = ult[a].v; if (!(q > 0)) continue;
        for (const u of valores(ult[b])) for (const t of valores(ult[c])){
          if (!ach && u>0 && Math.abs(q*u-t) <= Math.max(0.03, t*0.006)) ach = {a:ult[a], b:Object.assign({}, ult[b], {v:u}), c:Object.assign({}, ult[c], {v:t})};
        }
      }
    let ok = !!ach;
    if (!ach && decs.length >= 3){ const [a,b,c] = decs.slice(-3); ach = {a,b,c}; }
    // foto sem o preço unitário ("250,00   460,83"): quantidade redonda e total → preço = total ÷ quantidade, para conferir
    if (!ach && ocr && decs.length === 2 && Number.isInteger(decs[0].v) && decs[0].v > 0 && decs[1].v > decs[0].v*0.01){
      const [a,c] = decs; ach = {a, b:{i:c.i, v:Math.round(c.v/a.v*10000)/10000}, c};
    }
    if (!ach){
      // sem números: é o resto da descrição do produto de cima
      if (ultima && cont < 3 && !decs.length && /[a-zà-ú]{3}/i.test(l) && !/:\s|p[aá]gina\s+\d|^(sub-?total|total|valor|desconto|frete|observa)/i.test(l)){ ultima.desc = (ultima.desc+' '+l).trim(); cont++; }
      continue;
    }
    let antes = pal.slice(0, ach.a.i);
    if (!antes.length) antes = pal.slice(ach.a.i+1, ach.b.i);   // "225  1232 - ELETRODUTO …  2,58  580,50": quantidade antes da descrição
    while (antes.length && RX_UNID.test(antes[antes.length-1])) antes.pop();
    while (antes.length && /^\d{8}$/.test(antes[antes.length-1])) antes.pop();   // NCM no fim (ex.: SSA)
    if (antes.length > 2 && /^\d{1,3}$/.test(antes[0]) && /^\d[\d.\-]{2,}$/.test(antes[1])) antes.shift();   // nº do item antes do código
    let cod = '';
    if (antes.length && /^\d[\d.\-]{2,}$/.test(antes[0])) cod = antes.shift();
    const desc = antes.join(' ').replace(/^[—–\-.\s]+/,'').trim();
    if (!/[a-zà-ú]{3}/i.test(desc)){ ultima = null; continue; }
    ultima = {cod, desc, q:ach.a.v, u:ach.b.v, t:ach.c.v, ok}; cont = 0;
    linhas.push(ultima);
  }
  return {linhas, total: fim.total ?? null, subtotal: fim.subtotal ?? null, desconto: fim.desconto ?? null, frete: fim.frete ?? null};
}
const fatorUnid = it => { const m = /^(\d+(?:[.,]\d+)?)\s*(m|mt|mts|metros?)$/i.exec(String(it && it.unid || '').trim()); const n = m ? parseNum(m[1]) : 1; return n > 1 ? n : 1; };
const qtdBate = (q, it) => { const Q = Number(it && it.quant); if (!(Q > 0) || !(q > 0)) return false; const f = fatorUnid(it); return Math.abs(q-Q) < 1e-6 || (f > 1 && Math.abs(q-Q*f) < 1e-6); };
const descSolta = s => String(s||'').replace(/([a-zà-ú])([A-ZÀ-Ú])/g,'$1 $2').replace(/([A-Za-zÀ-ú])(\d)/g,'$1 $2').replace(/(\d)([A-Za-zÀ-ú])/g,'$1 $2').replace(/([º°])(\d)/g,'$1 $2');
const MM_POL = {15:['1/2'], 16:['1/2'], 20:['1/2'], 25:['3/4'], 32:['1'], 40:['1.1/4','1.1/2'], 50:['1.1/2','2'], 60:['2'], 75:['2.1/2','3'], 85:['3'], 100:['4'], 110:['4'], 150:['6']};
function bitolas(s){
  const t = semAcentoMin(s).replace(/(\d),(\d)/g,'$1.$2'), out = new Set();
  for (const m of t.matchAll(/(?<![\d.\/])(?:(\d)[.\s-])?(\d{1,2})\/(2|4|8|16)(?![\d\/])/g)) out.add((m[1] ? m[1]+'.' : '')+m[2]+'/'+m[3]);
  for (const m of t.matchAll(/(?<![\d.\/])(\d{1,2})\s*(?:"|''|pol\b|polegadas?\b)/g)) out.add(String(Number(m[1])));
  for (const m of t.matchAll(/(?<![\d.])(\d{2,3})\s*mm(?![²2a-z])/g)) (MM_POL[m[1]]||[]).forEach(p=>out.add(p));
  for (const m of t.matchAll(/\bdn\s*(\d{2,3})\b/g)) (MM_POL[m[1]]||[]).forEach(p=>out.add(p));
  return out;
}
function pontosBitola(a, b){
  const A = bitolas(a), B = bitolas(b);
  if (A.size && B.size) return [...A].some(x=>B.has(x)) ? 0.6 : -0.8;
  const [com, sem] = A.size ? [A, b] : [B, a];
  if (!com.size) return 0;
  const nums = new Set(tokens(sem).filter(w=>/^\d$/.test(w)));
  return [...com].some(x=>nums.has(x)) ? 0.4 : 0;
}
function casarLinhas(linhas, itens){
  // linhas com o mesmo código do fornecedor (ou mesma descrição) viram um grupo: somam a quantidade
  const grupos = new Map();
  linhas.forEach((l,k)=>{ const ch = l.cod || semAcentoMin(l.desc); if (!grupos.has(ch)) grupos.set(ch, {ks:[], q:0, desc:l.desc}); const g = grupos.get(ch); g.ks.push(k); g.q += l.q; });
  const pares = [];
  for (const g of grupos.values()) for (const it of itens){
    let s = parecido(descSolta(g.desc), descSolta(it.descricao));
    const pa = tokens(descSolta(g.desc))[0], pb = tokens(descSolta(it.descricao))[0];
    if (pa && pa===pb) s += 0.3;
    if (qtdBate(g.q, it)) s += 0.5;
    s += pontosBitola(g.desc, it.descricao);
    if (s >= 0.9) pares.push({g, it, s});
  }
  pares.sort((a,b)=>b.s-a.s);
  const usadoG = new Set(), usadoI = new Set(), out = linhas.map(()=>'');
  const liga = (g, it) => { usadoG.add(g); usadoI.add(it.id); g.ks.forEach(k=>out[k]=it.id); };
  for (const p of pares){ if (usadoG.has(p.g) || usadoI.has(p.it.id)) continue; liga(p.g, p.it); }
  // Nome diferente no PDF ("MANGUEIRA CORRUGADA" × "ELETRODUTO CORRUGADO"): liga pela quantidade
  // quando só uma linha que sobrou e só um item que sobrou têm aquela quantidade. Itens repetidos no mapa contam como um.
  for (let volta = 0; volta < 3; volta++){
    let mudou = false;
    const gs = [...grupos.values()].filter(g=>!usadoG.has(g));
    const chaveIt = it => semAcentoMin(it.descricao)+'|'+it.quant;
    const jaLigado = new Set(itens.filter(it=>usadoI.has(it.id)).map(chaveIt));
    // item repetido no mapa: fica o PRIMEIRO (o new Map ficava com o último, e o preço ia para a linha repetida lá embaixo)
    const unicos = [], vistos = new Set();
    for (const it of itens){ const k = chaveIt(it); if (jaLigado.has(k) || vistos.has(k)) continue; vistos.add(k); unicos.push(it); }
    for (const g of gs){
      if (usadoG.has(g)) continue;
      const cand = unicos.filter(it=>!usadoI.has(it.id) && qtdBate(g.q, it));
      if (cand.length !== 1) continue;
      if (gs.filter(h=>h!==g && qtdBate(h.q, cand[0])).length) continue;
      liga(g, cand[0]); mudou = true;
    }
    if (!mudou) break;
  }
  return out;
}
function nomeDoArquivo(nome){
  const padrao = / - ORC - (.+?) - rev\d+/i.exec(String(nome||''));   // "P13-COT-567 - ORC - LUXCENTER - rev0 - 2026-12-14.pdf"
  if (padrao) return padrao[1].trim();
  return String(nome||'').replace(/\.[a-z0-9]+$/i,'').replace(/^(cot(a[cç][aã]o)?|or[cç](amento)?)[\s._-]+/i,'').replace(/[\s._-]+\d[\d\s._/-]*$/,'').replace(/[_]+/g,' ').trim();
}
const ehPdf = a => /pdf/i.test(a.mime||'') || /\.pdf$/i.test(a.nome||'');
const ehPdfOuImagem = a => ehPdf(a) || /^image\//i.test(a.mime||'') || /\.(png|jpe?g|webp|heic)$/i.test(a.nome||'');
const jaNoPadraoArq = nome => /^Cot\s+(\d+|sem nº)\s+-\s/i.test(String(nome||'')) || /^(P\d{2,3}-)?(COT-(\d{3,}|sem nº)|PREV)\s-\s/.test(String(nome||''));
const PALAVRAS_EMPRESA = /\b(comercio|comercial|materiais|material|distribuidora|distribuicao|industria|eletric|hidraul|ferragens|ferro|aco|construc|tubos|conexoes|madeireira|atacad|representac|metalurg|tintas|vidros|cimento|eletro|parafusos)/;
const NAO_E_EMPRESA = /\b(rua|r\.|avenida|av\.|rodovia|bairro|cep|sala|centro|fone|telefone|celular|whats|orcamento|pedido|proposta|validade|data|pagina|cliente|vendedor|documento|recibo|cnpj|cpf|inscri|emitente|endereco|cidade|nome|total|subtotal|condicao|pagamento|entrega|frete|prazo|e-?mail|site|www|http|funcionari[oa]|atendente|representante|consultor|vendas)\b/;
const inicioInteiro = seg => { const out = []; for (const w of seg.split(/\s+/)){ if (w.length <= 2) break; out.push(w); } return out.join(' '); };
const PALAVRAS_EMPRESA_J = /(comercio|comercial|materiais|distribuidora|industria|eletric|hidraul|ferragens|construc|tubos|conexoes|madeireira|atacad|metalurg|tintas|vidros)/;
const NAO_JUNTO = /(rua|avenida|rodovia|bairro|cep|fone|telefone|orcamento|documento|cnpj|cpf|inscri|emitente|endereco|cidade|vendedor|validade|pagina)/;
const GENERICAS = new Set(['materiais','material','eletricos','eletrico','eletrica','comercio','comercial','distribuidora','dist','de','e','do','da','dos','das','hidraulicos','hidraulica','construcao','industria','ferragens','tubos','conexoes','ltda','me','epp','eireli','sa','cia','representacoes']);
function nomeEmpresaDoTexto(texto){
  const linhas = String(texto||'').split(/\r?\n/).map(l=>l.trim()).filter(Boolean).slice(0, 40);
  // PDF com letras espaçadas ("SSA M A T E RI A I S E LE T RI C O S"): as checagens olham o texto sem espaços
  const junto = l => l.replace(/\s+/g, '');
  const cnpjOutro = k => linhas.slice(k, k+8).map(junto).some(l=>/cnpj/i.test(l) && /\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}/.test(l) && !/20\.?730\.?116/.test(l));
  let melhor = null, nota = 0;
  linhas.forEach((l, k)=>{
    for (const seg0 of l.split(/\s{2,}|\s[|]\s/)){
      const seg = seg0.replace(/^[^A-Za-zÀ-ú]+/, '').replace(/[^A-Za-zÀ-ú.)]+$/, '').trim();
      const base = semAcentoMin(seg), baseJ = base.replace(/\s+/g, '');
      const espacada = seg.split(/\s+/).filter(w=>w.length <= 2).length >= 4;
      const letras = (seg.match(/[A-Za-zÀ-ú]/g)||[]).length;
      if (letras < 4 || letras/junto(seg).length < 0.6 || /zr3/i.test(seg) || /[:@]/.test(seg) || NAO_E_EMPRESA.test(base) || (espacada && NAO_JUNTO.test(baseJ))) continue;
      let s = (40-k)/40;
      if (/\b(ltda|eireli|epp|s\/a|s\.a)\b|\bme$/i.test(seg)) s += 3;
      if (PALAVRAS_EMPRESA.test(base) || (espacada && PALAVRAS_EMPRESA_J.test(baseJ))) s += 1.5;
      const mai = (seg.match(/[A-ZÀ-Ú]/g)||[]).length;
      if (mai/letras > 0.7) s += 1;
      if (cnpjOutro(k)) s += 2;
      if (s > nota){ nota = s; melhor = espacada ? (inicioInteiro(seg) || junto(seg)) : seg; }
    }
  });
  if (!melhor || nota < 3) return '';
  const pal = melhor.replace(/\b(ltda|eireli|epp|s\/a|s\.a|cia)\b\.?|\s+me$/gi, ' ').split(/\s+/).filter(Boolean);
  while (pal.length > 1 && /\d/.test(pal[0])) pal.shift();   // sujeira da leitura da foto antes do nome ("1E6EA")
  return pal.slice(0, 5).join(' ').replace(/[\s.,-]+$/, '').toUpperCase().slice(0, 50);
}
function colunaDoFornecedor(d, nome){
  const pal = s => new Set(semAcentoMin(s).split(/[^a-z0-9]+/).filter(w=>w.length >= 3 && !GENERICAS.has(w)));
  const A = pal(nome); if (!A.size) return null;
  for (const [fid, f] of Object.entries(d.fornecedores||{})){
    if (!f || !f.nome) continue;
    for (const w of pal(f.nome)) if (A.has(w)) return Object.assign({id:fid}, f);
  }
  return null;
}
function fornecedorDoArquivo(d, a, texto){
  const lido = nomeEmpresaDoTexto(texto);
  const col = lido ? colunaDoFornecedor(d, lido) : null;
  const forn = (col && col.nome) || lido || (nomeDoArquivo(a.nome) || '').toUpperCase();
  return {forn: String(forn||'').replace(/\s+/g,' ').trim().slice(0, 60), col};
}
const ehDestaCotacao = (d, r, nomeArq) => pontosDaCotacao(d, r, nomeArq) > 0;
function pontosDaCotacao(d, r, nomeArq){
  const itens = Object.entries(d.itens||{}).filter(([,v])=>v).map(([iid,v])=>Object.assign({id:iid}, v));
  const linhas = (r && r.linhas) || [];
  if (!itens.length || !linhas.length) return 0;
  const casa = casarLinhas(linhas, itens), porId = new Map(itens.map(it=>[it.id, it]));
  const lig = casa.filter(Boolean).length;
  const comQtd = linhas.filter((l,k)=>casa[k] && qtdBate(l.q, porId.get(casa[k]))).length;
  // "forte": além da quantidade, a descrição parece (a quantidade sozinha pode bater por acaso: 9 = 9).
  // Na foto a leitura gruda as palavras ("DEPVCFLEXCORRUGADO"): vale também uma palavra do item (6+ letras) no meio do texto.
  const grudado = s => semAcentoMin(s).replace(/[^a-z0-9]/g, '');
  const forte = linhas.filter((l,k)=>{ const it = casa[k] && porId.get(casa[k]); if (!it || !qtdBate(l.q, it)) return false;
    const a = descSolta(l.desc), b = descSolta(it.descricao), pa = tokens(a)[0];
    if (parecido(a, b) + (pa && pa===tokens(b)[0] ? 0.3 : 0) >= 0.6) return true;
    const ga = grudado(l.desc);
    return semAcentoMin(it.descricao).split(/[^a-z0-9]+/).some(w=>w.length >= 6 && !/^\d+$/.test(w) && ga.includes(w)); }).length;
  const n = Number(d.numero), comNumero = n > 0 && new RegExp('(^|\\D)0*'+n+'(\\D|$)').test(String(nomeArq||'').replace(/\.[a-z0-9]{2,5}$/i, ''));
  if (comNumero) return forte >= 1 ? forte : 0;
  return forte >= 2 && comQtd >= 2 && lig/linhas.length >= 0.5 ? forte : 0;
}
const copiaN = nome => /\s\(\d+\)(\.[a-z0-9]{2,5})?$/i.test(String(nome||''));
  return { parseNum, semAcentoMin, PARADAS, tokens, parecido, OBRA_PARADAS, linhasDoTexto, RX_NUM_BR, RX_UNID, linhasFornecedor, fatorUnid, qtdBate, descSolta, MM_POL, bitolas, pontosBitola, casarLinhas, nomeDoArquivo, ehPdf, ehPdfOuImagem, jaNoPadraoArq, PALAVRAS_EMPRESA, NAO_E_EMPRESA, inicioInteiro, PALAVRAS_EMPRESA_J, NAO_JUNTO, GENERICAS, nomeEmpresaDoTexto, colunaDoFornecedor, fornecedorDoArquivo, ehDestaCotacao, pontosDaCotacao, copiaN };
})();
// ==== FIM DA LEITURA ====

/* O leitor de foto do Google devolve UMA COLUNA POR LINHA ("ELETRODUTO …", "25", "225", "1,970", "443,25", …), e não a linha
   do produto inteira. Aqui: os números em sequência viram trios quantidade × preço = total, ligados às descrições na mesma
   ordem. Só a parte da tabela (da linha "Produto"/"Descrição" até "Peso"/"Valor total"/…). */
const ROTULO_COL = /^(emb|qtde?|quant|unit|total|ipi|icms|peso|cubagem|valor|desc\.|produto|c[oó]d|und?\b|pre[cç]o|ref\b|item\b|subtotal)/i;
export function linhasEmColunas(texto: string): any[] {
  const L = LEITURA;
  const linhas = String(texto || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  let ini = linhas.findIndex(l => /^(produto|descri[cç][aã]o|item)\b/i.test(l));
  if (ini < 0) ini = -1;
  let fim = linhas.findIndex((l, k) => k > ini && /^(peso|cubagem|valor (merc|total|ipi|l[ií]quido)|total geral|observa)/i.test(l));
  if (fim < 0) fim = linhas.length;
  const nums: number[] = [], descs: string[] = [];
  const ehNum = (w: string) => /^(\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{1,4})?$/.test(w);
  for (const l of linhas.slice(ini + 1, fim)) {
    const ws = l.split(/\s+/);
    if (ws.every(ehNum)) { for (const w of ws) nums.push(L.parseNum(w)); continue; }
    if (ROTULO_COL.test(l)) { for (const w of ws) if (ehNum(w)) nums.push(L.parseNum(w)); continue; }   // "Total 443,25 0,00"
    if ((l.match(/[A-Za-zÀ-ú]/g) || []).length < 6) continue;
    // duas descrições grudadas numa linha ("ELETRODUTO … 32MM ELETRODUTO … 25MM"): separa onde a 1ª palavra se repete
    const p = l.split(/\s+/), w0 = p[0].toUpperCase(), cortes = [0];
    if (w0.length >= 4) p.forEach((w, k) => { if (k > 0 && w.toUpperCase() === w0) cortes.push(k); });
    cortes.forEach((c, k) => descs.push(p.slice(c, cortes[k + 1]).join(' ')));
  }
  const trios: any[] = [];
  for (let a = 0; a + 2 < nums.length;) {
    const q = nums[a], u = nums[a + 1], t = nums[a + 2];
    if (q > 0 && u > 0 && t >= u && Math.abs(q * u - t) <= Math.max(0.03, t * 0.006)) { trios.push({ q, u, t }); a += 3; } else a++;
  }
  return trios.slice(0, descs.length).map((x, k) => ({ cod: '', desc: descs[k], q: x.q, u: x.u, t: x.t, ok: true }));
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
  /* "02 Cotações" e as duas de dentro. Sem criar: as que não existem vêm null. */
  async function pastasCot(ob: Obra, criar: boolean): Promise<{ p02: string, abertas: string | null, fechadas: string | null } | null> {
    const p02 = await pastaNova(ob, 'cotacoes', criar);
    if (!p02) return null;
    return { p02, abertas: await pasta(p02, 'n:abertas', SUB_COT.abertas, criar), fechadas: await pasta(p02, 'n:fechadas', SUB_COT.fechadas, criar) };
  }
  /* o arquivo é desta cotação? pela marca (zr3_cot / zr3_doc) ou pelo nome "P15-COT-025 - …" */
  function daCotacao(ob: Obra, num: string, cot: string) {
    const pr = normal(num || cot ? prefixo(ob.codigo, num) : (codigoValido(ob.codigo) ? ob.codigo + '-' : '') + 'COT-sem nº');
    const sem = num ? normal(prefixo('', num)) : pr;
    return (a: any) => {
      const ap = a.appProperties || {};
      if (num && ap.zr3_cot === num) return true;
      if (cot && ap.zr3_doc === cot) return true;
      if (!num && cot) return false;   // prévio sem nº: só pela marca (o nome "P15-PREV - …" se repete)
      const n = normal(a.name);
      return n.startsWith(pr + ' ') || n.startsWith(sem + ' ');
    };
  }
  /* onde o arquivo NOVO da cotação é gravado: "02 Cotações/Cotações abertas" (prévio: "03 Prévios"), sem subpasta por cotação.
     Na 1ª vez: a subpasta antiga ("02 Cotações/P15-COT-025 - Hidrante") e os arquivos dela soltos direto em "02 Cotações"
     vão para "Cotações abertas"; prévio que ganhou nº: os arquivos dele em "03 Prévios" também. */
  const achatadas = new Set<string>();
  async function pastaDaCotacao(ob: Obra, dados: any, criar: boolean, _renomear = false): Promise<string | null> {
    const num = numeroDe(dados), cot = cotIdDe(dados);
    if (!num && cot) {
      const p03 = await pastaNova(ob, 'previos', criar);
      if (!p03) return null;
      const k = p03 + '|prev|' + cot;
      if (!achatadas.has(k)) {
        const sub = await pasta(p03, 'prev:' + cot, '', false, { casa: null });
        if (sub) { await achatar(sub, p03); esquecer(p03, 'prev:' + cot); }
        achatadas.add(k);
      }
      return p03;
    }
    const pc = await pastasCot(ob, criar);
    if (!pc) return null;
    if (!pc.abertas) return pc.p02;   // quem só lê, antes de alguém de compras abrir: o jeito antigo
    const k = pc.abertas + '|' + num + '|' + cot;
    if (!achatadas.has(k)) { await achatarCotacao(ob, pc.p02, pc.abertas, num, cot); achatadas.add(k); }
    return pc.abertas;
  }
  async function achatarCotacao(ob: Obra, p02: string, para: string, num: string, cot: string) {
    const comNumero = num ? { pref: prefixo(ob.codigo, num), num } : undefined;   // "P15-PREV - ORC - …" do prévio ganha o nº
    const pr = normal(prefixo(ob.codigo, num)), sem = normal(prefixo('', num));
    const casa = num ? (n: string) => n === pr || n.startsWith(pr + ' ') || n === sem || n.startsWith(sem + ' ') : null;
    const chave = num ? 'cot:' + num : 'cot:sem';
    const sub = await pasta(p02, chave, '', false, { casa });
    if (sub) { await achatar(sub, para, comNumero); esquecer(p02, chave); }
    const ehDela = daCotacao(ob, num, cot);
    await subir((await arquivosDe(p02, 'id,name,mimeType,parents,appProperties')).filter(ehDela), para);   // soltos dela direto em "02 Cotações"
    if (num && cot) {
      const p03 = await pastaNova(ob, 'previos', false);
      if (p03) {
        const pv = await pasta(p03, 'prev:' + cot, '', false, { casa: null });
        if (pv) { await achatar(pv, para, comNumero); esquecer(p03, 'prev:' + cot); }
        const doPrevio = await listar(`'${esc(p03)}' in parents and trashed = false and appProperties has { key='zr3_doc' and value='${cot}' }`, 'id,name,mimeType,parents,appProperties');
        await subir(doPrevio, para, comNumero);
      }
    }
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
    let id: string | null, nome: string, filtro = (t: string) => podeLerTipo(eu, t), daCot = (_a: any) => true, ondeLer: string[] = [];
    if (qual === 'mapas' || qual === 'orcobra') { id = await pastaNova(ob, qual, criar); nome = ob.pasta + ' / ' + PASTAS_NOVAS[qual]; }
    // arquivos soltos direto em "02 Cotações" (fora da pasta de uma cotação): o site descobre de qual cotação são pelo conteúdo
    else if (qual === 'soltos') {   // fora do padrão em "Cotações abertas" (e soltos direto em "02 Cotações")
      const pc = await pastasCot(ob, false);
      id = pc ? pc.abertas || pc.p02 : null; nome = ob.pasta + ' / ' + PASTAS_NOVAS.cotacoes + (pc && pc.abertas ? ' / ' + SUB_COT.abertas : '');
      if (pc) ondeLer = [pc.abertas, pc.p02].filter(Boolean) as string[];
      filtro = () => true;
    }
    else if (qual === 'historico') { id = await pastaHistorico(criar); nome = BASE_NOME + ' / ' + PASTAS_NOVAS.historico; }
    else if (qual === 'cotacao') {
      const dados = lerDados(p.dados);
      id = await pastaDaCotacao(ob, dados, criar);
      const num = numeroDe(dados), cot = cotIdDe(dados);
      if (num || !cot) {   // a cotação: "Cotações abertas" + "Cotações fechadas" (+ o que sobrou direto em "02 Cotações")
        const pc = await pastasCot(ob, false);
        if (pc) ondeLer = [pc.abertas, pc.fechadas, pc.p02].filter(Boolean) as string[];
        nome = ob.pasta + ' / ' + PASTAS_NOVAS.cotacoes + (pc && pc.abertas ? ' / ' + SUB_COT.abertas : '');
      } else nome = ob.pasta + ' / ' + PASTAS_NOVAS.previos;
      daCot = daCotacao(ob, num, cot);
      const so = String(p.tipo || '');
      filtro = t => podeLerTipo(eu, t) && (!TIPOS.includes(so) || t === so);
    } else { id = await pastaAntiga(ob, qual); nome = ob.pasta + ' / ' + PASTAS_ANTIGAS[qual]; }
    if (!id) return { pasta: null, arquivos: [] };
    const sub = qual === 'soltos' ? null : qual === 'mapas' || PLANILHAS.includes(qual) ? { appProperties: { zr3: 'n:' + qual } } : qual === 'cotacao' ? null : { appProperties: { zr3: 'pasta:' + qual } };
    const brutos: any[] = [];
    for (const pid of ondeLer.length ? ondeLer : [id]) brutos.push(...await arquivosDe(pid, CAMPOS_ARQ, 'createdTime desc'));
    if (ondeLer.length > 1) brutos.sort((x, y) => String(y.createdTime || '').localeCompare(String(x.createdTime || '')));
    const arqs = brutos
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
      const jaFechada = pastaAlvo && alvo !== pastaAlvo && String(((await metaPasta(pastaAlvo).catch(() => null)) || {}).appProperties?.zr3 || '') === 'n:fechadas';
      if (alvo !== pastaAlvo && !jaFechada) { o.addParents = alvo; o.removeParents = (a.parents || []).join(','); pastaAlvo = alvo; }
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
    // sem subpasta por cotação: "02 Cotações/P15-COT-025 - …" e o que está direto em "02 Cotações" vão para "Cotações abertas";
    // "03 Prévios/P15-PREV - …" sobe para "03 Prévios". "Cotações fechadas" ninguém mexe.
    const abertas = await pasta(p02, 'n:abertas', SUB_COT.abertas, true) as string;
    await pasta(p02, 'n:fechadas', SUB_COT.fechadas, true);
    res.subpastas = 0; res.arquivosSubiram = 0;
    res.paraAbertas = await subir(await arquivosDe(p02, 'id,name,mimeType,parents,appProperties'), abertas);
    for (const pp of [p02, p03]) {
      const subs = await listar(`'${esc(pp)}' in parents and mimeType = '${PASTA_TIPO}' and trashed = false`, 'id,name,appProperties');
      for (const sp of subs) {
        const ap = String((sp.appProperties && sp.appProperties.zr3) || '');
        if (!/^(cot|prev):/.test(ap) && !/^(p\d{2,3} )?(cot \d+|cot sem|prev)( |$)/.test(normal(sp.name))) continue;   // pasta de outra coisa: fica
        const r = await achatar(sp.id, pp === p02 ? abertas : pp);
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

  /* ---------- arrumação automática do Drive (relógio do Supabase a cada 2 min, drive-auto.sql) ----------
     Arquivo solto e fora do padrão em "02 Cotações" de cada obra: lê (PDF pelo texto; foto ou PDF de imagem pelo leitor
     do próprio Google), procura a cotação em andamento da obra com a mesma regra do "+" do site (itens + quantidades) e
     põe o nome padrão. Cópia idêntica de arquivo que já está no padrão vai para a lixeira. O que não bate fica como está
     (marcado em zr3_auto, para não ler de novo até as cotações da obra mudarem). */
  async function sbServico(caminho: string, init: RequestInit = {}): Promise<any> {
    const base = env('SUPABASE_URL').replace(/\/+$/, ''), k = env('SUPABASE_SERVICE_ROLE_KEY');
    if (!base || !k) throw erro(503, 'Falta SUPABASE_SERVICE_ROLE_KEY na função.');
    const r = await f(base + '/rest/v1/' + caminho, Object.assign({}, init, {
      headers: Object.assign({ apikey: k, authorization: 'Bearer ' + k, 'content-type': 'application/json' }, (init.headers || {}) as Record<string, string>) }));
    if (!r.ok) throw erro(r.status === 404 ? 503 : 502, 'Supabase ' + r.status + ' em ' + caminho.split('?')[0] + ': ' + (await r.text().catch(() => '')).slice(0, 200));
    const t = await r.text();
    return t ? JSON.parse(t) : null;
  }
  const euSistema = (): Eu => ({ id: 'auto', papel: 'dev', obra: null, jwt: env('SUPABASE_SERVICE_ROLE_KEY'), chave: env('SUPABASE_SERVICE_ROLE_KEY') });
  const lerPdf = deps.lerPdf || (async (b: Uint8Array) => {
    const m: any = await import('npm:unpdf');
    const pdf = await m.getDocumentProxy(b);
    const out: any[] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const tc = await (await pdf.getPage(n)).getTextContent();
      out.push(tc.items.filter((i: any) => i.str && i.str.trim()).map((i: any) => ({ s: i.str.trim(), x: i.transform[4], y: i.transform[5], w: i.width || 0 })));
    }
    return out;
  });
  async function baixarBytes(id: string): Promise<Uint8Array> {
    const r = await g(G + '/files/' + encodeURIComponent(id) + '?' + qs({ alt: 'media' }));
    if (!r.ok) throw erro(502, 'O Drive não entregou o arquivo (' + r.status + ').');
    return new Uint8Array(await r.arrayBuffer());
  }
  /* foto ou PDF de imagem: o Google lê (copia como Documento Google com OCR, pega o texto e apaga a cópia na hora) */
  async function textoPeloGoogle(id: string): Promise<string> {
    const c = await gj(G + '/files/' + encodeURIComponent(id) + '/copy?' + qs({ fields: 'id', ocrLanguage: 'pt' }), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'zr3 - leitura temporaria (apagar)', mimeType: 'application/vnd.google-apps.document', parents: ['root'] }),
    });
    try {
      const r = await g(G + '/files/' + encodeURIComponent(c.id) + '/export?' + qs({ mimeType: 'text/plain' }));
      if (!r.ok) throw erro(502, 'O Google não leu o arquivo (' + r.status + ').');
      return await r.text();
    } finally {
      await g(G + '/files/' + encodeURIComponent(c.id) + '?' + qs({}), { method: 'DELETE' }).catch(() => null);
    }
  }
  async function lerOrcamento(a: any): Promise<any> {
    const L = LEITURA;
    if (L.ehPdf({ nome: a.name, mime: a.mimeType })) {
      try {
        const texto = L.linhasDoTexto(await lerPdf(await baixarBytes(a.id))).join('\n');
        const r = L.linhasFornecedor(texto);
        if (r.linhas.length >= 2) return Object.assign(r, { texto, ocr: false, como: 'texto do PDF' });
      } catch (e: any) { console.warn('drive auto: PDF sem texto', a.name, e && e.message); }
    }
    const texto = await textoPeloGoogle(a.id);
    const r = L.linhasFornecedor(texto, true), col = linhasEmColunas(texto);
    if (col.length > r.linhas.length) return Object.assign(r, { linhas: col, texto, ocr: true, como: 'leitor do Google (colunas)' });
    return Object.assign(r, { texto, ocr: true, como: 'leitor do Google' });
  }
  /* obras e cotações em andamento (cotando ou prévio). A obra da cotação: a mesma regra do site (obraDaCotacao). */
  async function cotacoesPorObra() {
    const L = LEITURA;
    const obras: any[] = (await sbServico('obras?select=obra_id,nome')) || [];
    const orcs: any[] = (await sbServico('orcamentos?select=obra_id,nome_planilha').catch(() => [])) || [];   // só o nome (a tabela tem a planilha inteira)
    const cots: any[] = (await sbServico('cotacoes?select=id,doc&' + encodeURIComponent('doc->>status') + '=in.(cotando,previo)')) || [];
    const lista = obras.map(o => Object.assign({}, o, { nome_planilha: (orcs.find(x => x.obra_id === o.obra_id) || {}).nome_planilha || '' }));
    const tk = (s: string) => new Set(L.tokens(s).filter((w: string) => !L.OBRA_PARADAS.has(w)));
    const obraDe = (d: any) => {
      if (d.obraId) return d.obraId;
      const alvo = tk([d.obra, d.empresa].join(' '));
      let m: string | null = null, pts = 0;
      for (const o of lista) { const t = tk([o.nome, o.nome_planilha].join(' ')); let n = 0; for (const w of t) if (alvo.has(w)) n++; if (n > pts) { pts = n; m = o.obra_id; } }
      return m;
    };
    const porObra = new Map<string, any[]>();
    for (const c of cots) {
      const d = c.doc || {}, o = obraDe(d);
      if (!o) continue;
      if (!porObra.has(o)) porObra.set(o, []);
      porObra.get(o)!.push({ id: c.id, d });
    }
    return { obras: lista, porObra };
  }
  /* o arquivo está ligado a alguma cotação? (aí nunca vai para a lixeira) */
  async function usadoEmCotacao(id: string): Promise<boolean> {
    const l = await sbServico('cotacoes?select=id&limit=1&' + encodeURIComponent('doc->>anexos') + '=ilike.' + encodeURIComponent('*' + id + '*'));
    return Array.isArray(l) && l.length > 0;
  }
  async function acaoAuto(p: any) {
    const L = LEITURA, t0 = agora(), LIMITE = 100000, seco = p.seco === true || p.seco === '1' || p.seco === 'true';
    const res: any = { em: new Date(t0).toISOString(), seco, obras: [], lidos: 0, renomeados: [], lixeira: [], ficaram: [], erros: [], parou: false, ms: {} };
    const { obras, porObra } = await cotacoesPorObra();
    res.ms.cotacoes = agora() - t0;
    const eu = euSistema();
    for (const o of obras) {
      if (agora() - t0 > LIMITE) { res.parou = true; break; }
      const ob = await obraInfo(eu, o.obra_id);
      const t1 = agora();
      const pc = await pastasCot(ob, false);
      if (!pc) continue;
      const todos: any[] = [], soltos: any[] = [];
      for (const pid of [pc.abertas, pc.p02, pc.fechadas]) {
        if (!pid) continue;
        const l = await arquivosDe(pid, CAMPOS_ARQ, 'createdTime');
        todos.push(...l);
        if (pid !== pc.fechadas) soltos.push(...l.filter(a => !jaNoPadrao(a.name) && L.ehPdfOuImagem({ nome: a.name, mime: a.mimeType })));
      }
      res.ms['pastas ' + o.obra_id] = agora() - t1;
      if (!soltos.length) continue;
      const minhas = porObra.get(o.obra_id) || [];
      const marca = 'v1:' + (await hashCurto(JSON.stringify(minhas.map((c: any) => [c.id, Object.keys(c.d.itens || {}).sort().join(',')])))).slice(0, 24);
      res.obras.push({ obra: o.obra_id, soltos: soltos.length, cotacoes: minhas.length });
      const marcar = async (a: any, v: string) => { if (!seco) await patch(a.id, { appProperties: { zr3_auto: v } }).catch(() => null); };
      const ficou = async (a: any, motivo: string, extra: any = {}) => { await marcar(a, marca); res.ficaram.push(Object.assign({ obra: o.obra_id, nome: a.name, motivo }, extra)); };
      for (const a of soltos) {
        if (agora() - t0 > LIMITE) { res.parou = true; break; }
        const visto = (a.appProperties || {}).zr3_auto;
        if (!p.forcar && (visto === marca || visto === marca + ':t')) continue;   // já visto (":t" = a leitura caiu no meio: não insiste)
        try {
          const igual = a.md5Checksum && todos.find(b => b.id !== a.id && !b.trashed && jaNoPadrao(b.name) && b.md5Checksum === a.md5Checksum && String(b.size) === String(a.size));
          if (igual) {
            if (await usadoEmCotacao(a.id)) { await ficou(a, 'cópia igual a ' + igual.name + ', mas está ligada a uma cotação'); continue; }
            if (!seco) { await patch(a.id, { trashed: true }); a.trashed = true; }
            res.lixeira.push({ obra: o.obra_id, nome: a.name, igual: igual.name });
            continue;
          }
          if (!minhas.length) { await ficou(a, 'nenhuma cotação em andamento nesta obra'); continue; }
          await marcar(a, marca + ':t');
          const r = await lerOrcamento(a);
          res.lidos++;
          let melhor: any = null, pts = 0, empate = false;
          for (const c of minhas) {
            const n = L.pontosDaCotacao(c.d, r, a.name);
            if (n > pts) { melhor = c; pts = n; empate = false; } else if (n && n === pts) empate = true;
          }
          if (!melhor || empate) { await ficou(a, !melhor ? 'não bateu com nenhuma cotação em andamento' : 'serve para mais de uma cotação', { linhas: r.linhas.length, como: r.como }); continue; }
          const d = melhor.d;
          const { forn, col } = L.fornecedorDoArquivo(d, { nome: a.name }, r.texto);
          if (!forn) { await ficou(a, 'não achei o nome do fornecedor', { cot: d.numero || 'prévio' }); continue; }
          const temPreco = !!col && Object.values(((d.precos || {})[col.id]) || {}).some(v => typeof v === 'number');
          const dados = { numero: d.numero || null, cot: melhor.id, assunto: d.assunto || '', material: d.assunto || '', previoData: d.criadoEm || d.data || '',
            fornecedor: forn, rev: temPreco ? (Number(col.rev) || 0) + 1 : 0, nomeOriginal: a.name };
          let para = '(seco) ' + forn;
          if (!seco) {
            const j = await moverArquivo(eu, { id: a.id, obra: o.obra_id, tipo: 'orcamento', dados }, false);
            para = j.nome; a.name = j.nome;   // a próxima cópia igual a este já acha o nome padrão
          }
          res.renomeados.push({ obra: o.obra_id, de: (dados.nomeOriginal as string), para, cot: d.numero || 'prévio', pontos: pts, como: r.como });
        } catch (e: any) {
          res.erros.push({ obra: o.obra_id, nome: a.name, erro: (e && e.message) || String(e) });
        }
      }
    }
    res.ms.total = agora() - t0;
    return res;
  }
  /* diagnóstico do dev: lê UM arquivo (mesmo no padrão) e diz como leu e quantos pontos dá em cada cotação da obra. Não mexe em nada. */
  async function acaoLerTeste(id: string) {
    if (!/^[A-Za-z0-9_-]{5,200}$/.test(id)) throw erro(400, 'Arquivo inválido.');
    const onde = await ondeEsta(id);
    if (!onde || onde.arq.mimeType === PASTA_TIPO) throw erro(404, 'Este arquivo não está na pasta de compras do Drive.');
    const oid = onde.obraPasta && String((onde.obraPasta.appProperties || {}).zr3 || '').replace(/^obra:/, '');
    const { porObra } = await cotacoesPorObra();
    const r = await lerOrcamento(onde.arq);
    const minhas = porObra.get(oid || '') || [];
    return { nome: onde.arq.name, obra: oid, como: r.como, linhas: r.linhas.map((l: any) => [l.desc, l.q, l.u, l.t]), texto: String(r.texto || '').slice(0, 2000),
      fornecedor: minhas.length ? LEITURA.fornecedorDoArquivo(minhas[0].d, { nome: onde.arq.name }, r.texto).forn : LEITURA.nomeEmpresaDoTexto(r.texto),
      pontos: minhas.map((c: any) => ({ cot: c.d.numero || 'prévio', pontos: LEITURA.pontosDaCotacao(c.d, r, onde.arq.name) })) };
  }
  /* trava: duas rodadas ao mesmo tempo não mexem no mesmo arquivo (vale 150 s; se a rodada cair, solta sozinha) */
  async function travar(): Promise<boolean> {
    const ag = new Date(agora()).toISOString(), ate = new Date(agora() + 150000).toISOString();
    const l = await sbServico('drive_auto?id=eq.1&or=' + encodeURIComponent('(rodando_ate.is.null,rodando_ate.lt."' + ag + '")'),
      { method: 'PATCH', headers: { prefer: 'return=representation' }, body: JSON.stringify({ rodando_ate: ate }) });
    return Array.isArray(l) && l.length > 0;
  }
  async function rodadaAuto(p: any) {
    if (!(await travar())) return { ocupado: true };
    let res: any = null;
    try { res = await acaoAuto(p); return res; }
    catch (e: any) { res = { erro: (e && e.message) || String(e) }; throw e; }
    finally {
      await sbServico('drive_auto?id=eq.1', { method: 'PATCH', body: JSON.stringify({ rodando_ate: null, ultima_em: new Date(agora()).toISOString(), ultimo: res }) }).catch(() => null);
    }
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
      // relógio do Supabase (drive-auto.sql): sem login, com a senha da tabela drive_auto
      const senhaAuto = req.headers.get('x-zr3-auto');
      if (acao === 'auto' && senhaAuto) {
        const cfg = ((await sbServico('drive_auto?id=eq.1&select=segredo,ligado')) || [])[0];
        if (!cfg || !cfg.segredo || cfg.segredo !== senhaAuto) throw erro(401, 'Chamada automática sem a senha certa.');
        if (!cfg.ligado) return json({ desligado: true });
        return json(await rodadaAuto({}));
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
      if (acao === 'auto') {   // o dev roda na mão para conferir (seco = só diz o que faria)
        if (eu.papel !== 'dev') throw erro(403, 'Só o desenvolvedor roda a arrumação na mão.');
        if (p.teste) return json(await acaoLerTeste(String(p.teste)));
        const seco = p.seco === true || p.seco === '1' || p.seco === 'true';
        return json(seco ? await acaoAuto(p) : await rodadaAuto(p));
      }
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
