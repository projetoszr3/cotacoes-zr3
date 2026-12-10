// Testes da função drive (supabase/functions/drive/index.ts) sem internet:
// Google Drive e Supabase de mentira (drive-fake.mjs). Rode com Node 22.6+ (lê .ts direto):
//   node supabase/testes/drive-teste.mjs
import { criarApp, nomePadrao, nomeLivre, extensao } from '../functions/drive/index.ts';
import { criarDriveFalso, criarSupabaseFalso, fetchJunto } from './drive-fake.mjs';

let falhas = 0, total = 0;
const ok = (c, msg) => { total++; console.log((c ? 'OK    ' : 'FALHOU ') + msg); if (!c) falhas++; };
const SB = 'https://teste.supabase.co';
const PESSOAS = {
  'tk-compras': { id: 'u1', papel: 'compras' },
  'tk-diretoria': { id: 'u2', papel: 'diretoria' },
  'tk-dev': { id: 'u3', papel: 'dev' },
  'tk-gerente': { id: 'u4', papel: 'gerente_obras' },
  'tk-eng-g8': { id: 'u5', papel: 'obra', obra_id: 'g8' },
  'tk-eng-du': { id: 'u6', papel: 'obra', obra_id: 'dualite' },
  'tk-almox': { id: 'u7', papel: 'obra', obra_id: null },
  'tk-sem': { id: 'u8', papel: null },
};
const OBRAS = [{ obra_id: 'g8', nome: 'G8' }, { obra_id: 'dualite', nome: 'Dualité' }];

function montar(env = {}) {
  const drive = criarDriveFalso();
  const sb = criarSupabaseFalso({ base: SB, pessoas: PESSOAS, obras: OBRAS });
  const E = Object.assign({ SUPABASE_URL: SB, SUPABASE_ANON_KEY: 'anon', GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'cs',
    GOOGLE_REFRESH_TOKEN: 'REFRESH-OK', DRIVE_RAIZ_ID: drive.raizId }, env);
  const app = criarApp({ env: k => E[k], fetch: fetchJunto(drive, sb), agora: () => Date.parse('2026-12-10T15:00:00Z') });
  const chamar = async (tk, acao, { q = {}, json, corpo, tipo, origem = 'https://projetoszr3.github.io', metodo = 'POST' } = {}) => {
    const u = new URL('https://fn.local/functions/v1/drive'); u.searchParams.set('acao', acao);
    for (const [k, v] of Object.entries(q)) u.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    const h = { apikey: 'sb_publishable_x', origin: origem };
    if (tk) h.authorization = 'Bearer ' + tk;
    if (json) h['content-type'] = 'application/json';
    if (corpo) h['content-type'] = tipo || 'application/pdf';
    const r = await app(new Request(u, { method: metodo, headers: h, body: json ? JSON.stringify(json) : corpo }));
    const ct = r.headers.get('content-type') || '';
    const dados = /json/.test(ct) ? await r.json() : new Uint8Array(await r.arrayBuffer());
    return { st: r.status, d: dados, h: r.headers };
  };
  return { drive, app, chamar };
}
const pdf = txt => new TextEncoder().encode('%PDF-1.4 ' + txt);

// ---------- nomes ----------
console.log('\n== nomes padrão');
ok(nomePadrao('mapa', { numero: 25, material: 'Hidrante / PPR: vermelho', rev: 1 }, '.pdf') === 'Cot 25 - Hidrante PPR vermelho - Mapa rev 1.pdf', 'mapa: "Cot 25 - <material> - Mapa rev 1.pdf" (tira / e :)');
ok(nomePadrao('orcamento', { numero: 25, fornecedor: 'FORNECEDOR A', rev: 2 }, '.pdf') === 'Cot 25 - FORNECEDOR A - Orçamento rev 2.pdf', 'orçamento: "Cot 25 - <Fornecedor> - Orçamento rev 2.pdf"');
ok(nomePadrao('oc', { numero: 25, oc: '4410', fornecedor: 'FORNECEDOR A' }, '.pdf') === 'Cot 25 - OC 4410 - FORNECEDOR A.pdf', 'OC: "Cot 25 - OC <nº> - <Fornecedor>.pdf"');
ok(nomePadrao('oc', { numero: 25, fornecedor: 'X' }, '.pdf') === 'Cot 25 - OC sem nº - X.pdf', 'OC sem nº ainda');
ok(nomePadrao('nota', { numero: 25, fornecedor: 'FORNECEDOR A', data: '2026-12-10' }, '.jpg') === 'Cot 25 - Nota FORNECEDOR A 10-12-2026.jpg', 'nota: "Cot 25 - Nota <fornecedor> <data>.jpg"');
ok(nomePadrao('nota', { numero: 7 }, '.pdf', Date.parse('2026-12-10T01:00:00Z')) === 'Cot 7 - Nota 09-12-2026.pdf', 'nota sem data usa o dia de Brasília');
ok(nomePadrao('orcamento', {}, '.pdf') === 'Cot sem nº - Fornecedor - Orçamento rev 0.pdf', 'sem dados: nome ainda válido');
ok(nomeLivre('A.pdf', ['a.pdf', 'A (2).pdf']) === 'A (3).pdf', 'nome repetido na pasta ganha (3)');
ok(extensao('foto.JPEG', '') === '.jpg' && extensao('x', 'image/png') === '.png' && extensao('', 'text/plain') === '', 'extensão pelo nome ou pelo tipo');

// ---------- segredos faltando ----------
console.log('\n== sem segredos');
{
  const { chamar } = montar({ GOOGLE_REFRESH_TOKEN: '' });
  const r = await chamar('tk-compras', 'estado');
  ok(r.st === 200 && r.d.ligado === false && /GOOGLE_REFRESH_TOKEN/.test(r.d.motivo), 'estado: desligado e diz qual segredo falta → ' + r.d.motivo);
  const r2 = await chamar('tk-compras', 'listar', { q: { obra: 'g8', pasta: 'mapas' } });
  ok(r2.st === 503, 'listar sem segredos: 503');
}
{
  const { chamar } = montar({ GOOGLE_REFRESH_TOKEN: 'VENCIDO' });
  const r = await chamar('tk-compras', 'estado');
  ok(r.st === 200 && r.d.ligado === false && /venceu/.test(r.d.motivo), 'token do Google vencido: desligado → ' + r.d.motivo);
}
{
  const { chamar } = montar({ DRIVE_RAIZ_ID: 'NAOEXISTE' });
  const r = await chamar('tk-compras', 'estado');
  ok(r.d.ligado === false && /DRIVE_RAIZ_ID/.test(r.d.motivo), 'pasta raiz errada: desligado → ' + r.d.motivo);
}

// ---------- CORS e login ----------
console.log('\n== CORS e login');
{
  const { app, chamar } = montar();
  const pre = await app(new Request('https://fn.local/functions/v1/drive?acao=listar', { method: 'OPTIONS', headers: { origin: 'https://projetoszr3.github.io' } }));
  ok(pre.status === 200 && pre.headers.get('access-control-allow-origin') === 'https://projetoszr3.github.io' && /authorization/.test(pre.headers.get('access-control-allow-headers')), 'OPTIONS do GitHub Pages: liberado');
  const loc = await app(new Request('https://fn.local/x', { method: 'OPTIONS', headers: { origin: 'http://127.0.0.1:8830' } }));
  ok(loc.headers.get('access-control-allow-origin') === 'http://127.0.0.1:8830', 'OPTIONS de http://127.0.0.1:<porta>: liberado');
  const mal = await app(new Request('https://fn.local/x', { method: 'OPTIONS', headers: { origin: 'https://site-estranho.com' } }));
  ok(!mal.headers.get('access-control-allow-origin'), 'outro site: sem liberação de CORS');
  const r = await chamar('tk-compras', 'estado');
  ok(r.st === 200 && r.d.ligado === true && r.d.raiz && /folders\/RAIZ0001/.test(r.d.raiz.link), 'estado: ligado, com o link da pasta raiz');
  ok((await chamar(null, 'estado')).st === 401, 'sem login: 401');
  ok((await chamar('tk-vencido', 'estado')).st === 401, 'login vencido: 401');
  ok((await chamar('tk-sem', 'estado')).st === 403, 'login sem papel: 403');
  ok((await chamar('tk-sem', 'listar', { q: { obra: 'g8', pasta: 'oc' } })).st === 403, 'sem papel não lista');
  ok((await chamar('tk-compras', 'xpto')).st === 400, 'ação desconhecida: 400');
}

// ---------- pastas sem duplicar ----------
console.log('\n== pastas');
{
  const { drive, chamar } = montar();
  const r = await chamar('tk-compras', 'listar', { q: { obra: 'g8', pasta: 'mapas' } });
  ok(r.st === 200 && r.d.arquivos.length === 0 && /folders\//.test(r.d.pasta.link), 'listar cria "G8/1 Mapas de cotação" vazia e devolve o link');
  // 5 envios ao mesmo tempo, numa obra nova
  const rs = await Promise.all([1, 2, 3, 4, 5].map(i => chamar('tk-compras', 'enviar', { q: { obra: 'dualite', tipo: 'orcamento', dados: { numero: 30, fornecedor: 'F' + i, nomeOriginal: 'o' + i + '.pdf' } }, corpo: pdf('o' + i) })));
  ok(rs.every(x => x.st === 200), '5 envios simultâneos: todos ok');
  const du = drive.achar(drive.raizId, 'Dualité');
  ok(du.length === 1, 'pasta da obra "Dualité" criada uma vez só (' + du.length + ')');
  const sub = drive.achar(du[0].id, '2 Orçamentos dos fornecedores');
  ok(sub.length === 1 && drive.filhos(sub[0].id).length === 5, 'subpasta criada uma vez, com os 5 arquivos');
  // de novo com outra instância da função (sem cache): acha pela marca, não cria outra
  const app2 = criarApp({ env: k => ({ SUPABASE_URL: SB, GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's', GOOGLE_REFRESH_TOKEN: 'REFRESH-OK', DRIVE_RAIZ_ID: drive.raizId })[k],
    fetch: fetchJunto(drive, criarSupabaseFalso({ base: SB, pessoas: PESSOAS, obras: OBRAS })) });
  const r2 = await app2(new Request('https://fn.local/d?acao=listar&obra=dualite&pasta=orcamentos', { method: 'POST', headers: { authorization: 'Bearer tk-dev', apikey: 'x' } }));
  const j2 = await r2.json();
  ok(j2.arquivos.length === 5 && drive.achar(drive.raizId, 'Dualité').length === 1, 'outra instância: acha a mesma pasta, lista os 5');
  // pasta feita à mão com nome parecido (sem acento / minúscula): é usada, não duplica
  const mao = drive.criar('artus', drive.raizId, { pasta: true });
  const sm = drive.criar('3 ordens de compra', mao.id, { pasta: true });
  drive.criar('OC antiga.pdf', sm.id);
  OBRAS.push({ obra_id: 'artus', nome: 'Artus' });
  const r3 = await chamar('tk-compras', 'listar', { q: { obra: 'artus', pasta: 'oc' } });
  ok(r3.d.arquivos.length === 1 && r3.d.arquivos[0].nome === 'OC antiga.pdf' && drive.filhos(drive.raizId).filter(a => /artus/i.test(a.name)).length === 1,
    'pasta feita à mão ("artus/3 ordens de compra") é aproveitada, sem duplicar');
  ok(drive.arqs.get(mao.id).appProperties.zr3 === 'obra:artus', 'e ganha a marca, para ser achada mesmo se renomearem');
  drive.arqs.get(mao.id).name = 'Residencial Artus';
  const app3 = criarApp({ env: k => ({ SUPABASE_URL: SB, GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's', GOOGLE_REFRESH_TOKEN: 'REFRESH-OK', DRIVE_RAIZ_ID: drive.raizId })[k],
    fetch: fetchJunto(drive, criarSupabaseFalso({ base: SB, pessoas: PESSOAS, obras: OBRAS })) });
  const j3 = await (await app3(new Request('https://fn.local/d?acao=listar&obra=artus&pasta=oc', { method: 'POST', headers: { authorization: 'Bearer tk-dev', apikey: 'x' } }))).json();
  ok(j3.arquivos.length === 1 && drive.filhos(drive.raizId).length === 3, 'renomeada no Drive: continua achada pela marca');
  console.log(drive.arvore());
}

// ---------- enviar, listar, baixar ----------
console.log('\n== enviar / listar / baixar');
{
  const { drive, chamar } = montar();
  const e1 = await chamar('tk-compras', 'enviar', { q: { obra: 'g8', tipo: 'mapa', dados: { numero: 25, material: 'Hidrante', rev: 0, nomeOriginal: 'Mapa Cot-25.pdf' } }, corpo: pdf('mapa') });
  ok(e1.st === 200 && e1.d.nome === 'Cot 25 - Hidrante - Mapa rev 0.pdf' && e1.d.id && /file\/d\//.test(e1.d.link), 'enviar mapa → ' + e1.d.nome);
  const e2 = await chamar('tk-compras', 'enviar', { q: { obra: 'g8', tipo: 'mapa', dados: { numero: 25, material: 'Hidrante', rev: 0, nomeOriginal: 'outro.pdf' } }, corpo: pdf('mapa2') });
  ok(e2.d.nome === 'Cot 25 - Hidrante - Mapa rev 0 (2).pdf', 'mesmo nome de novo → "(2)"');
  const e3 = await chamar('tk-diretoria', 'enviar', { q: { obra: 'g8', tipo: 'orcamento', dados: { numero: 25, fornecedor: 'FORNECEDOR A', rev: 1, nomeOriginal: 'foto.jpeg' } }, corpo: new Uint8Array([255, 216, 255, 0]), tipo: 'image/jpeg' });
  ok(e3.st === 200 && e3.d.nome === 'Cot 25 - FORNECEDOR A - Orçamento rev 1.jpg' && e3.d.mime === 'image/jpeg', 'foto do orçamento → ' + e3.d.nome);
  const e4 = await chamar('tk-compras', 'enviar', { q: { obra: 'g8', tipo: 'oc', dados: { numero: 25, oc: '4410', fornecedor: 'FORNECEDOR A' } }, corpo: pdf('oc') });
  ok(e4.d.nome === 'Cot 25 - OC 4410 - FORNECEDOR A.pdf', 'OC → ' + e4.d.nome);
  const e5 = await chamar('tk-eng-g8', 'enviar', { q: { obra: 'g8', tipo: 'nota', dados: { numero: 25, fornecedor: 'FORNECEDOR A', data: '2026-12-10', nomeOriginal: 'IMG_1.png' } }, corpo: pdf('n'), tipo: 'image/png' });
  ok(e5.st === 200 && e5.d.nome === 'Cot 25 - Nota FORNECEDOR A 10-12-2026.png', 'engenheira da obra grava a nota da obra dela → ' + e5.d.nome);
  ok((await chamar('tk-compras', 'enviar', { q: { obra: 'g8', tipo: 'oc', dados: {} }, corpo: new TextEncoder().encode('oi'), tipo: 'text/plain' })).st === 415, 'texto: recusado (só PDF ou imagem)');
  ok((await chamar('tk-compras', 'enviar', { q: { obra: 'g8', tipo: 'xyz', dados: {} }, corpo: pdf('x') })).st === 400, 'tipo inválido: 400');
  ok((await chamar('tk-compras', 'enviar', { q: { obra: '../x', tipo: 'oc', dados: {} }, corpo: pdf('x') })).st === 400, 'obra com caractere estranho: 400');
  const grande = new Uint8Array(32 * 1024 * 1024 + 1);
  ok((await chamar('tk-compras', 'enviar', { q: { obra: 'g8', tipo: 'oc', dados: {} }, corpo: grande })).st === 413, 'mais de 32 MB: 413');

  const l = await chamar('tk-compras', 'listar', { q: { obra: 'g8', pasta: 'mapas' } });
  ok(l.d.arquivos.length === 2 && l.d.arquivos[0].nome.endsWith('(2).pdf'), 'listar: mais novo primeiro');
  const b = await chamar('tk-compras', 'baixar', { q: { id: e1.d.id } });
  ok(b.st === 200 && new TextDecoder().decode(b.d) === '%PDF-1.4 mapa' && b.h.get('content-type') === 'application/pdf'
    && decodeURIComponent(b.h.get('x-drive-nome')) === 'Cot 25 - Hidrante - Mapa rev 0.pdf', 'baixar: os mesmos bytes, tipo e nome');
  ok(b.h.get('access-control-allow-origin') === 'https://projetoszr3.github.io' && /x-drive-nome/.test(b.h.get('access-control-expose-headers')), 'baixar: CORS e cabeçalho do nome liberados');
  // arquivo posto à mão no Drive (nome qualquer) aparece e baixa
  const g8 = drive.achar(drive.raizId, 'G8')[0], mapas = drive.achar(g8.id, '1 Mapas de cotação')[0];
  const solto = drive.criar('Mapa Cot-31.pdf', mapas.id, { bytes: '%PDF-1.4 solto' });
  const l2 = await chamar('tk-compras', 'listar', { q: { obra: 'g8', pasta: 'mapas' } });
  ok(l2.d.arquivos[0].id === solto.id, 'arquivo posto à mão aparece em primeiro');
  // Google Docs: baixa exportado em PDF
  const doc = drive.criar('Planilha', mapas.id, { mime: 'application/vnd.google-apps.spreadsheet', bytes: '' });
  const bd = await chamar('tk-compras', 'baixar', { q: { id: doc.id } });
  ok(bd.st === 200 && /%PDF-exportado/.test(new TextDecoder().decode(bd.d)), 'arquivo do Google (planilha) baixa exportado em PDF');
  // fora da pasta de compras: nunca
  const fora = drive.criar('particular.pdf', 'root');
  ok((await chamar('tk-dev', 'baixar', { q: { id: fora.id } })).st === 404, 'arquivo fora da pasta de compras: 404, nem para o dev');
  ok((await chamar('tk-dev', 'baixar', { q: { id: 'NAOEXISTE' } })).st === 404, 'arquivo que não existe: 404');
  ok((await chamar('tk-dev', 'baixar', { q: { id: "x' or 1=1" } })).st === 400, 'id estranho: 400');
  const pastaG8 = await chamar('tk-dev', 'baixar', { q: { id: mapas.id } });
  ok(pastaG8.st === 400, 'baixar uma pasta: 400');

  // ---------- papéis ----------
  console.log('\n== papéis');
  const oc = e4.d.id, nota = e5.d.id, orc = e3.d.id, mapa = e1.d.id;
  const pode = async (tk, id) => (await chamar(tk, 'baixar', { q: { id } })).st;
  ok(await pode('tk-gerente', orc) === 200 && await pode('tk-gerente', mapa) === 200, 'gerente de obras lê orçamento e mapa');
  ok(await pode('tk-eng-g8', oc) === 200 && await pode('tk-eng-g8', nota) === 200, 'engenheira G8 lê OC e nota da G8');
  ok(await pode('tk-eng-g8', orc) === 403 && await pode('tk-eng-g8', mapa) === 403, 'engenheira G8 NÃO lê orçamento nem mapa (preços)');
  ok(await pode('tk-eng-du', oc) === 403 && await pode('tk-eng-du', nota) === 403, 'engenheiro Dualité NÃO lê a OC nem a nota da G8');
  ok(await pode('tk-almox', oc) === 200 && await pode('tk-almox', orc) === 403, 'almoxarife (obra sem obra fixa) lê OC de qualquer obra, mas não orçamento');
  ok(await pode('tk-sem', oc) === 403, 'sem papel não baixa');
  const lst = async (tk, obra, pasta) => (await chamar(tk, 'listar', { q: { obra, pasta } })).st;
  ok(await lst('tk-eng-g8', 'g8', 'notas') === 200 && await lst('tk-eng-g8', 'g8', 'oc') === 200, 'engenheira lista OC e notas da obra dela');
  ok(await lst('tk-eng-g8', 'dualite', 'notas') === 403, 'engenheira não lista outra obra');
  ok(await lst('tk-eng-g8', 'g8', 'orcamentos') === 403 && await lst('tk-eng-g8', 'g8', 'mapas') === 403, 'engenheira não lista orçamentos nem mapas');
  ok(await lst('tk-gerente', 'dualite', 'orcamentos') === 200, 'gerente lista qualquer obra');
  const antes = drive.arqs.size;
  const lg = await chamar('tk-gerente', 'listar', { q: { obra: 'nova-obra', pasta: 'oc' } });
  ok(lg.st === 200 && lg.d.pasta === null && drive.arqs.size === antes, 'quem só lê não cria pasta (obra sem pasta ainda: lista vazia)');
  const env = async (tk, obra, tipo) => (await chamar(tk, 'enviar', { q: { obra, tipo, dados: { numero: 1 } }, corpo: pdf('x') })).st;
  ok(await env('tk-eng-g8', 'g8', 'oc') === 403 && await env('tk-eng-g8', 'g8', 'orcamento') === 403, 'engenheira não grava OC nem orçamento');
  ok(await env('tk-eng-g8', 'dualite', 'nota') === 403, 'engenheira não grava nota de outra obra');
  ok(await env('tk-eng-g8', '', 'nota') === 403, 'engenheira não grava nota de cotação sem obra');
  ok(await env('tk-gerente', 'dualite', 'nota') === 200 && await env('tk-gerente', 'dualite', 'mapa') === 403, 'gerente grava nota, não grava mapa');
  ok(await env('tk-dev', '', 'orcamento') === 200 && drive.achar(drive.raizId, 'Sem obra').length === 1, 'cotação sem obra: vai para a pasta "Sem obra"');

  // ---------- renomear / mover ----------
  console.log('\n== renomear e mover');
  const r1 = await chamar('tk-compras', 'renomear', { json: { id: solto.id, tipo: 'mapa', dados: { numero: 31, material: 'Blocos', rev: 0 } } });
  ok(r1.st === 200 && r1.d.nome === 'Cot 31 - Blocos - Mapa rev 0.pdf', 'arquivo solto ganha o nome padrão → ' + r1.d.nome);
  const r2 = await chamar('tk-compras', 'renomear', { json: { id: solto.id, tipo: 'mapa', dados: { numero: 99, material: 'Outro', rev: 3 } } });
  ok(r2.d.nome === 'Cot 31 - Blocos - Mapa rev 0.pdf', 'já no padrão: não renomeia de novo (usado em outra cotação)');
  const r3 = await chamar('tk-compras', 'renomear', { json: { id: solto.id, obra: 'dualite', pasta: 'mapas' } });
  const du = drive.achar(drive.raizId, 'Dualité')[0], duMapas = drive.achar(du.id, '1 Mapas de cotação')[0];
  ok(r3.st === 200 && drive.arqs.get(solto.id).parents.length === 1 && drive.arqs.get(solto.id).parents[0] === duMapas.id, 'mover para a pasta da obra certa (Dualité/1 Mapas)');
  ok((await chamar('tk-gerente', 'renomear', { json: { id: solto.id, nome: 'x.pdf' } })).st === 403, 'gerente não renomeia');
  ok((await chamar('tk-dev', 'renomear', { json: { id: fora.id, nome: 'x.pdf' } })).st === 404, 'não renomeia nada fora da pasta de compras');

  // ---------- cópia de arquivo antigo: não duplica ----------
  console.log('\n== cópia dos antigos (idempotente)');
  const c1 = await chamar('tk-dev', 'enviar', { q: { obra: 'g8', tipo: 'orcamento', dados: { numero: 21, fornecedor: 'TOP', origem: 'c21/f1/1700000000-orc.pdf', nomeOriginal: 'orc.pdf' } }, corpo: pdf('antigo') });
  const c2 = await chamar('tk-dev', 'enviar', { q: { obra: 'g8', tipo: 'orcamento', dados: { numero: 21, fornecedor: 'TOP', origem: 'c21/f1/1700000000-orc.pdf', nomeOriginal: 'orc.pdf' } }, corpo: pdf('antigo') });
  ok(c1.st === 200 && c2.st === 200 && c1.d.id === c2.d.id && c2.d.jaExistia === true, 'mesmo arquivo antigo copiado 2 vezes: um só no Drive');
  console.log('\nÁrvore final do Drive falso:\n' + drive.arvore());
}

console.log(`\n${total - falhas} de ${total} testes ok` + (falhas ? ` — ${falhas} FALHARAM` : ''));
process.exit(falhas ? 1 : 0);
