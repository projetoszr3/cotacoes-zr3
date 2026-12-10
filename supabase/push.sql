-- =====================================================================
-- Cotações ZR3 — avisos no celular e no computador (notificações "push")
-- Rode no Supabase > SQL Editor DEPOIS do equipe.sql e do obras.sql.
-- Pode rodar de novo sem problema: não apaga inscrição nenhuma e não troca o segredo.
--
-- Como funciona:
--   1. Cada pessoa liga os avisos no site (botão 🔔 Avisos). O navegador dá um
--      "endereço de entrega" e o site guarda em public.push_inscricoes (push_salvar).
--   2. Quando uma cotação muda de etapa, o gatilho push_ao_mudar_etapa chama a
--      Edge Function "notificar" (pela extensão pg_net), mandando só o nº interno da
--      cotação, a etapa de antes e a de agora, e um segredo que só o banco conhece.
--   3. A função confere o segredo, pede ao banco a lista dos avisos (push_mensagens:
--      quem recebe, título, texto e o número do ícone) e entrega cada um.
--
-- Quem recebe (nunca quem fez a mudança):
--   para aprovar (cotação ou OC) ............ diretoria e dev
--   aprovada (cotação ou OC) e devolvida ..... compras e dev
--   pedido feito ............................. obra (a dele, ou todas se não tiver obra), gerente de obras e dev
--   chegada parcial e concluída .............. compras, gerente de obras e dev
-- Número no ícone do app (o que espera por aquela pessoa):
--   diretoria e dev: cotações e OCs para aprovar
--   compras: aprovadas (cotação e OC) + devolvidas
--   gerente de obras: pedidos feitos e entregas parciais; obra: o mesmo, só da obra dele
-- =====================================================================

-- 1) Extensão que deixa o banco chamar um endereço na internet -----------------------
-- (o mesmo que Database → Extensions → pg_net → Enable). Se falhar, o resto roda igual:
-- as etapas continuam mudando normalmente, só não sai aviso.
do $$
begin
  create extension if not exists pg_net with schema extensions;
exception when others then
  raise notice 'Não deu para ligar a extensão pg_net (%). Ligue em Database → Extensions → pg_net.', sqlerrm;
end $$;

-- 2) Inscrições: um aparelho (navegador) por linha ------------------------------------
create table if not exists public.push_inscricoes (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  endpoint   text not null unique,           -- endereço de entrega dado pelo navegador
  p256dh     text not null,                  -- chave pública do navegador (para cifrar o aviso)
  auth       text not null,                  -- segredo do navegador (para cifrar o aviso)
  user_agent text,                           -- qual aparelho/navegador, só para conferência
  criado_em  timestamptz not null default now()
);
create index if not exists push_inscricoes_user on public.push_inscricoes (user_id);

alter table public.push_inscricoes enable row level security;
grant usage on schema public to authenticated;
revoke all on public.push_inscricoes from anon, authenticated;
grant select on public.push_inscricoes to authenticated;      -- só as próprias (regra abaixo); gravar, só pelas funções
drop policy if exists "cada um ve as proprias inscricoes" on public.push_inscricoes;
create policy "cada um ve as proprias inscricoes" on public.push_inscricoes for select to authenticated
  using (user_id = auth.uid());

-- 3) Configuração: endereço da função e o segredo (ninguém do site lê) -------------------
create table if not exists public.push_config (
  id      int primary key default 1 check (id = 1),
  url     text not null,
  segredo text not null,
  ligado  boolean not null default true       -- false = para de mandar avisos (sem apagar nada)
);
alter table public.push_config enable row level security;   -- sem regra nenhuma: o site não lê
revoke all on public.push_config from anon, authenticated;
-- o segredo nasce aqui, sorteado, e nunca sai do banco (a função pergunta ao banco se confere)
insert into public.push_config (id, url, segredo)
values (1, 'https://zgaqhmmagtnkdgnduwfs.supabase.co/functions/v1/Notificar',
        replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''))
on conflict (id) do update set url = excluded.url;   -- o segredo nunca muda; a URL segue o nome da função

-- 4) O site grava e tira a inscrição do próprio login ------------------------------------
create or replace function public.push_salvar(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  eu uuid := auth.uid();
begin
  if eu is null then raise exception 'Entre com seu login para ligar os avisos.'; end if;
  if coalesce(p_endpoint, '') !~ '^https://' or length(p_endpoint) > 1000
     or coalesce(p_p256dh, '') !~ '^[A-Za-z0-9_=-]{20,200}$' or coalesce(p_auth, '') !~ '^[A-Za-z0-9_=-]{8,100}$' then
    raise exception 'Inscrição de aviso inválida.';
  end if;
  -- o mesmo aparelho com outro login passa a ser deste login
  insert into public.push_inscricoes (user_id, endpoint, p256dh, auth, user_agent)
  values (eu, p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300))
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
        user_agent = excluded.user_agent, criado_em = now();
  -- no máximo 10 aparelhos por pessoa: os mais antigos saem
  delete from public.push_inscricoes
   where user_id = eu
     and id not in (select id from public.push_inscricoes where user_id = eu order by criado_em desc, id desc limit 10);
end $$;

create or replace function public.push_remover(p_endpoint text)
returns void language sql security definer set search_path = public as $$
  delete from public.push_inscricoes where endpoint = p_endpoint and user_id = auth.uid()
$$;

-- 5) Quanto espera por cada pessoa (o número no ícone) -----------------------------------
create or replace function public.push_devolvida(d jsonb)
returns boolean language sql immutable as $$
  select nullif(btrim(coalesce(d -> 'devolucao' ->> 'motivo', '')), '') is not null
     and ((d -> 'devolucao' ->> 'etapa' = 'aprovacao'    and coalesce(d ->> 'status', 'cotando') = 'cotando')
       or (d -> 'devolucao' ->> 'etapa' = 'oc_aprovacao' and d ->> 'status' = 'oc'))
$$;

create or replace function public.push_pendentes(p_user uuid)
returns integer language plpgsql stable security definer set search_path = public as $$
declare
  pap text;
  ob  text;
begin
  select e.papel, case when e.papel = 'obra' then nullif(btrim(e.obra_id), '') end into pap, ob
    from public.equipe e where e.user_id = p_user;
  if pap is null then return 0; end if;
  return (select count(*)::int from public.cotacoes c
           where case
             when pap in ('diretoria', 'dev') then c.doc ->> 'status' in ('aprovacao', 'oc_aprovacao')
             when pap = 'compras'             then c.doc ->> 'status' in ('aprovada', 'oc_aprovada') or public.push_devolvida(c.doc)
             when pap = 'gerente_obras'       then c.doc ->> 'status' in ('pedido', 'entrega')
             when pap = 'obra'                then c.doc ->> 'status' in ('pedido', 'entrega')
                                                   and (ob is null or public.cotacao_obra(c.doc) is not distinct from ob)
             else false end);
end $$;

-- 6) Os avisos de uma mudança de etapa: quem recebe, em qual aparelho, e o texto -----------
-- p_por = quem fez a mudança (não recebe). Sem linha = ninguém para avisar.
-- p_numero = false: não conta o número do ícone (o gatilho só quer saber se há alguém para avisar).
create or replace function public.push_lista(p_id text, p_de text, p_para text, p_por uuid, p_numero boolean default true)
returns table (user_id uuid, endpoint text, p256dh text, auth text, titulo text, corpo text, url text, tag text, badge integer)
language plpgsql stable security definer set search_path = public as $$
declare
  d      jsonb;
  num    text;
  assunto text;
  v_obra text;
  onome  text;
  quem   text;
  tit    text;
  txt    text;
  papeis text[];
  prevs  text;
  n_tot  integer;
  n_ok   integer;
begin
  select c.doc into d from public.cotacoes c where c.id = p_id;
  if d is null then return; end if;
  num     := coalesce(nullif(d ->> 'numero', ''), '?');
  assunto := nullif(btrim(coalesce(d ->> 'assunto', '')), '');
  v_obra  := public.cotacao_obra(d);
  begin
    select o.nome into onome from public.obras o where o.obra_id = v_obra;
  exception when undefined_table then null;
  end;
  onome := coalesce(onome, nullif(btrim(coalesce(d ->> 'obra', '')), ''));
  quem  := (select coalesce(nullif(btrim(e.nome), ''), 'alguém') from public.equipe e where e.user_id = p_por);
  -- "Assunto · Obra" (o que existir)
  txt := concat_ws(' · ', assunto, onome);

  if p_para = 'aprovacao' and p_de = 'cotando' then
    tit := 'Cotação nº ' || num || ' para aprovar';
    txt := concat_ws('. ', nullif(txt, ''), case when quem is not null then 'Enviada por ' || quem end);
    papeis := array['diretoria', 'dev'];
  elsif p_para = 'oc_aprovacao' then
    tit := 'OC para aprovar · cotação nº ' || num;
    txt := concat_ws('. ', nullif(txt, ''), case when quem is not null then 'Enviada por ' || quem end);
    papeis := array['diretoria', 'dev'];
  elsif p_para = 'aprovada' and p_de = 'aprovacao' then
    tit := 'Cotação nº ' || num || ' aprovada';
    txt := concat_ws('. ', nullif(txt, ''), 'Pode fazer a ordem de compra');
    papeis := array['compras', 'dev'];
  elsif p_para = 'oc_aprovada' and p_de = 'oc_aprovacao' then
    tit := 'OC aprovada · cotação nº ' || num;
    txt := concat_ws('. ', nullif(txt, ''), 'Pode fazer o pedido ao fornecedor');
    papeis := array['compras', 'dev'];
  elsif (p_de = 'aprovacao' and p_para = 'cotando' or p_de = 'oc_aprovacao' and p_para = 'oc') and public.push_devolvida(d) then
    tit := case when p_para = 'oc' then 'OC devolvida · cotação nº ' || num else 'Cotação nº ' || num || ' devolvida' end;
    txt := 'Motivo: ' || btrim(d -> 'devolucao' ->> 'motivo');
    papeis := array['compras', 'dev'];
  elsif p_para = 'pedido' and p_de = 'oc_aprovada' then
    -- previsão de entrega dos fornecedores de quem se compra (têm item escolhido)
    select string_agg(to_char(x.dt, 'DD/MM'), ', ' order by x.dt) into prevs
      from (select distinct left(f.value ->> 'previsao', 10)::date dt
              from jsonb_each(coalesce(d -> 'fornecedores', '{}'::jsonb)) f
             where jsonb_typeof(f.value) = 'object'
               and coalesce(f.value ->> 'previsao', '') ~ '^\d{4}-\d{2}-\d{2}'
               and exists (select 1 from jsonb_each_text(coalesce(d -> 'escolha', '{}'::jsonb)) e where e.value = f.key)) x;
    tit := 'Pedido feito · cotação nº ' || num;
    txt := concat_ws('. ', nullif(txt, ''), coalesce('Previsão de entrega: ' || prevs, 'Sem previsão de entrega'));
    papeis := array['obra', 'gerente_obras', 'dev'];
  elsif p_para = 'entrega' and p_de = 'pedido' then
    select count(*), count(*) filter (where (case when jsonb_typeof(d -> 'entregas' -> i.key -> 'qtd') = 'number'
                                                  then (d -> 'entregas' -> i.key ->> 'qtd')::numeric else 0 end)
                                         >= (case when jsonb_typeof(i.value -> 'quant') = 'number'
                                                  then (i.value ->> 'quant')::numeric else 0 end))
      into n_tot, n_ok
      from jsonb_each(coalesce(d -> 'itens', '{}'::jsonb)) i
     where jsonb_typeof(i.value) = 'object';
    tit := 'Chegou parte do material · nº ' || num;
    txt := concat_ws('. ', nullif(txt, ''), 'Chegaram ' || n_ok || ' de ' || n_tot || ' itens');
    papeis := array['compras', 'gerente_obras', 'dev'];
  elsif p_para = 'concluida' and p_de in ('pedido', 'entrega') then
    tit := 'Material entregue · cotação nº ' || num;
    txt := concat_ws('. ', nullif(txt, ''), 'Tudo chegou na obra');
    papeis := array['compras', 'gerente_obras', 'dev'];
  else
    return;   -- outras voltas (reabrir, desfazer pedido…) não avisam
  end if;
  txt := left(txt, 230) || case when right(txt, 1) in ('.', '!', '?') then '' else '.' end;

  return query
    select s.user_id, s.endpoint, s.p256dh, s.auth, tit, txt, '#cot-' || p_id, 'cot-' || p_id,
           case when p_numero then public.push_pendentes(s.user_id) end
      from public.equipe e
      join public.push_inscricoes s on s.user_id = e.user_id
     where e.papel = any (papeis)
       and e.user_id is distinct from p_por
       and (e.papel <> 'obra' or nullif(btrim(e.obra_id), '') is null or nullif(btrim(e.obra_id), '') is not distinct from v_obra)
     order by s.user_id, s.id;
end $$;

-- 7) A Edge Function pede a lista com o segredo (só a chave secreta do Supabase chama) -----
create or replace function public.push_mensagens(p_segredo text, p_id text, p_de text, p_para text, p_por uuid)
returns table (user_id uuid, endpoint text, p256dh text, auth text, titulo text, corpo text, url text, tag text, badge integer)
language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from public.push_config c where c.id = 1 and c.segredo = p_segredo) then
    raise exception 'segredo errado' using errcode = '28000';
  end if;
  return query select * from public.push_lista(p_id, p_de, p_para, p_por);
end $$;

-- a função tira o aparelho que o navegador já desligou (resposta 404/410)
create or replace function public.push_tirar_vencidas(p_segredo text, p_endpoints text[])
returns integer language plpgsql security definer set search_path = public as $$
declare
  n integer;
begin
  if not exists (select 1 from public.push_config c where c.id = 1 and c.segredo = p_segredo) then
    raise exception 'segredo errado' using errcode = '28000';
  end if;
  delete from public.push_inscricoes where endpoint = any (coalesce(p_endpoints, '{}'));
  get diagnostics n = row_count;
  return n;
end $$;

-- 8) Gatilho: só quando a etapa (status) muda de verdade -----------------------------------
create or replace function public.push_ao_mudar_etapa()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  cfg public.push_config;
  de  text := coalesce(old.doc ->> 'status', 'cotando');
  pa  text := coalesce(new.doc ->> 'status', 'cotando');
begin
  begin
    select * into cfg from public.push_config where id = 1;
    if cfg.url is null or not cfg.ligado then return null; end if;
    if not exists (select 1 from public.push_lista(new.id, de, pa, auth.uid(), false)) then return null; end if;
    perform net.http_post(
      url     := cfg.url,
      body    := jsonb_build_object('id', new.id, 'de', de, 'para', pa, 'por', auth.uid()),
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-zr3-segredo', cfg.segredo),
      timeout_milliseconds := 10000);
  exception when others then
    -- aviso nunca atrapalha a mudança de etapa
    raise warning 'Aviso (push) não saiu: %', sqlerrm;
  end;
  return null;
end $$;

drop trigger if exists push_etapa on public.cotacoes;
create trigger push_etapa after update of doc on public.cotacoes
  for each row
  when (coalesce(old.doc ->> 'status', 'cotando') is distinct from coalesce(new.doc ->> 'status', 'cotando'))
  execute function public.push_ao_mudar_etapa();

-- 9) Quem pode chamar o quê ---------------------------------------------------------------
revoke execute on function public.push_salvar(text, text, text, text) from public, anon;
revoke execute on function public.push_remover(text)                  from public, anon;
grant  execute on function public.push_salvar(text, text, text, text) to authenticated;
grant  execute on function public.push_remover(text)                  to authenticated;
revoke execute on function public.push_devolvida(jsonb)               from public, anon, authenticated;
revoke execute on function public.push_pendentes(uuid)                from public, anon, authenticated;
revoke execute on function public.push_lista(text, text, text, uuid, boolean) from public, anon, authenticated;
revoke execute on function public.push_mensagens(text, text, text, text, uuid) from public, anon, authenticated;
revoke execute on function public.push_tirar_vencidas(text, text[])   from public, anon, authenticated;
revoke execute on function public.push_ao_mudar_etapa()               from public, anon, authenticated;
grant  execute on function public.push_mensagens(text, text, text, text, uuid) to service_role;
grant  execute on function public.push_tirar_vencidas(text, text[])   to service_role;

notify pgrst, 'reload schema';
