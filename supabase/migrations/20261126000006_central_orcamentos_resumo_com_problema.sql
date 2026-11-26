-- Central de Orcamentos (26/11/2026): resumo_orcamento devolve 'problema' (quotes.notes) e
-- texto vazio em notes/equipment vira nulo. Aplicado como central_orcamentos_resumo_com_problema.
create or replace function public.quotes_limpa_vazios() returns trigger
language plpgsql set search_path = public as $$
begin
  new.notes := nullif(trim(new.notes), '');
  new.equipment := nullif(trim(new.equipment), '');
  return new;
end $$;
create trigger trg_quotes_limpa_vazios before insert or update of notes, equipment on public.quotes
  for each row execute function public.quotes_limpa_vazios();
-- resumo_orcamento: + 'problema', nullif(trim(q.notes), '')  (corpo completo na migration do banco)
