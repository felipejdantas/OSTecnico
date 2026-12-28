-- Garantia do cadastro do produto também na venda e na OS (28/12/2026).
-- Bug: a venda 38 (convertida do orçamento 117, placa-mãe com 300 dias) ficou
-- com o item sem garantia. A conversão rodou numa aba aberta antes do deploy
-- de 26/12, com o código antigo. Para não depender do app (aba velha, n8n,
-- bot), o banco preenche a garantia em todo item novo, como já faz no orçamento.
-- Item com garantia informada é respeitado; só o vazio puxa do cadastro.

create or replace function public.item_default_warranty()
returns trigger language plpgsql set search_path to 'public' as $$
begin
  if new.warranty_days is null and new.product_id is not null then
    select nullif(p.warranty_days, 0) into new.warranty_days from products p where p.id = new.product_id;
  end if;
  return new;
end $$;

create or replace trigger trg_quote_item_default_warranty
  before insert on public.quote_items
  for each row execute function public.item_default_warranty();

create or replace trigger trg_sale_item_default_warranty
  before insert on public.sale_items
  for each row execute function public.item_default_warranty();

create or replace trigger trg_service_order_item_default_warranty
  before insert on public.service_order_items
  for each row execute function public.item_default_warranty();

-- Itens já gravados sem garantia: puxa do cadastro atual do produto.
update public.sale_items si
   set warranty_days = p.warranty_days
  from public.products p
 where p.id = si.product_id and si.warranty_days is null and coalesce(p.warranty_days, 0) > 0;

-- OS: SEM preenchimento retroativo de propósito. Qualquer UPDATE em
-- service_order_items dispara trg_reset_approval_items, que zera a aprovação
-- do cliente. Itens de OS antigos ficam como estão; os novos já entram certos.
