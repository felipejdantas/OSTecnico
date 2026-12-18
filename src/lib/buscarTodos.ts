// O Supabase devolve no máximo 1000 linhas por busca e corta o resto sem avisar.
// buscarTodos pede página por página até vir uma página incompleta.
// A consulta precisa ter uma ordem estável (terminar em .order('id')), senão
// uma linha pode pular de página entre uma chamada e outra.
const PAGINA = 1000;

type Resposta = PromiseLike<{ data: unknown; error: unknown }>;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- as telas tratam as linhas como any
export async function buscarTodos<T = any>(montar: (de: number, ate: number) => Resposta): Promise<T[]> {
    const todos: T[] = [];
    for (let de = 0; ; de += PAGINA) {
        const { data, error } = await montar(de, de + PAGINA - 1);
        if (error) throw error;
        const linhas = (data as T[] | null) ?? [];
        todos.push(...linhas);
        if (linhas.length < PAGINA) return todos;
    }
}

// Para filtros .in('coluna', ids): manda os ids em lotes (uma lista grande não
// cabe na URL) e pagina cada lote, no máximo 4 lotes ao mesmo tempo.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- idem
export async function buscarPorIds<T = any>(
    ids: string[],
    montar: (lote: string[], de: number, ate: number) => Resposta,
    tamanhoLote = 150,
): Promise<T[]> {
    if (ids.length === 0) return [];
    const lotes: string[][] = [];
    for (let i = 0; i < ids.length; i += tamanhoLote) lotes.push(ids.slice(i, i + tamanhoLote));
    const partes: T[][] = [];
    for (let i = 0; i < lotes.length; i += 4) {
        partes.push(...await Promise.all(lotes.slice(i, i + 4).map((lote) => buscarTodos<T>((de, ate) => montar(lote, de, ate)))));
    }
    return partes.flat();
}
