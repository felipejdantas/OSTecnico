-- NF-e também a partir de Pedido de Venda (sales_orders), não só de OS.
-- Cada emissão aponta para exatamente uma origem: uma OS ou uma venda.
alter table public.nfe_emissions alter column service_order_id drop not null;
alter table public.nfe_emissions
  add column if not exists sales_order_id uuid references public.sales_orders(id) on delete restrict;

alter table public.nfe_emissions drop constraint if exists nfe_emissions_one_source;
alter table public.nfe_emissions add constraint nfe_emissions_one_source
  check ((service_order_id is null) <> (sales_order_id is null));

-- Mesma trava da OS: no máximo uma NF-e ativa por venda.
create unique index if not exists nfe_emissions_one_active_per_sale
  on public.nfe_emissions (sales_order_id)
  where status in ('processando', 'enviada', 'emitida');

comment on table public.nfe_emissions is
  'NF-e de produtos emitidas via Bling a partir de uma OS ou de um Pedido de Venda. Escrita apenas pela Edge Function bling-nfe (service role).';
