// Testes da função entrar-cheki (supabase/functions/entrar-cheki/index.ts) sem internet:
// Cheki e Supabase de mentira (entrar-cheki-fake.mjs). Rode com Node 22.6+ (lê .ts direto):
//   node supabase/testes/entrar-cheki-teste.mjs
import { criarApp, decidir, validoAte, MSG } from '../functions/entrar-cheki/index.ts';
import { criarChekiFalso, criarSupabaseFalso, fetchJunto } from './entrar-cheki-fake.mjs';

let falhas = 0, total = 0;
const ok = (c, msg) => { total++; console.log((c ? 'OK    ' : 'FALHOU ') + msg); if (!c) falhas++; };

const CHEKI = 'https://cheki.teste/api', SB = 'https://sb.teste', CHAVE = 'sb_secret_teste';
const ZR3 = '11111111-1111-4111-8111-111111111111';
const E1 = 'aaaaaaaa-0000-4000-8000-000000000001', E2 = 'aaaaaaaa-0000-4000-8000-000000000002', E3 = 'aaaaaaaa-0000-4000-8000-000000000003';
const SENHA = 'Senha-Muito-Secreta-123';
const ADMIN = ['settings:manage', 'checklists:manage', 'tickets:manage'];
const pessoasCheki = () => ({
  'dir@exemplo.com':      { senha: SENHA, id: 'c-dir', nome: 'Diretor Teste', tenant: ZR3, perms: ADMIN.concat('directorate:member'), cargos: ['DIRETORIA'], grupo: 'DIRECTORATE', obras: [{ id: E1, name: 'Obra 1' }] },
  'compras@exemplo.com':  { senha: SENHA, id: 'c-com', nome: 'Compradora Teste', tenant: ZR3, perms: ['checklists:manage'], cargos: ['INTERNOS'], setor: 'Compras', grupo: 'INTERNAL' },
  'eng@exemplo.com':      { senha: SENHA, id: 'c-eng', nome: 'Engenheira Teste', tenant: ZR3, perms: ['tickets:manage'], cargos: ['EXTERNOS'], setor: 'Engenharia', grupo: 'EXTERNAL', obras: [{ id: E1, name: 'Obra 1' }] },
  'eng2@exemplo.com':     { senha: SENHA, id: 'c-eng2', nome: 'Eng Duas', tenant: ZR3, perms: ['tickets:manage'], cargos: ['EXTERNOS'], grupo: 'EXTERNAL', obras: [{ id: E1, name: 'Obra 1' }, { id: E2, name: 'Obra 2' }] },
  'eng3@exemplo.com':     { senha: SENHA, id: 'c-eng3', nome: 'Eng Tres', tenant: ZR3, perms: ['tickets:manage'], cargos: ['EXTERNOS'], grupo: 'EXTERNAL', obras: [{ id: E3, name: 'Obra 3' }, { id: E2, name: 'Obra 2 (parada)', active: false }] },
  'gerente@exemplo.com':  { senha: SENHA, id: 'c-ger', nome: 'Gerente Teste', tenant: ZR3, perms: ['checklists:manage'], cargos: ['INTERNOS'], setor: 'Óbras', grupo: 'INTERNAL' },
  'vendas@exemplo.com':   { senha: SENHA, id: 'c-ven', nome: 'Vendedor Teste', tenant: ZR3, perms: ['sales:manage'], cargos: ['INTERNOS'], setor: 'Vendas', grupo: 'INTERNAL' },
  'parado@exemplo.com':   { senha: SENHA, id: 'c-par', nome: 'Parado', tenant: ZR3, perms: [], cargos: ['INTERNOS'], status: 'SUSPENDED' },
  'outra@exemplo.com':    { senha: SENHA, id: 'c-out', nome: 'De Outra Empresa', tenant: '22222222-2222-4222-8222-222222222222', perms: ADMIN, cargos: ['DIRETORIA'], grupo: 'DIRECTORATE' },
  'leitor@exemplo.com':   { senha: 'Leitor-Senha-999', id: 'c-lei', nome: 'Leitor', tenant: ZR3, perms: ['settings:manage'], cargos: ['ADMINISTRADORES'], grupo: 'ADMIN' },
  'dev@exemplo.com':      { senha: SENHA, id: 'c-dev', nome: 'Dev Teste', tenant: ZR3, perms: ADMIN, cargos: ['ADMINISTRADORES'], grupo: 'ADMIN' },
  'antiga@exemplo.com':   { senha: SENHA, id: 'c-ant', nome: 'Antiga Teste', tenant: ZR3, perms: ['tickets:manage'], cargos: ['EXTERNOS'], setor: 'Compras', grupo: 'EXTERNAL' },
  'bloq@exemplo.com':     { senha: SENHA, id: 'c-blq', nome: 'Bloqueado', tenant: ZR3, perms: ADMIN.concat('directorate:member'), cargos: ['DIRETORIA'], grupo: 'DIRECTORATE' },
  'saiu@exemplo.com':     { senha: SENHA, id: 'c-sai', nome: 'Mudou de Setor', tenant: ZR3, perms: [], cargos: ['INTERNOS'], setor: 'Vendas', grupo: 'INTERNAL' },
});
const REGRAS = [
  { id: 1, tipo: 'cargo', valor: 'DIRETORIA', papel: 'diretoria', prioridade: 10 },
  { id: 2, tipo: 'setor', valor: 'Compras', papel: 'compras', prioridade: 20 },
  { id: 3, tipo: 'cargo', valor: 'EXTERNOS', papel: 'obra', prioridade: 100 },
  { id: 4, tipo: 'setor', valor: 'obras', papel: 'gerente_obras', prioridade: 50 },
  { id: 5, tipo: 'cargo', valor: 'ADMINISTRADORES', papel: 'gerente_obras', prioridade: 100, ativo: false },
];
const OBRAS = [{ obra_id: 'g8', ativa: true, cheki_enterprise_id: E1 }, { obra_id: 'dualite', ativa: true, cheki_enterprise_id: E2.toUpperCase() }];
const U_DEV = '00000000-0000-4000-8000-0000000000d0', U_ANT = '00000000-0000-4000-8000-0000000000a1',
  U_BLQ = '00000000-0000-4000-8000-0000000000b1', U_SAI = '00000000-0000-4000-8000-0000000000c1';
const AGORA = Date.parse('2026-12-10T15:00:00Z');

function montar(env = {}, extraCheki = {}) {
  const cheki = criarChekiFalso(Object.assign({ base: CHEKI, pessoas: pessoasCheki() }, extraCheki));
  const sb = criarSupabaseFalso({
    base: SB, chave: CHAVE, regras: REGRAS, obras: OBRAS,
    usuarios: [{ id: U_DEV, email: 'dev@exemplo.com' }, { id: U_ANT, email: 'antiga@zr3.local' },
      { id: U_BLQ, email: 'bloq@zr3.local' }, { id: U_SAI, email: 'saiu@exemplo.com' }],
    equipe: [
      { user_id: U_DEV, nome: 'Dev', papel: 'dev' },                                                     // login de e-mail, ainda sem Cheki
      { user_id: U_ANT, usuario: 'antiga', nome: 'Antiga', cargo: 'Almoxarife', papel: 'obra', obra_id: 'dualite', cheki_email: 'antiga@exemplo.com', cheki_fixo: true },
      { user_id: U_BLQ, usuario: 'bloq', nome: 'Bloq', papel: 'diretoria', cheki_email: 'bloq@exemplo.com', bloqueado: true },
      { user_id: U_SAI, nome: 'Saiu', papel: 'compras', cheki_email: 'saiu@exemplo.com', cheki_fixo: false, valido_ate: '2026-12-11T03:00:00Z' },
    ],
  });
  const linhas = [];
  const E = Object.assign({ SUPABASE_URL: SB, SUPABASE_SERVICE_ROLE_KEY: CHAVE, CHEKI_URL: CHEKI, CHEKI_TENANT_ID: ZR3 }, env);
  const app = criarApp({ env: k => E[k], fetch: fetchJunto(cheki, CHEKI, sb, SB), agora: () => AGORA, log: l => linhas.push(l) });
  const respostas = [];
  const chamar = async (corpo, { origem = 'https://projetoszr3.github.io', metodo = 'POST', ip = '200.0.0.1' } = {}) => {
    const h = { 'content-type': 'application/json', 'x-forwarded-for': ip + ', 10.0.0.1' };
    if (origem) h.origin = origem;
    const r = await app(new Request('https://fn.teste/functions/v1/entrar-cheki', { method: metodo, headers: h,
      body: metodo === 'POST' ? (typeof corpo === 'string' ? corpo : JSON.stringify(corpo)) : undefined }));
    const t = await r.text();
    respostas.push(t + JSON.stringify([...r.headers]));
    let d = null; try { d = JSON.parse(t); } catch (_) { /* sem corpo */ }
    return { st: r.status, d, h: r.headers };
  };
  const entrar = (email, senha = SENHA, o) => chamar({ email, senha }, o);
  return { cheki, sb, app, chamar, entrar, linhas, respostas };
}
const linha = (sb, uid) => sb.st.equipe.find(e => e.user_id === uid);
const uidDe = (sb, email) => (sb.st.usuarios.find(u => u.email === email) || {}).id;

/* ---------- 1) decisão pura ---------- */
{
  const ch = (o) => Object.assign({ permissoes: [], cargos: [], setor: null, grupo: null, obras: [] }, o);
  let d = decidir(ch({ cargos: ['DIRETORIA'], setor: 'Compras' }), REGRAS, OBRAS, null);
  ok(d.ok && d.papel === 'diretoria' && d.regra_id === 1, 'decidir: menor prioridade vence (diretoria antes de compras)');
  d = decidir(ch({ cargos: ['X'], setor: 'Compras' }), [{ id: 9, tipo: 'setor', valor: 'compras', papel: 'compras' }, { id: 8, tipo: 'cargo', valor: 'x', papel: 'diretoria' }], OBRAS, null);
  ok(d.ok && d.papel === 'diretoria', 'decidir: empate de prioridade → papel mais forte (diretoria)');
  d = decidir(ch({ permissoes: ['directorate:member'] }), [{ id: 1, tipo: 'permissao', valor: 'directorate:member', papel: 'diretoria' }], OBRAS, null);
  ok(d.ok && d.papel === 'diretoria', 'decidir: regra por permissão');
  d = decidir(ch({ grupo: 'EXTERNAL' }), [{ id: 1, tipo: 'grupo', valor: 'external', papel: 'obra', todas_obras: true }], OBRAS, null);
  ok(d.ok && d.papel === 'obra' && d.obra_id === null, 'decidir: regra por grupo com "todas as obras"');
  d = decidir(ch({ setor: 'ÓBRAS ' }), REGRAS, OBRAS, null);
  ok(d.ok && d.papel === 'gerente_obras', 'decidir: sem acento e sem diferença de maiúscula');
  d = decidir(ch({ cargos: ['ADMINISTRADORES'] }), REGRAS.filter(r => r.ativo !== false), OBRAS, null);
  ok(!d.ok && d.motivo === 'sem_regra', 'decidir: sem regra → não entra');
  d = decidir(ch({ cargos: ['EXTERNOS'], obras: null }), REGRAS, OBRAS, null);
  ok(!d.ok && d.motivo === 'obra_desconhecida', 'decidir: papel obra e o Cheki não mostrou as obras → não entra');
  d = decidir(ch({ cargos: ['EXTERNOS'], obras: [{ id: E2.toLowerCase() }] }), REGRAS, OBRAS, null);
  ok(d.ok && d.obra_id === 'dualite', 'decidir: obra pelo id do Cheki (maiúscula/minúscula tanto faz)');
  d = decidir(ch({ cargos: ['EXTERNOS'], obras: [{ id: E1, active: false }] }), REGRAS, OBRAS, null);
  ok(!d.ok && d.motivo === 'sem_obra', 'decidir: obra desativada no Cheki não conta');
  d = decidir(ch({ cargos: ['EXTERNOS'], obras: [{ id: E1 }] }), REGRAS, [{ obra_id: 'g8', ativa: false, cheki_enterprise_id: E1 }], null);
  ok(!d.ok && d.motivo === 'sem_obra', 'decidir: obra desativada no Cotações não conta');
  d = decidir(ch({ email: 'eng2@exemplo.com', cargos: ['EXTERNOS'], obras: [{ id: E1 }, { id: E2 }] }),
    REGRAS.concat({ id: 7, tipo: 'email', valor: 'ENG2@exemplo.com', papel: 'obra', obra_id: 'dualite', prioridade: 1 }), OBRAS, null);
  ok(d.ok && d.papel === 'obra' && d.obra_id === 'dualite' && d.regra_id === 7, 'decidir: regra por e-mail com obra escolhida resolve "duas obras"');
  d = decidir(ch({ email: 'outro@exemplo.com', cargos: ['X'] }), [{ id: 7, tipo: 'email', valor: 'eng2@exemplo.com', papel: 'compras' }], OBRAS, null);
  ok(!d.ok, 'decidir: regra por e-mail não serve para outra pessoa');
  d = decidir(ch({ cargos: ['DIRETORIA'] }), [{ id: 1, tipo: 'cargo', valor: 'DIRETORIA', papel: 'dev' }], OBRAS, null);
  ok(!d.ok, 'decidir: regra nunca dá o papel dev');
  const pes = { user_id: 'u', auth_email: 'x@zr3.local', tem_linha: true, ligado: true, papel: 'obra', obra_id: 'g8', cheki_fixo: true, bloqueado: false };
  d = decidir(ch({ cargos: ['DIRETORIA'] }), REGRAS, OBRAS, pes);
  ok(d.ok && d.motivo === 'fixo' && d.papel === 'obra' && d.obra_id === 'g8', 'decidir: papel fixo da pessoa vence a regra');
  d = decidir(ch({ cargos: ['DIRETORIA'] }), REGRAS, OBRAS, Object.assign({}, pes, { cheki_fixo: false }));
  ok(d.ok && d.motivo === 'regra' && d.papel === 'diretoria', 'decidir: ligado sem fixo → a regra decide');
  d = decidir(ch({ cargos: ['DIRETORIA'] }), REGRAS, OBRAS, Object.assign({}, pes, { bloqueado: true }));
  ok(!d.ok && d.motivo === 'bloqueado', 'decidir: bloqueado não entra nem com regra');
  d = decidir(ch({}), REGRAS, OBRAS, Object.assign({}, pes, { ligado: false, cheki_fixo: false, papel: 'dev', obra_id: null }));
  ok(d.ok && d.papel === 'dev' && d.motivo === 'fixo', 'decidir: linha antiga (sem Cheki) com o mesmo e-mail fica com o papel dela');
  d = decidir(ch({}), REGRAS, OBRAS, Object.assign({}, pes, { tem_linha: false, ligado: false, papel: null }));
  ok(!d.ok && d.motivo === 'sem_regra', 'decidir: login sem linha na equipe não ganha nada sem regra');
}
ok(validoAte(Date.parse('2026-12-10T15:00:00Z')) === '2026-12-11T03:00:00.000Z', 'validade: até a meia-noite de Brasília');
ok(validoAte(Date.parse('2026-12-11T02:30:00Z')) === '2026-12-11T03:00:00.000Z', 'validade: 23h30 de Brasília → meia-noite do mesmo dia');
ok(validoAte(Date.parse('2026-12-11T03:30:00Z')) === '2026-12-12T03:00:00.000Z', 'validade: 00h30 de Brasília → meia-noite seguinte');
ok(validoAte(Date.parse('2026-12-31T20:00:00Z')) === '2027-01-01T03:00:00.000Z', 'validade: virada do ano');
ok(validoAte(AGORA, 8) === '2026-12-10T23:00:00.000Z', 'validade: CHEKI_VALIDADE_HORAS');

/* ---------- 2) CORS e pedido ---------- */
{
  const T = montar();
  let r = await T.chamar(null, { metodo: 'OPTIONS' });
  ok(r.st === 204 && r.h.get('access-control-allow-origin') === 'https://projetoszr3.github.io', 'CORS: site liberado no OPTIONS');
  r = await T.chamar(null, { metodo: 'OPTIONS', origem: 'http://127.0.0.1:8891' });
  ok(r.st === 204 && r.h.get('access-control-allow-origin') === 'http://127.0.0.1:8891', 'CORS: http://127.0.0.1:porta liberado (testes)');
  r = await T.entrar('dir@exemplo.com', SENHA, { origem: 'https://golpe.exemplo' });
  ok(r.st === 403 && !r.h.get('access-control-allow-origin') && r.d.erro === MSG.origem, 'CORS: outro site recusado, sem allow-origin');
  r = await T.entrar('dir@exemplo.com', SENHA, { origem: 'http://localhost:8890' });
  ok(r.st === 403, 'CORS: localhost não está na lista (só 127.0.0.1)');
  r = await T.entrar('dir@exemplo.com', SENHA, { origem: null });
  ok(r.st === 403, 'CORS: sem Origin (fora do navegador) recusado');
  ok(T.cheki.pedidos.length === 0, 'CORS: nada recusado chegou ao Cheki');
  r = await T.chamar(null, { metodo: 'GET' });
  ok(r.st === 405, 'GET recusado');
  r = await T.chamar('isto não é json');
  ok(r.st === 400 && r.d.erro === MSG.campos, 'corpo inválido → 400');
  r = await T.chamar({ email: 'sem-arroba', senha: 'x' });
  ok(r.st === 400, 'e-mail inválido → 400');
  r = await T.chamar({ email: 'a@b.com', senha: 'x'.repeat(5000) });
  ok(r.st === 400, 'corpo grande demais → 400');
  const T2 = montar({ ENTRAR_ORIGENS: 'https://outro-site.exemplo' });
  r = await T2.entrar('dir@exemplo.com', SENHA, { origem: 'https://outro-site.exemplo' });
  ok(r.st === 200, 'ENTRAR_ORIGENS acrescenta endereço');
}

/* ---------- 3) senha errada, freio ---------- */
{
  const T = montar();
  let r = await T.entrar('dir@exemplo.com', 'errada');
  ok(r.st === 401 && r.d.erro === MSG.senha, 'senha errada → "E-mail ou senha incorretos."');
  r = await T.entrar('naoexiste@exemplo.com', 'errada');
  ok(r.st === 401 && r.d.erro === MSG.senha, 'e-mail que não existe no Cheki → a mesma mensagem');
  for (let i = 0; i < 4; i++) await T.entrar('dir@exemplo.com', 'errada' + i);
  const antes = T.cheki.pedidos.length;
  r = await T.entrar('dir@exemplo.com', SENHA);
  ok(r.st === 429 && r.d.erro === MSG.freio, 'freio: 5 erros no mesmo e-mail → espera 15 min (até com a senha certa)');
  ok(T.cheki.pedidos.length === antes, 'freio: travado nem chama o Cheki');
  r = await T.entrar('compras@exemplo.com', SENHA);
  ok(r.st === 200, 'freio: outro e-mail do mesmo IP ainda entra');
  const T3 = montar();
  for (let i = 0; i < 20; i++) await T3.entrar(`x${i}@exemplo.com`, 'errada');
  r = await T3.entrar('compras@exemplo.com', SENHA);
  ok(r.st === 429, 'freio: 20 erros do mesmo IP → trava o IP');
  r = await T3.entrar('compras@exemplo.com', SENHA, { ip: '200.0.0.2' });
  ok(r.st === 200, 'freio: outro IP entra');
  ok(T3.sb.st.tentativas.every(c => /^[ei]:[0-9a-f]{64}$/.test(c)), 'freio: guarda só o hash do e-mail e do IP');
}

/* ---------- 4) entradas que liberam ---------- */
{
  const T = montar();
  let r = await T.entrar('DIR@Exemplo.com ', SENHA);
  const uDir = uidDe(T.sb, 'dir@exemplo.com');
  ok(r.st === 200 && r.d.access_token === 'sb-at-' + uDir && r.d.refresh_token && r.d.valido_ate === '2026-12-11T03:00:00.000Z',
    'diretoria entra: sessão do Supabase e validade até a meia-noite');
  const l = linha(T.sb, uDir);
  ok(l && l.papel === 'diretoria' && l.obra_id == null && l.cheki_email === 'dir@exemplo.com' && l.nome === 'Diretor Teste', 'diretoria: linha da equipe gravada pelo Cheki');
  ok(T.cheki.sessoes.size === 0, 'sai do Cheki no fim (logout com o cookie de refresh)');
  ok(T.cheki.pedidos.some(p => p.caminho === '/v1/internal/auth/logout' && /refresh_token=cheki-rt-/.test(p.cookie || '')), 'logout do Cheki mandou o cookie de refresh');
  ok(!JSON.stringify(r.d).includes('cheki-at-'), 'a resposta não leva o token do Cheki');
  ok(T.cheki.pedidos.filter(p => p.auth).every(p => p.url.startsWith('https://')), 'Cheki só por HTTPS');
  ok(T.cheki.pedidos.some(p => p.caminho === '/v1/internal/users/c-dir/enterprises' && /^Bearer cheki-at-/.test(p.auth || '')),
    'quem tem settings:manage: lê as próprias obras com o próprio token');
  r = await T.entrar('dir@exemplo.com', SENHA);
  ok(r.st === 200 && T.sb.st.usuarios.filter(u => u.email === 'dir@exemplo.com').length === 1, 'segunda entrada usa o mesmo login do Supabase');
  ok(T.sb.st.acessos.get('dir@exemplo.com').resultado === 'liberado', 'lista do dev: liberado');

  r = await T.entrar('compras@exemplo.com', SENHA);
  ok(r.st === 200 && linha(T.sb, uidDe(T.sb, 'compras@exemplo.com')).papel === 'compras', 'compras pelo setor do Cheki');
  ok(linha(T.sb, uidDe(T.sb, 'compras@exemplo.com')).cargo === 'Compras', 'cargo da linha nova = setor do Cheki');
  r = await T.entrar('gerente@exemplo.com', SENHA);
  ok(r.st === 200 && linha(T.sb, uidDe(T.sb, 'gerente@exemplo.com')).papel === 'gerente_obras', 'gerente de obras pelo setor ("Óbras" = "obras")');
  ok(!T.cheki.pedidos.some(p => /enterprises$/.test(p.caminho) && /c-com|c-ger/.test(p.caminho)), 'sem settings:manage nem conta de leitura: não pede as obras ao Cheki');

  // dev: login de e-mail que já existia (mesmo e-mail no Cheki) → mesma conta, papel continua dev
  r = await T.entrar('dev@exemplo.com', SENHA);
  ok(r.st === 200 && r.d.access_token === 'sb-at-' + U_DEV, 'conta que já existia com o mesmo e-mail: mesma conta');
  const ld = linha(T.sb, U_DEV);
  ok(ld.papel === 'dev' && ld.cheki_fixo === true && ld.cheki_email === 'dev@exemplo.com', 'papel dev continua e fica fixo (regra ADMINISTRADORES nem é olhada)');
  ok(T.sb.st.usuarios.filter(u => u.email === 'dev@exemplo.com').length === 1, 'não cria login repetido');

  // login antigo usuario@zr3.local ligado pelo dev ao e-mail do Cheki
  r = await T.entrar('antiga@exemplo.com', SENHA);
  ok(r.st === 200 && r.d.access_token === 'sb-at-' + U_ANT, 'ligado ao login antigo: entra na MESMA conta (antiga@zr3.local)');
  const la = linha(T.sb, U_ANT);
  ok(la.papel === 'obra' && la.obra_id === 'dualite', 'fixo: papel e obra escolhidos pelo dev continuam (o setor Compras do Cheki não muda)');
  ok(!T.sb.st.usuarios.some(u => u.email === 'antiga@exemplo.com'), 'ligado: não cria login novo com o e-mail do Cheki');
}

/* ---------- 5) obra pela obra do Cheki ---------- */
{
  const T = montar();
  let r = await T.entrar('eng@exemplo.com', SENHA);
  ok(r.st === 403 && r.d.erro === MSG.semAcesso, 'obra sem conta de leitura: o Cheki não mostra as obras → não entra');
  ok(T.sb.st.acessos.get('eng@exemplo.com').motivo === 'obra_desconhecida', 'lista do dev: motivo obra_desconhecida');
  ok(!T.sb.st.usuarios.some(u => u.email === 'eng@exemplo.com'), 'negado: nenhum login do Supabase criado');

  const L = montar({ CHEKI_LEITOR_EMAIL: 'leitor@exemplo.com', CHEKI_LEITOR_SENHA: 'Leitor-Senha-999' });
  r = await L.entrar('eng@exemplo.com', SENHA);
  const ue = uidDe(L.sb, 'eng@exemplo.com');
  ok(r.st === 200 && linha(L.sb, ue).papel === 'obra' && linha(L.sb, ue).obra_id === 'g8', 'com a conta de leitura: obra g8 pela obra do Cheki');
  ok(L.cheki.sessoes.size === 0, 'sai do Cheki das duas contas (pessoa e leitura)');
  r = await L.entrar('eng2@exemplo.com', SENHA);
  ok(r.st === 403 && L.sb.st.acessos.get('eng2@exemplo.com').motivo === 'varias_obras', 'duas obras ligadas → não entra (motivo varias_obras)');
  r = await L.entrar('eng3@exemplo.com', SENHA);
  ok(r.st === 403 && L.sb.st.acessos.get('eng3@exemplo.com').motivo === 'sem_obra', 'obra do Cheki sem ligação no Cotações → não entra (sem_obra)');
  const Lx = montar({ CHEKI_LEITOR_EMAIL: 'leitor@exemplo.com', CHEKI_LEITOR_SENHA: 'errada' });
  r = await Lx.entrar('eng@exemplo.com', SENHA);
  ok(r.st === 403 && Lx.linhas.some(x => /conta de leitura/.test(x)), 'conta de leitura com senha errada: avisa no log e não entra');
}

/* ---------- 6) quem não entra ---------- */
{
  const T = montar();
  let r = await T.entrar('vendas@exemplo.com', SENHA);
  ok(r.st === 403 && r.d.erro === 'Seu acesso ao Cotações ainda não foi liberado. Fale com o Pedro.', 'sem regra → "Seu acesso ao Cotações ainda não foi liberado. Fale com o Pedro."');
  ok(!r.d.access_token && !T.sb.st.usuarios.some(u => u.email === 'vendas@exemplo.com'), 'sem regra: sem sessão e sem login no Supabase (nem para olhar)');
  ok(T.sb.st.acessos.get('vendas@exemplo.com').resultado === 'negado' && T.sb.st.acessos.get('vendas@exemplo.com').motivo === 'sem_regra', 'lista do dev: negado, sem_regra, com cargo e setor');
  ok(T.cheki.sessoes.size === 0, 'negado: também sai do Cheki');
  r = await T.entrar('parado@exemplo.com', SENHA);
  ok(r.st === 403 && r.d.erro === MSG.semAcesso, 'desativado no Cheki → mesma mensagem de sem acesso');
  r = await T.entrar('outra@exemplo.com', SENHA);
  ok(r.st === 403 && T.sb.st.acessos.get('outra@exemplo.com').motivo === 'outra_empresa', 'outra empresa no Cheki (CHEKI_TENANT_ID) → não entra');
  r = await T.entrar('bloq@exemplo.com', SENHA);
  ok(r.st === 403 && T.sb.st.acessos.get('bloq@exemplo.com').motivo === 'bloqueado', 'bloqueado pelo Pedro → não entra');
  r = await T.entrar('saiu@exemplo.com', SENHA);
  ok(r.st === 403 && linha(T.sb, U_SAI).valido_ate === 'agora', 'ligado sem fixo que perdeu a regra → não entra e o acesso vence na hora');
  const D = montar({ CHEKI_DOMINIOS: 'zr3.com.br' });
  r = await D.entrar('dir@exemplo.com', SENHA);
  ok(r.st === 403 && D.cheki.pedidos.length === 0, 'CHEKI_DOMINIOS: e-mail de outro domínio nem vai ao Cheki');
}

/* ---------- 7) Cheki fora, lento, endereço inseguro ---------- */
{
  let T = montar({ CHEKI_TEMPO_MS: '60' }, { demora: 2000 });
  const t0 = Date.now();
  let r = await T.entrar('dir@exemplo.com', SENHA);
  ok(r.st === 504 && r.d.erro === MSG.fora && Date.now() - t0 < 1500, 'Cheki lento: desiste no tempo (CHEKI_TEMPO_MS) → 504');
  T = montar({}, { fora: true });
  r = await T.entrar('dir@exemplo.com', SENHA);
  ok(r.st === 504 && r.d.erro === MSG.fora, 'Cheki fora do ar → "O Cheki não respondeu"');
  ok(T.sb.st.tentativas.length === 0, 'Cheki fora não conta como senha errada');
  T = montar({ CHEKI_URL: 'http://cheki.teste/api' });
  r = await T.entrar('dir@exemplo.com', SENHA);
  ok(r.st === 503 && T.cheki.pedidos.length === 0, 'CHEKI_URL com http:// → recusa, a senha não sai');
  T = montar({ CHEKI_URL: 'http://192.0.2.10:8080' });
  r = await T.entrar('dir@exemplo.com', SENHA);
  ok(r.st === 503, 'API do Cheki direto por IP e http → recusa');
  T = montar({ SUPABASE_SERVICE_ROLE_KEY: '' });
  r = await T.entrar('dir@exemplo.com', SENHA);
  ok(r.st === 503 && T.cheki.pedidos.length === 0, 'sem a chave secreta do Supabase → 503 antes de ir ao Cheki');
  T = montar({ SUPABASE_SERVICE_ROLE_KEY: '', SUPABASE_SECRET_KEYS: JSON.stringify({ default: CHAVE }) });
  r = await T.entrar('dir@exemplo.com', SENHA);
  ok(r.st === 200, 'chave nova (SUPABASE_SECRET_KEYS) também serve');
  const pes = pessoasCheki(); pes['dir@exemplo.com'].meFalha = true;
  T = montar({}, { pessoas: pes });
  r = await T.entrar('dir@exemplo.com', SENHA);
  ok(r.st === 502 && T.cheki.sessoes.size === 0, '/me com erro → 502 e ainda sai do Cheki');
}

/* ---------- 8) a senha nunca aparece ---------- */
{
  const T = montar({ CHEKI_LEITOR_EMAIL: 'leitor@exemplo.com', CHEKI_LEITOR_SENHA: 'Leitor-Senha-999' });
  const casos = ['dir@exemplo.com', 'eng@exemplo.com', 'vendas@exemplo.com', 'bloq@exemplo.com', 'dev@exemplo.com'];
  for (const e of casos) await T.entrar(e, SENHA);
  await T.entrar('dir@exemplo.com', 'errada-' + SENHA);
  const tudo = T.linhas.join('\n') + T.respostas.join('\n') + T.sb.pedidos.map(p => p.corpo).join('\n');
  ok(!tudo.includes(SENHA) && !tudo.includes('Leitor-Senha-999'), 'senha não aparece em log, resposta nem no que vai ao Supabase');
  ok(!tudo.includes('cheki-at-') && !tudo.includes('cheki-rt-'), 'token do Cheki não aparece em log, resposta nem no Supabase');
  ok(!T.linhas.join('\n').includes('@exemplo.com'), 'o log não tem e-mail');
  const comSenha = T.cheki.pedidos.filter(p => p.corpo.includes(SENHA));
  ok(comSenha.length > 0 && comSenha.every(p => p.caminho === '/v1/internal/auth/login' && p.url.startsWith('https://')), 'a senha só vai ao login do Cheki, por HTTPS');
}

console.log(`\n${total - falhas}/${total} passaram`);
if (falhas) process.exit(1);
