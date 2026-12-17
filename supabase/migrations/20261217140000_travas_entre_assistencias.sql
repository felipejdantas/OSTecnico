-- Auditoria 17/12/2026: travas entre assistências (multi-tenant) e funções expostas.

-- 1) Ninguém se adiciona como membro de outra assistência pelo app.
--    Antes: INSERT permitido com owner_id = auth.uid() e member_user_id livre, então uma conta qualquer
--    podia "puxar" o dono de outra assistência para a sua equipe (current_tenant_id() dele mudava).
--    Técnicos continuam sendo criados pela Edge Function create-team-user (service_role).
drop policy if exists team_members_insert_by_owner on public.team_members;
alter table public.team_members drop constraint if exists team_members_nao_si_mesmo;
alter table public.team_members add constraint team_members_nao_si_mesmo check (owner_id <> member_user_id);

-- 2a) Nota de acompanhamento só em OS da própria assistência (a nota aparece no link público do cliente).
alter policy service_order_notes_insert on public.service_order_notes
    with check (
        user_id = current_tenant_id()
        and exists (select 1 from public.service_orders so
                    where so.id = service_order_id and so.user_id = current_tenant_id())
    );
alter policy service_order_notes_update on public.service_order_notes
    using (user_id = current_tenant_id())
    with check (
        user_id = current_tenant_id()
        and exists (select 1 from public.service_orders so
                    where so.id = service_order_id and so.user_id = current_tenant_id())
    );

-- 2b) Itens e movimentos de estoque só com produto da própria assistência.
--     Os triggers de estoque (SECURITY DEFINER) atualizam products pelo id sem olhar a assistência.
--     Chamadas sem usuário logado (n8n com service_role) não são afetadas.
create or replace function public.trava_produto_da_assistencia()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    if new.product_id is null or auth.uid() is null then
        return new;
    end if;
    if tg_op = 'UPDATE' and new.product_id is not distinct from old.product_id then
        return new;
    end if;
    if not exists (select 1 from public.products p
                   where p.id = new.product_id and p.user_id = public.current_tenant_id()) then
        raise exception 'Produto não pertence a esta assistência.' using errcode = '42501';
    end if;
    return new;
end;
$$;
revoke all on function public.trava_produto_da_assistencia() from public, anon, authenticated;

do $$
declare t text;
begin
    foreach t in array array['stock_movements','service_order_items','sale_items','purchase_order_items',
                             'quote_items','purchase_returns']
    loop
        execute format('drop trigger if exists trava_produto_da_assistencia on public.%I', t);
        execute format('create trigger trava_produto_da_assistencia before insert or update of product_id
                        on public.%I for each row execute function public.trava_produto_da_assistencia()', t);
    end loop;
end $$;

-- 3) Chave PIX e dados bancários (aparecem no PDF e no link do cliente) só o dono altera.
create or replace function public.trava_pix_so_dono()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    if auth.uid() is not null
       and public.current_tenant_id() is distinct from auth.uid()
       and (new.pix_key is distinct from old.pix_key or new.bank_details is distinct from old.bank_details) then
        raise exception 'Só o dono da assistência pode alterar a chave PIX e os dados bancários.' using errcode = '42501';
    end if;
    return new;
end;
$$;
revoke all on function public.trava_pix_so_dono() from public, anon, authenticated;
drop trigger if exists trava_pix_so_dono on public.company_settings;
create trigger trava_pix_so_dono before update on public.company_settings
    for each row execute function public.trava_pix_so_dono();

-- 4) Funções de trigger não precisam ser chamáveis pela API (o trigger dispara mesmo sem EXECUTE).
do $$
declare f record;
begin
    for f in
        select p.oid::regprocedure as sig
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.prorettype = 'trigger'::regtype
    loop
        execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
    end loop;
end $$;

-- Funções do bot/app que não fazem sentido sem login (RLS já barrava; defesa extra).
revoke execute on function public.consultar_os(uuid, text, integer) from public, anon;
revoke execute on function public.listar_orcamentos(uuid, text, boolean, integer) from public, anon;
revoke execute on function public.cadastrar_item_rapido(uuid, text, text, numeric, numeric) from public, anon;
revoke execute on function public.relatorio_orcamentos(date, date) from public, anon;
revoke execute on function public.os_total(uuid) from public, anon;
