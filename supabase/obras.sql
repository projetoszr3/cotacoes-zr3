-- =====================================================================
-- Cotações ZR3 — lista oficial das obras
-- Rode no Supabase > SQL Editor DEPOIS do orcamento.sql e do equipe.sql.
-- Pode rodar de novo sem problema: não apaga obra nenhuma.
--
-- Antes, a obra só existia quando se importava o orçamento dela. Agora a obra
-- é cadastrada aqui (no site, tela "Equipe e obras", só o dev) e pode existir
-- sem orçamento. O orçamento continua ligado pelo mesmo obra_id: importar o
-- orçamento de uma obra cria ou atualiza a obra.
-- Usada em: botões de obra da Nova cotação, obra_id da equipe, nome da obra na tela.
-- =====================================================================

create table if not exists public.obras (
  obra_id   text primary key,                 -- ex.: g8, dualite (o mesmo de public.orcamentos.obra_id)
  nome      text not null,
  ativa     boolean not null default true,    -- desativada: some da Nova cotação; cotações antigas continuam
  criado_em timestamptz not null default now()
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

-- cadastrar, renomear, desativar ou reativar obra: só o dev (tela "Equipe e obras")
create or replace function public.obra_salvar(p_obra_id text, p_nome text, p_ativa boolean default true)
returns void language plpgsql security definer set search_path = public as $$
declare
  oid text := lower(btrim(coalesce(p_obra_id, '')));
begin
  perform public.so_dev();
  if oid !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then
    raise exception 'Código de obra inválido: use letras minúsculas, números e hífen.';
  end if;
  if nullif(btrim(coalesce(p_nome, '')), '') is null then
    raise exception 'Escreva o nome da obra.';
  end if;
  insert into public.obras (obra_id, nome, ativa) values (oid, btrim(p_nome), coalesce(p_ativa, true))
  on conflict (obra_id) do update set nome = excluded.nome, ativa = excluded.ativa;
end $$;

revoke execute on function public.obra_salvar(text, text, boolean) from public, anon;
grant  execute on function public.obra_salvar(text, text, boolean) to authenticated;
revoke execute on function public.obra_do_orcamento() from public, anon, authenticated;

notify pgrst, 'reload schema';
