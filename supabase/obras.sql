-- =====================================================================
-- Cotações ZR3 — lista oficial das obras
-- Rode no Supabase > SQL Editor DEPOIS do orcamento.sql e do equipe.sql.
-- Pode rodar de novo sem problema: não apaga obra nenhuma.
--
-- Antes, a obra só existia quando se importava o orçamento dela. Agora a obra
-- é cadastrada aqui (no site, tela "Equipe e obras", só o dev) e pode existir
-- sem orçamento. O orçamento continua ligado pelo mesmo obra_id: importar o
-- orçamento de uma obra cria ou atualiza a obra.
-- Usada em: botões de obra da Nova cotação, obra_id da equipe, nome da obra na tela,
-- e o código (P15) no nome das pastas e dos arquivos do Google Drive.
-- =====================================================================

create table if not exists public.obras (
  obra_id   text primary key,                 -- ex.: g8, dualite (o mesmo de public.orcamentos.obra_id)
  nome      text not null,
  ativa     boolean not null default true,    -- desativada: some da Nova cotação; cotações antigas continuam
  criado_em timestamptz not null default now(),
  codigo    text                              -- P15: código do empreendimento (pastas do Drive); vazio = sem código
);

alter table public.obras enable row level security;
grant usage on schema public to authenticated;
grant select on public.obras to authenticated;
revoke insert, update, delete, truncate on public.obras from authenticated;
revoke all on public.obras from anon;
drop policy if exists "todos leem as obras" on public.obras;
create policy "todos leem as obras" on public.obras for select to authenticated using (true);

-- obras que já têm orçamento importado entram na lista
insert into public.obras (obra_id, nome)
select obra_id, nome from public.orcamentos
on conflict (obra_id) do nothing;

-- importar orçamento cria ou atualiza a obra (e reativa, se estava desativada)
create or replace function public.obra_do_orcamento()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.obras (obra_id, nome) values (new.obra_id, new.nome)
  on conflict (obra_id) do update set nome = excluded.nome, ativa = true;
  return new;
end $$;
drop trigger if exists orcamento_cria_obra on public.orcamentos;
create trigger orcamento_cria_obra after insert or update of nome on public.orcamentos
  for each row execute function public.obra_do_orcamento();

-- código da obra (P15) para as pastas do Google Drive (o mesmo que o drive-pastas.sql faz num banco já instalado)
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

revoke execute on function public.obra_do_orcamento() from public, anon, authenticated;

notify pgrst, 'reload schema';
