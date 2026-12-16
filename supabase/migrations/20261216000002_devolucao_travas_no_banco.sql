-- Devolução de compra: travas no banco (16/12/2026)
--
-- Revisão da 20261216000001 mostrou regras que só existiam na tela. Aqui elas
-- passam a valer no banco, para nenhum caminho (outra aba, API) deixar
-- estoque, caixa ou crédito de fornecedor inconsistente.

-- 1) Fornecedor gravado na própria devolução: o crédito pertence a quem deu,
--    mesmo que o fornecedor do pedido seja trocado depois.
alter table public.purchase_returns add column if not exists supplier_id uuid references public.suppliers(id);
update public.purchase_returns r set supplier_id = po.supplier_id
  from public.purchase_orders po where po.id = r.purchase_order_id and r.supplier_id is null;

-- 2) Item com devolução não pode ser apagado (senão a conta de "já devolvido"
--    perde a referência). NO ACTION (e não RESTRICT) para que excluir o pedido
--    inteiro, que apaga itens e devoluções no mesmo comando, continue funcionando.
alter table public.purchase_returns drop constraint if exists purchase_returns_purchase_order_item_id_fkey;
alter table public.purchase_returns add constraint purchase_returns_purchase_order_item_id_fkey
    foreign key (purchase_order_item_id) references public.purchase_order_items(id) on delete no action;

-- 3) Gravação só pelas funções: a tela pode ler, mas não inserir/alterar/apagar direto.
drop policy if exists purchase_returns_insert on public.purchase_returns;
drop policy if exists purchase_returns_update on public.purchase_returns;
drop policy if exists purchase_returns_delete on public.purchase_returns;

-- Saldo de crédito do fornecedor (devoluções em crédito - crédito usado em pedidos).
create or replace function public.supplier_credit_balance(p_user_id uuid, p_supplier_id uuid, p_ignore_order_id uuid default null)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
    select coalesce((select sum(amount) from public.purchase_returns
                      where user_id = p_user_id and supplier_id = p_supplier_id and resolution = 'credito'), 0)
         - coalesce((select sum(credit_used) from public.purchase_orders
                      where user_id = p_user_id and supplier_id = p_supplier_id
                        and (p_ignore_order_id is null or id <> p_ignore_order_id)), 0);
$$;
-- só usada dentro dos triggers (security definer); ninguém chama direto
revoke execute on function public.supplier_credit_balance(uuid, uuid, uuid) from anon, authenticated, public;

-- 4) Crédito usado num pedido não pode passar do saldo do fornecedor.
create or replace function public.check_purchase_order_credit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
    available numeric;
begin
    if coalesce(new.credit_used, 0) = 0 then
        return new;
    end if;
    if tg_op = 'UPDATE' and new.credit_used = old.credit_used and new.supplier_id is not distinct from old.supplier_id then
        return new;
    end if;
    if new.supplier_id is null then
        raise exception 'Escolha o fornecedor para usar crédito.';
    end if;
    -- serializa o uso de crédito do mesmo fornecedor (duas abas ao mesmo tempo)
    perform pg_advisory_xact_lock(hashtext('supplier_credit:' || new.supplier_id::text));
    available := public.supplier_credit_balance(new.user_id, new.supplier_id, new.id);
    if new.credit_used > available + 0.005 then
        raise exception 'Crédito usado (R$ %) maior que o disponível com este fornecedor (R$ %).',
            to_char(new.credit_used, 'FM999G999G990D00'), to_char(greatest(available, 0), 'FM999G999G990D00');
    end if;
    return new;
end;
$$;

drop trigger if exists trg_check_purchase_order_credit on public.purchase_orders;
create trigger trg_check_purchase_order_credit
    before insert or update of credit_used, supplier_id on public.purchase_orders
    for each row execute function public.check_purchase_order_credit();

-- 5) Apagar uma devolução em crédito (sozinha ou junto com o pedido) não pode
--    deixar o saldo do fornecedor negativo — ou seja, crédito já usado não some.
create or replace function public.guard_purchase_return_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    if old.resolution = 'credito' and old.supplier_id is not null then
        perform pg_advisory_xact_lock(hashtext('supplier_credit:' || old.supplier_id::text));
        if public.supplier_credit_balance(old.user_id, old.supplier_id) - old.amount < -0.005 then
            raise exception 'O crédito da Devolução #% já foi usado em outro Pedido de Compra. Tire o crédito usado daquele pedido antes de excluir.', old.return_number;
        end if;
    end if;
    return old;
end;
$$;

drop trigger if exists trg_guard_purchase_return_delete on public.purchase_returns;
create trigger trg_guard_purchase_return_delete
    before delete on public.purchase_returns
    for each row execute function public.guard_purchase_return_delete();

-- 6) "Desfazer Estoque" do pedido bloqueado enquanto houver devolução
--    (senão a entrada original some e as saídas da devolução ficam).
create or replace function public.guard_purchase_stock_undo()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    -- (o pedido ainda existir = é um "Desfazer", não a exclusão do pedido inteiro)
    if old.purchase_order_id is not null and old.type = 'entrada'
       and exists (select 1 from public.purchase_orders where id = old.purchase_order_id)
       and exists (select 1 from public.purchase_returns where purchase_order_id = old.purchase_order_id) then
        raise exception 'Este pedido tem devoluções registradas. Exclua as devoluções antes de desfazer o estoque.';
    end if;
    return old;
end;
$$;

drop trigger if exists trg_guard_purchase_stock_undo on public.stock_movements;
create trigger trg_guard_purchase_stock_undo
    before delete on public.stock_movements
    for each row execute function public.guard_purchase_stock_undo();

-- 7) "Desfazer Conta" bloqueado enquanto houver reembolso (é dinheiro que
--    voltou de uma compra paga; sem a conta, o caixa mostraria só a volta).
--    Abatimento NÃO bloqueia: o caminho para excluir um abatimento é justamente
--    desfazer a conta antes (o total é recalculado ao lançar de novo).
create or replace function public.guard_purchase_account_undo()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    if old.purchase_order_id is not null and old.source = 'compra'
       and exists (select 1 from public.purchase_orders where id = old.purchase_order_id)
       and exists (select 1 from public.purchase_returns
                    where purchase_order_id = old.purchase_order_id and resolution = 'reembolso') then
        raise exception 'Este pedido tem devolução com reembolso (dinheiro de volta). Exclua essa devolução antes de desfazer a conta.';
    end if;
    return old;
end;
$$;

drop trigger if exists trg_guard_purchase_account_undo on public.cash_entries;
create trigger trg_guard_purchase_account_undo
    before delete on public.cash_entries
    for each row execute function public.guard_purchase_account_undo();

-- 8) Funções reescritas como security definer com checagem explícita do tenant.
create or replace function public.resolve_purchase_return(p_return_id uuid, p_resolved_date date default current_date)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
    r public.purchase_returns%rowtype;
    po record;
begin
    select * into r from public.purchase_returns
     where id = p_return_id and user_id = public.current_tenant_id()
     for update;
    if not found then
        raise exception 'Devolução não encontrada.';
    end if;
    if r.status = 'concluida' then
        raise exception 'Essa devolução já foi concluída.';
    end if;

    select po2.purchase_number, po2.account_added, s.name as supplier_name
      into po
      from public.purchase_orders po2
      left join public.suppliers s on s.id = po2.supplier_id
     where po2.id = r.purchase_order_id;

    if r.resolution = 'troca' and r.product_id is not null then
        insert into public.stock_movements (user_id, product_id, type, quantity, note, purchase_return_id)
        values (r.user_id, r.product_id, 'entrada', r.quantity,
                'Reposição (troca) - Devolução #' || r.return_number || ' do Pedido de Compra #' || po.purchase_number,
                r.id);
    elsif r.resolution = 'reembolso' then
        if not po.account_added then
            raise exception 'A conta deste pedido não está lançada no caixa; lance a conta antes de registrar o reembolso.';
        end if;
        if r.amount > 0 then
            insert into public.cash_entries (user_id, entry_date, competence_date, type, category, amount, description, related_party, source, purchase_return_id)
            values (r.user_id, coalesce(p_resolved_date, current_date), coalesce(p_resolved_date, current_date), 'entrada',
                    'Devolução de Compra', r.amount,
                    'Reembolso - Devolução #' || r.return_number || ' do Pedido de Compra #' || po.purchase_number,
                    po.supplier_name, 'devolucao', r.id);
        end if;
    end if;

    update public.purchase_returns
       set status = 'concluida', resolved_date = coalesce(p_resolved_date, current_date)
     where id = r.id;
end;
$$;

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
security definer
set search_path = public
as $$
declare
    item record;
    po record;
    already_returned integer;
    max_amount numeric;
    new_id uuid;
    new_number integer;
begin
    select * into item from public.purchase_order_items where id = p_purchase_order_item_id;
    if not found then
        raise exception 'Item do pedido não encontrado.';
    end if;

    select * into po from public.purchase_orders
     where id = item.purchase_order_id and user_id = public.current_tenant_id()
     for update;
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
    max_amount := round(p_quantity * item.unit_price, 2);
    if p_resolution <> 'troca' and p_amount > max_amount + 0.005 then
        raise exception 'Valor maior que o pago pelos itens devolvidos (máximo R$ %).', to_char(max_amount, 'FM999G999G990D00');
    end if;

    -- Troca concluída repôs a peça: ela pode ser devolvida de novo se a reposição também vier com defeito.
    select coalesce(sum(quantity), 0) into already_returned
      from public.purchase_returns
     where purchase_order_item_id = item.id
       and not (resolution = 'troca' and status = 'concluida');
    if already_returned + p_quantity > item.quantity then
        raise exception 'Quantidade maior que a disponível para devolução (comprado: %, já devolvido: %).', item.quantity, already_returned;
    end if;

    insert into public.purchase_returns (
        user_id, purchase_order_id, purchase_order_item_id, supplier_id, product_id, product_name,
        quantity, unit_price, amount, reason, resolution, status, return_date, resolved_date, notes
    ) values (
        po.user_id, po.id, item.id, po.supplier_id, item.product_id, item.product_name,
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

-- Excluir uma devolução (desfaz estoque/caixa pelo cascade) com as travas.
create or replace function public.delete_purchase_return(p_return_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
    r public.purchase_returns%rowtype;
    po_account_added boolean;
begin
    select * into r from public.purchase_returns
     where id = p_return_id and user_id = public.current_tenant_id()
     for update;
    if not found then
        raise exception 'Devolução não encontrada.';
    end if;
    select account_added into po_account_added from public.purchase_orders where id = r.purchase_order_id;
    if r.resolution = 'abatimento' and po_account_added then
        raise exception 'Esta devolução foi abatida do valor já lançado no caixa. Use "Desfazer Conta" no pedido antes de excluí-la.';
    end if;
    -- crédito já usado: barrado pelo trigger guard_purchase_return_delete
    delete from public.purchase_returns where id = r.id;
end;
$$;

grant execute on function public.delete_purchase_return(uuid) to authenticated;
revoke execute on function public.delete_purchase_return(uuid) from anon, public;
revoke execute on function public.register_purchase_return(uuid, integer, numeric, text, text, date, boolean, date, text) from anon, public;
revoke execute on function public.resolve_purchase_return(uuid, date) from anon, public;
grant execute on function public.register_purchase_return(uuid, integer, numeric, text, text, date, boolean, date, text) to authenticated;
grant execute on function public.resolve_purchase_return(uuid, date) to authenticated;
