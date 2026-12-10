-- =====================================================================
-- Cotações ZR3 — entrar com o login do Cheki (e-mail e senha do Cheki)
-- Rode no Supabase > SQL Editor DEPOIS do equipe.sql e do obras.sql (e do push.sql, se usar avisos).
-- Pode rodar de novo sem problema: não apaga regra, ligação nem ninguém da equipe.
--
-- Como funciona (função supabase/functions/entrar-cheki):
--   1. A pessoa digita o e-mail e a senha do Cheki no site.
--   2. A função confere no Cheki (pelo endereço HTTPS do Cheki), lê o cargo, as permissões,
--      o setor e as obras da pessoa e descarta o login do Cheki. A senha não é guardada.
--   3. As REGRAS desta tela (cheki_papeis) dizem qual papel do Cotações cada cargo, permissão
--      ou setor do Cheki recebe. A obra vem das obras do Cheki ligadas às obras daqui
--      (obras.cheki_enterprise_id).
--   4. Quem não cai em regra nenhuma NÃO entra (nem para olhar).
--   5. A função grava o papel na tabela equipe (a mesma que as regras do banco já usam)
--      e devolve uma sessão do Supabase. O acesso vale até a meia-noite (como no Cheki):
--      no outro dia, a pessoa entra de novo e o papel é conferido de novo.
--
-- Por pessoa (tela "Equipe e obras" → "Acesso pelo Cheki"):
--   cheki_email  liga a linha da equipe ao e-mail do Cheki (serve para o login antigo
--                <usuario>@zr3.local continuar sendo a MESMA conta: histórico, avisos e tudo)
--   cheki_fixo   o papel e a obra são os que o Pedro escolheu; o Cheki só confirma quem é
--   bloqueado    não entra de jeito nenhum (nem pelo login antigo)
-- =====================================================================

-- 1) Colunas novas na equipe e nas obras ------------------------------------------------
alter table public.equipe add column if not exists bloqueado  boolean not null default false;
alter table public.equipe add column if not exists valido_ate timestamptz;
alter table public.equipe add column if not exists cheki_email text;
alter table public.equipe add column if not exists cheki_id    text;
alter table public.equipe add column if not exists cheki_fixo  boolean not null default false;
create unique index if not exists equipe_cheki_email_unico on public.equipe (lower(cheki_email)) where cheki_email is not null;

alter table public.obras add column if not exists cheki_enterprise_id text;   -- id (UUID) do empreendimento no Cheki
create unique index if not exists obras_cheki_unico on public.obras (lower(cheki_enterprise_id)) where cheki_enterprise_id is not null;

-- 2) Papel valendo: bloqueado ou vencido não vale (o mesmo texto do equipe.sql) -------------
create or replace function public.meu_papel()
returns text language sql stable security definer set search_path = public as $$
  select papel from public.equipe
   where user_id = auth.uid() and not bloqueado
     and (valido_ate is null or valido_ate > now() or papel = 'dev')
$$;

create or replace function public.minha_obra()
returns text language sql stable security definer set search_path = public as $$
  select nullif(btrim(obra_id), '') from public.equipe
   where user_id = auth.uid() and papel = 'obra' and not bloqueado
     and (valido_ate is null or valido_ate > now())
$$;

-- o login ainda vale? (false = bloqueado ou vencido; sem linha na equipe = true, como sempre)
create or replace function public.acesso_vivo()
returns boolean language sql stable security definer set search_path = public as $$
  select not exists (select 1 from public.equipe
                      where user_id = auth.uid()
                        and (bloqueado or (valido_ate is not null and valido_ate <= now() and papel <> 'dev')))
$$;

-- o site pergunta isto quando não acha a própria linha: 'ok', 'vencido' ou 'bloqueado'
create or replace function public.cheki_meu_acesso()
returns text language sql stable security definer set search_path = public as $$
  select coalesce((select case when bloqueado then 'bloqueado'
                               when valido_ate is not null and valido_ate <= now() and papel <> 'dev' then 'vencido'
                               else 'ok' end
                     from public.equipe where user_id = auth.uid()), 'ok')
$$;

-- 3) Trava: login bloqueado ou vencido não lê nem grava nada ---------------------------------
-- Regra "restritiva": soma-se às regras de cada tabela (todas continuam valendo).
do $$
declare t text;
begin
  foreach t in array array['cotacoes','convites','compras_uau','uau_importacoes','orcamentos',
                           'orcamento_itens','depara_ic','config','obras','push_inscricoes'] loop
    if to_regclass('public.' || t) is not null then
      execute format('drop policy if exists "cheki: login vencido nao entra" on public.%I', t);
      execute format('create policy "cheki: login vencido nao entra" on public.%I as restrictive for all to authenticated '
                     'using (public.acesso_vivo()) with check (public.acesso_vivo())', t);
    end if;
  end loop;
end $$;
-- na equipe, a própria linha some (o dev continua vendo as dos outros)
drop policy if exists "cheki: login vencido nao entra" on public.equipe;
create policy "cheki: login vencido nao entra" on public.equipe as restrictive for select to authenticated
  using (user_id is distinct from auth.uid() or public.acesso_vivo());
-- anexos antigos (pasta "anexos" do Storage)
do $$
begin
  drop policy if exists "cheki: login vencido nao entra" on storage.objects;
  create policy "cheki: login vencido nao entra" on storage.objects as restrictive for all to authenticated
    using (bucket_id <> 'anexos' or public.acesso_vivo()) with check (bucket_id <> 'anexos' or public.acesso_vivo());
exception when others then
  raise notice 'Não deu para pôr a trava na pasta anexos do Storage (%).', sqlerrm;
end $$;

-- 4) Regras: cargo/permissão/setor do Cheki → papel do Cotações -------------------------------
-- tipo:  cargo     nome do cargo no Cheki (ex.: DIRETORIA, ADMINISTRADORES, INTERNOS, EXTERNOS)
--        permissao permissão do Cheki (ex.: directorate:member, settings:manage)
--        setor     setor da pessoa no Cheki (ex.: Compras)
--        grupo     grupo de acesso do Cheki: DIRECTORATE, ADMIN, INTERNAL, EXTERNAL
--        email     uma pessoa só (e-mail do Cheki): serve para quem ainda não entrou, ex.: engenheiro
--                  com duas obras no Cheki (escolha a obra aqui)
-- obra_id: papel obra preso a esta obra (não olha as obras do Cheki).
-- Mais de uma regra serve: vale a de menor prioridade; empate: diretoria > compras > gerente de obras > obra.
-- O papel "dev" nunca vem de regra (só fixado pessoa a pessoa).
create table if not exists public.cheki_papeis (
  id          bigint generated always as identity primary key,
  tipo        text not null,
  valor       text not null check (btrim(valor) <> ''),
  papel       text not null check (papel in ('compras', 'diretoria', 'gerente_obras', 'obra')),
  todas_obras boolean not null default false,     -- papel obra: vale para todas as obras (sem precisar da obra do Cheki)
  obra_id     text,                               -- papel obra: sempre esta obra
  prioridade  integer not null default 100,
  ativo       boolean not null default true,
  criado_em   timestamptz not null default now()
);
alter table public.cheki_papeis add column if not exists obra_id text;
alter table public.cheki_papeis drop constraint if exists cheki_papeis_tipo_check;
alter table public.cheki_papeis add constraint cheki_papeis_tipo_check check (tipo in ('cargo', 'permissao', 'setor', 'grupo', 'email'));
create unique index if not exists cheki_papeis_unico on public.cheki_papeis (tipo, lower(valor));

-- 5) Quem já tentou entrar pelo Cheki (uma linha por e-mail; para a tela do dev) ---------------
create table if not exists public.cheki_acessos (
  email       text primary key,
  cheki_id    text,
  nome        text,
  user_id     uuid references auth.users(id) on delete set null,
  resultado   text not null check (resultado in ('liberado', 'negado')),
  motivo      text,                    -- código: regra, fixo, sem_regra, sem_obra, varias_obras, obra_desconhecida, bloqueado, inativo, outra_empresa
  papel       text,
  obra_id     text,
  cargos      text[] not null default '{}',
  permissoes  text[] not null default '{}',
  setor       text,
  grupo       text,
  obras_cheki jsonb not null default '[]',   -- [{id, name}] como veio do Cheki; null = o Cheki não mostrou
  entradas    integer not null default 0,
  ultimo_em   timestamptz not null default now()
);

-- 6) Freio de tentativas erradas (só a função mexe; guarda só o "hash" do e-mail e do IP) ---------
create table if not exists public.cheki_tentativas (
  chave text not null,
  em    timestamptz not null default now()
);
create index if not exists cheki_tentativas_chave on public.cheki_tentativas (chave, em);

-- 7) Permissões das tabelas ------------------------------------------------------------------
alter table public.cheki_papeis     enable row level security;
alter table public.cheki_acessos    enable row level security;
alter table public.cheki_tentativas enable row level security;
revoke all on public.cheki_papeis, public.cheki_acessos, public.cheki_tentativas from anon, authenticated;
grant select on public.cheki_papeis, public.cheki_acessos to authenticated;   -- só o dev (regras abaixo)
drop policy if exists "dev le as regras do cheki" on public.cheki_papeis;
create policy "dev le as regras do cheki" on public.cheki_papeis for select to authenticated using (public.meu_papel() = 'dev');
drop policy if exists "dev le os acessos do cheki" on public.cheki_acessos;
create policy "dev le os acessos do cheki" on public.cheki_acessos for select to authenticated using (public.meu_papel() = 'dev');
-- cheki_tentativas: sem regra nenhuma, ninguém do site lê

-- 8) Funções da Edge Function entrar-cheki (só a chave secreta do Supabase chama) ---------------
create or replace function public.cheki_freio(p_chave_email text, p_chave_ip text, p_acao text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  n_email int; n_ip int;
begin
  delete from public.cheki_tentativas where em < now() - interval '1 day';
  if p_acao = 'falhou' then
    insert into public.cheki_tentativas (chave) values (p_chave_email), (p_chave_ip);
  elsif p_acao = 'acertou' then
    delete from public.cheki_tentativas where chave = p_chave_email;
  end if;
  select count(*) into n_email from public.cheki_tentativas where chave = p_chave_email and em > now() - interval '15 minutes';
  select count(*) into n_ip    from public.cheki_tentativas where chave = p_chave_ip    and em > now() - interval '15 minutes';
  return jsonb_build_object('travado', n_email >= 5 or n_ip >= 20, 'email', n_email, 'ip', n_ip);
end $$;

-- tudo o que a função precisa saber do banco para decidir, de uma vez
create or replace function public.cheki_contexto(p_email text)
returns jsonb language plpgsql stable security definer set search_path = public, auth as $$
declare
  em text := lower(btrim(coalesce(p_email, '')));
  pessoa jsonb;
begin
  -- 1º: linha da equipe ligada a este e-mail do Cheki (pode ser um login antigo usuario@zr3.local)
  select jsonb_build_object('user_id', e.user_id, 'auth_email', u.email, 'tem_linha', true, 'ligado', true,
                            'papel', e.papel, 'obra_id', e.obra_id, 'nome', e.nome, 'cargo', e.cargo,
                            'cheki_fixo', e.cheki_fixo, 'bloqueado', e.bloqueado)
    into pessoa
    from public.equipe e join auth.users u on u.id = e.user_id
   where lower(e.cheki_email) = em
   limit 1;
  -- 2º: login do Supabase com o mesmo e-mail (com ou sem linha na equipe)
  if pessoa is null then
    select jsonb_build_object('user_id', u.id, 'auth_email', u.email, 'tem_linha', e.user_id is not null,
                              'ligado', e.cheki_email is not null,
                              'papel', e.papel, 'obra_id', e.obra_id, 'nome', e.nome, 'cargo', e.cargo,
                              'cheki_fixo', coalesce(e.cheki_fixo, false), 'bloqueado', coalesce(e.bloqueado, false))
      into pessoa
      from auth.users u left join public.equipe e on e.user_id = u.id
     where lower(u.email) = em
     limit 1;
  end if;
  return jsonb_build_object(
    'pessoa', pessoa,
    'regras', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'tipo', r.tipo, 'valor', r.valor, 'papel', r.papel,
                                                            'todas_obras', r.todas_obras, 'obra_id', r.obra_id, 'prioridade', r.prioridade) order by r.id)
                          from public.cheki_papeis r where r.ativo), '[]'::jsonb),
    'obras', coalesce((select jsonb_agg(jsonb_build_object('obra_id', o.obra_id, 'ativa', o.ativa, 'cheki_enterprise_id', o.cheki_enterprise_id))
                         from public.obras o where o.cheki_enterprise_id is not null), '[]'::jsonb));
end $$;

-- grava o resultado: libera (equipe + validade) ou nega (vence a linha ligada, se houver)
create or replace function public.cheki_gravar(p jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  em   text := lower(btrim(coalesce(p ->> 'email', '')));
  uid  uuid := nullif(p ->> 'user_id', '')::uuid;
  pap  text := nullif(p ->> 'papel', '');
  ob   text := nullif(btrim(coalesce(p ->> 'obra_id', '')), '');
  ate  timestamptz := nullif(p ->> 'valido_ate', '')::timestamptz;
  lib  boolean := p ->> 'resultado' = 'liberado';
  arr  text[];
begin
  if em = '' or position('@' in em) = 0 then raise exception 'cheki_gravar: e-mail vazio'; end if;
  if lib then
    if uid is null or pap is null or ate is null then raise exception 'cheki_gravar: faltam user_id, papel ou valido_ate'; end if;
    if pap not in ('compras', 'diretoria', 'gerente_obras', 'obra', 'dev') then raise exception 'cheki_gravar: papel inválido'; end if;
    if pap <> 'obra' then ob := null; end if;
    insert into public.equipe (user_id, usuario, nome, cargo, papel, obra_id, cheki_email, cheki_id, cheki_fixo, valido_ate)
    values (uid, null, coalesce(nullif(btrim(p ->> 'nome'), ''), split_part(em, '@', 1)), nullif(btrim(coalesce(p ->> 'cargo', '')), ''),
            pap, ob, em, nullif(p ->> 'cheki_id', ''), false, ate)
    on conflict (user_id) do update
      set cheki_email = em,
          cheki_id    = coalesce(excluded.cheki_id, public.equipe.cheki_id),
          -- linha que já existia e ainda não era do Cheki: fica com o papel que o Pedro deu (fixo)
          cheki_fixo  = public.equipe.cheki_fixo or public.equipe.cheki_email is null,
          papel       = case when public.equipe.cheki_fixo or public.equipe.cheki_email is null then public.equipe.papel else excluded.papel end,
          obra_id     = case when public.equipe.cheki_fixo or public.equipe.cheki_email is null then public.equipe.obra_id else excluded.obra_id end,
          valido_ate  = excluded.valido_ate;
  elsif uid is not null then
    update public.equipe set valido_ate = least(coalesce(valido_ate, now()), now())
     where user_id = uid and cheki_email is not null;
  end if;

  insert into public.cheki_acessos as a (email, cheki_id, nome, user_id, resultado, motivo, papel, obra_id,
                                         cargos, permissoes, setor, grupo, obras_cheki, entradas, ultimo_em)
  values (em, nullif(p ->> 'cheki_id', ''), nullif(p ->> 'nome', ''), uid, case when lib then 'liberado' else 'negado' end,
          nullif(p ->> 'motivo', ''), case when lib then pap end, case when lib then ob end,
          coalesce((select array_agg(x) from jsonb_array_elements_text(coalesce(p -> 'cargos', '[]')) x), '{}'),
          coalesce((select array_agg(x) from jsonb_array_elements_text(coalesce(p -> 'permissoes', '[]')) x), '{}'),
          nullif(p ->> 'setor', ''), nullif(p ->> 'grupo', ''),
          coalesce(p -> 'obras_cheki', '[]'::jsonb), case when lib then 1 else 0 end, now())
  on conflict (email) do update
    set cheki_id = excluded.cheki_id, nome = excluded.nome, user_id = coalesce(excluded.user_id, a.user_id),
        resultado = excluded.resultado, motivo = excluded.motivo, papel = excluded.papel, obra_id = excluded.obra_id,
        cargos = excluded.cargos, permissoes = excluded.permissoes, setor = excluded.setor, grupo = excluded.grupo,
        obras_cheki = excluded.obras_cheki, entradas = a.entradas + excluded.entradas, ultimo_em = now();
  -- o papel gravado pode ter vindo da linha fixa: a lista mostra o que vale de verdade
  if lib then
    update public.cheki_acessos a set papel = e.papel, obra_id = e.obra_id
      from public.equipe e where a.email = em and e.user_id = uid;
  end if;
end $$;

-- 9) Tela "Equipe e obras" → "Acesso pelo Cheki" (só dev) ---------------------------------------
create or replace function public.cheki_regra_salvar(p_id bigint, p_tipo text, p_valor text, p_papel text,
                                                     p_todas_obras boolean default false, p_prioridade integer default 100,
                                                     p_ativo boolean default true, p_obra_id text default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  v text := btrim(coalesce(p_valor, ''));
  ob text := nullif(btrim(coalesce(p_obra_id, '')), '');
  nid bigint;
begin
  perform public.so_dev();
  if p_tipo is null or p_tipo not in ('cargo', 'permissao', 'setor', 'grupo', 'email') then raise exception 'Escolha o tipo: cargo, permissão, setor, grupo ou e-mail.'; end if;
  if v = '' then raise exception 'Escreva o nome do cargo, da permissão ou do setor do Cheki.'; end if;
  if p_papel is null or p_papel not in ('compras', 'diretoria', 'gerente_obras', 'obra') then
    raise exception 'Papel inválido. O papel Desenvolvedor não vem do Cheki: fixe na pessoa.';
  end if;
  if p_tipo = 'grupo' then v := upper(v); end if;
  if p_tipo = 'email' then
    v := lower(v);
    if v !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'E-mail inválido.'; end if;
  end if;
  if p_papel <> 'obra' then ob := null; end if;
  if ob is not null and not exists (select 1 from public.obras where obra_id = ob) then raise exception 'Obra % não cadastrada.', ob; end if;
  begin
    if p_id is null then
      insert into public.cheki_papeis (tipo, valor, papel, todas_obras, obra_id, prioridade, ativo)
      values (p_tipo, v, p_papel, coalesce(p_todas_obras, false) and p_papel = 'obra' and ob is null, ob, coalesce(p_prioridade, 100), coalesce(p_ativo, true))
      returning id into nid;
    else
      update public.cheki_papeis
         set tipo = p_tipo, valor = v, papel = p_papel, todas_obras = coalesce(p_todas_obras, false) and p_papel = 'obra' and ob is null, obra_id = ob,
             prioridade = coalesce(p_prioridade, 100), ativo = coalesce(p_ativo, true)
       where id = p_id returning id into nid;
      if nid is null then raise exception 'Essa regra não existe mais.'; end if;
    end if;
  exception when unique_violation then
    raise exception 'Já existe uma regra para %: %.', p_tipo, v;
  end;
  return nid;
end $$;

create or replace function public.cheki_regra_apagar(p_id bigint)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.so_dev();
  delete from public.cheki_papeis where id = p_id;
end $$;

-- liga (ou desliga, com vazio) uma obra do Cotações a um empreendimento do Cheki
create or replace function public.obra_cheki(p_obra_id text, p_enterprise_id text)
returns void language plpgsql security definer set search_path = public as $$
declare
  ent text := lower(btrim(coalesce(p_enterprise_id, '')));
begin
  perform public.so_dev();
  if ent = '' then ent := null;
  elsif ent !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'O código do empreendimento no Cheki tem este formato: 0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b.';
  end if;
  begin
    update public.obras set cheki_enterprise_id = ent where obra_id = p_obra_id;
    if not found then raise exception 'Obra % não cadastrada.', p_obra_id; end if;
  exception when unique_violation then
    raise exception 'Esse empreendimento do Cheki já está ligado a outra obra.';
  end;
end $$;

-- liga uma pessoa da equipe (ex.: login antigo maria@zr3.local) ao e-mail dela no Cheki.
-- Ela continua sendo a MESMA conta (histórico, avisos no celular). Vazio = desliga.
create or replace function public.cheki_ligar(p_user_id uuid, p_email text, p_fixo boolean default true)
returns void language plpgsql security definer set search_path = public as $$
declare
  em text := lower(btrim(coalesce(p_email, '')));
begin
  perform public.so_dev();
  if em = '' then
    update public.equipe set cheki_email = null, cheki_id = null, cheki_fixo = false, valido_ate = null where user_id = p_user_id;
    if not found then raise exception 'Essa pessoa não está mais na equipe.'; end if;
    return;
  end if;
  if em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'E-mail inválido.'; end if;
  begin
    update public.equipe set cheki_email = em, cheki_fixo = coalesce(p_fixo, true) where user_id = p_user_id;
    if not found then raise exception 'Essa pessoa não está mais na equipe.'; end if;
  exception when unique_violation then
    raise exception 'Esse e-mail do Cheki já está ligado a outra pessoa da equipe.';
  end;
end $$;

-- fixo = o papel e a obra são os que o Pedro escolheu (o Cheki só confirma quem é)
create or replace function public.cheki_fixar(p_user_id uuid, p_fixo boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.so_dev();
  update public.equipe set cheki_fixo = coalesce(p_fixo, false) where user_id = p_user_id;
  if not found then raise exception 'Essa pessoa não está mais na equipe.'; end if;
end $$;

-- bloqueia na hora (nem o login antigo entra) e tira os avisos no celular dela
create or replace function public.cheki_bloquear(p_user_id uuid, p_bloqueado boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.so_dev();
  if p_user_id = auth.uid() and coalesce(p_bloqueado, false) then raise exception 'Você não pode bloquear a si mesmo.'; end if;
  update public.equipe set bloqueado = coalesce(p_bloqueado, false) where user_id = p_user_id;
  if not found then raise exception 'Essa pessoa não está mais na equipe.'; end if;
  if coalesce(p_bloqueado, false) and to_regclass('public.push_inscricoes') is not null then
    execute 'delete from public.push_inscricoes where user_id = $1' using p_user_id;
  end if;
end $$;

-- 10) Quem pode chamar o quê ------------------------------------------------------------------
revoke execute on function public.acesso_vivo()                    from public, anon;
revoke execute on function public.cheki_meu_acesso()               from public, anon;
grant  execute on function public.acesso_vivo()                    to authenticated;
grant  execute on function public.cheki_meu_acesso()               to authenticated;
grant  execute on function public.meu_papel()                      to authenticated;
grant  execute on function public.minha_obra()                     to authenticated;
-- só a Edge Function (chave secreta = service_role)
revoke execute on function public.cheki_freio(text, text, text)    from public, anon, authenticated;
revoke execute on function public.cheki_contexto(text)             from public, anon, authenticated;
revoke execute on function public.cheki_gravar(jsonb)              from public, anon, authenticated;
grant  execute on function public.cheki_freio(text, text, text)    to service_role;
grant  execute on function public.cheki_contexto(text)             to service_role;
grant  execute on function public.cheki_gravar(jsonb)              to service_role;
-- só o dev (a própria função confere)
revoke execute on function public.cheki_regra_salvar(bigint, text, text, text, boolean, integer, boolean, text) from public, anon;
revoke execute on function public.cheki_regra_apagar(bigint)       from public, anon;
revoke execute on function public.obra_cheki(text, text)           from public, anon;
revoke execute on function public.cheki_ligar(uuid, text, boolean) from public, anon;
revoke execute on function public.cheki_fixar(uuid, boolean)       from public, anon;
revoke execute on function public.cheki_bloquear(uuid, boolean)    from public, anon;
grant  execute on function public.cheki_regra_salvar(bigint, text, text, text, boolean, integer, boolean, text) to authenticated;
grant  execute on function public.cheki_regra_apagar(bigint)       to authenticated;
grant  execute on function public.obra_cheki(text, text)           to authenticated;
grant  execute on function public.cheki_ligar(uuid, text, boolean) to authenticated;
grant  execute on function public.cheki_fixar(uuid, boolean)       to authenticated;
grant  execute on function public.cheki_bloquear(uuid, boolean)    to authenticated;

notify pgrst, 'reload schema';
