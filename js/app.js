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
const fmtU = n => (n==null||isNaN(n)) ? '—' : n.toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:4});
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

const STATUS = {
  cotando:  {label:'Em cotação', cls:'st-cotando', passo:0},
  aprovacao:{label:'Aguardando aprovação', cls:'st-aprovacao', passo:1},
  aprovada: {label:'Aprovada', cls:'st-aprovada', passo:2},
  pedido:   {label:'Pedido feito', cls:'st-pedido', passo:3},
};
const PAPEIS = [['departamento','Compras / Departamento'],['diretoria','Diretoria']];

/* ---------- Supabase ---------- */
const CFG = window.COTACOES_CONFIG || {};
const configurado = !!(CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY && !/COLE_AQUI/.test(CFG.SUPABASE_URL+CFG.SUPABASE_ANON_KEY));
const sb = (configurado && window.supabase) ? window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY) : null;

/* ---------- estado ---------- */
const S = { me:null, pedirNome:false, docs:new Map(), loaded:false, erro:null, canal:null,
  filtro:'abertas', busca:'', novaAberta:false, editando:false, colarAberto:false, confirmarExcluir:false };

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
  let totalEsc=0, econMax=0, econUlt=0, temUlt=false, semPreco=0;
  for (const it of itens){ const pi=porItem[it.id];
    if (pi.esc==null){ semPreco++; continue; }
    const v = r2(pi.pEsc*pi.q); porForn[pi.esc].escSub += v; porForn[pi.esc].escItens++; totalEsc += v;
    econMax += r2(pi.max*pi.q) - v;
    if (typeof it.ultPreco==='number'){ temUlt=true; econUlt += r2(it.ultPreco*pi.q) - v; } }
  for (const f of forns){ if(porForn[f.id].escItens) totalEsc += porForn[f.id].frete; }
  return {itens, forns, preco, porItem, porForn, melhor, totalEsc, econMax, econUlt, temUlt, semPreco};
}

/* ---------- gravação ---------- */
function msgErro(e){
  const c = e && (e.code || e.status);
  if (c==='42501' || c===401 || c===403) return 'Sem permissão para alterar. Entre de novo com seu login.';
  if (c==='PGRST301' || /JWT/i.test(e && e.message || '')) return 'Sua sessão expirou. Entre de novo.';
  if (/Failed to fetch|NetworkError/i.test(e && e.message || '')) return 'Sem conexão com o banco. Confira a internet e tente de novo.';
  return 'Não foi possível salvar: ' + ((e && e.message) || 'erro desconhecido');
}
const quem = () => ({por: S.me ? S.me.id : null, porNome: S.me ? S.me.nome : ''});
const filas = {};
function salvar(id, patch, log){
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

/* ---------- render com foco preservado ---------- */
let rafPend=false;
function agendar(){ if(rafPend) return; rafPend=true; requestAnimationFrame(()=>{rafPend=false; render();}); }
window.addEventListener('hashchange', ()=>{ S.editando=false; S.colarAberto=false; S.confirmarExcluir=false; render(); window.scrollTo(0,0); });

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
}
function renderTopo(){
  const eu = document.getElementById('eu');
  if (!S.me){ eu.replaceChildren(); return; }
  eu.replaceChildren(el('span',{}, S.me.nome || S.me.email), el('button',{class:'sair', onclick:sair}, 'Sair'));
}

/* ---------- telas de acesso ---------- */
function viewSemConfig(){
  return [el('section',{class:'painel entrar'},
    el('h3',{},'Falta ligar o banco de dados'),
    el('p',{class:'muted'}, 'Preencha o arquivo js/config.js com o endereço e a chave pública do projeto no Supabase. O passo a passo está no README.md do repositório.'))];
}
function viewEntrar(){
  const f = el('form',{onsubmit:entrar},
    el('h3',{},'Entrar'),
    el('label',{},'E-mail', el('input',{id:'l-email', type:'email', autocomplete:'username', required:true})),
    el('label',{},'Senha', el('input',{id:'l-senha', type:'password', autocomplete:'current-password', required:true})),
    el('button',{class:'btn pri', type:'submit', id:'l-btn'}, 'Entrar'),
    el('p',{class:'small muted', style:'margin:0'}, 'O acesso é criado pelo setor de Projetos. Se esqueceu a senha, peça para trocarem.'));
  return [el('section',{class:'painel entrar'}, f)];
}
async function entrar(e){
  e.preventDefault();
  const btn = document.getElementById('l-btn'); btn.disabled = true; btn.textContent = 'Entrando…';
  const {error} = await sb.auth.signInWithPassword({email: document.getElementById('l-email').value.trim(), password: document.getElementById('l-senha').value});
  if (error){ btn.disabled=false; btn.textContent='Entrar'; toast(/Invalid login/i.test(error.message) ? 'E-mail ou senha errados.' : 'Não foi possível entrar: '+error.message); }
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
async function sair(){ await sb.auth.signOut(); }

/* ---------- LISTA ---------- */
function proxNumero(){ let mx=0; for(const d of S.docs.values()) mx=Math.max(mx, Number(d.numero)||0); return mx+1; }
function viewLista(){
  const out = [];
  const docs = [...S.docs.entries()].map(([id,d])=>({id,d,M:modelo(d)}))
    .sort((a,b)=>(Number(b.d.numero)||0)-(Number(a.d.numero)||0));
  const cont = {abertas:0, cotando:0, aprovacao:0, aprovada:0, pedido:0, todas:docs.length};
  for (const x of docs){ cont[x.d.status]=(cont[x.d.status]||0)+1; if(x.d.status!=='pedido') cont.abertas++; }

  out.push(el('div',{class:'barra'},
    el('h2',{},'Cotações'),
    el('span',{class:'esp'}),
    el('input',{class:'busca', type:'search', id:'busca', 'data-k':'busca', placeholder:'Buscar nº, obra, material ou fornecedor', value:S.busca,
      oninput:e=>{S.busca=e.target.value; agendar();}}),
    el('button',{class:'btn pri', onclick:()=>{S.novaAberta=!S.novaAberta; render();}}, S.novaAberta?'Fechar':'+ Nova cotação')
  ));
  out.push(el('div',{class:'filtros', role:'group', 'aria-label':'Filtrar por situação'},
    [['abertas','Em andamento'],['cotando','Em cotação'],['aprovacao','Aguardando aprovação'],['aprovada','Aprovadas'],['pedido','Pedido feito'],['todas','Todas']]
      .map(([k,l])=>el('button',{class:'filtro', 'aria-pressed':String(S.filtro===k), onclick:()=>{S.filtro=k; render();}}, `${l} (${cont[k]||0})`))
  ));
  if (S.novaAberta) out.push(formNova());
  if (S.erro) out.push(el('div',{class:'aviso'}, S.erro));

  const q = S.busca.trim().toLowerCase();
  const vis = docs.filter(({d,M})=>{
    if (S.filtro==='abertas' && d.status==='pedido') return false;
    if (!['abertas','todas'].includes(S.filtro) && d.status!==S.filtro) return false;
    if (!q) return true;
    const txt = [d.numero,d.obra,d.empresa,d.assunto,d.comprador, ...M.itens.map(i=>i.descricao+' '+i.insumo), ...M.forns.map(f=>f.nome)].join(' ').toLowerCase();
    return txt.includes(q);
  });

  const painel = el('section',{class:'painel'});
  if (!S.docs.size){
    painel.append(el('div',{class:'vazio'},
      el('h3',{}, S.loaded||S.erro ? 'Nenhuma cotação registrada ainda' : 'Carregando cotações…'),
      el('p',{class:'muted'}, 'Cada cotação reúne os itens, o preço de cada fornecedor, a escolha, a aprovação e o nº do pedido. Clique em Nova cotação para lançar a primeira.')));
  } else if (!vis.length){
    painel.append(el('div',{class:'vazio'}, el('p',{},'Nenhuma cotação com esse filtro.')));
  } else {
    const tb = el('tbody');
    for (const {id,d,M} of vis){
      const st = STATUS[d.status]||STATUS.cotando;
      const mf = M.melhor && M.forns.find(f=>f.id===M.melhor);
      tb.append(el('tr',{onclick:()=>{location.hash='cot-'+id;}, tabindex:'0', onkeydown:e=>{if(e.key==='Enter') location.hash='cot-'+id;}},
        el('td',{class:'nro'}, d.numero),
        el('td',{class:'num', style:'text-align:left'}, fmtData(d.data)),
        el('td',{}, el('div',{style:'font-weight:500'}, d.assunto||'—'), el('div',{class:'muted small'}, [d.obra,d.empresa].filter(Boolean).join(' · '))),
        el('td',{class:'num'}, M.itens.length),
        el('td',{}, M.forns.map(f=>curto(f.nome)).join(', ')||'—'),
        el('td',{class:'num'}, mf ? [el('div',{style:'font-weight:600'},'R$ '+fmtR(M.porForn[mf.id].total)), el('div',{class:'muted small'}, curto(mf.nome))] : el('span',{class:'muted'},'incompleta')),
        el('td',{}, el('span',{class:'chip '+st.cls}, st.label))
      ));
    }
    painel.append(el('div',{class:'rolagem'}, el('table',{class:'lista'},
      el('thead',{}, el('tr',{}, ['Nº','Data','Material / obra','Itens','Fornecedores','Menor proposta','Situação'].map((t,i)=>el('th',{class: (i===3||i===5)?'num':''},t)))),
      tb)));
  }
  out.push(painel);
  return out;
}

function formNova(){
  return el('form',{class:'painel', onsubmit:criar},
    el('h3',{},'Nova cotação'),
    el('div',{class:'form'},
      el('label',{},'Nº da cotação', el('input',{id:'n-numero', inputmode:'numeric', value:String(proxNumero()), required:true})),
      el('label',{},'Data', el('input',{id:'n-data', type:'date', value:hoje(), required:true})),
      el('label',{},'Comprador(a)', el('input',{id:'n-comprador', placeholder:'Quem fez a cotação', value:(S.me&&S.me.nome)||''})),
      el('label',{class:'largo'},'Material / assunto', el('input',{id:'n-assunto', placeholder:'Ex.: Hidrante - PPR vermelho', required:true})),
      el('label',{},'Empresa', el('input',{id:'n-empresa', placeholder:'Ex.: SPE do empreendimento'})),
      el('label',{},'Obra', el('input',{id:'n-obra', placeholder:'Ex.: Studio G8 - Obra (material)'})),
    ),
    el('div',{class:'barra', style:'margin-top:12px'}, el('span',{class:'muted small'},'Começa com 3 fornecedores em branco. Dá para colar os itens do Excel ou do UAU depois.'), el('span',{class:'esp'}), el('button',{class:'btn pri', type:'submit'},'Criar e lançar preços')));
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
  S.docs.set(id, doc);
  S.novaAberta=false; location.hash='cot-'+id; S.editando=true; agendar();
}

/* ---------- DETALHE ---------- */
function viewDetalhe(id){
  const d = S.docs.get(id);
  const voltar = el('a',{class:'link', href:'#'}, '← Todas as cotações');
  if (!d) return [voltar, el('div',{class:'painel vazio'}, S.loaded ? 'Esta cotação foi apagada ou o link está errado.' : 'Carregando…')];
  const M = modelo(d);
  const st = STATUS[d.status] || STATUS.cotando;
  const edit = S.editando && d.status==='cotando';
  const out = [voltar];

  const acoes = el('div',{class:'acoes'});
  if (d.status==='cotando'){
    acoes.append(el('button',{class:'btn', onclick:()=>{S.editando=!S.editando; S.colarAberto=false; render();}}, edit?'Concluir edição':'Editar preços e itens'));
    acoes.append(el('button',{class:'btn pri', onclick:()=>enviarAprovacao(id,d,M)}, 'Enviar para aprovação'));
  }
  if (d.status==='aprovacao') acoes.append(el('button',{class:'btn', onclick:()=>reabrir(id,'Voltou para cotação')}, 'Voltar para cotação'));
  if (d.status==='aprovada'){
    acoes.append(el('button',{class:'btn', onclick:()=>reabrir(id,'Reabriu a cotação')}, 'Reabrir'));
    acoes.append(el('button',{class:'btn ok', onclick:()=>marcarPedido(id,d,M)}, 'Marcar pedido feito'));
  }
  acoes.append(el('button',{class:'btn', onclick:()=>baixarPDF(id), title:'A4 deitada, tudo numa folha'}, 'Baixar PDF (1 folha)'));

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
  }
  out.push(el('section',{class:'cab'},
    el('div',{class:'titulo'},
      el('div',{class:'linha'}, el('h2',{}, `Cotação nº ${d.numero}`), el('span',{class:'chip '+st.cls}, st.label)),
      !edit && d.assunto ? el('div',{style:'font-weight:500'}, d.assunto) : null,
      meta),
    acoes));

  out.push(el('ol',{class:'etapas', 'aria-label':'Andamento'},
    ['Cotação','Aprovação','Aprovada','Pedido feito'].map((t,i)=>{ const feita = i<st.passo || (st.passo===3&&i===3);
      return el('li',{class: feita ? 'feita' : i===st.passo ? 'atual' : ''}, el('span',{class:'n'}, feita?'✓':String(i+1)), t); })));

  out.push(folhaMapa(id,d,M,edit));
  out.push(el('div',{class:'grade'}, painelResumo(d,M), painelAprovacao(id,d), painelPedidos(id,d,M), painelAnexos(id,d,M)));

  const obs = el('section',{class:'painel'}, el('h3',{},'Observações'));
  if (d.status==='cotando') obs.append(campoArea(d.observacoes||'', v=>salvar(id,{observacoes:v}), 'h-obs'));
  else obs.append(el('p',{style:'margin:0;white-space:pre-wrap'}, d.observacoes || el('span',{class:'muted'},'Sem observações.')));
  const hist = Array.isArray(d.historico) ? d.historico.slice().reverse() : [];
  out.push(el('div',{class:'grade'}, obs,
    el('section',{class:'painel'}, el('details',{open: hist.length<=6},
      el('summary',{},`Histórico (${hist.length})`),
      el('ul',{class:'hist', style:'margin-top:10px'}, hist.map(h=>el('li',{}, el('time',{}, fmtDH(h.em)), el('span',{}, (h.porNome||'Alguém da equipe')+': '+h.texto))))))));

  out.push(S.confirmarExcluir
    ? el('div',{class:'confirma'}, el('span',{},`Apagar a cotação nº ${d.numero} de vez, com os PDFs anexados?`),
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

function folhaMapa(id,d,M,edit){
  const {itens, forns, porItem, porForn} = M;
  const podeEscolher = !edit && d.status==='cotando';
  const nF = forns.length;

  const h1 = el('tr',{},
    el('th',{rowspan:'2'},'#'), el('th',{rowspan:'2'},'Insumo'), el('th',{rowspan:'2'},'Descrição'),
    el('th',{rowspan:'2'},'Un'), el('th',{rowspan:'2'},'Qtd'), el('th',{rowspan:'2'},'Última compra'));
  for (const [ix,f] of forns.entries()){
    h1.append(el('th',{colspan:'2', class:'forn'}, edit
      ? el('div',{class:'fnome'}, campoTxt(f.nome, v=>salvar(id,{fornecedores:{[f.id]:{nome:v}}}), {k:'fn-'+f.id, ph:`Fornecedor ${ix+1}`}),
          el('button',{class:'x', title:'Tirar este fornecedor', 'aria-label':'Tirar fornecedor', onclick:()=>salvar(id,{fornecedores:{[f.id]:null}}, `Tirou o fornecedor ${f.nome||ix+1}`)},'×'))
      : el('div',{}, f.nome || `Fornecedor ${ix+1}`, f.codigo ? el('div',{class:'cod'}, 'cód. '+f.codigo) : null)));
  }
  if (edit) h1.append(el('th',{rowspan:'2', style:'background:var(--surface);border-style:dashed'}, el('button',{class:'btn mini', onclick:()=>{
    const fid=novoId('f'); const ordem=Math.max(0,...forns.map(f=>f.ordem||0))+1;
    salvar(id,{fornecedores:{[fid]:{ordem, nome:'', codigo:'', contato:'', pagamento:'', entrega:'', frete:0}}, precos:{[fid]:{}}});
  }}, '+ Fornecedor')));
  const h2 = el('tr',{class:'sub'}, forns.map(()=>[el('th',{},'Unitário'), el('th',{},'Total')]));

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
      tr.append(el('td',{}, it.insumo||''), el('td',{class:'desc'}, it.descricao||el('span',{class:'muted'},'sem descrição')),
        el('td',{style:'text-align:center'}, it.unid||''), el('td',{class:'num'}, fmtQ(it.quant)));
      tr.append(el('td',{class:'ult num', title: it.ultFornecedor||''}, typeof it.ultPreco==='number'
        ? [fmtU(it.ultPreco), el('span',{class:'d'}, [fmtData(it.ultData), it.ultFornecedor?curto(it.ultFornecedor):''].filter(Boolean).join(' · '))] : '—'));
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
        if (p!=null && typeof it.ultPreco==='number' && it.ultPreco>0 && p!==it.ultPreco){
          const pc=(p/it.ultPreco-1)*100; varTxt=el('span',{class:pc>0?'var-up':'var-dn'}, (pc>0?'+':'')+pc.toLocaleString('pt-BR',{maximumFractionDigits:1})+'% vs últ.'); }
        const pode = podeEscolher && p!=null && !esc;
        const cls = 'num preco'+(p==null?' falta':'')+(menor?' menor':'')+(esc?' escolhido':'')+(pode?' clicavel':'');
        tr.append(el('td',{class:cls, title: pode ? 'Clique para comprar este item deste fornecedor' : null,
          onclick: pode ? ()=>salvar(id,{escolha:{[it.id]:f.id}}, `Escolheu ${curto(f.nome)} para ${it.descricao||'item '+(ix+1)}`) : null},
          p==null?'não cotou':fmtU(p), varTxt));
        tr.append(el('td',{class:'num'+(menor?' menor':'')+(esc?' escolhido':'')}, p==null?'—':fmtR(r2(p*pi.q))));
      }
    }
    if (edit) tr.append(el('td',{}));
    tb.append(tr);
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
  const linhaPe = (rot, fn, cls) => { const tr=el('tr',{class:cls||''}, el('th',{colspan:'6'}, rot)); for(const f of forns) tr.append(fn(f)); if(edit) tr.append(el('td',{})); pe.append(tr); };
  linhaPe('Frete', f=> el('td',{colspan:'2', class:'num'}, edit ? campoNum(Number(f.frete)||0, v=>salvar(id,{fornecedores:{[f.id]:{frete:v??0}}}), {k:'ff-'+f.id, fmt:fmtR, ph:'Frete'}) : fmtR(Number(f.frete)||0)));
  linhaPe('Total', f=>{ const pf=porForn[f.id];
    return el('td',{colspan:'2', class:'num'+(M.melhor===f.id&&nF>1?' melhor':'')},
      'R$ '+fmtR(pf.total), !pf.completo && M.itens.length ? el('div',{class:'small muted', style:'font-weight:400'}, `cotou ${pf.cot} de ${M.itens.length} itens`) : null); }, 'total');
  for (const [k,rot] of [['pagamento','Pagamento'],['entrega','Entrega'],['contato','Contato']]){
    linhaPe(rot, f=> el('td',{colspan:'2', style:'text-align:center'}, edit ? campoTxt(f[k]||'', v=>salvar(id,{fornecedores:{[f.id]:{[k]:v}}}), {k:`f${k}-${f.id}`, ph:rot}) : (f[k]||'—')));
  }
  if (edit) linhaPe('Código no UAU', f=> el('td',{colspan:'2', style:'text-align:center'}, campoTxt(f.codigo||'', v=>salvar(id,{fornecedores:{[f.id]:{codigo:v}}}), {k:'fc-'+f.id, ph:'Código'})));

  return el('section',{class:'folha', 'aria-label':'Mapa de cotação'},
    el('div',{class:'topo'}, el('h3',{}, 'Mapa de cotação'),
      el('div',{class:'legenda'}, el('span',{}, el('i',{style:'background:var(--good-soft);border:1px solid var(--good)'}), 'menor preço do item'),
        el('span',{}, el('i',{style:'box-shadow:inset 3px 0 0 var(--good);border:1px solid var(--line)'}), 'comprar deste (✓)'),
        podeEscolher ? el('span',{}, 'Clique num preço para mudar a escolha') : null)),
    el('div',{class:'rolagem'}, el('table',{class:'mapa'}, el('thead',{}, h1, h2), tb, pe)),
    !itens.length ? el('p',{class:'muted'}, 'Nenhum item ainda. Clique em Editar preços e itens.') : null);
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
  if (usados.length && M.temUlt){ const pos=M.econUlt>=0.005, neg=M.econUlt<=-0.005;
    ls.append(el('div',{class:'l small'}, el('span',{class:'muted'},'Comparado com a última compra'),
      el('span',{class:'num '+(pos?'bom':neg?'ruim':'')}, pos ? `R$ ${fmtR(M.econUlt)} mais barato` : neg ? `R$ ${fmtR(-M.econUlt)} mais caro` : 'mesmo preço'))); }
  if (usados.length>1) ls.append(el('p',{class:'small muted', style:'margin:4px 0 0'}, `A compra fica dividida em ${usados.length} fornecedores.`));
  p.append(ls); return p;
}
function painelAprovacao(id,d){
  const p = el('section',{class:'painel'}, el('h3',{},'Aprovação'));
  const box = el('div',{class:'aprov'});
  const ap = d.aprovacoes||{};
  for (const [k,rot] of PAPEIS){
    const a = ap[k];
    if (a && a.em) box.append(el('div',{class:'caixa feita'}, el('div',{}, el('div',{class:'rotulo'},rot), el('div',{class:'quem'}, el('b',{}, a.porNome||'Alguém da equipe'), el('span',{class:'muted small'}, fmtDH(a.em)))), el('span',{class:'chip st-aprovada'},'Aprovado')));
    else box.append(el('div',{class:'caixa'}, el('div',{}, el('div',{class:'rotulo'},rot), el('div',{class:'muted small'}, d.status==='aprovacao' ? 'Pendente' : d.status==='cotando' ? 'Aguardando envio para aprovação' : '—')),
      d.status==='aprovacao' ? el('button',{class:'btn ok mini', onclick:()=>aprovar(id,k,rot)}, 'Aprovar') : null));
  }
  p.append(box);
  p.append(el('p',{class:'small muted', style:'margin:10px 0 0'}, 'A aprovação fica registrada com o nome e a hora de quem clicou, sem precisar imprimir e assinar.'));
  return p;
}
function painelPedidos(id,d,M){
  const p = el('section',{class:'painel pedidos'}, el('h3',{},'Pedidos de compra'));
  const usados = M.forns.filter(f=>M.porForn[f.id].escItens);
  const ls = el('div',{class:'linhas'});
  if (!usados.length) ls.append(el('p',{class:'muted', style:'margin:0'}, 'Aparece aqui quando houver fornecedor escolhido.'));
  for (const f of usados){
    ls.append(el('div',{class:'l'}, el('span',{}, el('b',{}, curto(f.nome)), el('div',{class:'small muted'}, 'R$ '+fmtR(M.porForn[f.id].escSub+M.porForn[f.id].frete))),
      d.status!=='pedido' ? campoTxt(f.pedido||'', v=>salvar(id,{fornecedores:{[f.id]:{pedido:v}}}, `Nº do pedido de ${curto(f.nome)}: ${v||'apagado'}`), {k:'pd-'+f.id, ph:'Nº do pedido'})
                          : el('span',{class:'num'}, f.pedido || '—')));
  }
  p.append(ls); return p;
}
function painelAnexos(id,d,M){
  const p = el('section',{class:'painel anexos'}, el('h3',{},'Orçamentos recebidos (PDF)'),
    el('p',{class:'dica-arrastar', style:'margin:-4px 0 0'}, 'Arraste o PDF do WhatsApp Web ou da pasta Downloads para cima do fornecedor.'));
  const anexos = d.anexos||{};
  if (!M.forns.length) p.append(el('p',{class:'muted'},'Sem fornecedores.'));
  for (const f of M.forns){
    const lista = Array.isArray(anexos[f.id]) ? anexos[f.id] : [];
    const inp = el('input',{type:'file', accept:'application/pdf,image/*', multiple:true, hidden:true, onchange:async e=>{ await enviarAnexos(id,f,[...e.target.files]); e.target.value=''; }});
    const caixa = el('div',{class:'f'},
      el('div',{class:'barra'}, el('b',{}, f.nome?curto(f.nome):'Fornecedor'), el('span',{class:'esp'}), inp, el('button',{class:'btn mini', onclick:()=>inp.click()}, '+ Anexar')),
      lista.length ? el('ul',{}, lista.map(a=>el('li',{}, '📄',
          el('a',{class:'link', href:'#', onclick:e=>{e.preventDefault(); abrirAnexo(a);}}, a.nome||'arquivo'),
          el('button',{class:'x', title:'Tirar anexo', 'aria-label':'Tirar anexo', onclick:()=>tirarAnexo(id,f,a)},'×'))))
        : el('span',{class:'small muted'}, 'Nenhum arquivo.'));
    caixa.addEventListener('dragover', e=>{ e.preventDefault(); caixa.classList.add('solta'); });
    caixa.addEventListener('dragleave', ()=>caixa.classList.remove('solta'));
    caixa.addEventListener('drop', e=>{ e.preventDefault(); caixa.classList.remove('solta'); const fs=[...(e.dataTransfer&&e.dataTransfer.files||[])]; if(fs.length) enviarAnexos(id,f,fs); else toast('Solte um arquivo PDF ou imagem.'); });
    p.append(caixa);
  }
  return p;
}

/* ---------- ações ---------- */
function enviarAprovacao(id,d,M){
  if (!M.itens.length){ toast('Lance pelo menos um item.'); return; }
  if (M.semPreco){ toast(`Falta preço em ${M.semPreco} ${M.semPreco>1?'itens':'item'}.`); return; }
  S.editando=false;
  const esc = {}; for (const it of M.itens) esc[it.id]=M.porItem[it.id].esc;
  salvar(id,{status:'aprovacao', escolha:esc, aprovacoes:{departamento:null, diretoria:null}}, 'Enviou para aprovação (R$ '+fmtR(M.totalEsc)+')');
}
function aprovar(id,k,rot){
  const d = S.docs.get(id); if(!d) return;
  const ap = Object.assign({}, d.aprovacoes||{}); ap[k] = Object.assign({em:new Date().toISOString()}, quem());
  const todas = PAPEIS.every(([kk])=>ap[kk] && ap[kk].em);
  salvar(id, Object.assign({aprovacoes:{[k]:ap[k]}}, todas?{status:'aprovada'}:{}), `Aprovou (${rot})`);
}
function reabrir(id,texto){ salvar(id,{status:'cotando', aprovacoes:{departamento:null, diretoria:null}}, texto); }
function marcarPedido(id,d,M){
  const falta = M.forns.filter(f=>M.porForn[f.id].escItens && !f.pedido);
  if (falta.length){ toast('Falta o nº do pedido de '+falta.map(f=>curto(f.nome)).join(', ')+'.'); return; }
  salvar(id,{status:'pedido'}, 'Marcou pedido feito');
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
async function enviarAnexos(id,f,arquivos){
  const ok = arquivos.filter(a=>/pdf|image\//i.test(a.type) || /\.(pdf|png|jpe?g|webp)$/i.test(a.name));
  if (!ok.length){ toast('Só PDF ou imagem.'); return; }
  const novos = [];
  for (const file of ok){
    if (file.size > 32*1024*1024){ toast(`${file.name} passa de 32 MB.`); continue; }
    toast('Enviando '+file.name+'…');
    const seguro = file.name.normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/[^A-Za-z0-9._-]+/g,'_').slice(-80);
    const caminho = `${id}/${f.id}/${Date.now()}-${seguro}`;
    const {error} = await sb.storage.from('anexos').upload(caminho, file, {contentType: file.type || 'application/pdf', upsert:false});
    if (error){ toast('Não foi possível anexar '+file.name+': '+error.message); continue; }
    novos.push({caminho, nome:file.name, tam:file.size});
  }
  if (!novos.length) return;
  const d = S.docs.get(id)||{}; const atual = Array.isArray((d.anexos||{})[f.id]) ? d.anexos[f.id] : [];
  await salvar(id,{anexos:{[f.id]: atual.concat(novos)}}, `Anexou ${novos.map(n=>n.nome).join(', ')} (${curto(f.nome)})`);
  toast(novos.length>1 ? `${novos.length} arquivos anexados.` : 'Anexado.');
}
async function abrirAnexo(a){
  const janela = window.open('', '_blank');
  const {data, error} = await sb.storage.from('anexos').createSignedUrl(a.caminho, 600);
  if (error || !data){ if(janela) janela.close(); toast('Não foi possível abrir o arquivo: '+((error&&error.message)||'')); return; }
  if (janela) janela.location.href = data.signedUrl; else location.href = data.signedUrl;
}
async function tirarAnexo(id,f,a){
  const {error} = await sb.storage.from('anexos').remove([a.caminho]);
  if (error){ toast('Não foi possível tirar o arquivo: '+error.message); return; }
  const d = S.docs.get(id)||{}; const atual = Array.isArray((d.anexos||{})[f.id]) ? d.anexos[f.id] : [];
  salvar(id,{anexos:{[f.id]: atual.filter(x=>x.caminho!==a.caminho)}}, `Tirou o anexo ${a.nome}`);
}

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
  const a = el('a',{href:url, download:`Mapa de Cotacao ${d.numero}.pdf`});
  document.body.append(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(url), 10000);
}
function montarPDF(d,M,fs){
  const {jsPDF} = window.jspdf;
  const pdf = new jsPDF({orientation:'landscape', unit:'mm', format:'a4'});
  const W=297, m=8;
  const AZUL=[27,42,78], TINTA=[20,29,51], CINZA=[90,101,128], VERDE=[28,119,75], VERDE_F=[220,241,229], FUNDO=[245,247,250];
  pdf.setDrawColor(...AZUL); pdf.setLineWidth(0.5); pdf.rect(m,m,17,9);
  pdf.setTextColor(...AZUL); pdf.setFont('helvetica','bold'); pdf.setFontSize(12); pdf.text('ZR3', m+8.5, m+6.3, {align:'center'});
  pdf.setTextColor(...TINTA); pdf.setFontSize(14); pdf.text(`Mapa de Cotação nº ${d.numero}`, m+21, m+4.8);
  pdf.setFont('helvetica','normal'); pdf.setFontSize(8); pdf.setTextColor(...CINZA);
  pdf.text([d.assunto, d.empresa, d.obra].filter(Boolean).join('   ·   '), m+21, m+9, {maxWidth:170});
  const st = (STATUS[d.status]||STATUS.cotando).label;
  pdf.text(`Data: ${fmtData(d.data)}    Situação: ${st}`, W-m, m+4.8, {align:'right'});
  if (d.comprador) pdf.text(`Comprador(a): ${d.comprador}`, W-m, m+9, {align:'right'});

  const nF = M.forns.length;
  const head = [
    [{content:'#',rowSpan:2},{content:'Insumo',rowSpan:2},{content:'Descrição',rowSpan:2},{content:'Un',rowSpan:2},{content:'Qtd',rowSpan:2},{content:'Última compra',rowSpan:2},
      ...M.forns.map((f,i)=>({content:(f.nome||`Fornecedor ${i+1}`)+(f.codigo?`  (cód. ${f.codigo})`:''), colSpan:2}))],
    M.forns.flatMap(()=>[{content:'Unitário'},{content:'Total'}])
  ];
  const body = [];
  M.itens.forEach((it,ix)=>{
    const pi = M.porItem[it.id];
    const row = [String(ix+1), it.insumo||'', it.descricao||'', it.unid||'', fmtQ(it.quant),
      typeof it.ultPreco==='number' ? `${fmtU(it.ultPreco)}\n${fmtData(it.ultData)}` : '—'];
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
  body.push([rot('Frete'), ...M.forns.map(f=>({content:fmtR(Number(f.frete)||0), colSpan:2, styles:{halign:'right', fillColor:FUNDO}}))]);
  body.push([rot('TOTAL'), ...M.forns.map(f=>{ const pf=M.porForn[f.id], b=M.melhor===f.id&&nF>1;
    return {content:'R$ '+fmtR(pf.total)+(pf.completo||!M.itens.length?'':`\n(cotou ${pf.cot} de ${M.itens.length})`), colSpan:2, styles:{halign:'right', fontStyle:'bold', fontSize:fs+1, fillColor:b?VERDE_F:[255,255,255], textColor:b?VERDE:TINTA}}; })]);
  for (const [k,t] of [['pagamento','Pagamento'],['entrega','Entrega'],['contato','Contato'],['pedido','Nº do pedido']])
    body.push([rot(t), ...M.forns.map(f=>({content:f[k]||'—', colSpan:2, styles:{halign:'center', fillColor:FUNDO}}))]);

  pdf.autoTable({
    startY: m+13, head, body, theme:'grid', margin:{left:m, right:m, bottom:6},
    styles:{font:'helvetica', fontSize:fs, cellPadding:{top:0.9,bottom:0.9,left:1.2,right:1.2}, lineColor:[205,211,223], lineWidth:0.1, textColor:TINTA, overflow:'linebreak', valign:'middle'},
    headStyles:{fillColor:[236,239,244], textColor:TINTA, fontStyle:'bold', halign:'center', fontSize:fs},
    columnStyles:{0:{cellWidth:6, halign:'center'}, 1:{cellWidth:15}, 2:{cellWidth:'auto', minCellWidth:40}, 3:{cellWidth:8, halign:'center'}, 4:{cellWidth:11, halign:'right'}, 5:{cellWidth:18, halign:'right', textColor:CINZA}},
    didParseCell: data => { if (data.section==='head' && data.row.index===1){ data.cell.styles.fillColor=[255,255,255]; data.cell.styles.textColor=CINZA; } }
  });
  let y = pdf.lastAutoTable.finalY + 5;
  const usados = M.forns.filter(f=>M.porForn[f.id].escItens);
  pdf.setFontSize(fs+0.5); pdf.setTextColor(...TINTA); pdf.setFont('helvetica','bold');
  const compra = usados.length ? 'Comprar de: ' + usados.map(f=>`${curto(f.nome)} R$ ${fmtR(M.porForn[f.id].escSub+M.porForn[f.id].frete)}`).join('  +  ') + `   =   TOTAL R$ ${fmtR(M.totalEsc)}` : 'Sem fornecedor escolhido.';
  pdf.text(compra, m, y);
  pdf.setFont('helvetica','normal'); pdf.setTextColor(...CINZA);
  const ex = [];
  if (usados.length && nF>1) ex.push(`Economia frente ao maior preço de cada item: R$ ${fmtR(M.econMax)}`);
  if (usados.length && M.temUlt) ex.push(M.econUlt>=0 ? `R$ ${fmtR(M.econUlt)} abaixo da última compra` : `R$ ${fmtR(-M.econUlt)} acima da última compra`);
  if (ex.length){ y += fs*0.5; pdf.text(ex.join('    ·    '), m, y); }
  if (d.observacoes){ y += fs*0.5; const ls = pdf.splitTextToSize('Observações: '+d.observacoes, 281); pdf.text(ls.slice(0,3), m, y); y += (Math.min(ls.length,3)-1)*fs*0.42; }
  y += 4;
  const ap = d.aprovacoes||{}; const bw=90, bh=12;
  PAPEIS.forEach(([k,rt],i)=>{
    const x = m + i*(bw+6), a = ap[k];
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
    .subscribe(status=>{ if (status==='SUBSCRIBED') carregar(); });
}
function pararDeOuvir(){ if (S.canal){ sb.removeChannel(S.canal); S.canal=null; } }

function aplicarSessao(sessao){
  const u = sessao && sessao.user;
  if (!u){ S.me=null; S.docs=new Map(); S.loaded=false; pararDeOuvir(); render(); return; }
  const nome = (u.user_metadata && u.user_metadata.nome) || '';
  const mudou = !S.me || S.me.id!==u.id;
  S.me = {id:u.id, email:u.email, nome};
  S.pedirNome = !nome;
  if (mudou){ carregar(); ouvir(); }
  render();
}

(async function iniciar(){
  render();
  if (!sb) return;
  const {data} = await sb.auth.getSession();
  aplicarSessao(data && data.session);
  sb.auth.onAuthStateChange((_evento, sessao)=>aplicarSessao(sessao));
})();
