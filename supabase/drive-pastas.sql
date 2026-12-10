-- =====================================================================
-- Cotações ZR3 — código da obra (P15) para as pastas do Google Drive
-- Rode no Supabase > SQL Editor ANTES de publicar a função "drive" nova e o site.
-- Só para quem já tem o obras.sql instalado. O obras.sql novo já traz tudo isto;
-- rodar os dois (em qualquer ordem) dá no mesmo.
-- Pode rodar de novo sem problema: não apaga obra e não troca código já preenchido.
-- Também guarda de qual arquivo do Drive veio cada importação de planilha (orçamento e histórico).
--
-- O que muda:
--   * coluna "codigo" em public.obras (ex.: P15), o mesmo código dos empreendimentos
--     no servidor da empresa. A pasta da obra no Drive fica "P15 - Studio G8" e os
--     arquivos "P15-COT-025 - …". Obra sem código: pasta "<nome>", arquivos "COT-025 - …".
--   * já preenche G8 = P15, Dualité = P13 e Artus = P11 (só se estiver vazio)
--   * obra_salvar ganha p_codigo (o dev muda na tela "Equipe e obras").
--     Chamada sem p_codigo continua valendo e não mexe no código.
--   * orcamentos.drive_id e uau_importacoes.drive_id: de qual arquivo do Drive veio cada
--     importação de planilha (00 Orçamento da obra · 00 Base/Histórico UAU). Os dados não mudam.
-- =====================================================================

alter table public.obras add column if not exists codigo text;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'obras_codigo_formato' and conrelid = 'public.obras'::regclass) then
    alter table public.obras add constraint obras_codigo_formato check (codigo is null or codigo ~ '^P[0-9]{2,3}$');
  end if;
end $$;
create unique index if not exists obras_codigo_unico on public.obras (codigo) where codigo is not null;

-- códigos das obras que já estão no sistema (só se ainda não têm código e ninguém usa o código)
update public.obras o set codigo = v.cod
  from (values ('g8', 'P15'), ('dualite', 'P13'), ('artus', 'P11')) as v(oid, cod)
 where o.obra_id = v.oid and o.codigo is null
   and not exists (select 1 from public.obras x where x.codigo = v.cod);

-- cadastrar, renomear, desativar, reativar obra ou mudar o código: só o dev (tela "Equipe e obras")
-- p_codigo: null = não mexe no código; '' = tira o código; 'P15' = grava (P e 2 ou 3 números)
drop function if exists public.obra_salvar(text, text, boolean);
create or replace function public.obra_salvar(p_obra_id text, p_nome text, p_ativa boolean default true, p_codigo text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  oid  text := lower(btrim(coalesce(p_obra_id, '')));
  cod  text := nullif(upper(btrim(coalesce(p_codigo, ''))), '');
  dono text;
begin
  perform public.so_dev();
  if oid !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then
    raise exception 'Código de obra inválido: use letras minúsculas, números e hífen.';
  end if;
  if nullif(btrim(coalesce(p_nome, '')), '') is null then
    raise exception 'Escreva o nome da obra.';
  end if;
  if cod is not null and cod !~ '^P[0-9]{2,3}$' then
    raise exception 'Código da obra inválido: use P e 2 ou 3 números (ex.: P15).';
  end if;
  if cod is not null then
    select nome into dono from public.obras where codigo = cod and obra_id <> oid limit 1;
    if found then
      raise exception 'O código % já é da obra %.', cod, dono;
    end if;
  end if;
  insert into public.obras (obra_id, nome, ativa, codigo) values (oid, btrim(p_nome), coalesce(p_ativa, true), cod)
  on conflict (obra_id) do update set nome = excluded.nome, ativa = excluded.ativa,
    codigo = case when p_codigo is null then public.obras.codigo else excluded.codigo end;
end $$;

revoke execute on function public.obra_salvar(text, text, boolean, text) from public, anon;
grant  execute on function public.obra_salvar(text, text, boolean, text) to authenticated;

-- Planilhas no Drive: de qual arquivo veio cada importação (os DADOS continuam nas tabelas de sempre)
--   orçamento da obra (.xlsm) → orcamentos.drive_id · histórico do UAU (.xlsx) → uau_importacoes.drive_id
alter table public.orcamentos add column if not exists drive_id text;
alter table if exists public.uau_importacoes add column if not exists drive_id text;

-- importar o orçamento guarda também o drive_id (o mesmo que o orcamento.sql novo)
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

notify pgrst, 'reload schema';
