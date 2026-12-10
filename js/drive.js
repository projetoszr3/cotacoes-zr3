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

const DRIVE_PASTAS = {mapas:'1 Mapas de cotação', orcamentos:'2 Orçamentos dos fornecedores', oc:'3 Ordens de compra', notas:'4 Notas e entregas'};
/* estado: undefined (não conferido) | 'conferindo' | {ligado, motivo, raiz} */
const DRV = {estado:undefined, uid:null, p:null, listas:new Map(), modal:null, mig:null, falhou:null};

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
    .then(j=>{ if (DRV.uid===uid) DRV.estado = j && j.ligado ? {ligado:true, raiz:j.raiz||null} : {ligado:false, motivo:(j && j.motivo) || 'a função não disse o motivo'}; })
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
/* nome do fornecedor para o nome do arquivo: o da coluna; coluna em branco = o nome do arquivo recebido */
function nomeFornDrive(f, arq){
  const n = f && (f.nome || f.nomeInformado);
  return n ? curto(n) : (nomeDoArquivo(arq||'') || 'Fornecedor').toUpperCase().slice(0,40);
}
/* dados para o nome padrão ("Cot 25 - … ") — a função monta o nome */
function dadosDrive(d, info, nomeOriginal){
  const fs = d.fornecedores || {};
  const f = info.fid ? fs[info.fid] : null;
  const x = {numero:d.numero, material:d.assunto||'', nomeOriginal:nomeOriginal||''};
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
    const r = await driveJson('enviar', {q:{obra:obraDoc(d)||'', tipo:info.tipo, dados:dadosDrive(d, info, file.name)}, corpo:file, tipo:file.type||'application/octet-stream', tempo:180000});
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
const chaveLista = (obra, pasta) => (obra||'-')+'|'+pasta;
function driveListar(obra, pasta, forcar){
  const k = chaveLista(obra, pasta), L = DRV.listas.get(k);
  if (!forcar && L && (L.fase==='carregando' || (L.fase==='pronto' && Date.now()-L.em < 30000))) return;
  DRV.listas.set(k, Object.assign({}, L||{}, {fase:'carregando'}));
  driveJson('listar', {q:{obra:obra||'', pasta}})
    .then(j=>DRV.listas.set(k, {fase:'pronto', arquivos:(j && j.arquivos)||[], link:j && j.pasta ? j.pasta.link : '', em:Date.now()}))
    .catch(e=>DRV.listas.set(k, {fase:'erro', msg:e.message, em:Date.now()}))
    .then(()=>{ agendar(); driveDesenharModal(); });
}
const ehPdf = a => /pdf/i.test(a.mime||'') || /\.pdf$/i.test(a.nome||'');
const ehPdfOuImagem = a => ehPdf(a) || /^image\//i.test(a.mime||'') || /\.(png|jpe?g|webp|heic)$/i.test(a.nome||'');
/* op: {aceita(arq), usado(arq) -> texto|null, aoClicar(arq), ocupado: id do arquivo sendo aberto | true} */
function driveListaEl(obra, pasta, op){
  const L = DRV.listas.get(chaveLista(obra, pasta));
  if (!L) driveListar(obra, pasta);
  const atualizar = el('button',{type:'button', class:'link small', title:'Ler a pasta de novo', onclick:()=>{ driveListar(obra, pasta, true); agendar(); driveDesenharModal(); }}, '↻ Atualizar');
  const nomePasta = (obra ? nomeObra(obra) : 'Sem obra') + ' / ' + DRIVE_PASTAS[pasta];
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
  const dados = {numero:m.numero, material:assuntoDosItens(m.itens), rev:0};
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
/* op: {titulo, sub, obra, pasta, aceita, accept, usado, aoDrive(arq) async, aoComputador(File[])} */
function driveEscolher(op){
  DRV.modal = Object.assign({ocupado:null}, op);
  driveListar(op.obra, op.pasta);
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
    driveListaEl(M.obra, M.pasta, {aceita:M.aceita, usado:M.usado, ocupado:M.ocupado, aoClicar:async arq=>{
      if (DRV.modal!==M || M.ocupado) return;
      M.ocupado = arq.id; driveDesenharModal();
      try { await M.aoDrive(arq); if (DRV.modal===M) driveFecharModal(); }
      catch(e){ M.ocupado = null; driveDesenharModal(); toast('Não foi possível usar "'+arq.nome+'": '+e.message); }
    }}),
    el('div',{class:'barra drv-pe'}, inp,
      el('button',{type:'button', class:'btn pri', disabled: M.ocupado ? true : null, onclick:()=>inp.click()}, '💻 Do computador…'),
      el('span',{class:'small muted'}, 'Ele também fica guardado nesta pasta.'),
      el('span',{class:'esp'}),
      el('button',{type:'button', class:'btn', disabled: M.ocupado ? true : null, onclick:driveFecharModal}, 'Cancelar'))));
}
document.addEventListener('keydown', e=>{ if (e.key==='Escape' && DRV.modal && !DRV.modal.ocupado) driveFecharModal(); });
window.addEventListener('hashchange', ()=>{ if (DRV.modal) driveFecharModal(); });

/* "+" do fornecedor com o Drive ligado: pasta "2 Orçamentos dos fornecedores" da obra + computador */
function driveEscolherOrcamento(id, forn){
  const d = S.docs.get(id) || {};
  const nome = forn.nome || forn.nomeInformado;
  driveEscolher({titulo:'Orçamento de '+(nome ? curto(nome) : 'fornecedor'), sub:`Cotação ${driveNumCot(d)} · escolha o PDF ou a foto do orçamento.`,
    obra:obraDoc(d), pasta:'orcamentos', aceita:ehPdfOuImagem, accept:ACEITA_ORC, usado:a=>usoDoArquivo(a, false),
    aoDrive: arq=>driveOrcamentoDoDrive(id, forn, arq),
    aoComputador: fs=>carregarNaColuna(id, forn, fs)});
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
    const r = await driveJson('renomear', {json:{id:arq.id, tipo:'orcamento', dados:dadosDrive(d, {tipo:'orcamento', fid:forn.id}, arq.nome)}});
    a = anxDoDrive(r, {nomeOriginal:arq.nome});
  } catch(e){ console.warn('Drive: não renomeou', e); }
  d = S.docs.get(id) || d;
  const agora = Array.isArray((d.anexos||{})[forn.id]) ? d.anexos[forn.id] : [];
  await salvar(id, {anexos:{[forn.id]: agora.concat([a])}}, `Ligou o arquivo ${a.nome} do Drive (${curto(forn.nome)||'fornecedor'})`);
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
  const dados = {numero:d.numero, material:d.assunto||'', rev:n, nomeOriginal:R.arquivo};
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
async function driveCopiarAntigos(){
  if (!ehDev() || (DRV.mig && DRV.mig.rodando)) return;
  if (!(await driveLigadoAgora())){ toast('O Drive está desligado. Nada foi copiado.'); return; }
  const lista = driveAntigos();
  if (!lista.length){ toast('Não há arquivo antigo para copiar.'); return; }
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
        const dados = Object.assign(dadosDrive(d, x.info, nome), {origem:x.a.caminho});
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
  toast(`Cópia para o Drive: ${DRV.mig.copiados} de ${DRV.mig.total} arquivos.` + (DRV.mig.erros.length ? ` ${DRV.mig.erros.length} não foram (veja a lista).` : ''));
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
    el('span',{class:'small muted'}, pend ? `${pend} ${pend>1?'arquivos estão':'arquivo está'} só no Supabase.` : 'Todos os arquivos já estão no Drive.')));
  if (G && !G.rodando) b.append(el('p',{class:'small', style:'margin:0'}, `Última cópia: ${G.copiados} de ${G.total} copiados.`,
    G.erros.length ? el('ul',{class:'notas small'}, G.erros.slice(0,20).map(t=>el('li',{}, t))) : null));
  return b;
}
