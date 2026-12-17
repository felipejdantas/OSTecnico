-- Auditoria 17/12/2026: link público da OS (/assinar/:token).
-- Antes: get_public_order* devolviam CPF, endereço, telefone e valores a quem tivesse só o token;
-- a trava de CPF existia só na tela. approve_public_budget aprovava só com o token.
-- Agora o banco exige o CPF/CNPJ do cliente (quando a OS tem cliente com documento), aceita a equipe
-- logada da própria assistência, e bloqueia o link por 1 hora após 5 documentos errados.

create table if not exists public.link_publico_tentativas (
    token uuid not null,
    criado_em timestamptz not null default now()
);
create index if not exists link_publico_tentativas_token_idx on public.link_publico_tentativas (token, criado_em);
alter table public.link_publico_tentativas enable row level security;
-- Sem policies: só as funções abaixo (SECURITY DEFINER) leem e gravam.

create or replace function public.link_publico_bloqueado(p_token uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    select count(*) >= 5 from public.link_publico_tentativas
    where token = p_token and criado_em > now() - interval '1 hour';
$$;

create or replace function public.os_publica_liberada(p_token uuid, p_document text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user uuid;
    v_customer uuid;
    v_cpf text;
    v_cnpj text;
    v_doc text := regexp_replace(coalesce(p_document, ''), '\D', '', 'g');
begin
    select so.user_id, so.customer_id,
           nullif(regexp_replace(coalesce(c.cpf, ''), '\D', '', 'g'), ''),
           nullif(regexp_replace(coalesce(c.cnpj, ''), '\D', '', 'g'), '')
      into v_user, v_customer, v_cpf, v_cnpj
      from public.service_orders so
      left join public.customers c on c.id = so.customer_id
     where so.signature_token = p_token;

    if not found then return false; end if;
    -- Venda rápida (sem cliente) ou cliente sem documento: não há o que conferir.
    if v_customer is null or (v_cpf is null and v_cnpj is null) then return true; end if;
    -- Equipe logada da própria assistência.
    if auth.uid() is not null and v_user = public.current_tenant_id() then return true; end if;

    if public.link_publico_bloqueado(p_token) then return false; end if;
    if v_doc <> '' and (v_doc = v_cpf or v_doc = v_cnpj) then return true; end if;

    if v_doc <> '' then
        insert into public.link_publico_tentativas (token) values (p_token);
        delete from public.link_publico_tentativas where criado_em < now() - interval '1 day';
    end if;
    return false;
end;
$$;
revoke all on function public.link_publico_bloqueado(uuid) from public, anon, authenticated;
revoke all on function public.os_publica_liberada(uuid, text) from public, anon, authenticated;

-- Conferência do documento na tela: avisa quando o link está bloqueado.
create or replace function public.verify_order_cpf(p_token uuid, p_document text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
    if public.link_publico_bloqueado(p_token) then
        raise exception 'Muitas tentativas com documento errado. Aguarde 1 hora ou fale com a assistência.'
            using errcode = 'P0001';
    end if;
    return public.os_publica_liberada(p_token, p_document);
end;
$$;

-- Dados da OS: só com documento certo (ou equipe / OS sem cliente).
drop function if exists public.get_public_order(uuid);
create function public.get_public_order(p_token uuid, p_document text default null)
 RETURNS TABLE(id uuid, os_number integer, created_at timestamp with time zone, entry_date date, estimated_completion_date date, completed_date date, brand text, equipment_type text, equipment text, serial_number text, problem_description text, technician_observation text, status text, physical_condition jsonb, operating_condition jsonb, technical_tests jsonb, accessories_received jsonb, photos jsonb, client_signed_at timestamp with time zone, client_signature_url text, technician_name text, customer_name text, customer_cpf text, customer_phone text, customer_email text, customer_address text, customer_number text, customer_cep text, customer_cnpj text, customer_company_name text, customer_trade_name text, customer_state_registration text, customer_municipal_registration text, discount_type text, discount_value numeric, freight numeric, urgency_fee numeric, budget_approved_at timestamp with time zone, items jsonb, services jsonb, warranty_days integer, warranty_notes text, company_name text, company_cnpj text, company_address text, company_phone text, company_email text, company_pix_key text, company_bank_details text, company_warranty_days integer, company_warranty_text text, company_terms_text text, company_technician_signature_url text)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select so.id, so.os_number, so.created_at, so.entry_date, so.estimated_completion_date, so.completed_date,
         so.brand, so.equipment_type, so.equipment, so.serial_number,
         so.problem_description, so.technician_observation, so.status, so.physical_condition, so.operating_condition,
         so.technical_tests, so.accessories_received, so.photos,
         so.client_signed_at, so.client_signature_url,
         t.name,
         coalesce(c.name, so.guest_name), c.cpf, coalesce(c.phone, so.guest_phone), c.email, c.address, c.number, c.cep,
         c.cnpj, c.company_name, c.trade_name, c.state_registration, c.municipal_registration,
         so.discount_type, so.discount_value, so.freight, so.urgency_fee, so.budget_approved_at,
         coalesce((
           select jsonb_agg(jsonb_build_object('name', soi.product_name, 'quantity', soi.quantity, 'unit_price', soi.unit_price, 'warranty_days', soi.warranty_days))
           from service_order_items soi where soi.service_order_id = so.id
         ), '[]'::jsonb),
         coalesce((
           select jsonb_agg(jsonb_build_object('name', sos.service_name, 'description', sos.description, 'quantity', sos.quantity, 'price', sos.price))
           from service_order_services sos where sos.service_order_id = so.id
         ), '[]'::jsonb),
         so.warranty_days, so.warranty_notes,
         cs.company_name, cs.cnpj, cs.address, cs.phone, cs.email, cs.pix_key, cs.bank_details,
         cs.warranty_days, cs.warranty_text, cs.terms_text,
         cs.default_technician_signature_url
  from service_orders so
  left join customers c on c.id = so.customer_id
  left join technicians t on t.id = so.technician_id
  left join company_settings cs on cs.user_id = so.user_id
  where so.signature_token = p_token
    and public.os_publica_liberada(p_token, p_document);
$function$;

drop function if exists public.get_public_order_history(uuid);
create function public.get_public_order_history(p_token uuid, p_document text default null)
 RETURNS TABLE(status text, note text, created_at timestamp with time zone)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select sh.status, sh.note, sh.created_at
  from status_history sh
  join service_orders so on so.id = sh.service_order_id
  where so.signature_token = p_token
    and public.os_publica_liberada(p_token, p_document)
  order by sh.created_at asc;
$function$;

drop function if exists public.get_public_order_notes(uuid);
create function public.get_public_order_notes(p_token uuid, p_document text default null)
 RETURNS TABLE(note text, created_at timestamp with time zone)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select son.note, son.created_at
  from service_order_notes son
  join service_orders so on so.id = son.service_order_id
  where so.signature_token = p_token
    and public.os_publica_liberada(p_token, p_document)
  order by son.created_at asc;
$function$;

-- Aprovar orçamento da OS: também com documento.
drop function if exists public.approve_public_budget(uuid);
create function public.approve_public_budget(p_token uuid, p_document text default null)
returns boolean
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_id uuid;
  v_status text;
begin
  if not public.os_publica_liberada(p_token, p_document) then
    return false;
  end if;

  select so.id, so.status into v_id, v_status
  from service_orders so
  where so.signature_token = p_token
  and so.budget_approved_at is null;

  if v_id is null then
    return false;
  end if;

  if v_status = 'aguardando_aprovacao' then
    v_status := 'em_reparo';
  end if;

  update service_orders
  set budget_approved_at = now(),
      status = v_status
  where id = v_id;

  insert into status_history (service_order_id, status, note)
  values (v_id, v_status, 'Orçamento aprovado pelo cliente');

  return true;
end;
$function$;

-- Assinatura: mesma conferência (com bloqueio) e só aceita imagem do próprio bucket.
create or replace function public.sign_public_order(p_token uuid, p_document text, p_signature_url text)
returns boolean
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_id uuid;
  v_status text;
begin
  if coalesce(p_signature_url, '') !~ '/storage/v1/object/public/os-images/client-[0-9a-f-]{36}\.png$' then
    return false;
  end if;
  if not public.os_publica_liberada(p_token, p_document) then
    return false;
  end if;

  select so.id, so.status into v_id, v_status
  from service_orders so
  where so.signature_token = p_token
  and so.client_signed_at is null;

  if v_id is null then
    return false;
  end if;

  if v_status = 'recebido' then
    v_status := 'em_diagnostico';
  end if;

  update service_orders
  set client_signature_url = p_signature_url,
      client_signed_at = now(),
      status = v_status
  where id = v_id;

  insert into status_history (service_order_id, status, note)
  values (v_id, v_status, 'Assinatura do cliente confirmada');

  return true;
end;
$function$;

grant execute on function public.get_public_order(uuid, text) to anon, authenticated;
grant execute on function public.get_public_order_history(uuid, text) to anon, authenticated;
grant execute on function public.get_public_order_notes(uuid, text) to anon, authenticated;
grant execute on function public.approve_public_budget(uuid, text) to anon, authenticated;
grant execute on function public.verify_order_cpf(uuid, text) to anon, authenticated;
grant execute on function public.sign_public_order(uuid, text, text) to anon, authenticated;
