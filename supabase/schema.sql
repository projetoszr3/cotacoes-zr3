-- =====================================================================
-- Cotações ZR3 — banco de dados no Supabase
-- Cole este arquivo inteiro no "SQL Editor" do projeto e clique em Run.
-- Pode rodar de novo sem problema: nada é apagado.
-- =====================================================================

-- 1) Tabela das cotações -------------------------------------------------
-- Cada cotação é um documento JSON (itens, fornecedores, preços, escolha,
-- aprovações, anexos e histórico), no mesmo formato do protótipo.
create table if not exists public.cotacoes (
  id             text primary key,
  doc            jsonb not null,
  criado_em      timestamptz not null default now(),
  atualizado_em  timestamptz not null default now()
);

-- Para o "Excluir" chegar na hora às outras telas abertas
alter table public.cotacoes replica identity full;

-- 2) Permissões: só quem tem login lê e grava -----------------------------
alter table public.cotacoes enable row level security;
-- projetos novos do Supabase podem vir sem "Grant API access" automático: libera só p/ quem tem login
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.cotacoes to authenticated;
revoke all on public.cotacoes from anon;

drop policy if exists "equipe le cotacoes"     on public.cotacoes;
drop policy if exists "equipe cria cotacoes"   on public.cotacoes;
drop policy if exists "equipe altera cotacoes" on public.cotacoes;
drop policy if exists "equipe apaga cotacoes"  on public.cotacoes;

create policy "equipe le cotacoes"     on public.cotacoes for select to authenticated using (true);
create policy "equipe cria cotacoes"   on public.cotacoes for insert to authenticated with check (true);
create policy "equipe altera cotacoes" on public.cotacoes for update to authenticated using (true) with check (true);
create policy "equipe apaga cotacoes"  on public.cotacoes for delete to authenticated using (true);

-- 3) Alteração parcial (um preço, uma aprovação…) sem apagar o resto -------
-- Junta o "patch" no documento: objetos se misturam campo a campo;
-- qualquer outro valor (número, texto, lista, null) substitui.
create or replace function public.jsonb_merge_deep(a jsonb, b jsonb)
returns jsonb language plpgsql immutable as $$
declare
  k text;
  v jsonb;
  r jsonb;
begin
  if a is null or jsonb_typeof(a) <> 'object' or jsonb_typeof(b) <> 'object' then
    return b;
  end if;
  r := a;
  for k, v in select key, value from jsonb_each(b) loop
    if jsonb_typeof(v) = 'object' and jsonb_typeof(r -> k) = 'object' then
      r := jsonb_set(r, array[k], public.jsonb_merge_deep(r -> k, v));
    else
      r := jsonb_set(r, array[k], v, true);
    end if;
  end loop;
  return r;
end $$;

-- Grava a alteração numa única operação (a linha fica travada durante o UPDATE,
-- então duas pessoas lançando preços ao mesmo tempo não se atropelam).
create or replace function public.cotacao_patch(p_id text, p_patch jsonb)
returns jsonb language plpgsql security invoker as $$
declare
  novo jsonb;
begin
  update public.cotacoes
     set doc = public.jsonb_merge_deep(doc, p_patch),
         atualizado_em = now()
   where id = p_id
  returning doc into novo;
  if not found then
    raise exception 'A cotação % não existe mais.', p_id;
  end if;
  return novo;
end $$;

revoke execute on function public.cotacao_patch(text, jsonb) from anon, public;
grant  execute on function public.cotacao_patch(text, jsonb) to authenticated;

-- 4) Atualização ao vivo entre as telas abertas ----------------------------
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'cotacoes'
  ) then
    alter publication supabase_realtime add table public.cotacoes;
  end if;
end $$;

-- 5) Pasta dos PDFs de orçamento (privada) --------------------------------
insert into storage.buckets (id, name, public, file_size_limit)
values ('anexos', 'anexos', false, 33554432)  -- 32 MB por arquivo
on conflict (id) do nothing;

drop policy if exists "equipe le anexos"    on storage.objects;
drop policy if exists "equipe envia anexos" on storage.objects;
drop policy if exists "equipe apaga anexos" on storage.objects;

create policy "equipe le anexos"    on storage.objects for select to authenticated using (bucket_id = 'anexos');
create policy "equipe envia anexos" on storage.objects for insert to authenticated with check (bucket_id = 'anexos');
create policy "equipe apaga anexos" on storage.objects for delete to authenticated using (bucket_id = 'anexos');
