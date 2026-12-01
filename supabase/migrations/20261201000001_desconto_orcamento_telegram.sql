-- Central de Orcamentos: desconto pelo bot do Telegram (01/12/2026)
-- O orcamento ja tinha discount_type/discount_value (quote_total desconta e a
-- conversao em OS copia para a aba de desconto da OS). Faltava o bot conseguir gravar.

create or replace function public.aplicar_desconto_orcamento(
  p_quote_id uuid, p_tipo text, p_valor numeric)
returns jsonb
language plpgsql
set search_path to 'public'
as $$
declare
  v_quote quotes%rowtype;
  v_tipo text := case lower(coalesce(trim(p_tipo), ''))
                   when 'percent' then 'percent' when 'percentual' then 'percent' when '%' then 'percent'
                   else 'fixed' end;
  v_valor numeric := round(coalesce(p_valor, 0), 2);
  v_subtotal numeric;
begin
  select * into v_quote from quotes where id = p_quote_id;
  if not found then
    return jsonb_build_object('status', 'nao_encontrado');
  end if;
  if v_quote.status not in ('rascunho', 'aberto', 'em_negociacao') then
    return jsonb_build_object('status', 'status_nao_permite', 'status_atual', v_quote.status);
  end if;
  if v_quote.approved_at is not null then
    return jsonb_build_object('status', 'ja_aprovado');
  end if;

  v_subtotal := coalesce((select sum(quantity * unit_price) from quote_items where quote_id = p_quote_id), 0)
              + coalesce((select sum(quantity * price) from quote_services where quote_id = p_quote_id), 0);

  if v_valor < 0 then
    return jsonb_build_object('status', 'valor_invalido', 'motivo', 'desconto negativo');
  end if;
  if v_tipo = 'percent' and v_valor > 100 then
    return jsonb_build_object('status', 'valor_invalido', 'motivo', 'percentual acima de 100');
  end if;
  if v_tipo = 'fixed' and v_valor > v_subtotal then
    return jsonb_build_object('status', 'valor_invalido', 'motivo', 'desconto maior que o subtotal', 'subtotal', v_subtotal);
  end if;

  update quotes set discount_type = v_tipo, discount_value = v_valor where id = p_quote_id;

  return jsonb_build_object('status', 'ok', 'situacao', v_quote.status, 'quote_id', p_quote_id, 'quote_number', v_quote.quote_number,
    'subtotal', v_subtotal, 'desconto_tipo', v_tipo, 'desconto_valor', v_valor,
    'total', public.quote_total(p_quote_id));
end $$;

revoke execute on function public.aplicar_desconto_orcamento(uuid, text, numeric) from public, anon, authenticated;
grant execute on function public.aplicar_desconto_orcamento(uuid, text, numeric) to service_role;

-- Resumo passa a trazer subtotal e desconto (previa no Telegram e mensagem ao cliente)
create or replace function public.resumo_orcamento(p_quote_id uuid)
returns jsonb
language sql
stable
set search_path to 'public'
as $function$
  select jsonb_build_object(
    'quote_id', q.id, 'quote_number', q.quote_number, 'status', q.status, 'token', q.signature_token,
    'cliente', coalesce(cu.name, q.guest_name), 'phone', public.norm_phone(coalesce(cu.phone, q.guest_phone)),
    'equipamento', q.equipment, 'problema', nullif(trim(q.notes), ''), 'validade', q.valid_until, 'total', public.quote_total(q.id),
    'subtotal', coalesce((select sum(quantity * unit_price) from quote_items where quote_id = q.id), 0)
              + coalesce((select sum(quantity * price) from quote_services where quote_id = q.id), 0),
    'desconto_tipo', coalesce(q.discount_type, 'fixed'), 'desconto_valor', coalesce(q.discount_value, 0),
    'enviado_em', q.enviado_em, 'acompanhamentos', q.acompanhamentos_enviados,
    'itens', coalesce((select jsonb_agg(jsonb_build_object('nome', product_name, 'qtd', quantity, 'preco', unit_price)) from quote_items where quote_id = q.id), '[]'),
    'servicos', coalesce((select jsonb_agg(jsonb_build_object('nome', service_name, 'qtd', quantity, 'preco', price)) from quote_services where quote_id = q.id), '[]'))
  from quotes q left join customers cu on cu.id = q.customer_id
  where q.id = p_quote_id;
$function$;
