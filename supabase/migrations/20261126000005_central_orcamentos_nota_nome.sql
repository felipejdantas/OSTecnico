-- Central de Orcamentos (26/11/2026): busca por nome exige que TODA palavra digitada combine.
-- Antes "tiago nascimento" devolvia 3 pessoas so pelo "Nascimento" e nao achava o Tiago certo.
-- Aplicado no banco como migration central_orcamentos_nota_nome_por_palavra.
create or replace function public.f_nota_nome(p_busca text, p_nome text)
returns numeric language sql immutable set search_path = public, extensions as $$
  with w as (select x from unnest(regexp_split_to_array(public.f_norm(p_busca), '\s+')) x where length(x) >= 3),
  s as (select extensions.strict_word_similarity(x, public.f_norm(p_nome)) v from w)
  select case when (select count(*) from w) = 0 then 0
              when (select min(v) from s) < 0.45 then 0
              else round((select avg(v) from s)::numeric, 3) end;
$$;
-- buscar_contato, consultar_os e listar_orcamentos passaram a usar public.f_nota_nome(termo, nome)
-- no lugar de strict_word_similarity (mesmo corte >= 0,5). Corpo completo: ver migration no banco.
