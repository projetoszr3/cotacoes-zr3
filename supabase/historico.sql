-- Histórico de compras do UAU (relatório "Feedback de compras")
-- Rode uma vez no Supabase > SQL Editor, depois do schema.sql. Pode rodar de novo sem perder nada.
-- Os dados entram pelo botão "Histórico do UAU" do sistema (o comprador escolhe o .xlsx exportado do UAU).

-- 1) Compras: uma linha por item de ordem de compra ----------------------------
create table if not exists public.compras_uau (
  id           bigserial primary key,
  lote         text not null,            -- cada importação é um lote; a anterior é apagada no fim
  ic           text not null,            -- código do item no UAU (IC0035), sempre MAIÚSCULO
  descricao    text,
  unid         text,
  fornecedor_cod text,
  fornecedor   text,
  qtde         numeric,
  preco        numeric,                  -- "Comprado Preço Unit."
  total        numeric,                  -- "Comprado Total"
  emp          text,
  obra         text,                     -- código (13OMA)
  obra_nome    text,                     -- RESIDENCIAL DUALITÉ - OBRA (MATERIAL)
  empresa      text,
  data         date,                     -- "Data da compra"
  ordem        text,                     -- "Ordem de compra"
  cotacao      text,
  usuario      text,
  marca        text
);
create index if not exists compras_uau_ic_idx   on public.compras_uau (ic, unid, data desc);
create index if not exists compras_uau_lote_idx on public.compras_uau (lote);

-- 2) Registro de cada importação --------------------------------------------------
create table if not exists public.uau_importacoes (
  lote      text primary key,
  em        timestamptz not null default now(),
  por_nome  text,
  arquivo   text,
  linhas    integer,
  de        date,
  ate       date,
  concluida boolean not null default false,
  drive_id  text                           -- de qual arquivo do Google Drive veio (00 Base/Histórico UAU)
);
alter table public.uau_importacoes add column if not exists drive_id text;

-- 3) Permissões: só quem tem login ------------------------------------------------
alter table public.compras_uau     enable row level security;
alter table public.uau_importacoes enable row level security;
grant usage on schema public to authenticated;
grant select, insert, delete          on public.compras_uau     to authenticated;
grant select, insert, update, delete  on public.uau_importacoes to authenticated;
grant usage, select on sequence public.compras_uau_id_seq to authenticated;
revoke all on public.compras_uau, public.uau_importacoes from anon;

drop policy if exists "equipe le compras"     on public.compras_uau;
drop policy if exists "equipe importa compras" on public.compras_uau;
drop policy if exists "equipe apaga compras"  on public.compras_uau;
create policy "equipe le compras"      on public.compras_uau for select to authenticated using (true);
create policy "equipe importa compras" on public.compras_uau for insert to authenticated with check (true);
create policy "equipe apaga compras"   on public.compras_uau for delete to authenticated using (true);

drop policy if exists "equipe ve importacoes" on public.uau_importacoes;
create policy "equipe ve importacoes" on public.uau_importacoes for all to authenticated using (true) with check (true);

-- 4) Fim da importação: marca o lote novo como válido e apaga os anteriores ----------
create or replace function public.uau_concluir_importacao(p_lote text)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare n integer;
begin
  select count(*) into n from public.compras_uau where lote = p_lote;
  if n = 0 then
    raise exception 'Nenhuma linha do lote % chegou ao banco.', p_lote;
  end if;
  update public.uau_importacoes
     set concluida = true, linhas = n,
         de  = (select min(data) from public.compras_uau where lote = p_lote),
         ate = (select max(data) from public.compras_uau where lote = p_lote)
   where lote = p_lote;
  delete from public.compras_uau     where lote <> p_lote;
  delete from public.uau_importacoes where lote <> p_lote;
  return n;
end $$;
revoke execute on function public.uau_concluir_importacao(text) from anon, public;
grant  execute on function public.uau_concluir_importacao(text) to authenticated;

-- 5) Resumo por item para o mapa: última compra, melhor 12 meses, melhor 3 anos ------
--    Uma linha por IC + unidade (o UAU tem o mesmo IC em unidades diferentes, ex.: M e UN).
create or replace function public.historico_ics(p_ics text[])
returns table (ic text, unid text, n bigint, ultima jsonb, melhor12 jsonb, melhor36 jsonb, recentes jsonb)
language sql
stable
security invoker
set search_path = public
as $$
  with base as (
    select c.ic, coalesce(c.unid,'') as unid, c.data, c.fornecedor, c.preco, c.qtde, c.obra_nome
      from public.compras_uau c
     where c.ic = any (select upper(trim(x)) from unnest(p_ics) x)
       and c.preco > 0
  ),
  grupos as (select b.ic, b.unid, count(*) as n from base b group by b.ic, b.unid)
  select g.ic, g.unid, g.n,
    (select to_jsonb(x) from (select b.data, b.fornecedor, b.preco, b.qtde, b.obra_nome from base b
       where b.ic = g.ic and b.unid = g.unid order by b.data desc nulls last, b.preco limit 1) x),
    (select to_jsonb(x) from (select b.data, b.fornecedor, b.preco, b.qtde, b.obra_nome from base b
       where b.ic = g.ic and b.unid = g.unid and b.data >= current_date - interval '12 months'
       order by b.preco, b.data desc limit 1) x),
    (select to_jsonb(x) from (select b.data, b.fornecedor, b.preco, b.qtde, b.obra_nome from base b
       where b.ic = g.ic and b.unid = g.unid and b.data >= current_date - interval '36 months'
       order by b.preco, b.data desc limit 1) x),
    (select coalesce(jsonb_agg(x), '[]'::jsonb) from (select b.data, b.fornecedor, b.preco, b.qtde, b.obra_nome from base b
       where b.ic = g.ic and b.unid = g.unid order by b.data desc nulls last limit 8) x)
  from grupos g;
$$;
revoke execute on function public.historico_ics(text[]) from anon, public;
grant  execute on function public.historico_ics(text[]) to authenticated;
