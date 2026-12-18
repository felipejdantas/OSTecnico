-- Revisão 18/12/2026: bling_oauth_pendentes guarda tokens do Bling até a confirmação.
-- Fica fora do backup do Drive, como bling_connections.
create or replace function public.backup_listar_tabelas()
returns table(tabela text)
language sql
stable
security definer
set search_path = public
as $$
    select c.relname::text
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
      and c.relname not in ('bling_connections', 'bling_oauth_pendentes', 'link_publico_tentativas')
    order by 1;
$$;
