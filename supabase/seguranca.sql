-- Segurança (revisão de 14/12/2026): cada papel só lê e grava o que usa na tela.
-- Rode no Supabase > SQL Editor depois dos outros arquivos. Pode rodar de novo sem perder nada.
-- Não apaga nem muda nenhum dado: só troca regras de acesso (RLS) e uma função de checagem.
--
-- Papéis: compras, diretoria e dev = escritório (montam, importam, mexem em tudo);
--         gerente_obras = vê preços e confirma chegada; obra = só a obra dela, sem preços.
--         Login sem papel (ou com o acesso do Cheki vencido) não vê nada.
begin;

-- 0) Quem é do escritório -------------------------------------------------------------
create or replace function public.do_escritorio()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.meu_papel() in ('compras', 'diretoria', 'dev'), false)
$$;
create or replace function public.tem_papel()
returns boolean language sql stable security definer set search_path = public as $$
  select public.meu_papel() is not null
$$;
revoke execute on function public.do_escritorio() from public, anon;
revoke execute on function public.tem_papel()     from public, anon;
grant  execute on function public.do_escritorio() to authenticated;
grant  execute on function public.tem_papel()     to authenticated;

-- 1) Login sem papel não vê cotação nenhuma ---------------------------------------------
create or replace function public.pode_ver_cotacao(d jsonb)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare
  pap text := public.meu_papel();
  ob  text;
begin
  if pap is null then return false; end if;                 -- antes: login sem papel via tudo
  if pap is distinct from 'obra' then return true; end if;
  ob := public.minha_obra();
  if ob is null then return true; end if;
  return public.cotacao_obra(d) is not distinct from ob;
end $$;

-- 2) Links do fornecedor: só o escritório vê, cria e cancela ------------------------------
--    (antes qualquer login lia os códigos dos links e podia trocar preço de fornecedor)
drop policy if exists "equipe cuida dos convites"     on public.convites;
drop policy if exists "escritorio le convites"        on public.convites;
drop policy if exists "escritorio cria convites"      on public.convites;
drop policy if exists "escritorio altera convites"    on public.convites;
drop policy if exists "escritorio apaga convites"     on public.convites;
create policy "escritorio le convites" on public.convites for select to authenticated
  using (public.do_escritorio());
create policy "escritorio cria convites" on public.convites for insert to authenticated
  with check (public.do_escritorio()
              and exists (select 1 from public.cotacoes c where c.id = cotacao_id));
create policy "escritorio altera convites" on public.convites for update to authenticated
  using (public.do_escritorio()) with check (public.do_escritorio());
create policy "escritorio apaga convites" on public.convites for delete to authenticated
  using (public.do_escritorio());

-- 3) Histórico do UAU: lê quem vê preço; importa e apaga só o escritório --------------------
drop policy if exists "equipe le compras"       on public.compras_uau;
drop policy if exists "equipe importa compras"  on public.compras_uau;
drop policy if exists "equipe apaga compras"    on public.compras_uau;
drop policy if exists "precos le compras"       on public.compras_uau;
drop policy if exists "escritorio importa compras" on public.compras_uau;
drop policy if exists "escritorio apaga compras"   on public.compras_uau;
create policy "precos le compras" on public.compras_uau for select to authenticated
  using (public.meu_papel() in ('compras', 'diretoria', 'gerente_obras', 'dev'));
create policy "escritorio importa compras" on public.compras_uau for insert to authenticated
  with check (public.do_escritorio());
create policy "escritorio apaga compras" on public.compras_uau for delete to authenticated
  using (public.do_escritorio());

drop policy if exists "equipe ve importacoes"      on public.uau_importacoes;
drop policy if exists "precos le importacoes"      on public.uau_importacoes;
drop policy if exists "escritorio mexe importacoes" on public.uau_importacoes;
create policy "precos le importacoes" on public.uau_importacoes for select to authenticated
  using (public.meu_papel() in ('compras', 'diretoria', 'gerente_obras', 'dev'));
create policy "escritorio mexe importacoes" on public.uau_importacoes for all to authenticated
  using (public.do_escritorio()) with check (public.do_escritorio());

-- 4) Orçamento da obra e de-para: todos com papel leem; só o escritório grava -----------------
do $$
declare t text; pol text;
begin
  foreach t in array array['orcamentos', 'orcamento_itens', 'depara_ic'] loop
    foreach pol in array array['equipe orcamentos', 'equipe orcamento itens', 'equipe depara',
                               'todos leem', 'escritorio grava', 'escritorio altera', 'escritorio apaga'] loop
      execute format('drop policy if exists %I on public.%I', pol, t);
    end loop;
    execute format('create policy "todos leem" on public.%I for select to authenticated using (public.tem_papel())', t);
    execute format('create policy "escritorio grava" on public.%I for insert to authenticated with check (public.do_escritorio())', t);
    execute format('create policy "escritorio altera" on public.%I for update to authenticated using (public.do_escritorio()) with check (public.do_escritorio())', t);
    execute format('create policy "escritorio apaga" on public.%I for delete to authenticated using (public.do_escritorio())', t);
  end loop;
end $$;

-- 5) Configurações (link do Drive de compras): todos com papel leem; só o escritório grava ---
--    e o link do Drive tem de ser mesmo do Google Drive (antes dava para pôr qualquer endereço)
drop policy if exists "equipe config"            on public.config;
drop policy if exists "todos leem config"        on public.config;
drop policy if exists "escritorio grava config"  on public.config;
create policy "todos leem config" on public.config for select to authenticated using (public.tem_papel());
create policy "escritorio grava config" on public.config for all to authenticated
  using (public.do_escritorio()) with check (public.do_escritorio());
alter table public.config drop constraint if exists config_drive_compras_link;
alter table public.config add constraint config_drive_compras_link
  check (chave <> 'drive_compras' or valor is null or valor = '' or valor ~ '^https://drive\.google\.com/') not valid;

-- 6) Anexos antigos no Supabase (bucket "anexos"): pasta = id da cotação --------------------
--    lê e envia quem vê a cotação; apaga o escritório, ou quem enviou o próprio arquivo
drop policy if exists "equipe le anexos"    on storage.objects;
drop policy if exists "equipe envia anexos" on storage.objects;
drop policy if exists "equipe apaga anexos" on storage.objects;
drop policy if exists "anexos: le quem ve a cotacao"   on storage.objects;
drop policy if exists "anexos: envia quem ve a cotacao" on storage.objects;
drop policy if exists "anexos: apaga escritorio ou dono" on storage.objects;
create policy "anexos: le quem ve a cotacao" on storage.objects for select to authenticated
  using (bucket_id = 'anexos' and exists (
    select 1 from public.cotacoes c where c.id = split_part(name, '/', 1) and public.pode_ver_cotacao(c.doc)));
create policy "anexos: envia quem ve a cotacao" on storage.objects for insert to authenticated
  with check (bucket_id = 'anexos' and public.tem_papel() and exists (
    select 1 from public.cotacoes c where c.id = split_part(name, '/', 1) and public.pode_ver_cotacao(c.doc)));
create policy "anexos: apaga escritorio ou dono" on storage.objects for delete to authenticated
  using (bucket_id = 'anexos' and (public.do_escritorio() or owner_id = auth.uid()::text));
update storage.buckets set public = false where id = 'anexos';

commit;

-- Conferência: deve listar as regras novas e nenhuma "equipe ..." com using (true)
select tablename, policyname, cmd from pg_policies
 where schemaname in ('public', 'storage')
   and tablename in ('convites', 'compras_uau', 'uau_importacoes', 'orcamentos', 'orcamento_itens', 'depara_ic', 'config', 'objects')
 order by tablename, policyname;
