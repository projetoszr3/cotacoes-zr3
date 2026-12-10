-- =====================================================================
-- Cotações ZR3 — código da obra (P15) para as pastas do Google Drive
-- Rode no Supabase > SQL Editor ANTES de publicar a função "drive" nova e o site.
-- Só para quem já tem o obras.sql instalado. O obras.sql novo já traz tudo isto;
-- rodar os dois (em qualquer ordem) dá no mesmo.
-- Pode rodar de novo sem problema: não apaga obra e não troca código já preenchido.
--
-- O que muda:
--   * coluna "codigo" em public.obras (ex.: P15), o mesmo código dos empreendimentos
--     no servidor da empresa. A pasta da obra no Drive fica "P15 - Studio G8" e os
--     arquivos "P15-COT-025 - …". Obra sem código: pasta "<nome>", arquivos "COT-025 - …".
--   * já preenche G8 = P15, Dualité = P13 e Artus = P11 (só se estiver vazio)
--   * obra_salvar ganha p_codigo (o dev muda na tela "Equipe e obras").
--     Chamada sem p_codigo continua valendo e não mexe no código.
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

notify pgrst, 'reload schema';
