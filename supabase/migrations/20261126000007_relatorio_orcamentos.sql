-- Central de Orcamentos (26/11/2026): relatorio de orcamentos para a tela "Relatório de Orçamentos".
-- Coorte = orcamentos CRIADOS no periodo (data de Recife), sem rascunhos. O status e o de hoje.
-- security invoker: o RLS de quotes/contatos limita ao tenant de quem chama.
create or replace function public.relatorio_orcamentos(p_inicio date, p_fim date)
returns jsonb language sql stable set search_path = public as $$
  with uid as (select public.current_tenant_id() id),
  q as (
    select q.*, public.quote_total(q.id) total, coalesce(c.name, q.guest_name) cli,
           (q.created_at at time zone 'America/Recife')::date dia
      from quotes q left join customers c on c.id = q.customer_id, uid
     where q.user_id = uid.id and q.status <> 'rascunho'
       and (q.created_at at time zone 'America/Recife')::date between p_inicio and p_fim
  ),
  ct as (
    select ct.*, coalesce(ct.origem, 'desconhecida') org from contatos ct, uid
     where ct.user_id = uid.id
       and (ct.primeiro_contato_em at time zone 'America/Recife')::date between p_inicio and p_fim
  ),
  ct2 as (
    select ct.org,
      exists (select 1 from quotes x left join customers c on c.id = x.customer_id
               where x.user_id = ct.user_id and x.status <> 'rascunho' and x.created_at >= ct.primeiro_contato_em - interval '1 day'
                 and (x.contato_id = ct.id or public.norm_phone(coalesce(x.guest_phone, c.phone)) = ct.phone)) tem_orc,
      exists (select 1 from service_orders o left join customers c on c.id = o.customer_id
               where o.user_id = ct.user_id and o.created_at >= ct.primeiro_contato_em - interval '1 day'
                 and public.norm_phone(coalesce(o.guest_phone, c.phone)) = ct.phone) tem_os
    from ct
  ),
  meses as (
    select generate_series(date_trunc('month', p_fim) - interval '5 months', date_trunc('month', p_fim), interval '1 month')::date m
  )
  select jsonb_build_object(
    'periodo', jsonb_build_object('inicio', p_inicio, 'fim', p_fim),
    'resumo', (select jsonb_build_object(
        'criados', count(*),
        'enviados', count(*) filter (where enviado_em is not null),
        'convertidos', count(*) filter (where status = 'convertido'),
        'perdidos', count(*) filter (where status = 'perdido'),
        'em_andamento', count(*) filter (where status in ('aberto','em_negociacao')),
        'valor_total', coalesce(sum(total), 0),
        'valor_convertido', coalesce(sum(total) filter (where status = 'convertido'), 0),
        'valor_perdido', coalesce(sum(total) filter (where status = 'perdido'), 0),
        'valor_em_andamento', coalesce(sum(total) filter (where status in ('aberto','em_negociacao')), 0),
        'recuperados', count(*) filter (where status = 'convertido' and acompanhamentos_enviados > 0),
        'valor_recuperado', coalesce(sum(total) filter (where status = 'convertido' and acompanhamentos_enviados > 0), 0),
        'taxa_conversao', round(100.0 * count(*) filter (where status = 'convertido') / nullif(count(*), 0), 1),
        'ticket_medio', round(avg(total) filter (where status = 'convertido'), 2)) from q),
    'motivos', coalesce((select jsonb_agg(jsonb_build_object('motivo', coalesce(motivo_perda, 'sem_motivo'), 'qtd', n, 'valor', v) order by n desc)
        from (select motivo_perda, count(*) n, sum(total) v from q where status = 'perdido' group by motivo_perda) m), '[]'),
    'canais', coalesce((select jsonb_agg(jsonb_build_object('canal', canal, 'criados', n, 'convertidos', cv) order by n desc)
        from (select canal, count(*) n, count(*) filter (where status = 'convertido') cv from q group by canal) m), '[]'),
    'origens', coalesce((select jsonb_agg(jsonb_build_object('origem', org, 'contatos', n, 'com_orcamento', co, 'com_os', cs,
                          'conversao', round(100.0 * cs / nullif(n, 0), 1)) order by n desc)
        from (select org, count(*) n, count(*) filter (where tem_orc) co, count(*) filter (where tem_os) cs from ct2 group by org) m), '[]'),
    'serie', (select jsonb_agg(jsonb_build_object('mes', to_char(m, 'YYYY-MM'), 'criados', coalesce(s.n, 0), 'convertidos', coalesce(s.cv, 0), 'perdidos', coalesce(s.pd, 0)) order by m)
        from meses left join (
          select date_trunc('month', x.created_at at time zone 'America/Recife')::date mm, count(*) n,
                 count(*) filter (where x.status = 'convertido') cv, count(*) filter (where x.status = 'perdido') pd
            from quotes x, uid where x.user_id = uid.id and x.status <> 'rascunho' group by 1) s on s.mm = meses.m),
    'perdidos', coalesce((select jsonb_agg(jsonb_build_object('numero', quote_number, 'cliente', cli, 'total', total, 'motivo', motivo_perda,
                          'detalhe', motivo_detalhe, 'data', dia) order by created_at desc)
        from (select * from q where status = 'perdido' order by created_at desc limit 30) p), '[]'),
    'em_andamento', coalesce((select jsonb_agg(jsonb_build_object('numero', quote_number, 'cliente', cli, 'total', total, 'status', status,
                          'enviado_em', enviado_em, 'acompanhamentos', acompanhamentos_enviados, 'data_retomar', data_retomar) order by created_at desc)
        from (select * from q where status in ('aberto','em_negociacao') order by created_at desc limit 30) p), '[]')
  );
$$;
grant execute on function public.relatorio_orcamentos(date, date) to authenticated;
