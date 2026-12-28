import { useEffect, useLayoutEffect, useRef } from 'react';

/**
 * Faz o botão "voltar" do celular/navegador fechar um formulário, painel ou
 * modal aberto, em vez de sair da tela (o que levava ao dashboard).
 *
 * Ao abrir, empilha uma entrada no histórico com a mesma URL. O voltar consome
 * essa entrada e chama onClose. Se fechar pelo botão da tela, a entrada é
 * removida (history.back) para o próximo voltar não "fazer nada".
 *
 * Painéis empilhados (modal dentro de formulário) funcionam: cada voltar fecha
 * só o de cima, porque cada um só fecha quando a entrada dele sai do topo.
 */
export function useCloseOnBack(open: boolean, onClose: () => void) {
    const onCloseRef = useRef(onClose);
    useLayoutEffect(() => {
        onCloseRef.current = onClose;
    });
    const markerRef = useRef<string | null>(null);
    const pendingBackRef = useRef<number | null>(null);

    useEffect(() => {
        if (!open) return;

        if (pendingBackRef.current !== null) {
            // Remontagem imediata (StrictMode em dev): reaproveita a entrada que já existe.
            window.clearTimeout(pendingBackRef.current);
            pendingBackRef.current = null;
        } else {
            markerRef.current = Math.random().toString(36).slice(2);
            window.history.pushState({ ...window.history.state, __panel: markerRef.current }, '');
        }
        const marker = markerRef.current;
        let closedByBack = false;

        const onPop = () => {
            if (window.history.state?.__panel === marker) return; // voltou só até este painel
            closedByBack = true;
            onCloseRef.current();
        };
        window.addEventListener('popstate', onPop);

        return () => {
            window.removeEventListener('popstate', onPop);
            if (closedByBack) return;
            pendingBackRef.current = window.setTimeout(() => {
                pendingBackRef.current = null;
                // Só desfaz se a entrada deste painel ainda está no topo (fechou pelo
                // botão). Se a tela navegou para outra rota, não mexe no histórico.
                if (window.history.state?.__panel === marker) window.history.back();
            }, 0);
        };
    }, [open]);
}
