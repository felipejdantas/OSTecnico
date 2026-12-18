import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
    console.warn('Missing Supabase environment variables. Please check your .env file.');
}

// Sem tempo-limite, uma conexão que trava (Wi-Fi ruim, 4G caindo) deixa a tela
// em "Carregando..." para sempre. Envio de foto tem prazo maior. Funções (Bling,
// emissão de NF) ficam sem prazo: se o navegador desistisse, o servidor podia
// terminar de emitir a nota e o usuário, ao tentar de novo, emitiria duas.
function prazoDe(url: string): number | null {
    if (url.includes('/functions/v1/')) return null;
    if (url.includes('/storage/v1/')) return 120_000;
    return 30_000;
}

function fetchComPrazo(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const prazo = prazoDe(url);
    if (prazo === null) return fetch(input, init);
    const controle = new AbortController();
    const timer = setTimeout(() => controle.abort(new DOMException('A conexão demorou demais. Tente de novo.', 'TimeoutError')), prazo);
    const sinalOriginal = init?.signal;
    const repassar = () => controle.abort(sinalOriginal?.reason);
    if (sinalOriginal) {
        if (sinalOriginal.aborted) controle.abort(sinalOriginal.reason);
        else sinalOriginal.addEventListener('abort', repassar, { once: true });
    }
    return fetch(input, { ...init, signal: controle.signal }).finally(() => {
        clearTimeout(timer);
        sinalOriginal?.removeEventListener('abort', repassar);
    });
}

export const supabase = createClient(
    supabaseUrl || '',
    supabaseAnonKey || '',
    { global: { fetch: fetchComPrazo } }
);
