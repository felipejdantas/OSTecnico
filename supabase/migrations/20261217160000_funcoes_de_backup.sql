-- Auditoria 17/12/2026: funções usadas pelo backup do n8n ("Supabase Daily Backup -> Google Drive"
-- e "OSDANTAS - Backup semanal de fotos"). Só o service_role (credencial do n8n) executa.

-- Lista de tabelas do schema public: tabela nova entra no backup sozinha.
-- Ficam de fora: bling_connections (tokens do Bling) e link_publico_tentativas (descartável).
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
      and c.relname not in ('bling_connections', 'link_publico_tentativas')
    order by 1;
$$;

-- Logins (auth.users) sem senha nem tokens: para saber quem era quem numa restauração.
create or replace function public.backup_usuarios()
returns table(id uuid, email text, created_at timestamptz, last_sign_in_at timestamptz,
              email_confirmed_at timestamptz, banned_until timestamptz,
              raw_user_meta_data jsonb, raw_app_meta_data jsonb)
language sql
stable
security definer
set search_path = public, auth
as $$
    select u.id, u.email::text, u.created_at, u.last_sign_in_at, u.email_confirmed_at, u.banned_until,
           u.raw_user_meta_data, u.raw_app_meta_data
    from auth.users u
    order by u.created_at;
$$;

-- Arquivos do bucket os-images criados desde uma data (cópia semanal das fotos e assinaturas).
create or replace function public.backup_arquivos(p_desde timestamptz)
returns table(nome text, tamanho bigint, criado_em timestamptz)
language sql
stable
security definer
set search_path = public, storage
as $$
    select o.name, (o.metadata->>'size')::bigint, o.created_at
    from storage.objects o
    where o.bucket_id = 'os-images' and o.created_at >= p_desde
    order by o.created_at;
$$;

revoke all on function public.backup_listar_tabelas() from public, anon, authenticated;
revoke all on function public.backup_usuarios() from public, anon, authenticated;
revoke all on function public.backup_arquivos(timestamptz) from public, anon, authenticated;
grant execute on function public.backup_listar_tabelas() to service_role;
grant execute on function public.backup_usuarios() to service_role;
grant execute on function public.backup_arquivos(timestamptz) to service_role;
