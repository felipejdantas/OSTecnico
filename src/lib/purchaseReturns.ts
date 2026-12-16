import { supabase } from './supabase';

export type ReturnResolution = 'troca' | 'reembolso' | 'credito' | 'abatimento';

export type PurchaseReturn = {
    id: string;
    return_number: number;
    purchase_order_id: string;
    purchase_order_item_id: string | null;
    product_id: string | null;
    product_name: string;
    quantity: number;
    unit_price: number;
    amount: number;
    reason: string;
    resolution: ReturnResolution;
    status: 'aguardando' | 'concluida';
    return_date: string;
    resolved_date: string | null;
    notes: string | null;
    created_at: string;
};

export const RESOLUTION_LABEL: Record<ReturnResolution, string> = {
    troca: 'Troca',
    reembolso: 'Dinheiro de volta',
    credito: 'Crédito com fornecedor',
    abatimento: 'Abatido do pedido',
};

// O que falta acontecer quando a devolução ainda está "aguardando".
export const PENDING_LABEL: Partial<Record<ReturnResolution, string>> = {
    troca: 'Aguardando reposição',
    reembolso: 'Aguardando reembolso',
};

export const RESOLVE_ACTION_LABEL: Partial<Record<ReturnResolution, string>> = {
    troca: 'Recebi a reposição',
    reembolso: 'Recebi o dinheiro',
};

export const RETURN_SELECT =
    'id, return_number, purchase_order_id, purchase_order_item_id, product_id, product_name, quantity, unit_price, amount, reason, resolution, status, return_date, resolved_date, notes, created_at';

// Total do pedido, já considerando crédito usado e devoluções abatidas.
// Usado na lista, no formulário, nos detalhes e no "Adicionar Conta".
export function purchaseTotal(itemsTotal: number, discount: number, freight: number, creditUsed: number, abatimentos: number) {
    return Math.max(0, itemsTotal - (discount || 0) + (freight || 0) - (creditUsed || 0) - (abatimentos || 0));
}

// Saldo de crédito de cada fornecedor: devoluções em crédito menos o crédito já usado em pedidos.
export async function fetchSupplierCredits(tenantId: string): Promise<Record<string, number>> {
    const [{ data: credits, error: creditsError }, { data: used, error: usedError }] = await Promise.all([
        supabase
            .from('purchase_returns')
            .select('amount, supplier_id')
            .eq('user_id', tenantId)
            .eq('resolution', 'credito'),
        supabase
            .from('purchase_orders')
            .select('supplier_id, credit_used')
            .eq('user_id', tenantId)
            .gt('credit_used', 0),
    ]);
    // O banco também confere o saldo (trigger); aqui é só pra mostrar na tela.
    if (creditsError) throw creditsError;
    if (usedError) throw usedError;
    const balance: Record<string, number> = {};
    for (const c of credits || []) {
        if (c.supplier_id) balance[c.supplier_id] = (balance[c.supplier_id] || 0) + Number(c.amount);
    }
    for (const u of used || []) {
        if (u.supplier_id) balance[u.supplier_id] = (balance[u.supplier_id] || 0) - Number(u.credit_used);
    }
    return balance;
}

export function formatDateBR(d: string | null | undefined) {
    return d ? new Date(d + 'T00:00:00').toLocaleDateString('pt-BR') : '—';
}
