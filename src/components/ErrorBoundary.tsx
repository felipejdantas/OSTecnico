import { Component, type ReactNode } from 'react';

// Depois de um deploy, os arquivos da versão antiga somem do servidor. Quem
// estava com o app aberto, ao abrir outra tela, pede um arquivo que não existe
// mais. Nesse caso basta recarregar a página uma vez para pegar a versão nova.
// O contador no sessionStorage evita ficar recarregando sem parar se o problema
// for outro: no máximo 2 vezes seguidas. Ele zera quando o app fica aberto
// normalmente por 30 s (zerarRecargas, chamado no main.tsx).
const MARCA = 'recargas-por-versao-nova';

export function recarregarPorVersaoNova(): boolean {
    const feitas = Number(sessionStorage.getItem(MARCA) || 0);
    if (feitas >= 2) return false;
    sessionStorage.setItem(MARCA, String(feitas + 1));
    window.location.reload();
    return true;
}

export function zerarRecargas() {
    sessionStorage.removeItem(MARCA);
}

function ehArquivoDeVersaoAntiga(erro: unknown): boolean {
    const msg = erro instanceof Error ? erro.message : String(erro);
    return /dynamically imported module|Importing a module script failed|error loading dynamically imported module|Failed to fetch dynamically/i.test(msg);
}

type Estado = { erro: unknown };

export class ErrorBoundary extends Component<{ children: ReactNode }, Estado> {
    state: Estado = { erro: null };

    static getDerivedStateFromError(erro: unknown): Estado {
        return { erro };
    }

    componentDidCatch(erro: unknown) {
        console.error('Erro na tela:', erro);
        if (ehArquivoDeVersaoAntiga(erro)) recarregarPorVersaoNova();
    }

    render() {
        if (!this.state.erro) return this.props.children;
        return (
            <div className="min-h-screen flex items-center justify-center p-6">
                <div className="max-w-sm text-center space-y-4">
                    <h1 className="text-lg font-semibold text-gray-900">Algo deu errado nesta tela</h1>
                    <p className="text-sm text-gray-600">Recarregue a página. Se continuar, avise o responsável pelo sistema.</p>
                    <button
                        type="button"
                        onClick={() => window.location.reload()}
                        className="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700"
                    >
                        Recarregar
                    </button>
                </div>
            </div>
        );
    }
}
