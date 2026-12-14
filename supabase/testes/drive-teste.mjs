// Testes da função drive (supabase/functions/drive/index.ts) sem internet:
// Google Drive e Supabase de mentira (drive-fake.mjs). Rode com Node 22.6+ (lê .ts direto):
//   node supabase/testes/drive-teste.mjs
import { criarApp, nomePadrao, nomeLivre, extensao, prefixo, nomePastaCot, nomePastaObra, dataPadrao, jaNoPadrao, nomePlanilha, extensaoPlanilha } from '../functions/drive/index.ts';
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
const obrasPadrao = () => [{ obra_id: 'g8', nome: 'Studio G8', codigo: 'P15' }, { obra_id: 'dualite', nome: 'Dualité', codigo: 'P13' }, { obra_id: 'artus', nome: 'Artus', codigo: null }];

function montar(env = {}, { obras = obrasPadrao(), semCodigo = false, drive = criarDriveFalso() } = {}) {
  const sb = criarSupabaseFalso({ base: SB, pessoas: PESSOAS, obras, semCodigo });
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
  return { drive, app, chamar, obras };
}
const pdf = txt => new TextEncoder().encode('%PDF-1.4 ' + txt);
const D = '2026-12-10';   // "hoje" nos testes (15h UTC = 12h em Brasília)
/* caminho de um arquivo até a raiz: "P15 - Studio G8/02 Cotações/…/nome" */
const caminho = (drive, id) => { const n = []; let a = drive.arqs.get(id); while (a && a.id !== drive.raizId) { n.unshift(a.name); a = drive.arqs.get(a.parents[0]); } return n.join('/'); };
const pastaPor = (drive, ...nomes) => { let id = drive.raizId; for (const n of nomes) { const a = drive.achar(id, n)[0]; if (!a) return null; id = a.id; } return drive.arqs.get(id); };

// ---------- nomes ----------
console.log('\n== nomes padrão');
ok(prefixo('P15', 25) === 'P15-COT-025' && prefixo('', 25) === 'COT-025' && prefixo('P15', 1234) === 'P15-COT-1234' && prefixo('P15', '') === 'P15-PREV' && prefixo('', '') === 'PREV',
  'prefixo: P15-COT-025 · COT-025 (sem código) · P15-COT-1234 · P15-PREV · PREV');
ok(prefixo('X9', 25) === 'COT-025', 'código fora do padrão é ignorado');
ok(nomePadrao('mapa', { codigo: 'P15', numero: 25, rev: 1, data: '2026-12-08' }, '.pdf') === 'P15-COT-025 - MAPA - rev1 - 2026-12-08.pdf', 'mapa: "P15-COT-025 - MAPA - rev1 - 2026-12-08.pdf"');
ok(nomePadrao('orcamento', { codigo: 'P15', numero: 25, fornecedor: 'FORNECEDOR / A: "X"*', rev: 2, data: '2026-12-09' }, '.pdf') === 'P15-COT-025 - ORC - FORNECEDOR A X - rev2 - 2026-12-09.pdf',
  'orçamento: tira / : " * do nome do fornecedor');
ok(nomePadrao('oc', { codigo: 'P15', numero: 25, oc: '4410', fornecedor: 'FORNECEDOR A' }, '.pdf') === 'P15-COT-025 - OC-4410 - FORNECEDOR A.pdf', 'OC: "P15-COT-025 - OC-4410 - FORNECEDOR A.pdf"');
ok(nomePadrao('oc', { codigo: 'P15', numero: 25, fornecedor: 'X' }, '.pdf') === 'P15-COT-025 - OC-sem nº - X.pdf', 'OC sem nº ainda');
ok(nomePadrao('nota', { codigo: 'P15', numero: 25, fornecedor: 'FORNECEDOR A', data: '2026-12-20' }, '.jpg') === 'P15-COT-025 - NF - FORNECEDOR A - 2026-12-20.jpg', 'NF: "P15-COT-025 - NF - FORNECEDOR A - 2026-12-20.jpg"');
ok(nomePadrao('nota', { numero: 7 }, '.pdf', Date.parse('2026-12-10T01:00:00Z')) === 'COT-007 - NF - 2026-12-09.pdf', 'NF sem fornecedor e sem data: o dia de Brasília; sem código: "COT-007"');
ok(nomePadrao('mapa', { numero: 25, rev: 0 }, '.pdf', Date.parse('2026-12-10T15:00:00Z')) === 'COT-025 - MAPA - rev0 - 2026-12-10.pdf', 'sem código: "COT-025 - MAPA - rev0 - …"');
ok(nomePadrao('orcamento', { codigo: 'P15', cot: 'cprev1', fornecedor: 'F', rev: 0, data: D }, '.pdf') === 'P15-PREV - ORC - F - rev0 - 2026-12-10.pdf', 'prévio sem nº: "P15-PREV - ORC - …"');
ok(nomePadrao('orcamento', {}, '.pdf', Date.parse('2026-12-10T15:00:00Z')) === 'COT-sem nº - ORC - FORNECEDOR - rev0 - 2026-12-10.pdf', 'sem dados: nome ainda válido');
ok(nomePadrao('orcamento', { codigo: 'P15', numero: '0025', fornecedor: 'F', rev: 1, data: '2026-12-09T23:30:00Z' }, '.pdf') === 'P15-COT-025 - ORC - F - rev1 - 2026-12-09.pdf', 'nº "0025" vira 025; data e hora → dia de Brasília');
ok(dataPadrao('10-12-2026') === '2026-12-10' && dataPadrao('2026-12-11T02:00:00Z') === '2026-12-10', 'datas: dd-mm-aaaa e ISO viram aaaa-mm-dd (Brasília)');
ok(nomePastaObra('Studio G8', 'P15') === 'P15 - Studio G8' && nomePastaObra('Artus', '') === 'Artus', 'pasta da obra: "P15 - Studio G8"; sem código: "Artus"');
ok(nomePastaCot('P15', { numero: 25, assunto: 'Joelho, tubo e curva' }) === 'P15-COT-025 - Joelho, tubo e curva', 'pasta da cotação: "P15-COT-025 - Joelho, tubo e curva"');
ok(nomePastaCot('P15', { cot: 'c1', assunto: 'Porcelanato', previoData: '2026-12-10T13:00:00Z' }) === 'P15-PREV - 2026-12-10 - Porcelanato', 'pasta do prévio: "P15-PREV - 2026-12-10 - Porcelanato"');
ok(nomePastaCot('', { numero: 25 }) === 'COT-025', 'pasta da cotação sem assunto e sem código: "COT-025"');
ok(nomeLivre('A.pdf', ['a.pdf', 'A (2).pdf']) === 'A (3).pdf', 'nome repetido na pasta ganha (3)');
ok(extensao('foto.JPEG', '') === '.jpg' && extensao('x', 'image/png') === '.png' && extensao('', 'text/plain') === '', 'extensão pelo nome ou pelo tipo');
ok(jaNoPadrao('P15-COT-025 - ORC - X - rev0 - 2026-12-10.pdf') && jaNoPadrao('COT-025 - MAPA - rev0 - 2026-12-10.pdf') && jaNoPadrao('Cot 25 - X - Orçamento rev 0.pdf') && !jaNoPadrao('orcamento.pdf'),
  'nome já no padrão (novo ou antigo) é reconhecido');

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
  ok(r.st === 200 && r.d.ligado === true && r.d.padrao === 2 && r.d.raiz && /folders\/RAIZ0001/.test(r.d.raiz.link), 'estado: ligado, padrão novo, com o link da pasta raiz');
  ok((await chamar(null, 'estado')).st === 401, 'sem login: 401');
  ok((await chamar('tk-vencido', 'estado')).st === 401, 'login vencido: 401');
  ok((await chamar('tk-sem', 'estado')).st === 403, 'login sem papel: 403');
  ok((await chamar('tk-sem', 'listar', { q: { obra: 'g8', pasta: 'mapas' } })).st === 403, 'sem papel não lista');
  ok((await chamar('tk-compras', 'xpto')).st === 400, 'ação desconhecida: 400');
  ok((await chamar('tk-compras', 'listar', { q: { obra: 'g8', pasta: 'xpto' } })).st === 400, 'pasta desconhecida: 400');
}

// ---------- árvore nova, sem duplicar ----------
console.log('\n== pastas no padrão novo');
{
  const { drive, chamar, obras } = montar();
  const r = await chamar('tk-compras', 'listar', { q: { obra: 'g8', pasta: 'mapas' } });
  ok(r.st === 200 && r.d.arquivos.length === 0 && /folders\//.test(r.d.pasta.link) && r.d.pasta.caminho === 'P15 - Studio G8 / 01 Mapas de cotação',
    'listar mapas cria "P15 - Studio G8/01 Mapas de cotação" → ' + r.d.pasta.caminho);
  // 5 envios ao mesmo tempo, numa obra nova
  const cot30 = { numero: 30, assunto: 'Joelho, tubo e curva', cot: 'c30' };
  const rs = await Promise.all([1, 2, 3, 4, 5].map(i => chamar('tk-compras', 'enviar', { q: { obra: 'dualite', tipo: 'orcamento', dados: Object.assign({ fornecedor: 'F' + i, rev: 0, nomeOriginal: 'o' + i + '.pdf' }, cot30) }, corpo: pdf('o' + i) })));
  ok(rs.every(x => x.st === 200), '5 envios simultâneos: todos ok');
  const du = drive.achar(drive.raizId, 'P13 - Dualité');
  ok(du.length === 1, 'pasta da obra "P13 - Dualité" criada uma vez só (' + du.length + ')');
  const c2 = drive.achar(du[0].id, '02 Cotações');
  const fc = c2.length === 1 ? drive.filhos(c2[0].id) : [];
  ok(c2.length === 1 && fc.length === 5 && fc.every(a => a.mimeType !== drive.PASTA && /^P13-COT-030 - ORC - F\d/.test(a.name)), 'os 5 orçamentos direto em "02 Cotações" (sem subpasta da cotação)');
  ok(rs[0].d.nome === 'P13-COT-030 - ORC - F1 - rev0 - 2026-12-10.pdf' && rs[0].d.tipo === 'orcamento', 'nome do orçamento → ' + rs[0].d.nome);
  // de novo com outra instância da função (sem cache): acha pela marca, não cria outra
  const m2 = montar({}, { drive, obras });
  const j2 = await m2.chamar('tk-dev', 'listar', { q: { obra: 'dualite', pasta: 'cotacao', dados: cot30 } });
  ok(j2.d.arquivos.length === 5 && drive.achar(drive.raizId, 'P13 - Dualité').length === 1 && j2.d.pasta.caminho === 'P13 - Dualité / 02 Cotações',
    'outra instância: lista os 5 da cotação em "02 Cotações" → ' + j2.d.pasta.caminho);
  // assunto mudou na cotação: a pasta é achada pelo nº (não cria outra)
  const j3 = await m2.chamar('tk-dev', 'listar', { q: { obra: 'dualite', pasta: 'cotacao', dados: { numero: 30, assunto: 'Outro assunto' } } });
  ok(j3.d.arquivos.length === 5 && drive.filhos(c2[0].id).length === 5, 'assunto mudou: continua listando os 5 (pela marca), sem criar pasta');
  // pasta da obra feita à mão (sem código, minúscula): é usada, não duplica; obra sem código
  const mao = drive.criar('artus', drive.raizId, { pasta: true });
  const e1 = await chamar('tk-compras', 'enviar', { q: { obra: 'artus', tipo: 'oc', dados: { numero: 7, oc: '55', fornecedor: 'FORNECEDOR B', cot: 'c7' } }, corpo: pdf('oc') });
  ok(e1.st === 200 && caminho(drive, e1.d.id) === 'artus/02 Cotações/COT-007 - OC-55 - FORNECEDOR B.pdf', 'obra sem código: pasta feita à mão aproveitada, "COT-007 - …" → ' + caminho(drive, e1.d.id));
  ok(drive.arqs.get(mao.id).appProperties.zr3 === 'obra:artus' && drive.filhos(drive.raizId).filter(a => /artus/i.test(a.name)).length === 1, 'e ganha a marca, sem duplicar');
  drive.arqs.get(mao.id).name = 'Residencial Artus';
  const j4 = await montar({}, { drive, obras }).chamar('tk-dev', 'listar', { q: { obra: 'artus', pasta: 'cotacao', dados: { numero: 7 } } });
  ok(j4.d.arquivos.length === 1, 'renomeada no Drive: continua achada pela marca');
  // pasta de outra obra com o mesmo nome não é pega (já tem marca)
  console.log(drive.arvore());
}
{
  // banco sem a coluna "codigo" (drive-pastas.sql não rodou): funciona, sem código
  const { drive, chamar } = montar({}, { semCodigo: true });
  const e = await chamar('tk-compras', 'enviar', { q: { obra: 'g8', tipo: 'mapa', dados: { numero: 25, rev: 0, cot: 'c25' } }, corpo: pdf('m') });
  ok(e.st === 200 && caminho(drive, e.d.id) === 'Studio G8/01 Mapas de cotação/COT-025 - MAPA - rev0 - 2026-12-10.pdf', 'banco sem a coluna "codigo": nunca falha, nome sem código → ' + caminho(drive, e.d.id));
}

// ---------- enviar, listar, baixar ----------
console.log('\n== enviar / listar / baixar');
{
  const { drive, chamar } = montar();
  const C25 = { numero: 25, assunto: 'Hidrante', cot: 'c25' };
  const e1 = await chamar('tk-compras', 'enviar', { q: { obra: 'g8', tipo: 'mapa', dados: Object.assign({ rev: 0, nomeOriginal: 'Mapa Cot-25.pdf' }, C25) }, corpo: pdf('mapa') });
  ok(e1.st === 200 && caminho(drive, e1.d.id) === 'P15 - Studio G8/01 Mapas de cotação/P15-COT-025 - MAPA - rev0 - 2026-12-10.pdf' && /file\/d\//.test(e1.d.link), 'enviar mapa → ' + caminho(drive, e1.d.id));
  const e2 = await chamar('tk-compras', 'enviar', { q: { obra: 'g8', tipo: 'mapa', dados: Object.assign({ rev: 0, nomeOriginal: 'outro.pdf' }, C25) }, corpo: pdf('mapa2') });
  ok(e2.d.nome === 'P15-COT-025 - MAPA - rev0 - 2026-12-10 (2).pdf', 'mesmo nome de novo → "(2)"');
  const e3 = await chamar('tk-diretoria', 'enviar', { q: { obra: 'g8', tipo: 'orcamento', dados: Object.assign({ fornecedor: 'FORNECEDOR A', rev: 1, nomeOriginal: 'foto.jpeg' }, C25) }, corpo: new Uint8Array([255, 216, 255, 0]), tipo: 'image/jpeg' });
  ok(e3.st === 200 && caminho(drive, e3.d.id) === 'P15 - Studio G8/02 Cotações/P15-COT-025 - ORC - FORNECEDOR A - rev1 - 2026-12-10.jpg' && e3.d.mime === 'image/jpeg',
    'foto do orçamento → ' + caminho(drive, e3.d.id));
  const e4 = await chamar('tk-compras', 'enviar', { q: { obra: 'g8', tipo: 'oc', dados: Object.assign({ oc: '4410', fornecedor: 'FORNECEDOR A' }, C25) }, corpo: pdf('oc') });
  ok(caminho(drive, e4.d.id) === 'P15 - Studio G8/02 Cotações/P15-COT-025 - OC-4410 - FORNECEDOR A.pdf', 'OC → ' + e4.d.nome);
  const e5 = await chamar('tk-eng-g8', 'enviar', { q: { obra: 'g8', tipo: 'nota', dados: Object.assign({ fornecedor: 'FORNECEDOR A', data: '2026-12-20', nomeOriginal: 'IMG_1.png' }, C25) }, corpo: pdf('n'), tipo: 'image/png' });
  ok(e5.st === 200 && e5.d.nome === 'P15-COT-025 - NF - FORNECEDOR A - 2026-12-20.png', 'engenheira da obra grava a NF da obra dela → ' + e5.d.nome);
  const e6 = await chamar('tk-compras', 'enviar', { q: { obra: 'g8', tipo: 'orcamento', dados: Object.assign({ fornecedor: 'FORNECEDOR A', rev: 1, nomeOriginal: 'pag2.jpg' }, C25) }, corpo: pdf('p2'), tipo: 'image/jpeg' });
  ok(e6.d.nome === 'P15-COT-025 - ORC - FORNECEDOR A - rev1 - 2026-12-10 (2).jpg', 'colisão na pasta da cotação → "(2)"');
  ok(drive.arqs.get(e4.d.id).appProperties.zr3_tipo === 'oc' && drive.arqs.get(e4.d.id).appProperties.zr3_cot === '25', 'o arquivo leva a marca do tipo e da cotação');
  ok((await chamar('tk-compras', 'enviar', { q: { obra: 'g8', tipo: 'oc', dados: {} }, corpo: new TextEncoder().encode('oi'), tipo: 'text/plain' })).st === 415, 'texto: recusado (só PDF ou imagem)');
  ok((await chamar('tk-compras', 'enviar', { q: { obra: 'g8', tipo: 'xyz', dados: {} }, corpo: pdf('x') })).st === 400, 'tipo inválido: 400');
  ok((await chamar('tk-compras', 'enviar', { q: { obra: '../x', tipo: 'oc', dados: {} }, corpo: pdf('x') })).st === 400, 'obra com caractere estranho: 400');
  ok((await chamar('tk-compras', 'enviar', { q: { obra: 'g8', tipo: 'oc', dados: { numero: 25, cot: "x' or 1=1" } }, corpo: pdf('x') })).st === 200, 'id de cotação estranho: ignorado, grava pelo nº');
  const grande = new Uint8Array(32 * 1024 * 1024 + 1);
  ok((await chamar('tk-compras', 'enviar', { q: { obra: 'g8', tipo: 'oc', dados: {} }, corpo: grande })).st === 413, 'mais de 32 MB: 413');

  const l = await chamar('tk-compras', 'listar', { q: { obra: 'g8', pasta: 'mapas' } });
  ok(l.d.arquivos.length === 2 && l.d.arquivos[0].nome.endsWith('(2).pdf'), 'listar mapas: mais novo primeiro');
  const lc = await chamar('tk-compras', 'listar', { q: { obra: 'g8', pasta: 'cotacao', tipo: 'orcamento', dados: C25 } });
  ok(lc.st === 200 && lc.d.arquivos.length === 2 && lc.d.arquivos.every(a => a.tipo === 'orcamento'), '"+" do fornecedor: lista só os ORC da pasta da cotação (' + lc.d.arquivos.map(a => a.nome).join(', ') + ')');
  const lt = await chamar('tk-compras', 'listar', { q: { obra: 'g8', pasta: 'cotacao', dados: C25 } });
  ok(lt.d.arquivos.length >= 4, 'sem filtro: todos os arquivos da pasta da cotação');
  const b = await chamar('tk-compras', 'baixar', { q: { id: e1.d.id } });
  ok(b.st === 200 && new TextDecoder().decode(b.d) === '%PDF-1.4 mapa' && b.h.get('content-type') === 'application/pdf'
    && decodeURIComponent(b.h.get('x-drive-nome')) === 'P15-COT-025 - MAPA - rev0 - 2026-12-10.pdf', 'baixar: os mesmos bytes, tipo e nome');
  ok(b.h.get('access-control-allow-origin') === 'https://projetoszr3.github.io' && /x-drive-nome/.test(b.h.get('access-control-expose-headers')), 'baixar: CORS e cabeçalho do nome liberados');
  // arquivo posto à mão no Drive (nome qualquer) aparece e baixa
  const mapas = pastaPor(drive, 'P15 - Studio G8', '01 Mapas de cotação');
  const solto = drive.criar('Mapa Cot-31.pdf', mapas.id, { bytes: '%PDF-1.4 solto' });
  const l2 = await chamar('tk-compras', 'listar', { q: { obra: 'g8', pasta: 'mapas' } });
  ok(l2.d.arquivos[0].id === solto.id, 'arquivo posto à mão em "01 Mapas de cotação" aparece em primeiro');
  const doc = drive.criar('Planilha', mapas.id, { mime: 'application/vnd.google-apps.spreadsheet', bytes: '' });
  const bd = await chamar('tk-compras', 'baixar', { q: { id: doc.id } });
  ok(bd.st === 200 && /%PDF-exportado/.test(new TextDecoder().decode(bd.d)), 'arquivo do Google (planilha) baixa exportado em PDF');
  const fora = drive.criar('particular.pdf', 'root');
  ok((await chamar('tk-dev', 'baixar', { q: { id: fora.id } })).st === 404, 'arquivo fora da pasta de compras: 404, nem para o dev');
  ok((await chamar('tk-dev', 'baixar', { q: { id: 'NAOEXISTE' } })).st === 404, 'arquivo que não existe: 404');
  ok((await chamar('tk-dev', 'baixar', { q: { id: "x' or 1=1" } })).st === 400, 'id estranho: 400');
  ok((await chamar('tk-dev', 'baixar', { q: { id: mapas.id } })).st === 400, 'baixar uma pasta: 400');

  // ---------- papéis ----------
  console.log('\n== papéis (iguais aos de antes)');
  const oc = e4.d.id, nota = e5.d.id, orc = e3.d.id, mapa = e1.d.id;
  const pode = async (tk, id) => (await chamar(tk, 'baixar', { q: { id } })).st;
  ok(await pode('tk-gerente', orc) === 200 && await pode('tk-gerente', mapa) === 200, 'gerente de obras lê orçamento e mapa');
  ok(await pode('tk-eng-g8', oc) === 200 && await pode('tk-eng-g8', nota) === 200, 'engenheira G8 lê OC e NF da G8 (na mesma pasta do orçamento)');
  ok(await pode('tk-eng-g8', orc) === 403 && await pode('tk-eng-g8', mapa) === 403, 'engenheira G8 NÃO lê orçamento nem mapa (preços)');
  const semMarca = drive.criar('qualquer coisa.pdf', drive.arqs.get(orc).parents[0]);
  ok(await pode('tk-eng-g8', semMarca.id) === 403 && await pode('tk-gerente', semMarca.id) === 200, 'arquivo posto à mão na pasta da cotação: a obra não abre (pode ter preço)');
  const ocRenomeada = drive.arqs.get(oc); ocRenomeada.name = 'renomeada à mão.pdf';
  ok(await pode('tk-eng-g8', oc) === 200, 'OC renomeada à mão: continua aberta para a obra (pela marca)');
  ocRenomeada.name = 'P15-COT-025 - OC-4410 - FORNECEDOR A.pdf';
  ok(await pode('tk-eng-du', oc) === 403 && await pode('tk-eng-du', nota) === 403, 'engenheiro Dualité NÃO lê a OC nem a NF da G8');
  ok(await pode('tk-almox', oc) === 200 && await pode('tk-almox', orc) === 403, 'almoxarife (obra sem obra fixa) lê OC de qualquer obra, mas não orçamento');
  ok(await pode('tk-sem', oc) === 403, 'sem papel não baixa');
  const lst = async (tk, obra, pasta, extra = {}) => chamar(tk, 'listar', { q: Object.assign({ obra, pasta }, extra) });
  const le = await lst('tk-eng-g8', 'g8', 'cotacao', { dados: C25 });
  ok(le.st === 200 && le.d.arquivos.length === 3 && le.d.arquivos.every(a => a.tipo === 'oc' || a.tipo === 'nota'), 'engenheira lista a pasta da cotação, mas só vê OC e NF (' + le.d.arquivos.map(a => a.tipo).join(',') + ')');
  ok((await lst('tk-eng-g8', 'dualite', 'cotacao', { dados: C25 })).st === 403, 'engenheira não lista outra obra');
  ok((await lst('tk-eng-g8', 'g8', 'mapas')).st === 403, 'engenheira não lista os mapas');
  ok((await lst('tk-gerente', 'dualite', 'mapas')).st === 200, 'gerente lista qualquer obra');
  const antes = drive.arqs.size;
  const lg = await lst('tk-gerente', 'nova-obra', 'cotacao', { dados: { numero: 1 } });
  ok(lg.st === 200 && lg.d.pasta === null && drive.arqs.size === antes, 'quem só lê não cria pasta (obra sem pasta ainda: lista vazia)');
  const env = async (tk, obra, tipo) => (await chamar(tk, 'enviar', { q: { obra, tipo, dados: { numero: 1 } }, corpo: pdf('x') })).st;
  ok(await env('tk-eng-g8', 'g8', 'oc') === 403 && await env('tk-eng-g8', 'g8', 'orcamento') === 403, 'engenheira não grava OC nem orçamento');
  ok(await env('tk-eng-g8', 'dualite', 'nota') === 403, 'engenheira não grava nota de outra obra');
  ok(await env('tk-eng-g8', '', 'nota') === 403, 'engenheira não grava nota de cotação sem obra');
  ok(await env('tk-gerente', 'dualite', 'nota') === 200 && await env('tk-gerente', 'dualite', 'mapa') === 403, 'gerente grava nota, não grava mapa');
  ok(await env('tk-dev', '', 'orcamento') === 200 && drive.achar(drive.raizId, 'Sem obra').length === 1, 'cotação sem obra: vai para a pasta "Sem obra"');
  ok((await chamar('tk-compras', 'arrumar', { json: { id: oc, obra: 'g8', tipo: 'oc', dados: C25 } })).st === 403, 'arrumar: só o dev (Compras não)');
  ok((await chamar('tk-compras', 'reorganizar', { json: { obra: 'g8' } })).st === 403, 'reorganizar: só o dev (Compras não)');

  // ---------- renomear / mover ----------
  console.log('\n== renomear e mover (arquivo escolhido do Drive)');
  const r1 = await chamar('tk-compras', 'renomear', { json: { id: solto.id, obra: 'g8', tipo: 'mapa', dados: { numero: 31, rev: 0, cot: 'c31' } } });
  ok(r1.st === 200 && r1.d.nome === 'P15-COT-031 - MAPA - rev0 - 2026-12-10.pdf', 'mapa solto ganha o nome padrão → ' + r1.d.nome);
  const r2 = await chamar('tk-compras', 'renomear', { json: { id: solto.id, tipo: 'mapa', dados: { numero: 99, rev: 3 } } });
  ok(r2.d.nome === 'P15-COT-031 - MAPA - rev0 - 2026-12-10.pdf', 'já no padrão: não renomeia de novo (usado em outra cotação)');
  const r3 = await chamar('tk-compras', 'renomear', { json: { id: solto.id, obra: 'dualite', pasta: 'mapas', tipo: 'mapa', dados: { numero: 31 } } });
  ok(r3.st === 200 && caminho(drive, solto.id) === 'P13 - Dualité/01 Mapas de cotação/P15-COT-031 - MAPA - rev0 - 2026-12-10.pdf', 'mapa de outra obra: vai para "P13 - Dualité/01 Mapas" (site antigo: pasta = mapas)');
  const solto2 = drive.criar('orc whatsapp.pdf', drive.arqs.get(orc).parents[0]);
  const r4 = await chamar('tk-compras', 'renomear', { json: { id: solto2.id, obra: 'g8', tipo: 'orcamento', dados: Object.assign({ fornecedor: 'FORNECEDOR C', rev: 0 }, C25) } });
  ok(r4.d.nome === 'P15-COT-025 - ORC - FORNECEDOR C - rev0 - 2026-12-10.pdf' && drive.arqs.get(solto2.id).appProperties.zr3_tipo === 'orcamento', 'orçamento escolhido na pasta da cotação: nome padrão e marca');
  const r5 = await chamar('tk-compras', 'renomear', { json: { id: solto2.id, tipo: 'orcamento', dados: { fornecedor: 'X' } } });
  ok(r5.st === 200 && drive.arqs.get(solto2.id).parents[0] === drive.arqs.get(orc).parents[0], 'site antigo (sem obra): renomear não muda de pasta');
  ok((await chamar('tk-gerente', 'renomear', { json: { id: solto.id, nome: 'x.pdf' } })).st === 403, 'gerente não renomeia');
  ok((await chamar('tk-dev', 'renomear', { json: { id: fora.id, nome: 'x.pdf' } })).st === 404, 'não renomeia nada fora da pasta de compras');

  // ---------- soltos em "02 Cotações" e cópias repetidas ----------
  console.log('\n== arquivos soltos em "02 Cotações" e cópias repetidas');
  const pastaCot = drive.arqs.get(orc).parents[0], pastaCots = pastaCot;
  const sA = drive.criar('Cot-1234-Fornecedor.pdf', pastaCots, { bytes: '%PDF orçamento A' });
  const sB = drive.criar('Cot-5678-Outro.jpeg', pastaCots, { mime: 'image/jpeg', bytes: 'jpeg B' });
  const ls = await lst('tk-compras', 'g8', 'soltos');
  const idsS = ls.d.arquivos.map(a => a.id);
  ok(ls.st === 200 && idsS.includes(sA.id) && idsS.includes(sB.id) && !idsS.includes(orc), 'lista só os soltos de "02 Cotações" (os fora do padrão)');
  ok(ls.d.arquivos.every(a => /^[0-9a-f]{32}$/.test(a.md5 || '')), 'cada arquivo vem com o md5 (para achar cópia igual)');
  ok((await lst('tk-gerente', 'g8', 'soltos')).st === 403, 'gerente não lista os soltos');
  const dentro = drive.criar('P15-COT-025 - ORC - FORNECEDOR D - rev0 - 2026-12-10.pdf', pastaCot, { bytes: '%PDF orçamento A' });
  const rep = (tk, id, igual) => chamar(tk, 'repetido', { json: { id, igual } });
  ok((await rep('tk-gerente', sA.id, dentro.id)).st === 403, 'gerente não apaga');
  ok((await rep('tk-compras', sB.id, dentro.id)).st === 409 && !drive.arqs.get(sB.id).trashed, 'conteúdo diferente: não apaga');
  ok((await rep('tk-compras', dentro.id, sA.id)).st === 409 && !drive.arqs.get(dentro.id).trashed, 'o que está no padrão nunca vai para a lixeira');
  ok((await rep('tk-compras', fora.id, dentro.id)).st === 404, 'arquivo fora da pasta de compras: não apaga');
  ok((await rep('tk-compras', sA.id, sA.id)).st === 400, 'o mesmo arquivo dos dois lados: 400');
  const rA = await rep('tk-compras', sA.id, dentro.id);
  ok(rA.st === 200 && drive.arqs.get(sA.id).trashed && !drive.arqs.get(dentro.id).trashed, 'solto igual ao do padrão: vai para a lixeira, o do padrão fica');
  const c2x = drive.criar('P15-COT-025 - ORC - FORNECEDOR D - rev0 - 2026-12-10 (2).pdf', pastaCot, { bytes: '%PDF orçamento A' });
  ok((await rep('tk-compras', c2x.id, dentro.id)).st === 200 && drive.arqs.get(c2x.id).trashed, 'cópia "(2)" igual: vai para a lixeira');
  const du = drive.criar('Cot-1.pdf', drive.achar(drive.raizId, 'P13 - Dualité')[0].id, { bytes: '%PDF orçamento A' });
  ok((await rep('tk-compras', du.id, dentro.id)).st === 400 && !drive.arqs.get(du.id).trashed, 'arquivo igual de outra obra: não apaga');

  // ---------- cópia de arquivo antigo: não duplica ----------
  console.log('\n== cópia dos antigos (idempotente, já no padrão novo)');
  const C21 = { numero: 21, assunto: 'Blocos', cot: 'c21', fornecedor: 'FORNECEDOR T', rev: 0, origem: 'c21/f1/1700000000-orc.pdf', nomeOriginal: 'orc.pdf' };
  const c1 = await chamar('tk-dev', 'enviar', { q: { obra: 'g8', tipo: 'orcamento', dados: C21 }, corpo: pdf('antigo') });
  const c2 = await chamar('tk-dev', 'enviar', { q: { obra: 'g8', tipo: 'orcamento', dados: C21 }, corpo: pdf('antigo') });
  ok(c1.st === 200 && c2.st === 200 && c1.d.id === c2.d.id && c2.d.jaExistia === true, 'mesmo arquivo antigo copiado 2 vezes: um só no Drive');
  ok(caminho(drive, c1.d.id) === 'P15 - Studio G8/02 Cotações/P15-COT-021 - ORC - FORNECEDOR T - rev0 - 2026-12-10.pdf', 'a cópia já vai para o lugar novo → ' + caminho(drive, c1.d.id));
}

// ---------- prévio → cotação ----------
console.log('\n== prévio → cotação');
{
  const { drive, chamar } = montar();
  const PV = { cot: 'cprev1', assunto: 'Porcelanato', previoData: '2026-12-10T13:00:00Z' };
  const p1 = await chamar('tk-compras', 'enviar', { q: { obra: 'g8', tipo: 'orcamento', dados: Object.assign({ fornecedor: 'FORNECEDOR A', rev: 0 }, PV) }, corpo: pdf('pv1') });
  ok(caminho(drive, p1.d.id) === 'P15 - Studio G8/03 Prévios/P15-PREV - ORC - FORNECEDOR A - rev0 - 2026-12-10.pdf', 'orçamento do prévio → ' + caminho(drive, p1.d.id));
  const p2 = await chamar('tk-compras', 'enviar', { q: { obra: 'g8', tipo: 'orcamento', dados: Object.assign({ fornecedor: 'FORNECEDOR B', rev: 0 }, PV) }, corpo: pdf('pv2') });
  const outroPv = await chamar('tk-compras', 'enviar', { q: { obra: 'g8', tipo: 'orcamento', dados: { cot: 'cprev2', assunto: 'Porcelanato', previoData: '2026-12-10', fornecedor: 'FORNECEDOR A' } }, corpo: pdf('pv3') });
  ok(drive.arqs.get(p2.d.id).parents[0] === drive.arqs.get(p1.d.id).parents[0] && drive.arqs.get(outroPv.d.id).parents[0] === drive.arqs.get(p1.d.id).parents[0]
    && !drive.filhos(drive.arqs.get(p1.d.id).parents[0]).some(a => a.mimeType === drive.PASTA), 'os prévios ficam direto em "03 Prévios" (sem subpasta)');
  const lpv = await chamar('tk-compras', 'listar', { q: { obra: 'g8', pasta: 'cotacao', tipo: 'orcamento', dados: PV } });
  ok(lpv.d.arquivos.length === 2 && /03 Prévios/.test(lpv.d.pasta.caminho), '"+" do prévio lista a pasta dele em "03 Prévios"');
  // "Comprar agora" + recarregar mapa: ganhou o nº 40
  const PN = Object.assign({}, PV, { numero: 40 });
  const p3 = await chamar('tk-compras', 'enviar', { q: { obra: 'g8', tipo: 'orcamento', dados: Object.assign({ fornecedor: 'FORNECEDOR A', rev: 1 }, PN) }, corpo: pdf('rev1') });
  const pastaCot = pastaPor(drive, 'P15 - Studio G8', '02 Cotações');
  ok(!!pastaCot && caminho(drive, p3.d.id) === 'P15 - Studio G8/02 Cotações/P15-COT-040 - ORC - FORNECEDOR A - rev1 - 2026-12-10.pdf', 'com nº: o arquivo novo vai direto para "02 Cotações"');
  ok(pastaCot && drive.filhos(pastaCot.id).length === 3 && drive.arqs.get(p1.d.id).parents[0] === pastaCot.id && drive.arqs.get(p2.d.id).parents[0] === pastaCot.id, 'os 2 orçamentos do prévio vieram junto: nada ficou para trás');
  const p03 = pastaPor(drive, 'P15 - Studio G8', '03 Prévios');
  ok(drive.filhos(p03.id).length === 1, 'em "03 Prévios" fica só o outro prévio');
  const lpn = await montar({}, { drive }).chamar('tk-compras', 'listar', { q: { obra: 'g8', pasta: 'cotacao', tipo: 'orcamento', dados: PN } });
  ok(lpn.d.arquivos.length === 3, 'outra instância lista os 3 na pasta da cotação 40');
  ok(drive.arqs.get(p1.d.id).name === 'P15-COT-040 - ORC - FORNECEDOR A - rev0 - 2026-12-10.pdf' && drive.arqs.get(p1.d.id).appProperties.zr3_cot === '40', 'os arquivos do prévio ganham o nº no nome e na marca → ' + drive.arqs.get(p1.d.id).name);
}

// ---------- reorganizar o Drive do jeito antigo ----------
console.log('\n== reorganizar (Drive no jeito antigo)');
{
  const drive = criarDriveFalso();
  const { chamar } = montar({}, { drive });
  // a árvore antiga, como a função antiga deixava (com as marcas) + coisas postas à mão
  const g8 = drive.criar('Studio G8', drive.raizId, { pasta: true, app: { zr3: 'obra:g8' } });
  const m1 = drive.criar('1 Mapas de cotação', g8.id, { pasta: true, app: { zr3: 'pasta:mapas' } });
  const o2 = drive.criar('2 Orçamentos dos fornecedores', g8.id, { pasta: true, app: { zr3: 'pasta:orcamentos' } });
  const oc3 = drive.criar('3 Ordens de compra', g8.id, { pasta: true, app: { zr3: 'pasta:oc' } });
  const n4 = drive.criar('4 Notas e entregas', g8.id, { pasta: true, app: { zr3: 'pasta:notas' } });
  const aMapa = drive.criar('Cot 25 - Hidrante - Mapa rev 0.pdf', m1.id, { app: { zr3_cot: '25' } });
  const aMapa1 = drive.criar('Cot 25 - Hidrante - Mapa rev 1.pdf', m1.id, { app: { zr3_cot: '25' } });
  const aSolto = drive.criar('Mapa UAU novo.pdf', m1.id);
  const aOrc = drive.criar('Cot 25 - FORNECEDOR A - Orçamento rev 1.pdf', o2.id, { app: { zr3_cot: '25' } });
  const aOrcB = drive.criar('Cot 25 - FORNECEDOR A - Orçamento rev 1 (2).pdf', o2.id);
  const aDesc = drive.criar('planilha de alguém.xlsx', o2.id, { mime: 'application/vnd.ms-excel' });
  const aOc = drive.criar('Cot 25 - OC 4410 - FORNECEDOR A.pdf', oc3.id);
  const aNf = drive.criar('Cot 25 - Nota FORNECEDOR A 20-12-2026.jpg', n4.id, { mime: 'image/jpeg' });
  const du = drive.criar('Dualité', drive.raizId, { pasta: true, app: { zr3: 'obra:dualite' } });
  const duOc = drive.criar('3 Ordens de compra', du.id, { pasta: true, app: { zr3: 'pasta:oc' } });
  const aPv = drive.criar('Cot sem nº - FORNECEDOR B - Orçamento rev 0.pdf', drive.criar('2 Orçamentos dos fornecedores', du.id, { pasta: true, app: { zr3: 'pasta:orcamentos' } }).id);
  const totalArquivos = () => [...drive.arqs.values()].filter(a => a.mimeType !== drive.PASTA && !a.trashed && a.id !== drive.raizId).length;
  const n0 = totalArquivos();
  ok(n0 === 9, 'árvore antiga montada: 9 arquivos');
  // antes de reorganizar: os papéis valem no jeito antigo
  ok((await chamar('tk-eng-g8', 'baixar', { q: { id: aOc.id } })).st === 200 && (await chamar('tk-eng-g8', 'baixar', { q: { id: aOrc.id } })).st === 403, 'jeito antigo: a obra abre a OC, não o orçamento');
  const lAnt = await chamar('tk-gerente', 'listar', { q: { obra: 'g8', pasta: 'orcamentos' } });
  ok(lAnt.st === 200 && lAnt.d.arquivos.length === 3, 'site antigo (pasta = orcamentos): lista a pasta antiga, sem criar');
  // o que o site manda (os arquivos que as cotações conhecem)
  const C25 = { numero: 25, assunto: 'Hidrante PPR', cot: 'c25' };
  const conhecidos = [
    { id: aMapa.id, obra: 'g8', tipo: 'mapa', dados: Object.assign({ rev: 0, data: '2026-12-08' }, C25) },
    { id: aMapa1.id, obra: 'g8', tipo: 'mapa', dados: Object.assign({ rev: 1, data: '2026-12-09T14:00:00Z' }, C25) },
    { id: aOrc.id, obra: 'g8', tipo: 'orcamento', dados: Object.assign({ rev: 1, fornecedor: 'FORNECEDOR A', data: '2026-12-09' }, C25) },
    { id: aOrcB.id, obra: 'g8', tipo: 'orcamento', dados: Object.assign({ rev: 1, fornecedor: 'FORNECEDOR A', data: '2026-12-09' }, C25) },
    { id: aOc.id, obra: 'g8', tipo: 'oc', dados: Object.assign({ oc: '4410', fornecedor: 'FORNECEDOR A' }, C25) },
    { id: aNf.id, obra: 'g8', tipo: 'nota', dados: Object.assign({ fornecedor: 'FORNECEDOR A', data: '2026-12-20' }, C25) },
    { id: aPv.id, obra: 'dualite', tipo: 'orcamento', dados: { cot: 'cprev9', assunto: 'Porcelanato', previoData: '2026-12-01', rev: 0, fornecedor: 'FORNECEDOR B' } },
  ];
  const rodar = async () => {
    const res = [];
    for (const c of conhecidos) res.push(await chamar('tk-dev', 'arrumar', { json: c }));
    const ob = [];
    for (const o of ['g8', 'dualite', 'artus', '']) ob.push((await chamar('tk-dev', 'reorganizar', { json: { obra: o } })).d);
    return { res, ob };
  };
  const v1 = await rodar();
  ok(v1.res.every(r => r.st === 200), 'arrumar: todos os arquivos conhecidos ok');
  ok(v1.res.every(r => r.d.id && conhecidos.some(c => c.id === r.d.id)), 'os ids do Drive não mudam (o que está guardado na cotação continua valendo)');
  const esperado = {
    [aMapa.id]: 'P15 - Studio G8/01 Mapas de cotação/P15-COT-025 - MAPA - rev0 - 2026-12-08.pdf',
    [aMapa1.id]: 'P15 - Studio G8/01 Mapas de cotação/P15-COT-025 - MAPA - rev1 - 2026-12-09.pdf',
    [aOrc.id]: 'P15 - Studio G8/02 Cotações/P15-COT-025 - ORC - FORNECEDOR A - rev1 - 2026-12-09.pdf',
    [aOrcB.id]: 'P15 - Studio G8/02 Cotações/P15-COT-025 - ORC - FORNECEDOR A - rev1 - 2026-12-09 (2).pdf',
    [aOc.id]: 'P15 - Studio G8/02 Cotações/P15-COT-025 - OC-4410 - FORNECEDOR A.pdf',
    [aNf.id]: 'P15 - Studio G8/02 Cotações/P15-COT-025 - NF - FORNECEDOR A - 2026-12-20.jpg',
    [aPv.id]: 'P13 - Dualité/03 Prévios/P13-PREV - ORC - FORNECEDOR B - rev0 - 2026-12-01.pdf',
    [aSolto.id]: 'P15 - Studio G8/01 Mapas de cotação/Mapa UAU novo.pdf',
    [aDesc.id]: 'P15 - Studio G8/2 Orçamentos dos fornecedores/planilha de alguém.xlsx',
  };
  const erradas = Object.entries(esperado).filter(([id, c]) => caminho(drive, id) !== c).map(([id, c]) => caminho(drive, id) + '  (esperado: ' + c + ')');
  ok(!erradas.length, 'cada arquivo no lugar e no nome novos' + (erradas.length ? ':\n   ' + erradas.join('\n   ') : ''));
  ok(totalArquivos() === n0 && !drive.naLixeira().some(a => a.mimeType !== drive.PASTA), 'nenhum arquivo apagado nem na lixeira (9 de 9)');
  const g = v1.ob[0];
  ok(g.achou && g.renomeada && g.pasta === 'P15 - Studio G8' && g.mapasMovidos === 1, 'G8: pasta renomeada para "P15 - Studio G8" e 1 mapa solto levado para "01 Mapas de cotação"');
  ok(g.lixeira.length === 3 && g.lixeira.includes('1 Mapas de cotação') && g.lixeira.includes('3 Ordens de compra') && g.lixeira.includes('4 Notas e entregas'), 'pastas antigas vazias na lixeira: ' + g.lixeira.join(', '));
  ok(g.mantidas.length === 1 && g.mantidas[0].nome === '2 Orçamentos dos fornecedores' && g.mantidas[0].itens === 1 && g.mantidas[0].exemplos[0] === 'planilha de alguém.xlsx',
    'pasta antiga com arquivo desconhecido fica (e a lista diz o que sobrou)');
  ok(drive.arqs.get(o2.id).trashed === false && drive.arqs.get(m1.id).trashed === true, 'a pasta antiga não vazia não vai para a lixeira');
  ok(v1.ob[1].renomeada && v1.ob[1].lixeira.length === 2 && drive.arqs.get(duOc.id).trashed === true, 'Dualité: "P13 - Dualité", as 2 pastas antigas (vazias) na lixeira');
  ok(v1.ob[2].achou === false && v1.ob[3].achou === false && !drive.achar(drive.raizId, 'Artus').length, 'obra sem pasta no Drive: nada é criado');
  ok(['00 Orçamento da obra', '01 Mapas de cotação', '02 Cotações', '03 Prévios'].every(n => drive.achar(g8.id, n).length === 1), 'G8 com as 4 pastas novas (00, 01, 02, 03), uma de cada');
  // de novo: nada muda
  const antes = drive.arvore();
  const v2 = await rodar();
  ok(v2.res.every(r => r.st === 200 && !r.d.movido && !r.d.renomeado), 'rodar de novo: nenhum arquivo muda (idempotente)');
  ok(v2.ob[0].achou && !v2.ob[0].renomeada && v2.ob[0].mapasMovidos === 0 && !v2.ob[0].lixeira.length && v2.ob[0].mantidas.length === 1, 'rodar de novo: a obra também não muda');
  ok(drive.arvore() === antes && totalArquivos() === n0, 'árvore igual depois da 2ª vez');
  // depois de reorganizado, os papéis continuam iguais
  ok((await chamar('tk-eng-g8', 'baixar', { q: { id: aOc.id } })).st === 200 && (await chamar('tk-eng-g8', 'baixar', { q: { id: aNf.id } })).st === 200, 'depois: a obra abre OC e NF');
  ok((await chamar('tk-eng-g8', 'baixar', { q: { id: aOrc.id } })).st === 403 && (await chamar('tk-eng-g8', 'baixar', { q: { id: aMapa.id } })).st === 403, 'depois: a obra não abre orçamento nem mapa');
  ok((await chamar('tk-eng-du', 'baixar', { q: { id: aOc.id } })).st === 403, 'depois: a obra não abre arquivo de outra obra');
  // a obra ganhou código depois: rodar de novo troca os nomes
  const m3 = montar({}, { drive, obras: obrasPadrao().map(o => o.obra_id === 'g8' ? Object.assign(o, { codigo: 'P16' }) : o) });
  const r3 = await m3.chamar('tk-dev', 'arrumar', { json: conhecidos[4] });
  const o3 = await m3.chamar('tk-dev', 'reorganizar', { json: { obra: 'g8' } });
  ok(r3.d.nome === 'P16-COT-025 - OC-4410 - FORNECEDOR A.pdf' && caminho(drive, aOc.id) === 'P16 - Studio G8/02 Cotações/P16-COT-025 - OC-4410 - FORNECEDOR A.pdf' && o3.d.renomeada,
    'código trocado (P15 → P16): o Reorganizar renomeia a pasta da obra e o arquivo → ' + caminho(drive, aOc.id));
  ok((await chamar('tk-dev', 'arrumar', { json: { id: aOc.id, obra: 'g8' } })).st === 400, 'arrumar sem tipo: 400');
  ok((await chamar('tk-dev', 'arrumar', { json: { id: 'NAOEXISTE', obra: 'g8', tipo: 'oc' } })).st === 404, 'arrumar arquivo que sumiu do Drive: 404 (o site conta como "não achado")');
  console.log('\nÁrvore depois de reorganizar:\n' + drive.arvore());
}

// ---------- subpasta antiga da cotação: esvaziada para "02 Cotações" ----------
console.log('\n== sem subpasta por cotação (as antigas são esvaziadas)');
{
  const { drive, chamar } = montar();
  await chamar('tk-compras', 'listar', { q: { obra: 'dualite', pasta: 'cotacao', dados: { numero: 1 } } });   // cria a obra e "02 Cotações"
  await chamar('tk-dev', 'reorganizar', { json: { obra: 'dualite' } });   // e "03 Prévios"
  const p02 = pastaPor(drive, 'P13 - Dualité', '02 Cotações');
  const velha = drive.criar('P13-COT-567 - Eletroduto, Fio, Fita e outros', p02.id, { pasta: true, app: { zr3: 'cot:567' } });
  const v1 = drive.criar('P13-COT-567 - ORC - LUXCENTER - rev0 - 2026-12-14.pdf', velha.id, { app: { zr3_tipo: 'orcamento', zr3_cot: '567' } });
  const v2 = drive.criar('P13-COT-567 - ORC - KRONA - rev0 - 2026-12-14.jpg', velha.id, { mime: 'image/jpeg', app: { zr3_tipo: 'orcamento', zr3_cot: '567' } });
  const ja = drive.criar('P13-COT-567 - ORC - KRONA - rev0 - 2026-12-14.jpg', p02.id, { mime: 'image/jpeg', bytes: 'outra' });
  const outraCot = drive.criar('P13-COT-568 - ORC - SSA - rev0 - 2026-12-14.pdf', p02.id, { app: { zr3_tipo: 'orcamento', zr3_cot: '568' } });
  const solto = drive.criar('Cot-4475-Krona.jpeg', p02.id, { mime: 'image/jpeg' });
  const l = await chamar('tk-compras', 'listar', { q: { obra: 'dualite', pasta: 'cotacao', tipo: 'orcamento', dados: { numero: 567, cot: 'c567', assunto: 'Eletroduto' } } });
  const ids = l.d.arquivos.map(x => x.id);
  ok(l.st === 200 && l.d.pasta.caminho === 'P13 - Dualité / 02 Cotações', 'o "+" mostra "P13 - Dualité / 02 Cotações"');
  ok(drive.arqs.get(velha.id).trashed && drive.arqs.get(v1.id).parents[0] === p02.id && drive.arqs.get(v2.id).parents[0] === p02.id, 'a subpasta antiga foi esvaziada para "02 Cotações" e foi para a lixeira');
  ok(drive.arqs.get(v2.id).name === 'P13-COT-567 - ORC - KRONA - rev0 - 2026-12-14 (2).jpg' && !drive.arqs.get(ja.id).trashed, 'nome repetido ao subir: "(2)", nada é apagado');
  ok(ids.includes(v1.id) && ids.includes(v2.id) && ids.includes(ja.id) && !ids.includes(outraCot.id) && !ids.includes(solto.id), 'lista só os da cotação 567 (pela marca ou pelo nome), não os da 568 nem os soltos');
  const ls = await chamar('tk-compras', 'listar', { q: { obra: 'dualite', pasta: 'soltos' } });
  ok(ls.d.arquivos.length === 1 && ls.d.arquivos[0].id === solto.id, 'soltos: só o que está fora do padrão');
  // Reorganizar: esvazia todas as subpastas de cotação/prévio; pasta de outra coisa fica
  const p03 = pastaPor(drive, 'P13 - Dualité', '03 Prévios');
  const s26 = drive.criar('P13-COT-026 - Areia', p02.id, { pasta: true });
  const a26 = drive.criar('P13-COT-026 - OC-1 - X.pdf', s26.id);
  const sPv = drive.criar('P13-PREV - 2026-12-01 - Piso', p03.id, { pasta: true, app: { zr3: 'prev:cpv' } });
  const aPv = drive.criar('P13-PREV - ORC - Y - rev0 - 2026-12-01.pdf', sPv.id);
  const fotos = drive.criar('Fotos da obra', p02.id, { pasta: true });
  drive.criar('foto.jpg', fotos.id, { mime: 'image/jpeg' });
  const r = await chamar('tk-dev', 'reorganizar', { json: { obra: 'dualite' } });
  ok(r.st === 200 && r.d.subpastas === 2 && r.d.arquivosSubiram === 2, 'Reorganizar: 2 subpastas esvaziadas, 2 arquivos subiram (' + JSON.stringify([r.d.subpastas, r.d.arquivosSubiram]) + ')');
  ok(drive.arqs.get(a26.id).parents[0] === p02.id && drive.arqs.get(aPv.id).parents[0] === p03.id && drive.arqs.get(s26.id).trashed && drive.arqs.get(sPv.id).trashed, 'cotação → "02 Cotações", prévio → "03 Prévios"');
  ok(!drive.arqs.get(fotos.id).trashed && drive.filhos(fotos.id).length === 1, 'pasta que não é de cotação ("Fotos da obra") fica como está');
  ok(!drive.naLixeira().some(x => x.mimeType !== drive.PASTA), 'nenhum arquivo foi para a lixeira, só as pastas vazias');
}

// ---------- planilhas: orçamento da obra e histórico do UAU ----------
console.log('\n== planilhas (orçamento da obra .xlsm e histórico do UAU .xlsx)');
{
  ok(nomePlanilha('orcobra', { codigo: 'P15', rev: 2, data: D }, '.xlsm') === 'P15 - ORCAMENTO - rev2 - 2026-12-10.xlsm' && nomePlanilha('orcobra', { rev: 1, data: D }, '.xlsx') === 'ORCAMENTO - rev1 - 2026-12-10.xlsx',
    'nome do orçamento: "P15 - ORCAMENTO - rev2 - 2026-12-10.xlsm" (sem código: "ORCAMENTO - …")');
  ok(nomePlanilha('historico', { data: D }, '.xlsx') === 'HISTORICO UAU - 2026-12-10.xlsx', 'nome do histórico: "HISTORICO UAU - 2026-12-10.xlsx"');
  ok(extensaoPlanilha('Orc G8 R2.XLSM', '') === '.xlsm' && extensaoPlanilha('x', 'text/csv') === '.csv' && extensaoPlanilha('a.pdf', 'application/pdf') === '', 'extensão de planilha: mantém a original');
  const { drive, chamar } = montar();
  // planilha de mentira (só bytes; a função não abre a planilha)
  const xls = n => new TextEncoder().encode('PK\u0003\u0004 planilha de teste ' + n);
  const XM = 'application/vnd.ms-excel.sheet.macroEnabled.12', XX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const o1 = await chamar('tk-compras', 'enviar', { q: { obra: 'g8', tipo: 'orcobra', dados: { nomeOriginal: 'Orcamento G8 R2.xlsm' } }, corpo: xls(1), tipo: XM });
  ok(o1.st === 200 && caminho(drive, o1.d.id) === 'P15 - Studio G8/00 Orçamento da obra/P15 - ORCAMENTO - rev1 - 2026-12-10.xlsm' && o1.d.mime === XM, 'orçamento do computador → ' + caminho(drive, o1.d.id));
  const o2 = await chamar('tk-dev', 'enviar', { q: { obra: 'g8', tipo: 'orcobra', dados: { nomeOriginal: 'Orcamento G8 R3.xlsm' } }, corpo: xls(2), tipo: 'application/octet-stream' });
  ok(o2.st === 200 && o2.d.nome === 'P15 - ORCAMENTO - rev2 - 2026-12-10.xlsm' && o2.d.mime === XM, 'de novo: rev = anterior + 1 → ' + o2.d.nome);
  const o3 = await chamar('tk-compras', 'enviar', { q: { obra: 'artus', tipo: 'orcobra', dados: { nomeOriginal: 'artus.xlsx' } }, corpo: xls(3), tipo: XX });
  ok(caminho(drive, o3.d.id) === 'Artus/00 Orçamento da obra/ORCAMENTO - rev1 - 2026-12-10.xlsx', 'obra sem código → ' + caminho(drive, o3.d.id));
  const l = await chamar('tk-diretoria', 'listar', { q: { obra: 'g8', pasta: 'orcobra' } });
  ok(l.st === 200 && l.d.arquivos.length === 2 && l.d.arquivos[0].id === o2.d.id && l.d.pasta.caminho === 'P15 - Studio G8 / 00 Orçamento da obra', '"Escolher do Drive": lista a pasta da obra, mais novo primeiro');
  const b = await chamar('tk-compras', 'baixar', { q: { id: o1.d.id } });
  ok(b.st === 200 && new TextDecoder().decode(b.d) === 'PK\u0003\u0004 planilha de teste 1' && b.h.get('content-type') === XM, 'baixar a planilha: os mesmos bytes');
  const h1 = await chamar('tk-compras', 'enviar', { q: { obra: '', tipo: 'historico', dados: { nomeOriginal: 'Feedback de compras.xlsx' } }, corpo: xls(4), tipo: XX });
  const h2 = await chamar('tk-compras', 'enviar', { q: { obra: '', tipo: 'historico', dados: { nomeOriginal: 'Feedback de compras.xlsx' } }, corpo: xls(5), tipo: XX });
  ok(caminho(drive, h1.d.id) === '00 Base/Histórico UAU/HISTORICO UAU - 2026-12-10.xlsx' && h2.d.nome === 'HISTORICO UAU - 2026-12-10 (2).xlsx', 'histórico → "00 Base/Histórico UAU", uma versão por importação');
  const lh = await chamar('tk-dev', 'listar', { q: { obra: '', pasta: 'historico' } });
  ok(lh.st === 200 && lh.d.arquivos.length === 2 && lh.d.pasta.caminho === '00 Base / Histórico UAU', 'listar o histórico');
  ok(drive.achar(drive.raizId, '00 Base').length === 1, 'pasta "00 Base" criada uma vez só');
  // papéis: só quem importa (compras, diretoria, dev)
  for (const tk of ['tk-gerente', 'tk-eng-g8', 'tk-almox', 'tk-sem']) {
    const s = [(await chamar(tk, 'listar', { q: { obra: 'g8', pasta: 'orcobra' } })).st, (await chamar(tk, 'listar', { q: { obra: '', pasta: 'historico' } })).st,
      (await chamar(tk, 'baixar', { q: { id: o1.d.id } })).st, (await chamar(tk, 'baixar', { q: { id: h1.d.id } })).st,
      (await chamar(tk, 'enviar', { q: { obra: 'g8', tipo: 'orcobra', dados: { nomeOriginal: 'x.xlsm' } }, corpo: xls(9), tipo: XM })).st,
      (await chamar(tk, 'enviar', { q: { obra: '', tipo: 'historico', dados: { nomeOriginal: 'x.xlsx' } }, corpo: xls(9), tipo: XX })).st];
    ok(s.every(x => x === 403), tk + ': não lista, não baixa e não grava planilha (' + s.join(',') + ')');
  }
  ok((await chamar('tk-compras', 'enviar', { q: { obra: 'g8', tipo: 'orcobra', dados: { nomeOriginal: 'x.pdf' } }, corpo: pdf('x') })).st === 415, 'PDF como orçamento da obra: recusado');
  ok((await chamar('tk-compras', 'enviar', { q: { obra: '', tipo: 'orcobra', dados: { nomeOriginal: 'x.xlsm' } }, corpo: xls(9), tipo: XM })).st === 400, 'orçamento sem obra: 400');
  // arquivo grande (7 MB): vai pelo envio "resumable" e volta inteiro
  const grande = new Uint8Array(7 * 1024 * 1024); for (let i = 0; i < grande.length; i += 4096) grande[i] = i % 251;
  const g7 = await chamar('tk-compras', 'enviar', { q: { obra: 'g8', tipo: 'orcobra', dados: { nomeOriginal: 'grande.xlsm' } }, corpo: grande, tipo: XM });
  const bg = await chamar('tk-compras', 'baixar', { q: { id: g7.d.id } });
  ok(g7.st === 200 && g7.d.tam === grande.length && bg.d.length === grande.length && bg.d[4096 * 7] === grande[4096 * 7], 'planilha de 7 MB: grava (resumable) e baixa inteira');
  ok(drive.chamadas.some(c => /uploadType=resumable/.test(c)), 'o envio usa uploadType=resumable');
}

console.log(`\n${total - falhas} de ${total} testes ok` + (falhas ? ` — ${falhas} FALHARAM` : ''));
process.exit(falhas ? 1 : 0);
