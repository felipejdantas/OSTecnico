-- Retorno em garantia (11/12/2026)
--
-- Quando um cliente volta com um equipamento de uma OS já entregue, o app abre
-- uma OS NOVA ligada à original (em vez de reabrir a antiga), para não mexer no
-- faturamento, na NFS-e e na data de conclusão (que conta o prazo da garantia)
-- da OS original. A garantia NÃO reinicia: continua contando da OS original.

alter table public.service_orders
    add column if not exists warranty_of_order_id uuid
        -- restrict: não deixa apagar a OS original enquanto houver retorno ligado
        -- (senão o retorno viraria OS comum e herdaria o prazo padrão da loja).
        references public.service_orders(id) on delete restrict;

comment on column public.service_orders.warranty_of_order_id is
    'Preenchido quando esta OS é um retorno em garantia: aponta para a OS original (a primeira, mesmo que já tenha havido outros retornos).';

create index if not exists service_orders_warranty_of_order_id_idx
    on public.service_orders (warranty_of_order_id)
    where warranty_of_order_id is not null;

-- Link público (/assinar/:token): devolve a referência da OS original para o
-- cliente ver "Retorno em garantia da OS #N, garantia válida até dd/mm/aaaa".
-- Expõe só o número da OS original e as datas, nada de dados pessoais.
create or replace function public.get_public_order_warranty_return(p_token text)
returns table (original_os_number integer, original_completed_date date, valid_until date)
language sql
stable
security definer
set search_path = public
as $$
    select
        o.os_number::integer,
        o.completed_date::date,
        case
            when o.completed_date is not null
                 and coalesce(nullif(o.warranty_days, 0), cs.warranty_days, 0) > 0
            then (o.completed_date::date + coalesce(nullif(o.warranty_days, 0), cs.warranty_days)::integer)
        end
    from public.service_orders w
    join public.service_orders o on o.id = w.warranty_of_order_id
    left join lateral (
        select c.warranty_days
        from public.company_settings c
        where c.user_id = o.user_id
        limit 1
    ) cs on true
    -- token inválido dá erro de cast; o app trata erro como "OS comum".
    where w.signature_token = p_token::uuid
    limit 1;
$$;

revoke all on function public.get_public_order_warranty_return(text) from public;
grant execute on function public.get_public_order_warranty_return(text) to anon, authenticated;
