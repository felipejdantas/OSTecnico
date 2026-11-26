// Status do orçamento (Central de Orçamentos, 26/11/2026). As regras de
// transição ficam no banco (função mudar_status_orcamento); aqui só rótulos.
export const QUOTE_STATUS_CONFIG: Record<string, { label: string; color: string }> = {
    rascunho: { label: 'Rascunho', color: 'bg-gray-100 text-gray-600' },
    aberto: { label: 'Aberto', color: 'bg-blue-100 text-blue-700' },
    em_negociacao: { label: 'Em negociação', color: 'bg-amber-100 text-amber-700' },
    convertido: { label: 'Convertido', color: 'bg-green-100 text-green-700' },
    perdido: { label: 'Perdido', color: 'bg-red-100 text-red-700' },
};

export const LOST_REASONS: Record<string, string> = {
    preco: 'Achou caro',
    sem_resposta: 'Sem resposta',
    desistiu: 'Desistiu',
    comprou_outro_lugar: 'Comprou em outro lugar',
    outro: 'Outro',
};

export interface QuoteStatusInfo {
    id: string;
    quote_number: number;
    status: string;
    motivo_perda?: string | null;
    motivo_detalhe?: string | null;
    data_retomar?: string | null;
}
