import { useEffect, useState } from 'react';

/**
 * Estado de tela (filtro, aba, lista aberta, busca) guardado na entrada atual
 * do histórico do navegador. Ao abrir uma OS e voltar, a tela é montada de
 * novo e recupera o que estava escolhido. Entrar pela barra lateral cria uma
 * entrada nova, então a tela abre limpa.
 *
 * Fica em history.state.__view, ao lado do que o React Router guarda lá
 * (usr, key, idx), que é preservado.
 */
export function readHistoryView<T>(key: string): T | undefined {
    return window.history.state?.__view?.[key];
}

export function saveHistoryView(key: string, value: unknown) {
    const state = window.history.state || {};
    window.history.replaceState({ ...state, __view: { ...state.__view, [key]: value } }, '');
}

export function useHistoryState<T>(key: string, initial: T) {
    const [value, setValue] = useState<T>(() => {
        const saved = readHistoryView<T>(key);
        return saved === undefined ? initial : saved;
    });
    useEffect(() => {
        saveHistoryView(key, value);
    }, [key, value]);
    return [value, setValue] as const;
}
