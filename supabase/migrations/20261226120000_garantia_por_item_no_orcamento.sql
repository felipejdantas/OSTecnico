-- Garantia por produto no orçamento (26/12/2026).
-- Bug: o orçamento 117 (placa-mãe VX MBB250, 300 dias no cadastro) saía com a
-- garantia padrão da loja (90 dias). quote_items não tinha warranty_days, então
-- o link público, o PDF e a conversão em OS nunca viam a garantia do produto.
-- Mesmo padrão de service_order_items e sale_items: a garantia é copiada do
-- cadastro quando o item entra; vazia/0 = garantia padrão da loja.

alter table public.quote_items add column if not exists warranty_days integer;

-- Gatilho: vale para todo caminho que grava itens (tela, bot do Telegram via
-- criar_rascunho_orcamento, duplicação), sem depender de cada um lembrar.
create or replace function public.quote_item_default_warranty()
returns trigger language plpgsql set search_path to 'public' as $$
begin
  if new.warranty_days is null and new.product_id is not null then
    select nullif(p.warranty_days, 0) into new.warranty_days from products p where p.id = new.product_id;
  end if;
  return new;
end $$;

create or replace trigger trg_quote_item_default_warranty
  before insert on public.quote_items
  for each row execute function public.quote_item_default_warranty();

-- Itens já gravados: puxa do cadastro atual do produto.
update public.quote_items qi
   set warranty_days = nullif(p.warranty_days, 0)
  from public.products p
 where p.id = qi.product_id and qi.warranty_days is null and coalesce(p.warranty_days, 0) > 0;

-- Link público: manda a garantia de cada item (o PublicBudget já sabe mostrar).
create or replace function public.get_public_quote(p_token uuid)
 returns table(id uuid, quote_number integer, quote_date date, valid_until date, equipment text, notes text, status text, converted_to text, discount_type text, discount_value numeric, other_costs numeric, approved_at timestamp with time zone, customer_name text, company_name text, company_cnpj text, company_address text, company_phone text, company_email text, company_pix_key text, company_bank_details text, company_warranty_days integer, company_warranty_text text, items jsonb, services jsonb)
 language sql
 security definer
 set search_path to 'public'
as $function$
  select q.id, q.quote_number, q.quote_date, q.valid_until,
         q.equipment, q.notes, q.status, q.converted_to,
         q.discount_type, q.discount_value, q.other_costs,
         q.approved_at,
         c.name,
         cs.company_name, cs.cnpj, cs.address, cs.phone, cs.email,
         cs.pix_key, cs.bank_details, cs.warranty_days, cs.warranty_text,
         coalesce((
           select jsonb_agg(jsonb_build_object('name', qi.product_name, 'quantity', qi.quantity, 'unit_price', qi.unit_price, 'warranty_days', qi.warranty_days))
           from quote_items qi where qi.quote_id = q.id
         ), '[]'::jsonb),
         coalesce((
           select jsonb_agg(jsonb_build_object('name', qs.service_name, 'description', qs.description, 'quantity', qs.quantity, 'price', qs.price))
           from quote_services qs where qs.quote_id = q.id
         ), '[]'::jsonb)
  from quotes q
  left join customers c on c.id = q.customer_id
  left join company_settings cs on cs.user_id = q.user_id
  where q.signature_token = p_token;
$function$;

-- Resumo usado pelo bot do Telegram / n8n: garantia efetiva de cada item.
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
    'garantia_loja_dias', (select warranty_days from company_settings where user_id = q.user_id limit 1),
    'itens', coalesce((select jsonb_agg(jsonb_build_object('nome', qi.product_name, 'qtd', qi.quantity, 'preco', qi.unit_price,
                 'garantia_dias', coalesce(nullif(qi.warranty_days, 0), (select warranty_days from company_settings where user_id = q.user_id limit 1))))
               from quote_items qi where qi.quote_id = q.id), '[]'),
    'servicos', coalesce((select jsonb_agg(jsonb_build_object('nome', service_name, 'qtd', quantity, 'preco', price)) from quote_services where quote_id = q.id), '[]'))
  from quotes q left join customers cu on cu.id = q.customer_id
  where q.id = p_quote_id;
$function$;

-- Conversão em OS: a peça leva a garantia do orçamento.
create or replace function public.converter_orcamento_os(p_quote_id uuid)
 returns jsonb
 language plpgsql
 set search_path to 'public'
as $function$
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

  insert into service_order_items (service_order_id, product_id, product_name, quantity, unit_price, warranty_days)
  select v_os.id, product_id, product_name, quantity, unit_price, warranty_days from quote_items where quote_id = v.id;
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
end $function$;
