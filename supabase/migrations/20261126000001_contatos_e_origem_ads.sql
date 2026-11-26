-- Central de Orcamentos - Parte 1 e Etapa 0 (26/11/2026)
-- Ja aplicado no banco em 26/11/2026 (migrations: lead_origens_google_ads, contatos_whatsapp,
-- contatos_origem_fix_e_vinculo_clientes). Copia para o historico do repositorio.

-- Telefone BR normalizado para 11 digitos (DDD + numero), igual a customers/quotes
create or replace function public.norm_phone(p text)
returns text language sql immutable set search_path = public as $$
  with d as (select regexp_replace(coalesce(p,''), '\D', '', 'g') as v),
  s as (select case when length(v) >= 12 and left(v,2) = '55' then substr(v,3) else v end as v from d)
  select case
    when length(v) = 10 and substr(v,3,1) in ('6','7','8','9') then substr(v,1,2) || '9' || substr(v,3)
    when v = '' then null
    else v end
  from s;
$$;

-- Registro de cada conversa vinda do anuncio Google Ads (mensagem pre-preenchida do site)
create table if not exists public.lead_origens (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  user_id uuid not null,
  phone text not null,
  nome text,
  origem text not null default 'google_ads',
  mensagem text,
  wa_message_id text unique
);
create index if not exists lead_origens_phone_idx on public.lead_origens (public.norm_phone(phone));
create index if not exists lead_origens_created_idx on public.lead_origens (created_at);
alter table public.lead_origens enable row level security;
drop policy if exists lead_origens_select on public.lead_origens;
create policy lead_origens_select on public.lead_origens for select to authenticated
  using (user_id = (select public.current_tenant_id()));

create or replace view public.v_conversao_origem_mensal with (security_invoker = true) as
with l as (
  select distinct on (public.norm_phone(phone), date_trunc('month', created_at at time zone 'America/Recife'))
    user_id, origem, public.norm_phone(phone) as phone, created_at,
    date_trunc('month', created_at at time zone 'America/Recife')::date as mes
  from public.lead_origens
  order by public.norm_phone(phone), date_trunc('month', created_at at time zone 'America/Recife'), created_at
),
x as (
  select l.*,
    exists (select 1 from public.quotes q left join public.customers c on c.id = q.customer_id
            where q.user_id = l.user_id and q.created_at >= l.created_at - interval '1 day'
              and public.norm_phone(coalesce(q.guest_phone, c.phone)) = l.phone) as tem_orcamento,
    exists (select 1 from public.service_orders o left join public.customers c on c.id = o.customer_id
            where o.user_id = l.user_id and o.created_at >= l.created_at - interval '1 day'
              and public.norm_phone(coalesce(o.guest_phone, c.phone)) = l.phone) as tem_os
  from l
)
select user_id, mes, origem,
  count(*) as leads,
  count(*) filter (where tem_orcamento) as com_orcamento,
  count(*) filter (where tem_os) as com_os,
  round(100.0 * count(*) filter (where tem_os) / nullif(count(*),0), 1) as conversao_os_pct
from x group by user_id, mes, origem;

-- Contatos do WhatsApp (substitui a Data Table "Lista de clientes" do n8n).
-- Separado de customers: so vira cliente quando o orcamento vira OS/venda.
create table if not exists public.contatos (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  phone text not null,
  nome text,
  nome_whatsapp text,
  origem text,
  origem_em timestamptz,
  primeiro_contato_em timestamptz not null default now(),
  ultimo_contato_cliente_em timestamptz,
  customer_id uuid references public.customers(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint contatos_user_phone_key unique (user_id, phone)
);

create or replace function public.contatos_normaliza() returns trigger
language plpgsql set search_path = public as $$
begin
  new.phone := public.norm_phone(new.phone);
  if new.phone is null then raise exception 'telefone invalido'; end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists trg_contatos_normaliza on public.contatos;
create trigger trg_contatos_normaliza before insert or update on public.contatos
  for each row execute function public.contatos_normaliza();

create index if not exists contatos_customer_idx on public.contatos (customer_id);
alter table public.contatos enable row level security;
drop policy if exists contatos_select on public.contatos;
create policy contatos_select on public.contatos for select to authenticated using (user_id = (select public.current_tenant_id()));
drop policy if exists contatos_update on public.contatos;
create policy contatos_update on public.contatos for update to authenticated using (user_id = (select public.current_tenant_id()));

-- Chamado pelo n8n (ZAP DANTAS INFO) a cada mensagem do cliente
create or replace function public.registrar_mensagem_cliente(p_user_id uuid, p_phone text, p_nome_whatsapp text, p_texto text, p_wa_message_id text)
returns jsonb language plpgsql set search_path = public as $$
declare
  v_phone text := public.norm_phone(p_phone);
  v_ads boolean := coalesce(p_texto,'') ~* 'an[uú]ncio do google';
  v_id uuid; v_novo boolean;
begin
  if v_phone is null then return jsonb_build_object('ok', false, 'motivo', 'telefone vazio'); end if;
  insert into contatos (user_id, phone, nome_whatsapp, origem, origem_em, ultimo_contato_cliente_em)
  values (p_user_id, v_phone, nullif(p_nome_whatsapp,''), case when v_ads then 'google_ads' else 'whatsapp' end, now(), now())
  on conflict (user_id, phone) do update set
    ultimo_contato_cliente_em = now(),
    nome_whatsapp = coalesce(nullif(excluded.nome_whatsapp,''), contatos.nome_whatsapp),
    origem = case when v_ads and (contatos.origem is null or (contatos.origem = 'whatsapp' and contatos.primeiro_contato_em > now() - interval '10 minutes'))
                  then 'google_ads' else contatos.origem end,
    origem_em = case when v_ads and (contatos.origem is null or (contatos.origem = 'whatsapp' and contatos.primeiro_contato_em > now() - interval '10 minutes'))
                  then now() else contatos.origem_em end
  returning id, (xmax = 0) into v_id, v_novo;
  if v_ads then
    insert into lead_origens (user_id, phone, nome, origem, mensagem, wa_message_id)
    values (p_user_id, v_phone, nullif(p_nome_whatsapp,''), 'google_ads', left(p_texto, 500), nullif(p_wa_message_id,''))
    on conflict (wa_message_id) do nothing;
  end if;
  return jsonb_build_object('ok', true, 'contato_id', v_id, 'novo', v_novo, 'google_ads', v_ads);
end $$;

-- Chamado pelo n8n quando o agente descobre o nome (nao sobrescreve nome ja salvo)
create or replace function public.definir_nome_contato(p_user_id uuid, p_phone text, p_nome text)
returns jsonb language plpgsql set search_path = public as $$
declare v_phone text := public.norm_phone(p_phone);
begin
  if v_phone is null or coalesce(trim(p_nome),'') = '' then return jsonb_build_object('ok', false); end if;
  insert into contatos (user_id, phone, nome) values (p_user_id, v_phone, trim(p_nome))
  on conflict (user_id, phone) do update set nome = coalesce(nullif(contatos.nome,''), excluded.nome);
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.registrar_mensagem_cliente(uuid,text,text,text,text) from public, anon, authenticated;
revoke all on function public.definir_nome_contato(uuid,text,text) from public, anon, authenticated;
grant execute on function public.registrar_mensagem_cliente(uuid,text,text,text,text) to service_role;
grant execute on function public.definir_nome_contato(uuid,text,text) to service_role;

-- Importacao inicial (feita uma vez em 26/11/2026): 683 linhas da Data Table do n8n
-- e vinculo contatos.customer_id pelos telefones de customers (172 casados).
