-- =====================================================================
-- Cotações ZR3 — orçamento prévio (etapa 0, antes das 8 etapas)
-- Rode no Supabase > SQL Editor ANTES de publicar o site novo.
-- Só para quem já tem o equipe.sql instalado: troca a regra de criar cotação e as
-- funções cotacao_patch e cotacao_etapa pelas versões com o orçamento prévio.
-- O equipe.sql novo já traz tudo isto; rodar os dois (em qualquer ordem) dá no mesmo.
-- Pode rodar de novo sem problema: não apaga cotação nem pessoa da equipe.
--
-- O que muda:
--   * status previo (Compras cotando) e previo_ok (preços prontos, esperando a data);
--     previo_cancelado (cancelado com motivo, sai da lista); sem aprovação e sem OC
--   * a obra (engenheiro) cria orçamento prévio só da obra dela; sem obra_id, de qualquer obra
--   * no prévio, Compras/diretoria/dev mudam preço e item como na montagem
--   * "Comprar agora" (previo ou previo_ok → cotando): a mesma cotação vai para a etapa 1
--     e os preços do prévio viram a revisão anterior de cada fornecedor
-- =====================================================================

-- 1) Quem cria cotação ------------------------------------------------------------------
drop policy if exists "escritorio cria cotacoes" on public.cotacoes;
-- Compras, diretoria e dev criam cotação (etapa 1) ou orçamento prévio (etapa 0).
-- A obra só cria orçamento prévio, e só da obra dela (sem obra_id: de qualquer obra).
create policy "escritorio cria cotacoes" on public.cotacoes for insert to authenticated
  with check (
    (public.meu_papel() in ('compras', 'diretoria', 'dev') and coalesce(doc ->> 'status', 'cotando') in ('cotando', 'previo'))
    or (public.meu_papel() = 'obra' and doc ->> 'status' = 'previo'
        and nullif(doc ->> 'obraId', '') is not null
        and (public.minha_obra() is null or doc ->> 'obraId' = public.minha_obra())));

-- 2) Alteração parcial: no prévio, preço e item mudam como na montagem --------------------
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

-- 3) Mudança de etapa: etapas do prévio e "Comprar agora" ------------------------------------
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

revoke execute on function public.cotacao_patch(text, jsonb)  from public, anon;
revoke execute on function public.cotacao_etapa(text, text, text, jsonb, text) from public, anon;
grant  execute on function public.cotacao_patch(text, jsonb)  to authenticated;
grant  execute on function public.cotacao_etapa(text, text, text, jsonb, text) to authenticated;

notify pgrst, 'reload schema';
