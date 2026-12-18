-- Bot do Telegram (Central de Orçamentos): ações que alteram dados só rodam
-- depois de o Felipe tocar em "Confirmar". A IA do bot não executa mais essas
-- funções: ela chama propor_acao_bot, que só guarda o pedido. O n8n mostra a
-- ação (descrição montada aqui, a partir dos dados reais, não do texto da IA)
-- com os botões, e só o clique chama pegar_acao_bot e executa a função.
-- Motivo: nome de cliente e de contato do WhatsApp chegam à IA pelas
-- ferramentas de busca; um nome malicioso não pode fazer a IA alterar dados.

-- remover_cliente estava na migração 20261130000002, mas só a primeira parte
-- dela foi aplicada no banco; a função nunca existiu e o bot falhava ao remover.
create or replace function public.remover_cliente(p_user_id uuid, p_customer_id uuid)
returns jsonb
language plpgsql
set search_path to 'public'
as $$
declare v_c customers%rowtype; v_os int; v_vendas int; v_orc int; v_n int;
begin
  if p_customer_id is null then raise exception 'informe o cliente (customer_id)'; end if;

  select * into v_c from customers where id = p_customer_id and user_id = p_user_id for update;
  if v_c.id is null then raise exception 'cliente nao encontrado'; end if;

  select count(*) into v_os from service_orders where customer_id = v_c.id;
  select count(*) into v_vendas from sales_orders where customer_id = v_c.id;
  if v_os > 0 or v_vendas > 0 then
    return jsonb_build_object('status','bloqueado','nome',v_c.name,'os',v_os,'vendas',v_vendas,
      'motivo','cliente tem OS ou venda; nao pode ser removido');
  end if;

  update quotes set guest_name = v_c.name, guest_phone = public.norm_phone(v_c.phone), customer_id = null
   where customer_id = v_c.id;
  get diagnostics v_orc = row_count;

  update contatos set customer_id = null where customer_id = v_c.id;

  delete from customers where id = v_c.id and user_id = p_user_id;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'remocao abortada: % linhas afetadas', v_n; end if;

  return jsonb_build_object('status','removido','nome',v_c.name,'phone',v_c.phone,'cpf',v_c.cpf,
    'endereco',v_c.address,'numero',v_c.number,'orcamentos_desligados',v_orc);
end $$;

create table if not exists public.tg_acoes_pendentes (
  id uuid primary key default gen_random_uuid(),
  rpc text not null check (rpc in (
    'mudar_status_orcamento','converter_orcamento_os','cadastrar_item_rapido',
    'cadastrar_cliente','remover_cliente','aplicar_desconto_orcamento')),
  args jsonb not null,
  status text not null default 'pendente' check (status in ('pendente','executando','executada','falhou','cancelada')),
  avisado boolean not null default false,
  criado_em timestamptz not null default now(),
  concluido_em timestamptz,
  resultado jsonb
);
alter table public.tg_acoes_pendentes enable row level security;
revoke all on public.tg_acoes_pendentes from anon, authenticated;

-- A IA chama esta função no lugar da função real. Nada é alterado aqui.
create or replace function public.propor_acao_bot(p_rpc text, p_args jsonb)
returns jsonb
language plpgsql
set search_path to 'public'
as $$
declare v_id uuid;
begin
  insert into tg_acoes_pendentes (rpc, args) values (p_rpc, coalesce(p_args, '{}'::jsonb)) returning id into v_id;
  return jsonb_build_object('status','aguardando_confirmacao','acao_id',v_id,
    'mensagem','Nada foi feito ainda. O Felipe vai receber a acao com o botao Confirmar; so o clique dele executa. Diga em 1 frase o que vai acontecer quando ele confirmar.');
end $$;

-- Descrição da ação a partir dos dados reais (nunca do texto da IA).
create or replace function public.descrever_acao_bot(p_rpc text, a jsonb)
returns text
language plpgsql
stable
set search_path to 'public'
as $$
declare v_q text; v_c text;
begin
  if a ? 'p_quote_id' then
    select '#' || q.quote_number || ' (' || coalesce(c.name, q.guest_name, 'sem nome') || ')' into v_q
      from quotes q left join customers c on c.id = q.customer_id
     where q.id = nullif(a->>'p_quote_id','')::uuid;
    v_q := coalesce(v_q, '(orçamento não encontrado)');
  end if;
  if p_rpc = 'remover_cliente' then
    select c.name || ' - tel ' || coalesce(c.phone, '?') into v_c from customers c
     where c.id = nullif(a->>'p_customer_id','')::uuid and c.user_id = nullif(a->>'p_user_id','')::uuid;
    v_c := coalesce(v_c, '(cliente não encontrado)');
  end if;
  return case p_rpc
    when 'converter_orcamento_os' then 'Converter em OS o orçamento ' || v_q
    when 'mudar_status_orcamento' then 'Mudar o orçamento ' || v_q || ' para ' || coalesce(a->>'p_status','?')
         || coalesce(' (motivo: ' || nullif(a->>'p_motivo','') || ')', '')
         || coalesce(' - lembrar em ' || nullif(a->>'p_data_retomar',''), '')
    when 'aplicar_desconto_orcamento' then
         case when coalesce((a->>'p_valor')::numeric, 0) = 0 then 'Tirar o desconto do orçamento ' || v_q
              when a->>'p_tipo' = 'percent' then 'Desconto de ' || (a->>'p_valor') || '% no orçamento ' || v_q
              else 'Desconto de R$ ' || (a->>'p_valor') || ' no orçamento ' || v_q end
    when 'cadastrar_item_rapido' then 'Cadastrar ' || coalesce(a->>'p_tipo','item') || ' novo: ' || coalesce(a->>'p_nome','?')
         || ' - R$ ' || coalesce(a->>'p_preco_venda','?')
    when 'cadastrar_cliente' then
         case when coalesce((a->>'p_atualizar')::boolean, false) then 'Atualizar' else 'Cadastrar' end
         || ' cliente: ' || coalesce(a->>'p_nome','?') || ', tel ' || coalesce(a->>'p_phone','?')
         || coalesce(', CPF ' || nullif(a->>'p_cpf',''), '')
         || coalesce(', ' || nullif(a->>'p_rua',''), '') || coalesce(', ' || nullif(a->>'p_numero',''), '')
         || coalesce(' ' || nullif(a->>'p_complemento',''), '') || coalesce(' - ' || nullif(a->>'p_bairro',''), '')
    when 'remover_cliente' then 'REMOVER o cliente ' || v_c || '. Não dá para desfazer.'
    else p_rpc end;
end $$;

-- Ações novas que ainda não foram mostradas ao Felipe (marca como mostradas).
create or replace function public.acoes_bot_para_avisar()
returns table (id uuid, descricao text)
language plpgsql
set search_path to 'public'
as $$
begin
  return query
  with novas as (
    update tg_acoes_pendentes t set avisado = true
     where t.status = 'pendente' and not t.avisado and t.criado_em > now() - interval '10 minutes'
    returning t.id, t.rpc, t.args, t.criado_em
  )
  select n.id, descrever_acao_bot(n.rpc, n.args) from novas n order by n.criado_em;
end $$;

-- Clique em Confirmar: pega a ação uma única vez (dois cliques não executam
-- duas vezes) e só se tiver menos de 30 minutos.
create or replace function public.pegar_acao_bot(p_id uuid)
returns table (id uuid, rpc text, args jsonb, descricao text)
language plpgsql
set search_path to 'public'
as $$
begin
  return query
  update tg_acoes_pendentes t set status = 'executando'
   where t.id = p_id and t.status = 'pendente' and t.criado_em > now() - interval '30 minutes'
  returning t.id, t.rpc, t.args, descrever_acao_bot(t.rpc, t.args);
end $$;

create or replace function public.concluir_acao_bot(p_id uuid, p_ok boolean, p_resultado jsonb)
returns void
language sql
set search_path to 'public'
as $$
  update tg_acoes_pendentes set status = case when p_ok then 'executada' else 'falhou' end,
         concluido_em = now(), resultado = p_resultado
   where id = p_id and status = 'executando';
$$;

create or replace function public.cancelar_acao_bot(p_id uuid)
returns boolean
language plpgsql
set search_path to 'public'
as $$
declare v_n int;
begin
  update tg_acoes_pendentes set status = 'cancelada', concluido_em = now()
   where id = p_id and status = 'pendente';
  get diagnostics v_n = row_count;
  return v_n = 1;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'remover_cliente(uuid,uuid)','propor_acao_bot(text,jsonb)','descrever_acao_bot(text,jsonb)',
    'acoes_bot_para_avisar()','pegar_acao_bot(uuid)','concluir_acao_bot(uuid,boolean,jsonb)','cancelar_acao_bot(uuid)']
  loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
