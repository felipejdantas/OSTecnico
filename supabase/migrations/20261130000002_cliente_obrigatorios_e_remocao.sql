-- Bot do Telegram, 30/11/2026 (pedido do dono):
-- 1) Cadastro novo so com NOME, TELEFONE, CPF valido e ENDERECO (rua + numero + bairro + cidade/UF).
-- 2) Remocao de UM cliente por id, nunca em massa; recusa se tiver OS ou venda.

create or replace function public.cpf_valido(p text)
returns boolean
language plpgsql
immutable
set search_path to 'public'
as $$
declare d text := regexp_replace(coalesce(p,''), '\D', '', 'g'); s int; r int; i int;
begin
  if length(d) <> 11 or d ~ '^(\d)\1{10}$' then return false; end if;
  s := 0; for i in 1..9 loop s := s + substr(d,i,1)::int * (11 - i); end loop;
  r := (s * 10) % 11; if r = 10 then r := 0; end if;
  if r <> substr(d,10,1)::int then return false; end if;
  s := 0; for i in 1..10 loop s := s + substr(d,i,1)::int * (12 - i); end loop;
  r := (s * 10) % 11; if r = 10 then r := 0; end if;
  return r = substr(d,11,1)::int;
end $$;

create or replace function public.cadastrar_cliente(
  p_user_id uuid, p_nome text, p_phone text,
  p_cep text default null, p_rua text default null, p_bairro text default null,
  p_cidade text default null, p_uf text default null,
  p_numero text default null, p_complemento text default null,
  p_cpf text default null, p_email text default null,
  p_atualizar boolean default false)
returns jsonb
language plpgsql
set search_path to 'public'
as $$
declare
  v_phone text := public.norm_phone(p_phone);
  v_cep text := nullif(regexp_replace(coalesce(p_cep,''), '\D', '', 'g'), '');
  v_cpf text := nullif(regexp_replace(coalesce(p_cpf,''), '\D', '', 'g'), '');
  v_end text;
  v_c customers%rowtype;
  v_outro customers%rowtype;
  v_status text;
  v_faltando text[] := '{}';
begin
  if v_cep is not null and length(v_cep) <> 8 then raise exception 'CEP invalido (precisa de 8 digitos)'; end if;
  if v_cpf is not null and not public.cpf_valido(v_cpf) then raise exception 'CPF invalido'; end if;

  v_end := nullif(trim(both ' ,-' from
             concat_ws(' - ',
               nullif(concat_ws(', ', nullif(trim(p_rua),''), nullif(trim(p_bairro),'')), ''),
               nullif(concat_ws('/', nullif(trim(p_cidade),''), nullif(upper(trim(p_uf)),'')), ''))), '');

  if v_phone is null then raise exception 'telefone obrigatorio'; end if;

  select * into v_c from customers
   where user_id = p_user_id and public.norm_phone(phone) = v_phone
   order by created_at desc limit 1;

  if v_c.id is not null and not p_atualizar then
    return jsonb_build_object('status','ja_existe','customer_id',v_c.id,'nome',v_c.name,'phone',v_phone,'cpf',v_c.cpf,
      'cep',v_c.cep,'endereco',v_c.address,'numero',v_c.number,'complemento',v_c.complement);
  end if;

  if v_cpf is not null then
    select * into v_outro from customers
     where user_id = p_user_id and regexp_replace(coalesce(cpf,''), '\D', '', 'g') = v_cpf
       and id is distinct from v_c.id limit 1;
    if v_outro.id is not null then
      return jsonb_build_object('status','cpf_de_outro_cliente','customer_id',v_outro.id,'nome',v_outro.name,'phone',v_outro.phone);
    end if;
  end if;

  if v_c.id is not null then
    update customers set
      name = coalesce(nullif(trim(p_nome),''), name),
      cep = coalesce(v_cep, cep),
      address = coalesce(v_end, address),
      number = coalesce(nullif(trim(p_numero),''), number),
      complement = coalesce(nullif(trim(p_complemento),''), complement),
      cpf = coalesce(v_cpf, cpf),
      email = coalesce(nullif(trim(p_email),''), email)
    where id = v_c.id returning * into v_c;
    v_status := 'atualizado';
  else
    -- cadastro novo: os 4 obrigatorios
    if coalesce(trim(p_nome),'') = '' then v_faltando := v_faltando || 'nome'::text; end if;
    if v_cpf is null then v_faltando := v_faltando || 'cpf'::text; end if;
    if coalesce(trim(p_rua),'') = '' then v_faltando := v_faltando || 'rua'::text; end if;
    if coalesce(trim(p_numero),'') = '' then v_faltando := v_faltando || 'numero'::text; end if;
    if coalesce(trim(p_bairro),'') = '' or coalesce(trim(p_cidade),'') = '' or coalesce(trim(p_uf),'') = '' then
      v_faltando := v_faltando || 'bairro/cidade/uf (consulte o CEP)'::text;
    end if;
    if array_length(v_faltando,1) > 0 then
      return jsonb_build_object('status','faltando','faltando',v_faltando);
    end if;

    insert into customers (user_id, name, phone, cep, address, number, complement, cpf, email)
    values (p_user_id, trim(p_nome), v_phone, v_cep, v_end, trim(p_numero),
            nullif(trim(p_complemento),''), v_cpf, nullif(trim(p_email),''))
    returning * into v_c;
    v_status := 'criado';
  end if;

  insert into contatos (user_id, phone, nome, customer_id)
  values (p_user_id, v_phone, v_c.name, v_c.id)
  on conflict (user_id, phone) do update
    set customer_id = excluded.customer_id, nome = excluded.nome;

  update quotes set customer_id = v_c.id, guest_name = null, guest_phone = null
   where user_id = p_user_id and customer_id is null
     and status in ('rascunho','aberto','em_negociacao')
     and public.norm_phone(guest_phone) = v_phone;

  return jsonb_build_object('status',v_status,'customer_id',v_c.id,'nome',v_c.name,'phone',v_phone,'cpf',v_c.cpf,
    'cep',v_c.cep,'endereco',v_c.address,'numero',v_c.number,'complemento',v_c.complement);
end $$;

-- Remove exatamente UM cliente, pelo id. Nunca em massa.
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

  -- orcamentos nao convertidos voltam a ser avulsos (nome e telefone ficam no orcamento)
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

grant execute on function public.cpf_valido(text) to service_role;
grant execute on function public.remover_cliente(uuid,uuid) to service_role;
revoke execute on function public.remover_cliente(uuid,uuid) from public, anon, authenticated;
