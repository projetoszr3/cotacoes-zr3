-- Link para o fornecedor preencher a cotação (sem login)
-- Rode no Supabase > SQL Editor depois do schema.sql. Pode rodar de novo sem perder nada.
--
-- Segurança: o fornecedor NÃO tem acesso às tabelas. Ele só chama as duas funções abaixo
-- com o código secreto do link (token). Elas devolvem/gravam apenas a coluna DELE:
-- sem preço de concorrente, sem histórico do UAU, sem aprovação.

-- 1) Links criados pelos compradores ----------------------------------------------
create table if not exists public.convites (
  token          text primary key,
  cotacao_id     text not null references public.cotacoes(id) on delete cascade,
  forn_id        text not null,
  criado_em      timestamptz not null default now(),
  criado_por     uuid default auth.uid(),
  criado_por_nome text,
  expira_em      timestamptz not null default now() + interval '15 days',
  visto_em       timestamptz,
  respondido_em  timestamptz,
  respostas      integer not null default 0,
  cancelado      boolean not null default false,
  constraint convites_token_tam check (length(token) >= 20)
);
create index if not exists convites_cotacao_idx on public.convites (cotacao_id);

alter table public.convites enable row level security;
grant usage on schema public to authenticated, anon;
grant select, insert, update, delete on public.convites to authenticated;
revoke all on public.convites from anon;
drop policy if exists "equipe cuida dos convites" on public.convites;
create policy "equipe cuida dos convites" on public.convites for all to authenticated using (true) with check (true);

do $$
begin
  if not exists (select 1 from pg_publication_tables
                  where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'convites') then
    alter publication supabase_realtime add table public.convites;
  end if;
exception when undefined_object then null;  -- banco sem realtime (teste local)
end $$;

-- 2) O que o fornecedor vê ao abrir o link -------------------------------------------
create or replace function public.convite_ler(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c   public.convites%rowtype;
  d   jsonb;
  f   jsonb;
  sit text;
  itens jsonb;
begin
  select * into c from public.convites where token = p_token;
  if not found then
    return jsonb_build_object('situacao', 'invalido');
  end if;
  select doc into d from public.cotacoes where id = c.cotacao_id;
  f := d -> 'fornecedores' -> c.forn_id;
  sit := case
    when c.cancelado then 'cancelado'
    when d is null or f is null or jsonb_typeof(f) <> 'object' then 'cancelado'
    when c.expira_em < now() then 'vencido'
    when coalesce(d ->> 'status', 'cotando') <> 'cotando' then 'encerrado'
    else 'aberto' end;
  if d is null then
    return jsonb_build_object('situacao', sit);
  end if;
  update public.convites set visto_em = coalesce(visto_em, now()) where token = p_token;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', e.key, 'ordem', e.value -> 'ordem', 'insumo', e.value -> 'insumo',
           'descricao', e.value -> 'descricao', 'unid', e.value -> 'unid', 'quant', e.value -> 'quant')
         order by (e.value ->> 'ordem')::numeric nulls last), '[]'::jsonb)
    into itens
    from jsonb_each(coalesce(d -> 'itens', '{}'::jsonb)) e
   where jsonb_typeof(e.value) = 'object';

  return jsonb_build_object(
    'situacao', sit,
    'expira_em', c.expira_em,
    'cotacao', jsonb_build_object(
      'numero', d -> 'numero', 'data', d -> 'data', 'assunto', d -> 'assunto',
      'empresa', d -> 'empresa', 'obra', d -> 'obra', 'comprador', d -> 'comprador'),
    'itens', itens,
    'fornecedor', case when f is null or jsonb_typeof(f) <> 'object' then '{}'::jsonb else jsonb_build_object(
      'nome', f -> 'nome', 'nomeInformado', f -> 'nomeInformado', 'vendedor', f -> 'vendedor', 'telefone', f -> 'telefone',
      'pagamento', f -> 'pagamento', 'entrega', f -> 'entrega', 'frete', f -> 'frete', 'validade', f -> 'validade',
      'obsForn', f -> 'obsForn', 'marcas', f -> 'marcas', 'respondeuEm', f -> 'respondeuEm') end,
    'precos', coalesce(d -> 'precos' -> c.forn_id, '{}'::jsonb)
  );
end $$;

-- 3) Fornecedor envia a cotação ------------------------------------------------------
create or replace function public.convite_responder(p_token text, p_resp jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c       public.convites%rowtype;
  d       jsonb;
  k       text;
  v       jsonb;
  n       numeric;
  precos  jsonb := '{}'::jsonb;
  marcas  jsonb := '{}'::jsonb;
  cotados integer := 0;
  total   integer := 0;
  frete   numeric := 0;
  nomeInf text;
  vend    text;
  fone    text;
  forn    jsonb;
  hist    jsonb;
  txt     text;
begin
  if p_resp is null or jsonb_typeof(p_resp) <> 'object' then
    raise exception 'Resposta vazia.';
  end if;
  select * into c from public.convites where token = p_token for update;
  if not found or c.cancelado then
    raise exception 'Este link não vale mais. Peça um novo ao comprador da ZR3.';
  end if;
  if c.expira_em < now() then
    raise exception 'Este link venceu. Peça um novo ao comprador da ZR3.';
  end if;
  select doc into d from public.cotacoes where id = c.cotacao_id for update;
  if d is null or jsonb_typeof(d -> 'fornecedores' -> c.forn_id) is distinct from 'object' then
    raise exception 'Esta cotação não está mais aberta para você. Fale com o comprador da ZR3.';
  end if;
  if coalesce(d ->> 'status', 'cotando') <> 'cotando' then
    raise exception 'A ZR3 já encerrou esta cotação.';
  end if;

  -- só itens que existem na cotação; preço número >= 0 ou vazio
  for k in select e.key from jsonb_each(coalesce(d -> 'itens', '{}'::jsonb)) e where jsonb_typeof(e.value) = 'object' loop
    total := total + 1;
    v := p_resp -> 'precos' -> k;
    if v is null or jsonb_typeof(v) = 'null' then
      precos := precos || jsonb_build_object(k, null);
    elsif jsonb_typeof(v) = 'number' then
      n := round((v #>> '{}')::numeric, 4);
      if n < 0 or n > 100000000 then raise exception 'Preço fora do normal num dos itens.'; end if;
      precos := precos || jsonb_build_object(k, n);
      cotados := cotados + 1;
    else
      raise exception 'Preço inválido num dos itens.';
    end if;
    marcas := marcas || jsonb_build_object(k, left(btrim(coalesce(p_resp -> 'marcas' ->> k, '')), 120));
  end loop;

  v := p_resp -> 'frete';
  if v is not null and jsonb_typeof(v) = 'number' then
    frete := round((v #>> '{}')::numeric, 2);
    if frete < 0 or frete > 100000000 then raise exception 'Frete fora do normal.'; end if;
  end if;

  nomeInf := left(btrim(coalesce(p_resp ->> 'nomeInformado', '')), 150);
  vend    := left(btrim(coalesce(p_resp ->> 'vendedor', '')), 80);
  fone    := left(btrim(coalesce(p_resp ->> 'telefone', '')), 40);
  forn := jsonb_build_object(
    'nomeInformado', nomeInf, 'vendedor', vend, 'telefone', fone,
    'contato', nullif(concat_ws(' · ', nullif(vend, ''), nullif(fone, '')), ''),
    'pagamento', left(btrim(coalesce(p_resp ->> 'pagamento', '')), 120),
    'entrega',   left(btrim(coalesce(p_resp ->> 'entrega', '')), 120),
    'validade',  left(btrim(coalesce(p_resp ->> 'validade', '')), 60),
    'obsForn',   left(btrim(coalesce(p_resp ->> 'obs', '')), 1000),
    'frete', frete, 'marcas', marcas, 'respondeuEm', now(), 'viaLink', true);
  -- o nome padronizado é do comprador: o do fornecedor só entra se a coluna estiver sem nome
  if coalesce(btrim(d -> 'fornecedores' -> c.forn_id ->> 'nome'), '') = '' and nomeInf <> '' then
    forn := forn || jsonb_build_object('nome', nomeInf);
  end if;

  txt := format('%s preencheu pelo link: %s de %s itens com preço%s',
                coalesce(nullif(nomeInf, ''), nullif(d -> 'fornecedores' -> c.forn_id ->> 'nome', ''), 'Fornecedor'),
                cotados, total, case when c.respostas > 0 then ' (corrigiu)' else '' end);
  hist := coalesce(d -> 'historico', '[]'::jsonb)
          || jsonb_build_array(jsonb_build_object('em', now(), 'texto', txt, 'por', null, 'porNome', 'Fornecedor'));
  if jsonb_array_length(hist) > 60 then
    select jsonb_agg(e order by i) into hist
      from jsonb_array_elements(hist) with ordinality t(e, i)
     where i > jsonb_array_length(hist) - 60;
  end if;

  update public.cotacoes
     set doc = public.jsonb_merge_deep(doc, jsonb_build_object(
                 'fornecedores', jsonb_build_object(c.forn_id, forn),
                 'precos', jsonb_build_object(c.forn_id, precos),
                 'historico', hist,
                 'atualizadoEm', now())),
         atualizado_em = now()
   where id = c.cotacao_id;
  update public.convites
     set respondido_em = now(), respostas = respostas + 1, visto_em = coalesce(visto_em, now())
   where token = p_token;

  return public.convite_ler(p_token);
end $$;

revoke execute on function public.convite_ler(text) from public;
revoke execute on function public.convite_responder(text, jsonb) from public;
grant execute on function public.convite_ler(text) to anon, authenticated;
grant execute on function public.convite_responder(text, jsonb) to anon, authenticated;
