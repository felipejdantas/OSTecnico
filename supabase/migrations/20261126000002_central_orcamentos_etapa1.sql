-- Central de Orcamentos - Etapa 1 (26/11/2026)
-- Status novos do orcamento, controles de acompanhamento, busca por semelhanca
-- e as funcoes (RPC) usadas pelo app e pelo n8n/Telegram.

-- 1) Tenant: chamadas do n8n (service_role) nao tem usuario logado.
--    Mantem o tenant do usuario logado; sem login, respeita o user_id informado.
create or replace function public.set_tenant_user_id()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  new.user_id := coalesce(public.current_tenant_id(), new.user_id);
  return new;
end;
$$;

-- 2) Status e colunas novas em quotes
alter table public.quotes drop constraint if exists quotes_status_check;
update public.quotes set status = 'perdido' where status = 'recusado';
alter table public.quotes add constraint quotes_status_check
  check (status in ('rascunho','aberto','em_negociacao','convertido','perdido'));

alter table public.quotes
  add column if not exists motivo_perda text,
  add column if not exists motivo_detalhe text,
  add column if not exists data_retomar date,
  add column if not exists enviado_em timestamptz,
  add column if not exists ultimo_contato_cliente_em timestamptz,
  add column if not exists acompanhamentos_enviados integer not null default 0,
  add column if not exists ultimo_acompanhamento_em timestamptz,
  add column if not exists contato_id uuid references public.contatos(id) on delete set null,
  add column if not exists canal text not null default 'app',
  add column if not exists status_alterado_em timestamptz not null default now();

alter table public.quotes drop constraint if exists quotes_motivo_perda_check;
alter table public.quotes add constraint quotes_motivo_perda_check
  check (motivo_perda is null or motivo_perda in ('preco','sem_resposta','desistiu','comprou_outro_lugar','outro'));
alter table public.quotes drop constraint if exists quotes_canal_check;
alter table public.quotes add constraint quotes_canal_check check (canal in ('app','telegram','fornecedor'));

create index if not exists quotes_status_idx on public.quotes (user_id, status);
create index if not exists quotes_data_retomar_idx on public.quotes (data_retomar) where data_retomar is not null;

create or replace function public.quotes_stamp_status() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.status is distinct from old.status then new.status_alterado_em := now(); end if;
  return new;
end $$;
drop trigger if exists trg_quotes_stamp_status on public.quotes;
create trigger trg_quotes_stamp_status before update on public.quotes
  for each row execute function public.quotes_stamp_status();

-- 3) Total do orcamento (mesma regra de src/lib/orderFinance.ts)
create or replace function public.quote_total(p_quote_id uuid)
returns numeric language sql stable set search_path = public as $$
  with s as (
    select q.discount_type, q.discount_value, q.other_costs,
      coalesce((select sum(quantity * unit_price) from quote_items where quote_id = q.id), 0)
      + coalesce((select sum(quantity * price) from quote_services where quote_id = q.id), 0) as subtotal
    from quotes q where q.id = p_quote_id
  )
  select round(greatest(0, subtotal
    - case when discount_type = 'percent' then subtotal * discount_value / 100 else discount_value end
    + other_costs), 2) from s;
$$;

-- 4) Aprovacao pelo link publico: vale para aberto e em negociacao, e pausa o acompanhamento
create or replace function public.approve_public_quote(p_token uuid)
returns boolean language plpgsql security definer set search_path to 'public' as $$
declare v_id uuid;
begin
  select id into v_id from quotes
   where signature_token = p_token and approved_at is null and status in ('aberto','em_negociacao');
  if v_id is null then return false; end if;
  update quotes set approved_at = now(), status = 'em_negociacao', ultimo_contato_cliente_em = now() where id = v_id;
  return true;
end;
$$;

-- 5) Busca por semelhanca (sem acento, palavras em qualquer ordem)
create extension if not exists pg_trgm with schema extensions;
create extension if not exists unaccent with schema extensions;

create or replace function public.f_norm(t text) returns text
language sql immutable parallel safe set search_path = public, extensions as $$
  select lower(extensions.unaccent('extensions.unaccent'::regdictionary, coalesce(t, '')));
$$;

create index if not exists products_name_trgm_idx on public.products using gin (public.f_norm(name) extensions.gin_trgm_ops);
create index if not exists services_name_trgm_idx on public.services using gin (public.f_norm(name) extensions.gin_trgm_ops);
create index if not exists contatos_nome_trgm_idx on public.contatos using gin (public.f_norm(coalesce(nome,'') || ' ' || coalesce(nome_whatsapp,'')) extensions.gin_trgm_ops);

-- Nota: 60% semelhanca de palavras (pg_trgm) + 40% fracao das palavras digitadas que aparecem no nome
create or replace function public.buscar_itens(p_termo text, p_user_id uuid default null, p_limite int default 6)
returns table(tipo text, id uuid, nome text, preco numeric, estoque integer, nota numeric)
language sql stable set search_path = public, extensions as $$
  with t as (
    select public.f_norm(p_termo) as q,
           array_remove(regexp_split_to_array(public.f_norm(p_termo), '\s+'), '') as w,
           coalesce(p_user_id, public.current_tenant_id()) as uid
  ),
  c as (
    select 'produto'::text tipo, p.id, p.name nome, p.sale_price preco, p.stock_quantity estoque, public.f_norm(p.name) n
      from products p, t where p.user_id = t.uid
    union all
    select 'servico', s.id, s.name, s.default_price, null::integer, public.f_norm(s.name)
      from services s, t where s.user_id = t.uid
  ),
  sc as (
    select c.*, extensions.word_similarity(t.q, c.n) ws,
           (select count(*) from unnest(t.w) x where c.n like '%' || x || '%')::numeric / greatest(cardinality(t.w), 1) frac
      from c, t
  )
  select tipo, id, nome, preco, estoque, round((0.6 * ws + 0.4 * frac)::numeric, 3) nota
    from sc where ws > 0.25 or frac >= 0.5
   order by nota desc, nome
   limit p_limite;
$$;

-- Busca de contato/cliente por telefone (8+ digitos) ou por nome
create or replace function public.buscar_contato(p_termo text, p_user_id uuid default null, p_limite int default 5)
returns table(contato_id uuid, customer_id uuid, nome text, phone text, origem text, ultimo_contato timestamptz, orcamentos_abertos bigint, nota numeric)
language sql stable set search_path = public, extensions as $$
  with t as (
    select coalesce(p_user_id, public.current_tenant_id()) uid,
           regexp_replace(coalesce(p_termo, ''), '\D', '', 'g') dig,
           public.f_norm(p_termo) q
  ),
  base as (
    select ct.id contato_id, ct.customer_id, coalesce(cu.name, ct.nome, ct.nome_whatsapp) nome, ct.phone, ct.origem,
           ct.ultimo_contato_cliente_em ultimo
      from contatos ct join t on ct.user_id = t.uid
      left join customers cu on cu.id = ct.customer_id
    union all
    select null, cu.id, cu.name, public.norm_phone(cu.phone), null, null
      from customers cu join t on cu.user_id = t.uid
     where not exists (select 1 from contatos ct where ct.user_id = t.uid and ct.customer_id = cu.id)
  ),
  sc as (
    select b.*,
      case when length(t.dig) >= 8 then (case when b.phone like '%' || right(t.dig, 8) then 1 else 0 end)::numeric
           else extensions.word_similarity(t.q, public.f_norm(b.nome))::numeric end nota
      from base b, t
  )
  select sc.contato_id, sc.customer_id, sc.nome, sc.phone, sc.origem, sc.ultimo,
         (select count(*) from quotes q, t
           where q.user_id = t.uid and q.status in ('rascunho','aberto','em_negociacao')
             and (q.contato_id = sc.contato_id or (sc.customer_id is not null and q.customer_id = sc.customer_id)
                  or public.norm_phone(q.guest_phone) = sc.phone)),
         round(sc.nota, 3)
    from sc where sc.nota >= 0.4
   order by sc.nota desc, sc.ultimo desc nulls last
   limit p_limite;
$$;

-- 6) Criar rascunho (Telegram). Itens: [{"product_id":uuid|null,"nome":"...","quantidade":1,"preco":0}]
--    Servicos: [{"service_id":uuid|null,"nome":"...","quantidade":1,"preco":0,"descricao":"..."}]
create or replace function public.criar_rascunho_orcamento(
  p_user_id uuid, p_phone text, p_nome text, p_equipamento text,
  p_itens jsonb default '[]', p_servicos jsonb default '[]', p_notas text default null,
  p_canal text default 'telegram', p_validade_dias int default 7)
returns jsonb language plpgsql set search_path = public as $$
declare
  v_phone text := public.norm_phone(p_phone);
  v_contato contatos%rowtype; v_customer uuid; v_quote quotes%rowtype; v_total numeric;
begin
  if v_phone is null then raise exception 'telefone obrigatorio'; end if;
  insert into contatos (user_id, phone, nome) values (p_user_id, v_phone, nullif(trim(p_nome), ''))
  on conflict (user_id, phone) do update set nome = coalesce(nullif(contatos.nome, ''), excluded.nome)
  returning * into v_contato;

  v_customer := coalesce(v_contato.customer_id,
    (select id from customers where user_id = p_user_id and public.norm_phone(phone) = v_phone order by created_at desc limit 1));

  insert into quotes (user_id, customer_id, guest_name, guest_phone, equipment, notes, status, canal, contato_id, valid_until)
  values (p_user_id, v_customer,
          case when v_customer is null then coalesce(nullif(trim(p_nome), ''), v_contato.nome, v_contato.nome_whatsapp, 'Cliente sem nome') end,
          case when v_customer is null then v_phone end,
          nullif(trim(p_equipamento), ''), p_notas, 'rascunho', p_canal, v_contato.id, current_date + p_validade_dias)
  returning * into v_quote;

  insert into quote_items (quote_id, product_id, product_name, quantity, unit_price)
  select v_quote.id, nullif(e->>'product_id', '')::uuid,
         coalesce(e->>'nome', (select name from products where id = nullif(e->>'product_id', '')::uuid)),
         coalesce((e->>'quantidade')::int, 1),
         coalesce((e->>'preco')::numeric, (select sale_price from products where id = nullif(e->>'product_id', '')::uuid), 0)
    from jsonb_array_elements(coalesce(p_itens, '[]')) e;

  insert into quote_services (quote_id, service_id, service_name, description, quantity, price)
  select v_quote.id, nullif(e->>'service_id', '')::uuid,
         coalesce(e->>'nome', (select name from services where id = nullif(e->>'service_id', '')::uuid)),
         e->>'descricao', coalesce((e->>'quantidade')::int, 1),
         coalesce((e->>'preco')::numeric, (select default_price from services where id = nullif(e->>'service_id', '')::uuid), 0)
    from jsonb_array_elements(coalesce(p_servicos, '[]')) e;

  v_total := public.quote_total(v_quote.id);
  return jsonb_build_object('quote_id', v_quote.id, 'quote_number', v_quote.quote_number, 'total', v_total,
                            'token', v_quote.signature_token, 'cliente', coalesce(v_quote.guest_name,
                              (select name from customers where id = v_customer)), 'phone', v_phone);
end $$;

-- Apaga um rascunho (botao Cancelar). Nao apaga orcamento ja enviado.
create or replace function public.excluir_rascunho(p_quote_id uuid)
returns boolean language plpgsql set search_path = public as $$
begin
  delete from quote_items where quote_id = p_quote_id and exists (select 1 from quotes where id = p_quote_id and status = 'rascunho');
  delete from quote_services where quote_id = p_quote_id and exists (select 1 from quotes where id = p_quote_id and status = 'rascunho');
  delete from quotes where id = p_quote_id and status = 'rascunho';
  return found;
end $$;

-- 7) Marca como enviado (botao Enviar, depois que a Evolution confirmar). Devolve o que vai na mensagem.
create or replace function public.enviar_orcamento(p_quote_id uuid)
returns jsonb language plpgsql set search_path = public as $$
declare v quotes%rowtype;
begin
  update quotes set status = 'aberto', enviado_em = coalesce(enviado_em, now())
   where id = p_quote_id and status in ('rascunho','aberto') returning * into v;
  if v.id is null then raise exception 'orcamento nao esta em rascunho/aberto'; end if;
  return public.resumo_orcamento(p_quote_id);
end $$;

create or replace function public.resumo_orcamento(p_quote_id uuid)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'quote_id', q.id, 'quote_number', q.quote_number, 'status', q.status, 'token', q.signature_token,
    'cliente', coalesce(cu.name, q.guest_name), 'phone', public.norm_phone(coalesce(cu.phone, q.guest_phone)),
    'equipamento', q.equipment, 'validade', q.valid_until, 'total', public.quote_total(q.id),
    'enviado_em', q.enviado_em, 'acompanhamentos', q.acompanhamentos_enviados,
    'itens', coalesce((select jsonb_agg(jsonb_build_object('nome', product_name, 'qtd', quantity, 'preco', unit_price)) from quote_items where quote_id = q.id), '[]'),
    'servicos', coalesce((select jsonb_agg(jsonb_build_object('nome', service_name, 'qtd', quantity, 'preco', price)) from quote_services where quote_id = q.id), '[]'))
  from quotes q left join customers cu on cu.id = q.customer_id
  where q.id = p_quote_id;
$$;

-- 8) Mudar status (app e Telegram)
create or replace function public.mudar_status_orcamento(
  p_quote_id uuid, p_status text, p_motivo text default null, p_detalhe text default null, p_data_retomar date default null)
returns jsonb language plpgsql set search_path = public as $$
declare v quotes%rowtype;
begin
  select * into v from quotes where id = p_quote_id for update;
  if v.id is null then raise exception 'orcamento nao encontrado'; end if;
  if v.status = 'convertido' then raise exception 'orcamento ja convertido nao muda de status'; end if;
  if p_status = 'convertido' then raise exception 'use converter_orcamento_os para converter'; end if;
  if p_status not in ('aberto','em_negociacao','perdido') then raise exception 'status invalido: %', p_status; end if;
  if p_status = 'perdido' and p_motivo is null then raise exception 'informe o motivo da perda'; end if;

  update quotes set
    status = p_status,
    motivo_perda = case when p_status = 'perdido' then p_motivo end,
    motivo_detalhe = case when p_status = 'perdido' then p_detalhe else motivo_detalhe end,
    data_retomar = case when p_status = 'perdido' then null else coalesce(p_data_retomar, case when p_status = v.status then data_retomar end) end,
    enviado_em = case when p_status in ('aberto','em_negociacao') then coalesce(enviado_em, now()) else enviado_em end
  where id = p_quote_id;
  return public.resumo_orcamento(p_quote_id);
end $$;

-- 9) Converter em OS numa transacao so (antes: 5 chamadas soltas no navegador, Quotes.tsx)
create or replace function public.converter_orcamento_os(p_quote_id uuid)
returns jsonb language plpgsql set search_path = public as $$
declare v quotes%rowtype; v_customer uuid; v_os service_orders%rowtype;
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

  update quotes set status = 'convertido', converted_to = 'os', converted_order_id = v_os.id,
         customer_id = v_customer, guest_name = null, guest_phone = null
   where id = v.id;
  return jsonb_build_object('os_id', v_os.id, 'os_number', v_os.os_number, 'customer_id', v_customer);
end $$;

-- 10) Resposta do cliente (usada na Etapa 4 pelo ZAP): orcamentos enviados viram em_negociacao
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
          or q.contato_id in (select id from contatos where user_id = p_user_id and phone = v_phone));
  return n;
end $$;

-- 11) Permissoes: nada para anon. App (authenticated) usa as funcoes do app; n8n usa service_role.
do $$
declare f text;
begin
  foreach f in array array[
    'public.quote_total(uuid)', 'public.buscar_itens(text,uuid,integer)', 'public.buscar_contato(text,uuid,integer)',
    'public.criar_rascunho_orcamento(uuid,text,text,text,jsonb,jsonb,text,text,integer)', 'public.excluir_rascunho(uuid)',
    'public.enviar_orcamento(uuid)', 'public.resumo_orcamento(uuid)',
    'public.mudar_status_orcamento(uuid,text,text,text,date)', 'public.converter_orcamento_os(uuid)',
    'public.registrar_resposta_cliente(uuid,text)']
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
  foreach f in array array[
    'public.quote_total(uuid)', 'public.buscar_itens(text,uuid,integer)', 'public.buscar_contato(text,uuid,integer)',
    'public.mudar_status_orcamento(uuid,text,text,text,date)', 'public.converter_orcamento_os(uuid)', 'public.resumo_orcamento(uuid)']
  loop
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  execute 'revoke all on function public.criar_rascunho_orcamento(uuid,text,text,text,jsonb,jsonb,text,text,integer) from authenticated';
  execute 'revoke all on function public.registrar_resposta_cliente(uuid,text) from authenticated';
  execute 'revoke all on function public.enviar_orcamento(uuid) from authenticated';
  execute 'revoke all on function public.excluir_rascunho(uuid) from authenticated';
end $$;
