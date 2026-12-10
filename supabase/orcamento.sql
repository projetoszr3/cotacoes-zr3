-- Orçamento das obras no mapa (coluna "ZR3 · Orçamento", como a coluna 173 ZR3 do mapa do UAU)
-- Rode no Supabase > SQL Editor depois do schema.sql. Pode rodar de novo sem perder nada.
-- As planilhas entram pelo botão "Orçamentos das obras" do sistema (aba Insumos, só MATERIAL:
-- mão de obra fica de fora porque não passa por compras).

-- 1) Uma linha por obra ---------------------------------------------------------------
create table if not exists public.orcamentos (
  obra_id      text primary key,          -- ex.: g8, dualite, artus
  nome         text not null,             -- ex.: Studio G8
  nome_planilha text,                     -- célula B11 da aba Insumos (Residencial G8 - R2)
  arquivo      text,
  data         date,                      -- célula B12 da aba Insumos
  importado_em timestamptz not null default now(),
  por_nome     text,
  itens        integer,
  total        numeric,
  drive_id     text                       -- de qual arquivo do Google Drive veio (00 Orçamento da obra); vazio = do computador sem Drive
);
alter table public.orcamentos add column if not exists drive_id text;

-- 2) Itens de material do orçamento (aba Insumos) ----------------------------------------
create table if not exists public.orcamento_itens (
  obra_id   text not null references public.orcamentos(obra_id) on delete cascade,
  codigo    text not null,                -- M.14.07
  grupo     text,
  descricao text,
  unid      text,
  preco     numeric,                      -- C.UNI.
  qtde      numeric,
  total     numeric,
  primary key (obra_id, codigo)
);

-- 3) Ligação IC do UAU -> código do orçamento (M.xx). O código M.xx é o mesmo nas 3 obras,
--    então a ligação vale para todas as cotações e todas as obras.
create table if not exists public.depara_ic (
  ic       text primary key,              -- IC2308 (maiúsculo)
  codigo   text not null,                 -- M.17.03.12
  por_nome text,
  em       timestamptz not null default now()
);

-- 4) Permissões: só quem tem login --------------------------------------------------------
alter table public.orcamentos      enable row level security;
alter table public.orcamento_itens enable row level security;
alter table public.depara_ic       enable row level security;
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.orcamentos, public.orcamento_itens, public.depara_ic to authenticated;
revoke all on public.orcamentos, public.orcamento_itens, public.depara_ic from anon;
drop policy if exists "equipe orcamentos" on public.orcamentos;
drop policy if exists "equipe orcamento itens" on public.orcamento_itens;
drop policy if exists "equipe depara" on public.depara_ic;
create policy "equipe orcamentos"      on public.orcamentos      for all to authenticated using (true) with check (true);
create policy "equipe orcamento itens" on public.orcamento_itens for all to authenticated using (true) with check (true);
create policy "equipe depara"          on public.depara_ic       for all to authenticated using (true) with check (true);

-- 5) Importa uma planilha inteira de uma vez (troca os itens daquela obra numa transação só) --
create or replace function public.orcamento_importar(p_obra jsonb, p_itens jsonb)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  oid text := lower(btrim(p_obra ->> 'obra_id'));
  n   integer;
begin
  if oid is null or oid = '' then raise exception 'Falta o nome da obra.'; end if;
  if p_itens is null or jsonb_typeof(p_itens) <> 'array' or jsonb_array_length(p_itens) = 0 then
    raise exception 'A planilha não tem itens de material.';
  end if;
  insert into public.orcamentos (obra_id, nome, nome_planilha, arquivo, data, importado_em, por_nome, drive_id)
  values (oid, btrim(p_obra ->> 'nome'), p_obra ->> 'nome_planilha', p_obra ->> 'arquivo',
          nullif(p_obra ->> 'data', '')::date, now(), p_obra ->> 'por_nome', nullif(p_obra ->> 'drive_id', ''))
  on conflict (obra_id) do update set
    nome = excluded.nome, nome_planilha = excluded.nome_planilha, arquivo = excluded.arquivo,
    data = excluded.data, importado_em = now(), por_nome = excluded.por_nome, drive_id = excluded.drive_id;
  delete from public.orcamento_itens where obra_id = oid;
  insert into public.orcamento_itens (obra_id, codigo, grupo, descricao, unid, preco, qtde, total)
  select distinct on (x.codigo) oid, x.codigo, x.grupo, x.descricao, x.unid, x.preco, x.qtde, x.total
    from jsonb_to_recordset(p_itens) as x(codigo text, grupo text, descricao text, unid text, preco numeric, qtde numeric, total numeric)
   where coalesce(btrim(x.codigo), '') <> ''
   order by x.codigo;
  get diagnostics n = row_count;
  update public.orcamentos
     set itens = n, total = (select coalesce(sum(total), 0) from public.orcamento_itens where obra_id = oid)
   where obra_id = oid;
  return n;
end $$;
revoke execute on function public.orcamento_importar(jsonb, jsonb) from anon, public;
grant  execute on function public.orcamento_importar(jsonb, jsonb) to authenticated;
