-- Cotações ZR3 — arrumação automática do Drive, a cada 2 minutos.
-- Rodar 1 vez no SQL Editor do Supabase, DEPOIS de atualizar a função "drive".
--
-- O relógio (pg_cron) chama a função drive?acao=auto a cada 2 min. Ela pega os PDFs e fotos soltos e fora do padrão
-- em "02 Cotações" de cada obra, lê, acha a cotação em andamento (itens + quantidades, a mesma regra do "+" do site)
-- e põe o nome padrão. Cópia idêntica de arquivo que já está no padrão vai para a lixeira do Drive.
--
-- A senha da chamada é sorteada aqui e fica só no banco (tabela sem acesso pelo site); a função confere lendo a tabela.
-- Desligar:      update public.drive_auto set ligado = false;
-- Última rodada: select ultima_em, ultimo from public.drive_auto;
-- Tirar tudo:    select cron.unschedule('zr3-drive-auto'); drop table public.drive_auto;

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

create table if not exists public.drive_auto (
  id          int primary key default 1 check (id = 1),
  segredo     text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  ligado      boolean not null default true,
  rodando_ate timestamptz,          -- trava: duas rodadas não andam juntas
  ultima_em   timestamptz,
  ultimo      jsonb                 -- resumo da última rodada (o que renomeou, o que foi para a lixeira, o que ficou)
);
alter table public.drive_auto enable row level security;   -- sem política: só a função (service_role) lê e grava
revoke all on public.drive_auto from anon, authenticated;
insert into public.drive_auto (id) values (1) on conflict (id) do nothing;

-- o relógio (se já existir, troca)
select cron.unschedule(jobid) from cron.job where jobname = 'zr3-drive-auto';
select cron.schedule('zr3-drive-auto', '*/2 * * * *', $job$
  select net.http_post(
    url := 'https://zgaqhmmagtnkdgnduwfs.supabase.co/functions/v1/drive?acao=auto',
    headers := jsonb_build_object('content-type', 'application/json',
                                  'x-zr3-auto', (select segredo from public.drive_auto where id = 1)),
    body := '{}'::jsonb,
    timeout_milliseconds := 150000)
  where (select ligado from public.drive_auto where id = 1);
$job$);

-- conferência: tem de aparecer 1 linha, active = true
select jobid, jobname, schedule, active from cron.job where jobname = 'zr3-drive-auto';
