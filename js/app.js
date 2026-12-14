/* Cotações ZR3 — mapa de cotação digital
   Dados no Supabase (tabela cotacoes + pasta "anexos"). Ver README.md. */
"use strict";

/* ---------- utilidades ---------- */
function el(tag, props, ...kids){
  const e = document.createElement(tag);
  for (const [k,v] of Object.entries(props||{})){
    if (v==null || v===false) continue;
    if (k==='class') e.className = v;
    else if (k==='text') e.textContent = v;
    else if (k==='value') e.value = v;
    else if (k.startsWith('on') && typeof v==='function') e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v===true ? '' : String(v));
  }
  for (const c of kids.flat(Infinity)){
    if (c==null || c===false) continue;
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return e;
}
const r2 = n => Math.round((n+Number.EPSILON)*100)/100; /* cada linha arredondada a centavos, como o UAU e os pedidos */
const fmtR = n => (n==null||isNaN(n)) ? '—' : n.toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2});
const fmtU = n => (n==null||isNaN(n)) ? '—' : n.toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2});   // tudo com 2 casas na tela; o cálculo usa o valor inteiro
const fmtQ = n => (n==null||isNaN(n)) ? '—' : n.toLocaleString('pt-BR',{maximumFractionDigits:3});
const fmtData = iso => iso ? String(iso).slice(0,10).split('-').reverse().join('/') : '';
const fmtDH = iso => { if(!iso) return ''; const d=new Date(iso); return d.toLocaleDateString('pt-BR')+' '+d.toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'}); };
function parseNum(s){
  s = String(s==null?'':s).trim().replace(/R\$|\s/g,'');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g,'').replace(',','.');
  const n = Number(s);
  return isFinite(n) ? n : NaN;
}
const novoId = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2,6);
const hoje = () => { const d=new Date(); return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10); };
function curto(nome){
  const n = String(nome||'').replace(/\b(LTDA|EIRELI|S\/A|S\.A\.|ME|EPP|IND\.?|COM\.?|DE|DO|DA|E)\b\.?/gi,' ').replace(/\s+/g,' ').trim();
  const p = n.split(' ').filter(Boolean);
  if (p[0] && p[0].length<=3 && p.length>1) return p.slice(1,3).join(' ') || p[0];
  return p.slice(0,2).join(' ') || 'Fornecedor';
}
let toastT;
function toast(msg){ const t=document.getElementById('toast'); t.textContent=msg; t.hidden=false; clearTimeout(toastT); toastT=setTimeout(()=>t.hidden=true, 4200); }

/* Fluxo em 8 etapas, em 3 processos. O campo "status" do documento diz onde a cotação está.
   As chaves antigas valem como antes: cotando = etapa 1, aprovacao = 2, aprovada = 3, pedido = 7.
   feitas = quantas etapas já ficam com ✓; a seguinte é a atual. quem = papel que age agora. */
const STATUS = {
  cotando:     {label:'Montando a cotação',   cls:'st-cotando',   feitas:0, quem:'compras',   agora:'Compras monta os itens, os fornecedores e os preços.'},
  aprovacao:   {label:'Cotação para aprovar', cls:'st-aprovacao', feitas:1, quem:'diretoria', agora:'A diretoria confere a cotação e aprova ou devolve.'},
  aprovada:    {label:'Cotação aprovada',     cls:'st-aprovada',  feitas:3, quem:'compras',   agora:'Compras faz a ordem de compra no UAU, digita o nº e anexa o PDF.'},
  oc:          {label:'Fazendo a OC',         cls:'st-cotando',   feitas:3, quem:'compras',   agora:'Compras faz a ordem de compra no UAU, digita o nº e anexa o PDF.'},
  oc_aprovacao:{label:'OC para aprovar',      cls:'st-aprovacao', feitas:4, quem:'diretoria', agora:'A diretoria confere a ordem de compra e aprova ou devolve.'},
  oc_aprovada: {label:'OC aprovada',          cls:'st-aprovada',  feitas:6, quem:'compras',   agora:'Compras faz o pedido ao fornecedor e anota a data e a previsão de entrega.'},
  pedido:      {label:'Pedido feito',         cls:'st-caminho',   feitas:7, quem:'obra',      agora:'A obra confirma, item por item, o que chegou.'},
  entrega:     {label:'Entrega parcial',      cls:'st-parcial',   feitas:7, quem:'obra',      agora:'Chegou só uma parte. A obra confirma o resto quando chegar.'},
  concluida:   {label:'Concluída',            cls:'st-pedido',    feitas:8, quem:null,        agora:'Tudo chegou na obra.'},
};
const PROCESSOS = [
  {nome:'Cotação',         etapas:['Montando','Aprovação da cotação','Aprovada']},
  {nome:'Ordem de compra', etapas:['Ordem de compra','Aprovação da OC','OC aprovada']},
  {nome:'Finalização',     etapas:['Pedido feito','Confirmação da obra']},
];
/* Orçamento prévio (etapa 0, antes das 8): a obra pede preço com antecedência; sem aprovação e sem OC.
   "Comprar agora" leva a mesma cotação para cotando (etapa 1). Telas na parte "ORÇAMENTO PRÉVIO". */
Object.assign(STATUS, {
  previo:          {label:'Prévio: cotando',  cls:'st-previo',    feitas:0, quem:'compras', previo:true, agora:'Compras pede preço aos fornecedores. É só referência: sem aprovação e sem ordem de compra.'},
  previo_ok:       {label:'Prévio: pronto',   cls:'st-previo-ok', feitas:0, quem:null,      previo:true, agora:'Preços prontos. Espera a data de comprar. Na hora, Compras clica em "Comprar agora".'},
  previo_cancelado:{label:'Prévio cancelado', cls:'st-pedido',    feitas:0, quem:null,      previo:true, agora:'Orçamento prévio cancelado. Saiu da lista.'},
});
const stKey = d => STATUS[d && d.status] ? d.status : 'cotando';   // doc sem status ou com status estranho = etapa 1
const stDe = d => STATUS[stKey(d)];
const ehPrevio = d => !!STATUS[stKey(d)].previo;
/* aprovação da cotação: a nova (um clique da diretoria) ou, em cotação antiga, a da diretoria no modelo de 2 cliques */
const aprovCot = d => { const ap = (d && d.aprovacoes) || {}; return (ap.cotacao && ap.cotacao.em) ? ap.cotacao : (ap.diretoria && ap.diretoria.em) ? ap.diretoria : null; };
const aprovOC = d => { const ap = (d && d.aprovacoes) || {}; return ap.oc && ap.oc.em ? ap.oc : null; };
const numOC = f => f.oc || f.pedido || '';   // "Nº do pedido" das cotações antigas = nº da OC

/* ---------- papéis (tabela "equipe" no Supabase; só o SQL Editor muda) ---------- */
/* compras: monta, faz a OC e o pedido · diretoria: a única que aprova (etapas 2 e 5)
   gerente_obras: vê tudo e confirma chegada em qualquer obra · obra: confirma chegada; com obra_id, só a obra dele */
const PAPEL_NOME = {compras:'Compras', diretoria:'Diretoria', gerente_obras:'Gerente de obras', obra:'Obra', dev:'Desenvolvedor'};
const papel = () => typeof S.papel==='string' && PAPEL_NOME[S.papel] ? S.papel : null;
const ehCompras = () => papel()==='compras';
const ehDiretoria = () => papel()==='diretoria';
const ehGerente = () => papel()==='gerente_obras';
const ehObra = () => papel()==='obra';
const ehDev = () => papel()==='dev';
/* Quem pode o quê: o ÚNICO lugar com as permissões da tela (o banco confere de novo em equipe.sql).
   dev (desenvolvedor) pode tudo, em qualquer obra. A diretoria também monta, mas aprovar é só dela (e do dev). */
const PODE = {
  montar:    ['compras','diretoria','dev'],                    // criar, editar, fornecedores, "+", recarregar, OC, pedido, anexos, links
  aprovar:   ['diretoria','dev'],                              // aprovar ou devolver cotação e OC
  escritorio:['compras','diretoria','dev'],                    // Drive, orçamentos, histórico do UAU, ligar ao orçamento, excluir
  precos:    ['compras','diretoria','gerente_obras','dev'],    // ver o mapa de preços (a obra não vê)
  equipe:    ['dev'],                                          // tela "Equipe e obras"
  previo:    ['compras','diretoria','dev','obra'],             // pedir orçamento prévio (a obra, só da obra dela)
};
function pode(acao, d){
  const p = papel(); if (!p) return false;
  if (acao==='confirmar') return p==='dev' || p==='gerente_obras' || (p==='obra' && daMinhaObra(d));   // chegada na obra
  return (PODE[acao]||[]).includes(p);
}
const podeMexer = () => pode('escritorio');
/* obra da cotação: a gravada no envio para aprovação ou, em cotação antiga, a achada pelo nome da obra do mapa */
const obraDoc = d => (d && d.obraId) || obraDaCotacao(d || {});
const daMinhaObra = d => !(ehObra() && S.obraId) || obraDoc(d)===S.obraId;
const podeConfirmar = d => pode('confirmar', d);
const nomeObra = oid => { const o = todasObras().find(x=>x.obra_id===oid); return o ? o.nome : (oid || ''); };
const SEM_ACESSO = 'Seu login ainda não tem acesso liberado. Peça para o Pedro liberar.';

/* ---------- Supabase ---------- */
const CFG = window.COTACOES_CONFIG || {};
const configurado = !!(CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY && !/COLE_AQUI/.test(CFG.SUPABASE_URL+CFG.SUPABASE_ANON_KEY));
const sb = (configurado && window.supabase) ? window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY) : null;

/* ---------- estado ---------- */
const S = { me:null, pedirNome:false, docs:new Map(), loaded:false, erro:null, canal:null, papel:undefined, papelNome:'', cargo:'', obraId:null, devolver:null,
  filtro:'abertas', filtroMexido:false, busca:'', novaAberta:false, editando:false, colarAberto:false, confirmarExcluir:false,
  hist:new Map(), histPedindo:new Set(), convites:new Map(), convPedindo:new Set(),
  cfg:undefined, orcs:undefined, orcItens:new Map(), depara:new Map(), orcAberto:false, orcPend:null, orcImp:false, vinc:null, vincBusca:'', histAberto:false, histInfo:undefined, imp:null,
  refHist: (()=>{ try{ return localStorage.getItem('refHist') || 'ultima'; }catch(_){ return 'ultima'; } })() };

/* ---------- histórico do UAU: referência de preço por item ---------- */
const REFS = {
  ultima:  {rot:'Última compra',         curto:'últ.',   campo:'ultima'},
  melhor12:{rot:'Melhor preço 12 meses', curto:'12 m',   campo:'melhor12'},
  melhor36:{rot:'Melhor preço 3 anos',   curto:'3 anos', campo:'melhor36'},
};
const refAtual = () => REFS[S.refHist] ? S.refHist : 'ultima';
const icChave = s => String(s||'').trim().toUpperCase();
function unidNorm(u){
  u = String(u||'').trim().toUpperCase().replace(/\./g,'').normalize('NFD').replace(/[̀-ͯ]/g,'');
  const mapa = {UND:'UN', UNID:'UN', UNIDADE:'UN', PCA:'PC', PECA:'PC', PCS:'PC', MT:'M', MTS:'M', METRO:'M', M2:'M²', M3:'M³', KGS:'KG', CJ:'CJ', CONJ:'CJ', CX:'CX', CAIXA:'CX', MIL:'MI', MILHEIRO:'MI'};
  return mapa[u] || u;
}
/* Referência do item: do histórico do UAU (mesma unidade) ou, sem histórico, a "última compra" que veio do mapa. */
function refItem(it){
  const k = icChave(it.insumo);
  const grupos = k ? S.hist.get(k) : null;
  if (grupos && grupos.length){
    const u = unidNorm(it.unid);
    let g = grupos.find(x=>unidNorm(x.unid)===u);
    const unidDif = !g;
    if (!g) g = grupos.slice().sort((a,b)=>b.nTotal-a.nTotal)[0];
    const e = g[REFS[refAtual()].campo];
    const ult = g.ultima;
    const base = {fonte:'uau', unidHist:g.unid, unidDif, n:g.n, recentes:g.recentes||[], grupo:g};
    if (!e) return Object.assign(base, {preco:null});
    const suspeito = !!(ult && e.preco < 0.5*ult.preco);
    return Object.assign(base, {preco:Number(e.preco), data:e.data, fornecedor:e.fornecedor, obra:e.obra_nome, qtde:e.qtde, suspeito});
  }
  if (typeof it.ultPreco==='number') return {fonte:'mapa', preco:it.ultPreco, data:it.ultData, fornecedor:it.ultFornecedor};
  return null;
}
/* ---------- orçamento das obras (coluna "ZR3 · Orçamento") ---------- */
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
async function todasLinhas(monta){
  const out = [];
  for (let i=0; ; i+=1000){
    const {data, error} = await monta().range(i, i+999);
    if (error) throw error;
    out.push(...(data||[])); if (!data || data.length < 1000) break;
  }
  return out;
}
const faltaTabela = e => /orcamento|depara|config|schema cache|does not exist|PGRST205/i.test((e && (e.message||e.code))||'');
/* ---------- Drive de compras: o link fica no Supabase (tabela config), fora do código público ---------- */
async function lerConfig(){
  try {
    const {data, error} = await sb.from('config').select('chave, valor');
    if (error) throw error;
    S.cfg = new Map((data||[]).map(r=>[r.chave, r.valor]));
  } catch(e){ S.cfg = {erro: faltaTabela(e) ? 'falta-tabela' : (e.message||String(e))}; }
  agendar();
}
const linkDrive = () => (S.cfg instanceof Map && S.cfg.get('drive_compras')) || '';
async function definirDrive(){
  if (!(S.cfg instanceof Map)){
    toast(S.cfg && S.cfg.erro==='falta-tabela' ? 'Falta rodar o supabase/config.sql no Supabase (SQL Editor).' : 'Não foi possível ler as configurações. Recarregue a página.');
    return;
  }
  const v = prompt('Cole o link da pasta "Drive de compras" (Google Drive).\nDeixe em branco para tirar o link.', linkDrive());
  if (v==null) return;
  const url = v.trim();
  if (url && !/^https:\/\/drive\.google\.com\//.test(url)){ toast('O link tem de começar com https://drive.google.com/'); return; }
  const {error} = await sb.from('config').upsert({chave:'drive_compras', valor:url, por_nome:S.me && S.me.nome, em:new Date().toISOString()});
  if (error){ toast('Não foi possível gravar: '+error.message); return; }
  S.cfg.set('drive_compras', url);
  toast(url ? 'Link do Drive de compras gravado para toda a equipe.' : 'Link do Drive tirado.');
  render();
}
function botaoDrive(){
  const url = linkDrive();
  if (!url) return el('button',{class:'btn', title:'Guardar o link da pasta de compras no Google Drive', onclick:definirDrive}, '📁 Drive de compras');
  return el('span',{class:'drive'},
    el('a',{class:'btn', href:url, target:'_blank', rel:'noopener', title:'Abre a pasta de compras no Google Drive'}, '📁 Drive de compras'),
    el('button',{class:'btn mini', title:'Trocar o link do Drive', 'aria-label':'Trocar o link do Drive', onclick:definirDrive}, '✎'));
}

/* ---------- avisos no celular e no computador (🔔) ----------
   O navegador dá uma "inscrição" (endereço de entrega + chaves), que fica no Supabase (supabase/push.sql).
   Quando uma cotação muda de etapa, o banco chama a Edge Function "notificar", que manda o aviso
   (o sw.js mostra). No iPhone só funciona pelo atalho na Tela de Início (iOS 16.4 ou mais novo).
   Número no ícone = o que espera por mim (o mesmo cálculo do banco, em push_pendentes). */
const VAPID = String(CFG.VAPID_PUBLIC_KEY || '').trim();
const ehIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform==='MacIntel' && navigator.maxTouchPoints > 1);
const ehAtalho = () => !!((window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone===true);
const temPush = () => !!('serviceWorker' in navigator && window.PushManager && window.Notification);
const donoAvisos = () => { try { return localStorage.getItem('avisosDe') || ''; } catch(_){ return ''; } };
const marcarDonoAvisos = uid => { try { if (uid) localStorage.setItem('avisosDe', uid); else localStorage.removeItem('avisosDe'); } catch(_){} };
function chaveVapidBytes(){
  const t = VAPID.replace(/-/g,'+').replace(/_/g,'/'), b = atob(t + '='.repeat((4 - t.length % 4) % 4));
  return Uint8Array.from(b, c=>c.charCodeAt(0));
}
function mesmaChave(sub){
  const k = sub && sub.options && sub.options.applicationServerKey;
  if (!k) return true;
  const a = new Uint8Array(k), b = chaveVapidBytes();
  return a.length===b.length && a.every((x,i)=>x===b[i]);
}
async function inscricaoAtual(){
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}
async function guardarInscricao(sub){
  const j = sub.toJSON();
  const {error} = await sb.rpc('push_salvar', {p_endpoint:j.endpoint, p_p256dh:j.keys && j.keys.p256dh, p_auth:j.keys && j.keys.auth, p_user_agent:navigator.userAgent.slice(0,300)});
  if (error) throw error;
}
/* estado do botão ao entrar: ligado | desligado | bloqueado | iphone (fora do atalho) | iphone-velho; null = sem botão */
async function lerPush(){
  const meu = S.me && S.me.id;
  if (!VAPID || !papel() || !meu){ S.push = null; agendar(); return; }
  if (!temPush()){ S.push = ehIOS() ? {estado: ehAtalho() ? 'iphone-velho' : 'iphone'} : null; agendar(); return; }
  if (Notification.permission==='denied'){ S.push = {estado:'bloqueado'}; agendar(); return; }
  let estado = 'desligado';
  try {
    const sub = await inscricaoAtual();
    if (sub && Notification.permission==='granted' && mesmaChave(sub) && donoAvisos()===meu){
      estado = 'ligado';
      guardarInscricao(sub).catch(()=>{});   // confirma no banco (se o banco perdeu, grava de novo)
    }
  } catch(_){}
  if (S.me && S.me.id===meu){ S.push = {estado}; agendar(); }
}
function msgAvisos(e){
  const m = (e && (e.message || e.code)) || String(e || '');
  if (/push_salvar|schema cache|PGRST202|42883/i.test(m)) return 'Os avisos ainda não foram ligados no servidor. Peça para o Pedro rodar o supabase/push.sql.';
  if (e && e.name==='NotAllowedError') return 'O navegador não deixou ligar os avisos.';
  if (e && (e.name==='AbortError' || e.name==='InvalidStateError' || e.name==='NotSupportedError')) return 'Este navegador não conseguiu ligar os avisos. Tente pelo Chrome, Edge ou, no iPhone, pelo atalho do app.';
  return e && e.code ? msgErro(e) : 'Não foi possível ligar os avisos: ' + m;
}
async function registroSW(){
  let reg = await navigator.serviceWorker.getRegistration();
  if (!reg) reg = await navigator.serviceWorker.register('sw.js');
  return Promise.race([navigator.serviceWorker.ready, new Promise((_,n)=>setTimeout(()=>n(new Error('o serviço de avisos do site não respondeu. Recarregue a página.')), 10000))]);
}
async function ligarAvisos(){
  // a permissão é pedida logo no toque (o iPhone exige que venha direto do toque)
  let perm = Notification.permission;
  if (perm!=='granted'){
    try { perm = await Notification.requestPermission(); } catch(_){ perm = 'default'; }
  }
  if (perm!=='granted'){
    S.push = {estado: perm==='denied' ? 'bloqueado' : 'desligado'}; S.pushAjuda = perm==='denied';
    if (perm!=='denied') toast('Os avisos não foram ligados.');
    render(); return;
  }
  S.push = {estado:'desligado', ocupado:true}; render();
  try {
    const reg = await registroSW();
    let sub = await reg.pushManager.getSubscription();
    if (sub && !mesmaChave(sub)){ await sub.unsubscribe(); sub = null; }
    if (!sub) sub = await reg.pushManager.subscribe({userVisibleOnly:true, applicationServerKey:chaveVapidBytes()});
    await guardarInscricao(sub);
    marcarDonoAvisos(S.me && S.me.id);
    S.push = {estado:'ligado'}; S.pushAjuda = false;
    toast('Avisos ligados neste aparelho.');
  } catch(e){ S.push = {estado:'desligado'}; toast(msgAvisos(e)); }
  render();
}
async function desligarAvisos(semPerguntar){
  if (!semPerguntar && !(await perguntar({titulo:'Desligar os avisos?', texto:'Este aparelho para de receber os avisos das cotações. Dá para ligar de novo quando quiser.', sim:'Desligar'}))) return;
  if (S.push) S.push.ocupado = true; render();
  try {
    const sub = await inscricaoAtual();
    if (sub){ await sb.rpc('push_remover', {p_endpoint:sub.endpoint}); await sub.unsubscribe(); }
  } catch(_){}
  marcarDonoAvisos(null);
  if (S.push) S.push = {estado:'desligado'};
  if (!semPerguntar){ toast('Avisos desligados neste aparelho.'); render(); }
}
function cliqueAvisos(){
  const P = S.push; if (!P || P.ocupado) return;
  if (P.estado==='ligado') return desligarAvisos();
  if (P.estado==='desligado') return ligarAvisos();
  if (P.estado==='bloqueado' && Notification.permission!=='denied') return ligarAvisos();   // liberou nas configurações
  S.pushAjuda = !S.pushAjuda; render();   // iPhone fora do atalho, iPhone antigo, bloqueado: explica
}
function botaoAvisos(){
  const P = S.push; if (!P) return null;
  const rot = P.ocupado ? '🔔 Ligando…' : ({ligado:'🔔 Avisos ligados', bloqueado:'🔕 Avisos bloqueados'}[P.estado] || '🔔 Avisos');
  const dica = {ligado:'Você recebe aviso neste aparelho quando uma cotação precisa de você. Clique para desligar.',
    desligado:'Receber aviso neste aparelho quando uma cotação precisar de você',
    bloqueado:'Os avisos estão bloqueados neste navegador. Clique para ver como liberar.'}[P.estado] || 'Como receber avisos neste aparelho';
  return el('button',{class:'btn'+(P.estado==='ligado' ? ' avisos-on' : ''), id:'btn-avisos', title:dica, 'aria-pressed':String(P.estado==='ligado'), disabled:!!P.ocupado, onclick:cliqueAvisos}, rot);
}
function ajudaAvisos(){
  const P = S.push; if (!S.pushAjuda || !P) return null;
  const txt = {
    iphone: ['No iPhone, os avisos só funcionam pelo atalho do app: toque em ', el('b',{},'Compartilhar'), ' → ', el('b',{},'Adicionar à Tela de Início'),
      ' e abra as Cotações pelo atalho. Lá, toque em 🔔 Avisos.'],
    'iphone-velho': 'Para receber avisos, atualize o iPhone (iOS 16.4 ou mais novo) e abra as Cotações pelo atalho.',
    bloqueado: ehIOS() ? 'Os avisos estão bloqueados. Libere em Ajustes → Notificações → Cotações e toque em 🔕 de novo.'
      : 'Os avisos estão bloqueados neste navegador. Libere no cadeado ao lado do endereço do site (Notificações → Permitir) e toque em 🔕 de novo.',
  }[P.estado];
  if (!txt) return null;
  return el('div',{class:'aviso avisos-ajuda', role:'status'}, el('span',{}, txt), ' ',
    el('button',{class:'btn mini', onclick:()=>{ S.pushAjuda = false; render(); }}, 'Entendi'));
}
/* número no ícone do app: o que espera por mim */
function pendentesParaMim(){
  const p = papel(); if (!p) return 0;
  let n = 0;
  for (const d of S.docs.values()){
    const k = stKey(d);
    if ((p==='diretoria' || p==='dev') && (k==='aprovacao' || k==='oc_aprovacao')) n++;
    else if (p==='compras' && (k==='aprovada' || k==='oc_aprovada' || devolucaoAtiva(d))) n++;
    else if ((p==='gerente_obras' || (p==='obra' && daMinhaObra(d))) && (k==='pedido' || k==='entrega')) n++;
  }
  return n;
}
/* número no ícone = avisos não abertos (o sw.js soma a cada aviso). Abrir o app zera. */
let iconeZerado = false;
function zerarNumeroIcone(){
  if (typeof navigator.clearAppBadge==='function') navigator.clearAppBadge().catch(()=>{});
  if (window.caches) caches.open('cotacoes-zr3-v3').then(c=>c.put('./__nao-abertos', new Response('0'))).catch(()=>{});
}
function atualizarNumeroIcone(){
  if (iconeZerado || document.visibilityState!=='visible') return;
  iconeZerado = true; zerarNumeroIcone();
}
document.addEventListener('visibilitychange', ()=>{ if (document.visibilityState==='visible') zerarNumeroIcone(); });
/* tocar no aviso com o site já aberto: o sw.js pede para abrir a cotação */
if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', e=>{
  const m = e.data || {};
  if (m.tipo==='abrir-cotacao' && /^#cot-[A-Za-z0-9]+$/.test(m.url || '')) location.hash = m.url.slice(1);
});

async function lerOrcamentos(){
  try {
    const [orcs, dp] = await Promise.all([
      todasLinhas(()=>sb.from('orcamentos').select('*').order('nome')),
      todasLinhas(()=>sb.from('depara_ic').select('ic, codigo'))]);
    S.orcs = orcs; S.depara = new Map(dp.map(r=>[r.ic, r.codigo]));
  } catch(e){ S.orcs = {erro: faltaTabela(e) ? 'falta-tabela' : (e.message||String(e))}; }
  agendar();
}
function pedirOrcItens(oid){
  if (!oid || S.orcItens.has(oid)) return;
  S.orcItens.set(oid, 'carregando');
  todasLinhas(()=>sb.from('orcamento_itens').select('codigo, grupo, descricao, unid, preco, qtde, total').eq('obra_id', oid).order('codigo'))
    .then(rs=>{ S.orcItens.set(oid, new Map(rs.map(r=>[r.codigo, r]))); autoCache.clear(); agendar(); })
    .catch(e=>{ S.orcItens.delete(oid); toast('Não foi possível ler o orçamento: '+(e.message||e)); });
}
const listaOrcs = () => Array.isArray(S.orcs) ? S.orcs : [];
/* ---------- obras: lista oficial em public.obras (obras.sql). O orçamento liga pelo mesmo obra_id.
   Sem a tabela (obras.sql ainda não rodou), vale a lista dos orçamentos, como antes. ---------- */
async function lerObras(){
  try {
    let {data, error} = await sb.from('obras').select('obra_id, nome, ativa, codigo').order('nome');   // codigo (P15): drive-pastas.sql
    if (error && /codigo/i.test(error.message||'')) ({data, error} = await sb.from('obras').select('obra_id, nome, ativa').order('nome'));
    if (error) throw error;
    S.obras = data || [];
  } catch(e){ S.obras = {erro: /obras|schema cache|does not exist|PGRST205|42P01/i.test((e && (e.message||e.code))||'') ? 'falta-tabela' : ((e && e.message)||String(e))}; }
  autoCache.clear(); agendar();
}
function todasObras(){
  if (!Array.isArray(S.obras)) return listaOrcs().map(o=>({obra_id:o.obra_id, nome:o.nome, nome_planilha:o.nome_planilha, ativa:true}));
  return S.obras.map(o=>{ const r = listaOrcs().find(x=>x.obra_id===o.obra_id); return Object.assign({}, o, {nome_planilha: r ? r.nome_planilha : ''}); });
}
const obrasAtivas = () => todasObras().filter(o=>o.ativa!==false);
const obrasCarregando = () => Array.isArray(S.obras) ? false : (S.obras===undefined || S.orcs===undefined);
const OBRA_PARADAS = new Set(['residencial','obra','material','materiais','studio','edificio','scp','ltda','me','zr3','empreendimentos','administradora','bens','comercial','marketing','r0','r1','r2','r3']);
/* a obra vem sempre do mapa de cotação (campo Obra/Empresa), sem escolher na mão */
function obraDaCotacao(d){
  const orcs = todasObras(); if (!orcs.length) return null;   // todas, até as desativadas: cotação antiga continua achando a obra
  const tk = s => new Set(tokens(s).filter(w=>!OBRA_PARADAS.has(w)));
  const alvo = tk([d.obra, d.empresa].join(' '));
  let melhor = null, pts = 0;
  for (const o of orcs){ const t = tk([o.nome, o.nome_planilha].join(' ')); let n = 0; for (const w of t) if (alvo.has(w)) n++; if (n > pts){ pts = n; melhor = o.obra_id; } }
  return melhor;
}
/* preço orçado do item: pela ligação IC -> M.xx (vale para tudo) ou pelo código escolhido só nesta cotação */
/* Barra (BR, BR6) e unidade (UN) são a mesma coisa para tubo: o orçamento conta tubo por "un" (1 barra). */
function unidCompat(a, b){
  a = unidNorm(a); b = unidNorm(b);
  if (a===b) return true;
  const barra = u => /^(BR\d*|BARRA|BARRAS)$/.test(u);
  return (barra(a) && (b==='UN' || barra(b))) || (barra(b) && a==='UN');
}
/* Ligação automática pelo nome: só quando o melhor candidato é claro (tem todas as medidas do item,
   tem preço e fica à frente do 2º). Senão fica o botão "Vincular". */
const semNorma = s => String(s||'').replace(/\b(nbr|nm|iso)\s*[\d.\-]+/gi,' ');
const numsDe = s => new Set(tokens(descSolta(semNorma(s))).filter(w=>/^\d+(?:[.,]\d+)?$/.test(w)));
const autoCache = new Map();
function orcAuto(oid, mapa, it){
  const ch = oid+'|'+(it.descricao||'')+'|'+(it.unid||'');
  if (autoCache.has(ch)) return autoCache.get(ch);
  const da = descSolta(semNorma(it.descricao)), na = numsDe(it.descricao);
  const pa = tokens(da).filter(w=>/^[a-z]{3,}$/.test(w));   // palavras do item (material, tipo): faltar uma no orçamento derruba
  let best = null, seg = null;
  if (da.trim()) for (const x of mapa.values()){
    const db = descSolta(semNorma(x.descricao));
    let s = parecido(da, db);
    if (s < 0.6) continue;
    if (unidCompat(x.unid, it.unid)) s += 0.15;
    if (!(Number(x.preco) > 0)) s -= 0.3;
    const nb = numsDe(x.descricao); for (const n of na) if (!nb.has(n)){ s -= 0.4; break; }
    const pb = new Set(tokens(db)); for (const w of pa) if (!pb.has(w)) s -= 0.2;
    if (!best || s > best.s){ seg = best; best = {x, s}; } else if (!seg || s > seg.s) seg = {x, s};
  }
  const r = best && best.s >= 1.1 && (!seg || best.s-seg.s >= 0.04) && Number(best.x.preco) > 0 ? {cod:best.x.codigo, score:best.s, seg: seg ? seg.s : 0} : null;
  autoCache.set(ch, r); return r;
}
function orcItem(d, it){
  const oid = obraDaCotacao(d); if (!oid || !listaOrcs().some(o=>o.obra_id===oid)) return null;   // obra sem orçamento importado: sem coluna ZR3
  if (it.orcCodigo==='-') return {oid, semVinculo:true};
  const k = icChave(it.insumo);
  const cod0 = it.orcCodigo || (k ? S.depara.get(k) : null);
  const mapa = S.orcItens.get(oid);
  if (!(mapa instanceof Map)){ pedirOrcItens(oid); return {oid, cod:cod0, carregando:true}; }
  const au = cod0 ? null : orcAuto(oid, mapa, it);
  const cod = cod0 || (au && au.cod);
  if (!cod) return {oid, semVinculo:true};
  const deDepara = !it.orcCodigo && !!cod0;
  const x = mapa.get(cod);
  if (!x) return {oid, cod, deDepara, faltaNaObra:true};
  return Object.assign({oid, cod, deDepara, preco: x.preco==null ? null : Number(x.preco), unid:x.unid, descricao:x.descricao, unidDif: !unidCompat(x.unid, it.unid)},
    au ? {auto:true, score:au.score, seg:au.seg} : null);
}
const orcUsavel = o => o && typeof o.preco==='number' && o.preco>0 && !o.unidDif;   // unidade diferente: mostra, mas não soma
const orcTemPreco = o => o && typeof o.preco==='number' && o.preco>0;

/* só vale para comparar quando a unidade bate e o preço não parece erro de cadastro */
const refComparavel = r => r && typeof r.preco==='number' && r.preco>0 && !r.unidDif;

/* ---------- modelo da cotação ---------- */
function modelo(d){
  const lista = o => Object.entries(o||{}).filter(([,v])=>v && typeof v==='object').map(([id,v])=>({id,...v})).sort((a,b)=>(a.ordem||0)-(b.ordem||0));
  const itens = lista(d.itens), forns = lista(d.fornecedores);
  const precos = d.precos||{};
  const preco = (f,i) => { const v = precos[f] && precos[f][i]; return typeof v==='number' && isFinite(v) ? v : null; };
  const porItem = {};
  for (const it of itens){
    const q = Number(it.quant)||0;
    let min=null, max=null, minF=null;
    for (const f of forns){ const p=preco(f.id,it.id); if(p==null) continue;
      if(min==null||p<min){min=p;minF=f.id;} if(max==null||p>max) max=p; }
    let esc = d.escolha && d.escolha[it.id];
    if (!esc || preco(esc,it.id)==null || !forns.some(f=>f.id===esc)) esc = minF;
    porItem[it.id] = {q,min,max,esc,pEsc: esc?preco(esc,it.id):null};
  }
  const porForn = {};
  for (const f of forns){
    let sub=0, cot=0;
    for (const it of itens){ const p=preco(f.id,it.id); if(p!=null){ sub+=r2(p*porItem[it.id].q); cot++; } }
    const frete = Number(f.frete)||0;
    porForn[f.id] = {sub, cot, completo: itens.length>0 && cot===itens.length, frete, total: sub+frete, escSub:0, escItens:0};
  }
  let melhor=null;
  for (const f of forns){ const pf=porForn[f.id]; if(pf.completo && (melhor==null || pf.total<porForn[melhor].total)) melhor=f.id; }
  let totalEsc=0, econMax=0, econUlt=0, temUlt=false, semPreco=0, totalRef=0, itensRef=0, totalOrc=0, itensOrc=0, escNoOrc=0, orcComEsc=0;
  for (const it of itens){ const pi=porItem[it.id];
    pi.ref = refItem(it);
    pi.orc = orcItem(d, it);
    if (orcUsavel(pi.orc)){ const vo = r2(pi.orc.preco*pi.q); totalOrc += vo; itensOrc++;
      if (pi.esc!=null){ escNoOrc += r2(pi.pEsc*pi.q); orcComEsc += vo; } }
    if (refComparavel(pi.ref)){ totalRef += r2(pi.ref.preco*pi.q); itensRef++; }
    if (pi.esc==null){ semPreco++; continue; }
    const v = r2(pi.pEsc*pi.q); porForn[pi.esc].escSub += v; porForn[pi.esc].escItens++; totalEsc += v;
    econMax += r2(pi.max*pi.q) - v;
    if (refComparavel(pi.ref)){ temUlt=true; econUlt += r2(pi.ref.preco*pi.q) - v; } }
  for (const f of forns){ if(porForn[f.id].escItens) totalEsc += porForn[f.id].frete; }
  const obraOrc = obraDaCotacao(d), orcInfo = listaOrcs().find(o=>o.obra_id===obraOrc) || null;
  return {itens, forns, preco, porItem, porForn, melhor, totalEsc, econMax, econUlt, temUlt, semPreco, totalRef, itensRef,
    totalOrc, itensOrc, escNoOrc, orcComEsc, obraOrc, orcInfo};
}

/* ---------- gravação ---------- */
function msgErro(e){
  const c = e && (e.code || e.status);
  if (c==='P0001' && e.message) return e.message;   // recusa do banco (papel, etapa): a mensagem já vem em português
  if (c==='42501' || c===401 || c===403) return 'Sem permissão para alterar. Entre de novo com seu login.';
  if (c==='PGRST301' || /JWT/i.test(e && e.message || '')) return 'Sua sessão expirou. Entre de novo.';
  if (/Failed to fetch|NetworkError/i.test(e && e.message || '')) return 'Sem conexão com o banco. Confira a internet e tente de novo.';
  return 'Não foi possível salvar: ' + ((e && e.message) || 'erro desconhecido');
}
/* nome + cargo: há pessoas com o mesmo primeiro nome */
const semDominio = e => String(e||'').replace('@'+DOMINIO_USUARIO, '');
const nomeComCargo = () => S.me ? (S.me.nome || semDominio(S.me.email)) + (S.cargo ? ' ('+S.cargo+')' : '') : '';
const quem = () => ({por: S.me ? S.me.id : null, porNome: nomeComCargo()});
const filas = {};
function salvar(id, patch, log){
  if (!papel()){ toast(SEM_ACESSO); return Promise.resolve(); }
  const corpo = Object.assign({}, patch, {atualizadoEm: new Date().toISOString()});
  if (log){
    const d = S.docs.get(id) || {};
    corpo.historico = (Array.isArray(d.historico)?d.historico:[]).concat([Object.assign({em:new Date().toISOString(), texto:log}, quem())]).slice(-60);
  }
  filas[id] = (filas[id]||Promise.resolve()).then(async ()=>{
    const {data, error} = await sb.rpc('cotacao_patch', {p_id:id, p_patch:corpo});
    if (error) throw error;
    if (data){ S.docs.set(id, data); agendar(); }
  }).catch(e=>{ toast(msgErro(e)); });
  return filas[id];
}
/* Mudança de etapa: vai por uma função própria do banco, que confere o papel de quem clicou,
   carimba nome e hora da aprovação e grava a linha no histórico. */
function mudarEtapa(id, para, texto, extra){
  if (!papel()){ toast(SEM_ACESSO); return Promise.resolve(); }
  const d = S.docs.get(id); if (!d) return Promise.resolve();
  const de = stKey(d);
  S.devolver = null;
  filas[id] = (filas[id]||Promise.resolve()).then(async ()=>{
    const {data, error} = await sb.rpc('cotacao_etapa', {p_id:id, p_de:de, p_para:para, p_extra:extra||{}, p_texto:texto});
    if (error) throw error;
    if (data){ S.docs.set(id, data); agendar(); }
  }).catch(e=>{ toast(/cotacao_etapa|schema cache|PGRST202/i.test((e&&e.message)||'') ? 'Falta rodar o arquivo supabase/equipe.sql no Supabase.' : msgErro(e)); });
  return filas[id];
}

/* ---------- render com foco preservado ---------- */
let rafPend=false;
function agendar(){ if(rafPend) return; rafPend=true; requestAnimationFrame(()=>{rafPend=false; render();}); }
window.addEventListener('hashchange', ()=>{ S.leitura=null; S.devolver=null; S.editando=false; S.colarAberto=false; S.confirmarExcluir=false; render(); window.scrollTo(0,0); });

function render(){
  const app = document.getElementById('app');
  const a = document.activeElement;
  const chave = a && app.contains(a) && a.dataset ? a.dataset.k : null;
  const val = chave ? a.value : null, s0 = chave ? a.selectionStart : null, s1 = chave ? a.selectionEnd : null;
  renderTopo();
  let nos;
  if (!configurado) nos = viewSemConfig();
  else if (!sb) nos = [el('div',{class:'painel vazio'}, 'Não foi possível carregar a biblioteca do Supabase. Confira a internet e recarregue a página.')];
  else if (!S.me) nos = viewEntrar();
  else if (S.pedirNome) nos = viewNome();
  else { const m = /^#cot-([A-Za-z0-9]+)$/.exec(location.hash); nos = m ? viewDetalhe(m[1]) : viewLista(); }
  app.replaceChildren(...nos);
  if (chave){
    const n = app.querySelector('[data-k="'+CSS.escape(chave)+'"]');
    if (n){ n.value = val; n.focus(); try{ n.setSelectionRange(s0,s1); }catch(_){} }
  }
  atualizarNumeroIcone();
}
function renderTopo(){
  const eu = document.getElementById('eu');
  if (!S.me){ eu.replaceChildren(); return; }
  const tag = papel() ? (S.cargo || PAPEL_NOME[papel()]) + (S.obraId ? ' · '+nomeObra(S.obraId) : '') : '';
  eu.replaceChildren(...[el('span',{}, S.me.nome || semDominio(S.me.email)), tag ? el('span',{class:'papel-tag'}, tag) : null,
    el('button',{class:'sair', onclick:sair}, 'Sair')].filter(Boolean));
}
/* aviso para quem ainda não tem papel (só olha) ou quando falta a tabela da equipe no banco */
function avisoAcesso(){
  if (S.papel===undefined) return null;
  if (S.papel && S.papel.erro==='falta-tabela') return el('div',{class:'aviso'}, 'Falta rodar o arquivo supabase/equipe.sql no Supabase. Até lá, o sistema fica só para olhar.');
  if (S.papel && S.papel.erro) return el('div',{class:'aviso'}, 'Não foi possível ler o seu acesso: '+S.papel.erro+'. Recarregue a página.');
  if (!papel()) return el('div',{class:'aviso'}, el('b',{}, 'Seu acesso ainda não foi liberado. '), 'Você pode olhar as cotações, mas não pode mudar nada. Peça para o Pedro liberar seu acesso.');
  return null;
}
async function lerPapel(){
  try {
    const {data, error} = await sb.from('equipe').select('papel, nome, cargo, obra_id').eq('user_id', S.me.id);
    if (error) throw error;
    const r = (data||[])[0];
    S.papel = r && PAPEL_NOME[r.papel] ? r.papel : null;
    S.papelNome = (r && r.nome) || '';
    S.cargo = (r && r.cargo) || '';
    S.obraId = (r && r.papel==='obra' && r.obra_id) || null;
    if (S.me && S.papelNome) S.me.nome = S.papelNome;     // o nome cadastrado na equipe vale mais que o digitado
    if (!r && await acessoChekiAcabou()) return;
  } catch(e){ S.papel = {erro: /equipe|schema cache|does not exist|PGRST205|42P01/i.test((e && (e.message||e.code))||'') ? 'falta-tabela' : ((e && e.message)||String(e))}; }
  if (S.me) S.pedirNome = !!papel() && !S.me.nome;
  if (!S.filtroMexido) S.filtro = filtroInicial();
  agendar();
  lerPush();
}

/* Login pelo Cheki vale até a meia-noite (como no próprio Cheki); bloqueado pelo Pedro não entra.
   Nesses casos o banco esconde a linha da equipe e não deixa ler nada: sai e pede para entrar de novo. */
async function acessoChekiAcabou(){
  if (!S.me) return false;
  const {data, error} = await sb.rpc('cheki_meu_acesso');
  if (error || (data!=='vencido' && data!=='bloqueado')) return false;   // sem o cheki.sql: como antes
  ENTRAR.erro = data==='vencido' ? 'Seu login pelo Cheki vale até a meia-noite. Entre de novo.'
    : 'Seu acesso ao Cotações foi bloqueado. Fale com o Pedro.';
  ENTRAR.antigo = false;
  toast(ENTRAR.erro);
  await sb.auth.signOut();
  return true;
}
document.addEventListener('visibilitychange', ()=>{ if (document.visibilityState==='visible' && S.me && sb) acessoChekiAcabou(); });

/* ---------- telas de acesso ---------- */
function viewSemConfig(){
  return [el('section',{class:'painel entrar'},
    el('h3',{},'Falta ligar o banco de dados'),
    el('p',{class:'muted'}, 'Preencha o arquivo js/config.js com o endereço e a chave pública do projeto no Supabase. O passo a passo está no README.md do repositório.'))];
}
/* Entrada: pelo Cheki (e-mail e senha do Cheki, função entrar-cheki) ou, enquanto durar a troca,
   pelo usuário antigo do Cotações (link escondido: só aparece com ?antigo no endereço). */
const ENTRAR = {antigo:false, email:'', erro:''};
function trocarEntrada(antigo){ return e=>{ e.preventDefault(); ENTRAR.antigo = antigo; ENTRAR.erro = ''; render(); }; }
function viewEntrar(){
  if (ENTRAR.antigo){
    const f = el('form',{onsubmit:entrar},
      el('h3',{},'Entrar com usuário antigo do Cotações'),
      el('label',{},'Usuário', el('input',{id:'l-usuario', type:'text', autocomplete:'username', autocapitalize:'none', spellcheck:'false', placeholder:'Ex.: maria', required:true})),
      el('label',{},'Senha', el('input',{id:'l-senha', type:'password', autocomplete:'current-password', required:true})),
      el('button',{class:'btn pri', type:'submit', id:'l-btn'}, 'Entrar'),
      el('p',{class:'small muted', style:'margin:0'}, 'O acesso é criado pelo setor de Projetos. Esqueceu a senha? Peça para o Pedro trocar.'),
      el('a',{class:'link', href:'#', id:'l-trocar', onclick:trocarEntrada(false)}, 'Entrar com o e-mail do Cheki'));
    return [el('section',{class:'painel entrar'}, f)];
  }
  const f = el('form',{onsubmit:entrarCheki},
    el('h3',{},'Entrar'),
    el('label',{},'E-mail do Cheki', el('input',{id:'l-email', type:'email', autocomplete:'username', autocapitalize:'none', spellcheck:'false', placeholder:'Ex.: maria@empresa.com.br', required:true,
      value:ENTRAR.email, oninput:e=>{ ENTRAR.email = e.target.value; }})),
    el('label',{},'Senha do Cheki', el('input',{id:'l-senha', type:'password', autocomplete:'current-password', required:true})),
    el('button',{class:'btn pri', type:'submit', id:'l-btn'}, 'Entrar'),
    ENTRAR.erro ? el('p',{class:'aviso', id:'l-erro', role:'alert'}, ENTRAR.erro) : null,
    el('p',{class:'small muted', style:'margin:0'}, 'Use o mesmo e-mail e a mesma senha do Cheki. Esqueceu a senha? Troque no Cheki.'),
    // login antigo escondido: só pelo endereço ...?antigo (reserva para o dev se o Cheki cair)
    /[?&]antigo(=|&|$)/.test(location.search) ? el('a',{class:'link', href:'#', id:'l-trocar', onclick:trocarEntrada(true)}, 'Entrar com usuário antigo do Cotações') : null);
  return [el('section',{class:'painel entrar'}, f)];
}
async function entrarCheki(e){
  e.preventDefault();
  const btn = document.getElementById('l-btn'), campoSenha = document.getElementById('l-senha');
  const email = document.getElementById('l-email').value.trim().toLowerCase(), senha = campoSenha.value;
  ENTRAR.email = email; ENTRAR.erro = '';
  btn.disabled = true; btn.textContent = 'Entrando…';
  let msg = 'Não foi possível entrar agora. Tente de novo em alguns minutos.';
  try {
    const r = await fetch(String(CFG.SUPABASE_URL||'').replace(/\/+$/,'') + '/functions/v1/entrar-cheki', {
      method:'POST', headers:{'content-type':'application/json', apikey:CFG.SUPABASE_ANON_KEY}, body:JSON.stringify({email, senha})});
    const d = await r.json().catch(()=>({}));
    if (r.ok && d.access_token && d.refresh_token){
      const {error} = await sb.auth.setSession({access_token:d.access_token, refresh_token:d.refresh_token});
      if (!error) return;                  // aplicarSessao cuida do resto
      msg = 'Não foi possível entrar: '+error.message;
    } else if (r.status===404) msg = 'O login pelo Cheki está fora do ar. Avise o Pedro.';
    else if (d && d.erro) msg = d.erro;
  } catch(_){ msg = 'Sem conexão. Confira a internet e tente de novo.'; }
  ENTRAR.erro = msg;
  btn.disabled = false; btn.textContent = 'Entrar';
  render();
  toast(msg);
}
/* Login por nome de usuário: o Supabase exige e-mail, então o usuário vira <usuario>@DOMINIO_USUARIO.
   Quem digitar um e-mail (com @) entra com ele mesmo, como antes. */
const DOMINIO_USUARIO = 'zr3.local';
const normUsuario = s => String(s||'').normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase().trim().replace(/\s+/g,'.');
const emailDoUsuario = s => String(s||'').includes('@') ? String(s).trim().toLowerCase() : normUsuario(s)+'@'+DOMINIO_USUARIO;
async function entrar(e){
  e.preventDefault();
  const btn = document.getElementById('l-btn'); btn.disabled = true; btn.textContent = 'Entrando…';
  const {error} = await sb.auth.signInWithPassword({email: emailDoUsuario(document.getElementById('l-usuario').value), password: document.getElementById('l-senha').value});
  if (error){ btn.disabled=false; btn.textContent='Entrar'; toast(/Invalid login/i.test(error.message) ? 'Usuário ou senha errados.' : 'Não foi possível entrar: '+error.message); }
}
function viewNome(){
  return [el('section',{class:'painel entrar'}, el('form',{onsubmit:salvarNome},
    el('h3',{},'Como você quer aparecer?'),
    el('p',{class:'small muted', style:'margin:0'}, 'Este nome aparece nas aprovações e no histórico das cotações.'),
    el('label',{},'Seu nome', el('input',{id:'p-nome', required:true, placeholder:'Ex.: Maria Silva'})),
    el('button',{class:'btn pri', type:'submit'}, 'Continuar')))];
}
async function salvarNome(e){
  e.preventDefault();
  const nome = document.getElementById('p-nome').value.trim(); if(!nome) return;
  const {error} = await sb.auth.updateUser({data:{nome}});
  if (error){ toast('Não foi possível salvar o nome: '+error.message); return; }
  S.me.nome = nome; S.pedirNome = false; render();
}
async function sair(){
  if (S.push && S.push.estado==='ligado') await desligarAvisos(true);   // outro login neste aparelho não recebe os meus avisos
  await sb.auth.signOut();
}

/* ---------- LISTA ---------- */
function proxNumero(){ let mx=0; for(const d of S.docs.values()) mx=Math.max(mx, Number(d.numero)||0); return mx+1; }
/* filtros da lista, agrupando as 8 etapas */
const FILTROS = [
  ['abertas',   'Em andamento',    s=>s!=='concluida'],
  ['cotacao',   'Em cotação',      s=>s==='cotando'],
  ['aprovar',   'Para aprovar',    s=>s==='aprovacao' || s==='oc_aprovacao'],
  ['oc',        'Ordem de compra', s=>s==='aprovada' || s==='oc' || s==='oc_aprovada'],
  ['caminho',   'A caminho',       s=>s==='pedido' || s==='entrega'],
  ['concluidas','Concluídas',      s=>s==='concluida'],
  ['todas',     'Todas',           ()=>true],
];
/* filtro de entrada conforme o papel: obra vê o que está para chegar; diretoria, o que espera por ela */
function filtroInicial(){
  const docs = [...S.docs.values()];
  const tem = k => { const f = FILTROS.find(x=>x[0]===k); return docs.some(d=>f[2](stKey(d))); };
  if (ehObra()) return 'caminho';
  if (ehGerente() && tem('caminho')) return 'caminho';
  if (ehDiretoria() && tem('aprovar')) return 'aprovar';
  return 'abertas';
}
/* entrega: quanto chegou de cada item (etapa 8) */
function entregaDe(d, M){
  const ent = (d && d.entregas) || {};
  let tudo = 0, parte = 0;
  const porItem = {};
  for (const it of M.itens){
    const q = Number(it.quant)||0, e = ent[it.id];
    const ch = e && typeof e.qtd==='number' && isFinite(e.qtd) ? e.qtd : 0;
    const ok = ch >= q && (q>0 || !!e);
    porItem[it.id] = {q, ch, ok, e};
    if (ok) tudo++; else if (ch>0) parte++;
  }
  return {porItem, tudo, parte, n:M.itens.length, completa: M.itens.length>0 && tudo===M.itens.length};
}
/* fornecedores de quem se compra (têm item escolhido) */
const usadosDe = M => M.forns.filter(f=>M.porForn[f.id].escItens);
function chipSituacao(d, M){
  const k = stKey(d), st = STATUS[k];
  const dev = devolucaoAtiva(d);
  if (dev) return el('span',{class:'chip st-devolvida', title:'Motivo: '+(dev.motivo||'')}, k==='cotando' ? 'Cotação devolvida' : 'OC devolvida');
  if (k==='entrega'){ const E = entregaDe(d, M); return el('span',{class:'chip '+st.cls}, `Entrega parcial · ${E.tudo} de ${E.n} itens`); }
  return el('span',{class:'chip '+st.cls}, st.label);
}
function viewLista(){
  const out = [];
  const prioObra = d => ((ehObra()||ehGerente()) && ['pedido','entrega'].includes(stKey(d))) ? 0     // obra: primeiro o que está para chegar
    : (ehDiretoria() && ['aprovacao','oc_aprovacao'].includes(stKey(d))) ? 0 : 1;                       // diretoria: primeiro o que espera aprovação
  const previos = [...S.docs.entries()].filter(([,d])=>daMinhaObra(d) && ehPrevio(d));   // orçamento prévio: aba própria, não se mistura
  const docs = [...S.docs.entries()].filter(([,d])=>daMinhaObra(d) && !ehPrevio(d)).map(([id,d])=>({id,d,M:modelo(d)}))
    .sort((a,b)=>prioObra(a.d)-prioObra(b.d) || (Number(b.d.numero)||0)-(Number(a.d.numero)||0));
  const cont = {};
  for (const [k,,f] of FILTROS) cont[k] = docs.filter(x=>f(stKey(x.d))).length;

  out.push(el('div',{class:'barra'},
    el('h2',{},'Cotações'),
    el('span',{class:'esp'}),
    el('input',{class:'busca', type:'search', id:'busca', 'data-k':'busca', placeholder: !pode('precos') ? 'Buscar nº, obra ou material' : 'Buscar nº, obra, material ou fornecedor', value:S.busca,
      oninput:e=>{S.busca=e.target.value; agendar();}}),
    botaoAvisos(),
    podeMexer() ? botaoDrive() : null, driveNotaDev(),
    podeMexer() ? el('button',{class:'btn', onclick:()=>{S.orcAberto=!S.orcAberto; if(S.orcAberto) lerOrcamentos(); render();}}, S.orcAberto?'Fechar orçamentos':'Orçamentos das obras') : null,
    podeMexer() ? el('button',{class:'btn', onclick:()=>{S.histAberto=!S.histAberto; if(S.histAberto) lerInfoHist(); render();}}, S.histAberto?'Fechar histórico':'Histórico do UAU') : null,
    pode('equipe') ? el('button',{class:'btn', onclick:()=>{S.equipeAberta=!S.equipeAberta; if(S.equipeAberta) lerEquipe(); render();}}, S.equipeAberta?'Fechar equipe e obras':'Equipe e obras') : null,
    pode('previo') ? botaoNovoPrevio() : null,
    pode('montar') ? el('button',{class:'btn pri', onclick:()=>{S.novaAberta=!S.novaAberta; S.aba='cotacoes'; render();}}, S.novaAberta?'Fechar':'+ Nova cotação') : null
  ));
  const av = avisoAcesso(); if (av) out.push(av);
  const avp = ajudaAvisos(); if (avp) out.push(avp);
  if (S.orcAberto && podeMexer()) out.push(painelOrc());
  if (S.histAberto && podeMexer()) out.push(painelHist());
  out.push(abasLista(docs.length, previos));                            // Cotações | Orçamentos prévios
  if (S.aba==='previos') return out.concat(viewPrevios(previos));
  out.push(el('div',{class:'filtros', role:'group', 'aria-label':'Filtrar por situação'},
    FILTROS.map(([k,l])=>el('button',{class:'filtro', 'aria-pressed':String(S.filtro===k), onclick:()=>{S.filtro=k; S.filtroMexido=true; render();}}, `${l} (${cont[k]||0})`))
  ));
  if (S.equipeAberta && pode('equipe')) out.push(painelEquipe());
  if (S.novaAberta && pode('montar')) out.push(formNova());
  if (S.erro) out.push(el('div',{class:'aviso'}, S.erro));

  const q = S.busca.trim().toLowerCase();
  const filtro = (FILTROS.find(x=>x[0]===S.filtro) || FILTROS[0])[2];
  const vis = docs.filter(({d,M})=>{
    if (!filtro(stKey(d))) return false;
    if (!q) return true;
    const txt = [d.numero,d.obra,d.empresa,d.assunto,d.comprador, ...M.itens.map(i=>i.descricao+' '+i.insumo), ...M.forns.map(f=>f.nome)].join(' ').toLowerCase();
    return txt.includes(q);
  });

  const painel = el('section',{class:'painel'});
  if (ehObra() && S.obraId) painel.append(el('p',{class:'small muted', style:'margin:0 0 8px'}, 'Mostrando só as cotações da obra '+nomeObra(S.obraId)+'.'));
  if (!docs.length){
    painel.append(el('div',{class:'vazio'},
      el('h3',{}, S.loaded||S.erro ? 'Nenhuma cotação registrada ainda' : 'Carregando cotações…'),
      el('p',{class:'muted'}, pode('montar') ? 'Cada cotação reúne os itens, o preço de cada fornecedor, a escolha, as aprovações, a ordem de compra e a entrega. Clique em Nova cotação para lançar a primeira.'
        : 'Quando Compras lançar uma cotação, ela aparece aqui.')));
  } else if (!vis.length){
    painel.append(el('div',{class:'vazio'}, el('p',{},'Nenhuma cotação com esse filtro.')));
  } else {
    const tb = el('tbody');
    const visaoObra = !pode('precos');   // obra não vê preço nem fornecedor que perdeu
    for (const {id,d,M} of vis){
      const mf = M.melhor && M.forns.find(f=>f.id===M.melhor);
      const us = usadosDe(M);
      const prev = us.map(f=>f.previsao).filter(Boolean).sort();
      const ultima = visaoObra
        ? el('td',{}, prev.length ? [el('div',{style:'font-weight:600'}, fmtData(prev[prev.length-1])), prev.length>1 && prev[0]!==prev[prev.length-1] ? el('div',{class:'muted small'}, 'a 1ª em '+fmtData(prev[0])) : null]
            : el('span',{class:'muted'}, '—'))
        : el('td',{class:'num'}, mf ? [el('div',{style:'font-weight:600'},'R$ '+fmtR(M.porForn[mf.id].total)), el('div',{class:'muted small'}, curto(mf.nome))] : el('span',{class:'muted'},'incompleta'));
      tb.append(el('tr',{onclick:()=>{location.hash='cot-'+id;}, tabindex:'0', onkeydown:e=>{if(e.key==='Enter') location.hash='cot-'+id;}},
        el('td',{class:'nro'}, d.numero || '—'),
        el('td',{class:'num m-esc', style:'text-align:left'}, fmtData(d.data)),
        el('td',{}, el('div',{style:'font-weight:500'}, d.assunto||'—'), el('div',{class:'muted small'}, [d.obra,d.empresa].filter(Boolean).join(' · ')),
          el('div',{class:'muted small so-celular'}, fmtData(d.data)+' · '+M.itens.length+' itens'+(visaoObra && prev.length ? ' · previsão '+fmtData(prev[prev.length-1]) : '')),
          el('div',{class:'so-celular', style:'margin-top:4px'}, chipSituacao(d, M))),
        el('td',{class:'num m-esc'}, M.itens.length),
        el('td',{class:'m-esc'}, (visaoObra ? us : M.forns).map(f=>curto(f.nome)).join(', ')||'—'),
        ultima,
        el('td',{class:'m-esc'}, chipSituacao(d, M))
      ));
    }
    const cols = ['Nº','Data','Material / obra','Itens', visaoObra?'Comprado de':'Fornecedores', visaoObra?'Previsão de entrega':'Menor proposta','Situação'];
    painel.append(el('div',{class:'rolagem'}, el('table',{class:'lista'},
      el('thead',{}, el('tr',{}, cols.map((t,i)=>el('th',{class: ((i===3||(i===5&&!visaoObra))?'num':'')+([1,3,4,6].includes(i)?' m-esc':'')},t)))),
      tb)));
  }
  out.push(painel);
  return out;
}

/* ---------- histórico do UAU: importação ---------- */
async function lerInfoHist(){
  const {data, error} = await sb.from('uau_importacoes').select('*').eq('concluida', true).order('em',{ascending:false}).limit(1);
  S.histInfo = error ? {erro: /uau_importacoes|schema cache|does not exist/i.test(error.message||'') ? 'falta-tabela' : error.message} : (data && data[0]) || null;
  agendar();
}
function painelHist(){
  const p = el('section',{class:'painel'}, el('h3',{},'Histórico de compras do UAU'));
  const i = S.histInfo;
  if (i===undefined) p.append(el('p',{class:'muted'},'Carregando…'));
  else if (i && i.erro==='falta-tabela') p.append(el('div',{class:'aviso'}, 'Falta criar a tabela do histórico no banco: rode o arquivo supabase/historico.sql no SQL Editor do Supabase.'));
  else if (i && i.erro) p.append(el('div',{class:'aviso'}, 'Não foi possível ler: '+i.erro));
  else if (i) p.append(el('p',{style:'margin:0'}, el('b',{}, fmtQ(i.linhas)+' compras'), ` de ${fmtData(i.de)} a ${fmtData(i.ate)}`,
      el('span',{class:'muted small'}, ` · importado em ${fmtDH(i.em)}${i.por_nome?' por '+i.por_nome:''}${i.arquivo?' ('+i.arquivo+')':''}`)));
  else p.append(el('p',{class:'muted', style:'margin:0'}, 'Nenhum histórico importado ainda.'));
  p.append(el('p',{class:'small muted'}, 'No UAU, exporte o relatório "Feedback de compras" em Excel (.xlsx) e escolha o arquivo aqui. A importação nova substitui a anterior por inteiro. '
    + 'O mapa usa o histórico para mostrar, em cada item (pelo código IC), a última compra, o melhor preço em 12 meses ou o melhor em 3 anos.'));
  if (S.imp){
    const pc = S.imp.total ? Math.round(100*S.imp.feitos/S.imp.total) : 0;
    p.append(el('div',{class:'progresso'}, el('div',{class:'barra-prog'}, el('i',{style:`width:${pc}%`})), el('span',{class:'small'}, S.imp.fase + (S.imp.total?` ${fmtQ(S.imp.feitos)} de ${fmtQ(S.imp.total)}`:''))));
  } else {
    const inp = el('input',{type:'file', accept:'.xlsx,.xls,.csv', hidden:true, onchange:e=>{ const f=e.target.files[0]; e.target.value=''; if(f) importarHist(f); }});
    p.append(el('div',{}, inp, el('button',{class:'btn pri', onclick:()=>inp.click()}, i ? 'Importar arquivo novo do UAU' : 'Importar arquivo do UAU'), ' ', driveBotaoHist()));   // Drive: js/drive.js
  }
  return p;
}
function carregarScript(src){
  return new Promise((ok, falha)=>{ const s=el('script',{src}); s.onload=ok; s.onerror=()=>falha(new Error('não carregou '+src)); document.head.append(s); });
}
const semAcento = s => String(s||'').normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
function dataXls(v){
  if (v==null || v==='') return null;
  if (typeof v==='number' && isFinite(v)) return new Date(Date.UTC(1899,11,30) + Math.round(v)*86400000).toISOString().slice(0,10);
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(String(v).trim());
  if (m) return `${m[3]}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}`;
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(String(v).trim());
  return iso ? iso[1] : null;
}
const numXls = v => typeof v==='number' ? v : (()=>{ const n=parseNum(v); return n==null||Number.isNaN(n) ? null : n; })();
const txtXls = v => v==null || v==='' ? null : String(v).trim();
async function importarHist(file, origem){   // origem.driveId = veio do Google Drive (js/drive.js)
  const passo = (fase, feitos=0, total=0) => { S.imp={fase, feitos, total}; agendar(); };
  let lote = null;
  try {
    passo('Lendo o arquivo…');
    if (!window.XLSX) await carregarScript('https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js');
    const wb = XLSX.read(await file.arrayBuffer(), {type:'array'});
    const ws = wb.Sheets[wb.SheetNames[0]];
    const linhas = XLSX.utils.sheet_to_json(ws, {header:1, raw:true, defval:null});
    const cab = (linhas[0]||[]).map(semAcento);
    const col = nome => cab.indexOf(semAcento(nome));
    const C = {ic:col('Cód. item'), descricao:col('Descrição'), unid:col('Unid.'), fornecedor_cod:col('Cód. fornec.'), fornecedor:col('Fornecedor'),
      qtde:col('Qtde.'), preco:col('Comprado Preço Unit.'), total:col('Comprado Total'), emp:col('Emp'), obra:col('Obra'), obra_nome:col('Nome da obra'),
      empresa:col('Nome empresa'), data:col('Data da compra'), ordem:col('Ordem de compra'), cotacao:col('Cotação'), usuario:col('Usuário'), marca:col('Marca do Insumo')};
    if (C.ic<0 || C.preco<0 || C.data<0) throw new Error('Este arquivo não parece o "Feedback de compras" do UAU: faltam as colunas Cód. item, Comprado Preço Unit. ou Data da compra.');
    lote = novoId('L');
    const regs = [];
    for (const r of linhas.slice(1)){
      const ic = icChave(r[C.ic]); if (!ic) continue;
      const g = k => C[k]>=0 ? r[C[k]] : null;
      regs.push({lote, ic, descricao:txtXls(g('descricao')), unid:(txtXls(g('unid'))||'').toUpperCase()||null, fornecedor_cod:txtXls(g('fornecedor_cod')), fornecedor:txtXls(g('fornecedor')),
        qtde:numXls(g('qtde')), preco:numXls(g('preco')), total:numXls(g('total')), emp:txtXls(g('emp')), obra:txtXls(g('obra')), obra_nome:txtXls(g('obra_nome')),
        empresa:txtXls(g('empresa')), data:dataXls(g('data')), ordem:txtXls(g('ordem')), cotacao:txtXls(g('cotacao')), usuario:txtXls(g('usuario')), marca:txtXls(g('marca'))});
    }
    if (!regs.length) throw new Error('Nenhuma compra com código IC no arquivo.');
    { const reg = {lote, por_nome:quem().porNome, arquivo:file.name};
      let {error} = await sb.from('uau_importacoes').insert(origem && origem.driveId ? Object.assign({drive_id:origem.driveId}, reg) : reg);
      if (error && origem && /drive_id/i.test(error.message||'')) ({error} = await sb.from('uau_importacoes').insert(reg));   // sem drive-pastas.sql
      if (error) throw error; }
    const T = 1000;
    for (let i=0; i<regs.length; i+=T){
      passo('Enviando compras:', i, regs.length);
      const {error} = await sb.from('compras_uau').insert(regs.slice(i, i+T));
      if (error) throw error;
    }
    passo('Finalizando…', regs.length, regs.length);
    const {data:n, error} = await sb.rpc('uau_concluir_importacao', {p_lote: lote});
    if (error) throw error;
    const loteOk = lote; lote = null;
    S.hist = new Map(); S.imp = null;
    toast(`Histórico importado: ${fmtQ(n)} compras.`);
    await lerInfoHist();
    if (!origem) await driveGuardarHist(file, loteOk);   // do computador: guarda também no Drive (00 Base/Histórico UAU)
  } catch(e){
    S.imp = null; agendar();
    toast(e && e.code ? msgErro(e) : 'Importação não concluída: '+((e && e.message)||e));
    if (lote){ await sb.from('compras_uau').delete().eq('lote', lote); await sb.from('uau_importacoes').delete().eq('lote', lote); }
  }
}

/* ---------- orçamentos das obras: importação da planilha (.xlsm) ---------- */
const RX_COD_ORC = /^[A-Z]{1,2}\.\d{2}(\.\d{2}){0,3}$/;
const RX_MAO_OBRA = /^\s*m[ãa]o[\s-]*de[\s-]*obra/i;
const slugObra = s => semAcentoMin(s).replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'') || 'obra';
/* obra já cadastrada com o mesmo nome (ex.: "Studio G8" = g8): usa a dela, não cria outra */
const idObraPorNome = s => { const alvo = semAcentoMin(s).trim(); const o = (Array.isArray(S.obras)?S.obras:[]).find(x=>semAcentoMin(x.nome||"").trim()===alvo); return o ? o.obra_id : slugObra(s); };
function painelOrc(){
  const p = el('section',{class:'painel'}, el('h3',{},'Orçamentos das obras (coluna ZR3 do mapa)'));
  const orcs = S.orcs;
  if (orcs===undefined) p.append(el('p',{class:'muted'},'Carregando…'));
  else if (orcs.erro==='falta-tabela') p.append(el('div',{class:'aviso'}, 'Falta criar a parte de orçamentos no banco: rode o arquivo supabase/orcamento.sql no SQL Editor do Supabase.'));
  else if (orcs.erro) p.append(el('div',{class:'aviso'}, 'Não foi possível ler: '+orcs.erro));
  else if (!orcs.length) p.append(el('p',{class:'muted', style:'margin:0'}, 'Nenhum orçamento importado ainda.'));
  else p.append(el('div',{class:'rolagem'}, el('table',{class:'lista'},
    el('thead',{}, el('tr',{}, ['Obra','Planilha','Data','Itens de material','Total de material','Importado'].map((t,i)=>el('th',{class:i===3||i===4?'num':''}, t)))),
    el('tbody',{}, orcs.map(o=>el('tr',{style:'cursor:default'},
      el('td',{}, el('b',{}, o.nome)), el('td',{class:'small'}, o.nome_planilha||'', el('div',{class:'muted small'}, o.arquivo||'')),
      el('td',{}, fmtData(o.data)), el('td',{class:'num'}, fmtQ(o.itens)), el('td',{class:'num'}, 'R$ '+fmtR(Number(o.total))),
      el('td',{class:'small muted'}, fmtDH(o.importado_em), o.por_nome ? ' · '+o.por_nome : '')))))));
  p.append(el('p',{class:'small muted'}, 'Escolha a planilha de orçamento da obra (.xlsm). O sistema lê a aba Insumos e guarda só MATERIAL: a mão de obra fica de fora. '
    + 'Importar de novo a mesma obra troca os preços pelos da planilha nova. Em cada cotação, escolha a obra no topo da coluna "ZR3 · Orçamento".'));
  const pend = S.orcPend;
  if (pend){
    const nome = el('input',{class:'busca', id:'orc-nome', 'data-k':'orc-nome', value:pend.nome, style:'width:200px'});
    const existe = n => listaOrcs().find(o=>o.obra_id===idObraPorNome(n));
    p.append(el('div',{class:'aviso', style:'display:grid;gap:8px;background:var(--accent-soft);color:var(--ink)'},
      el('div',{}, el('b',{}, pend.arquivo), ` · ${pend.nome_planilha||''} · ${fmtQ(pend.itens.length)} itens de material, total R$ ${fmtR(pend.total)}`,
        pend.mo ? el('span',{class:'muted'}, ` (${pend.mo} itens de mão de obra ficaram de fora)`) : null),
      el('div',{class:'barra'}, el('label',{class:'small'}, 'Nome da obra no sistema ', nome),
        el('button',{class:'btn pri', disabled:S.orcImp, onclick:()=>confirmarOrc(nome.value)}, S.orcImp ? 'Importando…' : 'Importar'),
        el('button',{class:'btn', disabled:S.orcImp, onclick:()=>{S.orcPend=null; render();}}, 'Cancelar'),
        existe(pend.nome) ? el('span',{class:'small muted'}, `vai substituir o orçamento atual de ${existe(pend.nome).nome}`) : null)));
  } else if (Array.isArray(orcs)){
    const inp = el('input',{type:'file', accept:'.xlsm,.xlsx,.xls', hidden:true, onchange:e=>{ const f=e.target.files[0]; e.target.value=''; if(f) lerPlanilhaOrc(f); }});
    p.append(el('div',{}, inp, el('button',{class:'btn pri', onclick:()=>inp.click()}, 'Importar planilha de orçamento'), ' ', driveBotaoOrc()));   // Drive: js/drive.js
  }
  return p;
}
async function lerPlanilhaOrc(file, origem){   // origem.driveId = veio do Google Drive (js/drive.js)
  try {
    toast('Lendo a planilha…');
    if (!window.XLSX) await carregarScript('https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js');
    const wb = XLSX.read(await file.arrayBuffer(), {type:'array'});
    const nomeAba = wb.SheetNames.find(n=>semAcentoMin(n).trim()==='insumos');
    if (!nomeAba) throw new Error('A planilha não tem a aba "Insumos".');
    const linhas = XLSX.utils.sheet_to_json(wb.Sheets[nomeAba], {header:1, raw:true, defval:null});
    const cel = (r,c) => (linhas[r-1]||[])[c];
    const nomePlan = txtXls(cel(11,1));
    const data = dataXls(cel(12,1));
    const grupos = {}; const itens = []; let mo = 0, total = 0;
    for (const r of linhas.slice(23)){
      const cod = typeof r[0]==='string' ? r[0].trim() : '';
      if (!RX_COD_ORC.test(cod)) continue;
      const desc = txtXls(r[1]) || '';
      const un = txtXls(r[2]);
      if (!un){ grupos[cod] = desc; continue; }                     // linha sem unidade = cabeçalho de grupo
      if (cod.startsWith('M.99') || RX_MAO_OBRA.test(desc)){ mo++; continue; }   // compras = só material
      const g = cod.split('.').slice(0,2).join('.');
      const it = {codigo:cod, grupo: grupos[g] ? `${g} ${grupos[g]}` : g, descricao:desc, unid:un, preco:numXls(r[3]), qtde:numXls(r[4]), total:numXls(r[5])};
      itens.push(it); total += it.total || 0;
    }
    if (!itens.length) throw new Error('Não achei itens na aba Insumos (códigos M.xx a partir da linha 24).');
    let nome = (nomePlan||file.name).replace(/^\s*residencial\s+/i,'').replace(/\s*-\s*R\d+\s*$/i,'').trim();
    if (nome === nome.toUpperCase() && nome.length > 3) nome = nome.charAt(0) + nome.slice(1).toLowerCase();   // DUALITE -> Dualite
    S.orcPend = {arquivo:file.name, nome_planilha:nomePlan, data, itens, total, mo, nome, file, origem:origem||null};
    render();
  } catch(e){ toast('Não foi possível ler a planilha: '+((e && e.message)||e)); }
}
async function confirmarOrc(nome){
  nome = String(nome||'').trim(); if (!nome){ toast('Dê um nome para a obra.'); return; }
  const pend = S.orcPend; if (!pend) return;
  S.orcImp = true; render();
  const {data:n, error} = await sb.rpc('orcamento_importar', {p_obra:{obra_id:idObraPorNome(nome), nome, nome_planilha:pend.nome_planilha, arquivo:pend.arquivo, data:pend.data, por_nome:quem().porNome,
    drive_id:(pend.origem && pend.origem.driveId) || null}, p_itens:pend.itens});
  S.orcImp = false;
  if (error){ toast(faltaTabela(error) ? 'Falta rodar o arquivo supabase/orcamento.sql no Supabase.' : 'Importação não concluída: '+error.message); render(); return; }
  S.orcPend = null; S.orcItens.delete(idObraPorNome(nome)); lerObras();   // o import cria ou atualiza a obra
  toast(`Orçamento de ${nome} importado: ${fmtQ(n)} itens de material.`);
  await driveGuardarOrc(idObraPorNome(nome), pend);   // do computador: guarda também no Drive (00 Orçamento da obra)
  await lerOrcamentos();
}

/* ---------- NOVA COTAÇÃO: 1) obra  2) PDF do mapa do UAU  (ou, sem PDF, preencher na mão) ----------
   Estado só desta tela, fora do S. fase: 'escolher' | 'lendo' (lendo ou gravando) | 'aviso' (obra diferente) | 'erro' */
const NOVA = {obra:null, fase:'escolher', msg:'', arq:'', pend:null, manual:false, campos:{}};
function novaReset(){ NOVA.fase='escolher'; NOVA.msg=''; NOVA.arq=''; NOVA.pend=null; NOVA.origem=null; }
function formNova(){
  const orcs = obrasAtivas(), carregando = obrasCarregando(), precisaObra = orcs.length > 0;
  if (NOVA.obra && !orcs.some(o=>o.obra_id===NOVA.obra)) NOVA.obra = null;
  const ocupado = NOVA.fase==='lendo';
  const podePdf = !carregando && (!precisaObra || !!NOVA.obra) && !ocupado;
  const porQueNao = () => carregando ? 'Espere carregar as obras.' : ocupado ? 'Espere terminar de ler o mapa.' : 'Escolha a obra primeiro.';
  const inp = el('input',{type:'file', accept:'application/pdf,.pdf', hidden:true, onchange:e=>{ const fl=e.target.files[0]; e.target.value=''; if(fl) novaPorPdf(fl, fl.name); }});
  const escolherPdf = () => inp.click();
  const drive = linkDrive();

  const passo1 = el('div',{class:'passo'},
    el('div',{class:'passo-tit'}, el('span',{class:'n'},'1'), 'Escolha a obra'),
    carregando ? el('p',{class:'muted small'},'Carregando as obras…')
    : precisaObra ? el('div',{class:'obras', role:'group', 'aria-label':'Obra'}, orcs.map(o=>el('button',{type:'button', class:'obra-op', 'aria-pressed':String(NOVA.obra===o.obra_id), title:o.nome_planilha||o.nome,
        onclick:()=>{ NOVA.obra = o.obra_id; if (!ocupado) novaReset(); render(); }}, o.nome)))
    : el('p',{class:'muted small'},'Nenhuma obra cadastrada. Pode ir direto para o PDF.'));

  const passo2 = el('div',{class:'passo'+(podePdf?'':' bloq')},
    el('div',{class:'passo-tit'}, el('span',{class:'n'},'2'), 'Escolha o PDF do mapa de cotação do UAU'),
    el('div',{class:'solta-pdf'}, inp,
      el('button',{type:'button', class:'btn pri', disabled:!podePdf, onclick:escolherPdf}, driveLigado() && NOVA.obra ? 'Escolher do computador' : 'Escolher o PDF'),
      el('span',{class:'muted'}, 'ou arraste o PDF para cá'),
      !podePdf && !ocupado ? el('span',{class:'small muted'}, '· '+porQueNao()) : null),
    el('p',{class:'small muted', style:'margin:0'},
      drive ? [el('a',{class:'link', href:drive, target:'_blank', rel:'noopener'},'Abrir o Drive de compras'), ' · '] : null,
      'Se o Drive estiver no computador, a pasta aparece como disco G:.'),
    el('p',{class:'small muted', style:'margin:0'}, 'Nº, data, comprador, material, empresa, obra e itens vêm do mapa. Não precisa digitar.'),
    podePdf || ocupado ? driveListaNova() : null);   // mapas da obra no Google Drive (js/drive.js)

  let estado = null;
  if (NOVA.fase==='lendo') estado = el('div',{class:'nova-estado', role:'status'}, el('span',{class:'gira', 'aria-hidden':'true'}), NOVA.msg || 'Lendo o mapa…', NOVA.arq ? el('span',{class:'small'}, NOVA.arq) : null);
  else if (NOVA.fase==='erro') estado = el('div',{class:'aviso', role:'alert'}, NOVA.msg);
  else if (NOVA.fase==='aviso' && NOVA.pend){
    const p = NOVA.pend, x = p.nomePdf, y = nomeObra(NOVA.obra);
    estado = el('div',{class:'aviso nova-aviso', role:'alert'},
      el('b',{}, `Este mapa é da obra ${x}, e você escolheu ${y}.`),
      el('span',{class:'small'}, `No PDF: ${[p.m.obra, p.m.empresa].filter(Boolean).join(' · ') || 'sem obra'} · cotação nº ${p.m.numero} · ${p.m.itens.length} itens. A cotação fica com a obra do mapa.`),
      el('div',{class:'barra'},
        el('button',{type:'button', class:'btn pri', onclick:()=>gravarDeMapa(p.m, p.nome, y)}, `Criar mesmo assim (obra ${x})`),
        el('button',{type:'button', class:'btn', onclick:()=>{ escolherPdf(); novaReset(); render(); }}, 'Escolher outro PDF')));
  }

  const sec = el('section',{class:'painel nova', 'aria-label':'Nova cotação'},
    el('h3',{},'Nova cotação'), passo1, passo2, estado,
    el('div',{}, el('button',{type:'button', class:'link small', 'aria-expanded':String(NOVA.manual), onclick:()=>{ NOVA.manual=!NOVA.manual; render(); }},
      NOVA.manual ? 'Fechar o preenchimento na mão' : 'Sem PDF? Preencher na mão')),
    NOVA.manual ? formManual() : null);
  // arrastar o PDF para qualquer parte do quadro
  const temArq = e => e.dataTransfer && [...(e.dataTransfer.types||[])].includes('Files');
  sec.addEventListener('dragover', e=>{ if (!temArq(e)) return; e.preventDefault(); sec.classList.add('solta'); });
  sec.addEventListener('dragleave', e=>{ if (!sec.contains(e.relatedTarget)) sec.classList.remove('solta'); });
  sec.addEventListener('drop', e=>{ if (!temArq(e)) return; e.preventDefault(); sec.classList.remove('solta');
    const fl = e.dataTransfer.files[0];
    if (!fl){ toast('Solte o PDF do mapa de cotação.'); return; }
    if (!podePdf){ toast(porQueNao()); return; }
    novaPorPdf(fl, fl.name); });
  return sec;
}
/* Formulário de digitar (sem PDF). Os valores ficam em NOVA.campos para não sumirem quando a tela redesenha. */
function formManual(){
  const cv = (id, def, extra) => Object.assign({id, value: id in NOVA.campos ? NOVA.campos[id] : def, oninput:e=>{ NOVA.campos[id]=e.target.value; }}, extra);
  return el('form',{class:'nova-manual', onsubmit:criar},
    el('div',{class:'form'},
      el('label',{},'Nº da cotação', el('input', cv('n-numero', String(proxNumero()), {inputmode:'numeric', required:true}))),
      el('label',{},'Data', el('input', cv('n-data', hoje(), {type:'date', required:true}))),
      el('label',{},'Comprador(a)', el('input', cv('n-comprador', (S.me&&S.me.nome)||'', {placeholder:'Quem fez a cotação'}))),
      el('label',{class:'largo'},'Material / assunto', el('input', cv('n-assunto', '', {placeholder:'Ex.: Hidrante - PPR vermelho', required:true}))),
      el('label',{},'Empresa', el('input', cv('n-empresa', '', {placeholder:'Ex.: SPE do empreendimento'}))),
      el('label',{},'Obra', el('input', cv('n-obra', '', {placeholder:'Ex.: Studio G8 - Obra (material)'}))),
    ),
    el('div',{class:'barra'}, el('span',{class:'muted small'},'Começa com 3 fornecedores em branco. Dá para colar os itens do Excel ou do UAU depois.'), el('span',{class:'esp'}),
      el('button',{class:'btn pri', type:'submit'},'Criar e lançar preços')));
}
async function criar(e){
  e.preventDefault();
  const v = id => document.getElementById(id).value.trim();
  const numero = parseInt(v('n-numero'),10);
  if (!numero){ toast('Informe o número da cotação.'); return; }
  const id = novoId('c');
  const forn = {}, precos = {};
  for (let i=1;i<=3;i++){ const fid=novoId('f')+i; forn[fid]={ordem:i, nome:'', codigo:'', contato:'', pagamento:'', entrega:'', frete:0}; precos[fid]={}; }
  const iid = novoId('i');
  const agora = new Date().toISOString();
  const doc = { numero, data:v('n-data'), comprador:v('n-comprador'), assunto:v('n-assunto'), empresa:v('n-empresa'), obra:v('n-obra'),
    observacoes:'', status:'cotando', itens:{[iid]:{ordem:1, insumo:'', descricao:'', unid:'UN', quant:1}}, fornecedores:forn, precos, escolha:{}, aprovacoes:{}, anexos:{},
    criadoPor:quem().por, criadoEm:agora, atualizadoEm:agora, historico:[Object.assign({em:agora, texto:'Criou a cotação'}, quem())] };
  const {error} = await sb.from('cotacoes').insert({id, doc});
  if (error){ toast(msgErro(error)); return; }
  S.docs.set(id, doc); NOVA.campos={}; NOVA.manual=false; novaReset();
  S.novaAberta=false; location.hash='cot-'+id; S.editando=true; agendar();
}

/* ---------- ORÇAMENTO PRÉVIO (etapa 0, antes das 8) ----------
   A obra (ou Compras) pede preço com antecedência, por exemplo 2 meses antes de comprar.
   Compras preenche fornecedores e preços no mesmo mapa da cotação. Sem aprovação e sem OC: os preços são só referência.
   status: previo (cotando) → previo_ok (pronto, esperando a data) ⇄ previo; previo_cancelado (com motivo, dá para reabrir).
   "Comprar agora" (previo ou previo_ok → cotando) leva ESTA MESMA cotação para a etapa 1: o banco (cotacao_etapa) guarda
   os preços do prévio como a revisão anterior de cada fornecedor (o mapa mostra "antes x") e deixa os campos vazios.
   doc.previo = {criadoEm, por, porNome, comprarEm, cancelamento?, convertidoEm?, convertidoPorNome?} */
const PREVIO_PERTO = 15;   // dias: destaca na lista quem está perto da data de comprar
const objPrevio = d => (d && d.previo && typeof d.previo==='object') ? d.previo : {};
/* "em 12 dias", "hoje", "atrasado 3 dias"; perto = 15 dias ou menos (ou já passou) */
function prazoPrevio(iso){
  const t = Date.parse(String(iso||'').slice(0,10)), h = Date.parse(hoje());
  if (!isFinite(t)) return null;
  const n = Math.round((t-h)/86400000);
  const txt = n<-1 ? `atrasado ${-n} dias` : n===-1 ? 'atrasado 1 dia' : n===0 ? 'hoje' : n===1 ? 'amanhã' : `em ${n} dias`;
  return {n, txt, perto: n<=PREVIO_PERTO};
}
/* dd/mm (e o ano, se não for este) */
const dataPrevio = iso => { const s = fmtData(iso); return !s ? '' : s.slice(6)===hoje().slice(0,4) ? s.slice(0,5) : s; };
const chipPrazo = pz => pz ? el('span',{class:'prazo'+(pz.n<0 ? ' atrasado' : pz.perto ? ' perto' : '')}, pz.txt) : null;

function tituloCot(d){
  if (ehPrevio(d)) return 'Orçamento prévio' + (d.numero ? ` · mapa nº ${d.numero}` : '');
  return d.numero ? `Cotação nº ${d.numero}` : 'Cotação (sem nº do UAU)';
}
/* na cotação que veio de um prévio: "Começou como orçamento prévio em dd/mm" */
function metaPrevio(d){
  const pv = objPrevio(d);
  if (ehPrevio(d) || !pv.criadoEm) return null;
  return el('span',{class:'veio-previo', title:[pv.porNome ? 'Pedido por '+pv.porNome : '', pv.comprarEm ? 'comprar em '+fmtData(pv.comprarEm) : '',
      pv.convertidoEm ? 'virou cotação em '+fmtDH(pv.convertidoEm)+(pv.convertidoPorNome ? ' por '+pv.convertidoPorNome : '') : ''].filter(Boolean).join(' · ')},
    'Começou como orçamento prévio em ', el('b',{}, dataPrevio(pv.criadoEm)));
}

/* ---- lista: aba "Orçamentos prévios" ---- */
function abasLista(nCot, previos){
  const ativos = previos.filter(([,d])=>stKey(d)!=='previo_cancelado');
  const perto = ativos.filter(([,d])=>{ const z = prazoPrevio(objPrevio(d).comprarEm); return z && z.perto; }).length;
  const atual = S.aba==='previos' ? 'previos' : 'cotacoes';
  const aba = (k, ...txt) => el('button',{class:'aba', role:'tab', 'aria-selected':String(atual===k), onclick:()=>{ S.aba=k; render(); }}, ...txt);
  return el('div',{class:'abas', role:'tablist', 'aria-label':'Cotações ou orçamentos prévios'},
    aba('cotacoes', `Cotações (${nCot})`),
    aba('previos', `Orçamentos prévios (${ativos.length})`,
      perto ? el('span',{class:'aba-alerta', title:`Comprar em ${PREVIO_PERTO} dias ou menos (ou a data já passou)`}, perto===1 ? '1 perto da data' : `${perto} perto da data`) : null));
}
const botaoNovoPrevio = () => { const aberto = PRV.aberto && S.aba==='previos';
  return el('button',{class:'btn'+(pode('montar') ? '' : ' pri'), title:'Pedir preço com antecedência (antes da hora de comprar)',
    onclick:()=>{ PRV.aberto = !aberto; S.aba = 'previos'; if (PRV.aberto){ S.novaAberta = false; if (!PRV.itens.length) prvReset(); } render(); }}, aberto ? 'Fechar o prévio' : '+ Orçamento prévio'); };
function viewPrevios(previos){
  const out = [];
  if (S.equipeAberta && pode('equipe')) out.push(painelEquipe());
  if (PRV.aberto && pode('previo')) out.push(formPrevio());
  if (S.erro) out.push(el('div',{class:'aviso'}, S.erro));
  const q = S.busca.trim().toLowerCase();
  const lista = previos.map(([id,d])=>({id, d, pv:objPrevio(d), pz:prazoPrevio(objPrevio(d).comprarEm), canc: stKey(d)==='previo_cancelado'}))
    .filter(x=>!q || [x.d.numero, x.d.obra, nomeObra(obraDoc(x.d)), x.d.assunto, x.pv.porNome,
      ...Object.values(x.d.itens||{}).map(i=>i && typeof i==='object' ? (i.descricao||'')+' '+(i.insumo||'') : '')].join(' ').toLowerCase().includes(q))
    .sort((a,b)=>(a.pv.comprarEm||'9999').localeCompare(b.pv.comprarEm||'9999') || String(b.pv.criadoEm||'').localeCompare(String(a.pv.criadoEm||'')));
  const ativos = lista.filter(x=>!x.canc), cancelados = lista.filter(x=>x.canc);
  const painel = el('section',{class:'painel previos'});
  painel.append(el('p',{class:'small muted', style:'margin:0 0 8px'},
    'A obra pede o preço antes da hora (por exemplo, 2 meses antes). Compras cota com os fornecedores. Aqui nada é aprovado nem comprado. ',
    'Na hora de comprar, "Comprar agora" leva o prévio para a etapa 1 da cotação. ',
    el('span',{class:'perto-leg'}, `Em destaque: comprar em ${PREVIO_PERTO} dias ou menos.`)));
  if (ehObra() && S.obraId) painel.append(el('p',{class:'small muted', style:'margin:0 0 8px'}, 'Mostrando só os da obra '+nomeObra(S.obraId)+'.'));
  const tabela = xs => {
    const tb = el('tbody');
    for (const {id, d, pv, pz, canc} of xs){
      const nIt = Object.values(d.itens||{}).filter(i=>i && typeof i==='object').length;
      const ir = () => { location.hash = 'cot-'+id; };
      tb.append(el('tr',{class: !canc && pz && pz.perto ? 'perto' : '', onclick:ir, tabindex:'0', onkeydown:e=>{ if (e.key==='Enter') ir(); }},
        el('td',{}, el('div',{style:'font-weight:500'}, nomeObra(obraDoc(d)) || d.obra || '—'), pv.porNome ? el('div',{class:'muted small'}, 'pedido por '+pv.porNome) : null),
        el('td',{}, el('div',{style:'font-weight:500'}, d.assunto || '—'), el('div',{class:'muted small'}, `${nIt} ${nIt===1?'item':'itens'}`+(d.numero ? ` · mapa nº ${d.numero}` : ''))),
        el('td',{class:'pv-quando'}, el('div',{style:'font-weight:600'}, pv.comprarEm ? fmtData(pv.comprarEm) : '—'), canc ? null : chipPrazo(pz)),
        el('td',{}, chipSituacao(d, null), canc && pv.cancelamento && pv.cancelamento.motivo ? el('div',{class:'muted small'}, pv.cancelamento.motivo) : null)));
    }
    return el('div',{class:'rolagem'}, el('table',{class:'lista previos-lista'},
      el('thead',{}, el('tr',{}, ['Obra','Material','Comprar em','Situação'].map(t=>el('th',{}, t)))), tb));
  };
  if (!ativos.length) painel.append(el('div',{class:'vazio'}, el('p',{}, previos.length && q ? 'Nenhum orçamento prévio com essa busca.'
    : S.loaded ? 'Nenhum orçamento prévio em andamento.' + (pode('previo') ? ' Clique em "+ Orçamento prévio" para pedir um.' : '') : 'Carregando…')));
  else painel.append(tabela(ativos));
  if (cancelados.length){
    painel.append(el('div',{style:'margin-top:10px'}, el('button',{class:'link small', 'aria-expanded':String(!!S.verCancelados), onclick:()=>{ S.verCancelados=!S.verCancelados; render(); }},
      S.verCancelados ? 'Esconder os cancelados' : `Ver os cancelados (${cancelados.length})`)));
    if (S.verCancelados) painel.append(tabela(cancelados));
  }
  out.push(painel);
  return out;
}

/* ---- formulário "Novo orçamento prévio": obra, comprar em, material, itens (na mão ou do PDF do mapa) e observação ---- */
const PRV = {aberto:false, obra:null, comprarEm:'', assunto:'', obs:'', itens:[], m:null, arq:'', fase:'', msg:''};
const linhaPrv = it => Object.assign({k:novoId('l'), descricao:'', unid:'UN', quant:''}, it||{});
function prvReset(){ Object.assign(PRV, {obra:null, comprarEm:'', assunto:'', obs:'', itens:[linhaPrv()], m:null, arq:'', fase:'', msg:''}); }
function inpPrv(k, v, set, extra){
  const i = el('input', Object.assign({class:'cell-in', type:'text', 'data-k':k, autocomplete:'off', oninput:e=>set(e.target.value)}, extra||{}));
  i.value = v==null ? '' : String(v);
  return i;
}
function formPrevio(){
  const fixa = ehObra() && S.obraId;   // engenheiro preso a uma obra: só a dele
  if (fixa) PRV.obra = S.obraId;
  const obras = obrasAtivas(), carregando = obrasCarregando();
  if (!fixa && PRV.obra && !obras.some(o=>o.obra_id===PRV.obra)) PRV.obra = null;
  const ocupado = PRV.fase==='lendo' || PRV.fase==='gravando';
  const passo = (n, tit, ...kids) => el('div',{class:'passo'}, el('div',{class:'passo-tit'}, el('span',{class:'n'}, String(n)), tit), ...kids);

  const p1 = passo(1, 'Obra', fixa ? el('p',{style:'margin:0'}, el('b',{}, nomeObra(S.obraId)))
    : carregando ? el('p',{class:'muted small'}, 'Carregando as obras…')
    : obras.length ? el('div',{class:'obras', role:'group', 'aria-label':'Obra'}, obras.map(o=>el('button',{type:'button', class:'obra-op', 'aria-pressed':String(PRV.obra===o.obra_id),
        onclick:()=>{ PRV.obra = o.obra_id; render(); }}, o.nome)))
    : el('p',{class:'muted small'}, 'Nenhuma obra cadastrada.'));

  const data = el('input',{type:'date', class:'cell-in pv-data-in', id:'pv-comprar', 'data-k':'pv-comprar', min:hoje(), 'aria-label':'Comprar em',
    oninput:e=>{ PRV.comprarEm = e.target.value; }, onchange:e=>{ PRV.comprarEm = e.target.value; render(); }});
  data.value = PRV.comprarEm;
  const pz = prazoPrevio(PRV.comprarEm);
  const p2 = passo(2, 'Quando a obra vai comprar?', el('div',{class:'barra'}, el('label',{class:'pv-data'}, 'Comprar em ', data), chipPrazo(pz)));

  const pdf = el('input',{type:'file', accept:'application/pdf,.pdf', hidden:true, onchange:e=>{ const f = e.target.files[0]; e.target.value=''; if (f) lerMapaPrevio(f); }});
  const tb = el('tbody', {}, PRV.itens.map((it, ix)=>el('tr',{},
    el('td',{class:'idx'}, ix+1),
    el('td',{class:'desc'}, inpPrv('pv-d-'+it.k, it.descricao, v=>{ it.descricao = v; }, {placeholder:'Ex.: Tubo PPR 75 mm', 'aria-label':'Descrição do item '+(ix+1)}),
      it.insumo ? el('div',{class:'small muted'}, it.insumo) : null),
    el('td',{style:'width:74px'}, inpPrv('pv-u-'+it.k, it.unid, v=>{ it.unid = v; }, {'aria-label':'Unidade do item '+(ix+1)})),
    el('td',{style:'width:96px'}, inpPrv('pv-q-'+it.k, it.quant, v=>{ it.quant = v; }, {class:'cell-in num', inputmode:'decimal', placeholder:'0', 'aria-label':'Quantidade do item '+(ix+1)})),
    el('td',{style:'width:30px'}, PRV.itens.length>1 ? el('button',{type:'button', class:'x', title:'Tirar este item', 'aria-label':'Tirar o item '+(ix+1), onclick:()=>{ PRV.itens.splice(ix,1); render(); }}, '×') : null))));
  const oidMapa = PRV.m ? obraDaCotacao({obra:PRV.m.obra, empresa:PRV.m.empresa}) : null;
  const p3 = passo(3, 'O que vai ser comprado',
    el('label',{class:'pv-mat'}, 'Material ', inpPrv('pv-assunto', PRV.assunto, v=>{ PRV.assunto = v; }, {placeholder:'Ex.: Tubos e conexões de PPR'})),
    el('div',{class:'rolar'}, el('table',{class:'pv-itens'},
      el('thead',{}, el('tr',{}, el('th',{},'#'), el('th',{},'Descrição'), el('th',{},'Un'), el('th',{class:'num'},'Qtd'), el('th',{}))), tb)),
    el('div',{class:'barra'},
      el('button',{type:'button', class:'btn mini', onclick:()=>{ const n = linhaPrv(); PRV.itens.push(n); render(); const i = document.querySelector('[data-k="pv-d-'+n.k+'"]'); if (i) i.focus(); }}, '+ Item'),
      pdf, el('button',{type:'button', class:'btn mini', disabled: ocupado ? true : null, onclick:()=>pdf.click()}, 'Ler os itens do PDF do mapa do UAU'),
      PRV.m ? el('span',{class:'small muted'}, `Itens do mapa nº ${PRV.m.numero} ("${PRV.arq}").`) : el('span',{class:'small muted'}, 'Não tem o mapa? Digite os itens.')),
    PRV.m && PRV.obra && oidMapa && oidMapa!==PRV.obra ? el('div',{class:'aviso small'}, `Este mapa parece ser da obra ${nomeObra(oidMapa)}. O prévio fica na obra ${nomeObra(PRV.obra)}.`) : null);

  const obs = el('textarea',{class:'cell-in', rows:'2', 'data-k':'pv-obs', style:'resize:vertical', placeholder:'Ex.: entregar no térreo; marca que a obra prefere', 'aria-label':'Observação',
    oninput:e=>{ PRV.obs = e.target.value; }});
  obs.value = PRV.obs;
  const p4 = passo(4, 'Observação (opcional)', obs);

  let estado = null;
  if (PRV.fase==='lendo' || PRV.fase==='gravando') estado = el('div',{class:'nova-estado', role:'status'}, el('span',{class:'gira', 'aria-hidden':'true'}), PRV.msg || 'Aguarde…');
  else if (PRV.fase==='erro') estado = el('div',{class:'aviso', role:'alert'}, PRV.msg);
  return el('section',{class:'painel nova previo-novo', 'aria-label':'Novo orçamento prévio'},
    el('h3',{}, 'Novo orçamento prévio'),
    el('p',{class:'small muted', style:'margin:0'}, ehObra()
      ? 'Peça o preço com antecedência. Compras cota com os fornecedores e você acompanha por aqui. Nada é comprado agora.'
      : 'Preço pedido com antecedência. Depois de criar, preencha fornecedores e preços no mapa. Nada é aprovado nem comprado agora.'),
    p1, p2, p3, p4, estado,
    el('div',{class:'barra'}, el('span',{class:'esp'}),
      el('button',{type:'button', class:'btn', onclick:()=>{ PRV.aberto = false; render(); }}, 'Fechar'),
      el('button',{type:'button', class:'btn pri', disabled: ocupado ? true : null, onclick:criarPrevio}, ehObra() ? 'Pedir orçamento prévio' : 'Criar orçamento prévio')));
}
/* lê o PDF do mapa do UAU (mesma leitura da Nova cotação) e põe os itens no formulário */
async function lerMapaPrevio(file){
  if (!/pdf/i.test(file.type||'') && !/\.pdf$/i.test(file.name||'')){ PRV.fase='erro'; PRV.msg=`"${file.name}" não é PDF.`; render(); return; }
  PRV.fase='lendo'; PRV.msg='Lendo o mapa…'; render();
  try {
    const m = montarMapaUAU(await textoPaginas(await abrirPdf(await file.arrayBuffer())));
    if (!m || !m.itens || !m.itens.length){ PRV.fase='erro'; PRV.msg=`"${file.name}" não é um mapa de cotação do UAU: não achei os itens. Digite os itens na mão.`; render(); return; }
    PRV.m = m; PRV.arq = file.name;
    PRV.itens = m.itens.map(it=>linhaPrv(Object.assign({}, it, {quant: fmtQ(Number(it.quant)||0)})));
    if (!PRV.assunto.trim()) PRV.assunto = assuntoDosItens(m.itens);
    PRV.fase=''; PRV.msg=''; render();
    toast(`${m.itens.length} itens lidos do mapa nº ${m.numero}. Confira e complete.`);
  } catch(e){ PRV.fase='erro'; PRV.msg=`Não foi possível abrir "${file.name}": ${e.message||e}.`; render(); }
}
async function criarPrevio(){
  if (!pode('previo')){ toast(SEM_ACESSO); return; }
  const fixa = ehObra() && S.obraId;
  const oid = fixa ? S.obraId : PRV.obra;
  if (!oid && (ehObra() || obrasAtivas().length)){ toast('Escolha a obra.'); return; }
  if (!PRV.comprarEm || !isFinite(Date.parse(PRV.comprarEm))){ toast('Informe quando a obra vai comprar (comprar em).'); const i = document.getElementById('pv-comprar'); if (i) i.focus(); return; }
  if (PRV.comprarEm < hoje()){ toast('A data de comprar já passou. Escolha uma data a partir de hoje.'); return; }
  const linhas = PRV.itens.filter(it=>String(it.descricao||'').trim() || String(it.quant||'').trim());
  if (!linhas.length){ toast('Lance pelo menos um item.'); return; }
  const itens = {};
  for (const [ix, it] of linhas.entries()){
    const desc = String(it.descricao||'').trim(), q = parseNum(String(it.quant||''));
    if (!desc){ toast(`Falta a descrição do item ${ix+1}.`); return; }
    if (q==null || Number.isNaN(q) || !(q>0)){ toast(`Falta a quantidade de "${desc}".`); return; }
    const {k, ...resto} = it;
    itens[novoId('i')+ix] = Object.assign({}, resto, {ordem:ix+1, insumo:resto.insumo||'', descricao:desc, unid:String(resto.unid||'UN').trim().toUpperCase()||'UN', quant:q});
  }
  const m = PRV.m;
  if (m && m.numero && abrirSeJaExiste(m.numero)){ PRV.aberto = false; return; }
  PRV.fase='gravando'; PRV.msg='Gravando…'; render();
  const id = novoId('c'), agora = new Date().toISOString();
  const forn = {}, precos = {};
  for (let i=1;i<=3;i++){ const fid=novoId('f')+i; forn[fid]={ordem:i, nome:'', codigo:'', contato:'', pagamento:'', entrega:'', frete:0}; precos[fid]={}; }
  const n = Object.keys(itens).length;
  const doc = { numero: m && m.numero ? m.numero : null, data: hoje(), comprador: ehObra() ? '' : ((S.me&&S.me.nome)||''),
    assunto: PRV.assunto.trim() || assuntoDosItens(Object.values(itens)), empresa: (m && m.empresa) || '', obra: (m && m.obra) || (oid ? nomeObra(oid) : ''),
    observacoes: PRV.obs.trim(), status:'previo', itens, fornecedores:forn, precos, escolha:{}, aprovacoes:{}, anexos:{},
    previo: Object.assign({criadoEm:agora, comprarEm:PRV.comprarEm}, quem()),
    criadoPor:quem().por, criadoEm:agora, atualizadoEm:agora,
    historico:[Object.assign({em:agora, texto:`Pediu orçamento prévio (comprar em ${fmtData(PRV.comprarEm)}, ${n} ${n===1?'item':'itens'})`+(m ? ` · itens do mapa nº ${m.numero} (${PRV.arq})` : '')}, quem())] };
  if (oid) doc.obraId = oid;   // a obra do prévio (o banco confere: engenheiro só da obra dele)
  const {error} = await sb.from('cotacoes').insert({id, doc});
  if (error){
    PRV.fase='erro';
    PRV.msg = (error.code==='42501' || /row-level security/i.test(error.message||'')) && ehObra()
      ? 'Não foi possível pedir o orçamento prévio: o seu acesso não deixa criar para esta obra (ou falta rodar o arquivo supabase/previo.sql no Supabase).'
      : msgErro(error);
    render(); return;
  }
  S.docs.set(id, doc); prvReset(); PRV.aberto = false; S.aba = 'previos';
  location.hash = 'cot-'+id;
  toast(ehObra() ? 'Orçamento prévio pedido. Compras vai cotar e você acompanha por aqui.' : 'Orçamento prévio criado. Agora preencha os fornecedores e os preços.');
}

/* ---- detalhe: etapa 0 antes das 8, faixa "ORÇAMENTO PRÉVIO", botões ---- */
function barraPrevio(d){
  const k = stKey(d), st = STATUS[k];
  const sub = k==='previo' ? 'cotando' : k==='previo_ok' ? 'pronto' : 'cancelado';
  const zero = el('div',{class:'proc proc-previo'+(k==='previo_cancelado' ? '' : ' agora')},
    el('div',{class:'proc-tit'}, 'Etapa 0 · Orçamento prévio'),
    el('ol',{class:'etapas'}, el('li',{class: k==='previo_ok' ? 'feita' : 'atual'},
      el('span',{class:'n'}, k==='previo_ok' ? '✓' : '0'), el('span',{}, 'Prévio', el('span',{class:'small'}, ' · '+sub)))));
  let n = 0;
  const cinza = PROCESSOS.map((pr, gi)=>el('div',{class:'proc cinza', 'aria-disabled':'true', title:'Começa em "Comprar agora"'},
    el('div',{class:'proc-tit'}, `Processo ${gi+1} · ${pr.nome}`),
    el('ol',{class:'etapas'}, pr.etapas.map(t=>{ n++; return el('li',{}, el('span',{class:'n'}, String(n)), el('span',{}, t)); }))));
  const vez = k==='previo' && (ehCompras() || ehDev());
  return el('section',{class:'andamento', 'aria-label':'Andamento: orçamento prévio'},
    el('div',{class:'procs'}, zero, cinza),
    el('p',{class:'agora'+(vez ? ' sua-vez' : '')}, el('b',{}, vez ? 'Sua vez: ' : 'Agora: '), st.agora,
      k!=='previo_cancelado' ? el('span',{class:'muted'}, ' As etapas 1 a 8 começam quando Compras clicar em "Comprar agora".') : null));
}
function acoesPrevio(id, d, M, edit){
  if (!pode('montar')) return [];
  const k = stKey(d), b = [];
  const abre = tipo => ()=>{ const ja = S.previoAcao && S.previoAcao.id===id && S.previoAcao.tipo===tipo;
    S.previoAcao = ja ? null : {id, tipo, txt:''}; render();
    if (!ja) setTimeout(()=>{ const s = document.getElementById(tipo==='cancelar' ? 'pv-motivo' : 'pv-comprar-agora'); if (s){ s.scrollIntoView({block:'nearest'}); s.focus(); } }); };
  if (k==='previo'){
    b.push(el('button',{class:'btn', onclick:()=>{ S.editando=!S.editando; S.colarAberto=false; render(); }}, edit ? 'Concluir edição' : 'Editar preços e itens'));
    b.push(el('button',{class:'btn ok', title:'Os preços estão prontos. Fica esperando a data de comprar.', onclick:()=>previoPronto(id, d, M)}, 'Prévio pronto'));
  }
  if (k==='previo_ok') b.push(el('button',{class:'btn', title:'Volta para "Prévio: cotando" para mudar preços', onclick:()=>mudarEtapa(id, 'previo', 'Voltou a cotar o orçamento prévio')}, 'Voltar a cotar'));
  if (k==='previo' || k==='previo_ok'){
    b.push(el('button',{class:'btn perigo', onclick:abre('cancelar')}, 'Cancelar prévio'));
    b.push(el('button',{class:'btn pri', title:'Leva esta cotação para a etapa 1 e segue o caminho normal', onclick:abre('comprar')}, 'Comprar agora'));
  }
  if (k==='previo_cancelado') b.push(el('button',{class:'btn', onclick:()=>mudarEtapa(id, 'previo', 'Reabriu o orçamento prévio')}, 'Reabrir prévio'));
  return b;
}
function previoPronto(id, d, M){
  const nF = M.forns.filter(f=>M.porForn[f.id].cot>0).length;
  if (!nF){ toast('Lance o preço de pelo menos um fornecedor antes.'); return; }
  S.editando = false;
  mudarEtapa(id, 'previo_ok', `Prévio pronto: preços de ${nF} ${nF===1?'fornecedor':'fornecedores'}`);
}
function comprarAgora(id, d){
  const pv = objPrevio(d);
  S.previoAcao = null; S.editando = false;
  const txt = `Veio do orçamento prévio de ${dataPrevio(pv.criadoEm) || '—'}` + (pv.comprarEm ? ` (comprar em ${fmtData(pv.comprarEm)})` : '') + '. Começou a cotação de verdade, na etapa 1.';
  return mudarEtapa(id, 'cotando', txt).then(()=>{
    const n = S.docs.get(id);
    if (n && stKey(n)==='cotando') toast('Agora é uma cotação normal, na etapa 1. Lance os preços de agora: o preço do prévio aparece como "antes".');
  });
}
/* faixa do prévio + caixa de cancelar ou de comprar agora */
function avisosPrevio(id, d, M){
  const k = stKey(d), pv = objPrevio(d), pz = prazoPrevio(pv.comprarEm), ativo = k!=='previo_cancelado';
  const cn = pv.cancelamento && typeof pv.cancelamento==='object' ? pv.cancelamento : null;
  const txt = k==='previo' ? 'Compras está pedindo preço aos fornecedores. Os preços são só referência: nada é aprovado nem comprado agora.'
    : k==='previo_ok' ? 'Preços prontos. Na hora de comprar, Compras clica em "Comprar agora" e esta mesma cotação segue para a etapa 1.'
    : 'Este orçamento prévio foi cancelado' + (cn ? ` por ${cn.porNome||'alguém da equipe'} em ${fmtDH(cn.em)}` : '') + '.';
  const out = [el('section',{class:'previo-faixa'+(ativo && pz && pz.perto ? ' perto' : '')+(ativo ? '' : ' cancelado'), role:'note', 'aria-label':'Orçamento prévio'},
    el('div',{class:'pf-tit'}, el('span',{}, 'ORÇAMENTO PRÉVIO · comprar em ', el('b',{}, pv.comprarEm ? dataPrevio(pv.comprarEm) : '—')), ativo ? chipPrazo(pz) : null),
    el('div',{class:'small'}, (pv.porNome ? 'Pedido por '+pv.porNome : 'Pedido') + (pv.criadoEm ? ' em '+fmtData(pv.criadoEm) : '') + '. ' + txt),
    cn && cn.motivo ? el('div',{class:'small'}, el('b',{}, 'Motivo: '), el('span',{style:'white-space:pre-wrap'}, cn.motivo)) : null,
    ativo && pode('montar') ? el('label',{class:'small pf-data'}, 'Mudar a data de comprar: ',
      campoTxt(pv.comprarEm||'', v=>{ if (!v){ toast('A data de comprar não pode ficar vazia.'); render(); return; } salvar(id, {previo:{comprarEm:v}}, `Mudou a data de comprar para ${fmtData(v)}`); },
        {k:'pv-data-'+id, type:'date', ph:'Comprar em'})) : null)];
  const A = S.previoAcao && S.previoAcao.id===id && ativo && pode('montar') ? S.previoAcao : null;
  if (A && A.tipo==='cancelar'){
    const t = el('textarea',{id:'pv-motivo', class:'cell-in', rows:'2', 'data-k':'pv-motivo', style:'resize:vertical', placeholder:'Ex.: a obra mudou o projeto', 'aria-label':'Motivo do cancelamento',
      oninput:e=>{ A.txt = e.target.value; }});
    t.value = A.txt || '';
    out.push(el('section',{class:'painel devolver'},
      el('h3',{}, 'Cancelar o orçamento prévio'),
      el('p',{class:'small muted', style:'margin:0 0 8px'}, 'Ele sai da lista de orçamentos prévios, mas fica guardado e dá para reabrir. Escreva o motivo.'),
      t,
      el('div',{class:'barra', style:'margin-top:8px'},
        el('button',{class:'btn perigo', onclick:()=>{ const m = t.value.trim(); if (!m){ toast('Escreva o motivo.'); t.focus(); return; }
          S.previoAcao = null; S.editando = false; mudarEtapa(id, 'previo_cancelado', 'Cancelou o orçamento prévio: '+m, {motivo:m}); }}, 'Cancelar o prévio'),
        el('button',{class:'btn', onclick:()=>{ S.previoAcao = null; render(); }}, 'Voltar'))));
  }
  if (A && A.tipo==='comprar'){
    const temPreco = M.forns.some(f=>M.porForn[f.id].cot>0);
    out.push(el('section',{class:'painel previo-comprar', id:'pv-comprar-agora', tabindex:'-1'},
      el('h3',{}, 'Comprar agora'),
      el('ul',{class:'notas small'},
        el('li',{}, 'Esta mesma cotação vai para a etapa 1 (Montando a cotação) e segue o caminho normal: aprovação, ordem de compra, pedido e chegada.'),
        temPreco ? el('li',{}, 'Os preços do prévio ficam guardados em cada fornecedor e aparecem como "antes" no mapa. Os campos de preço ficam vazios para lançar o preço de agora.') : null,
        el('li',{}, 'O histórico, os itens e os fornecedores continuam.'),
        !d.numero ? el('li',{}, 'Quando o mapa do UAU chegar, use "Recarregar mapa de cotação" para trazer o nº e os itens do UAU.') : null),
      el('div',{class:'barra', style:'margin-top:8px'}, el('span',{class:'esp'}),
        el('button',{class:'btn', onclick:()=>{ S.previoAcao = null; render(); }}, 'Voltar'),
        el('button',{class:'btn pri', onclick:()=>comprarAgora(id, d)}, 'Sim, comprar agora'))));
  }
  return out;
}
/* a obra que pediu vê os itens (sem preço nem fornecedor) */
function painelItensPrevio(d, M){
  const tb = el('tbody', {}, M.itens.map((it, ix)=>el('tr',{},
    el('td',{class:'idx'}, ix+1), el('td',{}, it.insumo||''), el('td',{class:'desc'}, it.descricao||'—'),
    el('td',{style:'text-align:center'}, it.unid||''), el('td',{class:'num'}, fmtQ(it.quant)))));
  return el('section',{class:'painel'},
    el('h3',{}, 'Itens pedidos'),
    el('p',{class:'small muted', style:'margin:4px 0 8px'}, 'Compras pede o preço aos fornecedores. Quando chegar a hora de comprar, a cotação segue o caminho normal e você acompanha a chegada por aqui.'),
    el('div',{class:'rolar'}, el('table',{class:'pv-itens'},
      el('thead',{}, el('tr',{}, el('th',{},'#'), el('th',{},'Insumo'), el('th',{},'Descrição'), el('th',{style:'text-align:center'},'Un'), el('th',{class:'num'},'Qtd'))), tb)));
}
window.addEventListener('hashchange', ()=>{ if (S.previoAcao){ S.previoAcao = null; agendar(); } });
prvReset();

/* ---------- EQUIPE E OBRAS (só dev): obras cadastradas e quem tem qual papel ----------
   O login (usuário e senha) continua sendo criado no painel do Supabase; aqui só se dá o papel.
   Tudo grava por funções do banco que conferem papel = dev (equipe.sql e obras.sql). */
const ADM = {obra:'', nova:{usuario:'', nome:'', cargo:'', papel:'obra', obra:''}};
async function lerEquipe(){
  try {
    const {data, error} = await sb.from('equipe').select('user_id, usuario, nome, cargo, papel, obra_id').order('nome');
    if (error) throw error;
    S.equipe = data || [];
  } catch(e){ S.equipe = {erro: (e && e.message) || String(e)}; }
  await lerCheki();
  agendar();
}
async function rpcDev(fn, args, okMsg){
  const {error} = await sb.rpc(fn, args);
  if (error){ toast(/schema cache|PGRST202/i.test(error.message||'') ? 'Falta rodar o equipe.sql e o obras.sql novos no Supabase.' : msgErro(error)); return false; }
  if (okMsg) toast(okMsg);
  await Promise.all([lerEquipe(), lerObras()]);
  return true;
}
function selPapel(valor, onchange, k){
  const s = el('select',{class:'cell-in', 'data-k':k, 'aria-label':'Papel', onchange});
  for (const [v,t] of Object.entries(PAPEL_NOME)){ const o = el('option',{value:v}, t); if (v===valor) o.selected = true; s.append(o); }
  return s;
}
function selObra(valor, onchange, k, desligado){
  const s = el('select',{class:'cell-in', 'data-k':k, 'aria-label':'Obra', onchange, disabled: desligado ? true : null});
  s.append(el('option',{value:''}, 'Todas as obras'));
  for (const o of todasObras()){ if (o.ativa===false && o.obra_id!==valor) continue;
    const op = el('option',{value:o.obra_id}, o.nome + (o.ativa===false ? ' (desativada)' : '')); if (o.obra_id===valor) op.selected = true; s.append(op); }
  return s;
}
function painelEquipe(){
  const p = el('section',{class:'painel equipe-adm', 'aria-label':'Equipe e obras'},
    el('h3',{},'Equipe e obras'),
    el('p',{class:'small muted', style:'margin:0'}, 'Só o desenvolvedor vê esta tela. Quem entra pelo Cheki ganha o papel pelas regras de "Acesso pelo Cheki", mais abaixo. O login antigo (usuário e senha) é criado no painel do Supabase: Authentication → Users → Add user, com o e-mail usuario@'+DOMINIO_USUARIO+'. Depois, dê o acesso aqui.'));

  // (a) obras
  const bo = el('div',{class:'adm-bloco'}, el('h4',{},'Obras'));
  if (S.obras && S.obras.erro==='falta-tabela') bo.append(el('div',{class:'aviso'}, 'Falta rodar o arquivo supabase/obras.sql no Supabase.'));
  else if (S.obras && S.obras.erro) bo.append(el('div',{class:'aviso'}, 'Não foi possível ler as obras: '+S.obras.erro));
  else if (!Array.isArray(S.obras)) bo.append(el('p',{class:'muted small'}, 'Carregando…'));
  else {
    bo.append(el('div',{class:'rolagem'}, el('table',{class:'lista adm'},
      el('thead',{}, el('tr',{}, ['Obra','Código','Pasta no Drive','Orçamento','Situação',''].map(t=>el('th',{}, t)))),
      el('tbody',{}, todasObras().map(o=>el('tr',{class:o.ativa===false?'desativada':''},
        el('td',{}, el('b',{}, o.nome)), el('td',{class:'muted small'}, o.obra_id),
        el('td',{}, driveCampoCodigo(o)),   // P15 (js/drive.js)
        el('td',{class:'small'}, listaOrcs().some(x=>x.obra_id===o.obra_id) ? 'importado' : el('span',{class:'muted'}, 'sem orçamento')),
        el('td',{}, o.ativa===false ? el('span',{class:'chip st-pedido'}, 'Desativada') : el('span',{class:'chip st-aprovada'}, 'Ativa')),
        el('td',{style:'text-align:right'}, el('button',{class:'btn mini', onclick:()=>rpcDev('obra_salvar', {p_obra_id:o.obra_id, p_nome:o.nome, p_ativa:o.ativa===false},
          o.ativa===false ? `Obra reativada: ${o.nome}.` : `Obra desativada: ${o.nome}. Ela some da Nova cotação; as cotações dela continuam.`)}, o.ativa===false ? 'Reativar' : 'Desativar'))))))));
    const nome = el('input',{class:'busca', 'data-k':'adm-obra', placeholder:'Nome da obra nova (ex.: Residencial Exemplo)', value:ADM.obra, oninput:e=>{ ADM.obra = e.target.value; agendar(); }});
    const id = ADM.obra.trim() ? slugObra(ADM.obra.replace(/^\s*residencial\s+/i,'')) : '';
    const existe = id && todasObras().find(o=>o.obra_id===id);
    bo.append(el('div',{class:'barra'}, nome,
      el('button',{class:'btn pri', disabled: !id || existe ? true : null, onclick:async()=>{ const n = ADM.obra.trim().replace(/^\s*residencial\s+/i,'');
        if (await rpcDev('obra_salvar', {p_obra_id:id, p_nome:n, p_ativa:true}, `Obra cadastrada: ${n}.`)){ ADM.obra=''; render(); } }}, 'Adicionar obra'),
      id ? el('span',{class:'small muted'}, existe ? `Já existe: ${existe.nome}` : `código: ${id}`) : null));
  }

  // (b) equipe
  const be = el('div',{class:'adm-bloco'}, el('h4',{},'Equipe'));
  if (S.equipe===undefined) be.append(el('p',{class:'muted small'}, 'Carregando…'));
  else if (S.equipe && S.equipe.erro) be.append(el('div',{class:'aviso'}, 'Não foi possível ler a equipe: '+S.equipe.erro));
  else {
    const mudar = (r, campo, v) => {
      const novo = Object.assign({nome:r.nome, cargo:r.cargo, papel:r.papel, obra_id:r.obra_id}, {[campo]:v});
      if (novo.papel!=='obra') novo.obra_id = null;
      // quem entra pelo Cheki: papel ou obra mudados aqui ficam fixos (senão o próximo login refaria pela regra)
      const lig = S.cheki && S.cheki.lig ? S.cheki.lig.get(r.user_id) : null;
      const fixar = lig && lig.cheki_email && !lig.cheki_fixo && (campo==='papel' || campo==='obra_id');
      rpcDev('equipe_mudar', {p_user_id:r.user_id, p_nome:novo.nome, p_cargo:novo.cargo, p_papel:novo.papel, p_obra:novo.obra_id || null}, `${novo.nome}: gravado.`+(fixar ? ' O papel ficou fixo (o Cheki não muda mais).' : ''))
        .then(ok=>{ if (ok && fixar) rpcCheki('cheki_fixar', {p_user_id:r.user_id, p_fixo:true}); });
    };
    be.append(el('div',{class:'rolagem'}, el('table',{class:'lista adm'},
      el('thead',{}, el('tr',{}, ['Usuário','Nome','Cargo','Papel','Obra',''].map(t=>el('th',{}, t)))),
      el('tbody',{}, S.equipe.map(r=>{ const eu = S.me && r.user_id===S.me.id;
        return el('tr',{},
          el('td',{class:'small'}, r.usuario || el('span',{class:'muted'}, 'entra com e-mail'), eu ? el('span',{class:'muted'}, ' (você)') : null),
          el('td',{}, campoTxt(r.nome||'', v=>{ if (v) mudar(r,'nome',v); else toast('O nome não pode ficar vazio.'); }, {k:'eq-n-'+r.user_id, ph:'Nome'})),
          el('td',{}, campoTxt(r.cargo||'', v=>mudar(r,'cargo',v), {k:'eq-c-'+r.user_id, ph:'Cargo'})),
          el('td',{}, eu ? el('b',{}, PAPEL_NOME[r.papel]||r.papel) : selPapel(r.papel, e=>mudar(r,'papel',e.target.value), 'eq-p-'+r.user_id)),
          el('td',{}, selObra(r.obra_id||'', e=>mudar(r,'obra_id',e.target.value), 'eq-o-'+r.user_id, r.papel!=='obra')),
          el('td',{style:'text-align:right'}, eu ? null : el('button',{class:'x', title:'Tirar o acesso (o login continua existindo, só fica sem papel)', 'aria-label':'Tirar o acesso de '+(r.nome||''),
            onclick:async()=>{ if (await perguntar({titulo:`Tirar o acesso de ${r.nome}?`, texto:'A pessoa continua com o login, mas só vai poder olhar.', sim:'Tirar o acesso', perigo:true})) rpcDev('equipe_tirar', {p_user_id:r.user_id}, `${r.nome} ficou sem acesso.`); }}, '×')));
      })))));
    const N = ADM.nova;
    const cx = (campo, ph, extra) => el('input', Object.assign({class:'cell-in', 'data-k':'adm-'+campo, placeholder:ph, 'aria-label':ph, value:N[campo], oninput:e=>{ N[campo]=e.target.value; }}, extra||{}));
    be.append(el('div',{class:'adm-novo'},
      el('b',{}, 'Dar acesso a um login'),
      el('div',{class:'adm-campos'},
        cx('usuario', 'Usuário (ex.: maria)', {autocapitalize:'none', spellcheck:'false'}), cx('nome', 'Nome'), cx('cargo', 'Cargo (ex.: Engenheiro)'),
        selPapel(N.papel, e=>{ N.papel = e.target.value; if (N.papel!=='obra') N.obra=''; render(); }, 'adm-papel'),
        selObra(N.obra, e=>{ N.obra = e.target.value; }, 'adm-obra-sel', N.papel!=='obra'),
        el('button',{class:'btn pri', onclick:async()=>{
          if (!N.usuario.trim() || !N.nome.trim()){ toast('Preencha o usuário e o nome.'); return; }
          const ok = await rpcDev('equipe_dar_acesso', {p_usuario:N.usuario.includes('@') ? N.usuario.trim().toLowerCase() : normUsuario(N.usuario), p_nome:N.nome.trim(), p_cargo:N.cargo.trim(),
            p_papel:N.papel, p_obra: N.papel==='obra' ? (N.obra||null) : null}, `Acesso dado a ${N.nome.trim()}.`);
          if (ok){ ADM.nova = {usuario:'', nome:'', cargo:'', papel:'obra', obra:''}; render(); } }}, 'Dar acesso')),
      el('p',{class:'small muted', style:'margin:0'}, 'O usuário tem de existir no Supabase (e-mail usuario@'+DOMINIO_USUARIO+'). Se a pessoa já tiver acesso, os dados dela são trocados pelos novos.')));
  }
  p.append(bo, be, blocoCheki(), driveBlocoDev());   // Drive: estado e cópia dos arquivos antigos (js/drive.js)
  return p;
}

/* ---------- ACESSO PELO CHEKI (só dev): regras cargo/permissão/setor → papel, obras ↔ empreendimentos,
   quem já entrou e ligação dos logins antigos. Tudo grava por funções do cheki.sql (conferem papel = dev). ---------- */
const CK = {nova:{tipo:'cargo', valor:'', papel:'compras', obra:'', prioridade:'100'}, ligar:{user:'', email:''}};
const TIPO_CHEKI = {cargo:'Cargo', permissao:'Permissão', setor:'Setor', grupo:'Grupo de acesso', email:'E-mail (uma pessoa)'};
const PAPEL_CHEKI = Object.fromEntries(Object.entries(PAPEL_NOME).filter(([k])=>k!=='dev'));
const MOTIVO_CHEKI = {
  regra:'pela regra', fixo:'papel fixo (escolhido por você)',
  sem_regra:'nenhuma regra serve para o cargo, o setor ou as permissões dele',
  sem_obra:'a obra dele no Cheki não está ligada a nenhuma obra daqui',
  varias_obras:'tem mais de uma obra no Cheki: crie uma regra por e-mail com a obra',
  obra_desconhecida:'o Cheki não mostrou as obras dele: crie uma regra por e-mail com a obra',
  bloqueado:'bloqueado por você', inativo:'desativado no Cheki', outra_empresa:'é de outra empresa no Cheki'};
async function lerCheki(){
  try {
    const [a, b, c, d] = await Promise.all([
      sb.from('cheki_papeis').select('id, tipo, valor, papel, todas_obras, obra_id, prioridade, ativo').order('prioridade').order('id'),
      sb.from('cheki_acessos').select('email, nome, user_id, resultado, motivo, papel, obra_id, cargos, setor, grupo, obras_cheki, entradas, ultimo_em').order('ultimo_em', {ascending:false}),
      sb.from('equipe').select('user_id, cheki_email, cheki_fixo, bloqueado, valido_ate'),
      sb.from('obras').select('obra_id, cheki_enterprise_id')]);
    for (const x of [a, b, c, d]) if (x.error) throw x.error;
    S.cheki = {regras:a.data||[], acessos:b.data||[], lig:new Map((c.data||[]).map(r=>[r.user_id, r])),
      obras:new Map((d.data||[]).map(o=>[o.obra_id, o.cheki_enterprise_id||'']))};
  } catch(e){
    const m = (e && (e.message||e.code)) || String(e);
    S.cheki = {erro: /cheki|schema cache|does not exist|PGRST20|42P01|42703/i.test(m) ? 'falta-sql' : m};
  }
  agendar();
}
async function rpcCheki(fn, args, okMsg){
  const {error} = await sb.rpc(fn, args);
  if (error){ toast(/schema cache|PGRST202/i.test(error.message||'') ? 'Falta rodar o arquivo supabase/cheki.sql no Supabase.' : msgErro(error)); await lerCheki(); return false; }
  if (okMsg) toast(okMsg);
  await Promise.all([lerEquipe(), lerObras()]);
  return true;
}
function selOpcoes(opcoes, valor, onchange, k, rotulo, desligado){
  const s = el('select',{class:'cell-in', 'data-k':k, 'aria-label':rotulo, onchange, disabled: desligado ? true : null});
  for (const [v,t] of Object.entries(opcoes)){ const o = el('option',{value:v}, t); if (v===valor) o.selected = true; s.append(o); }
  return s;
}
/* obra da regra (só papel obra): pela obra do Cheki, todas, ou uma obra escolhida */
function opcoesObraRegra(){
  const o = {'':'Pela obra do Cheki', '*':'Todas as obras'};
  for (const x of todasObras()) if (x.ativa!==false) o[x.obra_id] = x.nome;
  return o;
}
const obraDaRegra = r => r.papel!=='obra' ? '' : r.obra_id ? r.obra_id : r.todas_obras ? '*' : '';
function salvarRegra(r, mud){
  const n = Object.assign({tipo:r.tipo, valor:r.valor, papel:r.papel, obra:obraDaRegra(r), prioridade:r.prioridade, ativo:r.ativo}, mud);
  return rpcCheki('cheki_regra_salvar', {p_id:r.id||null, p_tipo:n.tipo, p_valor:n.valor, p_papel:n.papel,
    p_todas_obras: n.papel==='obra' && n.obra==='*', p_prioridade: parseInt(n.prioridade,10) || 100, p_ativo: n.ativo!==false,
    p_obra_id: n.papel==='obra' && n.obra && n.obra!=='*' ? n.obra : null}, r.id ? 'Regra gravada.' : 'Regra criada.');
}
function blocoCheki(){
  const b = el('div',{class:'adm-bloco', id:'adm-cheki'}, el('h4',{},'Acesso pelo Cheki'),
    el('p',{class:'small muted', style:'margin:0'}, 'Quem entra com o e-mail e a senha do Cheki recebe o papel por estas regras. Quem não cai em regra nenhuma não entra (nem para olhar). '+
      'O acesso vale até a meia-noite; no outro dia a pessoa entra de novo e o papel é conferido de novo.'));
  if (S.cheki===undefined){ b.append(el('p',{class:'muted small'}, 'Carregando…')); return b; }
  if (S.cheki.erro==='falta-sql'){ b.append(el('div',{class:'aviso'}, 'Falta rodar o arquivo supabase/cheki.sql no Supabase.')); return b; }
  if (S.cheki.erro){ b.append(el('div',{class:'aviso'}, 'Não foi possível ler o acesso pelo Cheki: '+S.cheki.erro)); return b; }
  const C = S.cheki;

  // (1) regras
  b.append(el('h5',{}, 'Regras: do Cheki para o papel daqui'));
  const linhaRegra = r => el('tr',{class:r.ativo===false ? 'desativada' : ''},
    el('td',{}, selOpcoes(TIPO_CHEKI, r.tipo, e=>salvarRegra(r, {tipo:e.target.value}), 'ck-t-'+r.id, 'Tipo')),
    el('td',{}, campoTxt(r.valor, v=>{ if (v) salvarRegra(r, {valor:v}); else toast('Escreva o nome no Cheki.'); }, {k:'ck-v-'+r.id, ph:'Nome no Cheki'})),
    el('td',{}, selOpcoes(PAPEL_CHEKI, r.papel, e=>salvarRegra(r, {papel:e.target.value}), 'ck-p-'+r.id, 'Papel')),
    el('td',{}, r.papel==='obra' ? selOpcoes(opcoesObraRegra(), obraDaRegra(r), e=>salvarRegra(r, {obra:e.target.value}), 'ck-o-'+r.id, 'Obra') : el('span',{class:'muted'}, '—')),
    el('td',{}, campoTxt(String(r.prioridade), v=>salvarRegra(r, {prioridade:v}), {k:'ck-n-'+r.id, ph:'Prioridade', type:'number'})),
    el('td',{}, el('label',{class:'small'}, el('input',{type:'checkbox', checked:r.ativo!==false, 'data-k':'ck-a-'+r.id, onchange:e=>salvarRegra(r, {ativo:e.target.checked})}), ' ativa')),
    el('td',{style:'text-align:right'}, el('button',{class:'x', title:'Apagar a regra', 'aria-label':'Apagar a regra '+r.valor,
      onclick:async()=>{ if (await perguntar({titulo:'Apagar a regra?', destaque:r.valor, texto:'Quem entrava por ela não entra mais (a partir do próximo login).', sim:'Apagar', perigo:true})) rpcCheki('cheki_regra_apagar', {p_id:r.id}, 'Regra apagada.'); }}, '×')));
  b.append(el('div',{class:'rolagem'}, el('table',{class:'lista adm', id:'ck-regras'},
    el('thead',{}, el('tr',{}, ['Tipo','Nome no Cheki','Papel','Obra','Prioridade','',''].map(t=>el('th',{}, t)))),
    el('tbody',{}, C.regras.length ? C.regras.map(linhaRegra) : el('tr',{}, el('td',{colspan:'7', class:'muted small'}, 'Nenhuma regra ainda: ninguém entra pelo Cheki.'))))));
  const N = CK.nova;
  b.append(el('div',{class:'adm-novo'},
    el('b',{}, 'Nova regra'),
    el('div',{class:'adm-campos'},
      selOpcoes(TIPO_CHEKI, N.tipo, e=>{ N.tipo = e.target.value; }, 'ck-novo-tipo', 'Tipo'),
      el('input',{class:'cell-in', 'data-k':'ck-novo-valor', placeholder:'Nome no Cheki (ex.: DIRETORIA)', 'aria-label':'Nome no Cheki', value:N.valor, oninput:e=>{ N.valor = e.target.value; }}),
      selOpcoes(PAPEL_CHEKI, N.papel, e=>{ N.papel = e.target.value; render(); }, 'ck-novo-papel', 'Papel'),
      selOpcoes(opcoesObraRegra(), N.obra, e=>{ N.obra = e.target.value; }, 'ck-novo-obra', 'Obra', N.papel!=='obra'),
      el('input',{class:'cell-in', type:'number', 'data-k':'ck-novo-prio', placeholder:'Prioridade', 'aria-label':'Prioridade', value:N.prioridade, oninput:e=>{ N.prioridade = e.target.value; }}),
      el('button',{class:'btn pri', id:'ck-novo-btn', onclick:async()=>{
        if (!N.valor.trim()){ toast('Escreva o nome do cargo, da permissão, do setor ou o e-mail.'); return; }
        if (await salvarRegra({tipo:N.tipo, valor:N.valor.trim(), papel:N.papel, prioridade:N.prioridade, ativo:true}, {obra:N.obra})){
          CK.nova = {tipo:N.tipo, valor:'', papel:N.papel, obra:'', prioridade:'100'}; render(); } }}, 'Adicionar regra')),
    el('p',{class:'small muted', style:'margin:0'}, 'Cargos do Cheki: DIRETORIA, ADMINISTRADORES, INTERNOS, EXTERNOS. Permissões: ex.: directorate:member, settings:manage. '+
      'Grupos: DIRECTORATE, ADMIN, INTERNAL, EXTERNAL. Se mais de uma regra servir, vale a de menor prioridade; no empate, Diretoria > Compras > Gerente de obras > Obra. '+
      'O papel Desenvolvedor não vem do Cheki.')));

  // (2) obras ↔ empreendimentos do Cheki (a lista de sugestões vem de quem já entrou)
  const ents = new Map();
  for (const a of C.acessos) for (const o of (Array.isArray(a.obras_cheki) ? a.obras_cheki : [])) if (o && o.id) ents.set(String(o.id).toLowerCase(), o.name || '');
  b.append(el('h5',{}, 'Obras: cada obra daqui e o empreendimento dela no Cheki'),
    el('datalist',{id:'ck-ents'}, [...ents].map(([id, nome])=>el('option',{value:id}, nome))),
    el('div',{class:'rolagem'}, el('table',{class:'lista adm', id:'ck-obras'},
      el('thead',{}, el('tr',{}, ['Obra','Código do empreendimento no Cheki',''].map(t=>el('th',{}, t)))),
      el('tbody',{}, todasObras().filter(o=>o.ativa!==false || C.obras.get(o.obra_id)).map(o=>{
        const v = C.obras.get(o.obra_id) || '';
        const i = campoTxt(v, t=>rpcCheki('obra_cheki', {p_obra_id:o.obra_id, p_enterprise_id:t}, t ? `${o.nome}: ligada ao Cheki.` : `${o.nome}: desligada do Cheki.`),
          {k:'ck-ent-'+o.obra_id, ph:'Ex.: 0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b'});
        i.setAttribute('list', 'ck-ents');
        return el('tr',{}, el('td',{}, el('b',{}, o.nome)), el('td',{}, i), el('td',{class:'small muted'}, v && ents.get(v) ? 'no Cheki: '+ents.get(v) : ''));
      })))),
    el('p',{class:'small muted', style:'margin:0'}, 'O código aparece na lista depois que alguém da obra entra pelo Cheki (com a conta de leitura ligada), ou no endereço do empreendimento no Cheki.'));

  // (3) quem já tentou entrar
  const nomeEquipe = id => { const r = Array.isArray(S.equipe) ? S.equipe.find(x=>x.user_id===id) : null; return r ? r.nome : ''; };
  b.append(el('h5',{}, 'Quem já entrou pelo Cheki'),
    el('div',{class:'rolagem'}, el('table',{class:'lista adm', id:'ck-pessoas'},
      el('thead',{}, el('tr',{}, ['Pessoa','No Cheki','Resultado','Último login','Fixo',''].map(t=>el('th',{}, t)))),
      el('tbody',{}, C.acessos.length ? C.acessos.map(a=>{
        const l = a.user_id ? C.lig.get(a.user_id) : null, eu = S.me && a.user_id===S.me.id;
        const cheki = [(a.cargos||[]).join(', '), a.setor, a.grupo].filter(Boolean).join(' · ');
        const res = a.resultado==='liberado'
          ? el('span',{}, el('span',{class:'chip st-aprovada'}, PAPEL_NOME[a.papel] || a.papel || 'Liberado'), a.obra_id ? ' '+nomeObra(a.obra_id) : '', el('span',{class:'small muted'}, ' '+(MOTIVO_CHEKI[a.motivo]||'')),
              l && l.bloqueado ? el('span',{class:'chip st-pedido'}, ' Bloqueado') : null)
          : el('span',{}, el('span',{class:'chip st-pedido'}, 'Não entrou'), el('span',{class:'small'}, ' '+(MOTIVO_CHEKI[a.motivo] || a.motivo || '')));
        return el('tr',{},
          el('td',{}, el('b',{}, nomeEquipe(a.user_id) || a.nome || '—'), el('div',{class:'small muted'}, a.email)),
          el('td',{class:'small'}, cheki || '—'),
          el('td',{}, res),
          el('td',{class:'small'}, a.ultimo_em ? fmtDH(a.ultimo_em) : ''),
          el('td',{}, l ? el('input',{type:'checkbox', checked:!!l.cheki_fixo, 'data-k':'ck-fx-'+a.email, title:'Fixo: o papel e a obra são os que você escolheu na Equipe; o Cheki só confirma quem é',
            'aria-label':'Papel fixo', onchange:e=>rpcCheki('cheki_fixar', {p_user_id:a.user_id, p_fixo:e.target.checked}, e.target.checked ? 'Papel fixo.' : 'O papel volta a vir das regras (no próximo login).')}) : null),
          el('td',{style:'text-align:right'}, l && !eu ? el('button',{class:'btn mini', onclick:async()=>{
            const bloq = !l.bloqueado;
            if (bloq && !(await perguntar({titulo:'Bloquear?', destaque:a.nome||a.email, texto:'A pessoa sai na hora (nem o login antigo entra) e para de receber avisos.', sim:'Bloquear', perigo:true}))) return;
            rpcCheki('cheki_bloquear', {p_user_id:a.user_id, p_bloqueado:bloq}, bloq ? 'Bloqueado.' : 'Desbloqueado.'); }}, l.bloqueado ? 'Desbloquear' : 'Bloquear') : null));
      }) : el('tr',{}, el('td',{colspan:'6', class:'muted small'}, 'Ninguém entrou pelo Cheki ainda.'))))));

  // (4) ligar o login antigo (usuario@zr3.local) ao e-mail do Cheki: mesma conta, mesmo histórico e avisos
  const L = CK.ligar;
  const equipe = Array.isArray(S.equipe) ? S.equipe : [];
  const ligados = equipe.filter(r=>C.lig.get(r.user_id) && C.lig.get(r.user_id).cheki_email);
  const soltos = equipe.filter(r=>!(C.lig.get(r.user_id) && C.lig.get(r.user_id).cheki_email));
  const opSoltos = {'':'Escolha a pessoa'}; for (const r of soltos) opSoltos[r.user_id] = r.nome + (r.usuario ? ' ('+r.usuario+')' : '');
  b.append(el('div',{class:'adm-novo', id:'ck-ligar'},
    el('b',{}, 'Ligar um login antigo ao Cheki'),
    el('div',{class:'adm-campos'},
      selOpcoes(opSoltos, L.user, e=>{ L.user = e.target.value; }, 'ck-lig-user', 'Pessoa da equipe'),
      el('input',{class:'cell-in', type:'email', 'data-k':'ck-lig-email', placeholder:'E-mail dela no Cheki', 'aria-label':'E-mail no Cheki', autocapitalize:'none', spellcheck:'false',
        value:L.email, oninput:e=>{ L.email = e.target.value; }}),
      el('button',{class:'btn pri', id:'ck-lig-btn', onclick:async()=>{
        if (!L.user || !L.email.trim()){ toast('Escolha a pessoa e escreva o e-mail dela no Cheki.'); return; }
        if (await rpcCheki('cheki_ligar', {p_user_id:L.user, p_email:L.email.trim(), p_fixo:true}, 'Ligado. Ela já pode entrar com o e-mail e a senha do Cheki.')){ CK.ligar = {user:'', email:''}; render(); } }}, 'Ligar')),
    el('p',{class:'small muted', style:'margin:0'}, 'A pessoa continua sendo a mesma conta (histórico, avisos no celular, nome) e fica com o papel que já tem (fixo). '+
      'Depois de ligada, o acesso dela vence à meia-noite também pelo login antigo: ela passa a entrar pelo Cheki.'),
    ligados.length ? el('ul',{class:'small', style:'margin:0'}, ligados.map(r=>el('li',{},
      `${r.nome}: ${C.lig.get(r.user_id).cheki_email} `,
      el('a',{class:'link', href:'#', onclick:async e=>{ e.preventDefault(); if (await perguntar({titulo:'Desligar do Cheki?', destaque:r.nome, texto:'Ela volta a entrar só pelo login antigo.', sim:'Desligar'}))
        rpcCheki('cheki_ligar', {p_user_id:r.user_id, p_email:'', p_fixo:false}, `${r.nome}: desligada do Cheki.`); }}, 'desligar')))) : null));
  return b;
}

/* ---------- DETALHE ---------- */
function viewDetalhe(id){
  const d = S.docs.get(id);
  const voltar = el('a',{class:'link', href:'#'}, '← Todas as cotações');
  if (!d) return [voltar, el('div',{class:'painel vazio'}, S.loaded ? 'Esta cotação foi apagada ou o link está errado.' : 'Carregando…')];
  if (pode('precos')) pedirHist(Object.values(d.itens||{}).map(i=>i && i.insumo));   // a obra não vê o mapa de preços
  const M = modelo(d);
  if (!daMinhaObra(d)) return [voltar, el('div',{class:'painel vazio'}, 'Esta cotação é de outra obra.')];
  const k = stKey(d), st = STATUS[k];
  const edit = S.editando && (k==='cotando' || k==='previo') && pode('montar');   // prévio: Compras preenche no mesmo mapa
  const visaoObra = !pode('precos');      // engenheiro/almoxarife: sem mapa de preços
  const out = [voltar];

  const acoes = el('div',{class:'acoes'});
  if (ehPrevio(d)) acoes.append(...acoesPrevio(id, d, M, edit));
  if (pode('montar')){
    if (k==='cotando'){
      acoes.append(el('button',{class:'btn', onclick:()=>{S.editando=!S.editando; S.colarAberto=false; render();}}, edit?'Concluir edição':'Editar preços e itens'));
      acoes.append(el('button',{class:'btn pri', onclick:()=>enviarAprovacao(id,d,M)}, 'Enviar para aprovação'));
    }
    if (k==='aprovacao' && !pode('aprovar')) acoes.append(el('button',{class:'btn', title:'Tira da aprovação para mudar alguma coisa', onclick:()=>mudarEtapa(id,'cotando','Puxou de volta para mudar a cotação')}, 'Puxar de volta para mudar'));
    if (k==='aprovada') acoes.append(el('button',{class:'btn', title:'Volta para a etapa 1. Vai precisar de nova aprovação.', onclick:()=>mudarEtapa(id,'cotando','Reabriu a cotação (vai precisar de nova aprovação)')}, 'Reabrir cotação'));
    if (k==='aprovada' || k==='oc') acoes.append(el('button',{class:'btn pri', onclick:()=>enviarOC(id,d,M)}, 'Enviar OC para aprovação'));
    if (k==='oc_aprovacao' && !pode('aprovar')) acoes.append(el('button',{class:'btn', onclick:()=>mudarEtapa(id,'oc','Puxou a OC de volta para mudar')}, 'Puxar a OC de volta'));
    if (k==='oc_aprovada'){
      acoes.append(el('button',{class:'btn', title:'Volta para a etapa 4. Vai precisar de nova aprovação.', onclick:()=>mudarEtapa(id,'oc','Reabriu a OC (vai precisar de nova aprovação)')}, 'Corrigir a OC'));
      acoes.append(el('button',{class:'btn ok', onclick:()=>marcarPedido(id,d,M)}, 'Pedido feito ao fornecedor'));
    }
    if (k==='pedido' && !Object.keys(d.entregas||{}).length) acoes.append(el('button',{class:'btn', onclick:()=>mudarEtapa(id,'oc_aprovada','Desfez o "pedido feito"')}, 'Desfazer pedido feito'));
  }
  if (pode('aprovar') && (k==='aprovacao' || k==='oc_aprovacao')){
    const oc = k==='oc_aprovacao';
    acoes.append(el('button',{class:'btn', onclick:()=>{S.devolver={id, oc}; render(); setTimeout(()=>{ const t=document.getElementById('dev-motivo'); if(t) t.focus(); });}}, 'Devolver'));
    acoes.append(el('button',{class:'btn ok', onclick:()=> oc ? aprovarOC(id,d,M) : aprovarCotacao(id,d,M)}, oc ? 'Aprovar a OC' : 'Aprovar a cotação'));
  }
  if (!visaoObra) acoes.append(el('button',{class:'btn', onclick:()=>baixarPDF(id), title:'A4 deitada, tudo numa folha'}, 'Baixar PDF (1 folha)'));

  const meta = el('div',{class:'meta'});
  if (edit){
    const campos = el('div',{class:'form', style:'width:100%'});
    campos.replaceChildren(...[['numero','Nº'],['data','Data'],['comprador','Comprador(a)'],['assunto','Material / assunto'],['empresa','Empresa'],['obra','Obra']].map(([k,l])=>
      el('label',{},l, campoTxt(String(d[k]??''), v=>salvar(id,{[k]: k==='numero'?(parseInt(v,10)||d.numero):v}), {k:'h-'+k, type:k==='data'?'date':'text'}))));
    meta.append(campos);
  } else {
    meta.append(el('span',{},'Data ', el('b',{},fmtData(d.data))));
    if (d.comprador) meta.append(el('span',{},'Comprador(a) ', el('b',{},d.comprador)));
    if (d.empresa) meta.append(el('span',{}, el('b',{},d.empresa)));
    if (d.obra) meta.append(el('span',{},'Obra ', el('b',{},d.obra)));
    const lm = linkMapaPdf(d); if (lm) meta.append(lm);   // PDF do mapa guardado no Drive
    const mp = metaPrevio(d); if (mp) meta.append(mp);   // "Começou como orçamento prévio em dd/mm"
  }
  out.push(el('section',{class:'cab'},
    el('div',{class:'titulo'},
      el('div',{class:'linha'}, el('h2',{}, tituloCot(d)), chipSituacao(d, M)),
      !edit && d.assunto ? el('div',{style:'font-weight:500'}, d.assunto) : null,
      meta),
    acoes));

  const [faixaPv, ...caixasPv] = ehPrevio(d) ? avisosPrevio(id, d, M) : [];   // prévio: faixa "ORÇAMENTO PRÉVIO · comprar em" antes das etapas; caixas de cancelar e comprar agora depois
  if (faixaPv) out.push(faixaPv);
  out.push(el('div',{class:'etapas-linha'}, barraEtapas(d, M), barraRecarregar(id, d, M)), ...painelRevMapa(id, d, M));   // revisão do mapa: botões à direita das etapas + conferência
  const av = avisoAcesso(); if (av) out.push(av);
  out.push(...caixasPv);
  const dev = devolucaoAtiva(d);
  if (dev) out.push(el('div',{class:'aviso ruim-aviso'}, el('b',{}, (k==='cotando' ? 'Cotação devolvida' : 'OC devolvida')+' pela diretoria'),
    ` (${dev.porNome||'diretoria'}, ${fmtDH(dev.em)}): `, el('span',{style:'white-space:pre-wrap'}, dev.motivo||'')));
  if (S.devolver && S.devolver.id===id && pode('aprovar') && (k==='aprovacao' || k==='oc_aprovacao')) out.push(caixaDevolver(id, k==='oc_aprovacao'));

  const fase3 = ['pedido','entrega','concluida'].includes(k);
  if (visaoObra && ehPrevio(d)){
    out.push(painelItensPrevio(d, M));   // a obra que pediu só olha os itens (sem preço)
  } else if (visaoObra){
    out.push(painelEntrega(id,d,M));
    out.push(el('div',{class:'grade'}, painelAprovacao(id,d,M), painelOC(id,d,M)));
  } else {
    if (fase3) out.push(painelEntrega(id,d,M));
    pedirConvites(id);
    out.push(folhaMapa(id,d,M,edit));
    if (S.leitura && S.leitura.id===id) out.push(painelLeitura(id,d,M));
    out.push(el('div',{class:'grade'}, painelResumo(d,M), ehPrevio(d) ? null : painelAprovacao(id,d,M), st.feitas>=3 ? painelOC(id,d,M) : null,
      k==='cotando' && podeMexer() ? painelLinks(id,d,M) : null));
  }

  const obs = el('section',{class:'painel'}, el('h3',{},'Observações'));
  if ((k==='cotando' || k==='previo') && pode('montar')) obs.append(campoArea(d.observacoes||'', v=>salvar(id,{observacoes:v}), 'h-obs'));
  else obs.append(el('p',{style:'margin:0;white-space:pre-wrap'}, d.observacoes || el('span',{class:'muted'},'Sem observações.')));
  const hist = Array.isArray(d.historico) ? d.historico.slice().reverse() : [];
  out.push(el('div',{class:'grade'}, obs,
    el('section',{class:'painel'}, el('details',{open: hist.length<=6},
      el('summary',{},`Histórico (${hist.length})`),
      el('ul',{class:'hist', style:'margin-top:10px'}, hist.map(h=>el('li',{}, el('time',{}, fmtDH(h.em)), el('span',{}, (h.porNome||'Alguém da equipe')+': '+h.texto))))))));

  if (podeMexer()) out.push(S.confirmarExcluir
    ? el('div',{class:'confirma'}, el('span',{},`Apagar ${ehPrevio(d) ? 'este orçamento prévio' : d.numero ? `a cotação nº ${d.numero}` : 'esta cotação'} de vez, com os PDFs anexados?`+(driveTemArquivos(d) ? ' (Os arquivos do Google Drive continuam na pasta da obra.)' : '')),
        el('button',{class:'btn perigo', onclick:()=>excluir(id)},'Sim, apagar'),
        el('button',{class:'btn', onclick:()=>{S.confirmarExcluir=false; render();}},'Cancelar'))
    : el('div',{}, el('button',{class:'link', style:'color:var(--bad)', onclick:()=>{S.confirmarExcluir=true; render();}}, 'Excluir esta cotação')));
  return out;
}

function campoTxt(v, onSave, {k, cls='', ph='', type='text'}={}){
  const i = el('input',{class:'cell-in '+cls, type, 'data-k':k, placeholder:ph, autocomplete:'off', 'aria-label':ph||k});
  i.value = v||'';
  i.addEventListener('change',()=>{ const t=i.value.trim(); if(t===(v||'')) return; v=t; onSave(t); });
  return i;
}
function campoNum(v, onSave, {k, fmt=fmtU, ph=''}={}){
  const i = el('input',{class:'cell-in num', type:'text', inputmode:'decimal', 'data-k':k, placeholder:ph, autocomplete:'off', 'aria-label':ph||k});
  i.value = v==null ? '' : fmt(v);
  i.addEventListener('focus',()=>i.select());
  i.addEventListener('change',()=>{
    const n = parseNum(i.value);
    if (Number.isNaN(n)){ i.classList.add('err'); toast('Número inválido. Escreva assim: 28,07'); return; }
    i.classList.remove('err'); if (n===v) return; v=n; i.value = n==null?'':fmt(n); onSave(n);
  });
  return i;
}
function campoArea(v, onSave, k){
  const t = el('textarea',{class:'cell-in', 'data-k':k, rows:'3', style:'resize:vertical', 'aria-label':'Observações'}); t.value=v;
  t.addEventListener('change',()=>{ if(t.value!==v){ v=t.value; onSave(v);} }); return t;
}

/* total da coluna "Última compra" (ou do melhor preço escolhido): preço de referência × quantidade */
function totalRefPe(M, edit){
  let tot = 0, n = 0;
  for (const it of M.itens){
    if (edit){ if (typeof it.ultPreco==='number' && it.ultPreco>0){ tot += r2(it.ultPreco*(Number(it.quant)||0)); n++; } }
    else { const r = M.porItem[it.id].ref; if (refComparavel(r)){ tot += r2(r.preco*M.porItem[it.id].q); n++; } }
  }
  if (!n) return el('td',{class:'num ult-tot'}, '—');
  return el('td',{class:'num ult-tot', title: edit ? 'Soma de preço da última compra × quantidade' : 'Soma de '+REFS[refAtual()].rot.toLowerCase()+' × quantidade'},
    'R$ '+fmtR(tot), n<M.itens.length ? el('div',{class:'small muted', style:'font-weight:400'}, `${n} de ${M.itens.length} itens`) : null);
}
function folhaMapa(id,d,M,edit){
  const {itens, forns, porItem, porForn} = M;
  const podeEscolher = !edit && stKey(d)==='cotando' && pode('montar');
  const nF = forns.length;

  const h1 = el('tr',{},
    el('th',{rowspan:'2'},'#'), el('th',{rowspan:'2'},'Insumo'), el('th',{rowspan:'2'},'Descrição'),
    el('th',{rowspan:'2'},'Un'), el('th',{rowspan:'2'},'Qtd'),
    el('th',{rowspan:'2', class:'th-ref'}, edit ? 'Última compra (do mapa)' : el('label',{class:'ref-sel'}, el('span',{class:'sr'},'Comparar com'),
      el('select',{'aria-label':'Comparar os preços com', title:'Histórico de compras do UAU', onchange:e=>{ S.refHist=e.target.value; try{localStorage.setItem('refHist',S.refHist);}catch(_){} render(); }},
        Object.entries(REFS).map(([k,r])=>{ const o=el('option',{value:k}, r.rot); if(k===refAtual()) o.selected=true; return o; })))));
  const comZR3 = !edit;   // coluna do orçamento: só na leitura (na edição a tabela fica só com o que se digita)
  if (comZR3) h1.append(el('th',{colspan:'2', class:'zr3'}, cabZR3(id, d, M)));
  const maisForn = !edit && aceitaFornecedor(d);   // "+" do cabeçalho (carregar orçamento) e "+" à direita (coluna nova)
  for (const [ix,f] of forns.entries()){
    const th = el('th',{colspan:'2', class:'forn'}, edit
      ? el('div',{class:'fnome'}, campoTxt(f.nome, v=>salvar(id,{fornecedores:{[f.id]:{nome:v}}}), {k:'fn-'+f.id, ph:`Fornecedor ${ix+1}`}),
          el('button',{class:'x', title:'Apagar a coluna deste fornecedor', 'aria-label':'Apagar a coluna do fornecedor', onclick:()=>apagarFornecedor(id, f, ix)},'×'))
      : el('div',{}, nomeComCarregar(id, d, f, f.nome || f.nomeInformado || `Fornecedor ${ix+1}`, maisForn), seloRevisao(f), f.codigo ? el('div',{class:'cod'}, 'cód. '+f.codigo) : null,
          f.viaLink && f.respondeuEm ? el('div',{class:'cod via-link', title: f.nomeInformado && f.nomeInformado!==f.nome ? 'Empresa informada: '+f.nomeInformado : null}, '✓ preenchido pelo fornecedor') : null,
          maisForn ? el('button',{class:'x forn-x', type:'button', title:'Apagar a coluna deste fornecedor', 'aria-label':'Apagar a coluna do fornecedor '+(f.nome||ix+1), onclick:e=>{ e.stopPropagation(); apagarFornecedor(id, f, ix); }}, '×') : null));
    h1.append(maisForn ? colunaRecebeArquivo(th, id, f) : th);
  }
  if (edit) h1.append(el('th',{rowspan:'2', style:'background:var(--surface);border-style:dashed'}, el('button',{class:'btn mini', onclick:()=>novaColunaFornecedor(id, forns)}, '+ Fornecedor')));
  const h2 = el('tr',{class:'sub'}, comZR3 ? [el('th',{class:'zr3'},'Preço'), el('th',{class:'zr3'},'Total')] : null, forns.map(()=>[el('th',{},'Unitário'), el('th',{},'Total')]));

  const tb = el('tbody');
  itens.forEach((it,ix)=>{
    const pi = porItem[it.id];
    const tr = el('tr',{});
    tr.append(el('td',{class:'idx'}, edit ? el('button',{class:'x', title:'Tirar este item', 'aria-label':'Tirar item', onclick:()=>salvar(id,{itens:{[it.id]:null}})},'×') : ix+1));
    if (edit){
      tr.append(el('td',{}, campoTxt(it.insumo, v=>salvar(id,{itens:{[it.id]:{insumo:v}}}), {k:'ii-'+it.id, ph:'Código'})));
      tr.append(el('td',{class:'desc'}, campoTxt(it.descricao, v=>salvar(id,{itens:{[it.id]:{descricao:v}}}), {k:'id-'+it.id, ph:'Descrição do material'})));
      tr.append(el('td',{style:'width:64px'}, campoTxt(it.unid, v=>salvar(id,{itens:{[it.id]:{unid:v.toUpperCase()}}}), {k:'iu-'+it.id, ph:'Un'})));
      tr.append(el('td',{style:'width:84px'}, campoNum(it.quant, v=>salvar(id,{itens:{[it.id]:{quant:v??0}}}), {k:'iq-'+it.id, fmt:fmtQ, ph:'Qtd'})));
      tr.append(el('td',{style:'width:130px'}, el('div',{class:'ult-edit'},
        campoNum(typeof it.ultPreco==='number'?it.ultPreco:null, v=>salvar(id,{itens:{[it.id]:{ultPreco:v}}}), {k:'up-'+it.id, ph:'Preço'}),
        campoTxt(it.ultData||'', v=>salvar(id,{itens:{[it.id]:{ultData:v}}}), {k:'ud-'+it.id, type:'date', ph:'Data'}),
        campoTxt(it.ultFornecedor||'', v=>salvar(id,{itens:{[it.id]:{ultFornecedor:v}}}), {k:'uf-'+it.id, ph:'De quem'}))));
    } else {
      tr.append(el('td',{}, it.insumo||''), el('td',{class:'desc'}, it.descricao||el('span',{class:'muted'},'sem descrição'), marcaRevItem(d, it)),
        el('td',{style:'text-align:center'}, it.unid||''), el('td',{class:'num'}, fmtQ(it.quant), eraQuant(d, it)));
      tr.append(celulaRef(it, pi.ref));
      tr.append(...celulasZR3(id, d, it, pi));
    }
    for (const f of forns){
      const p = M.preco(f.id,it.id);
      const menor = p!=null && pi.min!=null && p===pi.min && nF>1;
      const esc = pi.esc===f.id;
      if (edit){
        tr.append(el('td',{class:'num'+(menor?' menor':''), style:'width:110px'}, campoNum(p, v=>salvar(id,{precos:{[f.id]:{[it.id]:v}}}), {k:`p-${f.id}-${it.id}`, ph:'R$ un.'})));
        tr.append(el('td',{class:'num'+(menor?' menor':'')}, p==null?'—':fmtR(r2(p*pi.q))));
      } else {
        let varTxt=null;
        if (p!=null && refComparavel(pi.ref) && p!==pi.ref.preco){
          const pc=(p/pi.ref.preco-1)*100; varTxt=el('span',{class:pc>0?'var-up':'var-dn'}, (pc>0?'+':'')+pc.toLocaleString('pt-BR',{maximumFractionDigits:1})+'% vs '+REFS[refAtual()].curto); }
        const pode = podeEscolher && p!=null && !esc;
        const cls = 'num preco'+(p==null?' falta':'')+(menor?' menor':'')+(esc?' escolhido':'')+(pode?' clicavel':'');
        tr.append(el('td',{class:cls, title: pode ? 'Clique para comprar este item deste fornecedor' : null,
          onclick: pode ? ()=>salvar(id,{escolha:{[it.id]:f.id}}, `Escolheu ${curto(f.nome)} para ${it.descricao||'item '+(ix+1)}`) : null},
          p==null?'não cotou':fmtU(p), varTxt, antesNaCelula(f, it.id, p), marcaDe(f,it) ? el('span',{class:'marca-it'}, marcaDe(f,it)) : null));
        tr.append(el('td',{class:'num'+(menor?' menor':'')+(esc?' escolhido':'')}, p==null?'—':fmtR(r2(p*pi.q))));
      }
    }
    if (edit) tr.append(el('td',{}));
    tb.append(tr);
    if (comZR3 && podeMexer() && S.vinc && S.vinc.cot===id && S.vinc.item===it.id) tb.append(linhaVincular(id, d, it, M, 6+2+nF*2));
  });
  if (edit){
    tb.append(el('tr',{class:'add'}, el('td',{colspan:String(6+nF*2+1)},
      el('div',{class:'barra'},
        el('button',{class:'btn mini', onclick:()=>{ const iid=novoId('i'); const ordem=Math.max(0,...itens.map(i=>i.ordem||0))+1; salvar(id,{itens:{[iid]:{ordem, insumo:'', descricao:'', unid:'UN', quant:1}}}); }}, '+ Item'),
        el('button',{class:'btn mini', onclick:()=>{S.colarAberto=!S.colarAberto; render();}}, S.colarAberto?'Fechar colar':'Colar itens do Excel / UAU'),
        el('span',{class:'muted small'}, 'Preço aceita 28,0773 ou 1.978,02. Salva sozinho ao sair do campo.')),
      S.colarAberto ? el('div',{style:'margin-top:8px;display:grid;gap:6px'},
        el('span',{class:'small muted'}, 'Uma linha por item, colunas separadas por TAB (copiado do Excel): Insumo · Descrição · Unid · Quant. Com 3 colunas: Descrição · Unid · Quant.'),
        el('textarea',{class:'colar', id:'colar', placeholder:'IC2308\tJOELHO 90º DE 75mm - PPR\tUN\t5'}),
        el('div',{}, el('button',{class:'btn pri mini', onclick:()=>colarItens(id,itens)}, 'Adicionar estes itens'))) : null)));
  }

  const pe = el('tbody',{class:'pe'});
  const linhaPe = (rot, fn, cls) => { const tr=el('tr',{class:cls||''}, el('th',{colspan:'5'}, rot), rot==='Total' ? totalRefPe(M, edit) : el('td',{class:'ult'}));
    if (comZR3) tr.append(rot==='Total'
      ? el('td',{colspan:'2', class:'num zr3 zr3-tot'}, M.itensOrc ? ['R$ '+fmtR(M.totalOrc), M.itensOrc<itens.length ? el('div',{class:'small muted', style:'font-weight:400'}, `orçado em ${M.itensOrc} de ${itens.length} itens`) : null] : '—')
      : el('td',{colspan:'2', class:'zr3'}));
    for(const f of forns) tr.append(fn(f)); if(edit) tr.append(el('td',{})); pe.append(tr); };
  linhaPe('Frete', f=> el('td',{colspan:'2', class:'num'}, edit ? campoNum(Number(f.frete)||0, v=>salvar(id,{fornecedores:{[f.id]:{frete:v??0}}}), {k:'ff-'+f.id, fmt:fmtR, ph:'Frete'}) : fmtR(Number(f.frete)||0)));
  linhaPe('Total', f=>{ const pf=porForn[f.id];
    return el('td',{colspan:'2', class:'num'+(M.melhor===f.id&&nF>1?' melhor':'')},
      'R$ '+fmtR(pf.total), !pf.completo && M.itens.length ? el('div',{class:'small muted', style:'font-weight:400'}, `cotou ${pf.cot} de ${M.itens.length} itens`) : null); }, 'total');
  for (const [k,rot] of camposPe(forns, edit)){
    linhaPe(rot, f=> el('td',{colspan:'2', style:'text-align:center'+(k==='obsForn'?';white-space:pre-wrap;font-size:12px;text-align:left':'')},
      edit ? campoTxt(f[k]||'', v=>salvar(id,{fornecedores:{[f.id]:{[k]:v}}}), {k:`f${k}-${f.id}`, ph:rot}) : (f[k]||'—')));
  }
  if (edit) linhaPe('Código no UAU', f=> el('td',{colspan:'2', style:'text-align:center'}, campoTxt(f.codigo||'', v=>salvar(id,{fornecedores:{[f.id]:{codigo:v}}}), {k:'fc-'+f.id, ph:'Código'})));

  return el('section',{class:'folha', 'aria-label':'Mapa de cotação'},
    el('div',{class:'topo'}, el('h3',{}, 'Mapa de cotação', seloRevMapa(id, d)),
      el('div',{class:'legenda'}, el('span',{}, el('i',{style:'background:var(--good-soft);border:1px solid var(--good)'}), 'menor preço do item'),
        el('span',{}, el('i',{style:'box-shadow:inset 3px 0 0 var(--good);border:1px solid var(--line)'}), 'comprar deste (✓)'),
        podeEscolher ? el('span',{}, 'Clique num preço para mudar a escolha') : null)),
    ...rolagemComTopo('rolagem'+(edit?'':' so-largo'), maisForn ? comBotaoNovaColuna(id, forns, el('table',{class:'mapa'}, el('thead',{}, h1, h2), tb, pe)) : el('table',{class:'mapa'}, el('thead',{}, h1, h2), tb, pe)),
    edit ? null : mapaCartoes(id,d,M,podeEscolher),
    maisForn ? maisFornCelular(id, d, M) : null,
    edit ? null : anexosCelular(id, d, M),
    !itens.length ? el('p',{class:'muted'}, 'Nenhum item ainda. Clique em Editar preços e itens.') : null);
}

const marcaDe = (f,it) => { const m = f.marcas && f.marcas[it.id]; return m ? 'marca: '+m : ''; };
/* linhas do pé do mapa: validade e observação do fornecedor só aparecem quando alguém preencheu */
function camposPe(forns, edit){
  const tem = k => forns.some(f=>String(f[k]||'').trim());
  return [['pagamento','Pagamento'],['entrega','Entrega'], (edit||tem('validade')) ? ['validade','Validade'] : null, ['contato','Contato'],
    (!edit && tem('obsForn')) ? ['obsForn','Obs. do fornecedor'] : null].filter(Boolean);
}

/* mapa em cartões, para tela de celular (no computador fica a tabela) */
function mapaCartoes(id,d,M,podeEscolher){
  const {itens, forns, porItem, porForn} = M;
  const nF = forns.length;
  const box = el('div',{class:'cartoes so-celular'});
  box.append(el('label',{class:'ref-cel'}, 'Comparar com ',
    el('select',{'aria-label':'Comparar os preços com', onchange:e=>{ S.refHist=e.target.value; try{localStorage.setItem('refHist',S.refHist);}catch(_){} render(); }},
      Object.entries(REFS).map(([k,r])=>{ const o=el('option',{value:k}, r.rot); if(k===refAtual()) o.selected=true; return o; }))));
  itens.forEach((it,ix)=>{
    const pi = porItem[it.id], rf = pi.ref;
    const c = el('div',{class:'cartao'},
      el('div',{class:'c-tit'}, el('span',{class:'c-n'}, ix+1), el('b',{}, it.descricao||'sem descrição', marcaRevItem(d, it))),
      el('div',{class:'c-sub'}, [it.insumo, `${fmtQ(it.quant)} ${it.unid||''}`].filter(Boolean).join(' · '), eraQuant(d, it)),
      rf && rf.preco!=null ? el('div',{class:'c-ref'}, `${REFS[refAtual()].rot}: `, el('b',{}, 'R$ '+fmtU(rf.preco)),
        ` · ${[fmtData(rf.data), rf.fornecedor?curto(rf.fornecedor):''].filter(Boolean).join(' · ')}`,
        rf.unidDif ? el('span',{class:'aviso-u'}, ` ⚠ no UAU é ${rf.unidHist}`) : !rf.unidDif && rf.suspeito ? el('span',{class:'aviso-u'}, ' ⚠ conferir') : null) : null,
      orcTemPreco(pi.orc) ? el('div',{class:'c-ref c-orc'}, `Orçado (${(M.orcInfo||{}).nome||''}): `, el('b',{}, 'R$ '+fmtU(pi.orc.preco)), ` · total R$ ${fmtR(r2(pi.orc.preco*pi.q))} · ${pi.orc.cod}`,
        pi.orc.unidDif ? el('span',{class:'aviso-u'}, ` ⚠ orçado em ${pi.orc.unid}`) : null) : null);
    for (const f of forns){
      const p = M.preco(f.id,it.id);
      const menor = p!=null && pi.min!=null && p===pi.min && nF>1, esc = pi.esc===f.id;
      const pode = podeEscolher && p!=null && !esc;
      let varTxt = null;
      if (p!=null && refComparavel(rf) && p!==rf.preco){ const pc=(p/rf.preco-1)*100;
        varTxt = el('span',{class:pc>0?'var-up':'var-dn'}, (pc>0?'+':'')+pc.toLocaleString('pt-BR',{maximumFractionDigits:1})+'% vs '+REFS[refAtual()].curto); }
      c.append(el(pode?'button':'div',{class:'c-forn'+(menor?' menor':'')+(esc?' escolhido':'')+(p==null?' falta':''),
          onclick: pode ? ()=>salvar(id,{escolha:{[it.id]:f.id}}, `Escolheu ${curto(f.nome)} para ${it.descricao||'item '+(ix+1)}`) : null},
        el('span',{class:'c-fn'}, esc?'✓ ':'', curto(f.nome)||'Fornecedor'),
        el('span',{class:'c-pr'}, p==null ? ['não cotou', antesNaCelula(f, it.id, p)] : [el('b',{}, 'R$ '+fmtU(p)), el('span',{class:'c-tot'}, 'total R$ '+fmtR(r2(p*pi.q))), varTxt, antesNaCelula(f, it.id, p),
          marcaDe(f,it) ? el('span',{class:'c-tot'}, marcaDe(f,it)) : null])));
    }
    box.append(c);
  });
  if (podeEscolher && itens.length) box.append(el('p',{class:'small muted', style:'margin:0'}, 'Toque num fornecedor para comprar o item dele.'));
  box.append(el('div',{class:'cartao c-totais'}, el('div',{class:'c-tit'}, el('b',{}, 'Totais por fornecedor')),
    forns.map(f=>{ const pf=porForn[f.id];
      return el('div',{class:'c-forn'+(M.melhor===f.id&&nF>1?' menor':'')},
        el('span',{class:'c-fn'}, curto(f.nome||f.nomeInformado)||'Fornecedor', el('span',{class:'c-tot'}, [f.pagamento, f.entrega, f.validade?'validade '+f.validade:''].filter(Boolean).join(' · ')),
          f.obsForn ? el('span',{class:'c-tot', style:'white-space:pre-wrap'}, f.obsForn) : null),
        el('span',{class:'c-pr'}, el('b',{}, 'R$ '+fmtR(pf.total)), !pf.completo && itens.length ? el('span',{class:'c-tot'}, `cotou ${pf.cot} de ${itens.length}`) : pf.frete ? el('span',{class:'c-tot'}, 'com frete R$ '+fmtR(pf.frete)) : null)); })));
  return box;
}

/* ---- "+" do mapa: carregar o orçamento do fornecedor direto na coluna dele e abrir coluna para mais um fornecedor ---- */
const aceitaFornecedor = d => (d.status==='cotando' || d.status==='previo') && pode('montar');   // único lugar que diz se o mapa ainda aceita fornecedor/orçamento novo
const ACEITA_ORC = 'application/pdf,image/*';
/* coluna nova vazia ("Fornecedor N"); devolve o id dela */
async function novaColunaFornecedor(id, forns, log){
  const fid = novoId('f'); const ordem = Math.max(0,...forns.map(f=>f.ordem||0))+1;
  await salvar(id, {fornecedores:{[fid]:{ordem, nome:'', codigo:'', contato:'', pagamento:'', entrega:'', frete:0}}, precos:{[fid]:{}}}, log);
  return fid;
}
/* anexa o arquivo ao fornecedor e já lê os preços (abre o painel de conferência; o comprador confere e grava) */
async function carregarNaColuna(id, f, arquivos){
  const d = S.docs.get(id);
  if (!d || !aceitaFornecedor(d)){ toast('Esta cotação não aceita mais orçamento novo.'); return; }
  if (S.leitura && S.leitura.fase==='lendo'){ toast('Espere terminar a leitura que está em andamento.'); return; }
  const novos = await enviarAnexos(id, f, arquivos.slice(0,1));
  if (arquivos.length>1) toast('Um arquivo por vez: carreguei só '+arquivos[0].name+'.');
  if (novos && novos.length) await lerAnexo(id, f, novos[0]);
}
/* Abre o seletor (PDF ou foto) e faz anexo → leitura → painel de conferência → Gravar, na coluna do fornecedor f.
   Nome e assinatura fixos: o "+" do cabeçalho e o botão "Recarregar orçamento do fornecedor" chamam esta função.
   f = fornecedor do modelo ({id, nome, …}) ou só o id dele. Se a coluna já tem preço, a gravação vira revisão. */
function carregarOrcamentoFornecedor(id, f){
  const d = S.docs.get(id);
  const fid = typeof f==='string' ? f : f && f.id;
  const fo = d && d.fornecedores && d.fornecedores[fid];
  if (!d || !fo){ toast('Fornecedor não encontrado nesta cotação.'); return; }
  if (!aceitaFornecedor(d)){ toast('Esta cotação não aceita mais orçamento novo.'); return; }
  if (S.leitura && S.leitura.fase==='lendo'){ toast('Espere terminar a leitura que está em andamento.'); return; }
  const forn = Object.assign({}, fo, {id:fid});
  if (driveLigado()){ driveEscolherOrcamento(id, forn); return; }   // pasta "2 Orçamentos" da obra no Drive + computador (js/drive.js)
  const inp = el('input',{type:'file', accept:ACEITA_ORC, hidden:true});
  inp.addEventListener('change', ()=>{ const fs=[...(inp.files||[])]; inp.remove(); if (fs.length) carregarNaColuna(id, forn, fs); });
  document.body.append(inp);   // no corpo da página: o mapa se redesenha e não pode levar o seletor junto
  inp.click();
}
const botaoCarregar = (id, f, cls) => el('button',{class:cls||'btn mini mais-orc', type:'button', title:'Carregar o orçamento deste fornecedor (PDF ou foto)', 'aria-label':'Carregar o orçamento deste fornecedor (PDF ou foto)',
  disabled: S.leitura && S.leitura.fase==='lendo' ? true : null, onclick:()=>carregarOrcamentoFornecedor(id, f)}, '+');

/* ---- revisão do orçamento do fornecedor: f.rev = nº da última, f.revisoes = [{n, em, porNome, arquivo, antes:{item: preço anterior}}] ---- */
const numOuNada = v => typeof v==='number' && isFinite(v) ? v : null;
const listaRevisoes = f => Array.isArray(f && f.revisoes) ? f.revisoes.filter(r=>r && typeof r==='object') : [];
function ultimaRevisao(f){
  const n = Number(f && f.rev)||0; if (n<1) return null;
  const rs = listaRevisoes(f); return rs.find(r=>Number(r.n)===n) || rs[rs.length-1] || null;
}
/* o que a leitura nova muda na coluna; null = coluna sem preço ainda (é a 1ª leitura, "Rev. 0", não conta revisão) */
function revisaoDaLeitura(d, fid, novos){
  const atual = (d.precos||{})[fid] || {};
  if (!Object.values(atual).some(v=>numOuNada(v)!=null)) return null;
  const f = (d.fornecedores||{})[fid] || {};
  const antes = {}, mudou = [], some = [];
  for (const iid of Object.keys(d.itens||{})){
    if (!d.itens[iid]) continue;
    const de = numOuNada(atual[iid]), para = numOuNada(novos[iid]);
    if (de===para) continue;
    antes[iid] = de;                       // null = antes não cotava
    (para==null ? some : mudou).push(iid); // some = cotava e não veio na revisão: fica "não cotou"
  }
  return {n:(Number(f.rev)||0)+1, antes, mudou, some, de:iid=>numOuNada(atual[iid])};
}
const dataCurta = iso => { const s = fmtData(iso); return s ? s.slice(0,5) : ''; };
/* selo "Rev. 2 · 10/12" embaixo do nome do fornecedor */
function seloRevisao(f){
  const r = ultimaRevisao(f); if (!r) return null;
  return el('div',{class:'cod rev-selo', title:[r.previo ? 'Preços do orçamento prévio' : r.arquivo ? 'Arquivo: '+r.arquivo : '', r.porNome ? 'gravada por '+r.porNome : ''].filter(Boolean).join(' · ') || null},
    `Rev. ${r.n}`+(r.em ? ' · '+dataCurta(r.em) : ''));
}
/* "antes 28,0773" na célula cujo preço mudou na última revisão (verde se baixou, vermelho se subiu) */
function antesNaCelula(f, iid, p){
  const r = ultimaRevisao(f);
  if (!r || !r.antes || typeof r.antes!=='object' || !Object.prototype.hasOwnProperty.call(r.antes, iid)) return null;
  const a = numOuNada(r.antes[iid]); if (a===p) return null;
  return el('span',{class:'antes'+(a==null||p==null ? '' : p<a ? ' baixou' : ' subiu'), title: r.previo ? 'Preço do orçamento prévio' : `Antes da revisão ${r.n}`}, 'antes '+(a==null ? 'não cotava' : fmtU(a)));
}
/* nome do fornecedor no cabeçalho, com o "+" (só enquanto aceita) e o 📎 dos arquivos já recebidos (sempre que houver) */
function nomeComCarregar(id, d, f, nome, comMais){
  const anx = botaoAnexos(id, d, f);
  if (!comMais && !anx) return nome;
  return el('div',{class:'fnome-l'}, el('span',{}, nome), comMais ? botaoCarregar(id, f) : null, anx);
}

/* ---- arquivos do orçamento de cada fornecedor (📎 no cabeçalho; no celular, lista embaixo dos cartões) ---- */
const anexosDe = (d, fid) => { const l = (d.anexos||{})[fid]; return Array.isArray(l) ? l.filter(a=>a && (a.caminho || a.driveId)) : []; };
const daPraLer = a => /\.(pdf|png|jpe?g|webp)$/i.test(a.nome||'');
/* lista de arquivos: abrir sempre; "Ler preços" e × só enquanto a cotação aceita mudanças */
function listaAnexosForn(id, d, f){
  const pode = aceitaFornecedor(d), lendo = S.leitura && S.leitura.fase==='lendo';
  return el('ul',{class:'anx-lista'}, anexosDe(d, f.id).map(a=>el('li',{},
    el('span',{'aria-hidden':'true'}, '📄'),
    el('a',{class:'link', href:'#', title:'Abrir '+(a.nome||'o arquivo'), onclick:e=>{ e.preventDefault(); abrirAnexo(a); }}, a.nome||'arquivo'),
    pode && daPraLer(a) ? el('button',{class:'btn mini', type:'button', title:'Lê quantidade e preço de cada linha e liga aos itens da cotação', disabled: lendo ? true : null,
      onclick:()=>{ S.anxForn = null; lerAnexo(id, f, a); }}, 'Ler preços') : null,
    pode ? el('button',{class:'x', type:'button', title:'Tirar este arquivo', 'aria-label':'Tirar o arquivo '+(a.nome||''),
      onclick:async()=>{ await tirarAnexo(id, f, a); }}, '×') : null)));
}
const linhaDrive = () => linkDrive() ? el('div',{class:'small muted'}, 'Guardar de vez no ', el('a',{class:'link', href:linkDrive(), target:'_blank', rel:'noopener'}, 'Drive de compras'), '.') : null;
/* 📎 N no cabeçalho da coluna; o clique abre a listinha */
function botaoAnexos(id, d, f){
  const n = anexosDe(d, f.id).length; if (!n) return null;
  const aberto = !!(S.anxForn && S.anxForn.id===id && S.anxForn.fid===f.id);
  const b = el('button',{class:'anx-clip', type:'button', 'aria-expanded': aberto ? 'true' : 'false', 'aria-label':`Arquivos do orçamento deste fornecedor (${n})`,
    title: n>1 ? `${n} arquivos do orçamento deste fornecedor` : '1 arquivo do orçamento deste fornecedor',
    onclick:()=>{ S.anxForn = aberto ? null : {id, fid:f.id}; render(); }}, '📎 '+n);
  const pop = !aberto ? null : el('div',{class:'pop-rev anx-pop', role:'dialog', 'aria-label':'Arquivos do orçamento'},
    el('div',{class:'anx-tit'}, el('b',{}, 'Orçamento de '+((f.nome||f.nomeInformado) ? curto(f.nome||f.nomeInformado) : 'fornecedor'))),
    listaAnexosForn(id, d, f), linhaDrive());
  return el('span',{class:'pop-ancora anx-ancora'}, b, pop);
}
/* celular: os mesmos arquivos, por fornecedor, embaixo dos cartões */
function anexosCelular(id, d, M){
  const fs = M.forns.filter(f=>anexosDe(d, f.id).length); if (!fs.length) return null;
  return el('div',{class:'anx-cel so-celular'},
    el('div',{class:'small muted'}, 'Arquivos dos fornecedores'),
    fs.map((f,ix)=>el('div',{class:'anx-cel-f'}, el('b',{class:'small'}, (f.nome||f.nomeInformado) ? curto(f.nome||f.nomeInformado) : 'Fornecedor'), listaAnexosForn(id, d, f))),
    linhaDrive());
}
document.addEventListener('click', e=>{ if (S.anxForn && !(e.target.closest && e.target.closest('.anx-ancora'))){ S.anxForn = null; render(); } });
document.addEventListener('keydown', e=>{ if (e.key==='Escape' && S.anxForn){ S.anxForn = null; render(); } });
window.addEventListener('hashchange', ()=>{ S.anxForn = null; });
/* soltar o PDF/foto em cima do cabeçalho da coluna = mesmo que clicar no "+" */
function colunaRecebeArquivo(th, id, f){
  th.title = 'Solte aqui o PDF ou a foto do orçamento deste fornecedor';
  th.addEventListener('dragover', e=>{ e.preventDefault(); th.classList.add('solta'); });
  th.addEventListener('dragleave', ()=>th.classList.remove('solta'));
  th.addEventListener('drop', e=>{ e.preventDefault(); th.classList.remove('solta');
    const fs=[...(e.dataTransfer&&e.dataTransfer.files||[])]; if (fs.length) carregarNaColuna(id, f, fs); else toast('Solte um arquivo PDF ou imagem.'); });
  return th;
}
const botaoNovaColuna = (id, forns, txt) => el('button',{class:'btn mini mais-forn', type:'button', title:'Adicionar fornecedor', 'aria-label':'Adicionar fornecedor',
  onclick:async()=>{ await novaColunaFornecedor(id, forns, 'Abriu coluna para mais um fornecedor');
    requestAnimationFrame(()=>requestAnimationFrame(()=>{ const r=document.querySelector('.folha .rolagem.so-largo'); if (r) r.scrollLeft = r.scrollWidth; })); }}, txt||'+');
/* tabela do mapa com o "+" de fornecedor novo do lado direito, no alto */
function comBotaoNovaColuna(id, forns, tabela){
  return el('div',{class:'mapa-mais'}, tabela, botaoNovaColuna(id, forns));
}
/* mapa largo: barra de rolagem também em cima, presa logo abaixo do topo da página
   (a de baixo fica longe quando a lista é comprida). As duas andam juntas, e a
   posição fica guardada quando a tela se redesenha (escolher um preço, salvar…). */
let rolMapa = { hash: '', x: 0 };
function rolagemComTopo(cls, conteudo){
  const larg = el('div',{class:'rolagem-topo-larg'});
  const topo = el('div',{class:'rolagem-topo'+(cls.includes('so-largo') ? ' so-largo' : ''), 'aria-hidden':'true'}, larg);
  const baixo = el('div',{class:cls}, conteudo);
  const segue = (de, para) => () => {
    if (para.scrollLeft !== de.scrollLeft) para.scrollLeft = de.scrollLeft;
    rolMapa = { hash: location.hash, x: de.scrollLeft };
  };
  topo.addEventListener('scroll', segue(topo, baixo), { passive: true });
  baixo.addEventListener('scroll', segue(baixo, topo), { passive: true });
  let primeira = true;
  const medir = () => {
    if (!baixo.isConnected) return;
    const cab = document.querySelector('.top');
    document.documentElement.style.setProperty('--alt-top', (cab ? cab.offsetHeight : 0) + 'px');
    larg.style.width = baixo.scrollWidth + 'px';
    topo.hidden = baixo.scrollWidth <= baixo.clientWidth + 1;
    if (primeira) {
      primeira = false;
      if (rolMapa.hash === location.hash && rolMapa.x) baixo.scrollLeft = rolMapa.x;
    }
    topo.scrollLeft = baixo.scrollLeft;
  };
  if (window.ResizeObserver) { const ro = new ResizeObserver(medir); ro.observe(baixo); ro.observe(conteudo); }
  requestAnimationFrame(medir);
  return [topo, baixo];
}
/* apagar a coluna de um fornecedor: sempre pergunta antes (os preços dele nesta cotação somem junto) */
async function apagarFornecedor(id, f, ix){
  const nome = f.nome || f.nomeInformado || `Fornecedor ${ix+1}`;
  const sim = await perguntar({titulo:'Apagar a coluna do fornecedor?', destaque:nome,
    texto:'Os preços dele nesta cotação somem junto. Isso não dá para desfazer.', sim:'Apagar coluna', perigo:true});
  if (!sim) return;
  salvar(id, {fornecedores:{[f.id]:null}}, `Apagou a coluna do fornecedor ${nome}`);
}
/* janela de confirmação no visual da ZR3 (no lugar do confirm() do navegador). Devolve true/false.
   Esc, clique fora ou "Cancelar" = não. O foco começa no "Cancelar", para um Enter sem querer não apagar nada. */
function perguntar({titulo, texto='', destaque='', sim='Confirmar', nao='Cancelar', perigo=false}={}){
  return new Promise(ok=>{
    const antes = document.activeElement;
    let fundo;
    const fim = v => { document.removeEventListener('keydown', tecla, true); fundo.remove(); if (antes && antes.focus) try { antes.focus(); } catch(_){} ok(v); };
    const bNao = el('button',{class:'btn', type:'button', onclick:()=>fim(false)}, nao);
    const bSim = el('button',{class:'btn '+(perigo ? 'perigo-cheio' : 'pri'), type:'button', onclick:()=>fim(true)}, sim);
    const caixa = el('div',{class:'zr3-modal'+(perigo ? ' perigo' : ''), role:'alertdialog', 'aria-modal':'true', 'aria-labelledby':'zr3-modal-t', 'aria-describedby':'zr3-modal-d'},
      el('div',{class:'zr3-modal-cab'}, el('img',{src:'icones/logo-zr3.svg', alt:'', class:'zr3-modal-logo'}), perigo ? el('span',{class:'zr3-modal-ico', 'aria-hidden':'true'}, '!') : null),
      el('h2',{id:'zr3-modal-t'}, titulo || 'Tem certeza?'),
      el('div',{id:'zr3-modal-d'}, destaque ? el('p',{class:'zr3-modal-dest'}, destaque) : null, texto ? el('p',{}, texto) : null),
      el('div',{class:'zr3-modal-bot'}, bNao, bSim));
    fundo = el('div',{class:'zr3-modal-fundo', onclick:e=>{ if (e.target===fundo) fim(false); }}, caixa);
    const tecla = e => {
      if (e.key==='Escape'){ e.preventDefault(); fim(false); }
      else if (e.key==='Tab'){ const bs=[bNao,bSim]; const k=bs.indexOf(document.activeElement); e.preventDefault(); bs[(k+(e.shiftKey?-1:1)+bs.length)%bs.length].focus(); }
    };
    document.addEventListener('keydown', tecla, true);
    document.body.append(fundo);
    bNao.focus();
  });
}
/* celular: os mesmos dois "+", numa linha embaixo dos cartões */
function maisFornCelular(id, d, M){
  return el('div',{class:'mais-cel so-celular'},
    el('span',{class:'small muted'}, 'Carregar orçamento (PDF ou foto):'),
    el('div',{class:'mais-cel-bot'},
      M.forns.map((f,ix)=>{ const b = botaoCarregar(id, f, 'btn mini'); b.textContent = '+ '+((f.nome||f.nomeInformado) ? curto(f.nome||f.nomeInformado) : `Fornecedor ${ix+1}`); return b; }),
      botaoNovaColuna(id, M.forns, '+ Novo fornecedor')));
}

/* ---- coluna ZR3 · Orçamento ---- */
function cabZR3(id, d, M){
  const orcs = listaOrcs();
  const titulo = el('div',{}, 'ZR3 · Orçamento');
  if (S.orcs && S.orcs.erro==='falta-tabela') return [titulo, el('div',{class:'cod'}, 'falta rodar orcamento.sql')];
  if (!orcs.length) return [titulo, el('div',{class:'cod'}, S.orcs===undefined ? 'carregando…' : 'nenhum orçamento importado')];
  const o = orcs.find(x=>x.obra_id===M.obraOrc);
  if (!o) return [titulo, el('div',{class:'cod', title:'Obra do mapa: '+(d.obra||'—')}, 'sem orçamento desta obra')];
  return [titulo, el('div',{class:'zr3-obra', title:'Puxado da obra do mapa de cotação: '+(d.obra||d.empresa||'—')}, o.nome)];
}
function celulasZR3(id, d, it, pi){
  const o = pi.orc;
  if (!o) return [el('td',{colspan:'2', class:'zr3 muted small', style:'text-align:center'}, '—')];
  if (o.carregando) return [el('td',{colspan:'2', class:'zr3 muted small', style:'text-align:center'}, '…')];
  const abrir = ()=>{ S.vinc = {cot:id, item:it.id}; S.vincBusca=''; render(); };
  const mexe = podeMexer();   // ligar ao orçamento: só o escritório
  if (o.semVinculo) return [el('td',{colspan:'2', class:'zr3', style:'text-align:center'},
    mexe ? el('button',{class:'btn mini', title:'Ligar este item a um item da planilha de orçamento', onclick:abrir}, 'Vincular') : el('span',{class:'muted small'}, 'sem ligação'))];
  const tirar = !mexe ? null : o.auto ? el('button',{class:'x', title:'Não é este: tirar a ligação automática deste item', 'aria-label':'Tirar ligação automática', onclick:()=>desvincular(id, it, o)}, '×')
    : el('button',{class:'x', title: o.deDepara ? `Desfazer a ligação ${icChave(it.insumo)} → ${o.cod} (vale para todas as cotações)` : 'Desfazer a ligação deste item', 'aria-label':'Desfazer ligação com o orçamento',
    onclick:()=>desvincular(id, it, o)}, '×');
  if (o.faltaNaObra) return [el('td',{colspan:'2', class:'zr3 small', style:'text-align:center'},
    el('span',{class:'muted'}, `${o.cod} não está no orçamento desta obra`), ' ', mexe ? el('button',{class:'link', onclick:abrir}, 'trocar') : null, tirar)];
  const dica = `${o.cod} · ${o.descricao||''} (${o.unid||'—'})`;
  return [
    el('td',{class:'num zr3', title:dica},
      o.preco==null ? '—' : fmtU(o.preco),
      el('span',{class:'zr3-cod'}, mexe ? el('button',{class:'link', title:'Trocar o item do orçamento', onclick:abrir}, o.cod) : o.cod, tirar),
      o.auto ? el('span',{class:'zr3-auto'}, el('span',{title:`Ligado sozinho pelo nome: ${o.descricao}. Confira; o ✓ grava a ligação para as próximas cotações.`}, 'pelo nome'),
        ' ', mexe ? el('button',{class:'link', title:'Está certo: gravar esta ligação', 'aria-label':'Confirmar ligação', onclick:()=>vincular(id, it, o.cod)}, '✓') : null) : null,
      o.unidDif ? el('span',{class:'aviso-u'}, `⚠ orçado em ${o.unid}`) : null),
    el('td',{class:'num zr3', title: o.unidDif ? 'Unidade do orçamento diferente da cotação: não entra no total' : dica}, o.preco==null || o.unidDif ? '—' : fmtR(r2(o.preco*pi.q)))];
}
function linhaVincular(id, d, it, M, cols){
  const oid = M.obraOrc, mapa = S.orcItens.get(oid);
  const fechar = ()=>{ S.vinc=null; render(); };
  const caixa = el('div',{class:'vinc'});
  const busca = el('input',{class:'busca', type:'search', 'data-k':'vinc-busca', placeholder:'Procurar no orçamento (descrição ou código M.xx)', value:S.vincBusca,
    oninput:e=>{ S.vincBusca=e.target.value; agendar(); }});
  caixa.append(el('div',{class:'barra'},
    el('b',{}, `Ligar "${it.descricao||'item'}" (${it.unid||'—'}) ao orçamento de ${(M.orcInfo||{}).nome||oid}`),
    el('span',{class:'esp'}), busca, el('button',{class:'btn mini', onclick:fechar}, 'Fechar')));
  if (!(mapa instanceof Map)){ caixa.append(el('p',{class:'muted'},'Carregando o orçamento…')); pedirOrcItens(oid); }
  else {
    const q = S.vincBusca.trim();
    const alvo = q || it.descricao || '';
    const qt = tokens(q);
    let cands = [...mapa.values()].map(x=>({x, s: parecido(alvo, x.descricao) + (unidNorm(x.unid)===unidNorm(it.unid) ? 0.15 : 0) - (x.preco==null ? 0.3 : 0)
        + (q && x.codigo.toLowerCase().startsWith(q.toLowerCase()) ? 2 : 0)}))
      .filter(c=> q ? (qt.every(w=>semAcentoMin(c.x.descricao).includes(w)) || c.x.codigo.toLowerCase().startsWith(q.toLowerCase())) : c.s>0.15);
    cands.sort((a,b)=>b.s-a.s); cands = cands.slice(0, 10);
    if (!cands.length) caixa.append(el('p',{class:'muted small'}, q ? 'Nada encontrado com esse texto.' : 'Nenhum item parecido. Procure pelo nome ou pelo código.'));
    else caixa.append(el('div',{class:'vinc-lista'}, cands.map(({x})=>el('button',{class:'vinc-op', onclick:()=>vincular(id, it, x.codigo)},
      el('span',{class:'vc'}, x.codigo), el('span',{class:'vd'}, x.descricao), el('span',{class:'vu'+(unidNorm(x.unid)!==unidNorm(it.unid)?' dif':'')}, x.unid||'—'),
      el('span',{class:'vp'}, x.preco==null?'—':'R$ '+fmtU(Number(x.preco)))))));
    caixa.append(el('p',{class:'small muted', style:'margin:6px 0 0'}, icChave(it.insumo)
      ? `A ligação ${icChave(it.insumo)} → código do orçamento fica gravada e vale para as próximas cotações e para todas as obras.`
      : 'Este item não tem código IC: a ligação vale só nesta cotação.'));
  }
  return el('tr',{class:'vinc-tr'}, el('td',{colspan:String(cols)}, caixa));
}
async function vincular(id, it, codigo){
  const k = icChave(it.insumo);
  if (k){
    const {error} = await sb.from('depara_ic').upsert({ic:k, codigo, por_nome:quem().porNome, em:new Date().toISOString()});
    if (error){ toast(faltaTabela(error) ? 'Falta rodar o arquivo supabase/orcamento.sql no Supabase.' : msgErro(error)); return; }
    S.depara.set(k, codigo);
    if (it.orcCodigo) salvar(id, {itens:{[it.id]:{orcCodigo:null}}});
    salvar(id, {}, `Ligou ${k} ao item ${codigo} do orçamento`);
  } else {
    await salvar(id, {itens:{[it.id]:{orcCodigo:codigo}}}, `Ligou "${it.descricao||'item'}" ao item ${codigo} do orçamento`);
  }
  S.vinc = null; render();
}
async function desvincular(id, it, o){
  if (o.auto){ salvar(id, {itens:{[it.id]:{orcCodigo:'-'}}}, `Tirou a ligação automática com ${o.cod}`); render(); return; }
  if (o.deDepara){
    const k = icChave(it.insumo);
    const {error} = await sb.from('depara_ic').delete().eq('ic', k);
    if (error){ toast(msgErro(error)); return; }
    S.depara.delete(k); salvar(id, {}, `Desfez a ligação ${k} → ${o.cod}`);
  } else salvar(id, {itens:{[it.id]:{orcCodigo:null}}}, 'Desfez a ligação com o orçamento');
  render();
}

/* ---------- histórico do UAU: todas as compras do IC, sem os extremos ---------- */
/* Fica "fora da curva" a compra que custou menos da metade ou mais do dobro da mediana das outras
   compras do mesmo IC e unidade feitas até 2 anos antes ou depois (compra emergencial, lançamento
   errado). Folga larga de propósito: fornecedor mais caro ou mais barato não é extremo.
   Ela não entra na última compra, no melhor preço, no total nem na linha do gráfico. */
const EXTREMO_BAIXO = 0.5, EXTREMO_ALTO = 2, EXTREMO_JANELA = 730;
const diasDe = s => { const t = Date.parse(String(s||'').slice(0,10)); return isFinite(t) ? t/86400000 : null; };
function mediana(v){ const a = v.slice().sort((x,y)=>x-y), n = a.length; if (!n) return null; return n%2 ? a[(n-1)/2] : (a[n/2-1]+a[n/2])/2; }
function marcarExtremos(cs){
  if (cs.length < 3) return;
  for (const c of cs){
    const dc = diasDe(c.data);
    let viz = dc==null ? [] : cs.filter(o=>o!==c && diasDe(o.data)!=null && Math.abs(diasDe(o.data)-dc) <= EXTREMO_JANELA).map(o=>o.preco);
    if (viz.length < 3) viz = cs.filter(o=>o!==c).map(o=>o.preco);
    const med = mediana(viz); if (!med) continue;
    const r = c.preco/med;
    if (r < EXTREMO_BAIXO) c.fora = 'baixo'; else if (r > EXTREMO_ALTO) c.fora = 'alto';
  }
}
function resumirHist(ic, unid, cs){
  cs.sort((a,b)=>String(b.data||'').localeCompare(String(a.data||'')) || a.preco-b.preco);
  marcarExtremos(cs);
  const ok = cs.filter(c=>!c.fora);
  const desde = m => { const d = new Date(); d.setMonth(d.getMonth()-m); return d.toISOString().slice(0,10); };
  const melhor = m => { const lim = desde(m); let b = null; for (const c of ok) if (c.data && c.data>=lim && (!b || c.preco<b.preco)) b = c; return b; };
  return {ic, unid, n:ok.length, nTotal:cs.length, nFora:cs.length-ok.length,
    ultima: ok[0]||null, melhor12: melhor(12), melhor36: melhor(36), recentes: cs.slice(0,8), compras: cs};
}

/* ---------- gráfico do preço (abre ao parar o mouse na coluna da última compra) ---------- */
const SVGNS = 'http://www.w3.org/2000/svg';
function sv(tag, at, ...kids){
  const e = document.createElementNS(SVGNS, tag);
  for (const [k,v] of Object.entries(at||{})) if (v!=null) e.setAttribute(k, String(v));
  for (const c of kids.flat(Infinity)) if (c!=null) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return e;
}
function passoBonito(x){ const p = 10**Math.floor(Math.log10(x)), f = x/p; return (f<=1?1:f<=2?2:f<=2.5?2.5:f<=5?5:10)*p; }
const fmtEixo = v => v.toLocaleString('pt-BR', {minimumFractionDigits: v>=100?0:2, maximumFractionDigits: v>=100?0:2});
const mesAno = t => { const d = new Date(t*86400000); return String(d.getUTCMonth()+1).padStart(2,'0')+'/'+String(d.getUTCFullYear()).slice(2); };
const obraCurta = s => String(s||'').replace(/\s*-\s*OBRA\b.*$/i,'').trim();
/* mediana das compras válidas dos últimos 12 meses; sem compra nesse período, de todas */
function mediana12(ok){ const hoje = Math.floor(Date.now()/86400000), rec = ok.filter(c=>{ const t = diasDe(c.data); return t!=null && hoje-t <= 365; });
  return rec.length ? {v: mediana(rec.map(c=>c.preco)), rot:'mediana 12 meses', n: rec.length} : {v: mediana(ok.map(c=>c.preco)), rot:'mediana (todas, nenhuma em 12 meses)', n: ok.length}; }
function graficoPrecos(cs, r){
  const pts = cs.filter(c=>diasDe(c.data)!=null).map(c=>Object.assign({t:diasDe(c.data)}, c)).sort((a,b)=>a.t-b.t);
  const ok = pts.filter(p=>!p.fora);
  if (ok.length < 2) return el('div',{class:'gp-vazio'}, ok.length ? 'Só uma compra válida: sem gráfico.' : 'Nenhuma compra válida para o gráfico.');
  const W=440, H=170, L=52, R=14, T=12, B=22;
  let t0 = pts[0].t, t1 = pts[pts.length-1].t; if (t1-t0 < 30){ t0 -= 15; t1 += 15; }
  let lo = Math.min(...ok.map(p=>p.preco)), hi = Math.max(...ok.map(p=>p.preco));
  const folga = (hi-lo)*0.15 || hi*0.1 || 1; lo = Math.max(0, lo-folga); hi += folga;
  const X = t => L+(t-t0)/(t1-t0)*(W-L-R), Y = p => T+(1-(p-lo)/(hi-lo))*(H-T-B);
  const g = [];
  const passo = passoBonito((hi-lo)/4);
  for (let v = Math.ceil(lo/passo)*passo; v <= hi+1e-9; v += passo)
    g.push(sv('line',{x1:L, x2:W-R, y1:Y(v).toFixed(1), y2:Y(v).toFixed(1), class:'gp-grade'}),
      sv('text',{x:L-6, y:(Y(v)+3.5).toFixed(1), 'text-anchor':'end', class:'gp-eixo'}, fmtEixo(v)));
  for (let i=0; i<4; i++){ const t = t0+(t1-t0)*i/3;
    g.push(sv('text',{x:X(t).toFixed(1), y:H-6, 'text-anchor': i===0?'start':i===3?'end':'middle', class:'gp-eixo'}, mesAno(t))); }
  const M = mediana12(ok), med = M.v;
  g.push(sv('line',{x1:L, x2:W-R, y1:Y(med).toFixed(1), y2:Y(med).toFixed(1), class:'gp-med'}),
    sv('text',{x:W-R, y:(Y(med)-4).toFixed(1), 'text-anchor':'end', class:'gp-med-t'}, M.rot.split(' (')[0]+' '+fmtR(med)));
  const linha = ok.map((p,i)=>(i?'L':'M')+X(p.t).toFixed(1)+' '+Y(p.preco).toFixed(1)).join(' ');
  g.push(sv('path',{d: linha+` L${X(ok[ok.length-1].t).toFixed(1)} ${H-B} L${X(ok[0].t).toFixed(1)} ${H-B} Z`, class:'gp-area'}),
    sv('path',{d:linha, class:'gp-linha'}));
  for (const p of pts.filter(p=>p.fora)){
    const x = X(p.t), y = Math.max(T+4, Math.min(H-B-4, Y(p.preco)));
    g.push(sv('g',{class:'gp-fora'}, sv('title',{}, `${fmtData(p.data)} · R$ ${fmtU(p.preco)} · ${curto(p.fornecedor)} · fora da curva (não conta)`),
      sv('line',{x1:(x-4).toFixed(1), y1:(y-4).toFixed(1), x2:(x+4).toFixed(1), y2:(y+4).toFixed(1)}),
      sv('line',{x1:(x-4).toFixed(1), y1:(y+4).toFixed(1), x2:(x+4).toFixed(1), y2:(y-4).toFixed(1)})));
  }
  const ref = r && ok.find(p=>p.data===r.data && p.preco===r.preco);
  if (ref) g.push(sv('circle',{cx:X(ref.t).toFixed(1), cy:Y(ref.preco).toFixed(1), r:6.5, class:'gp-ref'}));
  for (const p of ok) g.push(sv('circle',{cx:X(p.t).toFixed(1), cy:Y(p.preco).toFixed(1), r:3.2, class:'gp-pt'},
    sv('title',{}, `${fmtData(p.data)} · R$ ${fmtU(p.preco)} · ${curto(p.fornecedor)}`)));
  return sv('svg',{viewBox:`0 0 ${W} ${H}`, width:W, height:H, class:'gp-svg', role:'img', 'aria-label':'Preço pago ao longo do tempo'}, g);
}
function conteudoGraf(it, r){
  const g = r.grupo, cs = g.compras, ok = cs.filter(c=>!c.fora), precos = ok.map(c=>c.preco);
  const M = mediana12(ok), med = M.v;
  const MAX = 10;
  return [
    el('div',{class:'gp-tit'}, `Compras no UAU · ${icChave(it.insumo)} · em ${g.unid||'—'}`),
    it.descricao ? el('div',{class:'gp-nome'}, it.descricao) : null,
    el('div',{class:'gp-res'}, [`${g.nTotal} compra${g.nTotal>1?'s':''}`,
      g.nFora ? `${g.nFora} fora da curva` : null,
      med!=null ? `${M.rot} R$ ${fmtU(med)}` : null,
      precos.length>1 ? `de R$ ${fmtU(Math.min(...precos))} a R$ ${fmtU(Math.max(...precos))}` : null].filter(Boolean).join(' · ')),
    graficoPrecos(cs, r),
    el('table',{class:'gp-lista'}, el('tbody',{}, cs.slice(0,MAX).map(c=>el('tr',{class:c.fora?'fora':null},
      el('td',{}, fmtData(c.data)), el('td',{class:'n'}, 'R$ '+fmtU(c.preco)), el('td',{}, curto(c.fornecedor)),
      el('td',{class:'o'}, c.fora ? (c.fora==='baixo' ? 'fora da curva: muito abaixo' : 'fora da curva: muito acima') : obraCurta(c.obra_nome)))))),
    cs.length>MAX ? el('div',{class:'gp-nota'}, `Mais ${cs.length-MAX} compras antigas estão só no gráfico.`) : null,
    g.nFora ? el('div',{class:'gp-nota'}, 'Fora da curva (✕): custou menos da metade ou mais do dobro das outras compras de até 2 anos antes ou depois, como compra emergencial ou lançamento errado. Não conta na última compra, no melhor preço nem no total.') : null];
}
let grafT = null, grafEl = null, grafDono = null;
function grafCaixa(){
  if (!grafEl){
    grafEl = el('div',{class:'graf-pop', role:'tooltip', hidden:true});
    grafEl.addEventListener('mouseenter', ()=>clearTimeout(grafT));
    grafEl.addEventListener('mouseleave', ()=>esconderGraf(200));
    document.body.append(grafEl);
  }
  return grafEl;
}
function esconderGraf(ms){ clearTimeout(grafT); grafT = setTimeout(()=>{ if (grafEl) grafEl.hidden = true; grafDono = null; }, ms||0); }
function mostrarGraf(td, it, r){
  clearTimeout(grafT);
  if (!r || !r.grupo || !td.isConnected) return;
  const box = grafCaixa(); box.replaceChildren(...conteudoGraf(it, r).filter(Boolean)); box.hidden = false; grafDono = it.id;
  const b = td.getBoundingClientRect(), w = box.offsetWidth, h = box.offsetHeight;
  let x = b.left; if (x+w > innerWidth-8) x = innerWidth-8-w; if (x < 8) x = 8;
  let y = b.bottom+6; if (y+h > innerHeight-8) y = b.top-6-h; if (y < 8) y = 8;
  box.style.left = x+'px'; box.style.top = y+'px';
}
/* só abre se o mouse ficar parado em cima um instante: passar por cima sem querer não abre */
function eventosGraf(it, r){
  return {
    onmouseenter: e=>{ const td = e.currentTarget; clearTimeout(grafT); grafT = setTimeout(()=>mostrarGraf(td, it, r), 450); },
    onmouseleave: ()=>esconderGraf(250),
    onclick: e=>{ if (grafEl && !grafEl.hidden && grafDono===it.id) esconderGraf(0); else mostrarGraf(e.currentTarget, it, r); },
    onkeydown: e=>{ if (e.key==='Enter' || e.key===' '){ e.preventDefault(); e.currentTarget.click(); } },
    tabindex: '0', 'aria-label': `Ver o gráfico das compras de ${it.descricao||'item'} no UAU`};
}
window.addEventListener('scroll', ()=>{ if (grafEl && !grafEl.hidden) esconderGraf(0); }, true);
document.addEventListener('keydown', e=>{ if (e.key==='Escape') esconderGraf(0); });
window.addEventListener('hashchange', ()=>esconderGraf(0));

function celulaRef(it, r){
  const k = icChave(it.insumo);
  if (!r){
    const txt = !k ? '—' : S.hist.has(k) ? 'sem compra no UAU' : S.histPedindo.has(k) ? '…' : '—';
    return el('td',{class:'ult num'}, txt);
  }
  if (r.fonte!=='uau'){
    const dica = 'Última compra informada no mapa do UAU (este IC ainda não está no histórico importado)';
    return el('td',{class:'ult num', title:dica}, fmtU(r.preco),
      el('span',{class:'d'}, [fmtData(r.data), r.fornecedor?curto(r.fornecedor):''].filter(Boolean).join(' · ')));
  }
  const ev = eventosGraf(it, r);
  if (r.preco==null) return el('td',Object.assign({class:'ult num tem-graf'}, ev), el('span',{class:'muted'},
    refAtual()==='melhor12' ? 'nada em 12 meses' : refAtual()==='melhor36' ? 'nada em 3 anos' : 'só compras fora da curva'));
  return el('td',Object.assign({class:'ult num tem-graf'}, ev),
    fmtU(r.preco),
    el('span',{class:'d'}, [fmtData(r.data), r.fornecedor?curto(r.fornecedor):''].filter(Boolean).join(' · ')),
    r.unidDif ? el('span',{class:'aviso-u'}, `⚠ no UAU é ${r.unidHist||'outra un.'}`) : null,
    !r.unidDif && r.suspeito ? el('span',{class:'aviso-u'}, '⚠ muito abaixo: conferir') : null,
    r.grupo && r.grupo.nFora ? el('span',{class:'d fora-n'}, `${r.grupo.nFora} fora da curva`) : null);
}
/* busca no banco todas as compras dos ICs que ainda não estão em memória (os extremos saem em resumirHist) */
function pedirHist(ics){
  if (!sb || !S.me) return;
  const falta = [...new Set(ics.map(icChave).filter(Boolean))].filter(k=>!S.hist.has(k) && !S.histPedindo.has(k));
  if (!falta.length) return;
  falta.forEach(k=>S.histPedindo.add(k));
  (async ()=>{
    const linhas = [];
    for (let i=0; i<falta.length; i+=80){ const parte = falta.slice(i, i+80);
      linhas.push(...await todasLinhas(()=>sb.from('compras_uau').select('ic, unid, data, fornecedor, preco, qtde, obra_nome')
        .in('ic', parte).gt('preco', 0).order('id'))); }
    return linhas;
  })().then(linhas=>{
    const grupos = new Map();
    for (const x of linhas){
      const k = icChave(x.ic), u = String(x.unid||''), ch = k+'|'+u;
      if (!grupos.has(ch)) grupos.set(ch, {k, u, cs:[]});
      grupos.get(ch).cs.push({data:x.data, fornecedor:x.fornecedor, preco:Number(x.preco), qtde:x.qtde==null?null:Number(x.qtde), obra_nome:x.obra_nome});
    }
    for (const k of falta) S.hist.set(k, []);
    for (const g of grupos.values()){ if (!S.hist.has(g.k)) S.hist.set(g.k, []); S.hist.get(g.k).push(resumirHist(g.k, g.u, g.cs)); }
  }).catch(error=>{
    if (!/compras_uau|schema cache|does not exist|PGRST205/i.test((error && error.message)||'')) toast('Não foi possível ler o histórico do UAU: '+((error && error.message)||error));
    falta.forEach(k=>S.hist.set(k, []));
  }).finally(()=>{ falta.forEach(k=>S.histPedindo.delete(k)); agendar(); });
}

function colarItens(id, itens){
  const txt = (document.getElementById('colar')||{}).value || '';
  const linhas = txt.split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
  if (!linhas.length){ toast('Cole pelo menos uma linha.'); return; }
  let ordem = Math.max(0,...itens.map(i=>i.ordem||0));
  const patch = {};
  const vazio = itens.length===1 && !itens[0].descricao && !itens[0].insumo ? itens[0].id : null;
  if (vazio) patch[vazio] = null;
  for (const l of linhas){
    const c = l.split(/\t|;/).map(s=>s.trim());
    let it;
    if (c.length>=4) it = {insumo:c[0], descricao:c[1], unid:(c[2]||'UN').toUpperCase(), quant:parseNum(c[3])||0};
    else if (c.length===3) it = {insumo:'', descricao:c[0], unid:(c[1]||'UN').toUpperCase(), quant:parseNum(c[2])||0};
    else if (c.length===2) it = {insumo:'', descricao:c[0], unid:'UN', quant:parseNum(c[1])||0};
    else it = {insumo:'', descricao:c[0], unid:'UN', quant:1};
    patch[novoId('i')] = Object.assign({ordem:++ordem}, it);
  }
  S.colarAberto=false;
  salvar(id,{itens:patch}, `Colou ${linhas.length} itens`);
}

/* ---------- painéis ---------- */
function painelResumo(d,M){
  const p = el('section',{class:'painel'}, el('h3',{},'Resumo da compra'));
  const ls = el('div',{class:'linhas'});
  const usados = M.forns.filter(f=>M.porForn[f.id].escItens);
  if (!usados.length) ls.append(el('p',{class:'muted', style:'margin:0'}, 'Lance os preços para ver de quem comprar.'));
  for (const f of usados){ const pf=M.porForn[f.id];
    ls.append(el('div',{class:'l'}, el('span',{}, el('b',{}, curto(f.nome)), el('span',{class:'muted small'}, ` · ${pf.escItens} ${pf.escItens>1?'itens':'item'}${pf.frete?' + frete':''}`)), el('span',{class:'num'}, 'R$ '+fmtR(pf.escSub+pf.frete)))); }
  if (usados.length) ls.append(el('div',{class:'l total'}, el('span',{},'Total da compra'), el('span',{class:'num'}, 'R$ '+fmtR(M.totalEsc))));
  if (M.semPreco) ls.append(el('div',{class:'l ruim small'}, el('span',{}, `${M.semPreco} ${M.semPreco>1?'itens':'item'} sem nenhum preço`)));
  if (usados.length && M.forns.length>1) ls.append(el('div',{class:'l small'}, el('span',{class:'muted'},'Economia frente ao maior preço de cada item'), el('span',{class:'num bom'}, 'R$ '+fmtR(M.econMax))));
  if (M.itensOrc){
    ls.append(el('div',{class:'l small'}, el('span',{class:'muted'}, `Orçamento da obra (${(M.orcInfo||{}).nome||M.obraOrc})`+(M.itensOrc<M.itens.length?` · ${M.itensOrc} de ${M.itens.length} itens`:'')),
      el('span',{class:'num'}, 'R$ '+fmtR(M.totalOrc))));
    if (M.orcComEsc > 0){ const dif = M.escNoOrc - M.orcComEsc, pc = dif/M.orcComEsc*100;
      ls.append(el('div',{class:'l small'}, el('span',{class:'muted'}, 'Compra × orçado'+(M.itensOrc<M.itens.length?' (nos itens orçados)':'')),
        el('span',{class:'num '+(dif<=0.005?'bom':'ruim')}, Math.abs(dif)<0.005 ? 'igual ao orçado'
          : `R$ ${fmtR(Math.abs(dif))} ${dif<0?'abaixo':'acima'} (${(pc>0?'+':'')+pc.toLocaleString('pt-BR',{maximumFractionDigits:1})}%)`))); }
  }
  if (M.itensRef) ls.append(el('div',{class:'l small'}, el('span',{class:'muted'}, `Pelo histórico (${REFS[refAtual()].rot.toLowerCase()})`+(M.itensRef<M.itens.length?` · ${M.itensRef} de ${M.itens.length} itens`:'')),
    el('span',{class:'num'}, 'R$ '+fmtR(M.totalRef))));
  if (usados.length && M.temUlt){ const pos=M.econUlt>=0.005, neg=M.econUlt<=-0.005;
    ls.append(el('div',{class:'l small'}, el('span',{class:'muted'},'Comparado com '+(refAtual()==='ultima'?'a última compra':'o '+REFS[refAtual()].rot.toLowerCase())),
      el('span',{class:'num '+(pos?'bom':neg?'ruim':'')}, pos ? `R$ ${fmtR(M.econUlt)} mais barato` : neg ? `R$ ${fmtR(-M.econUlt)} mais caro` : 'mesmo preço'))); }
  if (usados.length>1) ls.append(el('p',{class:'small muted', style:'margin:4px 0 0'}, `A compra fica dividida em ${usados.length} fornecedores.`));
  p.append(ls); return p;
}
/* ---------- andamento: 8 etapas em 3 processos ---------- */
function devolucaoAtiva(d){
  const dv = d && d.devolucao; if (!dv || !dv.motivo) return null;
  const k = stKey(d);
  return (dv.etapa==='aprovacao' && k==='cotando') || (dv.etapa==='oc_aprovacao' && k==='oc') ? dv : null;
}
function suaVez(d){
  const q = stDe(d).quem;
  // "Sua vez" segue o foco de cada papel: a diretoria também monta, mas a vez dela é aprovar
  return (q==='compras' && (ehCompras() || ehDev())) || (q==='diretoria' && pode('aprovar')) || (q==='obra' && pode('confirmar', d));
}
function barraEtapas(d, M){
  if (ehPrevio(d)) return barraPrevio(d);   // etapa 0 antes das 8
  const k = stKey(d), st = STATUS[k];
  let n = 0;
  const grupos = PROCESSOS.map((pr, gi)=>{
    const ini = n + 1;
    const lis = pr.etapas.map(t=>{
      n++;
      const feita = n<=st.feitas, atual = n===st.feitas+1, parcial = atual && k==='entrega';
      return el('li',{class: feita ? 'feita' : atual ? 'atual'+(parcial?' parcial':'') : ''},
        el('span',{class:'n'}, feita ? '✓' : String(n)), el('span',{}, t, parcial ? el('span',{class:'small'}, ' · parcial') : null));
    });
    const situ = n<=st.feitas ? ' feito' : (st.feitas+1>=ini && st.feitas+1<=n) ? ' agora' : '';
    return el('div',{class:'proc'+situ}, el('div',{class:'proc-tit'}, `Processo ${gi+1} · ${pr.nome}`), el('ol',{class:'etapas'}, lis));
  });
  const dono = st.quem==='compras' ? 'Compras' : st.quem==='diretoria' ? 'Diretoria' : st.quem==='obra' ? 'Obra ou gerente de obras' : '';
  const vez = suaVez(d);
  return el('section',{class:'andamento', 'aria-label':'Andamento da compra'},
    el('div',{class:'procs'}, grupos),
    el('p',{class:'agora'+(vez?' sua-vez':'')}, el('b',{}, vez ? 'Sua vez: ' : 'Agora: '), st.agora,
      !vez && dono ? el('span',{class:'muted'}, ` Quem faz: ${dono}.`) : null));
}

/* ---------- painéis ---------- */
function painelAprovacao(id,d,M){
  const k = stKey(d), st = STATUS[k];
  const p = el('section',{class:'painel'}, el('h3',{},'Aprovações da diretoria'));
  const box = el('div',{class:'aprov'});
  const caixa = (rot, a, esperando, txt, oc) => a
    ? el('div',{class:'caixa feita'}, el('div',{}, el('div',{class:'rotulo'},rot), el('div',{class:'quem'}, el('b',{}, a.porNome||'Diretoria'), el('span',{class:'muted small'}, fmtDH(a.em)))), el('span',{class:'chip st-aprovada'},'Aprovado'))
    : el('div',{class:'caixa'+(esperando?' esperando':'')}, el('div',{}, el('div',{class:'rotulo'},rot), el('div',{class:'muted small'}, txt)),
        esperando && pode('aprovar') ? el('div',{class:'acoes-link'},
          el('button',{class:'btn mini', onclick:()=>{S.devolver={id, oc}; render();}}, 'Devolver'),
          el('button',{class:'btn ok mini', onclick:()=> oc ? aprovarOC(id,d,M) : aprovarCotacao(id,d,M)}, 'Aprovar')) : null);
  const ac = aprovCot(d), ao = aprovOC(d);
  box.append(caixa('Cotação', ac, k==='aprovacao',
    k==='aprovacao' ? 'Esperando a diretoria' : k==='cotando' ? 'Compras ainda não enviou' : '—', false));
  box.append(caixa('Ordem de compra', ao, k==='oc_aprovacao',
    k==='oc_aprovacao' ? 'Esperando a diretoria' : st.feitas<3 ? 'Depois que a cotação for aprovada' : (k==='aprovada'||k==='oc') ? 'Compras ainda não enviou' : 'Cotação antiga, de antes desta etapa', true));
  p.append(box);
  const ap = d.aprovacoes||{};
  if (!(ap.cotacao && ap.cotacao.em) && ap.departamento && ap.departamento.em)
    p.append(el('p',{class:'small muted', style:'margin:8px 0 0'}, `Cotação antiga: Compras também aprovou (${ap.departamento.porNome||'—'}, ${fmtDH(ap.departamento.em)}).`));
  p.append(el('p',{class:'small muted', style:'margin:10px 0 0'}, 'Só a diretoria aprova. Fica registrado o nome e a hora de quem clicou, sem precisar imprimir e assinar.'));
  return p;
}
function caixaDevolver(id, oc){
  const t = el('textarea',{id:'dev-motivo', class:'cell-in', rows:'3', 'data-k':'dev-motivo', style:'resize:vertical',
    placeholder: oc ? 'Ex.: o nº da OC não bate com o PDF' : 'Ex.: falta cotar mais um fornecedor', 'aria-label':'Motivo da devolução',
    oninput:e=>{ if (S.devolver) S.devolver.txt = e.target.value; }});
  t.value = (S.devolver && S.devolver.txt) || '';
  return el('section',{class:'painel devolver'},
    el('h3',{}, oc ? 'Devolver a OC para Compras' : 'Devolver a cotação para Compras'),
    el('p',{class:'small muted', style:'margin:0 0 8px'}, (oc ? 'A OC volta para a etapa 4.' : 'A cotação volta para a etapa 1.')+' Escreva o que precisa mudar. Compras vê o motivo.'),
    t,
    el('div',{class:'barra', style:'margin-top:8px'},
      el('button',{class:'btn perigo', onclick:()=>{ const m = t.value.trim(); if (!m){ toast('Escreva o motivo.'); t.focus(); return; } devolver(id, oc, m); }}, 'Devolver'),
      el('button',{class:'btn', onclick:()=>{ S.devolver=null; render(); }}, 'Cancelar')));
}
/* etapas 4 a 7: nº e PDF da OC (por fornecedor), data do pedido e previsão de entrega */
function painelOC(id,d,M){
  const k = stKey(d), st = STATUS[k];
  const editaOC = pode('montar') && (k==='aprovada' || k==='oc');
  const editaPed = pode('montar') && k==='oc_aprovada';
  const editaPdf = editaOC || editaPed;   // etapa 6: anexa o PDF da OC gerada no UAU (obrigatório para "Pedido feito")
  const editaPrev = pode('montar') && ['oc_aprovada','pedido','entrega'].includes(k);
  const comPedido = st.feitas>=6;
  const p = el('section',{class:'painel oc'}, el('h3',{}, comPedido ? 'Ordem de compra e pedido' : 'Ordem de compra'));
  if (st.feitas<3){ p.append(el('p',{class:'muted', style:'margin:0'}, 'Depois que a diretoria aprovar a cotação, Compras faz a OC no UAU e lança aqui o nº e o PDF.')); return p; }
  const us = usadosDe(M);
  if (!us.length) p.append(el('p',{class:'muted', style:'margin:0'}, 'Nenhum fornecedor escolhido.'));
  if (editaOC) p.append(el('p',{class:'small muted', style:'margin:-4px 0 0'}, 'Faça a OC no UAU. Aqui, digite o nº de cada fornecedor (o PDF pode ir já ou na etapa 6). Depois, "Enviar OC para aprovação".'));
  if (editaPed) p.append(el('p',{class:'small muted', style:'margin:-4px 0 0'}, 'Anexe o PDF da OC gerada no UAU, faça o pedido ao fornecedor e anote a data e a previsão de entrega. Depois, "Pedido feito ao fornecedor".'));
  for (const f of us){
    const anx = Array.isArray(f.ocAnexos) ? f.ocAnexos : [];
    const inp = el('input',{type:'file', accept:'application/pdf,image/*', multiple:true, hidden:true, onchange:async e=>{ const fs=[...e.target.files]; e.target.value=''; await enviarPdfOC(id,f,fs); }});
    const campo = (rot, conteudo) => el('label',{class:'oc-campo'}, el('span',{class:'rotulo'}, rot), conteudo);
    const caixa = el('div',{class:'f'},
      el('div',{class:'barra'}, el('b',{}, f.nome ? curto(f.nome) : 'Fornecedor'), !pode('precos') ? null : el('span',{class:'muted small'}, 'R$ '+fmtR(M.porForn[f.id].escSub+M.porForn[f.id].frete))),
      el('div',{class:'oc-campos'},
        campo('Nº da OC', editaOC ? campoTxt(numOC(f), v=>salvar(id,{fornecedores:{[f.id]:{oc:v}}}, `Nº da OC de ${curto(f.nome)}: ${v||'apagado'}`), {k:'oc-'+f.id, ph:'Nº da OC no UAU'}) : el('b',{}, numOC(f)||'—')),
        comPedido ? campo('Pedido feito em', editaPed ? campoTxt(f.pedidoEm||'', v=>salvar(id,{fornecedores:{[f.id]:{pedidoEm:v}}}), {k:'pe-'+f.id, type:'date', ph:'Data do pedido'}) : el('b',{}, fmtData(f.pedidoEm)||'—')) : null,
        comPedido ? campo('Previsão de entrega', editaPrev ? campoTxt(f.previsao||'', v=>salvar(id,{fornecedores:{[f.id]:{previsao:v}}}, `Previsão de entrega de ${curto(f.nome)}: ${v?fmtData(v):'apagada'}`), {k:'pv-'+f.id, type:'date', ph:'Previsão'}) : el('b',{}, fmtData(f.previsao)||'—')) : null),
      el('div',{class:'anexos-mini'},
        anx.length ? el('ul',{}, anx.map(a=>el('li',{}, '📄', el('a',{class:'link', href:'#', onclick:e=>{e.preventDefault(); abrirAnexo(a);}}, a.nome||'PDF da OC'),
            editaPdf ? el('button',{class:'x', title:'Tirar o PDF', 'aria-label':'Tirar o PDF da OC', onclick:()=>tirarPdfOC(id,f,a)},'×') : null)))
          : el('span',{class:'small '+(editaPed ? 'falta-pdf' : 'muted')}, editaPed ? 'Falta o PDF da OC gerada no UAU (precisa para o pedido).' : editaOC ? 'PDF da OC: pode anexar agora ou na etapa 6.' : 'Sem PDF da OC.'),
        editaPdf ? [inp, el('button',{class:'btn mini'+(editaPed && !anx.length ? ' pri' : ''), onclick:()=>inp.click()}, '+ PDF da OC (UAU)')] : null));
    p.append(caixa);
  }
  return p;
}
/* situação de um item na chegada: ok (verde) · parcial (amarelo) · nao (vermelho: a obra marcou que não chegou,
   ou a previsão de entrega já passou sem nada chegar) · falta (ainda no prazo) */
function situacaoChegada(pi, f){
  if (pi.ok) return 'ok';
  if (pi.ch > 0) return 'parcial';
  if (pi.e) return 'nao';
  if (f && f.previsao && String(f.previsao).slice(0,10) < hoje()) return 'nao';
  return 'falta';
}
/* etapa 8: a obra confirma item por item o que chegou; nota fiscal ou foto é opcional */
function painelEntrega(id,d,M){
  const k = stKey(d);
  const fase = ['pedido','entrega','concluida'].includes(k);
  const pode = fase && podeConfirmar(d);
  const E = entregaDe(d, M);
  const p = el('section',{class:'painel entrega'}, el('h3',{}, 'Chegada na obra'));
  if (!fase){ p.append(el('p',{class:'muted', style:'margin:0'}, 'Aparece aqui depois que Compras fizer o pedido ao fornecedor.')); return p; }
  const forn0 = Object.fromEntries(M.forns.map(f=>[f.id,f]));
  const situ = it => situacaoChegada(E.porItem[it.id], forn0[M.porItem[it.id].esc]);
  const nFalta = M.itens.filter(it=>situ(it)==='nao').length;
  const res = E.completa ? el('b',{}, '✓ Chegou todo o material.')
    : el('span',{}, el('b',{}, `${E.tudo} de ${E.n} itens chegaram completos`), E.parte ? `, ${E.parte} pela metade (parcial)` : '', nFalta ? `, ${nFalta} não ${nFalta>1?'chegaram':'chegou'}` : '', '.');
  const corRes = E.completa ? ' ok' : nFalta ? ' nao' : E.parte ? ' parcial' : '';
  p.append(el('div',{class:'barra ent-resumo'+corRes}, res, el('span',{class:'esp'}),
    pode && !E.completa ? el('button',{class:'btn ok', onclick:()=>confirmarTudo(id,d,M)}, 'Chegou tudo') : null));
  if (pode && !E.completa) p.append(el('p',{class:'small muted', style:'margin:0'}, 'Em cada item, marque: chegou tudo, chegou pela metade (digite quanto chegou) ou não chegou.'));
  const forn = Object.fromEntries(M.forns.map(f=>[f.id,f]));
  const lista = el('div',{class:'ent-lista'});
  M.itens.forEach((it,ix)=>{
    const pi = E.porItem[it.id], f = forn[M.porItem[it.id].esc];
    const sit = situacaoChegada(pi, f);
    const chip = sit==='ok' ? el('span',{class:'chip st-aprovada'}, '✓ Chegou tudo')
      : sit==='parcial' ? el('span',{class:'chip st-parcial'}, `Pela metade: ${fmtQ(pi.ch)} de ${fmtQ(pi.q)}`)
      : sit==='nao' ? el('span',{class:'chip st-devolvida'}, pi.e ? '✕ Não chegou' : '✕ Atrasado')
      : el('span',{class:'chip st-pedido'}, 'Falta chegar');
    const qtdIn = campoNum(pi.e ? pi.ch : null, v=>confirmarChegada(id,it,v==null?0:v), {k:'ch-'+it.id, fmt:fmtQ, ph:'0'});
    lista.append(el('div',{class:'ent-l'+(sit==='ok'?' ok':sit==='parcial'?' parcial':sit==='nao'?' nao':'')},
      el('div',{class:'ent-desc'}, el('b',{}, `${ix+1}. ${it.descricao||'item'}`),
        el('div',{class:'small muted'}, [`Comprado: ${fmtQ(pi.q)} ${it.unid||''}`, f ? curto(f.nome) : '', f && f.previsao ? 'previsão '+fmtData(f.previsao) : ''].filter(Boolean).join(' · ')),
        pi.e && pi.e.porNome ? el('div',{class:'small muted'}, `Confirmado por ${pi.e.porNome} em ${fmtDH(pi.e.em)}`) : null),
      el('div',{class:'ent-st'}, chip,
        pode ? el('div',{class:'ent-acoes'},
          sit!=='ok' ? el('button',{class:'btn mini ok', onclick:()=>confirmarChegada(id,it,pi.q)}, 'Chegou tudo') : null,
          el('button',{class:'btn mini meio', title:'Chegou só uma parte: digite ao lado quanto chegou', onclick:()=>{ const i = qtdIn.tagName==='INPUT' ? qtdIn : qtdIn.querySelector('input'); if (i){ i.focus(); if (i.select) i.select(); } }}, 'Chegou pela metade'),
          !(pi.e && pi.ch===0) ? el('button',{class:'btn mini perigo', onclick:()=>confirmarChegada(id,it,0)}, 'Não chegou') : null,
          el('label',{class:'small ent-qtd'}, 'Chegou ', qtdIn, ` de ${fmtQ(pi.q)}`)) : null)));
  });
  p.append(lista);
  const notas = Array.isArray(d.notas) ? d.notas : [];
  const inp = el('input',{type:'file', accept:'application/pdf,image/*', capture:null, multiple:true, hidden:true, onchange:async e=>{ const fs=[...e.target.files]; e.target.value=''; await enviarNota(id,fs); }});
  p.append(el('div',{class:'anexos-mini notas'},
    el('div',{class:'barra'}, el('b',{}, 'Nota fiscal ou foto'), el('span',{class:'small muted'}, '(opcional)'), el('span',{class:'esp'}),
      pode ? [inp, el('button',{class:'btn mini', onclick:()=>inp.click()}, '+ Anexar')] : null),
    notas.length ? el('ul',{}, notas.map(a=>el('li',{}, '📄', el('a',{class:'link', href:'#', onclick:e=>{e.preventDefault(); abrirAnexo(a);}}, a.nome||'arquivo'),
        a.porNome ? el('span',{class:'small muted'}, a.porNome) : null,
        pode ? el('button',{class:'x', title:'Tirar o arquivo', 'aria-label':'Tirar o arquivo', onclick:()=>tirarNota(id,a)},'×') : null)))
      : el('span',{class:'small muted'}, 'Nenhum arquivo.')));
  return p;
}
/* ---------- PDF: mapa do UAU (cria a cotação) e orçamento do fornecedor (lê os preços) ---------- */
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';
const TESS = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
let pdfjsP = null, tessP = null;
function carregarPdfjs(){
  if (!pdfjsP) pdfjsP = import(PDFJS+'pdf.min.mjs').then(m=>{ m.GlobalWorkerOptions.workerSrc = PDFJS+'pdf.worker.min.mjs'; return m; }).catch(e=>{ pdfjsP=null; throw e; });
  return pdfjsP;
}
function carregarTesseract(){
  if (!tessP) tessP = (window.Tesseract ? Promise.resolve() : carregarScript(TESS)).then(()=>window.Tesseract).catch(e=>{ tessP=null; throw e; });
  return tessP;
}
async function abrirPdf(buf){ const lib = await carregarPdfjs(); return lib.getDocument({data:new Uint8Array(buf)}).promise; }
async function textoPaginas(pdf){
  const out = [];
  for (let n=1; n<=pdf.numPages; n++){
    const tc = await (await pdf.getPage(n)).getTextContent();
    out.push(tc.items.filter(i=>i.str && i.str.trim()).map(i=>({s:i.str.trim(), x:i.transform[4], y:i.transform[5], w:i.width||0})));
  }
  return out;
}
/* Junta os pedaços de texto do PDF em linhas (mesma altura), com 2 espaços onde há vão entre colunas. */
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

/* Mapa de Cotação impresso pelo UAU -> dados da cotação. paginas = [[{s,x,y,w}]] */
function montarMapaUAU(paginas){
  const todos = paginas.flat();
  const achar = re => todos.find(i=>re.test(i.s));
  const aoLado = re => { const r = achar(re); if (!r) return ''; const v = todos.filter(i=>i!==r && Math.abs(i.y-r.y)<3 && i.x>r.x).sort((a,b)=>a.x-b.x)[0]; return v ? v.s : ''; };
  const nc = achar(/^N[ºo°]\s*Cota/i);
  const itens = [], jaLidos = new Map();   // o UAU repete os itens em cada página quando os fornecedores não cabem numa só
  for (const its of paginas){
    const h = re => its.find(i=>re.test(i.s));
    const hIns = h(/^Insumo$/i), hUn = h(/^Unid/i), hQt = h(/^Quant/i);
    if (!hIns || !hUn || !hQt) continue;
    const hPo = h(/^Pr\.?\s*Or/i), hUlt = h(/^PRE[CÇ]O\s+[UÚ]LTIMA/i), hForn = h(/^FORNECEDOR/i);
    const fimY = (h(/^Total P[aá]g/i) || h(/^Obra\s*\//i) || {y:-1}).y;
    const xPo = hPo ? hPo.x : hQt.x+40;
    const hItem = h(/^Item$/i);
    const ehCod = i => Math.abs(i.x-hIns.x) < 15 && /^[A-Z]{0,4}\d{2,}$/i.test(i.s);
    // cada linha começa no nº do item (coluna "Item"); a linha de FRETE do UAU não tem insumo e fica fora
    const ancoras = its.filter(i=>i.y < hIns.y-5 && i.y > fimY+2 && (hItem ? i.x < hIns.x-3 && Math.abs(i.x-hItem.x) < 15 && /^\d+$/.test(i.s) : ehCod(i))).sort((a,b)=>b.y-a.y);
    ancoras.forEach((a,k)=>{
      const baixo = Math.max(k+1 < ancoras.length ? ancoras[k+1].y+2 : fimY+2, a.y-13);
      const bloco = its.filter(i=>i.y <= a.y+2 && i.y > baixo);
      const naLinha = bloco.filter(i=>Math.abs(i.y-a.y) < 3);
      const cod = naLinha.find(ehCod);
      if (!cod) return;
      const descricao = bloco.filter(i=>i.x >= Math.max(cod.x+cod.w, cod.x+20) && i.x < hUn.x-3).sort((p,q)=>q.y-p.y || p.x-q.x).map(i=>i.s).join(' ').replace(/\s+/g,' ').trim();
      const un = naLinha.find(i=>i.x >= hUn.x-5 && i.x < hQt.x-10);
      const qt = naLinha.find(i=>i.x >= hUn.x+15 && i.x < xPo+5 && /^[\d.]+,\d+$/.test(i.s));
      const it = {insumo:cod.s.toUpperCase(), descricao, unid:(un ? un.s : 'UN').toUpperCase(), quant: qt ? parseNum(qt.s) : 0};
      if (hUlt){
        const p = naLinha.find(i=>i.x >= hUlt.x-5 && i.x < hUlt.x+70 && /^[\d.]+,\d+$/.test(i.s));
        const dt = naLinha.find(i=>/^\d{2}\/\d{2}\/\d{4}$/.test(i.s));
        const fo = hForn ? naLinha.filter(i=>i.x >= hForn.x-5).map(i=>i.s).join(' ') : '';
        if (p && parseNum(p.s) > 0){ it.ultPreco = parseNum(p.s); if (dt) it.ultData = dataXls(dt.s); if (fo) it.ultFornecedor = fo; }
      }
      if (!it.descricao) return;
      const nItem = naLinha.find(i=>hItem && Math.abs(i.x-hItem.x) < 15 && /^\d+$/.test(i.s));
      const chave = (nItem ? nItem.s : '') + '|' + it.insumo + '|' + it.quant;
      const ja = jaLidos.get(chave);
      if (ja){ for (const k of ['ultPreco','ultData','ultFornecedor']) if (ja[k]==null && it[k]!=null) ja[k] = it[k]; return; }
      jaLidos.set(chave, it); itens.push(it);
    });
  }
  if (!itens.length) return null;
  const op = achar(/^Obra\s*\/\s*Pedidos/i);
  const obraTxt = op ? (todos.filter(i=>i.y < op.y-3 && i.y > op.y-16 && Math.abs(i.x-op.x) < 30)[0] || {}).s || '' : '';
  const ct = achar(/^Contato:/i);
  return {
    numero: parseInt(aoLado(/^N[ºo°]\s*Cota/i),10) || null,
    data: dataXls(aoLado(/^Data Cota/i)),
    empresa: nc ? ((todos.filter(i=>Math.abs(i.y-nc.y)<3 && i.x < nc.x-100).sort((a,b)=>a.x-b.x)[0]) || {}).s || '' : '',
    obra: obraTxt.replace(/:\s*[\d ,]+$/,'').replace(/^\d+[A-Z]*-\s*/i,'').trim(),
    comprador: ct ? ct.s.replace(/^Contato:\s*/i,'').trim() : '',
    itens };
}
function assuntoDosItens(itens){
  const cont = new Map();
  for (const it of itens){ const w = semAcentoMin(it.descricao).split(/[^a-z]+/).find(x=>x.length>2); if (w) cont.set(w, (cont.get(w)||0)+1); }
  const top = [...cont.entries()].sort((a,b)=>b[1]-a[1]).slice(0,3).map(([w])=>w[0].toUpperCase()+w.slice(1));
  return top.length ? top.join(', ') + (cont.size>3 ? ' e outros' : '') : 'Importada do UAU';
}
/* Entrada única para criar pelo mapa: recebe o PDF como File (seletor ou arrastar) ou Blob + nome
   (o PDF baixado da pasta "1 Mapas de cotação" do Drive, origem = {drive}). Lê, confere e cria. */
async function novaPorPdf(blob, nome, origem){
  if (NOVA.fase==='lendo') return;
  nome = nome || blob.name || 'mapa.pdf';
  NOVA.origem = origem || {arquivo: blob};   // de onde veio o PDF: {drive: arquivo do Drive} ou {arquivo: File do computador}
  const falha = msg => { NOVA.fase='erro'; NOVA.msg=msg; NOVA.pend=null; render(); };
  if (!/pdf/i.test(blob.type||'') && !/\.pdf$/i.test(nome)) return falha(`"${nome}" não é PDF. Escolha o PDF do mapa de cotação do UAU.`);
  NOVA.fase='lendo'; NOVA.msg='Lendo o mapa…'; NOVA.arq=nome; NOVA.pend=null; render();
  let m;
  try { m = montarMapaUAU(await textoPaginas(await abrirPdf(await blob.arrayBuffer()))); }
  catch(e){ return falha(`Não foi possível abrir "${nome}": ${e.message||e}. Nada foi criado.`); }
  if (!m || !m.numero) return falha(`"${nome}" não é um mapa de cotação do UAU: não achei o nº da cotação e os itens. Use o PDF "Mapa de Cotação" impresso pelo UAU. Nada foi criado.`);
  if (abrirSeJaExiste(m.numero)) return;
  // a obra do mapa tem de bater com a escolhida (mesma regra da coluna do orçamento)
  const oidPdf = obraDaCotacao({obra:m.obra, empresa:m.empresa});
  if (NOVA.obra && oidPdf!==NOVA.obra){
    NOVA.fase='aviso'; NOVA.pend={m, nome, oidPdf, nomePdf: nomeObra(oidPdf) || m.obra || m.empresa || 'sem nome'}; render(); return;
  }
  await gravarDeMapa(m, nome);
}
function abrirSeJaExiste(numero){
  const ja = [...S.docs.entries()].find(([,d])=>Number(d.numero)===numero);
  if (!ja) return false;
  novaReset(); S.novaAberta=false; toast(`A cotação nº ${numero} já existe. Abri ela.`);
  if (location.hash==='#cot-'+ja[0]) render(); else location.hash='cot-'+ja[0];
  return true;
}
/* Grava a cotação com os dados do mapa (sempre a obra do PDF). outraObra = nome da obra escolhida, quando era diferente. */
async function gravarDeMapa(m, nome, outraObra){
  if (abrirSeJaExiste(m.numero)) return;
  const origem = NOVA.origem;
  NOVA.fase='lendo'; NOVA.msg='Criando a cotação…'; render();
  try {
    const id = novoId('c'), agora = new Date().toISOString();
    const forn = {}, precos = {}, itens = {};
    for (let i=1;i<=3;i++){ const fid=novoId('f')+i; forn[fid]={ordem:i, nome:'', codigo:'', contato:'', pagamento:'', entrega:'', frete:0}; precos[fid]={}; }
    m.itens.forEach((it,k)=>{ itens[novoId('i')+k] = Object.assign({ordem:k+1}, it); });
    const log = `Criou pelo mapa do UAU (${nome}, ${m.itens.length} itens)` + (outraObra ? ` — a obra escolhida era ${outraObra}; ficou a do mapa` : '');
    const doc = { numero: m.numero, data: m.data || hoje(), comprador: m.comprador || ((S.me&&S.me.nome)||''), assunto: assuntoDosItens(m.itens),
      empresa: m.empresa, obra: m.obra, observacoes:'', status:'cotando', itens, fornecedores:forn, precos, escolha:{}, aprovacoes:{}, anexos:{},
      criadoPor:quem().por, criadoEm:agora, atualizadoEm:agora, historico:[Object.assign({em:agora, texto:log}, quem())] };
    const mapaPdf = await driveMapaDaNova(m, origem, obraDaCotacao({obra:m.obra, empresa:m.empresa}) || NOVA.obra);   // PDF do mapa no Drive (null = sem Drive)
    if (mapaPdf) doc.mapaPdf = mapaPdf;
    const {error} = await sb.from('cotacoes').insert({id, doc});
    if (error){ NOVA.fase='erro'; NOVA.msg=msgErro(error); render(); return; }
    S.docs.set(id, doc); novaReset(); S.novaAberta=false; location.hash='cot-'+id;
    toast(`Cotação nº ${doc.numero} criada com ${m.itens.length} itens. Anexe o PDF de cada fornecedor e clique em "Ler preços".`);
  } catch(e){ NOVA.fase='erro'; NOVA.msg='Não foi possível criar: '+(e.message||e); render(); }
}
/* nome antigo, mantido para quem já chama */
function criarDeMapa(file){ return novaPorPdf(file, file.name); }

/* Linhas de produto do orçamento do fornecedor: termina com quantidade, preço unitário e total (com ou sem R$). */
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
/* Quantos "por unidade" o item tem: rolo "25M" = 25 metros, "100M" = 100 metros. O fornecedor às vezes cota em metro. */
const fatorUnid = it => { const m = /^(\d+(?:[.,]\d+)?)\s*(m|mt|mts|metros?)$/i.exec(String(it && it.unid || '').trim()); const n = m ? parseNum(m[1]) : 1; return n > 1 ? n : 1; };
const qtdBate = (q, it) => { const Q = Number(it && it.quant); if (!(Q > 0) || !(q > 0)) return false; const f = fatorUnid(it); return Math.abs(q-Q) < 1e-6 || (f > 1 && Math.abs(q-Q*f) < 1e-6); };
/* Separa palavras grudadas pela leitura da imagem: "JoelhoTigreEsgotoPVC45º75mm" -> "Joelho Tigre Esgoto PVC 45º 75 mm". */
const descSolta = s => String(s||'').replace(/([a-zà-ú])([A-ZÀ-Ú])/g,'$1 $2').replace(/([A-Za-zÀ-ú])(\d)/g,'$1 $2').replace(/(\d)([A-Za-zÀ-ú])/g,'$1 $2').replace(/([º°])(\d)/g,'$1 $2');
/* Bitola: o mapa fala em polegada (3/4, 1.1/4, 1") e o fornecedor em mm (25MM, 32MM, DN 40). Cada medida vira a(s) polegada(s)
   que ela pode ser (40 mm é 1.1/4" no soldável e 1.1/2" no esgoto). "2,5MM²"/"2,50MM2" é seção de cabo: não conta. */
const MM_POL = {15:['1/2'], 16:['1/2'], 20:['1/2'], 25:['3/4'], 32:['1'], 40:['1.1/4','1.1/2'], 50:['1.1/2','2'], 60:['2'], 75:['2.1/2','3'], 85:['3'], 100:['4'], 110:['4'], 150:['6']};
function bitolas(s){
  const t = semAcentoMin(s).replace(/(\d),(\d)/g,'$1.$2'), out = new Set();
  for (const m of t.matchAll(/(?<![\d.\/])(?:(\d)[.\s-])?(\d{1,2})\/(2|4|8|16)(?![\d\/])/g)) out.add((m[1] ? m[1]+'.' : '')+m[2]+'/'+m[3]);
  for (const m of t.matchAll(/(?<![\d.\/])(\d{1,2})\s*(?:"|''|pol\b|polegadas?\b)/g)) out.add(String(Number(m[1])));
  for (const m of t.matchAll(/(?<![\d.])(\d{2,3})\s*mm(?![²2a-z])/g)) (MM_POL[m[1]]||[]).forEach(p=>out.add(p));
  for (const m of t.matchAll(/\bdn\s*(\d{2,3})\b/g)) (MM_POL[m[1]]||[]).forEach(p=>out.add(p));
  return out;
}
/* mesma bitola soma, bitola diferente tira; "ELETRODUTO 1 - PAREDE" (1 sem aspas) vale como 1" se o outro lado for 32MM */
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
async function lerPdfFornecedor(blob, passo){
  const ehImg = /^image\//.test(blob.type||'');
  let texto = '', ocr = false;
  if (!ehImg){
    passo('Abrindo o PDF…');
    const pdf = await abrirPdf(await blob.arrayBuffer());
    texto = linhasDoTexto(await textoPaginas(pdf)).join('\n');
    if (linhasFornecedor(texto).linhas.length < 2){
      ocr = true;
      const T = await carregarTesseract();
      passo('O PDF é imagem: preparando a leitura (a 1ª vez baixa uns 15 MB)…');
      const w = await T.createWorker('por');
      try {
        await w.setParameters({preserve_interword_spaces:'1', tessedit_pageseg_mode:'4'});
        texto = '';
        for (let n=1; n<=pdf.numPages; n++){
          passo(`Lendo a página ${n} de ${pdf.numPages}…`);
          const pg = await pdf.getPage(n), vp = pg.getViewport({scale:2.8});
          const cv = document.createElement('canvas'); cv.width = Math.ceil(vp.width); cv.height = Math.ceil(vp.height);
          const cx = cv.getContext('2d'); cx.fillStyle='#fff'; cx.fillRect(0,0,cv.width,cv.height);
          await pg.render({canvasContext:cx, viewport:vp}).promise;
          texto += (await w.recognize(cv)).data.text + '\n';
        }
      } finally { await w.terminate(); }
    }
  } else {
    ocr = true;
    const T = await carregarTesseract();
    passo('Lendo a imagem (a 1ª vez baixa uns 15 MB)…');
    const w = await T.createWorker('por');
    try { await w.setParameters({preserve_interword_spaces:'1', tessedit_pageseg_mode:'4'}); texto = (await w.recognize(blob)).data.text; }
    finally { await w.terminate(); }
  }
  return Object.assign(linhasFornecedor(texto, ocr), {ocr, texto});
}
async function lerAnexo(id, f, a){
  const tk = novoId('l');
  S.leitura = {tk, id, fid:f.id, arquivo:a.nomeOriginal||a.nome, fase:'lendo', msg:'Baixando o arquivo…'};
  render(); setTimeout(()=>{ const s=document.getElementById('leitura'); if(s) s.scrollIntoView({behavior:'smooth', block:'start'}); }, 50);
  const vivo = () => S.leitura && S.leitura.tk===tk;
  const passo = msg => { if (vivo()){ S.leitura.msg = msg; agendar(); } };
  try {
    const blob = await baixarArquivo(a);   // Drive (js/drive.js) ou, se antigo, Supabase
    const r = await lerPdfFornecedor(blob, passo);
    if (!vivo()) return;
    if (!r.linhas.length){ Object.assign(S.leitura, {fase:'erro', msg:'Não achei linhas de produto com quantidade, preço e total neste arquivo. Lance os preços à mão em "Editar preços e itens".'}); render(); return; }
    const d = S.docs.get(id) || {};
    const itens = Object.entries(d.itens||{}).filter(([,v])=>v).map(([iid,v])=>Object.assign({id:iid}, v)).sort((x,y)=>(x.ordem||0)-(y.ordem||0));
    const casa = casarLinhas(r.linhas, itens);
    r.linhas.forEach((l,k)=>l.item = casa[k]);
    Object.assign(S.leitura, {fase:'pronto', linhas:r.linhas, total:r.total, subtotal:r.subtotal, desconto:r.desconto, frete:r.frete, ocr:r.ocr});
    render();
  } catch(e){ if (vivo()){ Object.assign(S.leitura, {fase:'erro', msg:'Não foi possível ler: '+(e.message||e)}); render(); } }
}
/* Preço por item: soma dos totais ÷ soma das quantidades das linhas ligadas a ele (bate com o total do fornecedor). */
function precosDaLeitura(L){
  const por = new Map();
  for (const l of L.linhas||[]){ if (!l.item) continue; const p = por.get(l.item) || {q:0, t:0, n:0, u:l.u}; p.q += l.q; p.t += l.ok ? l.t : r2(l.q*l.u); p.n++; por.set(l.item, p); }
  const out = {};
  const itensDoc = ((S.docs.get(L.id)||{}).itens) || {};
  for (const [iid,p] of por){
    // cotou em metro um item em rolo ("25M"): 225 m de um item de 9 rolos → preço do rolo = total ÷ 9
    const it = itensDoc[iid], Q = Number(it && it.quant), f = fatorUnid(it);
    const emMetro = f > 1 && Q > 0 && Math.abs(p.q - Q*f) < 1e-6;
    out[iid] = emMetro ? Math.round(p.t/Q*10000)/10000 : p.q>0 ? Math.round(p.t/p.q*10000)/10000 : p.u;
  }
  return out;
}
function nomeDoArquivo(nome){
  const padrao = / - ORC - (.+?) - rev\d+/i.exec(String(nome||''));   // "P13-COT-567 - ORC - LUXCENTER - rev0 - 2026-12-14.pdf"
  if (padrao) return padrao[1].trim();
  return String(nome||'').replace(/\.[a-z0-9]+$/i,'').replace(/^(cot(a[cç][aã]o)?|or[cç](amento)?)[\s._-]+/i,'').replace(/[\s._-]+\d[\d\s._/-]*$/,'').replace(/[_]+/g,' ').trim();
}
async function gravarLeitura(id, M){
  const L = S.leitura; if (!L) return;
  const precos = precosDaLeitura(L);
  const n = Object.keys(precos).length;
  if (!n){ toast('Nenhuma linha ligada a item da cotação.'); return; }
  const f = M.forns.find(x=>x.id===L.fid);
  const rv = revisaoDaLeitura(S.docs.get(id)||{}, L.fid, precos);   // coluna já tinha preço: é revisão
  const patch = {precos:{[L.fid]: rv ? Object.assign(Object.fromEntries(rv.some.map(iid=>[iid,null])), precos) : precos}};
  const fp = {};
  if (f && !String(f.nome||'').trim()){ const nm = nomeDoArquivo(L.arquivo); if (nm) fp.nome = nm.toUpperCase(); }
  if (rv){ fp.rev = rv.n; fp.revisoes = listaRevisoes(f).concat([{n:rv.n, em:new Date().toISOString(), porNome:quem().porNome, arquivo:L.arquivo, antes:rv.antes}]).slice(-30); }
  if (Object.keys(fp).length) patch.fornecedores = {[L.fid]:fp};
  const nomeF = curto((f&&f.nome)||fp.nome||'fornecedor');
  S.leitura = null;
  await salvar(id, patch, rv ? `Revisão ${rv.n} do orçamento de ${nomeF} (${L.arquivo})` : `Leu ${n} preços do arquivo ${L.arquivo}`);
  toast(rv ? `Revisão ${rv.n} gravada na coluna de ${nomeF}: ${rv.mudou.length} ${rv.mudou.length===1?'preço mudou':'preços mudaram'}${rv.some.length ? `, ${rv.some.length} ${rv.some.length===1?'ficou':'ficaram'} sem preço` : ''}.`
           : `${n} preços gravados na coluna de ${nomeF}. Confira no mapa.`);
}
function painelLeitura(id, d, M){
  const L = S.leitura, f = M.forns.find(x=>x.id===L.fid);
  const novos = L.fase==='pronto' ? precosDaLeitura(L) : {};
  const rvL = revisaoDaLeitura(d, L.fid, novos);   // null = 1ª leitura da coluna
  const sec = el('section',{class:'painel leitura'+(rvL?' revisao':''), id:'leitura'});
  sec.append(el('div',{class:'barra'},
    el('h3',{style:'margin:0'}, rvL ? `Revisão ${rvL.n} do orçamento` : `Preços lidos de "${L.arquivo}"`, f && f.nome ? ` · ${curto(f.nome)}` : '',
      rvL ? el('span',{class:'small muted', style:'font-weight:400'}, ` · "${L.arquivo}"`) : null),
    el('span',{class:'esp'}),
    el('button',{class:'btn mini', onclick:()=>{S.leitura=null; render();}}, L.fase==='lendo' ? 'Parar' : 'Fechar')));
  if (L.fase!=='pronto'){ sec.append(el('p',{class: L.fase==='erro' ? 'aviso' : 'muted'}, L.msg||'')); return sec; }
  const itens = M.itens;
  const porId = new Map(itens.map(it=>[it.id, it]));
  const qLig = new Map();
  for (const l of L.linhas) if (l.item) qLig.set(l.item, (qLig.get(l.item)||0) + l.q);
  const tb = el('tbody');
  L.linhas.forEach((l,k)=>{
    const it = porId.get(l.item);
    const avisos = [];
    if (!l.ok) avisos.push('quant. × preço não fecha com o total: confira a leitura');
    if (it && !qtdBate(qLig.get(l.item)||0, it)) avisos.push(`a cotação pede ${fmtQ(Number(it.quant))} ${it.unid||''}`);
    else if (it && fatorUnid(it) > 1 && Math.abs((qLig.get(l.item)||0) - Number(it.quant)) > 1e-6) avisos.push(`cotado em metro: ${fmtQ(qLig.get(l.item))} m = ${fmtQ(Number(it.quant))} × ${it.unid}; o preço vai por ${it.unid}`);
    const sel = el('select',{'aria-label':'Item da cotação', onchange:e=>{ l.item = e.target.value; render(); }},
      el('option',{value:''}, '— não usar (não está na cotação) —'),
      itens.map(x=>el('option',{value:x.id, selected: x.id===l.item ? true : null}, `${x.insumo ? x.insumo+' · ' : ''}${x.descricao} (${fmtQ(Number(x.quant))} ${x.unid||''})`)));
    const muda = rvL && l.item && Object.prototype.hasOwnProperty.call(rvL.antes, l.item);
    tb.append(el('tr',{class: !l.item ? 'fora' : muda ? 'muda' : ''},
      el('td',{class:'small muted'}, l.cod||''),
      el('td',{}, l.desc),
      el('td',{class:'num'}, fmtQ(l.q)),
      el('td',{class:'num'}, fmtU(l.u)),
      el('td',{class:'num'}, fmtR(l.t)),
      el('td',{}, sel, avisos.length ? el('div',{class:'small aviso-txt'}, '⚠ '+avisos.join(' · ')) : null),
      rvL ? el('td',{class:'num de-para'}, !l.item ? '' : muda ? deParaRevisao(rvL.de(l.item), novos[l.item]) : el('span',{class:'muted small'}, 'igual')) : null));
  });
  const usadas = L.linhas.filter(l=>l.item);
  const somaUs = r2(usadas.reduce((s,l)=>s+l.t,0)), somaTudo = r2(L.linhas.reduce((s,l)=>s+l.t,0));
  const semPreco = itens.filter(it=>!usadas.some(l=>l.item===it.id));
  const jaTem = Object.keys(precosDaLeitura(L)).filter(iid=>d.precos && d.precos[L.fid] && typeof d.precos[L.fid][iid]==='number').length;
  const notas = [];
  notas.push(`${usadas.length} de ${L.linhas.length} linhas ligadas a ${new Set(usadas.map(l=>l.item)).size} de ${itens.length} itens da cotação.`);
  if (L.total!=null) notas.push(Math.abs(L.total-somaTudo) <= 0.05
    ? `A soma das linhas (R$ ${fmtR(somaTudo)}) bate com o total do PDF: os preços já estão com o desconto.`
    : `Soma das linhas R$ ${fmtR(somaTudo)} × total do PDF R$ ${fmtR(L.total)}${L.desconto ? ` (desconto de R$ ${fmtR(L.desconto)} no rodapé)` : ''}: confira se o desconto entra nos preços.`);
  if (L.frete) notas.push(`O PDF tem frete de R$ ${fmtR(L.frete)}: lance na linha Frete.`);
  if (semPreco.length) notas.push(`Sem preço deste fornecedor: ${semPreco.map(it=>it.insumo||it.descricao).join(', ')}.`);
  if (rvL){
    notas.push(`Revisão ${rvL.n}: ${rvL.mudou.length ? `${rvL.mudou.length} ${rvL.mudou.length>1?'preços mudam':'preço muda'} em relação ao que está na coluna (veja "Antes → agora")` : 'nenhum preço muda'}.`);
    if (rvL.some.length) notas.push(`Não ${rvL.some.length>1?'vieram':'veio'} nesta revisão e ${rvL.some.length>1?'ficam':'fica'} como "não cotou": ${rvL.some.map(iid=>{ const it=itens.find(x=>x.id===iid); return (it ? it.insumo||it.descricao : iid)+' (antes '+fmtU(rvL.de(iid))+')'; }).join(', ')}.`);
  } else if (jaTem) notas.push(`${jaTem} ${jaTem>1?'itens já tinham':'item já tinha'} preço nesta coluna e ${jaTem>1?'serão trocados':'será trocado'}.`);
  if (L.ocr) notas.push('O PDF é imagem: os números foram lidos da figura. As linhas com ⚠ merecem uma olhada no PDF.');
  sec.append(el('p',{class:'small muted', style:'margin:4px 0 8px'}, 'Cada linha do PDF já vem ligada ao item mais parecido (nome e quantidade). Troque onde estiver errado e grave.'));
  sec.append(el('div',{class:'rolar'}, el('table',{},
    el('thead',{}, el('tr',{}, el('th',{},'Cód.'), el('th',{},'No PDF do fornecedor'), el('th',{class:'num'},'Quant.'), el('th',{class:'num'},'Preço un.'), el('th',{class:'num'},'Total'), el('th',{},'Item da cotação'), rvL ? el('th',{class:'num'},'Antes → agora') : null)),
    tb)));
  sec.append(el('ul',{class:'notas small'}, notas.map(t=>el('li',{}, t))));
  sec.append(el('div',{class:'barra'},
    el('span',{class:'small'}, `Total das linhas usadas: `, el('b',{}, 'R$ '+fmtR(somaUs))),
    el('span',{class:'esp'}),
    el('button',{class:'btn', onclick:()=>{S.leitura=null; render();}}, 'Cancelar'),
    el('button',{class:'btn pri', disabled: usadas.length ? null : true, onclick:()=>gravarLeitura(id, M)},
      rvL ? `Gravar a revisão ${rvL.n} (${new Set(usadas.map(l=>l.item)).size} preços)` : `Gravar ${new Set(usadas.map(l=>l.item)).size} preços na coluna ${f && f.nome ? 'de '+curto(f.nome) : 'deste fornecedor'}`)));
  return sec;
}
/* "de → para" no painel de conferência da revisão */
function deParaRevisao(de, para){
  return el('span',{class:'antes'+(de==null||para==null ? '' : para<de ? ' baixou' : ' subiu')}, (de==null ? 'não cotava' : fmtU(de))+' → '+(para==null ? 'não cotou' : fmtU(para)));
}

/* ---------- links para o fornecedor preencher ---------- */
function pedirConvites(id, forcar){
  if (!sb || !S.me) return;
  if (!forcar && (S.convites.has(id) || S.convPedindo.has(id))) return;
  S.convPedindo.add(id);
  sb.from('convites').select('token, forn_id, criado_em, criado_por_nome, expira_em, visto_em, respondido_em, respostas, cancelado')
    .eq('cotacao_id', id).order('criado_em', {ascending:true}).then(({data, error})=>{
      S.convPedindo.delete(id);
      if (error){ S.convites.set(id, {erro: /convites|schema cache|does not exist/i.test(error.message||'') ? 'falta-tabela' : error.message}); agendar(); return; }
      S.convites.set(id, data||[]); agendar();
    });
}
function linkDe(token){
  const base = location.origin + location.pathname.replace(/[^/]*$/, '');
  return base + 'fornecedor.html#' + token;
}
function novoToken(){
  const b = new Uint8Array(18); crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
async function copiar(txt, msg){
  try { await navigator.clipboard.writeText(txt); toast(msg || 'Link copiado.'); }
  catch(_){ window.prompt('Copie o link:', txt); }
}
async function gerarLink(id, f){
  const token = novoToken();
  const {error} = await sb.from('convites').insert({token, cotacao_id:id, forn_id:f.id, criado_por_nome: quem().porNome});
  if (error){ toast(msgErro(error)); return null; }
  pedirConvites(id, true);
  return token;
}
function textoWhats(d, f, token, nItens){
  const ate = new Date(Date.now()+15*86400000).toLocaleDateString('pt-BR');
  return `Olá${f.vendedor?' '+f.vendedor:''}! Aqui é da ZR3 Empreendimentos.\n`
    + `Pedimos cotação nº ${d.numero}${d.assunto?' - '+d.assunto:''} (${nItens} ${nItens>1?'itens':'item'}).\n`
    + `Preencha os preços por este link, direto no celular:\n${linkDe(token)}\n`
    + `O link vale até ${ate}. Obrigado!`;
}
function foneWhats(f){
  let n = String(f.telefone || f.contato || '').replace(/\D/g,'');
  if (n.length===10 || n.length===11) n = '55'+n;
  return (n.length===12 || n.length===13) && n.startsWith('55') ? n : '';
}
function abrirWhats(d, f, token, nItens){
  const fone = foneWhats(f);
  window.open(`https://wa.me/${fone}?text=${encodeURIComponent(textoWhats(d,f,token,nItens))}`, '_blank', 'noopener');
}
async function convidarNovo(id, d, M){
  const fid = await novaColunaFornecedor(id, M.forns, 'Abriu coluna para um fornecedor novo preencher pelo link');
  const token = await gerarLink(id, {id:fid});
  if (token) copiar(textoWhats(d, {}, token, M.itens.length), 'Link do fornecedor novo copiado com a mensagem. É só colar no WhatsApp dele.');
}
async function cancelarLink(id, cv){
  const {error} = await sb.from('convites').update({cancelado:true}).eq('token', cv.token);
  if (error){ toast(msgErro(error)); return; }
  pedirConvites(id, true); toast('Link cancelado. O fornecedor não consegue mais abrir.');
}
function painelLinks(id,d,M){
  const p = el('section',{class:'painel links'}, el('h3',{},'Link para o fornecedor preencher'));
  const lista = S.convites.get(id);
  if (lista && lista.erro==='falta-tabela'){ p.append(el('div',{class:'aviso'}, 'Falta criar a parte de links no banco: rode o arquivo supabase/fornecedor.sql no SQL Editor do Supabase.')); return p; }
  if (lista && lista.erro){ p.append(el('div',{class:'aviso'}, 'Não foi possível ler os links: '+lista.erro)); return p; }
  if (!lista){ p.append(el('p',{class:'muted'},'Carregando…')); return p; }
  const aberto = stKey(d)==='cotando' && pode('montar');
  p.append(el('p',{class:'small muted', style:'margin:-4px 0 0'}, stKey(d)==='cotando'
    ? 'O fornecedor abre no celular, digita preço, marca, frete, pagamento e prazo, e cai direto na coluna dele. Ele não vê os outros preços.'
    : 'Os links param de aceitar preço quando a cotação sai de "Em cotação".'));
  const agora = Date.now();
  for (const f of M.forns){
    const cvs = lista.filter(c=>c.forn_id===f.id);
    const cv = cvs.filter(c=>!c.cancelado && new Date(c.expira_em).getTime()>agora).pop();
    let st;
    if (f.respondeuEm) st = el('span',{class:'chip st-aprovada'}, '✓ respondeu '+fmtDH(f.respondeuEm));
    else if (cv && cv.visto_em) st = el('span',{class:'chip st-aprovacao'}, 'abriu '+fmtDH(cv.visto_em));
    else if (cv) st = el('span',{class:'chip st-cotando'}, 'link criado '+fmtDH(cv.criado_em));
    else st = el('span',{class:'small muted'}, cvs.length ? 'link cancelado ou vencido' : 'sem link');
    const acoes = el('div',{class:'acoes-link'});
    if (aberto){
      if (cv){
        acoes.append(el('button',{class:'btn mini pri', onclick:()=>abrirWhats(d,f,cv.token,M.itens.length)}, 'WhatsApp'),
          el('button',{class:'btn mini', onclick:()=>copiar(textoWhats(d,f,cv.token,M.itens.length), 'Mensagem com o link copiada.')}, 'Copiar'),
          el('button',{class:'btn mini', title:'O link deixa de funcionar', onclick:()=>cancelarLink(id,cv)}, 'Cancelar'));
      } else {
        acoes.append(el('button',{class:'btn mini pri', onclick:async()=>{ const t=await gerarLink(id,f); if(t) copiar(textoWhats(d,f,t,M.itens.length), 'Link criado e copiado com a mensagem.'); }}, 'Gerar link'));
      }
    }
    p.append(el('div',{class:'l-link'},
      el('div',{class:'l-nome'}, el('b',{}, f.nome ? curto(f.nome) : (f.nomeInformado ? curto(f.nomeInformado) : 'Fornecedor novo')), st),
      acoes));
  }
  if (aberto) p.append(el('button',{class:'btn mini', style:'justify-self:start', onclick:()=>convidarNovo(id,d,M)}, '+ Convidar outro fornecedor'));
  return p;
}

/* ---------- ações ---------- */
/* ---------- ações das etapas ---------- */
const listaNomes = fs => fs.map(f=>curto(f.nome)||'fornecedor').join(', ');
function enviarAprovacao(id,d,M){
  if (!M.itens.length){ toast('Lance pelo menos um item.'); return; }
  if (M.semPreco){ toast(`Falta preço em ${M.semPreco} ${M.semPreco>1?'itens':'item'}.`); return; }
  S.editando=false;
  const esc = {}; for (const it of M.itens) esc[it.id]=M.porItem[it.id].esc;
  const oid = obraDaCotacao(d);        // grava a obra: o banco usa para o engenheiro só confirmar a obra dele
  mudarEtapa(id, 'aprovacao', 'Enviou a cotação para a diretoria aprovar (R$ '+fmtR(M.totalEsc)+')', Object.assign({escolha:esc}, oid ? {obraId:oid} : {}));
}
function aprovarCotacao(id,d,M){ mudarEtapa(id, 'aprovada', 'Aprovou a cotação (R$ '+fmtR(M.totalEsc)+')'); }
function aprovarOC(id,d,M){ mudarEtapa(id, 'oc_aprovada', 'Aprovou a OC ('+usadosDe(M).map(f=>numOC(f)).filter(Boolean).join(', ')+')'); }
function devolver(id, oc, motivo){
  mudarEtapa(id, oc ? 'oc' : 'cotando', (oc ? 'Devolveu a OC para Compras: ' : 'Devolveu a cotação para Compras: ')+motivo, {motivo});
}
function enviarOC(id,d,M){
  const us = usadosDe(M);
  if (!us.length){ toast('Nenhum fornecedor escolhido.'); return; }
  const semN = us.filter(f=>!String(numOC(f)).trim());
  if (semN.length){ toast('Falta o nº da OC de '+listaNomes(semN)+'.'); return; }
  const oid = d.obraId ? null : obraDaCotacao(d);
  mudarEtapa(id, 'oc_aprovacao', 'Enviou a OC para a diretoria aprovar (OC '+us.map(f=>numOC(f)).join(', ')+')', oid ? {obraId:oid} : {});
}
function marcarPedido(id,d,M){
  const us = usadosDe(M);
  const semPdf = us.filter(f=>!(Array.isArray(f.ocAnexos) && f.ocAnexos.length));
  if (semPdf.length){ toast('Anexe o PDF da OC gerada no UAU de '+listaNomes(semPdf)+'.'); return; }
  const semPrev = us.filter(f=>!f.previsao);
  if (semPrev.length){ toast('Falta a previsão de entrega de '+listaNomes(semPrev)+'.'); return; }
  const semData = us.filter(f=>!f.pedidoEm);
  if (semData.length) salvar(id, {fornecedores:Object.fromEntries(semData.map(f=>[f.id,{pedidoEm:hoje()}]))});   // sem data = hoje
  const prev = us.map(f=>f.previsao).sort();
  mudarEtapa(id, 'pedido', 'Fez o pedido ao fornecedor (previsão de entrega '+fmtData(prev[prev.length-1])+')');
}
/* chegada: grava a quantidade que chegou; o banco calcula se ficou parcial ou concluída */
function textoChegada(d, novas){
  const M = modelo(Object.assign({}, d, {entregas:Object.assign({}, d.entregas||{}, novas)}));
  const E = entregaDe(Object.assign({}, d, {entregas:Object.assign({}, d.entregas||{}, novas)}), M);
  return E.completa ? ' Tudo chegou: compra concluída.' : '';
}
function confirmarChegada(id, it, qtd){
  const d = S.docs.get(id); if (!d) return;
  if (!(qtd>=0)){ toast('Digite quanto chegou (0 ou mais).'); return; }
  const q = Number(it.quant)||0;
  if (qtd > q) toast(`Atenção: ${fmtQ(qtd)} é mais do que foi comprado (${fmtQ(q)}).`);
  const novo = {[it.id]: Object.assign({qtd, em:new Date().toISOString()}, quem())};
  const txt = qtd>=q ? `Chegou tudo de ${it.descricao||'item'} (${fmtQ(q)} ${it.unid||''})` : qtd===0 ? `Não chegou ${it.descricao||'item'}` : `Chegou pela metade ${it.descricao||'item'}: ${fmtQ(qtd)} de ${fmtQ(q)} ${it.unid||''}`;
  salvar(id, {entregas:novo}, txt + textoChegada(d, novo));
}
function confirmarTudo(id,d,M){
  const E = entregaDe(d, M), agora = new Date().toISOString(), novas = {};
  for (const it of M.itens) if (!E.porItem[it.id].ok) novas[it.id] = Object.assign({qtd:Number(it.quant)||0, em:agora}, quem());
  if (!Object.keys(novas).length) return;
  salvar(id, {entregas:novas}, `Confirmou que chegou tudo (${Object.keys(novas).length} ${Object.keys(novas).length>1?'itens':'item'}).` + textoChegada(d, novas));
}
async function excluir(id){
  const {data:arqs} = await sb.storage.from('anexos').list(id, {limit:1000});
  // os anexos ficam em <cotação>/<fornecedor>/<arquivo>
  const caminhos = [];
  for (const pasta of (arqs||[])){
    const {data:dentro} = await sb.storage.from('anexos').list(id+'/'+pasta.name, {limit:1000});
    for (const a of (dentro||[])) caminhos.push(`${id}/${pasta.name}/${a.name}`);
  }
  if (caminhos.length) await sb.storage.from('anexos').remove(caminhos);
  const {error} = await sb.from('cotacoes').delete().eq('id', id);
  if (error){ toast(msgErro(error)); return; }
  S.docs.delete(id); S.confirmarExcluir=false; location.hash=''; toast('Cotação apagada.');
}
/* sobe arquivos para a pasta "anexos" (<cotação>/<pasta>/<arquivo>) e devolve a lista para gravar no documento */
async function subirArquivos(id, pasta, arquivos, info){
  const ok = arquivos.filter(a=>/pdf|image\//i.test(a.type) || /\.(pdf|png|jpe?g|webp|heic)$/i.test(a.name));
  if (!ok.length){ toast('Só PDF ou imagem.'); return []; }
  const novos = [];
  for (const file of ok){
    if (file.size > 32*1024*1024){ toast(`${file.name} passa de 32 MB.`); continue; }
    toast('Enviando '+file.name+'…');
    if (info && await driveLigadoAgora()){ const r = await driveSubir(id, file, info); if (r){ novos.push(r); continue; } }   // Google Drive (js/drive.js)
    const seguro = file.name.normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/[^A-Za-z0-9._-]+/g,'_').slice(-80);
    const caminho = `${id}/${pasta}/${Date.now()}-${seguro}`;
    const {error} = await sb.storage.from('anexos').upload(caminho, file, {contentType: file.type || 'application/pdf', upsert:false});
    if (error){ toast('Não foi possível anexar '+file.name+': '+error.message); continue; }
    novos.push({caminho, nome:file.name, tam:file.size});
  }
  return novos;
}
async function enviarAnexos(id,f,arquivos){
  if (!pode('montar')){ toast('O seu acesso não anexa orçamentos.'); return []; }
  const novos = await subirArquivos(id, f.id, arquivos, {tipo:'orcamento', fid:f.id});
  if (!novos.length) return [];
  const d = S.docs.get(id)||{}; const atual = Array.isArray((d.anexos||{})[f.id]) ? d.anexos[f.id] : [];
  await salvar(id,{anexos:{[f.id]: atual.concat(novos)}}, `Anexou ${novos.map(n=>n.nome).join(', ')} (${curto(f.nome)})`);
  toast(novos.length>1 ? `${novos.length} arquivos anexados.` : 'Anexado.');
  return novos;   // quem chamou pode ler o anexo novo na hora (ver carregarNaColuna)
}
async function enviarPdfOC(id,f,arquivos){
  const novos = await subirArquivos(id, 'oc-'+f.id, arquivos, {tipo:'oc', fid:f.id});
  if (!novos.length) return;
  const d = S.docs.get(id)||{}; const ff = (d.fornecedores||{})[f.id]||{};
  const atual = Array.isArray(ff.ocAnexos) ? ff.ocAnexos : [];
  await salvar(id,{fornecedores:{[f.id]:{ocAnexos: atual.concat(novos)}}}, `Anexou o PDF da OC de ${curto(f.nome)}: ${novos.map(n=>n.nome).join(', ')}`);
  toast('PDF da OC anexado.');
}
async function tirarPdfOC(id,f,a){
  if (!(await tirarDoArmazem(a))) return;
  const d = S.docs.get(id)||{}; const ff = (d.fornecedores||{})[f.id]||{};
  const atual = Array.isArray(ff.ocAnexos) ? ff.ocAnexos : [];
  salvar(id,{fornecedores:{[f.id]:{ocAnexos: atual.filter(x=>chaveAnx(x)!==chaveAnx(a))}}}, `Tirou o PDF da OC ${a.nome}`);
}
async function enviarNota(id, arquivos){
  const novos = (await subirArquivos(id, 'notas', arquivos, {tipo:'nota'})).map(n=>Object.assign(n, {em:new Date().toISOString(), porNome:quem().porNome}));
  if (!novos.length) return;
  const d = S.docs.get(id)||{}; const atual = Array.isArray(d.notas) ? d.notas : [];
  await salvar(id,{notas: atual.concat(novos)}, `Anexou nota fiscal ou foto: ${novos.map(n=>n.nome).join(', ')}`);
  toast('Arquivo anexado.');
}
async function tirarNota(id, a){
  if (!(await tirarDoArmazem(a))) return;
  const d = S.docs.get(id)||{}; const atual = Array.isArray(d.notas) ? d.notas : [];
  salvar(id,{notas: atual.filter(x=>chaveAnx(x)!==chaveAnx(a))}, `Tirou o arquivo ${a.nome}`);
}
/* tira o arquivo do armazém: o do Drive fica na pasta (só sai da cotação); o antigo sai do Supabase */
async function tirarDoArmazem(a){
  if (ehDrive(a)){ setTimeout(()=>toast('Saiu da cotação. O arquivo continua na pasta do Google Drive.'), 600); return true; }
  const {error} = await sb.storage.from('anexos').remove([a.caminho]);
  if (error){ toast('Não foi possível tirar o arquivo: '+error.message); return false; }
  return true;
}
async function abrirAnexo(a){
  if (ehDrive(a)) return driveAbrir(a);   // js/drive.js
  const janela = window.open('', '_blank');
  const {data, error} = await sb.storage.from('anexos').createSignedUrl(a.caminho, 600);
  if (error || !data){ if(janela) janela.close(); toast('Não foi possível abrir o arquivo: '+((error&&error.message)||'')); return; }
  if (janela) janela.location.href = data.signedUrl; else location.href = data.signedUrl;
}
async function tirarAnexo(id,f,a){
  if (!(await tirarDoArmazem(a))) return;
  const d = S.docs.get(id)||{}; const atual = Array.isArray((d.anexos||{})[f.id]) ? d.anexos[f.id] : [];
  const resto = atual.filter(x=>chaveAnx(x)!==chaveAnx(a));
  if (!resto.length && S.anxForn && S.anxForn.fid===f.id) S.anxForn = null;
  await salvar(id,{anexos:{[f.id]: resto}}, `Tirou o anexo ${a.nome}`);
}

/* ---------- Recarregar: revisão do mapa de cotação (PDF novo do UAU) e orçamento do fornecedor ---------- */

/* Os botões de recarregar só aparecem com a cotação em montagem. */
function aceitaRevisao(d){ return !!d && (d.status==='cotando' || d.status==='previo') && pode('montar'); }
/* Docs antigos não têm mapaRev / mapaRevisoes: tudo lê com tolerância. */
function revisoesMapa(d){ return Array.isArray(d && d.mapaRevisoes) ? d.mapaRevisoes.filter(r=>r && typeof r==='object') : []; }
function ultRevMapa(d){ const rs = revisoesMapa(d); return rs.length ? rs[rs.length-1] : null; }
function nRevMapa(d){ return Math.max(Number(d && d.mapaRev)||0, ...revisoesMapa(d).map(r=>Number(r.n)||0)); }
const fmtDM = iso => { if (!iso) return ''; const t = new Date(iso); return isNaN(t) ? '' : t.toLocaleDateString('pt-BR',{day:'2-digit', month:'2-digit'}); };
const txtLimpo = s => String(s==null?'':s).replace(/\s+/g,' ').trim();
const CAB_REV = [['data','Data'],['comprador','Comprador(a)'],['obra','Obra'],['empresa','Empresa']];

/* Grupo de botões à direita da barra de etapas. */
function barraRecarregar(id, d, M){
  if (!aceitaRevisao(d)) return null;
  const R = S.revMapa && S.revMapa.id===id ? S.revMapa : null;
  const ocupado = R && (R.fase==='lendo' || R.fase==='gravando');
  const inp = el('input',{type:'file', accept:'application/pdf,.pdf', hidden:true, onchange:e=>{ const fl=e.target.files[0]; e.target.value=''; if (fl) lerRevMapa(id, fl); }});
  const bMapa = el('button',{class:'btn mini', disabled: ocupado ? true : null,
    title:'Escolha o PDF novo do "Mapa de Cotação" do UAU, ou arraste o PDF para este botão. Mostra o que mudou antes de gravar.',
    onclick:()=>driveLigado() ? driveEscolherMapaRev(id) : inp.click()}, ocupado && R.fase==='lendo' ? 'Lendo o mapa…' : '↻ Recarregar mapa de cotação');
  bMapa.addEventListener('dragover', e=>{ e.preventDefault(); bMapa.classList.add('solta'); });
  bMapa.addEventListener('dragleave', ()=>bMapa.classList.remove('solta'));
  bMapa.addEventListener('drop', e=>{ e.preventDefault(); bMapa.classList.remove('solta'); const fl = (e.dataTransfer && e.dataTransfer.files || [])[0]; if (fl) lerRevMapa(id, fl); else toast('Solte o PDF do mapa do UAU.'); });
  const aberto = S.revForn===id;
  const bForn = el('button',{class:'btn mini', 'aria-expanded': aberto ? 'true' : 'false', 'aria-haspopup':'menu', title:'Escolha o fornecedor e carregue o orçamento novo dele',
    onclick:()=>{ S.revForn = aberto ? null : id; S.revVer = null; render(); }}, '↻ Recarregar orçamento do fornecedor ▾');
  const lista = aberto ? el('div',{class:'pop-rev', role:'menu'}, el('div',{class:'small muted'}, 'De qual fornecedor?'),
    M.forns.length ? M.forns.map((f,ix)=>el('button',{class:'op', role:'menuitem', onclick:()=>{ S.revForn = null; render(); carregarOrcamentoFornecedor(id, f); }},
      f.nome || f.nomeInformado || `Fornecedor ${ix+1}`)) : el('div',{class:'small'}, 'Nenhum fornecedor nesta cotação.')) : null;
  return el('div',{class:'recarregar'}, inp, bMapa, el('span',{class:'pop-ancora'}, bForn, lista));
}

async function lerRevMapa(id, file, origem){
  const tk = novoId('r');
  S.revMapa = {tk, id, fase:'lendo', arquivo:file.name, file, todos:false, origem:origem||null};   // origem.drive = arquivo do Drive
  S.revForn = null; S.revVer = null;
  render(); setTimeout(()=>{ const s=document.getElementById('rev-mapa'); if (s) s.scrollIntoView({behavior:'smooth', block:'nearest'}); }, 50);
  const vivo = () => S.revMapa && S.revMapa.tk===tk;
  try {
    if (!/pdf/i.test(file.type||'') && !/\.pdf$/i.test(file.name||'')) throw new Error('o arquivo não é PDF');
    const m = montarMapaUAU(await textoPaginas(await abrirPdf(await file.arrayBuffer())));
    if (!vivo()) return;
    if (!m){ Object.assign(S.revMapa, {fase:'erro', msg:'Este PDF não é um "Mapa de Cotação" do UAU: não achei os itens. Nada foi mudado.'}); render(); return; }
    const d = S.docs.get(id) || {};
    Object.assign(S.revMapa, {m, fase: m.numero && (Number(m.numero)===Number(d.numero) || !Number(d.numero)) ? 'confere' : 'numero'});
    render();
  } catch(e){ if (vivo()){ Object.assign(S.revMapa, {fase:'erro', msg:'Não foi possível ler o PDF: '+(e.message||e)+'. Nada foi mudado.'}); render(); } }
}

/* Compara o mapa atual com o PDF novo. Casa pelo código do insumo; sem código, pela descrição. Nunca pela posição. */
function difMapa(d, m){
  const atuais = Object.entries(d.itens||{}).filter(([,v])=>v && typeof v==='object').map(([iid,v])=>Object.assign({id:iid}, v)).sort((a,b)=>(a.ordem||0)-(b.ordem||0));
  const usados = new Set(), par = m.itens.map(()=>null);
  const pega = (k, a) => { par[k] = a; usados.add(a.id); };
  for (const mesmaDesc of [true, false]) m.itens.forEach((n,k)=>{   // código repetido: primeiro o de mesma descrição
    const ic = icChave(n.insumo); if (par[k] || !ic) return;
    const a = atuais.find(x=>!usados.has(x.id) && icChave(x.insumo)===ic && (!mesmaDesc || semAcento(x.descricao)===semAcento(n.descricao)));
    if (a) pega(k, a);
  });
  m.itens.forEach((n,k)=>{
    const dc = semAcento(n.descricao); if (par[k] || !dc) return;
    const a = atuais.find(x=>!usados.has(x.id) && (!icChave(x.insumo) || !icChave(n.insumo)) && semAcento(x.descricao)===dc);
    if (a) pega(k, a);
  });
  const linhas = [], vazios = [];
  let novos = 0, saem = 0, quant = 0, desc = 0, unid = 0;
  m.itens.forEach((n,k)=>{
    const a = par[k], ordem = k+1;
    if (!a){ novos++; linhas.push({tipo:'novo', n, ordem}); return; }
    const mud = {};
    const qa = Number(a.quant)||0, qn = Number(n.quant)||0;
    if (Math.abs(qa-qn) > 1e-9){ mud.quant = {de:qa, para:qn}; quant++; }
    if (txtLimpo(a.descricao)!==txtLimpo(n.descricao)){ mud.descricao = {de:a.descricao||'', para:n.descricao}; desc++; }
    if (unidNorm(a.unid)!==unidNorm(n.unid)){ mud.unid = {de:a.unid||'', para:n.unid}; unid++; }
    linhas.push({tipo: Object.keys(mud).length ? 'mudou' : 'igual', a, n, mud, ordem});
  });
  for (const a of atuais){
    if (usados.has(a.id)) continue;
    if (!txtLimpo(a.insumo) && !txtLimpo(a.descricao)){ vazios.push(a.id); continue; }   // linha em branco: sai sem contar
    saem++; linhas.push({tipo:'saiu', a});
  }
  const cab = [];
  for (const [campo, rot] of CAB_REV){ const v = txtLimpo(m[campo]); if (v && v!==txtLimpo(d[campo])) cab.push({campo, rot, de:d[campo]||'', para:v}); }
  if (!Number(d.numero) && Number(m.numero)) cab.push({campo:'numero', rot:'Nº do mapa', de:'', para:String(m.numero)});   // veio do orçamento prévio sem nº: fica o do UAU
  return {linhas, vazios, cab, novos, saem, quant, desc, unid, iguais: linhas.filter(l=>l.tipo==='igual').length,
    igual: !novos && !saem && !quant && !desc && !unid && !cab.length};
}
/* "2 itens novos, 1 saiu, 3 quantidades mudaram" — vale para a prévia (difMapa) e para a revisão gravada */
function resumoRev(r){
  const n = k => Array.isArray(r[k]) ? r[k].length : (Number(r[k])||0);
  const outros = Array.isArray(r.outros) ? r.outros : [];
  const nDesc = r.linhas ? r.desc : outros.filter(o=>o.itemId && o.campo==='descricao').length;
  const nUnid = r.linhas ? r.unid : outros.filter(o=>o.itemId && o.campo==='unid').length;
  const cab = (r.linhas ? r.cab : outros.filter(o=>!o.itemId)).map(o=>String(o.rot||o.campo).toLowerCase());
  const nNovos = n('novos'), nSaem = r.linhas ? r.saem : n('saiu'), nQuant = n('quant');
  const p = [];
  if (nNovos) p.push(nNovos===1 ? '1 item novo' : `${nNovos} itens novos`);
  if (nSaem) p.push(nSaem===1 ? '1 saiu' : `${nSaem} saíram`);
  if (nQuant) p.push(nQuant===1 ? '1 quantidade mudou' : `${nQuant} quantidades mudaram`);
  if (nDesc) p.push(nDesc===1 ? '1 descrição mudou' : `${nDesc} descrições mudaram`);
  if (nUnid) p.push(nUnid===1 ? '1 unidade mudou' : `${nUnid} unidades mudaram`);
  if (cab.length) p.push((cab.length>1 ? cab.slice(0,-1).join(', ')+' e '+cab[cab.length-1] : cab[0]) + (cab.length>1 ? ' mudaram' : ' mudou'));
  return p.join(', ') || 'sem mudança';
}

/* Painel de conferência: aparece logo abaixo da barra, antes do mapa. Devolve [] ou [section]. */
function painelRevMapa(id, d, M){
  const R = S.revMapa;
  if (!R || R.id!==id) return [];
  const fechar = ()=>{ S.revMapa = null; render(); };
  const sec = el('section',{class:'painel leitura rev-mapa', id:'rev-mapa', 'aria-live':'polite'});
  const n = nRevMapa(d) + 1;
  const topo = tit => el('div',{class:'barra'}, el('h3',{style:'margin:0'}, tit), el('span',{class:'esp'}),
    R.fase==='gravando' ? null : el('button',{class:'btn mini', onclick:fechar}, R.fase==='lendo' ? 'Parar' : 'Fechar'));
  if (R.fase==='lendo' || R.fase==='gravando'){ sec.append(topo(`Mapa novo: "${R.arquivo}"`), el('p',{class:'muted'}, R.fase==='lendo' ? 'Lendo o PDF do mapa…' : 'Gravando a revisão…')); return [sec]; }
  if (R.fase==='erro'){ sec.append(topo(`Mapa novo: "${R.arquivo}"`), el('p',{class:'aviso'}, R.msg||'')); return [sec]; }
  if (R.fase==='numero'){
    sec.append(topo(`Mapa novo: "${R.arquivo}"`),
      el('p',{class:'aviso'}, R.m.numero ? `O PDF é do mapa nº ${R.m.numero}, esta cotação é a nº ${d.numero}.` : `Não achei o nº do mapa neste PDF. Esta cotação é a nº ${d.numero}.`,
        ' Confira se escolheu o arquivo certo.'),
      el('div',{class:'barra', style:'margin-top:10px'}, el('span',{class:'esp'}),
        el('button',{class:'btn', onclick:fechar}, 'Cancelar'),
        el('button',{class:'btn perigo', onclick:()=>{ R.fase='confere'; R.numOk=true; render(); }}, 'É este mesmo, comparar assim')));
    return [sec];
  }
  const D = difMapa(d, R.m);
  if (D.igual){
    sec.append(topo(`Mapa novo: "${R.arquivo}"`), el('p',{class:'muted', style:'margin:6px 0 0'}, `O PDF é igual ao mapa atual (${R.m.itens.length} itens). Nada para gravar.`));
    return [sec];
  }
  sec.append(topo(`Revisão ${n} do mapa: ${resumoRev(D)}`));
  sec.append(el('p',{class:'small muted', style:'margin:4px 0 8px'}, `Do arquivo "${R.arquivo}"`+(R.numOk && R.m.numero ? ` (mapa nº ${R.m.numero})` : '')+'. Confira antes de gravar.'));
  if (D.cab.length) sec.append(el('ul',{class:'notas small'}, D.cab.map(c=>el('li',{}, `${c.rot}: `, el('s',{class:'de'}, c.campo==='data' ? fmtData(c.de) : (c.de||'vazio')), ' → ', el('b',{}, c.campo==='data' ? fmtData(c.para) : c.para)))));
  const deP = (de, para, fmt=(x=>x)) => [el('s',{class:'de'}, fmt(de)), ' → ', el('b',{}, fmt(para))];
  const tb = el('tbody');
  const ordem = {novo:0, saiu:1, mudou:2, igual:3};
  const mostrar = D.linhas.filter(l=>R.todos || l.tipo!=='igual').slice().sort((x,y)=>ordem[x.tipo]-ordem[y.tipo] || (x.ordem||0)-(y.ordem||0));
  for (const l of mostrar){
    const it = l.n || l.a, mu = l.mud || {};
    const rot = {novo:'novo', saiu:'sai', mudou:'muda', igual:''}[l.tipo];
    tb.append(el('tr',{class:'rv-'+l.tipo},
      el('td',{class:'rv-tag'}, rot),
      el('td',{class:'small'}, it.insumo||''),
      el('td',{}, mu.descricao ? deP(mu.descricao.de, mu.descricao.para) : it.descricao),
      el('td',{style:'text-align:center'}, mu.unid ? deP(mu.unid.de, mu.unid.para) : (it.unid||'')),
      el('td',{class:'num'}, mu.quant ? deP(mu.quant.de, mu.quant.para, fmtQ) : fmtQ(Number(it.quant)||0))));
  }
  sec.append(el('div',{class:'rolar'}, el('table',{},
    el('thead',{}, el('tr',{}, el('th',{},''), el('th',{},'Insumo'), el('th',{},'Descrição'), el('th',{style:'text-align:center'},'Un'), el('th',{class:'num'},'Qtd'))), tb)));
  const notas = [];
  if (D.iguais) notas.push(el('li',{}, `${D.iguais} ${D.iguais>1?'itens continuam iguais':'item continua igual'}. `,
    el('button',{class:'link', onclick:()=>{ R.todos = !R.todos; render(); }}, R.todos ? 'Esconder' : 'Mostrar')));
  const comPreco = D.linhas.filter(l=>l.tipo==='saiu' && M.forns.some(f=>M.preco(f.id, l.a.id)!=null)).length;
  if (D.linhas.some(l=>l.a && l.tipo!=='saiu') && M.forns.length) notas.push(el('li',{}, 'Os preços que os fornecedores já deram continuam nos itens que ficam.'));
  if (D.novos) notas.push(el('li',{}, `Os itens novos ficam "não cotou" até cada fornecedor mandar preço.`));
  if (D.saem) notas.push(el('li',{}, `Os itens que saem deixam o mapa, mas ficam guardados na revisão${comPreco ? ` (${comPreco} ${comPreco>1?'tinham':'tinha'} preço de fornecedor)` : ''}.`));
  if (D.vazios.length) notas.push(el('li',{}, D.vazios.length>1 ? `${D.vazios.length} linhas em branco saem.` : '1 linha em branco sai.'));
  sec.append(el('ul',{class:'notas small'}, notas));
  sec.append(el('div',{class:'barra'}, el('span',{class:'small muted'}, `Mapa atual: ${M.itens.length} itens · PDF novo: ${R.m.itens.length} itens`), el('span',{class:'esp'}),
    el('button',{class:'btn', onclick:fechar}, 'Cancelar'),
    el('button',{class:'btn pri', onclick:()=>gravarRevMapa(id)}, `Gravar revisão ${n}`)));
  return [sec];
}

async function gravarRevMapa(id){
  const R = S.revMapa;
  if (!R || R.id!==id || !R.m || R.fase!=='confere') return;
  let d = S.docs.get(id);
  if (!d || !aceitaRevisao(d)){ toast('A cotação não está mais em montagem. Nada foi gravado.'); S.revMapa = null; render(); return; }
  if (difMapa(d, R.m).igual){ render(); return; }
  R.fase = 'gravando'; render();
  const n = nRevMapa(d) + 1;
  // PDF da revisão: mesma pasta "anexos" do Storage, em <cotação>/mapa/ (o Excluir da cotação já apaga essa pasta)
  let pdf = await driveGuardarMapaRev(id, d, R, n);   // Google Drive (js/drive.js); null = sem Drive ou falhou: Supabase, como antes
  if (!pdf) try {
    const seguro = R.arquivo.normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/[^A-Za-z0-9._-]+/g,'_').slice(-80);
    const caminho = `${id}/mapa/${Date.now()}-rev${n}-${seguro}`;
    const {error} = await sb.storage.from('anexos').upload(caminho, R.file, {contentType:'application/pdf', upsert:false});
    if (error) throw error;
    pdf = {caminho, nome:R.arquivo, tam:R.file.size};
  } catch(e){ toast('O PDF não foi guardado ('+((e && e.message)||e)+'). A revisão grava só o nome do arquivo.'); }
  if (S.revMapa!==R) return;   // fechou durante o envio
  d = S.docs.get(id) || d;       // pode ter mudado enquanto o PDF subia
  const D = difMapa(d, R.m);
  const itens = {}, rec = {novos:[], saiu:[], quant:[], outros:[]};
  for (const l of D.linhas){
    if (l.tipo==='novo'){
      const iid = novoId('i')+l.ordem;
      itens[iid] = Object.assign({ordem:l.ordem}, l.n);
      rec.novos.push({itemId:iid, insumo:l.n.insumo||'', descricao:l.n.descricao||'', unid:l.n.unid||'', quant:Number(l.n.quant)||0});
    } else if (l.tipo==='saiu'){
      itens[l.a.id] = null;
      rec.saiu.push({itemId:l.a.id, insumo:l.a.insumo||'', descricao:l.a.descricao||'', unid:l.a.unid||'', quant:Number(l.a.quant)||0});
    } else {
      const p = {}, a = l.a, mu = l.mud;
      if ((a.ordem||0)!==l.ordem) p.ordem = l.ordem;
      if (mu.quant){ p.quant = mu.quant.para; rec.quant.push({itemId:a.id, insumo:a.insumo||'', descricao:l.n.descricao||'', de:mu.quant.de, para:mu.quant.para}); }
      if (mu.descricao){ p.descricao = mu.descricao.para; rec.outros.push({itemId:a.id, insumo:a.insumo||'', campo:'descricao', de:mu.descricao.de, para:mu.descricao.para}); }
      if (mu.unid){ p.unid = mu.unid.para; rec.outros.push({itemId:a.id, insumo:a.insumo||'', campo:'unid', de:mu.unid.de, para:mu.unid.para}); }
      if (!txtLimpo(a.insumo) && l.n.insumo) p.insumo = l.n.insumo;
      for (const k of ['ultPreco','ultData','ultFornecedor']) if (l.n[k]!=null && l.n[k]!==a[k]) p[k] = l.n[k];   // "última compra" do UAU: atualiza sem contar como mudança
      if (Object.keys(p).length) itens[a.id] = p;
    }
  }
  for (const v of D.vazios) itens[v] = null;
  const patch = {itens, mapaRev:n};
  for (const c of D.cab){ patch[c.campo] = c.campo==='numero' ? Number(c.para) : c.para; rec.outros.push({campo:c.campo, rot:c.rot, de:c.de, para:c.para}); }
  const reg = Object.assign({n, em:new Date().toISOString()}, quem(), {arquivo:R.arquivo, pdf},
    R.m.numero && Number(R.m.numero)!==Number(d.numero) ? {numeroPdf:R.m.numero} : null,
    rec, {itensAntes: D.linhas.filter(l=>l.a).length, itensDepois: R.m.itens.length});
  patch.mapaRevisoes = revisoesMapa(d).concat([reg]);
  S.revMapa = null;
  await salvar(id, patch, `Revisão ${n} do mapa (${resumoRev(reg)}) · ${R.arquivo}`);
  toast(`Revisão ${n} do mapa gravada: ${resumoRev(reg)}.`);
}

/* Selo "Mapa rev. N · dd/mm" ao lado do título; o clique abre o resumo de cada revisão. */
function seloRevMapa(id, d){
  const N = nRevMapa(d); if (!N) return null;
  const ult = ultRevMapa(d), revs = revisoesMapa(d).slice().reverse();
  const aberto = S.revVer===id;
  const b = el('button',{class:'selo-rev', 'aria-expanded': aberto ? 'true' : 'false',
    title: `Revisão ${N} do mapa${ult ? ': '+resumoRev(ult) : ''}. Clique para ver as revisões.`,
    onclick:()=>{ S.revVer = aberto ? null : id; S.revForn = null; render(); }}, `Mapa rev. ${N}`+(ult && fmtDM(ult.em) ? ' · '+fmtDM(ult.em) : ''));
  const item = x => [x.insumo, x.descricao].filter(Boolean).join(' · ');
  const pop = !aberto ? null : el('div',{class:'pop-rev rev-lista'},
    revs.length ? revs.map(r=>el('div',{class:'rv-bloco'},
      el('div',{}, el('b',{}, `Rev. ${r.n||'?'}`), el('span',{class:'muted'}, ` · ${fmtDH(r.em)}${r.porNome ? ' · '+r.porNome : ''}`)),
      el('div',{}, resumoRev(r)),
      el('ul',{},
        (r.novos||[]).map(x=>el('li',{class:'rv-n'}, '+ ', item(x), ` (${fmtQ(x.quant)} ${x.unid||''})`)),
        (r.saiu||[]).map(x=>el('li',{class:'rv-s'}, '− ', item(x), ` (era ${fmtQ(x.quant)} ${x.unid||''})`)),
        (r.quant||[]).map(x=>el('li',{}, item(x), `: qtd ${fmtQ(x.de)} → ${fmtQ(x.para)}`)),
        (r.outros||[]).map(x=>el('li',{}, x.itemId ? `${x.insumo||'item'}: ${x.campo==='unid'?'unidade':'descrição'} "${x.de}" → "${x.para}"`
          : `${x.rot||x.campo}: ${x.campo==='data' ? fmtData(x.de) : (x.de||'vazio')} → ${x.campo==='data' ? fmtData(x.para) : x.para}`))),
      r.pdf && (r.pdf.caminho || r.pdf.driveId) ? el('div',{}, '📄 ', el('a',{class:'link', href:'#', onclick:e=>{ e.preventDefault(); abrirAnexo(r.pdf); }}, r.pdf.nome || r.arquivo || 'PDF do mapa'))
        : r.arquivo ? el('div',{class:'muted'}, `Arquivo: ${r.arquivo} (PDF não guardado)`) : null))
    : el('div',{class:'muted'}, `Revisão ${N}: sem detalhes guardados.`));
  return el('span',{class:'pop-ancora selo-ancora'}, b, pop);
}
/* Etiquetas da última revisão nas linhas do mapa: "novo", "alterado" e "era 8" */
function marcaRevItem(d, it){
  const r = ultRevMapa(d); if (!r) return null;
  if ((r.novos||[]).some(x=>x.itemId===it.id)) return el('span',{class:'tag-rev novo', title:`Entrou na revisão ${r.n} do mapa: precisa de preço dos fornecedores`}, 'novo');
  const o = (r.outros||[]).filter(x=>x.itemId===it.id);
  if (o.length) return el('span',{class:'tag-rev mud', title: o.map(x=>`${x.campo==='unid'?'Unidade':'Descrição'} era "${x.de}"`).join(' · ')+` (rev. ${r.n})`}, 'alterado');
  return null;
}
function eraQuant(d, it){
  const r = ultRevMapa(d); if (!r) return null;
  const q = (r.quant||[]).find(x=>x.itemId===it.id);
  if (!q || Number(it.quant)===Number(q.de)) return null;
  return el('span',{class:'era-q', title:`Quantidade antes da revisão ${r.n} do mapa`}, `era ${fmtQ(q.de)}`);
}
document.addEventListener('click', e=>{ if ((S.revForn || S.revVer) && !(e.target.closest && e.target.closest('.pop-ancora'))){ S.revForn = null; S.revVer = null; render(); } });
document.addEventListener('keydown', e=>{ if (e.key==='Escape' && (S.revForn || S.revVer)){ S.revForn = null; S.revVer = null; render(); } });
window.addEventListener('hashchange', ()=>{ S.revMapa = null; S.revForn = null; S.revVer = null; });

/* ---------- PDF em 1 folha ---------- */
function baixarPDF(id){
  const d = S.docs.get(id); if(!d) return;
  if (!(window.jspdf && window.jspdf.jsPDF)){ toast('O gerador de PDF não carregou. Recarregue a página.'); return; }
  const M = modelo(d);
  let pdf = null;
  for (const fs of [8.5,8,7.5,7,6.5,6,5.5,5,4.5]){
    pdf = montarPDF(d,M,fs);
    if (pdf.getNumberOfPages()===1 && pdf.__fim <= 202) break;
  }
  const url = URL.createObjectURL(pdf.output('blob'));
  const a = el('a',{href:url, download:(ehPrevio(d) ? 'Orcamento previo ' : 'Mapa de Cotacao ')+(d.numero || fmtData(d.data).replace(/\//g,'-'))+'.pdf'});
  document.body.append(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(url), 10000);
}
function montarPDF(d,M,fs){
  const {jsPDF} = window.jspdf;
  const pdf = new jsPDF({orientation:'landscape', unit:'mm', format:'a4'});
  const W=297, m=8;
  const AZUL=[27,42,78], TINTA=[20,29,51], CINZA=[90,101,128], VERDE=[28,119,75], VERDE_F=[220,241,229], FUNDO=[245,247,250], ZR3_F=[234,240,248];
  pdf.setDrawColor(...AZUL); pdf.setLineWidth(0.5); pdf.rect(m,m,17,9);
  pdf.setTextColor(...AZUL); pdf.setFont('helvetica','bold'); pdf.setFontSize(12); pdf.text('ZR3', m+8.5, m+6.3, {align:'center'});
  pdf.setTextColor(...TINTA); pdf.setFontSize(14); pdf.text((ehPrevio(d) ? 'Orçamento prévio' : 'Mapa de Cotação')+(d.numero ? ` nº ${d.numero}` : ''), m+21, m+4.8);
  pdf.setFont('helvetica','normal'); pdf.setFontSize(8); pdf.setTextColor(...CINZA);
  pdf.text([d.assunto, d.empresa, d.obra].filter(Boolean).join('   ·   '), m+21, m+9, {maxWidth:170});
  const st = stDe(d).label;
  pdf.text(`Data: ${fmtData(d.data)}    Situação: ${st}`, W-m, m+4.8, {align:'right'});
  if (d.comprador) pdf.text(`Comprador(a): ${d.comprador}`, W-m, m+9, {align:'right'});

  const nF = M.forns.length;
  const head = [
    [{content:'#',rowSpan:2},{content:'Insumo',rowSpan:2},{content:'Descrição',rowSpan:2},{content:'Un',rowSpan:2},{content:'Qtd',rowSpan:2},{content:REFS[refAtual()].rot,rowSpan:2},
      {content:'ZR3 · Orçamento'+(M.orcInfo?'\n'+M.orcInfo.nome:''), colSpan:2, styles:{fillColor:ZR3_F}},
      ...M.forns.map((f,i)=>({content:(f.nome||f.nomeInformado||`Fornecedor ${i+1}`)+(f.codigo?`  (cód. ${f.codigo})`:''), colSpan:2}))],
    [{content:'Preço', styles:{fillColor:ZR3_F}},{content:'Total', styles:{fillColor:ZR3_F}}, ...M.forns.flatMap(()=>[{content:'Unitário'},{content:'Total'}])]
  ];
  const body = [];
  M.itens.forEach((it,ix)=>{
    const pi = M.porItem[it.id];
    const rf = pi.ref;
    const row = [String(ix+1), it.insumo||'', it.descricao||'', it.unid||'', fmtQ(it.quant),
      rf && rf.preco!=null ? `${fmtU(rf.preco)}\n${[fmtData(rf.data), rf.fornecedor?curto(rf.fornecedor):''].filter(Boolean).join(' ')}${rf.unidDif?`\n(no UAU em ${rf.unidHist})`:''}` : '—'];
    const oc = pi.orc, okOrc = orcUsavel(oc);
    row.push({content: orcTemPreco(oc) ? `${fmtU(oc.preco)}\n${oc.cod}${oc.unidDif?` (orçado em ${oc.unid})`:''}` : '—', styles:{halign:'right', fillColor:ZR3_F, textColor:CINZA}});
    row.push({content: okOrc ? fmtR(r2(oc.preco*pi.q)) : '—', styles:{halign:'right', fillColor:ZR3_F, textColor:CINZA}});
    for (const f of M.forns){
      const p = M.preco(f.id,it.id);
      const menor = p!=null && p===pi.min && nF>1, esc = pi.esc===f.id;
      const sty = {}; if(menor){ sty.fillColor=VERDE_F; sty.textColor=VERDE; } if(esc) sty.fontStyle='bold';
      row.push({content: p==null?'não cotou':fmtU(p)+(esc?' *':''), styles:Object.assign({halign:'right'},sty)});
      row.push({content: p==null?'—':fmtR(r2(p*pi.q)), styles:Object.assign({halign:'right'},sty)});
    }
    body.push(row);
  });
  const rot = t => ({content:t, colSpan:6, styles:{halign:'right', fontStyle:'bold', fillColor:FUNDO, textColor:CINZA}});
  const zr3Vazio = () => ({content:'', colSpan:2, styles:{fillColor:ZR3_F}});
  body.push([rot('Frete'), zr3Vazio(), ...M.forns.map(f=>({content:fmtR(Number(f.frete)||0), colSpan:2, styles:{halign:'right', fillColor:FUNDO}}))]);
  body.push([rot('TOTAL'), {content: M.itensOrc ? 'R$ '+fmtR(M.totalOrc)+(M.itensOrc<M.itens.length?`\n(${M.itensOrc} de ${M.itens.length} itens)`:'') : '—', colSpan:2, styles:{halign:'right', fontStyle:'bold', fontSize:fs+1, fillColor:ZR3_F, textColor:CINZA}},
    ...M.forns.map(f=>{ const pf=M.porForn[f.id], b=M.melhor===f.id&&nF>1;
    return {content:'R$ '+fmtR(pf.total)+(pf.completo||!M.itens.length?'':`\n(cotou ${pf.cot} de ${M.itens.length})`), colSpan:2, styles:{halign:'right', fontStyle:'bold', fontSize:fs+1, fillColor:b?VERDE_F:[255,255,255], textColor:b?VERDE:TINTA}}; })]);
  for (const [k,t] of [['pagamento','Pagamento'],['entrega','Entrega'], M.forns.some(f=>f.validade) ? ['validade','Validade'] : null, ['contato','Contato'],['oc','Nº da OC']].filter(Boolean))
    body.push([rot(t), zr3Vazio(), ...M.forns.map(f=>({content:(k==='oc' ? numOC(f) : f[k])||'—', colSpan:2, styles:{halign:'center', fillColor:FUNDO}}))]);

  pdf.autoTable({
    startY: m+13, head, body, theme:'grid', margin:{left:m, right:m, bottom:6},
    styles:{font:'helvetica', fontSize:fs, cellPadding:{top:0.9,bottom:0.9,left:1.2,right:1.2}, lineColor:[205,211,223], lineWidth:0.1, textColor:TINTA, overflow:'linebreak', valign:'middle'},
    headStyles:{fillColor:[236,239,244], textColor:TINTA, fontStyle:'bold', halign:'center', fontSize:fs},
    columnStyles:{0:{cellWidth:6, halign:'center'}, 1:{cellWidth:15}, 2:{cellWidth:'auto', minCellWidth:40}, 3:{cellWidth:8, halign:'center'}, 4:{cellWidth:11, halign:'right'}, 5:{cellWidth:22, halign:'right', textColor:CINZA}},
    didParseCell: data => { if (data.section==='head' && data.row.index===1){ data.cell.styles.fillColor = (data.column.index===6||data.column.index===7) ? ZR3_F : [255,255,255]; data.cell.styles.textColor=CINZA; } }
  });
  let y = pdf.lastAutoTable.finalY + 5;
  const usados = M.forns.filter(f=>M.porForn[f.id].escItens);
  pdf.setFontSize(fs+0.5); pdf.setTextColor(...TINTA); pdf.setFont('helvetica','bold');
  const compra = usados.length ? 'Comprar de: ' + usados.map(f=>`${curto(f.nome)} R$ ${fmtR(M.porForn[f.id].escSub+M.porForn[f.id].frete)}`).join('  +  ') + `   =   TOTAL R$ ${fmtR(M.totalEsc)}` : 'Sem fornecedor escolhido.';
  pdf.text(compra, m, y);
  pdf.setFont('helvetica','normal'); pdf.setTextColor(...CINZA);
  const ex = [];
  if (usados.length && nF>1) ex.push(`Economia frente ao maior preço de cada item: R$ ${fmtR(M.econMax)}`);
  const rotRef = refAtual()==='ultima' ? 'da última compra' : 'do '+REFS[refAtual()].rot.toLowerCase();
  if (M.orcComEsc > 0){ const dif = M.escNoOrc - M.orcComEsc; ex.push(`Orçamento ${(M.orcInfo||{}).nome||''}: R$ ${fmtR(M.totalOrc)} · compra ${Math.abs(dif)<0.005?'igual ao orçado':`R$ ${fmtR(Math.abs(dif))} ${dif<0?'abaixo':'acima'} do orçado`}`); }
  if (M.itensRef) ex.push(`Pelo histórico do UAU (${REFS[refAtual()].rot.toLowerCase()}): R$ ${fmtR(M.totalRef)}`+(M.itensRef<M.itens.length?` em ${M.itensRef} de ${M.itens.length} itens`:''));
  if (usados.length && M.temUlt) ex.push(M.econUlt>=0 ? `R$ ${fmtR(M.econUlt)} abaixo ${rotRef}` : `R$ ${fmtR(-M.econUlt)} acima ${rotRef}`);
  if (ex.length){ y += fs*0.5; pdf.text(ex.join('    ·    '), m, y); }
  if (d.observacoes){ y += fs*0.5; const ls = pdf.splitTextToSize('Observações: '+d.observacoes, 281); pdf.text(ls.slice(0,3), m, y); y += (Math.min(ls.length,3)-1)*fs*0.42; }
  y += 4;
  const bw=90, bh=12;
  [['Aprovação da cotação · Diretoria', aprovCot(d)], ['Aprovação da OC · Diretoria', aprovOC(d)]].forEach(([rt,a],i)=>{
    const x = m + i*(bw+6);
    pdf.setDrawColor(...(a&&a.em?VERDE:[183,192,209])); pdf.setLineWidth(0.3); pdf.rect(x,y,bw,bh);
    pdf.setFontSize(6.5); pdf.setTextColor(...CINZA); pdf.text(rt.toUpperCase(), x+2, y+3.5);
    pdf.setFontSize(9); pdf.setTextColor(...(a&&a.em?VERDE:CINZA)); pdf.setFont('helvetica', a&&a.em?'bold':'normal');
    pdf.text(a&&a.em ? `Aprovado: ${a.porNome||'membro da equipe'} em ${fmtDH(a.em)}` : 'Pendente', x+2, y+9);
    pdf.setFont('helvetica','normal');
  });
  pdf.setFontSize(6.5); pdf.setTextColor(...CINZA);
  pdf.text('Verde = menor preço do item  ·  negrito com * = fornecedor escolhido', W-m, y+3.5, {align:'right'});
  pdf.text('Gerado em '+fmtDH(new Date().toISOString())+' pelo sistema Cotações ZR3', W-m, y+9, {align:'right'});
  pdf.__fim = y + bh;
  return pdf;
}

/* ---------- dados ---------- */
async function carregar(){
  const {data, error} = await sb.from('cotacoes').select('id, doc');
  if (error){ S.erro = 'Não foi possível ler as cotações: '+error.message; S.loaded=true; agendar(); return; }
  S.docs = new Map((data||[]).map(r=>[r.id, r.doc])); S.loaded = true; S.erro = null; agendar();
}
function ouvir(){
  if (S.canal) return;
  S.canal = sb.channel('cotacoes-ao-vivo')
    .on('postgres_changes', {event:'*', schema:'public', table:'cotacoes'}, p=>{
      if (p.eventType==='DELETE'){ if(p.old && p.old.id) S.docs.delete(p.old.id); }
      else if (p.new && p.new.id) S.docs.set(p.new.id, p.new.doc);
      agendar();
    })
    .on('postgres_changes', {event:'*', schema:'public', table:'convites'}, p=>{
      const cid = (p.new && p.new.cotacao_id) || (p.old && p.old.cotacao_id);
      if (cid) pedirConvites(cid, true); else S.convites = new Map();
      agendar();
    })
    .subscribe(status=>{ if (status==='SUBSCRIBED') carregar(); });
}
function pararDeOuvir(){ if (S.canal){ sb.removeChannel(S.canal); S.canal=null; } }

function aplicarSessao(sessao){
  const u = sessao && sessao.user;
  if (!u){ S.me=null; S.papel=undefined; S.papelNome=''; S.cargo=''; S.obraId=null; S.devolver=null; S.docs=new Map(); S.loaded=false; S.hist=new Map(); S.histInfo=undefined; S.histAberto=false; S.convites=new Map(); S.cfg=undefined; S.orcs=undefined; S.obras=undefined; S.equipe=undefined; S.cheki=undefined; S.equipeAberta=false; S.orcItens=new Map(); S.depara=new Map(); S.orcAberto=false; S.orcPend=null; S.vinc=null; S.leitura=null; S.push=undefined; S.pushAjuda=false; pararDeOuvir(); render(); return; }
  ENTRAR.erro = '';
  const mudou = !S.me || S.me.id!==u.id;
  if (mudou){ S.papel = undefined; S.papelNome = ''; S.cargo = ''; S.obraId = null; S.filtroMexido = false; S.push = undefined; S.pushAjuda = false; }
  const nome = S.papelNome || (u.user_metadata && u.user_metadata.nome) || '';
  S.me = {id:u.id, email:u.email, nome};
  S.pedirNome = !!papel() && !nome;      // só pede o nome depois de ler a equipe (que já pode ter o nome); sem papel, só olha
  if (mudou){ carregar(); ouvir(); lerOrcamentos(); lerObras(); lerConfig(); lerPapel(); }
  render();
}

(async function iniciar(){
  render();
  if (!sb) return;
  const {data} = await sb.auth.getSession();
  aplicarSessao(data && data.session);
  sb.auth.onAuthStateChange((_evento, sessao)=>aplicarSessao(sessao));
})();
