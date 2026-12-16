-- Devolução / Troca de itens de Pedido de Compra (16/12/2026)
--
-- Quando um item da NF chega com defeito, o pedido original NÃO é editado:
-- cada devolução vira um registro próprio em purchase_returns, ligado ao pedido
-- e ao item, com motivo, data e resultado. Os efeitos (saída do estoque,
-- entrada da reposição, reembolso no caixa) ficam ligados à devolução pelo
-- purchase_return_id, então excluir a devolução desfaz tudo sozinho
-- (cascade + trigger reverse_stock_movement já existente).
--
-- Resultados possíveis:
--   troca      -> item sai do estoque; ao receber a reposição, entra de novo
--   reembolso  -> item sai do estoque; ao receber o dinheiro, entra no caixa
--   credito    -> item sai do estoque; valor vira crédito com o fornecedor,
--                 usado depois em outro pedido (purchase_orders.credit_used)
--   abatimento -> item sai do estoque; valor é descontado do total do pedido
--                 (só antes de "Adicionar Conta", ou seja, antes de pagar)

create sequence if not exists public.purchase_returns_return_number_seq;

create table if not exists public.purchase_returns (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null default auth.uid() references auth.users(id),
    return_number integer not null default nextval('public.purchase_returns_return_number_seq'),
    purchase_order_id uuid not null references public.purchase_orders(id) on delete cascade,
    purchase_order_item_id uuid references public.purchase_order_items(id) on delete set null,
    product_id uuid references public.products(id) on delete set null,
    product_name text not null,
    quantity integer not null check (quantity > 0),
    unit_price numeric not null default 0,
    amount numeric not null default 0 check (amount >= 0),
    reason text not null,
    resolution text not null check (resolution in ('troca', 'reembolso', 'credito', 'abatimento')),
    status text not null default 'aguardando' check (status in ('aguardando', 'concluida')),
    return_date date not null default current_date,
    resolved_date date,
    notes text,
    created_at timestamptz not null default now()
);

alter sequence public.purchase_returns_return_number_seq owned by public.purchase_returns.return_number;

create index if not exists purchase_returns_purchase_order_id_idx on public.purchase_returns (purchase_order_id);
create index if not exists purchase_returns_user_id_idx on public.purchase_returns (user_id);

alter table public.purchase_returns enable row level security;

create policy purchase_returns_select on public.purchase_returns
    for select using (user_id = (select public.current_tenant_id()));
create policy purchase_returns_insert on public.purchase_returns
    for insert with check (user_id = (select public.current_tenant_id()));
create policy purchase_returns_update on public.purchase_returns
    for update using (user_id = (select public.current_tenant_id()));
create policy purchase_returns_delete on public.purchase_returns
    for delete using (user_id = (select public.current_tenant_id()));

create trigger trg_set_tenant_purchase_returns
    before insert on public.purchase_returns
    for each row execute function public.set_tenant_user_id();

-- Ligações de volta para a devolução (cascade: excluir a devolução desfaz o efeito).
alter table public.stock_movements
    add column if not exists purchase_return_id uuid references public.purchase_returns(id) on delete cascade;
alter table public.cash_entries
    add column if not exists purchase_return_id uuid references public.purchase_returns(id) on delete cascade;

create index if not exists stock_movements_purchase_return_id_idx on public.stock_movements (purchase_return_id) where purchase_return_id is not null;
create index if not exists cash_entries_purchase_return_id_idx on public.cash_entries (purchase_return_id) where purchase_return_id is not null;

alter table public.cash_entries drop constraint if exists cash_entries_source_check;
alter table public.cash_entries add constraint cash_entries_source_check
    check (source = any (array['manual', 'compra', 'nfe', 'fixo', 'pagamento', 'receita_fixa', 'devolucao']));

-- Crédito com fornecedor usado neste pedido (abate do total, como um desconto).
alter table public.purchase_orders
    add column if not exists credit_used numeric not null default 0 check (credit_used >= 0);

-- Aplica o resultado de uma devolução que estava aguardando o fornecedor.
-- security invoker: roda com as permissões (RLS) de quem chamou.
create or replace function public.resolve_purchase_return(p_return_id uuid, p_resolved_date date default current_date)
returns void
language plpgsql
set search_path = public
as $$
declare
    r public.purchase_returns%rowtype;
    po record;
begin
    select * into r from public.purchase_returns where id = p_return_id for update;
    if not found then
        raise exception 'Devolução não encontrada.';
    end if;
    if r.status = 'concluida' then
        raise exception 'Essa devolução já foi concluída.';
    end if;

    select po2.purchase_number, s.name as supplier_name
      into po
      from public.purchase_orders po2
      left join public.suppliers s on s.id = po2.supplier_id
     where po2.id = r.purchase_order_id;

    if r.resolution = 'troca' and r.product_id is not null then
        insert into public.stock_movements (user_id, product_id, type, quantity, note, purchase_return_id)
        values (r.user_id, r.product_id, 'entrada', r.quantity,
                'Reposição (troca) - Devolução #' || r.return_number || ' do Pedido de Compra #' || po.purchase_number,
                r.id);
    elsif r.resolution = 'reembolso' and r.amount > 0 then
        insert into public.cash_entries (user_id, entry_date, competence_date, type, category, amount, description, related_party, source, purchase_return_id)
        values (r.user_id, coalesce(p_resolved_date, current_date), coalesce(p_resolved_date, current_date), 'entrada',
                'Devolução de Compra', r.amount,
                'Reembolso - Devolução #' || r.return_number || ' do Pedido de Compra #' || po.purchase_number,
                po.supplier_name, 'devolucao', r.id);
    end if;

    update public.purchase_returns
       set status = 'concluida', resolved_date = coalesce(p_resolved_date, current_date)
     where id = r.id;
end;
$$;

-- Registra a devolução de forma atômica: valida, grava, tira do estoque e,
-- se já resolvida (ou se for crédito/abatimento), aplica o resultado.
create or replace function public.register_purchase_return(
    p_purchase_order_item_id uuid,
    p_quantity integer,
    p_amount numeric,
    p_reason text,
    p_resolution text,
    p_return_date date default current_date,
    p_already_resolved boolean default false,
    p_resolved_date date default null,
    p_notes text default null
)
returns uuid
language plpgsql
set search_path = public
as $$
declare
    item record;
    po record;
    already_returned integer;
    new_id uuid;
    new_number integer;
begin
    select * into item from public.purchase_order_items where id = p_purchase_order_item_id;
    if not found then
        raise exception 'Item do pedido não encontrado.';
    end if;

    -- trava o pedido para duas devoluções simultâneas não passarem da quantidade
    select * into po from public.purchase_orders where id = item.purchase_order_id for update;
    if not found then
        raise exception 'Pedido de compra não encontrado.';
    end if;

    if not po.stock_added then
        raise exception 'Adicione o estoque do pedido antes de registrar uma devolução (ou apenas edite o pedido, se o item nem chegou a entrar).';
    end if;
    if p_quantity is null or p_quantity < 1 then
        raise exception 'Informe a quantidade devolvida.';
    end if;
    if coalesce(trim(p_reason), '') = '' then
        raise exception 'Informe o motivo da devolução.';
    end if;
    if p_resolution not in ('troca', 'reembolso', 'credito', 'abatimento') then
        raise exception 'Resultado inválido.';
    end if;
    if p_resolution = 'reembolso' and not po.account_added then
        raise exception 'Este pedido ainda não foi lançado no caixa (não foi pago). Use "Abater do valor do pedido" em vez de reembolso.';
    end if;
    if p_resolution = 'abatimento' and po.account_added then
        raise exception 'A conta deste pedido já foi lançada no caixa. Use reembolso ou crédito com o fornecedor.';
    end if;
    if p_resolution in ('reembolso', 'credito', 'abatimento') and coalesce(p_amount, 0) <= 0 then
        raise exception 'Informe o valor da devolução.';
    end if;

    select coalesce(sum(quantity), 0) into already_returned
      from public.purchase_returns
     where purchase_order_item_id = item.id;
    if already_returned + p_quantity > item.quantity then
        raise exception 'Quantidade maior que a disponível para devolução (comprado: %, já devolvido: %).', item.quantity, already_returned;
    end if;

    insert into public.purchase_returns (
        user_id, purchase_order_id, purchase_order_item_id, product_id, product_name,
        quantity, unit_price, amount, reason, resolution, status, return_date, resolved_date, notes
    ) values (
        po.user_id, po.id, item.id, item.product_id, item.product_name,
        p_quantity, item.unit_price,
        case when p_resolution = 'troca' then 0 else coalesce(p_amount, 0) end,
        trim(p_reason), p_resolution,
        case when p_resolution in ('credito', 'abatimento') then 'concluida' else 'aguardando' end,
        coalesce(p_return_date, current_date),
        case when p_resolution in ('credito', 'abatimento') then coalesce(p_return_date, current_date) end,
        nullif(trim(coalesce(p_notes, '')), '')
    )
    returning id, return_number into new_id, new_number;

    if item.product_id is not null then
        insert into public.stock_movements (user_id, product_id, type, quantity, note, purchase_return_id)
        values (po.user_id, item.product_id, 'saida', -p_quantity,
                'Devolução #' || new_number || ' do Pedido de Compra #' || po.purchase_number || ' - ' || trim(p_reason),
                new_id);
    end if;

    if p_already_resolved and p_resolution in ('troca', 'reembolso') then
        perform public.resolve_purchase_return(new_id, coalesce(p_resolved_date, p_return_date, current_date));
    end if;

    return new_id;
end;
$$;

grant execute on function public.register_purchase_return(uuid, integer, numeric, text, text, date, boolean, date, text) to authenticated;
grant execute on function public.resolve_purchase_return(uuid, date) to authenticated;
revoke execute on function public.register_purchase_return(uuid, integer, numeric, text, text, date, boolean, date, text) from anon, public;
revoke execute on function public.resolve_purchase_return(uuid, date) from anon, public;
