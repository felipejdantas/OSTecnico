-- Central de Orcamentos - Etapa 1, ajustes da revisao de codigo (26/11/2026)

-- 1) Converter em OS: se o cliente ja aprovou o orcamento pelo link, a aprovacao passa
--    para a OS (o gatilho advance_status_on_budget_approval leva a 'em_reparo').
--    Sem aprovacao, a OS fica em 'aguardando_aprovacao' como qualquer OS nova com itens.
--    A aprovacao e gravada DEPOIS dos itens, porque inserir item zera a aprovacao
--    (trg_reset_approval_items).
create or replace function public.converter_orcamento_os(p_quote_id uuid)
returns jsonb language plpgsql set search_path = public as $$
declare v quotes%rowtype; v_customer uuid; v_os service_orders%rowtype; v_status text;
begin
  select * into v from quotes where id = p_quote_id for update;
  if v.id is null then raise exception 'orcamento nao encontrado'; end if;
  if v.status = 'convertido' then raise exception 'orcamento ja convertido'; end if;

  v_customer := v.customer_id;
  if v_customer is null then
    v_customer := (select customer_id from contatos where id = v.contato_id);
  end if;
  if v_customer is null then
    insert into customers (user_id, name, phone)
    values (v.user_id, coalesce(nullif(v.guest_name, ''), 'Cliente sem nome'), v.guest_phone)
    returning id into v_customer;
  end if;
  update contatos set customer_id = v_customer
   where user_id = v.user_id and customer_id is null
     and (id = v.contato_id or phone = public.norm_phone(v.guest_phone));

  insert into service_orders (user_id, customer_id, equipment, problem_description, discount_type, discount_value, freight, status)
  values (v.user_id, v_customer, coalesce(nullif(v.equipment, ''), 'Não especificado'), v.notes,
          coalesce(v.discount_type, 'fixed'), coalesce(v.discount_value, 0), coalesce(v.other_costs, 0), 'recebido')
  returning * into v_os;

  insert into service_order_items (service_order_id, product_id, product_name, quantity, unit_price)
  select v_os.id, product_id, product_name, quantity, unit_price from quote_items where quote_id = v.id;
  insert into service_order_services (service_order_id, service_id, service_name, description, quantity, price)
  select v_os.id, service_id, service_name, description, quantity, price from quote_services where quote_id = v.id;

  if v.approved_at is not null then
    update service_orders set budget_approved_at = v.approved_at where id = v_os.id;
  end if;
  select status into v_status from service_orders where id = v_os.id;

  update quotes set status = 'convertido', converted_to = 'os', converted_order_id = v_os.id,
         customer_id = v_customer, guest_name = null, guest_phone = null
   where id = v.id;
  return jsonb_build_object('os_id', v_os.id, 'os_number', v_os.os_number, 'customer_id', v_customer, 'os_status', v_status);
end $$;

-- 2) Mudar status:
--    - nao marca como enviado (so enviar_orcamento e o botao WhatsApp do app marcam);
--    - "me lembrar em" usa sempre o valor informado (permite limpar);
--    - sair de 'perdido' limpa motivo e detalhe;
--    - reabrir um perdido que ja tinha sido enviado recomeca o acompanhamento do zero.
create or replace function public.mudar_status_orcamento(
  p_quote_id uuid, p_status text, p_motivo text default null, p_detalhe text default null, p_data_retomar date default null)
returns jsonb language plpgsql set search_path = public as $$
declare v quotes%rowtype; v_reabrindo boolean;
begin
  select * into v from quotes where id = p_quote_id for update;
  if v.id is null then raise exception 'orcamento nao encontrado'; end if;
  if v.status = 'convertido' then raise exception 'orcamento ja convertido nao muda de status'; end if;
  if p_status = 'convertido' then raise exception 'use converter_orcamento_os para converter'; end if;
  if p_status not in ('aberto','em_negociacao','perdido') then raise exception 'status invalido: %', p_status; end if;
  if p_status = 'perdido' and p_motivo is null then raise exception 'informe o motivo da perda'; end if;
  v_reabrindo := v.status = 'perdido' and p_status <> 'perdido' and v.enviado_em is not null;

  update quotes set
    status = p_status,
    motivo_perda = case when p_status = 'perdido' then p_motivo end,
    motivo_detalhe = case when p_status = 'perdido' then p_detalhe end,
    data_retomar = case when p_status = 'perdido' then null else p_data_retomar end,
    enviado_em = case when v_reabrindo then now() else enviado_em end,
    acompanhamentos_enviados = case when v_reabrindo then 0 else acompanhamentos_enviados end,
    ultimo_acompanhamento_em = case when v_reabrindo then null else ultimo_acompanhamento_em end
  where id = p_quote_id;
  return public.resumo_orcamento(p_quote_id);
end $$;

-- 3) Resposta do cliente: o 2o update tambem casa cliente cadastrado (customer_id)
create or replace function public.registrar_resposta_cliente(p_user_id uuid, p_phone text)
returns integer language plpgsql set search_path = public as $$
declare v_phone text := public.norm_phone(p_phone); n integer;
begin
  update quotes q set status = 'em_negociacao', ultimo_contato_cliente_em = now()
   where q.user_id = p_user_id and q.status = 'aberto' and q.enviado_em is not null and q.enviado_em < now()
     and (public.norm_phone(q.guest_phone) = v_phone
          or q.contato_id in (select id from contatos where user_id = p_user_id and phone = v_phone)
          or q.customer_id in (select id from customers where user_id = p_user_id and public.norm_phone(phone) = v_phone));
  get diagnostics n = row_count;
  update quotes q set ultimo_contato_cliente_em = now()
   where q.user_id = p_user_id and q.status = 'em_negociacao'
     and (public.norm_phone(q.guest_phone) = v_phone
          or q.contato_id in (select id from contatos where user_id = p_user_id and phone = v_phone)
          or q.customer_id in (select id from customers where user_id = p_user_id and public.norm_phone(phone) = v_phone));
  return n;
end $$;
