-- Central de Orcamentos, Etapa 4 (26/11/2026): resposta do cliente no WhatsApp.
-- Mesma regra de registrar_resposta_cliente, mas devolve QUAIS orcamentos sairam de 'aberto' para 'em_negociacao',
-- para o n8n avisar o Felipe no Telegram uma unica vez por orcamento.
create or replace function public.responder_orcamentos_cliente(p_user_id uuid, p_phone text)
returns jsonb language plpgsql set search_path = public as $$
declare v_phone text := public.norm_phone(p_phone); v_out jsonb;
begin
  if v_phone is null then return '[]'::jsonb; end if;

  with alvo as (
    select q.id from quotes q
     where q.user_id = p_user_id and q.status in ('aberto', 'em_negociacao')
       and (public.norm_phone(q.guest_phone) = v_phone
            or q.contato_id in (select id from contatos where user_id = p_user_id and phone = v_phone)
            or q.customer_id in (select id from customers where user_id = p_user_id and public.norm_phone(phone) = v_phone))
  ),
  mudou as (
    update quotes q set status = 'em_negociacao', ultimo_contato_cliente_em = now()
      from alvo
     where q.id = alvo.id and q.status = 'aberto' and q.enviado_em is not null and q.enviado_em < now()
    returning q.id, q.quote_number, q.customer_id, q.guest_name
  ),
  toque as (
    update quotes q set ultimo_contato_cliente_em = now()
      from alvo
     where q.id = alvo.id and q.status = 'em_negociacao'
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', m.id, 'numero', m.quote_number,
           'cliente', coalesce(c.name, m.guest_name), 'total', public.quote_total(m.id)) order by m.quote_number), '[]'::jsonb)
    into v_out
    from mudou m left join customers c on c.id = m.customer_id;
  return v_out;
end $$;

-- A funcao antiga passa a usar a nova (uma regra so).
create or replace function public.registrar_resposta_cliente(p_user_id uuid, p_phone text)
returns integer language sql set search_path = public as $$
  select jsonb_array_length(public.responder_orcamentos_cliente(p_user_id, p_phone));
$$;

revoke all on function public.responder_orcamentos_cliente(uuid, text) from public, anon, authenticated;
grant execute on function public.responder_orcamentos_cliente(uuid, text) to service_role;
