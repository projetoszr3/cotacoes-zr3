/* Cotações ZR3 — página do FORNECEDOR (sem login).
   Abre com fornecedor.html#<código do link>. Só lê e grava a coluna deste fornecedor,
   pelas funções convite_ler / convite_responder do banco (supabase/fornecedor.sql). */
"use strict";

function el(tag, props, ...kids){
  const e = document.createElement(tag);
  for (const [k,v] of Object.entries(props||{})){
    if (v==null || v===false) continue;
    if (k==='class') e.className = v;
    else if (k==='value') e.value = v;
    else if (k.startsWith('on') && typeof v==='function') e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v===true ? '' : String(v));
  }
  for (const c of kids.flat(Infinity)){ if (c==null || c===false) continue; e.append(c instanceof Node ? c : document.createTextNode(String(c))); }
  return e;
}
const r2 = n => Math.round((n+Number.EPSILON)*100)/100;
const fmtR = n => (n==null||isNaN(n)) ? '—' : n.toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2});
const fmtU = n => (n==null||isNaN(n)) ? '' : n.toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:4});
const fmtQ = n => (n==null||isNaN(n)) ? '—' : Number(n).toLocaleString('pt-BR',{maximumFractionDigits:3});
const fmtData = iso => iso ? String(iso).slice(0,10).split('-').reverse().join('/') : '';
const fmtDH = iso => { if(!iso) return ''; const d=new Date(iso); return d.toLocaleDateString('pt-BR')+' às '+d.toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'}); };
function parseNum(s){
  s = String(s==null?'':s).trim().replace(/R\$|\s/g,'');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g,'').replace(',','.');
  const n = Number(s);
  return isFinite(n) && n>=0 ? n : NaN;
}
let toastT;
function toast(msg){ const t=document.getElementById('toast'); t.textContent=msg; t.hidden=false; clearTimeout(toastT); toastT=setTimeout(()=>t.hidden=true, 5000); }

const CFG = window.COTACOES_CONFIG || {};
const sb = window.supabase ? window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, {auth:{persistSession:false, autoRefreshToken:false}}) : null;
const token = decodeURIComponent((location.hash||'').replace(/^#/,'').replace(/^t=/,'')).trim();
let D = null, enviando = false, enviadoAgora = false;

function aviso(titulo, texto){
  return [el('section',{class:'painel vazio'}, el('h3',{}, titulo), el('p',{class:'muted'}, texto))];
}

async function carregar(){
  const app = document.getElementById('app');
  if (!sb){ app.replaceChildren(...aviso('Sem conexão', 'Não foi possível carregar a página. Confira a internet e abra o link de novo.')); return; }
  if (token.length < 20){ app.replaceChildren(...aviso('Link incompleto', 'Abra o link inteiro que a ZR3 mandou. Se ele foi cortado no WhatsApp, peça para enviarem de novo.')); return; }
  const {data, error} = await sb.rpc('convite_ler', {p_token: token});
  if (error){ app.replaceChildren(...aviso('Não foi possível abrir', 'Tente de novo em alguns minutos. ('+error.message+')')); return; }
  D = data; render();
}

function render(){
  const app = document.getElementById('app');
  const s = D && D.situacao;
  if (s==='invalido') return app.replaceChildren(...aviso('Link não encontrado', 'Este link não existe. Confira se ele veio inteiro ou peça um novo ao comprador da ZR3.'));
  if (s==='cancelado') return app.replaceChildren(...aviso('Link cancelado', 'A ZR3 cancelou este link. Se ainda quiser cotar, fale com o comprador.'));
  const c = D.cotacao||{}, f = D.fornecedor||{}, itens = D.itens||[];
  const aberto = s==='aberto';
  const out = [];

  out.push(el('section',{class:'painel cab-forn'},
    el('div',{class:'linha'}, el('h2',{}, `Cotação nº ${c.numero??''}`), aberto ? el('span',{class:'chip st-cotando'}, 'Aberta') : el('span',{class:'chip st-pedido'}, s==='vencido'?'Link vencido':'Encerrada')),
    c.assunto ? el('div',{style:'font-weight:600'}, c.assunto) : null,
    el('div',{class:'meta-forn'},
      el('span',{}, 'ZR3 Empreendimentos', c.empresa ? ' · '+c.empresa : ''),
      c.obra ? el('span',{}, 'Obra: ', el('b',{}, c.obra)) : null,
      c.comprador ? el('span',{}, 'Comprador(a): ', el('b',{}, c.comprador)) : null,
      aberto && D.expira_em ? el('span',{}, 'Responda até ', el('b',{}, fmtData(D.expira_em))) : null),
    f.nome ? el('div',{class:'para'}, 'Para: ', el('b',{}, f.nome)) : null));

  if (!aberto) out.push(el('div',{class:'aviso'}, s==='vencido'
    ? 'O prazo deste link acabou. Se ainda quiser mandar preço, peça um link novo ao comprador.'
    : 'A ZR3 já encerrou esta cotação. Os preços abaixo são os que você mandou.'));
  if (f.respondeuEm) out.push(el('div',{class:'ok-forn'}, (enviadoAgora ? '✓ Cotação enviada. Obrigado! ' : '✓ Você já enviou esta cotação em '+fmtDH(f.respondeuEm)+'. '),
    aberto ? 'Pode corrigir e enviar de novo enquanto ela estiver aberta.' : ''));

  const form = el('form',{class:'form-forn', onsubmit:enviar, novalidate:true});
  form.append(el('p',{class:'small muted', style:'margin:0'}, 'Preencha o preço UNITÁRIO de cada item, na unidade pedida. Deixe em branco o que não tiver.'));
  itens.forEach((it, ix)=>{
    const p = D.precos && typeof D.precos[it.id]==='number' ? D.precos[it.id] : (D.precos && D.precos[it.id]!=null && !isNaN(Number(D.precos[it.id])) ? Number(D.precos[it.id]) : null);
    const marca = (f.marcas && f.marcas[it.id]) || '';
    const tot = el('span',{class:'tot-it'});
    const inp = el('input',{class:'campo preco', inputmode:'decimal', autocomplete:'off', name:'p-'+it.id, placeholder:'0,00', 'aria-label':'Preço unitário de '+(it.descricao||'item '+(ix+1)), disabled:!aberto});
    inp.value = p==null ? '' : fmtU(p);
    const atualiza = ()=>{ const n=parseNum(inp.value); inp.classList.toggle('err', Number.isNaN(n));
      tot.textContent = n==null||Number.isNaN(n) ? '' : 'Total R$ '+fmtR(r2(n*(Number(it.quant)||0))); somar(); };
    inp.addEventListener('input', atualiza);
    inp.addEventListener('blur', ()=>{ const n=parseNum(inp.value); if(n!=null && !Number.isNaN(n)) inp.value=fmtU(n); });
    const linha = el('div',{class:'item-forn'},
      el('div',{class:'it-tit'}, el('span',{class:'c-n'}, ix+1), el('div',{}, el('b',{}, it.descricao||'Item'),
        el('div',{class:'small muted'}, `${fmtQ(it.quant)} ${it.unid||''}`, it.insumo ? ` · cód. ${it.insumo}` : ''))),
      el('div',{class:'it-campos'},
        el('label',{}, `Preço unitário (R$ por ${it.unid||'un'})`, inp, tot),
        el('label',{}, 'Marca (opcional)', el('input',{class:'campo', name:'m-'+it.id, value:marca, maxlength:'120', autocomplete:'off', disabled:!aberto}))));
    form.append(linha);
    setTimeout(atualiza);
  });

  const campo = (nome, rot, val, extra={}) => el('label',{}, rot, el('input',Object.assign({class:'campo', name:nome, value:val||'', autocomplete:'off', disabled:!aberto}, extra)));
  const frete = campo('frete', 'Frete (R$, 0 se for CIF / incluso)', f.frete!=null && f.frete!=='' ? fmtR(Number(f.frete)) : '', {inputmode:'decimal', placeholder:'0,00'});
  frete.querySelector('input').addEventListener('input', somar);
  form.append(el('div',{class:'cond'},
    el('h3',{}, 'Condições'),
    el('div',{class:'grade-forn'},
      frete,
      campo('pagamento','Condição de pagamento', f.pagamento, {placeholder:'Ex.: 28 ddl, à vista', maxlength:'120'}),
      campo('entrega','Prazo de entrega', f.entrega, {placeholder:'Ex.: 3 dias úteis', maxlength:'120'}),
      campo('validade','Validade da proposta', f.validade, {placeholder:'Ex.: 10 dias', maxlength:'60'}),
      campo('nomeInformado','Empresa (razão social)', f.nomeInformado || '', {maxlength:'150', placeholder:f.nome||''}),
      campo('vendedor','Seu nome', f.vendedor, {maxlength:'80', autocomplete:'name'}),
      campo('telefone','Telefone / WhatsApp', f.telefone, {maxlength:'40', inputmode:'tel', autocomplete:'tel'})),
    el('label',{}, 'Observações', el('textarea',{class:'campo', name:'obs', rows:'3', maxlength:'1000', disabled:!aberto, placeholder:'Ex.: item 3 sem estoque, entrega parcial…'}, f.obsForn||''))));

  form.append(el('div',{class:'rodape-forn'},
    el('div',{}, el('div',{class:'small muted'}, 'Total da cotação'), el('div',{class:'total-forn', id:'total'}, 'R$ 0,00')),
    aberto ? el('button',{class:'btn pri grande', type:'submit', id:'btn-enviar'}, f.respondeuEm ? 'Enviar correção' : 'Enviar cotação') : null));
  if (aberto) form.append(el('p',{class:'small muted', style:'margin:0;text-align:center'}, 'Se tiver PDF ou ficha técnica, mande pelo WhatsApp do comprador.'));
  out.push(form);
  app.replaceChildren(...out);
  somar();
}

function somar(){
  const t = document.getElementById('total'); if (!t || !D) return;
  let s = 0;
  for (const it of (D.itens||[])){ const i=document.querySelector(`[name="p-${CSS.escape(it.id)}"]`); const n=i?parseNum(i.value):null; if(n!=null && !Number.isNaN(n)) s += r2(n*(Number(it.quant)||0)); }
  const fr = document.querySelector('[name="frete"]'); const nf = fr ? parseNum(fr.value) : null; if (nf!=null && !Number.isNaN(nf)) s += nf;
  t.textContent = 'R$ '+fmtR(s);
}

async function enviar(e){
  e.preventDefault();
  if (enviando) return;
  const val = n => { const i=document.querySelector(`[name="${CSS.escape(n)}"]`); return i ? i.value.trim() : ''; };
  const precos = {}, marcas = {};
  let cotados = 0, ruim = null;
  for (const it of (D.itens||[])){
    const n = parseNum(val('p-'+it.id));
    if (Number.isNaN(n)){ ruim = ruim || document.querySelector(`[name="p-${CSS.escape(it.id)}"]`); continue; }
    precos[it.id] = n; if (n!=null) cotados++;
    marcas[it.id] = val('m-'+it.id);
  }
  const frete = parseNum(val('frete'));
  if (ruim){ ruim.focus(); toast('Tem um preço escrito errado. Use só números, assim: 28,50'); return; }
  if (Number.isNaN(frete)){ document.querySelector('[name="frete"]').focus(); toast('O frete está escrito errado. Use só números, assim: 150,00'); return; }
  if (!cotados){ toast('Preencha o preço de pelo menos um item.'); return; }
  if (!val('vendedor') && !val('telefone')){ document.querySelector('[name="vendedor"]').focus(); toast('Coloque seu nome ou telefone, para o comprador falar com você.'); return; }
  enviando = true;
  const btn = document.getElementById('btn-enviar'); if (btn){ btn.disabled = true; btn.textContent = 'Enviando…'; }
  const {data, error} = await sb.rpc('convite_responder', {p_token: token, p_resp: {
    precos, marcas, frete: frete ?? 0, pagamento: val('pagamento'), entrega: val('entrega'), validade: val('validade'),
    nomeInformado: val('nomeInformado'), vendedor: val('vendedor'), telefone: val('telefone'), obs: val('obs')}});
  enviando = false;
  if (error){ if (btn){ btn.disabled=false; btn.textContent='Enviar cotação'; } toast(error.message || 'Não foi possível enviar. Tente de novo.'); return; }
  D = data; enviadoAgora = true; render(); window.scrollTo(0,0);
}

window.addEventListener('hashchange', ()=>location.reload());
carregar();
