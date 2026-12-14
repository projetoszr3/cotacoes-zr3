/* número da cotação para os textos (prévio digitado à mão ainda não tem nº do UAU) */
const driveNumCot = d => (d && d.numero) ? 'nº '+d.numero : 'sem nº';
/* Cotações ZR3 — arquivos no Google Drive ("Drive de compras"), pela função "drive" do Supabase
   (supabase/functions/drive/index.ts). Ninguém entra com conta Google: a função entra como a conta
   da empresa e confere o login e o papel de quem pediu.

   Carregado ANTES do app.js: aqui só há funções; elas usam S, sb, el, toast… do app.js na hora de rodar.

   Se a função não estiver publicada, faltar segredo ou o Google recusar, DRV.estado.ligado = false e
   tudo continua como antes, na pasta "anexos" do Supabase (o dev vê o motivo numa nota pequena).

   No documento da cotação, o arquivo do Drive fica assim: {driveId, nome, link, tam, mime, nomeOriginal}
   (o antigo, do Supabase: {caminho, nome, tam}). Os dois abrem. Mapa original: doc.mapaPdf. */
"use strict";

/* Pastas no padrão novo (função com estado.padrao = 2):
     ZR3 - COTAÇÃO/00 Base/Histórico UAU
     P15 - Studio G8/00 Orçamento da obra · 01 Mapas de cotação · 02 Cotações/P15-COT-025 - <assunto> · 03 Prévios/P15-PREV - <data> - <assunto>
   Com a função antiga (sem "padrao"), o site usa as pastas antigas, como antes. */
const DRIVE_PASTAS = {mapas:'01 Mapas de cotação', cotacao:'02 Cotações', orcobra:'00 Orçamento da obra', historico:'Histórico UAU',
  orcamentos:'2 Orçamentos dos fornecedores', oc:'3 Ordens de compra', notas:'4 Notas e entregas'};
/* estado: undefined (não conferido) | 'conferindo' | {ligado, motivo, raiz, padrao} */
const DRV = {estado:undefined, uid:null, p:null, listas:new Map(), modal:null, mig:null, falhou:null, reorg:null, arrumados:new Map(), lidos:new Map(), foraDe:new Set()};   // lidos: arquivo do Drive já lido nesta sessão; foraDe: "cot|arquivo" solto que não é desta cotação
const driveP2 = () => !!(DRV.estado && DRV.estado.ligado && DRV.estado.padrao >= 2);

/* ---------- chamada à função ---------- */
function driveUrl(acao, q){
  const u = new URL(String(CFG.SUPABASE_URL||'').replace(/\/+$/,'') + '/functions/v1/drive');
  u.searchParams.set('acao', acao);
  for (const [k,v] of Object.entries(q||{})) if (v!=null) u.searchParams.set(k, typeof v==='object' ? JSON.stringify(v) : String(v));
  return u.toString();
}
async function driveFetch(acao, {q, json, corpo, tipo, tempo=60000}={}){
  const {data} = await sb.auth.getSession();
  const tk = data && data.session && data.session.access_token;
  if (!tk) throw new Error('entre de novo com o seu login');
  const h = {authorization:'Bearer '+tk, apikey:CFG.SUPABASE_ANON_KEY};
  if (json) h['content-type'] = 'application/json';
  else if (corpo) h['content-type'] = tipo || 'application/octet-stream';
  const ctl = new AbortController(); const t = setTimeout(()=>ctl.abort(), tempo);
  try { return await fetch(driveUrl(acao, q), {method:'POST', headers:h, body: json ? JSON.stringify(json) : (corpo || undefined), signal:ctl.signal}); }
  catch(e){ throw new Error(e && e.name==='AbortError' ? 'o Drive demorou demais para responder' : 'sem conexão com a função do Drive'); }
  finally { clearTimeout(t); }
}
async function driveJson(acao, op){
  const r = await driveFetch(acao, op);
  let j = null; try { j = await r.json(); } catch(_){}
  if (!r.ok) throw Object.assign(new Error((j && j.erro) || ('o Drive respondeu '+r.status)), {status:r.status});
  return j;
}

/* ---------- ligado ou não (confere uma vez por login) ---------- */
function driveVerificar(forcar){
  if (!sb || !S.me) return;
  if (!forcar && DRV.uid===S.me.id && DRV.estado!==undefined) return;
  const uid = DRV.uid = S.me.id; DRV.estado = 'conferindo';
  DRV.p = driveJson('estado', {tempo:15000})
    .then(j=>{ if (DRV.uid===uid) DRV.estado = j && j.ligado ? {ligado:true, raiz:j.raiz||null, padrao:Number(j.padrao)||1} : {ligado:false, motivo:(j && j.motivo) || 'a função não disse o motivo'}; })
    .catch(e=>{ if (DRV.uid===uid) DRV.estado = {ligado:false, motivo: e.status ? e.message : 'a função "drive" não respondeu (ainda não foi publicada no Supabase?)'}; })
    .then(()=>{ if (DRV.uid===uid){ agendar(); driveDesenharModal(); } });
}
function driveLigado(){
  if (S.me && DRV.uid!==S.me.id) driveVerificar();
  return !!(S.me && DRV.uid===S.me.id && DRV.estado && DRV.estado.ligado);
}
/* para gravar: espera a conferência que estiver em andamento (até 10 s) */
async function driveLigadoAgora(){
  driveLigado();
  if (DRV.estado==='conferindo' && DRV.p) await Promise.race([DRV.p, new Promise(r=>setTimeout(r, 10000))]);
  return driveLigado();
}

/* ---------- arquivos no documento ---------- */
const ehDrive = a => !!(a && a.driveId);
const chaveAnx = a => !a ? '' : a.driveId ? 'd:'+a.driveId : 'c:'+(a.caminho||'');
const anxDoDrive = (r, extra) => Object.assign({driveId:r.id, nome:r.nome, link:r.link, tam:r.tam!=null ? r.tam : null, mime:r.mime||''}, extra||{});
function driveTemArquivos(d){
  const l = [d.mapaPdf, ...Object.values(d.anexos||{}).flat(), ...(Array.isArray(d.notas) ? d.notas : []),
    ...Object.values(d.fornecedores||{}).flatMap(f=>(f && Array.isArray(f.ocAnexos)) ? f.ocAnexos : []), ...revisoesMapa(d).map(r=>r.pdf)];
  return l.some(ehDrive);
}
/* nome do fornecedor para o nome do arquivo: o da coluna do mapa (a função tira os caracteres que o Drive
   não aceita); coluna em branco = o nome do arquivo recebido */
function nomeFornDrive(f, arq){
  const n = f && (f.nome || f.nomeInformado);
  return n ? String(n).replace(/\s+/g,' ').trim().slice(0,60) : (nomeDoArquivo(arq||'') || 'Fornecedor').toUpperCase().slice(0,40);
}
/* a cotação, para a função achar a pasta dela: pelo nº (02 Cotações) ou, sem nº, pelo id interno (03 Prévios) */
const cotDrive = (d, id) => ({numero:d.numero||null, cot:id||'', assunto:d.assunto||'', material:d.assunto||'',
  previoData: objPrevio(d).criadoEm || d.criadoEm || d.data || ''});
const idDoDoc = d => { for (const [k, v] of S.docs) if (v===d) return k; return ''; };
/* dados para o nome padrão ("P15-COT-025 - ORC - …") — a função monta o nome */
function dadosDrive(d, info, nomeOriginal, id){
  const fs = d.fornecedores || {};
  const f = info.fid ? fs[info.fid] : null;
  const x = Object.assign(cotDrive(d, id || idDoDoc(d)), {nomeOriginal:nomeOriginal||''});
  if (info.data) x.data = info.data;
  if (info.tipo==='orcamento'){
    x.fornecedor = nomeFornDrive(f, nomeOriginal);
    const temPreco = Object.values((d.precos||{})[info.fid]||{}).some(v=>typeof v==='number');
    x.rev = info.rev!=null ? info.rev : temPreco ? (Number(f && f.rev)||0)+1 : 0;   // coluna já com preço = vai ser revisão
  } else if (info.tipo==='oc'){
    x.fornecedor = nomeFornDrive(f, ''); x.oc = f ? numOC(f) : '';
  } else if (info.tipo==='nota'){
    x.fornecedor = [...new Set([...new Set(Object.values(d.escolha||{}))].map(fid=>fs[fid] && fs[fid].nome ? curto(fs[fid].nome) : '').filter(Boolean))].slice(0,2).join(' e ');
    x.data = info.data || hoje();
  } else if (info.tipo==='mapa') x.rev = info.rev||0;
  return x;
}
/* grava um arquivo no Drive; null = não deu (quem chamou guarda no Supabase, como antes) */
async function driveSubir(id, file, info){
  const d = S.docs.get(id) || {};
  try {
    const r = await driveJson('enviar', {q:{obra:obraDoc(d)||'', tipo:info.tipo, dados:dadosDrive(d, info, file.name, id)}, corpo:file, tipo:file.type||'application/octet-stream', tempo:180000});
    return anxDoDrive(r, {tam:file.size, nomeOriginal:file.name});
  } catch(e){
    DRV.falhou = {em:new Date().toISOString(), msg:e.message};
    console.warn('Drive: não gravou', file.name, e);
    setTimeout(()=>toast(`O Drive não gravou "${file.name}" (${e.message}). Ficou guardado no sistema.`), 1200);
    return null;
  }
}
/* bytes do arquivo (Drive pela função; antigo, pelo Supabase) */
async function baixarArquivo(a){
  if (ehDrive(a)){
    const r = await driveFetch('baixar', {q:{id:a.driveId}, tempo:120000});
    if (!r.ok){ let m = ''; try { m = (await r.json()).erro; } catch(_){} throw new Error(m || 'o Drive respondeu '+r.status); }
    const b = await r.blob();
    const tipo = (r.headers.get('content-type') || a.mime || '').split(';')[0];
    return tipo && b.type!==tipo ? new Blob([b], {type:tipo}) : b;
  }
  const {data, error} = await sb.storage.from('anexos').download(a.caminho);
  if (error || !data) throw new Error((error && error.message) || 'arquivo não veio');
  return data;
}
/* abrir: pela função (serve para todos, sem conta Google); sem a função, pelo link do Drive */
async function driveAbrir(a){
  const janela = window.open('', '_blank');
  const ir = url => { if (janela) janela.location.href = url; else location.href = url; };
  try {
    if (!(await driveLigadoAgora())) throw new Error('Drive desligado');
    const url = URL.createObjectURL(await baixarArquivo(a));
    setTimeout(()=>URL.revokeObjectURL(url), 10*60000);
    ir(url);
  } catch(e){
    if (a.link) ir(a.link);
    else { if (janela) janela.close(); toast('Não foi possível abrir o arquivo: '+e.message); }
  }
}

/* ---------- arquivo já usado? (marca na lista do Drive) ---------- */
const numeroNoNome = nome => { const m = /\bcot(?:a[cç][aã]o)?\.?\s*(?:n[º°o.]?\s*)?[-_ #]*(\d{1,6})\b/i.exec(String(nome||'')); return m ? Number(m[1]) : null; };
function usoDoArquivo(arq, comNome){
  for (const d of S.docs.values()){
    const l = [d.mapaPdf, ...revisoesMapa(d).map(r=>r.pdf), ...Object.values(d.anexos||{}).flat(), ...(Array.isArray(d.notas) ? d.notas : []),
      ...Object.values(d.fornecedores||{}).flatMap(f=>(f && Array.isArray(f.ocAnexos)) ? f.ocAnexos : [])];
    if (l.some(a=>a && a.driveId===arq.id)) return 'usado na cot. '+driveNumCot(d);
  }
  const n = comNome ? numeroNoNome(arq.nome) : null;
  if (n && [...S.docs.values()].some(d=>Number(d.numero)===n)) return 'a cot. nº '+n+' já existe';
  return null;
}

/* ---------- lista de uma pasta da obra ---------- */
/* extra: {dados, tipo} da pasta da cotação ("cotacao": a função acha a pasta pelo nº ou pelo id do prévio) */
const chaveLista = (obra, pasta, extra) => (obra||'-')+'|'+pasta+(extra ? '|'+JSON.stringify(extra) : '');
function driveListar(obra, pasta, forcar, extra){
  const k = chaveLista(obra, pasta, extra), L = DRV.listas.get(k);
  if (!forcar && L && (L.fase==='carregando' || (L.fase==='pronto' && Date.now()-L.em < 30000))) return;
  DRV.listas.set(k, Object.assign({}, L||{}, {fase:'carregando'}));
  driveJson('listar', {q:Object.assign({obra:obra||'', pasta}, extra||{})})
    .then(j=>DRV.listas.set(k, {fase:'pronto', arquivos:(j && j.arquivos)||[], link:j && j.pasta ? j.pasta.link : '', caminho:j && j.pasta ? j.pasta.caminho||'' : '', em:Date.now()}))
    .catch(e=>DRV.listas.set(k, {fase:'erro', msg:e.message, em:Date.now()}))
    .then(()=>{ agendar(); driveDesenharModal();
      const M = DRV.modal, L = DRV.listas.get(k);
      if (M && M.arrumar && L && L.fase==='pronto' && chaveLista(M.obra, M.pasta, M.extra)===k) M.arrumar(L.arquivos||[]); });
}
const ehPdf = a => /pdf/i.test(a.mime||'') || /\.pdf$/i.test(a.nome||'');
const ehPdfOuImagem = a => ehPdf(a) || /^image\//i.test(a.mime||'') || /\.(png|jpe?g|webp|heic)$/i.test(a.nome||'');
/* op: {aceita(arq), usado(arq) -> texto|null, aoClicar(arq), ocupado: id do arquivo sendo aberto | true} */
function driveListaEl(obra, pasta, op){
  const L = DRV.listas.get(chaveLista(obra, pasta, op.extra));
  if (!L) driveListar(obra, pasta, false, op.extra);
  const atualizar = el('button',{type:'button', class:'link small', title:'Ler a pasta de novo', onclick:()=>{ driveListar(obra, pasta, true, op.extra); agendar(); driveDesenharModal(); }}, '↻ Atualizar');
  const nomePasta = (L && L.caminho) || (pasta==='historico' ? '00 Base' : obra ? nomeObra(obra) : 'Sem obra') + ' / ' + DRIVE_PASTAS[pasta];
  const cab = el('div',{class:'drv-cab small muted'}, '📁 ',
    L && L.link ? el('a',{class:'link', href:L.link, target:'_blank', rel:'noopener', title:'Abrir a pasta no Google Drive'}, nomePasta) : nomePasta, ' · ', atualizar);
  if (!L || L.fase==='carregando' && !L.arquivos) return el('div',{class:'drv-lista'}, cab, el('p',{class:'small muted drv-vazio', role:'status'}, el('span',{class:'gira', 'aria-hidden':'true'}), ' Lendo a pasta do Drive…'));
  if (L.fase==='erro') return el('div',{class:'drv-lista'}, cab, el('p',{class:'small aviso-txt drv-vazio'}, 'Não foi possível ler a pasta: '+L.msg));
  const arqs = (L.arquivos||[]).filter(op.aceita || (()=>true));
  if (!arqs.length) return el('div',{class:'drv-lista'}, cab, el('p',{class:'small muted drv-vazio'}, (L.arquivos||[]).length ? 'Nenhum arquivo que dê para usar aqui nesta pasta.' : 'Pasta vazia. Ponha o arquivo nela pelo Google Drive e clique em Atualizar, ou use o do computador.'));
  return el('div',{class:'drv-lista'}, cab,
    el('ul',{class:'drv-arqs'}, arqs.map(a=>{
      const uso = op.usado ? op.usado(a) : null;
      const abrindo = op.ocupado===a.id;
      return el('li',{},
        el('button',{type:'button', class:'drv-arq'+(uso?' usado':''), disabled: op.ocupado ? true : null, title: uso ? `${a.nome} (${uso})` : 'Usar '+a.nome, onclick:()=>op.aoClicar(a)},
          el('span',{class:'drv-ic', 'aria-hidden':'true'}, abrindo ? el('span',{class:'gira'}) : /^image\//.test(a.mime||'') ? '🖼' : '📄'),
          el('span',{class:'drv-nome'}, a.nome),
          el('span',{class:'drv-data small muted'}, fmtDH(a.criado)),
          uso ? el('span',{class:'drv-uso small'}, uso) : null));
    })));
}

/* ---------- Nova cotação: mapas da obra no Drive ---------- */
function driveListaNova(){
  if (!driveLigado() || !NOVA.obra) return null;
  return el('div',{class:'drv-nova'},
    el('div',{class:'small', style:'font-weight:600'}, 'Mapas de cotação no Drive desta obra (o mais novo em cima):'),
    driveListaEl(NOVA.obra, 'mapas', {aceita:ehPdf, usado:a=>usoDoArquivo(a, true), ocupado: NOVA.fase==='lendo' ? (DRV.abrindoNova||true) : null, aoClicar:driveMapaParaNova}),
    el('p',{class:'small muted', style:'margin:0'}, 'Um clique lê o mapa e cria a cotação. O PDF escolhido do computador também fica guardado nessa pasta.'));
}
async function driveMapaParaNova(arq){
  if (NOVA.fase==='lendo') return;
  NOVA.fase='lendo'; NOVA.msg='Baixando do Drive…'; NOVA.arq=arq.nome; DRV.abrindoNova = arq.id; render();
  let b;
  try { b = await baixarArquivo({driveId:arq.id, mime:arq.mime}); }
  catch(e){ DRV.abrindoNova = null; NOVA.fase='erro'; NOVA.msg=`Não foi possível baixar "${arq.nome}" do Drive: ${e.message}. Nada foi criado.`; render(); return; }
  DRV.abrindoNova = null; NOVA.fase='escolher';
  await novaPorPdf(new File([b], arq.nome, {type:'application/pdf'}), arq.nome, {drive:arq});
}
/* PDF do mapa da cotação nova: o do Drive ganha o nome padrão (e vai para a obra do mapa);
   o do computador é gravado na pasta. null = sem Drive (fica como antes: só o nome no histórico). */
async function driveMapaDaNova(m, origem, obra){
  if (!origem || !(await driveLigadoAgora())) return null;
  const dados = {numero:m.numero, material:assuntoDosItens(m.itens), assunto:assuntoDosItens(m.itens), rev:0};
  const arq = origem.drive;
  try {
    if (arq){
      const r = await driveJson('renomear', {json:{id:arq.id, obra:obra||'', pasta:'mapas', tipo:'mapa', dados}});
      return anxDoDrive(r, {nomeOriginal:arq.nome});
    }
    const f = origem.arquivo; if (!f) return null;
    const r = await driveJson('enviar', {q:{obra:obra||'', tipo:'mapa', dados:Object.assign(dados, {nomeOriginal:f.name||''})}, corpo:f, tipo:'application/pdf', tempo:180000});
    return anxDoDrive(r, {tam:f.size, nomeOriginal:f.name||''});
  } catch(e){
    console.warn('Drive: mapa da cotação nova', e);
    if (arq) return anxDoDrive(arq, {nomeOriginal:arq.nome});   // não renomeou, mas o arquivo está lá
    setTimeout(()=>toast('O PDF do mapa não foi guardado no Drive ('+e.message+'). A cotação foi criada assim mesmo.'), 1500);
    return null;
  }
}
/* link "📄 Mapa do UAU" no cabeçalho da cotação */
function linkMapaPdf(d){
  driveLigado();   // já confere o Drive ao abrir a cotação (a obra não passa pela lista)
  const a = d && d.mapaPdf;
  if (!a || !(a.driveId || a.caminho) || !pode('precos')) return null;
  return el('span',{}, '📄 ', el('a',{class:'link', href:'#', title:a.nome||'PDF do mapa', onclick:e=>{ e.preventDefault(); abrirAnexo(a); }}, 'Mapa do UAU'));
}

/* ---------- janela "Escolher arquivo" (Recarregar mapa e "+" do fornecedor) ---------- */
/* op: {titulo, sub, obra, pasta, extra, topo() (elemento acima da lista), pe (texto do rodapé), aceita, accept, usado, aoDrive(arq) async, aoComputador(File[])} */
function driveEscolher(op){
  DRV.modal = Object.assign({ocupado:null}, op);
  driveListar(op.obra, op.pasta, false, op.extra);
  driveDesenharModal();
  setTimeout(()=>{ const b = document.querySelector('#drv-modal .drv-arq, #drv-modal .btn.pri'); if (b) b.focus(); }, 30);
}
function driveFecharModal(){ DRV.modal = null; driveDesenharModal(); }
function driveDesenharModal(){
  let cx = document.getElementById('drv-modal');
  const M = DRV.modal;
  if (!M){ if (cx) cx.remove(); return; }
  if (!cx){
    cx = el('div',{id:'drv-modal', class:'drv-fundo', onclick:e=>{ if (e.target===cx && !DRV.modal.ocupado) driveFecharModal(); }});
    document.body.append(cx);
  }
  const inp = el('input',{type:'file', accept:M.accept||'application/pdf', hidden:true, onchange:e=>{ const fs=[...(e.target.files||[])]; e.target.value=''; if (!fs.length) return; driveFecharModal(); M.aoComputador(fs); }});
  cx.replaceChildren(el('div',{class:'drv-caixa painel', role:'dialog', 'aria-modal':'true', 'aria-label':M.titulo},
    el('div',{class:'barra'}, el('h3',{style:'margin:0'}, M.titulo), el('span',{class:'esp'}),
      el('button',{type:'button', class:'x', 'aria-label':'Fechar', disabled: M.ocupado ? true : null, onclick:driveFecharModal}, '×')),
    M.sub ? el('p',{class:'small muted', style:'margin:0'}, M.sub) : null,
    M.topo ? M.topo() : null,
    driveListaEl(M.obra, M.pasta, {extra:M.extra, aceita:M.aceita, usado:M.usado, ocupado:M.ocupado, aoClicar:async arq=>{
      if (DRV.modal!==M || M.ocupado) return;
      M.ocupado = arq.id; driveDesenharModal();
      try { await M.aoDrive(arq); if (DRV.modal===M) driveFecharModal(); }
      catch(e){ M.ocupado = null; driveDesenharModal(); toast('Não foi possível usar "'+arq.nome+'": '+e.message); }
    }}),
    el('div',{class:'barra drv-pe'}, inp,
      el('button',{type:'button', class:'btn pri', disabled: M.ocupado ? true : null, onclick:()=>inp.click()}, '💻 Do computador…'),
      el('span',{class:'small muted'}, M.pe || 'Ele também fica guardado nesta pasta.'),
      el('span',{class:'esp'}),
      el('button',{type:'button', class:'btn', disabled: M.ocupado ? true : null, onclick:driveFecharModal}, 'Cancelar'))));
}
document.addEventListener('keydown', e=>{ if (e.key==='Escape' && DRV.modal && !DRV.modal.ocupado) driveFecharModal(); });
window.addEventListener('hashchange', ()=>{ if (DRV.modal) driveFecharModal(); });

/* "+" do fornecedor com o Drive ligado: os arquivos da cotação em "02 Cotações" (no prévio, "03 Prévios"), sem subpasta,
   só os orçamentos, + computador. Função antiga: a pasta antiga "2 Orçamentos dos fornecedores". */
function driveEscolherOrcamento(id, forn){
  const d = S.docs.get(id) || {};
  const nome = forn.nome || forn.nomeInformado;
  const p2 = driveP2();
  driveEscolher({titulo:'Orçamento de '+(nome ? curto(nome) : 'fornecedor'), sub:`Cotação ${driveNumCot(d)} · escolha o PDF ou a foto do orçamento.`,
    obra:obraDoc(d), pasta: p2 ? 'cotacao' : 'orcamentos', extra: p2 ? {dados:cotDrive(d, id), tipo:'orcamento'} : null, aceita:ehPdfOuImagem, accept:ACEITA_ORC, usado:a=>usoDoArquivo(a, false),
    topo: ()=>{ const A = DRV.modal && DRV.modal.arrumando; return A ? el('p',{class:'small muted', role:'status', style:'margin:0'}, el('span',{class:'gira', 'aria-hidden':'true'}), ' '+A.msg) : null; },
    arrumar: p2 && podeMexer() ? arqs=>driveArrumarNomes(id, arqs) : null,
    aoDrive: arq=>driveOrcamentoDoDrive(id, forn, arq),
    aoComputador: fs=>carregarNaColuna(id, forn, fs)});
}

/* ---------- arquivos soltos na pasta da cotação: nome padrão com o fornecedor lido do próprio orçamento ----------
   A Joci põe o PDF ou a foto do jeito que veio ("Cot-17390-Luxcenter.pdf"). Ao abrir o "+", cada arquivo fora do padrão
   é lido (cabeçalho: nome da empresa perto do CNPJ, sem ser a ZR3) e vira "P13-COT-567 - ORC - LUXCENTER … - rev0 - data.pdf". */
const jaNoPadraoArq = nome => /^Cot\s+(\d+|sem nº)\s+-\s/i.test(String(nome||'')) || /^(P\d{2,3}-)?(COT-(\d{3,}|sem nº)|PREV)\s-\s/.test(String(nome||''));
const PALAVRAS_EMPRESA = /\b(comercio|comercial|materiais|material|distribuidora|distribuicao|industria|eletric|hidraul|ferragens|ferro|aco|construc|tubos|conexoes|madeireira|atacad|representac|metalurg|tintas|vidros|cimento|eletro|parafusos)/;
const NAO_E_EMPRESA = /\b(rua|r\.|avenida|av\.|rodovia|bairro|cep|sala|centro|fone|telefone|celular|whats|orcamento|pedido|proposta|validade|data|pagina|cliente|vendedor|documento|recibo|cnpj|cpf|inscri|emitente|endereco|cidade|nome|total|subtotal|condicao|pagamento|entrega|frete|prazo|e-?mail|site|www|http|funcionari[oa]|atendente|representante|consultor|vendas)\b/;
/* palavras inteiras do começo, antes das letras espaçadas: "SSA M A T E RI A I S" -> "SSA" */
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
/* a coluna desta cotação que já é deste fornecedor (mesma palavra que não seja genérica, ex.: LUXCENTER) */
function colunaDoFornecedor(d, nome){
  const pal = s => new Set(semAcentoMin(s).split(/[^a-z0-9]+/).filter(w=>w.length >= 3 && !GENERICAS.has(w)));
  const A = pal(nome); if (!A.size) return null;
  for (const [fid, f] of Object.entries(d.fornecedores||{})){
    if (!f || !f.nome) continue;
    for (const w of pal(f.nome)) if (A.has(w)) return Object.assign({id:fid}, f);
  }
  return null;
}
/* nome da empresa lido do próprio arquivo -> {forn, col} (col = a coluna desta cotação que já é dele) */
function fornecedorDoArquivo(d, a, texto){
  const lido = nomeEmpresaDoTexto(texto);
  const col = lido ? colunaDoFornecedor(d, lido) : null;
  const forn = (col && col.nome) || lido || (nomeDoArquivo(a.nome) || '').toUpperCase();
  return {forn: String(forn||'').replace(/\s+/g,' ').trim().slice(0, 60), col};
}
/* o arquivo é desta cotação? Linhas do orçamento que casam com itens do mapa e com a MESMA quantidade.
   Com o nº da cotação no nome do arquivo basta 1 linha; sem, pelo menos 2 e metade das linhas. */
/* pontos: quantas linhas casam com item + quantidade + descrição (0 = não é desta cotação). O servidor usa para
   escolher a melhor cotação da obra quando o arquivo solto serviria para mais de uma. */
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
async function lerArquivoDrive(a){
  if (DRV.lidos.has(a.id)) return DRV.lidos.get(a.id);
  const blob = await baixarArquivo({driveId:a.id, mime:a.mime});
  const r = await lerPdfFornecedor(new File([blob], a.nome, {type: a.mime || blob.type || 'application/pdf'}), ()=>{});
  const guarda = {linhas:r.linhas, texto:r.texto};
  DRV.lidos.set(a.id, guarda);
  return guarda;
}
/* Ao abrir o "+" (pasta da cotação):
   1. arquivo fora do padrão DENTRO da pasta da cotação: ganha o nome padrão com o fornecedor lido do arquivo;
   2. cópia repetida dentro da pasta (mesmo conteúdo, "… (2).pdf" ou fora do padrão, não usada): vai para a lixeira do Drive;
   3. arquivo solto em "02 Cotações" (a Joci põe lá do jeito que veio): se for desta cotação (pelo conteúdo), vai para a pasta
      dela com o nome padrão; se for cópia igual de um que já está na pasta, vai para a lixeira. Os de outra cotação ficam. */
async function driveArrumarNomes(id, arqs){
  const M = DRV.modal;
  if (!M || M.arrumando || DRV.arrumandoCot===id) return;
  const d0 = S.docs.get(id); if (!d0) return;
  const obra = obraDoc(d0)||'';
  if (!obra) return;
  DRV.arrumandoCot = id;
  let mudou = 0, lixo = 0, trouxe = 0;
  const passo = (msg, feito, total) => { if (DRV.modal===M){ M.arrumando = {msg, feito, total}; driveDesenharModal(); } };
  const naPasta = arqs.filter(a=>a && a.id).slice();
  const igualNaPasta = (a, fora) => a.md5 && naPasta.find(b=>b.id!==a.id && b.md5===a.md5 && String(b.tam)===String(a.tam) && !(fora && fora(b)));
  const usado = a => !!usoDoArquivo(a, false);
  const repetido = async (a, igual) => { await driveJson('repetido', {json:{id:a.id, igual:igual.id}}); DRV.arrumados.set(a.id, 'lixeira'); lixo++; };
  const nomeia = async (a, d, r) => {
    const {forn, col} = fornecedorDoArquivo(d, a, r.texto);
    if (!forn) return null;
    const dados = dadosDrive(d, {tipo:'orcamento', fid: col ? col.id : null}, a.nome, id);
    dados.fornecedor = forn;
    if (!col) dados.rev = 0;
    const j = await driveJson('renomear', {json:{id:a.id, tipo:'orcamento', dados, obra}});
    DRV.arrumados.set(a.id, forn);
    return j;
  };
  try {
    // 2. cópias repetidas dentro da pasta (fica a usada / a do padrão)
    for (const a of naPasta.slice()){
      if (!ehPdfOuImagem(a) || usado(a) || DRV.arrumados.get(a.id)==='lixeira' || (jaNoPadraoArq(a.nome) && !copiaN(a.nome))) continue;
      const fica = igualNaPasta(a, b=>DRV.arrumados.get(b.id)==='lixeira' || (copiaN(b.nome) && !usado(b)));
      if (!fica) continue;
      try { await repetido(a, fica); naPasta.splice(naPasta.indexOf(a), 1); } catch(e){ console.warn('Drive: não apagou a cópia', a.nome, e); }
    }
    // 1. fora do padrão dentro da pasta
    const pend = naPasta.filter(a=>ehPdfOuImagem(a) && !jaNoPadraoArq(a.nome) && !DRV.arrumados.has(a.id) && !usado(a));
    for (let k = 0; k < pend.length; k++){
      const a = pend[k];
      passo('Pondo os arquivos da pasta no padrão: lendo '+(k+1)+' de '+pend.length+' (nome do fornecedor)…');
      DRV.arrumados.set(a.id, '');   // não tenta de novo nesta sessão, mesmo se falhar
      try { const d = S.docs.get(id); if (!d) break; if (await nomeia(a, d, await lerArquivoDrive(a))) mudou++; }
      catch(e){ console.warn('Drive: não arrumou o nome de', a.nome, e); }
    }
    // 3. soltos em "02 Cotações"
    passo('Procurando orçamentos desta cotação soltos em "02 Cotações"…');
    let soltos = [];
    try { const j = await driveJson('listar', {q:{obra, pasta:'soltos'}}); soltos = ((j && j.arquivos)||[]).filter(a=>ehPdfOuImagem(a) && !jaNoPadraoArq(a.nome) && DRV.arrumados.get(a.id)!=='lixeira'); }
    catch(e){ console.warn('Drive: não listou os soltos', e); }
    const porMd5 = new Map();
    for (let k = 0; k < soltos.length; k++){
      const a = soltos[k];
      if (DRV.modal!==M) break;   // fechou a janela: para (o que já foi lido fica guardado para a próxima)
      try {
        const fica = igualNaPasta(a);
        if (fica){ await repetido(a, fica); continue; }
        if (DRV.foraDe.has(id+'|'+a.id)) continue;
        passo('Lendo os arquivos soltos em "02 Cotações": '+(k+1)+' de '+soltos.length+'…');
        const d = S.docs.get(id); if (!d) break;
        const r = await lerArquivoDrive(a);
        if (!ehDestaCotacao(d, r, a.nome)){ DRV.foraDe.add(id+'|'+a.id); continue; }
        const igualSolto = a.md5 && porMd5.get(a.md5);
        if (igualSolto){ await repetido(a, igualSolto); continue; }
        const j = await nomeia(a, d, r);
        if (j){ trouxe++; const novo = Object.assign({}, a, {id:j.id||a.id, nome:j.nome||a.nome}); naPasta.push(novo); if (a.md5) porMd5.set(a.md5, novo); }
      } catch(e){ console.warn('Drive: solto', a.nome, e); }
    }
  } finally {
    DRV.arrumandoCot = null;
    if (DRV.modal===M){ M.arrumando = null; driveDesenharModal(); }
    if (mudou || lixo || trouxe){
      driveListar(M.obra, M.pasta, true, M.extra);
      const t = [];
      if (trouxe) t.push(trouxe+(trouxe>1 ? ' orçamentos soltos em "02 Cotações" ganharam' : ' orçamento solto em "02 Cotações" ganhou')+' o nome desta cotação');
      if (mudou) t.push(mudou+(mudou>1 ? ' arquivos ganharam' : ' arquivo ganhou')+' o nome padrão com o fornecedor');
      if (lixo) t.push(lixo+(lixo>1 ? ' cópias repetidas foram' : ' cópia repetida foi')+' para a lixeira do Drive');
      toast(t.join('; ')+'.');
    }
  }
}
/* liga o arquivo do Drive à coluna do fornecedor (sem copiar), arruma o nome e já lê os preços */
async function driveOrcamentoDoDrive(id, forn, arq){
  let d = S.docs.get(id);
  if (!d || !aceitaFornecedor(d)) throw new Error('esta cotação não aceita mais orçamento novo');
  const atual = Array.isArray((d.anexos||{})[forn.id]) ? d.anexos[forn.id] : [];
  const ja = atual.find(x=>x && x.driveId===arq.id);
  if (ja){ toast('Este arquivo já está neste fornecedor. Lendo de novo.'); driveFecharModal(); await lerAnexo(id, forn, ja); return; }
  let a = anxDoDrive(arq, {nomeOriginal:arq.nome});
  try {
    const r = await driveJson('renomear', {json:Object.assign({id:arq.id, tipo:'orcamento', dados:dadosDrive(d, {tipo:'orcamento', fid:forn.id}, arq.nome, id)}, driveP2() ? {obra:obraDoc(d)||''} : {})});
    a = anxDoDrive(r, {nomeOriginal:arq.nome});
  } catch(e){ console.warn('Drive: não renomeou', e); }
  d = S.docs.get(id) || d;
  const agora = Array.isArray((d.anexos||{})[forn.id]) ? d.anexos[forn.id] : [];
  const patch = {anexos:{[forn.id]: agora.concat([a])}};
  // coluna ainda sem nome ("Fornecedor 2"): ganha o nome do fornecedor que está no nome padrão do arquivo
  const col = (d.fornecedores||{})[forn.id] || {};
  const doArq = / - ORC - /i.test(a.nome||'') ? nomeDoArquivo(a.nome) : '';
  if (!String(col.nome||'').trim() && doArq){ patch.fornecedores = {[forn.id]:{nome:doArq.toUpperCase()}}; forn = Object.assign({}, forn, {nome:doArq.toUpperCase()}); }
  await salvar(id, patch, `Ligou o arquivo ${a.nome} do Drive (${curto(forn.nome)||'fornecedor'})`);
  driveFecharModal();   // a leitura pode demorar (foto): a janela fecha já
  await lerAnexo(id, forn, a);
}
/* "↻ Recarregar mapa de cotação" com o Drive ligado */
function driveEscolherMapaRev(id){
  const d = S.docs.get(id) || {};
  driveEscolher({titulo:'Mapa de cotação novo', sub:`Cotação ${driveNumCot(d)} · escolha o PDF novo do "Mapa de Cotação" do UAU. Antes de gravar, aparece o que mudou.`,
    obra:obraDoc(d), pasta:'mapas', aceita:ehPdf, accept:'application/pdf,.pdf', usado:a=>usoDoArquivo(a, true),
    aoDrive: async arq=>{ const b = await baixarArquivo({driveId:arq.id, mime:arq.mime}); lerRevMapa(id, new File([b], arq.nome, {type:'application/pdf'}), {drive:arq}); },
    aoComputador: fs=>lerRevMapa(id, fs[0])});
}
/* PDF da revisão do mapa no Drive; null = sem Drive ou falhou (quem chamou guarda no Supabase) */
async function driveGuardarMapaRev(id, d, R, n){
  if (!(await driveLigadoAgora())) return null;
  const dados = Object.assign(cotDrive(d, id), {rev:n, nomeOriginal:R.arquivo});
  const arq = R.origem && R.origem.drive;
  try {
    if (arq){
      const r = await driveJson('renomear', {json:{id:arq.id, obra:obraDoc(d)||'', pasta:'mapas', tipo:'mapa', dados}});
      return anxDoDrive(r, {nomeOriginal:arq.nome});
    }
    const r = await driveJson('enviar', {q:{obra:obraDoc(d)||'', tipo:'mapa', dados}, corpo:R.file, tipo:'application/pdf', tempo:180000});
    return anxDoDrive(r, {tam:R.file.size, nomeOriginal:R.arquivo});
  } catch(e){
    console.warn('Drive: PDF da revisão', e);
    return arq ? anxDoDrive(arq, {nomeOriginal:arq.nome}) : null;
  }
}

/* ---------- nota pequena para o dev e bloco na tela "Equipe e obras" ---------- */
function driveNotaDev(){
  const lig = driveLigado();
  if (!ehDev() || lig || DRV.estado==='conferindo' || DRV.estado===undefined) return null;
  return el('span',{class:'drv-nota small', title:'Arquivos vão para o Supabase, como antes. Motivo: '+((DRV.estado && DRV.estado.motivo)||'?')}, 'Drive desligado');
}
/* arquivos antigos (só no Supabase) de todas as cotações */
function driveAntigos(){
  const out = [];
  const velho = a => a && a.caminho && !a.driveId;
  for (const [id, d] of S.docs){
    for (const [fid, l] of Object.entries(d.anexos||{})) if (Array.isArray(l)) l.forEach((a,i)=>{ if (velho(a)) out.push({id, a, info:{tipo:'orcamento', fid, rev:i}}); });
    for (const [fid, f] of Object.entries(d.fornecedores||{})) if (f && Array.isArray(f.ocAnexos)) f.ocAnexos.forEach(a=>{ if (velho(a)) out.push({id, a, info:{tipo:'oc', fid}}); });
    if (Array.isArray(d.notas)) d.notas.forEach(a=>{ if (velho(a)) out.push({id, a, info:{tipo:'nota', data:a.em ? String(a.em).slice(0,10) : ''}}); });
    revisoesMapa(d).forEach(r=>{ if (velho(r.pdf)) out.push({id, a:r.pdf, info:{tipo:'mapa', rev:Number(r.n)||0}}); });
    if (velho(d.mapaPdf)) out.push({id, a:d.mapaPdf, info:{tipo:'mapa', rev:0}});
  }
  return out;
}
/* patch que troca, nas listas da cotação, os antigos já copiados (caminho -> dados do Drive). Fica o "caminho" (o antigo continua no Supabase). */
function driveTrocaNoDoc(d, novos){
  const troca = a => (a && a.caminho && !a.driveId && novos.has(a.caminho)) ? Object.assign({}, a, novos.get(a.caminho)) : a;
  const mexe = l => Array.isArray(l) && l.some(a=>a && a.caminho && !a.driveId && novos.has(a.caminho));
  const patch = {};
  for (const [fid, l] of Object.entries(d.anexos||{})) if (mexe(l)) (patch.anexos = patch.anexos || {})[fid] = l.map(troca);
  for (const [fid, f] of Object.entries(d.fornecedores||{})) if (f && mexe(f.ocAnexos)) (patch.fornecedores = patch.fornecedores || {})[fid] = {ocAnexos: f.ocAnexos.map(troca)};
  if (mexe(d.notas)) patch.notas = d.notas.map(troca);
  if (Array.isArray(d.mapaRevisoes) && d.mapaRevisoes.some(r=>r && mexe([r.pdf]))) patch.mapaRevisoes = d.mapaRevisoes.map(r=>r && r.pdf ? Object.assign({}, r, {pdf:troca(r.pdf)}) : r);
  if (d.mapaPdf && mexe([d.mapaPdf])) patch.mapaPdf = troca(d.mapaPdf);
  return patch;
}
/* "Copiar arquivos antigos para o Drive" (só dev). Pode rodar de novo: pula o que já tem driveId, e a função
   não duplica no Drive o que já copiou (marca cada cópia com o caminho antigo). */
async function driveCopiarAntigos(calado){   // calado = parte do "Reorganizar" (sem aviso no fim)
  if (!ehDev() || (DRV.mig && DRV.mig.rodando)) return;
  if (!(await driveLigadoAgora())){ if (!calado) toast('O Drive está desligado. Nada foi copiado.'); return; }
  const lista = driveAntigos();
  if (!lista.length){ if (!calado) toast('Não há arquivo antigo para copiar.'); return; }
  DRV.mig = {rodando:true, feitos:0, total:lista.length, copiados:0, erros:[]}; agendar();
  const porDoc = new Map();
  for (const x of lista){ if (!porDoc.has(x.id)) porDoc.set(x.id, []); porDoc.get(x.id).push(x); }
  for (const [id, itens] of porDoc){
    const novos = new Map();
    for (const x of itens){
      const d = S.docs.get(id) || {};
      try {
        const {data:blob, error} = await sb.storage.from('anexos').download(x.a.caminho);
        if (error || !blob) throw new Error((error && error.message) || 'não veio do Supabase');
        const nome = x.a.nome || x.a.caminho.split('/').pop();
        const tipo = blob.type && blob.type!=='application/octet-stream' ? blob.type : /\.pdf$/i.test(nome) ? 'application/pdf' : /\.png$/i.test(nome) ? 'image/png' : /\.jpe?g$/i.test(nome) ? 'image/jpeg' : (blob.type || 'application/octet-stream');
        const dados = Object.assign(dadosDrive(d, x.info, nome, id), {origem:x.a.caminho});
        const r = await driveJson('enviar', {q:{obra:obraDoc(d)||'', tipo:x.info.tipo, dados}, corpo:blob, tipo, tempo:180000});
        novos.set(x.a.caminho, {driveId:r.id, nome:r.nome, link:r.link, mime:r.mime||tipo, nomeOriginal:nome});
      } catch(e){ DRV.mig.erros.push(`cot. ${driveNumCot(d)}: ${x.a.nome||x.a.caminho} (${e.message})`); }
      DRV.mig.feitos++; agendar();
    }
    if (novos.size){
      const patch = driveTrocaNoDoc(S.docs.get(id) || {}, novos);
      if (Object.keys(patch).length){ await salvar(id, patch, `Copiou ${novos.size} ${novos.size>1?'arquivos antigos':'arquivo antigo'} para o Google Drive`); DRV.mig.copiados += novos.size; }
    }
  }
  DRV.mig.rodando = false; agendar();
  if (!calado) toast(`Cópia para o Drive: ${DRV.mig.copiados} de ${DRV.mig.total} arquivos.` + (DRV.mig.erros.length ? ` ${DRV.mig.erros.length} não foram (veja a lista).` : ''));
}
/* ---------- "Reorganizar o Drive no padrão novo" (só dev) ----------
   1) copia os antigos do Supabase (já no lugar novo); 2) cada arquivo do Drive que as cotações conhecem vai para o
   lugar e o nome padrão (a função "arrumar"; o id do Drive não muda, então o link guardado continua valendo, e o
   nome guardado na cotação é trocado); 3) cada obra: pasta "P15 - Nome", pastas 00/01/02/03, mapas soltos de
   "1 Mapas de cotação" para "01 Mapas de cotação" e as pastas antigas VAZIAS para a lixeira. Nada é apagado.
   Pode rodar de novo: o que já está certo não muda. */
const revDoNome = n => { const m = /\brev\s*(\d+)\b/i.exec(String(n||'')); return m ? Number(m[1]) : null; };
const dataDoNome = n => { const m = /(\d{2})-(\d{2})-(\d{4})/.exec(String(n||'')); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };
function driveConhecidos(){
  const out = [];
  const doDrive = a => a && a.driveId;
  for (const [id, d] of S.docs){
    const obra = obraDoc(d) || '';
    const add = (a, info) => { if (doDrive(a)) out.push({id, obra, a, info}); };
    add(d.mapaPdf, {tipo:'mapa', rev:0, data:d.data || d.criadoEm || ''});
    revisoesMapa(d).forEach(r=>add(r.pdf, {tipo:'mapa', rev:Number(r.n)||0, data:r.em || ''}));
    for (const [fid, l] of Object.entries(d.anexos||{})) if (Array.isArray(l)) l.forEach((a,i)=>{
      const f = (d.fornecedores||{})[fid] || {};
      const rev = revDoNome(a && a.nome) ?? revDoNome(a && a.nomeOriginal) ?? i;
      const r = (Array.isArray(f.revisoes) ? f.revisoes : []).find(x=>x && Number(x.n)===rev);
      add(a, {tipo:'orcamento', fid, rev, data: r && r.em ? r.em : ''});
    });
    for (const [fid, f] of Object.entries(d.fornecedores||{})) if (f && Array.isArray(f.ocAnexos)) f.ocAnexos.forEach(a=>add(a, {tipo:'oc', fid}));
    if (Array.isArray(d.notas)) d.notas.forEach(a=>add(a, {tipo:'nota', data: (a && a.em) || dataDoNome(a && a.nome) || ''}));
  }
  return out;
}
/* patch que troca o nome (e o link) guardados na cotação dos arquivos do Drive que mudaram de nome */
function driveTrocaNomes(d, novos){
  const muda = a => a && a.driveId && novos.has(a.driveId) && (novos.get(a.driveId).nome!==a.nome);
  const troca = a => muda(a) ? Object.assign({}, a, novos.get(a.driveId)) : a;
  const mexe = l => Array.isArray(l) && l.some(muda);
  const patch = {};
  for (const [fid, l] of Object.entries(d.anexos||{})) if (mexe(l)) (patch.anexos = patch.anexos || {})[fid] = l.map(troca);
  for (const [fid, f] of Object.entries(d.fornecedores||{})) if (f && mexe(f.ocAnexos)) (patch.fornecedores = patch.fornecedores || {})[fid] = {ocAnexos: f.ocAnexos.map(troca)};
  if (mexe(d.notas)) patch.notas = d.notas.map(troca);
  if (Array.isArray(d.mapaRevisoes) && d.mapaRevisoes.some(r=>r && muda(r.pdf))) patch.mapaRevisoes = d.mapaRevisoes.map(r=>r && r.pdf ? Object.assign({}, r, {pdf:troca(r.pdf)}) : r);
  if (muda(d.mapaPdf)) patch.mapaPdf = troca(d.mapaPdf);
  return patch;
}
async function driveReorganizar(){
  if (!ehDev() || (DRV.reorg && DRV.reorg.rodando) || (DRV.mig && DRV.mig.rodando)) return;
  if (!(await driveLigadoAgora())){ toast('O Drive está desligado. Nada foi mudado.'); return; }
  if (!driveP2()){ toast('A função "drive" do Supabase ainda é a antiga: publique a nova antes de reorganizar.'); return; }
  const ok = await perguntar({titulo:'Reorganizar o Drive no padrão novo?', texto:'Os arquivos das cotações vão para as pastas novas (P15 - Obra / 01 Mapas · 02 Cotações · 03 Prévios), com o nome novo. '
    + 'Nenhum arquivo é apagado; só as pastas antigas que ficarem vazias vão para a lixeira do Drive. Pode demorar alguns minutos.', sim:'Reorganizar'});
  if (!ok) return;
  const R = DRV.reorg = {rodando:true, fase:'Copiando os arquivos antigos…', feitos:0, total:0, movidos:0, renomeados:0, iguais:0, naoAchados:[], erros:[], obras:[]}; agendar();
  try {
    if (driveAntigos().length) await driveCopiarAntigos(true);
    const lista = driveConhecidos();
    const vistos = new Set(), porDrive = new Map();
    R.fase = 'Arrumando os arquivos:'; R.total = lista.length; agendar();
    for (const x of lista){
      R.feitos++;
      if (vistos.has(x.a.driveId)){ agendar(); continue; }   // o mesmo arquivo em duas cotações: vale a primeira
      vistos.add(x.a.driveId);
      const d = S.docs.get(x.id) || {};
      try {
        const r = await driveJson('arrumar', {json:{id:x.a.driveId, obra:x.obra, tipo:x.info.tipo, dados:dadosDrive(d, x.info, x.a.nomeOriginal || x.a.nome || '', x.id)}, tempo:90000});
        porDrive.set(x.a.driveId, {nome:r.nome, link:r.link});
        if (r.movido) R.movidos++;
        if (r.renomeado) R.renomeados++;
        if (!r.movido && !r.renomeado) R.iguais++;
      } catch(e){
        if (e.status===404) R.naoAchados.push(`cot. ${driveNumCot(d)}: ${x.a.nome||'arquivo'}`);
        else R.erros.push(`cot. ${driveNumCot(d)}: ${x.a.nome||'arquivo'} (${e.message})`);
      }
      agendar();
    }
    R.fase = 'Gravando os nomes novos nas cotações…'; agendar();
    for (const [id, d] of S.docs){
      const patch = driveTrocaNomes(d, porDrive);
      if (Object.keys(patch).length) await salvar(id, patch, 'Reorganizou os arquivos no Google Drive (nomes novos)');
    }
    const obras = new Set(todasObras().map(o=>o.obra_id));
    for (const d of S.docs.values()) obras.add(obraDoc(d) || '');
    R.fase = 'Arrumando as pastas das obras:'; R.feitos = 0; R.total = obras.size; agendar();
    for (const o of obras){
      try { const r = await driveJson('reorganizar', {json:{obra:o}, tempo:90000}); if (r && r.achou) R.obras.push(r); }
      catch(e){ R.erros.push(`obra ${o ? nomeObra(o) : 'sem obra'}: ${e.message}`); }
      R.feitos++; agendar();
    }
  } catch(e){ R.erros.push(e.message || String(e)); }
  R.rodando = false; DRV.listas.clear(); agendar();
  toast(`Drive reorganizado: ${R.movidos} ${R.movidos===1?'arquivo mudou':'arquivos mudaram'} de pasta, ${R.renomeados} de nome.` + (R.erros.length ? ` ${R.erros.length} com erro (veja a lista).` : ''));
}
function driveRelatorioReorg(){
  const R = DRV.reorg; if (!R) return null;
  if (R.rodando) return el('p',{class:'small', role:'status', style:'margin:0'}, el('span',{class:'gira', 'aria-hidden':'true'}), ' ', R.fase, R.total ? ` ${R.feitos} de ${R.total}` : '');
  const lixo = R.obras.flatMap(o=>o.lixeira.map(n=>`${o.pasta} / ${n}`)), fic = R.obras.flatMap(o=>o.mantidas.map(m=>`${o.pasta} / ${m.nome}: ${m.itens} ${m.itens>1?'itens':'item'} que o sistema não conhece (${m.exemplos.join(', ')})`));
  const li = t => el('li',{}, t);
  return el('div',{class:'small', style:'margin:0'},
    el('div',{}, `Última reorganização: ${R.movidos} ${R.movidos===1?'arquivo mudou':'arquivos mudaram'} de pasta, ${R.renomeados} de nome, ${R.iguais} já estavam certos. `
      + `${R.obras.filter(o=>o.renomeada).length} pastas de obra renomeadas, ${R.obras.reduce((n,o)=>n+o.mapasMovidos,0)} mapas soltos levados para "01 Mapas de cotação".`),
    lixo.length ? [el('div',{}, 'Pastas antigas vazias na lixeira do Drive:'), el('ul',{class:'notas small'}, lixo.map(li))] : null,
    fic.length ? [el('div',{}, 'Pastas antigas que ficaram (não estão vazias; veja no Drive):'), el('ul',{class:'notas small'}, fic.map(li))] : null,
    R.naoAchados.length ? [el('div',{}, 'Arquivos que não estão mais no Drive:'), el('ul',{class:'notas small'}, R.naoAchados.slice(0,20).map(li))] : null,
    R.erros.length ? [el('div',{class:'aviso-txt'}, 'Erros:'), el('ul',{class:'notas small'}, R.erros.slice(0,20).map(li))] : null);
}
function driveBlocoDev(){
  if (!ehDev()) return null;
  driveLigado();
  const E = DRV.estado;
  const b = el('div',{class:'adm-bloco'}, el('h4',{}, 'Arquivos no Google Drive'));
  b.append(el('p',{class:'small', style:'margin:0'},
    E===undefined || E==='conferindo' ? el('span',{class:'muted'}, 'Conferindo a ligação com o Drive…')
    : E.ligado ? ['✓ Ligado: os arquivos novos vão para o Drive', E.raiz ? [' (pasta ', el('a',{class:'link', href:E.raiz.link, target:'_blank', rel:'noopener'}, E.raiz.nome||'raiz'), ')'] : null, '.']
    : [el('b',{}, 'Desligado'), ': '+(E.motivo||'?')+'. Os arquivos continuam indo para o Supabase, como antes. Para ligar, siga o guia "Cotacoes ZR3 - ligar o Google Drive".'],
    ' ', el('button',{type:'button', class:'link small', onclick:()=>{ DRV.listas.clear(); driveVerificar(true); agendar(); }}, '↻ Conferir de novo')));
  if (DRV.falhou) b.append(el('p',{class:'small aviso-txt', style:'margin:0'}, `Última falha ao gravar no Drive (${fmtDH(DRV.falhou.em)}): ${DRV.falhou.msg}. O arquivo ficou no Supabase.`));
  const pend = driveAntigos().length, G = DRV.mig;
  b.append(el('div',{class:'barra'},
    el('button',{type:'button', class:'btn', disabled: !(E && E.ligado) || !pend || (G && G.rodando) ? true : null, onclick:driveCopiarAntigos,
      title:'Copia os PDFs e fotos que estão só no Supabase para as pastas das obras no Drive e troca o link na cotação. Pode rodar de novo.'},
      G && G.rodando ? `Copiando ${G.feitos} de ${G.total}…` : `Copiar arquivos antigos para o Drive (${pend})`),
    el('button',{type:'button', class:'btn', disabled: !(E && E.ligado) || (G && G.rodando) || (DRV.reorg && DRV.reorg.rodando) ? true : null, onclick:driveReorganizar,
      title:'Leva os arquivos das cotações para as pastas novas (P15 - Obra / 01 Mapas · 02 Cotações · 03 Prévios) com o nome novo, e copia os antigos. Nada é apagado. Pode rodar de novo.'},
      DRV.reorg && DRV.reorg.rodando ? 'Reorganizando…' : 'Reorganizar o Drive no padrão novo'),
    el('span',{class:'small muted'}, pend ? `${pend} ${pend>1?'arquivos estão':'arquivo está'} só no Supabase.` : 'Todos os arquivos já estão no Drive.')));
  if (DRV.reorg) b.append(driveRelatorioReorg());
  if (G && !G.rodando) b.append(el('p',{class:'small', style:'margin:0'}, `Última cópia: ${G.copiados} de ${G.total} copiados.`,
    G.erros.length ? el('ul',{class:'notas small'}, G.erros.slice(0,20).map(t=>el('li',{}, t))) : null));
  return b;
}

/* ---------- planilhas no Drive: orçamento da obra (.xlsm) e histórico do UAU (.xlsx) ----------
   Os DADOS continuam no Supabase (orcamentos/orcamento_itens, compras_uau); no Drive fica o arquivo de origem:
   "P15 - Obra/00 Orçamento da obra/P15 - ORCAMENTO - rev2 - 2026-12-10.xlsm" e "00 Base/Histórico UAU/HISTORICO UAU - 2026-12-10.xlsx".
   O navegador lê a planilha (SheetJS) do mesmo jeito que a do computador. Sem Drive (ou função antiga): nada muda. */
const ehPlanilha = a => /\.(xlsm|xlsx|xls|csv)$/i.test(a.nome||'');
const drivePlanOk = () => driveLigado() && driveP2() && podeMexer();
/* botão "Escolher do Drive" ao lado de "Importar planilha de orçamento" */
function driveBotaoOrc(){
  if (!drivePlanOk()) return null;
  return el('button',{type:'button', class:'btn', title:'Lista as planilhas da pasta "00 Orçamento da obra" no Google Drive', onclick:driveEscolherOrc}, 'Escolher do Drive');
}
function driveEscolherOrc(){
  const obras = todasObras();
  if (!obras.length){ toast('Cadastre a obra primeiro (tela "Equipe e obras").'); return; }
  if (!obras.some(o=>o.obra_id===DRV.obraOrc)) DRV.obraOrc = obras[0].obra_id;
  driveEscolher({titulo:'Planilha de orçamento da obra', sub:'Escolha a obra e a planilha (.xlsm). O mais novo fica em cima; a importada agora fica marcada.',
    obra:DRV.obraOrc, pasta:'orcobra', aceita:ehPlanilha, accept:'.xlsm,.xlsx,.xls',
    pe:'A do computador também fica guardada na pasta da obra quando você importar.',
    topo:()=>{ const M = DRV.modal;
      const s = el('select',{class:'cell-in', 'aria-label':'Obra', disabled: M.ocupado ? true : null, onchange:e=>{ M.obra = DRV.obraOrc = e.target.value; driveListar(M.obra, 'orcobra'); driveDesenharModal(); }});
      for (const o of todasObras()){ const op = el('option',{value:o.obra_id}, o.nome + (o.ativa===false ? ' (desativada)' : '')); if (o.obra_id===M.obra) op.selected = true; s.append(op); }
      return el('label',{class:'small barra'}, 'Obra ', s); },
    usado:a=>{ const o = listaOrcs().find(x=>x.drive_id===a.id) || listaOrcs().find(x=>x.obra_id===DRV.obraOrc && !x.drive_id && x.arquivo===a.nome);
      return o ? 'importada agora' + (o.obra_id!==DRV.obraOrc ? ' em '+o.nome : '') : null; },
    aoDrive: async arq=>{ const b = await baixarArquivo({driveId:arq.id, mime:arq.mime}); driveFecharModal(); await lerPlanilhaOrc(new File([b], arq.nome, {type:arq.mime||''}), {driveId:arq.id}); },
    aoComputador: fs=>lerPlanilhaOrc(fs[0])});
}
/* depois de importar do computador: guarda a planilha na pasta da obra (rev = anterior + 1) e anota o drive_id */
async function driveGuardarOrc(obraId, pend){
  if (!pend || !pend.file || (pend.origem && pend.origem.driveId) || !(await driveLigadoAgora()) || !driveP2()) return;
  try {
    const f = pend.file;
    const r = await driveJson('enviar', {q:{obra:obraId, tipo:'orcobra', dados:{nomeOriginal:f.name}}, corpo:f, tipo:f.type||'application/octet-stream', tempo:300000});
    const {error} = await sb.from('orcamentos').update({drive_id:r.id}).eq('obra_id', obraId);
    if (error) console.warn('Drive: drive_id do orçamento não gravado', error);
    DRV.listas.clear();
    toast(`A planilha também foi guardada no Drive: ${r.nome}.`);
  } catch(e){ console.warn('Drive: planilha do orçamento', e); toast('A planilha não foi guardada no Drive ('+e.message+'). O orçamento foi importado assim mesmo.'); }
}
/* botão "Escolher do Drive" ao lado de "Importar arquivo do UAU" */
function driveBotaoHist(){
  if (!drivePlanOk()) return null;
  return el('button',{type:'button', class:'btn', title:'Lista os arquivos da pasta "00 Base/Histórico UAU" no Google Drive', onclick:()=>driveEscolher({
    titulo:'Histórico de compras do UAU', sub:'Escolha o arquivo "Feedback de compras" (.xlsx). O mais novo fica em cima; o importado agora fica marcado.',
    obra:'', pasta:'historico', aceita:ehPlanilha, accept:'.xlsx,.xls,.csv',
    pe:'O do computador também fica guardado nesta pasta quando você importar.',
    usado:a=>{ const i = S.histInfo; return i && !i.erro && (i.drive_id===a.id || (!i.drive_id && i.arquivo===a.nome)) ? 'importado agora' : null; },
    aoDrive: async arq=>{ const b = await baixarArquivo({driveId:arq.id, mime:arq.mime}); driveFecharModal(); await importarHist(new File([b], arq.nome, {type:arq.mime||''}), {driveId:arq.id}); },
    aoComputador: fs=>importarHist(fs[0])})}, 'Escolher do Drive');
}
/* depois de importar do computador: guarda o arquivo em "00 Base/Histórico UAU" e anota o drive_id no lote */
async function driveGuardarHist(file, lote){
  if (!file || !lote || !(await driveLigadoAgora()) || !driveP2()) return;
  try {
    const r = await driveJson('enviar', {q:{obra:'', tipo:'historico', dados:{nomeOriginal:file.name}}, corpo:file, tipo:file.type||'application/octet-stream', tempo:300000});
    const {error} = await sb.from('uau_importacoes').update({drive_id:r.id}).eq('lote', lote);
    if (error) console.warn('Drive: drive_id do histórico não gravado', error);
    DRV.listas.clear();
    if (S.histInfo && S.histInfo.lote===lote) S.histInfo.drive_id = r.id;
  } catch(e){ console.warn('Drive: histórico do UAU', e); toast('O arquivo não foi guardado no Drive ('+e.message+'). O histórico foi importado assim mesmo.'); }
}

/* ---------- código da obra (P15) na tela "Equipe e obras": nome da pasta da obra e começo dos nomes dos arquivos ---------- */
function driveCampoCodigo(o){
  if (!Array.isArray(S.obras) || (S.obras.length && !('codigo' in S.obras[0])))
    return el('span',{class:'muted small', title:'Falta rodar o arquivo supabase/drive-pastas.sql no Supabase.'}, '—');
  return campoTxt(o.codigo||'', v=>{
    const c = String(v||'').trim().toUpperCase();
    if (c && !/^P\d{2,3}$/.test(c)){ toast('Código inválido: use P e 2 ou 3 números (ex.: P15).'); render(); return; }
    if (c===(o.codigo||'')) return;
    rpcDev('obra_salvar', {p_obra_id:o.obra_id, p_nome:o.nome, p_ativa:o.ativa!==false, p_codigo:c},
      c ? `${o.nome}: código ${c}. A pasta nova no Drive fica "${c} - ${o.nome}". Para renomear as que já existem, clique em "Reorganizar o Drive no padrão novo".`
        : `${o.nome}: ficou sem código.`);
  }, {k:'ob-c-'+o.obra_id, ph:'P15'});
}
