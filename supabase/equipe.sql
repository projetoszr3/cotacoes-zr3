-- =====================================================================
-- Cotações ZR3 — equipe (quem é quem) e as 8 etapas da compra
-- Rode no Supabase > SQL Editor LOGO DEPOIS do schema.sql.
-- Pode rodar de novo sem problema: não apaga ninguém da equipe nem cotação.
--
-- Papéis:
--   compras        monta a cotação, faz a ordem de compra (OC) e o pedido
--   diretoria      a única que aprova a cotação (etapa 2) e a OC (etapa 5);
--                  também pode montar como Compras
--   dev            desenvolvedor: pode tudo, em qualquer obra (inclusive aprovar,
--                  confirmar chegada e cuidar da equipe e das obras no site)
--   gerente_obras  vê tudo e confirma a chegada do material em qualquer obra
--   obra           confirma a chegada do material; com obra_id, só vê e só
--                  confirma a obra dele; sem obra_id, todas as obras.
--                  Também pede orçamento prévio (só da obra dele; sem obra_id, de qualquer obra)
--
-- Orçamento prévio (etapa 0, antes das 8): status previo (Compras cotando), previo_ok
-- (preços prontos, esperando a data de comprar) e previo_cancelado. Sem aprovação e sem OC.
-- "Comprar agora" leva a mesma cotação para cotando (etapa 1): os preços do prévio viram
-- a revisão anterior de cada fornecedor ("antes x" no mapa).
-- Login sem linha nesta tabela: só olha, não muda nada.
--
-- Esta tabela só muda pelo SQL Editor ou, no site, pela tela "Equipe e obras" (só dev).
-- Cada pessoa lê só a própria linha; o dev lê todas.
-- Como dar o papel a um login: veja o README.md, parte "Equipe e papéis".
-- =====================================================================

-- 1) Quem é quem ------------------------------------------------------------
create table if not exists public.equipe (
  user_id   uuid primary key references auth.users(id) on delete cascade,
  usuario   text unique,                 -- o que a pessoa digita no login (ex.: maria)
  nome      text not null,               -- aparece na tela, nas aprovações e no histórico
  cargo     text,                        -- texto livre (ex.: Engenheiro); aparece junto do nome
  papel     text not null,
  obra_id   text,                        -- só p/ papel obra: id da obra (o mesmo de public.orcamentos.obra_id); vazio = todas
  criado_em timestamptz not null default now()
);
alter table public.equipe add column if not exists usuario text;
alter table public.equipe add column if not exists cargo text;
alter table public.equipe add column if not exists obra_id text;
-- login pelo Cheki (supabase/cheki.sql): acesso bloqueado pelo Pedro, ou vencido (o login pelo
-- Cheki vale até a meia-noite). false/vazio = como sempre (login antigo, sem prazo).
alter table public.equipe add column if not exists bloqueado boolean not null default false;
alter table public.equipe add column if not exists valido_ate timestamptz;
-- papéis aceitos (refeito sempre, para incluir papel novo numa tabela que já existe)
alter table public.equipe drop constraint if exists equipe_papel_check;
alter table public.equipe add constraint equipe_papel_check check (papel in ('compras','diretoria','gerente_obras','obra','dev'));

alter table public.equipe enable row level security;
grant usage on schema public to authenticated;
grant select on public.equipe to authenticated;
revoke insert, update, delete, truncate on public.equipe from authenticated;
revoke all on public.equipe from anon;

-- 2) Funções de apoio (rodam com permissão do dono, mas só olham o próprio login) --
-- linha bloqueada ou vencida (login pelo Cheki) não vale; o papel dev não vence
-- (o mesmo texto está no cheki.sql: mude os dois juntos)
create or replace function public.meu_papel()
returns text language sql stable security definer set search_path = public as $$
  select papel from public.equipe
   where user_id = auth.uid() and not bloqueado
     and (valido_ate is null or valido_ate > now() or papel = 'dev')
$$;

create or replace function public.minha_obra()
returns text language sql stable security definer set search_path = public as $$
  select nullif(btrim(obra_id), '') from public.equipe
   where user_id = auth.uid() and papel = 'obra' and not bloqueado
     and (valido_ate is null or valido_ate > now())
$$;

-- nome + cargo, para o histórico (há pessoas com o mesmo primeiro nome)
create or replace function public.meu_nome()
returns text language sql stable security definer set search_path = public, auth as $$
  select coalesce(
           nullif(btrim(e.nome), '') || coalesce(' (' || nullif(btrim(e.cargo), '') || ')', ''),
           nullif(btrim(u.raw_user_meta_data ->> 'nome'), ''),
           split_part(u.email, '@', 1))
    from auth.users u left join public.equipe e on e.user_id = u.id
   where u.id = auth.uid()
$$;

-- palavras de um nome de obra, como o site faz (sem acento, sem palavras comuns)
create or replace function public.palavras_obra(s text)
returns text[] language sql immutable set search_path = public as $$
  with w as (
    select x from regexp_split_to_table(
             translate(lower(coalesce(s, '')), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'),
             '[^a-z0-9]+') x
     where x <> ''
    union
    select m[1] from regexp_split_to_table(
             translate(lower(coalesce(s, '')), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'),
             '[^a-z0-9]+') y,
           regexp_matches(y, '(\d+)', 'g') m
     where y ~ '[a-z]' and y ~ '\d'
  )
  select coalesce(array_agg(distinct x), '{}') from w
   where x not in ('de','da','do','das','dos','para','com','em','e','a','o','x','c','p','ou','na','no','tipo','ref',
                   'residencial','obra','material','materiais','studio','edificio','scp','ltda','me','zr3',
                   'empreendimentos','administradora','bens','comercial','marketing','r0','r1','r2','r3')
$$;

-- obra da cotação: a gravada pelo site no envio para aprovação ou, em cotação antiga,
-- a obra (public.obras, com o nome da planilha do orçamento, se houver) com mais palavras
-- em comum com "obra" e "empresa" do mapa. Sem obras.sql, usa só os orçamentos.
create or replace function public.cotacao_obra(d jsonb)
returns text language plpgsql stable security definer set search_path = public as $$
declare
  r   text := nullif(d ->> 'obraId', '');
  alvo text[] := public.palavras_obra(concat_ws(' ', d ->> 'obra', d ->> 'empresa'));
begin
  if r is not null then return r; end if;
  begin
    select o.obra_id into r
      from public.obras o
      left join public.orcamentos x on x.obra_id = o.obra_id,
           lateral (select count(*) n from unnest(public.palavras_obra(concat_ws(' ', o.nome, x.nome_planilha))) p where p = any (alvo)) c
     where c.n > 0
     order by c.n desc, o.nome
     limit 1;
    return r;
  exception when undefined_table then
    null;   -- obras.sql ainda não rodou: vale a lista dos orçamentos
  end;
  select o.obra_id into r
    from public.orcamentos o,
         lateral (select count(*) n from unnest(public.palavras_obra(concat_ws(' ', o.nome, o.nome_planilha))) p where p = any (alvo)) c
   where c.n > 0
   order by c.n desc, o.nome
   limit 1;
  return r;
exception when undefined_table then
  return null;   -- orcamento.sql ainda não rodou
end $$;

-- quem vê a cotação: todo mundo com login, menos o papel obra preso a outra obra
create or replace function public.pode_ver_cotacao(d jsonb)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare
  pap text := public.meu_papel();
  ob  text;
begin
  if pap is distinct from 'obra' then return true; end if;
  ob := public.minha_obra();
  if ob is null then return true; end if;
  return public.cotacao_obra(d) is not distinct from ob;
end $$;

-- quem confirma chegada nesta cotação
create or replace function public.pode_confirmar(d jsonb)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare
  pap text := public.meu_papel();
begin
  if pap in ('gerente_obras', 'dev') then return true; end if;
  if pap = 'obra' then return public.pode_ver_cotacao(d); end if;
  return false;
end $$;

-- leitura da equipe: cada um a própria linha; o dev, todas
drop policy if exists "cada um le a propria linha" on public.equipe;
drop policy if exists "equipe le a propria linha ou dev le todas" on public.equipe;
create policy "equipe le a propria linha ou dev le todas" on public.equipe for select to authenticated
  using (user_id = auth.uid() or public.meu_papel() = 'dev');

-- 3) Regras da tabela cotacoes (trocam as antigas, em que todo login podia tudo) --------
-- Antes, qualquer login gravava direto na tabela. Agora toda alteração passa por
-- cotacao_patch ou cotacao_etapa, que conferem o papel de quem grava.
-- Também limpa o que a versão antiga do schema.sql deixa se for rodada de novo por
-- cima: as 4 regras "equipe ... cotacoes", o grant de update e o cotacao_patch antigo
-- (security invoker), que é trocado logo abaixo pelo novo (security definer).
drop policy if exists "equipe le cotacoes"     on public.cotacoes;
drop policy if exists "equipe cria cotacoes"   on public.cotacoes;
drop policy if exists "equipe altera cotacoes" on public.cotacoes;
drop policy if exists "equipe apaga cotacoes"  on public.cotacoes;
drop policy if exists "le cotacoes conforme a obra" on public.cotacoes;
drop policy if exists "compras cria cotacoes"       on public.cotacoes;
drop policy if exists "escritorio apaga cotacoes"   on public.cotacoes;
drop policy if exists "escritorio cria cotacoes"    on public.cotacoes;

create policy "le cotacoes conforme a obra" on public.cotacoes for select to authenticated
  using (public.pode_ver_cotacao(doc));
-- Compras, diretoria e dev criam cotação (etapa 1) ou orçamento prévio (etapa 0).
-- A obra só cria orçamento prévio, e só da obra dela (sem obra_id: de qualquer obra).
create policy "escritorio cria cotacoes" on public.cotacoes for insert to authenticated
  with check (
    (public.meu_papel() in ('compras', 'diretoria', 'dev') and coalesce(doc ->> 'status', 'cotando') in ('cotando', 'previo'))
    or (public.meu_papel() = 'obra' and doc ->> 'status' = 'previo'
        and nullif(doc ->> 'obraId', '') is not null
        and (public.minha_obra() is null or doc ->> 'obraId' = public.minha_obra())));
create policy "escritorio apaga cotacoes" on public.cotacoes for delete to authenticated
  using (public.meu_papel() in ('compras', 'diretoria', 'dev'));
-- sem regra de UPDATE: ninguém grava direto; só pelas funções abaixo
revoke update on public.cotacoes from authenticated;

-- 4) Alteração parcial (preço, item, nº da OC, chegada…) -------------------------------
create or replace function public.cotacao_patch(p_id text, p_patch jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  pap  text := public.meu_papel();
  d    jsonb;
  st   text;
  k    text;
  v    jsonb;
  novo jsonb;
  tot  integer;
  cheg integer;
  algum boolean;
begin
  if pap is null then
    raise exception 'Seu login ainda não tem acesso liberado. Peça para o Pedro liberar.';
  end if;
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    raise exception 'Alteração vazia.';
  end if;
  select doc into d from public.cotacoes where id = p_id for update;
  if not found or not public.pode_ver_cotacao(d) then
    raise exception 'A cotação % não existe mais.', p_id;
  end if;
  st := coalesce(d ->> 'status', 'cotando');
  if p_patch ?| array['status', 'aprovacoes', 'devolucao'] then
    raise exception 'A etapa só muda pelos botões de etapa.';
  end if;

  for k, v in select key, value from jsonb_each(p_patch) loop
    continue when k in ('historico', 'atualizadoEm');
    if pap in ('obra', 'gerente_obras') then
      -- obra: só a chegada do material (etapas 7 e 8)
      if k in ('entregas', 'notas') and st in ('pedido', 'entrega', 'concluida') and public.pode_confirmar(d) then
        continue;
      end if;
      raise exception 'O seu acesso só confirma a chegada do material, depois do pedido feito.';
    end if;
    -- compras, diretoria e dev
    if k = 'entregas' then
      if pap = 'dev' and st in ('pedido', 'entrega', 'concluida') then
        continue;
      end if;
      raise exception 'Só a obra confirma a chegada do material, depois do pedido feito.';
    end if;
    -- dados do orçamento prévio (comprar em…): só enquanto é prévio
    if k = 'previo' and st not in ('previo', 'previo_ok') then
      raise exception 'Os dados do orçamento prévio só mudam enquanto ele é prévio.';
    end if;
    -- orçamento prévio (previo, previo_ok): preço e item mudam como na montagem
    if st not in ('cotando', 'previo', 'previo_ok') then
      if k in ('precos', 'escolha') then
        raise exception 'A cotação já saiu da montagem: preço e escolha não mudam mais. Para mudar, reabra a cotação.';
      end if;
      if k = 'itens' and exists (
           select 1 from jsonb_each(v) e
            where jsonb_typeof(e.value) <> 'object'
               or exists (select 1 from jsonb_object_keys(e.value) x where x <> 'orcCodigo')) then
        raise exception 'A cotação já saiu da montagem: os itens não mudam mais. Para mudar, reabra a cotação.';
      end if;
      if k = 'fornecedores' and exists (
           select 1 from jsonb_each(v) e
            where jsonb_typeof(e.value) <> 'object'
               or exists (select 1 from jsonb_object_keys(e.value) x
                           where x not in ('oc', 'ocAnexos', 'pedidoEm', 'previsao', 'pedido'))) then
        raise exception 'A cotação já saiu da montagem: os fornecedores não mudam mais. Para mudar, reabra a cotação.';
      end if;
    end if;
  end loop;

  novo := public.jsonb_merge_deep(d, p_patch);

  -- etapa 8: a situação sai do que já chegou (tudo = concluída; parte = entrega parcial)
  if p_patch ? 'entregas' then
    select count(*),
           count(*) filter (where q.ch >= q.qt),
           bool_or(q.ch > 0)
      into tot, cheg, algum
      from (select case when jsonb_typeof(novo -> 'entregas' -> i.key -> 'qtd') = 'number'
                        then (novo -> 'entregas' -> i.key ->> 'qtd')::numeric else 0 end as ch,
                   case when jsonb_typeof(i.value -> 'quant') = 'number'
                        then (i.value ->> 'quant')::numeric else 0 end as qt
              from jsonb_each(coalesce(novo -> 'itens', '{}'::jsonb)) i
             where jsonb_typeof(i.value) = 'object') q;
    novo := jsonb_set(novo, '{status}', to_jsonb(
      case when tot > 0 and cheg = tot then 'concluida'
           when coalesce(algum, false) then 'entrega'
           else 'pedido' end));
  end if;

  update public.cotacoes set doc = novo, atualizado_em = now() where id = p_id;
  return novo;
end $$;

-- 5) Mudança de etapa: confere quem pode, carimba nome e hora e grava no histórico ---------
create or replace function public.cotacao_etapa(p_id text, p_de text, p_para text,
                                                p_extra jsonb default '{}'::jsonb, p_texto text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  pap    text := public.meu_papel();
  d      jsonb;
  atual  text;
  ok     boolean;
  quem   jsonb;
  motivo text;
  patch  jsonb;
  hist   jsonb;
  fk     text;     -- orçamento prévio → cotação: fornecedor da vez
  fv     jsonb;
  antes  jsonb;
  nrev   integer;
  fpat   jsonb := '{}'::jsonb;
  ppat   jsonb := '{}'::jsonb;
begin
  if pap is null then
    raise exception 'Seu login ainda não tem acesso liberado. Peça para o Pedro liberar.';
  end if;
  select doc into d from public.cotacoes where id = p_id for update;
  if not found or not public.pode_ver_cotacao(d) then
    raise exception 'A cotação % não existe mais.', p_id;
  end if;
  atual := coalesce(d ->> 'status', 'cotando');
  if atual <> coalesce(p_de, '') then
    raise exception 'Esta cotação mudou de etapa enquanto você olhava. Confira e tente de novo.';
  end if;
  p_extra := coalesce(p_extra, '{}'::jsonb);
  motivo := nullif(btrim(coalesce(p_extra ->> 'motivo', '')), '');

  ok := case
    -- montar (compras, e também diretoria e dev); aprovar (só diretoria e dev)
    when atual = 'cotando'      and p_para = 'aprovacao'    then pap in ('compras', 'diretoria', 'dev')
    when atual = 'aprovacao'    and p_para = 'aprovada'     then pap in ('diretoria', 'dev')
    when atual = 'aprovacao'    and p_para = 'cotando'      then pap in ('compras', 'diretoria', 'dev')
    when atual = 'aprovada'     and p_para = 'cotando'      then pap in ('compras', 'diretoria', 'dev')
    when atual in ('aprovada', 'oc') and p_para = 'oc_aprovacao' then pap in ('compras', 'diretoria', 'dev')
    when atual = 'oc_aprovacao' and p_para = 'oc_aprovada'  then pap in ('diretoria', 'dev')
    when atual = 'oc_aprovacao' and p_para = 'oc'           then pap in ('compras', 'diretoria', 'dev')
    when atual = 'oc_aprovada'  and p_para = 'oc'           then pap in ('compras', 'diretoria', 'dev')
    when atual = 'oc_aprovada'  and p_para = 'pedido'       then pap in ('compras', 'diretoria', 'dev')
    when atual = 'pedido'       and p_para = 'oc_aprovada'  then pap in ('compras', 'diretoria', 'dev') and coalesce(d -> 'entregas', '{}'::jsonb) = '{}'::jsonb
    -- orçamento prévio (etapa 0): só Compras, diretoria e dev; a obra que pediu só olha
    when atual = 'previo'       and p_para = 'previo_ok'    then pap in ('compras', 'diretoria', 'dev')
    when atual = 'previo_ok'    and p_para = 'previo'       then pap in ('compras', 'diretoria', 'dev')
    when atual in ('previo', 'previo_ok') and p_para = 'previo_cancelado' then pap in ('compras', 'diretoria', 'dev')
    when atual = 'previo_cancelado' and p_para = 'previo'   then pap in ('compras', 'diretoria', 'dev')
    when atual in ('previo', 'previo_ok') and p_para = 'cotando' then pap in ('compras', 'diretoria', 'dev')   -- "Comprar agora"
    else false end;
  if not coalesce(ok, false) then
    raise exception 'O seu acesso não deixa levar esta cotação de "%" para "%".', atual, p_para;
  end if;
  if p_para = 'previo_cancelado' and motivo is null then
    raise exception 'Escreva o motivo do cancelamento.';
  end if;
  if pap = 'diretoria' and atual in ('aprovacao', 'oc_aprovacao') and p_para in ('cotando', 'oc') and motivo is null then
    raise exception 'Escreva o motivo da devolução.';
  end if;

  quem  := jsonb_build_object('em', now(), 'por', auth.uid(), 'porNome', public.meu_nome());
  patch := jsonb_build_object('status', p_para, 'atualizadoEm', now());
  if p_para = 'aprovacao' then
    patch := patch || jsonb_build_object('aprovacoes', jsonb_build_object('cotacao', null), 'devolucao', null);
    if jsonb_typeof(p_extra -> 'escolha') = 'object' then
      patch := patch || jsonb_build_object('escolha', p_extra -> 'escolha');
    end if;
  elsif p_para = 'aprovada' then
    patch := patch || jsonb_build_object('aprovacoes', jsonb_build_object('cotacao', quem));
  elsif p_para = 'cotando' then
    patch := patch || jsonb_build_object('aprovacoes', jsonb_build_object('cotacao', null, 'oc', null, 'departamento', null, 'diretoria', null));
  elsif p_para = 'oc_aprovacao' then
    patch := patch || jsonb_build_object('aprovacoes', jsonb_build_object('oc', null), 'devolucao', null);
  elsif p_para = 'oc_aprovada' then
    if atual = 'oc_aprovacao' then
      patch := patch || jsonb_build_object('aprovacoes', jsonb_build_object('oc', quem));
    end if;
  elsif p_para = 'oc' then
    patch := patch || jsonb_build_object('aprovacoes', jsonb_build_object('oc', null));
  end if;
  -- obra da cotação (para o engenheiro só ver a obra dele): o site manda ao enviar para aprovação
  if p_para in ('aprovacao', 'oc_aprovacao') and jsonb_typeof(p_extra -> 'obraId') = 'string' then
    patch := patch || jsonb_build_object('obraId', p_extra -> 'obraId');
  end if;
  -- devolução da diretoria (ou do dev, com motivo): fica o motivo para Compras ver
  if atual in ('aprovacao', 'oc_aprovacao') and p_para in ('cotando', 'oc')
     and (pap = 'diretoria' or (pap = 'dev' and motivo is not null)) then
    patch := patch || jsonb_build_object('devolucao', quem || jsonb_build_object('etapa', atual, 'motivo', left(motivo, 1000)));
  end if;

  -- orçamento prévio: cancelar (com motivo) e reabrir
  if p_para = 'previo_cancelado' then
    patch := patch || jsonb_build_object('previo', jsonb_build_object('cancelamento', quem || jsonb_build_object('motivo', left(motivo, 1000))));
  elsif atual = 'previo_cancelado' and p_para = 'previo' then
    patch := patch || jsonb_build_object('previo', jsonb_build_object('cancelamento', null));
  end if;
  -- "Comprar agora": a mesma cotação vai para a etapa 1. Os preços do prévio viram a revisão
  -- anterior de cada fornecedor (f.rev / f.revisoes, como o "Recarregar orçamento do fornecedor")
  -- e os campos ficam vazios para a cotação de verdade; o mapa mostra "antes x".
  if atual in ('previo', 'previo_ok') and p_para = 'cotando' then
    for fk, fv in select key, value from jsonb_each(coalesce(d -> 'fornecedores', '{}'::jsonb)) where jsonb_typeof(value) = 'object' loop
      select jsonb_object_agg(p.key, p.value) into antes
        from jsonb_each(case when jsonb_typeof(d -> 'precos' -> fk) = 'object' then d -> 'precos' -> fk else '{}'::jsonb end) p
       where jsonb_typeof(p.value) = 'number' and jsonb_typeof(d -> 'itens' -> p.key) = 'object';
      continue when antes is null;
      nrev := case when coalesce(fv ->> 'rev', '') ~ '^\d{1,6}$' then (fv ->> 'rev')::integer else 0 end + 1;
      fpat := fpat || jsonb_build_object(fk, jsonb_build_object('rev', nrev, 'revisoes',
                (case when jsonb_typeof(fv -> 'revisoes') = 'array' then fv -> 'revisoes' else '[]'::jsonb end)
                || jsonb_build_array(jsonb_build_object('n', nrev, 'em', now(), 'porNome', quem ->> 'porNome',
                                                        'arquivo', 'Orçamento prévio', 'previo', true, 'antes', antes))));
      ppat := ppat || jsonb_build_object(fk, (select jsonb_object_agg(x, 'null'::jsonb) from jsonb_object_keys(antes) x));
    end loop;
    patch := patch || jsonb_build_object('fornecedores', fpat, 'precos', ppat,
               'escolha', coalesce((select jsonb_object_agg(e, 'null'::jsonb) from jsonb_object_keys(
                            case when jsonb_typeof(d -> 'escolha') = 'object' then d -> 'escolha' else '{}'::jsonb end) e), '{}'::jsonb),
               'previo', jsonb_build_object('convertidoEm', now(), 'convertidoPorNome', quem ->> 'porNome'));
  end if;

  hist := coalesce(d -> 'historico', '[]'::jsonb)
          || jsonb_build_array(quem || jsonb_build_object('texto',
               left(coalesce(nullif(btrim(p_texto), ''), format('Mudou a etapa de %s para %s', atual, p_para)), 1200)));
  if jsonb_array_length(hist) > 60 then
    select jsonb_agg(e order by i) into hist
      from jsonb_array_elements(hist) with ordinality t(e, i)
     where i > jsonb_array_length(hist) - 60;
  end if;
  patch := patch || jsonb_build_object('historico', hist);

  update public.cotacoes
     set doc = public.jsonb_merge_deep(doc, patch), atualizado_em = now()
   where id = p_id
  returning doc into d;
  return d;
end $$;

-- 6) Tela "Equipe e obras" (só dev) -----------------------------------------------------
-- O login (e-mail e senha) continua sendo criado no painel do Supabase. Aqui só se dá o papel.
-- Usuário sem @ vira <usuario>@zr3.local (o mesmo domínio de DOMINIO_USUARIO no js/app.js).
create or replace function public.so_dev()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if public.meu_papel() is distinct from 'dev' then
    raise exception 'Só o desenvolvedor mexe na equipe e nas obras.';
  end if;
end $$;

create or replace function public.equipe_confere(p_papel text, p_obra text)
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if p_papel is null or p_papel not in ('compras','diretoria','gerente_obras','obra','dev') then
    raise exception 'Papel inválido.';
  end if;
  if p_obra is not null and p_papel <> 'obra' then
    raise exception 'Só o papel obra fica preso a uma obra.';
  end if;
  if p_obra is not null then
    begin
      if not exists (select 1 from public.obras where obra_id = p_obra) then
        raise exception 'Obra % não cadastrada.', p_obra;
      end if;
    exception when undefined_table then null;   -- obras.sql ainda não rodou
    end;
  end if;
end $$;

create or replace function public.equipe_dar_acesso(p_usuario text, p_nome text, p_cargo text, p_papel text, p_obra text default null)
returns void language plpgsql security definer set search_path = public, auth as $$
declare
  em  text := lower(btrim(coalesce(p_usuario, '')));
  uid uuid;
  usu text;
begin
  perform public.so_dev();
  if em = '' or nullif(btrim(coalesce(p_nome, '')), '') is null then raise exception 'Preencha o usuário e o nome.'; end if;
  p_obra := nullif(btrim(coalesce(p_obra, '')), '');
  perform public.equipe_confere(p_papel, p_obra);
  if position('@' in em) = 0 then em := em || '@zr3.local'; end if;
  select id into uid from auth.users where lower(email) = em;
  if uid is null then
    raise exception 'Não existe login % no Supabase. Crie primeiro em Authentication → Users → Add user.', em;
  end if;
  if uid = auth.uid() and p_papel <> 'dev' then raise exception 'Você tiraria o seu próprio acesso de desenvolvedor.'; end if;
  usu := case when em like '%@zr3.local' then split_part(em, '@', 1) else null end;
  insert into public.equipe (user_id, usuario, nome, cargo, papel, obra_id)
  values (uid, usu, btrim(p_nome), nullif(btrim(coalesce(p_cargo, '')), ''), p_papel, p_obra)
  on conflict (user_id) do update
    set usuario = coalesce(excluded.usuario, public.equipe.usuario), nome = excluded.nome, cargo = excluded.cargo,
        papel = excluded.papel, obra_id = excluded.obra_id;
end $$;

create or replace function public.equipe_mudar(p_user_id uuid, p_nome text, p_cargo text, p_papel text, p_obra text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.so_dev();
  if nullif(btrim(coalesce(p_nome, '')), '') is null then raise exception 'O nome não pode ficar vazio.'; end if;
  p_obra := nullif(btrim(coalesce(p_obra, '')), '');
  perform public.equipe_confere(p_papel, p_obra);
  if p_user_id = auth.uid() and p_papel <> 'dev' then raise exception 'Você tiraria o seu próprio acesso de desenvolvedor.'; end if;
  update public.equipe
     set nome = btrim(p_nome), cargo = nullif(btrim(coalesce(p_cargo, '')), ''), papel = p_papel, obra_id = p_obra
   where user_id = p_user_id;
  if not found then raise exception 'Essa pessoa não está mais na equipe.'; end if;
end $$;

create or replace function public.equipe_tirar(p_user_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.so_dev();
  if p_user_id = auth.uid() then raise exception 'Você não pode tirar o seu próprio acesso.'; end if;
  delete from public.equipe where user_id = p_user_id;
end $$;

-- 7) Quem pode chamar o quê -----------------------------------------------------------
revoke execute on function public.meu_papel()                 from public, anon;
revoke execute on function public.minha_obra()                from public, anon;
revoke execute on function public.meu_nome()                  from public, anon;
revoke execute on function public.palavras_obra(text)         from public, anon;
revoke execute on function public.cotacao_obra(jsonb)         from public, anon;
revoke execute on function public.pode_ver_cotacao(jsonb)     from public, anon;
revoke execute on function public.pode_confirmar(jsonb)       from public, anon;
revoke execute on function public.cotacao_patch(text, jsonb)  from public, anon;
revoke execute on function public.cotacao_etapa(text, text, text, jsonb, text) from public, anon;
grant  execute on function public.meu_papel()                 to authenticated;
grant  execute on function public.minha_obra()                to authenticated;
grant  execute on function public.meu_nome()                  to authenticated;
grant  execute on function public.palavras_obra(text)         to authenticated;
grant  execute on function public.cotacao_obra(jsonb)         to authenticated;
grant  execute on function public.pode_ver_cotacao(jsonb)     to authenticated;
grant  execute on function public.pode_confirmar(jsonb)       to authenticated;
grant  execute on function public.cotacao_patch(text, jsonb)  to authenticated;
grant  execute on function public.cotacao_etapa(text, text, text, jsonb, text) to authenticated;
revoke execute on function public.so_dev()                                      from public, anon;
revoke execute on function public.equipe_confere(text, text)                    from public, anon;
revoke execute on function public.equipe_dar_acesso(text, text, text, text, text) from public, anon;
revoke execute on function public.equipe_mudar(uuid, text, text, text, text)    from public, anon;
revoke execute on function public.equipe_tirar(uuid)                            from public, anon;
grant  execute on function public.so_dev()                                      to authenticated;
grant  execute on function public.equipe_confere(text, text)                    to authenticated;
grant  execute on function public.equipe_dar_acesso(text, text, text, text, text) to authenticated;
grant  execute on function public.equipe_mudar(uuid, text, text, text, text)    to authenticated;
grant  execute on function public.equipe_tirar(uuid)                            to authenticated;

notify pgrst, 'reload schema';
