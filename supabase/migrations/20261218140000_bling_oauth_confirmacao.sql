-- Conexão com o Bling presa ao dono que começou.
-- Antes: o bling-callback gravava os tokens direto na assistência que estava no
-- "state". Quem começasse a conexão podia mandar o link para outra pessoa; se
-- ela autorizasse com o Bling dela, os tokens iam para a assistência de quem
-- mandou o link (e ele passava a emitir notas no Bling da vítima).
-- Agora o callback só guarda os tokens aqui, por 10 minutos, e volta ao app.
-- O app (logado) chama confirmar_bling, que só aceita se quem confirma é o
-- mesmo dono que começou a conexão.

create table if not exists public.bling_oauth_pendentes (
  id uuid primary key default gen_random_uuid(),
  tenant_user_id uuid not null,
  access_token text not null,
  refresh_token text not null,
  access_expires_at timestamptz not null,
  refresh_expires_at timestamptz not null,
  criado_em timestamptz not null default now()
);
alter table public.bling_oauth_pendentes enable row level security;
revoke all on public.bling_oauth_pendentes from anon, authenticated;

create or replace function public.confirmar_bling(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare v_p bling_oauth_pendentes%rowtype; v_uid uuid := auth.uid();
begin
  delete from bling_oauth_pendentes where criado_em < now() - interval '1 hour';
  if v_uid is null then return jsonb_build_object('ok', false, 'motivo', 'não autenticado'); end if;

  select * into v_p from bling_oauth_pendentes where id = p_id for update;
  if v_p.id is null or v_p.criado_em < now() - interval '10 minutes' then
    return jsonb_build_object('ok', false, 'motivo', 'conexão expirada, tente conectar de novo');
  end if;
  -- descarta de qualquer forma: um link vale uma vez só
  delete from bling_oauth_pendentes where id = v_p.id;
  if v_p.tenant_user_id <> v_uid then
    return jsonb_build_object('ok', false, 'motivo', 'esta conexão foi iniciada por outra conta e foi descartada');
  end if;

  insert into bling_connections (tenant_user_id, access_token, refresh_token, access_expires_at, refresh_expires_at, connected_at, updated_at)
  values (v_p.tenant_user_id, v_p.access_token, v_p.refresh_token, v_p.access_expires_at, v_p.refresh_expires_at, now(), now())
  on conflict (tenant_user_id) do update set
    access_token = excluded.access_token, refresh_token = excluded.refresh_token,
    access_expires_at = excluded.access_expires_at, refresh_expires_at = excluded.refresh_expires_at,
    connected_at = excluded.connected_at, updated_at = excluded.updated_at;
  return jsonb_build_object('ok', true);
end $$;

revoke execute on function public.confirmar_bling(uuid) from public, anon;
grant execute on function public.confirmar_bling(uuid) to authenticated;
