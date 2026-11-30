-- Cadastro de cliente pelo bot do Telegram (Central de Orcamentos), 30/11/2026.
-- Endereco no mesmo formato do app: "Rua X, Bairro - Cidade/UF". CEP so digitos.
-- Telefone ja cadastrado: devolve status ja_existe sem mudar nada (p_atualizar=true para atualizar).
-- Liga o contato do WhatsApp e os orcamentos abertos daquele telefone ao cadastro.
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
  v_end text;
  v_c customers%rowtype;
  v_status text;
begin
  if coalesce(trim(p_nome),'') = '' then raise exception 'nome obrigatorio'; end if;
  if v_phone is null then raise exception 'telefone obrigatorio'; end if;
  if v_cep is not null and length(v_cep) <> 8 then raise exception 'CEP invalido (precisa de 8 digitos)'; end if;

  v_end := nullif(trim(both ' ,-' from
             concat_ws(' - ',
               nullif(concat_ws(', ', nullif(trim(p_rua),''), nullif(trim(p_bairro),'')), ''),
               nullif(concat_ws('/', nullif(trim(p_cidade),''), nullif(upper(trim(p_uf)),'')), ''))), '');

  select * into v_c from customers
   where user_id = p_user_id and public.norm_phone(phone) = v_phone
   order by created_at desc limit 1;

  if v_c.id is not null and not p_atualizar then
    return jsonb_build_object('status','ja_existe','customer_id',v_c.id,'nome',v_c.name,'phone',v_phone,
      'cep',v_c.cep,'endereco',v_c.address,'numero',v_c.number,'complemento',v_c.complement);
  end if;

  if v_c.id is not null then
    update customers set
      name = trim(p_nome),
      cep = coalesce(v_cep, cep),
      address = coalesce(v_end, address),
      number = coalesce(nullif(trim(p_numero),''), number),
      complement = coalesce(nullif(trim(p_complemento),''), complement),
      cpf = coalesce(nullif(trim(p_cpf),''), cpf),
      email = coalesce(nullif(trim(p_email),''), email)
    where id = v_c.id returning * into v_c;
    v_status := 'atualizado';
  else
    insert into customers (user_id, name, phone, cep, address, number, complement, cpf, email)
    values (p_user_id, trim(p_nome), v_phone, v_cep, v_end, nullif(trim(p_numero),''),
            nullif(trim(p_complemento),''), nullif(trim(p_cpf),''), nullif(trim(p_email),''))
    returning * into v_c;
    v_status := 'criado';
  end if;

  insert into contatos (user_id, phone, nome, customer_id)
  values (p_user_id, v_phone, trim(p_nome), v_c.id)
  on conflict (user_id, phone) do update
    set customer_id = excluded.customer_id, nome = excluded.nome;

  update quotes set customer_id = v_c.id, guest_name = null, guest_phone = null
   where user_id = p_user_id and customer_id is null
     and status in ('rascunho','aberto','em_negociacao')
     and public.norm_phone(guest_phone) = v_phone;

  return jsonb_build_object('status',v_status,'customer_id',v_c.id,'nome',v_c.name,'phone',v_phone,
    'cep',v_c.cep,'endereco',v_c.address,'numero',v_c.number,'complemento',v_c.complement);
end $$;

grant execute on function public.cadastrar_cliente(uuid,text,text,text,text,text,text,text,text,text,text,text,boolean) to service_role;
revoke execute on function public.cadastrar_cliente(uuid,text,text,text,text,text,text,text,text,text,text,text,boolean) from public, anon, authenticated;
