-- Central de Orcamentos - Etapa 2 (26/11/2026): funcoes usadas pelo bot do Telegram (n8n, service_role)

-- Total de uma OS (mesma regra de src/lib/orderFinance.ts)
create or replace function public.os_total(p_os_id uuid)
returns numeric language sql stable set search_path = public as $$
  with s as (
    select o.discount_type, o.discount_value, o.freight, o.urgency_fee,
      coalesce((select sum(quantity * unit_price) from service_order_items where service_order_id = o.id), 0)
      + coalesce((select sum(quantity * price) from service_order_services where service_order_id = o.id), 0) as subtotal
    from service_orders o where o.id = p_os_id
  )
  select round(greatest(0, subtotal
    - case when discount_type = 'percent' then subtotal * discount_value / 100 else discount_value end
    + freight + urgency_fee), 2) from s;
$$;

-- Consultar OS por numero ("197" ou "#197"), telefone (8+ digitos) ou nome do cliente
create or replace function public.consultar_os(p_user_id uuid, p_termo text, p_limite int default 3)
returns table(os_id uuid, os_number int, status text, equipamento text, cliente text, phone text, entrada date,
              previsao date, pagamento text, total numeric, ultima_nota text, ultima_mudanca timestamptz)
language sql stable set search_path = public, extensions as $$
  with t as (
    select regexp_replace(coalesce(p_termo,''), '\D', '', 'g') dig, public.f_norm(p_termo) q,
           coalesce(p_termo,'') ~ '^\s*#?\d{1,6}\s*$' eh_numero
  ),
  b as (
    select o.*, coalesce(c.name, o.guest_name) cli, public.norm_phone(coalesce(c.phone, o.guest_phone)) tel
      from service_orders o left join customers c on c.id = o.customer_id
     where o.user_id = p_user_id
  ),
  sc as (
    select b.*, case
      when t.eh_numero then (b.os_number::text = t.dig)::int::numeric
      when length(t.dig) >= 8 then (b.tel like '%' || right(t.dig, 8))::int::numeric
      else extensions.strict_word_similarity(t.q, public.f_norm(b.cli))::numeric end nota
    from b, t
  )
  select sc.id, sc.os_number, sc.status, sc.equipment, sc.cli, sc.tel, sc.entry_date, sc.estimated_completion_date,
         sc.payment_status, public.os_total(sc.id),
         (select note from status_history h where h.service_order_id = sc.id order by created_at desc limit 1),
         sc.status_changed_at
    from sc where sc.nota >= 0.5
   order by sc.nota desc, sc.created_at desc
   limit p_limite;
$$;

-- Listar orcamentos por numero, telefone ou nome (por padrao so os nao fechados)
create or replace function public.listar_orcamentos(p_user_id uuid, p_termo text default '', p_so_ativos boolean default true, p_limite int default 5)
returns table(quote_id uuid, quote_number int, status text, cliente text, phone text, equipamento text, total numeric,
              enviado_em timestamptz, acompanhamentos int, data_retomar date, motivo_perda text, criado_em timestamptz)
language sql stable set search_path = public, extensions as $$
  with t as (
    select regexp_replace(coalesce(p_termo,''), '\D', '', 'g') dig, public.f_norm(p_termo) q,
           coalesce(p_termo,'') ~ '^\s*#?\d{1,6}\s*$' eh_numero, coalesce(trim(p_termo),'') = '' vazio
  ),
  b as (
    select q.*, coalesce(c.name, q.guest_name) cli, public.norm_phone(coalesce(c.phone, q.guest_phone)) tel
      from quotes q left join customers c on c.id = q.customer_id
     where q.user_id = p_user_id
       and (not p_so_ativos or q.status in ('rascunho','aberto','em_negociacao'))
  ),
  sc as (
    select b.*, case
      when t.vazio then 1
      when t.eh_numero then (b.quote_number::text = t.dig)::int::numeric
      when length(t.dig) >= 8 then (b.tel like '%' || right(t.dig, 8))::int::numeric
      else extensions.strict_word_similarity(t.q, public.f_norm(b.cli))::numeric end nota
    from b, t
  )
  select sc.id, sc.quote_number, sc.status, sc.cli, sc.tel, sc.equipment, public.quote_total(sc.id),
         sc.enviado_em, sc.acompanhamentos_enviados, sc.data_retomar, sc.motivo_perda, sc.created_at
    from sc where sc.nota >= 0.5
   order by sc.nota desc, sc.created_at desc
   limit p_limite;
$$;

-- Cadastro rapido de produto/servico (o bot so chama depois do "Sim" do dono)
create or replace function public.cadastrar_item_rapido(p_user_id uuid, p_tipo text, p_nome text, p_preco_venda numeric, p_preco_custo numeric default 0)
returns jsonb language plpgsql set search_path = public as $$
declare v_id uuid;
begin
  if coalesce(trim(p_nome),'') = '' then raise exception 'nome obrigatorio'; end if;
  if p_tipo = 'produto' then
    insert into products (user_id, name, sale_price, cost_price) values (p_user_id, trim(p_nome), coalesce(p_preco_venda,0), coalesce(p_preco_custo,0))
    returning id into v_id;
  elsif p_tipo = 'servico' then
    insert into services (user_id, name, default_price) values (p_user_id, trim(p_nome), coalesce(p_preco_venda,0))
    returning id into v_id;
  else
    raise exception 'tipo deve ser produto ou servico';
  end if;
  return jsonb_build_object('id', v_id, 'tipo', p_tipo, 'nome', trim(p_nome), 'preco', p_preco_venda);
end $$;

-- Busca de contato por nome: strict_word_similarity (palavra inteira) com corte 0,5.
-- word_similarity dava falso positivo ("dante" achava "Lucas Dantas" com 0,67).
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
           else greatest(extensions.strict_word_similarity(t.q, public.f_norm(b.nome)),
                         extensions.strict_word_similarity(t.q, public.f_norm((select nome_whatsapp from contatos where id = b.contato_id))))::numeric end nota
      from base b, t
  )
  select sc.contato_id, sc.customer_id, sc.nome, sc.phone, sc.origem, sc.ultimo,
         (select count(*) from quotes q, t
           where q.user_id = t.uid and q.status in ('rascunho','aberto','em_negociacao')
             and (q.contato_id = sc.contato_id or (sc.customer_id is not null and q.customer_id = sc.customer_id)
                  or public.norm_phone(q.guest_phone) = sc.phone)),
         round(sc.nota, 3)
    from sc where sc.nota >= 0.5
   order by sc.nota desc, sc.ultimo desc nulls last
   limit p_limite;
$$;
