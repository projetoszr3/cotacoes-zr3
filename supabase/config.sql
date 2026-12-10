-- Configurações da equipe (por enquanto só o link da pasta "Drive de compras").
-- Fica no banco, e não no código, porque o repositório é público.
-- Rode no Supabase > SQL Editor depois do schema.sql. Pode rodar de novo sem perder nada.

create table if not exists public.config (
  chave    text primary key,              -- drive_compras
  valor    text,
  por_nome text,
  em       timestamptz not null default now()
);

alter table public.config enable row level security;
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.config to authenticated;
revoke all on public.config from anon;
drop policy if exists "equipe config" on public.config;
create policy "equipe config" on public.config for all to authenticated using (true) with check (true);

notify pgrst, 'reload schema';
