import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { X, Truck, Package, Edit2, RotateCcw, CheckCircle2, Trash2 } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { formatCurrency } from '../lib/orderFinance';
import { Card } from './ui/Card';
import { Button } from './ui/Button';
import {
    RETURN_SELECT, RESOLUTION_LABEL, PENDING_LABEL, RESOLVE_ACTION_LABEL,
    purchaseTotal, formatDateBR, type PurchaseReturn,
} from '../lib/purchaseReturns';

import { useCloseOnBack } from '../hooks/useCloseOnBack';
type ItemRow = { id: string; product_name: string; quantity: number; unit_price: number };

type PurchaseRow = {
    id: string;
    purchase_number: number;
    purchase_date: string;
    expected_date: string | null;
    discount_value: number;
    freight: number;
    credit_used: number;
    supplier_id: string | null;
    status: string;
    stock_added: boolean;
    account_added: boolean;
    suppliers: { name: string; phone: string | null } | null;
};

interface Props {
    purchaseId: string;
    onClose: () => void;
    onEdit: () => void;
    onNewReturn: () => void;
    // Chamado depois de concluir/excluir uma devolução, pra lista recarregar.
    onChanged: () => void;
    refreshKey?: number;
}

export function PurchaseOrderDetailsModal({ purchaseId, onClose, onEdit, onNewReturn, onChanged, refreshKey }: Props) {
    // Voltar do celular/navegador fecha esta janela em vez de sair da tela.
    useCloseOnBack(true, onClose);
    const [returns, setReturns] = useState<PurchaseReturn[]>([]);
    const [busy, setBusy] = useState(false);
    const [loading, setLoading] = useState(true);
    const [purchase, setPurchase] = useState<PurchaseRow | null>(null);
    const [items, setItems] = useState<ItemRow[]>([]);

    useEffect(() => {
        fetchDetails();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [purchaseId, refreshKey]);

    const fetchDetails = async () => {
        setLoading(true);
        try {
            const [{ data: purchaseData, error: purchaseError }, { data: itemsData, error: itemsError }, { data: returnsData }] = await Promise.all([
                supabase
                    .from('purchase_orders')
                    .select('id, purchase_number, purchase_date, expected_date, discount_value, freight, credit_used, supplier_id, status, stock_added, account_added, suppliers (name, phone)')
                    .eq('id', purchaseId)
                    .single(),
                supabase
                    .from('purchase_order_items')
                    .select('id, product_name, quantity, unit_price')
                    .eq('purchase_order_id', purchaseId),
                supabase
                    .from('purchase_returns')
                    .select(RETURN_SELECT)
                    .eq('purchase_order_id', purchaseId)
                    .order('return_number'),
            ]);

            if (purchaseError) throw purchaseError;
            if (itemsError) throw itemsError;

            setPurchase(purchaseData as any);
            setItems(itemsData || []);
            setReturns((returnsData || []) as PurchaseReturn[]);
        } catch (error) {
            console.error('Error fetching purchase order details:', error);
        } finally {
            setLoading(false);
        }
    };

    const itemsTotal = items.reduce((sum, i) => sum + i.quantity * i.unit_price, 0);
    const abatimentos = returns.filter(r => r.resolution === 'abatimento').reduce((s, r) => s + Number(r.amount), 0);
    const total = purchase ? purchaseTotal(itemsTotal, purchase.discount_value, purchase.freight, purchase.credit_used, abatimentos) : 0;

    const resolveReturn = async (r: PurchaseReturn) => {
        const what = r.resolution === 'troca' ? 'a peça de reposição chegou e vai entrar no estoque' : `o reembolso de ${formatCurrency(Number(r.amount))} vai entrar no Fluxo de Caixa hoje`;
        if (!confirm(`Confirmar que ${what}? (Devolução #${r.return_number})`)) return;
        setBusy(true);
        try {
            const { error } = await supabase.rpc('resolve_purchase_return', { p_return_id: r.id });
            if (error) throw error;
            toast.success('Devolução concluída!');
            await fetchDetails();
            onChanged();
        } catch (error: any) {
            toast.error('Erro ao concluir devolução: ' + error.message);
        } finally {
            setBusy(false);
        }
    };

    const deleteReturn = async (r: PurchaseReturn) => {
        if (!purchase) return;
        // As travas (abatimento já lançado, crédito já usado) ficam no banco: delete_purchase_return.
        if (!confirm(`Excluir a Devolução #${r.return_number}? Tudo que ela gerou (saída/entrada no estoque, reembolso no caixa, crédito) será desfeito.`)) return;
        setBusy(true);
        try {
            const { error } = await supabase.rpc('delete_purchase_return', { p_return_id: r.id });
            if (error) throw error;
            toast.success('Devolução excluída e desfeita!');
            await fetchDetails();
            onChanged();
        } catch (error: any) {
            toast.error('Erro ao excluir devolução: ' + error.message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={onClose}>
            <Card className="max-w-xl w-full max-h-[85vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
                <div className="flex items-start justify-between mb-4">
                    <div>
                        <h3 className="font-bold text-lg text-dark flex items-center gap-2">
                            <Truck className="w-5 h-5 text-primary-cyan" />
                            Pedido de Compra {purchase ? `#${purchase.purchase_number}` : ''}
                        </h3>
                        <p className="text-sm text-gray-500">{purchase?.suppliers?.name || 'Fornecedor não informado'}</p>
                    </div>
                    <div className="flex items-center gap-1 flex-shrink-0">
                        {purchase && (
                            <Button type="button" variant="outline" size="sm" onClick={onEdit}>
                                <Edit2 className="w-4 h-4 mr-2" />
                                Atualizar
                            </Button>
                        )}
                        <button type="button" onClick={onClose} className="p-1 hover:bg-gray-100 rounded-lg">
                            <X className="w-5 h-5 text-gray-400" />
                        </button>
                    </div>
                </div>

                {loading ? (
                    <p className="text-center text-gray-500 py-8">Carregando...</p>
                ) : !purchase ? (
                    <p className="text-center text-gray-500 py-8">Pedido não encontrado.</p>
                ) : (
                    <>
                        <div className="flex flex-wrap gap-1 mb-4">
                            <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${purchase.status === 'finalizado' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'}`}>
                                {purchase.status === 'finalizado' ? 'Finalizado' : 'Pendente'}
                            </span>
                            {purchase.stock_added && <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-700">Estoque OK</span>}
                            {purchase.account_added && <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-purple-100 text-purple-700">Caixa OK</span>}
                            {returns.length > 0 && <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-orange-100 text-orange-700">Com devolução</span>}
                        </div>

                        <div className="grid grid-cols-2 gap-3 mb-4">
                            <div className="bg-gray-50 border border-gray-200 rounded-xl p-3">
                                <p className="text-xs text-gray-500">Data da Compra</p>
                                <p className="text-sm font-semibold text-dark">{new Date(purchase.purchase_date + 'T00:00:00').toLocaleDateString('pt-BR')}</p>
                            </div>
                            <div className="bg-gray-50 border border-gray-200 rounded-xl p-3">
                                <p className="text-xs text-gray-500">Data Prevista</p>
                                <p className="text-sm font-semibold text-dark">
                                    {purchase.expected_date ? new Date(purchase.expected_date + 'T00:00:00').toLocaleDateString('pt-BR') : '—'}
                                </p>
                            </div>
                        </div>

                        <h4 className="text-sm font-semibold text-dark mb-2">Itens do Pedido</h4>
                        {items.length === 0 ? (
                            <p className="text-sm text-gray-500 mb-4">Nenhum item registrado.</p>
                        ) : (
                            <div className="space-y-1 mb-4">
                                {items.map(item => (
                                    <div key={item.id} className="flex items-center justify-between gap-2 text-sm text-gray-700 border-b border-gray-100 py-1.5 last:border-0">
                                        <div className="flex items-center gap-2 min-w-0">
                                            <Package className="w-3.5 h-3.5 text-gray-400 flex-shrink-0" />
                                            <span className="truncate">{item.product_name} x{item.quantity}</span>
                                        </div>
                                        <span className="flex-shrink-0 text-gray-600">{formatCurrency(item.quantity * item.unit_price)}</span>
                                    </div>
                                ))}
                            </div>
                        )}

                        <div className="space-y-1 pt-3 border-t border-gray-100 text-sm">
                            <div className="flex justify-between text-gray-600">
                                <span>Total dos produtos</span>
                                <span>{formatCurrency(itemsTotal)}</span>
                            </div>
                            {purchase.discount_value > 0 && (
                                <div className="flex justify-between text-gray-600">
                                    <span>Desconto</span>
                                    <span>- {formatCurrency(purchase.discount_value)}</span>
                                </div>
                            )}
                            {purchase.freight > 0 && (
                                <div className="flex justify-between text-gray-600">
                                    <span>Frete</span>
                                    <span>{formatCurrency(purchase.freight)}</span>
                                </div>
                            )}
                            {purchase.credit_used > 0 && (
                                <div className="flex justify-between text-gray-600">
                                    <span>Crédito do fornecedor usado</span>
                                    <span>- {formatCurrency(purchase.credit_used)}</span>
                                </div>
                            )}
                            {abatimentos > 0 && (
                                <div className="flex justify-between text-gray-600">
                                    <span>Abatido por devolução</span>
                                    <span>- {formatCurrency(abatimentos)}</span>
                                </div>
                            )}
                            <div className="flex justify-between font-bold text-base text-dark pt-1">
                                <span>Total do Pedido</span>
                                <span className="text-primary-cyan">{formatCurrency(total)}</span>
                            </div>
                        </div>

                        <div className="mt-5 pt-4 border-t border-gray-100">
                            <div className="flex items-center justify-between mb-2">
                                <h4 className="text-sm font-semibold text-dark flex items-center gap-2">
                                    <RotateCcw className="w-4 h-4 text-orange-600" />
                                    Devoluções / Trocas
                                </h4>
                                <Button type="button" variant="outline" size="sm" onClick={onNewReturn} disabled={busy}>
                                    Registrar devolução
                                </Button>
                            </div>
                            {returns.length === 0 ? (
                                <p className="text-sm text-gray-500">Nenhuma devolução registrada neste pedido.</p>
                            ) : (
                                <div className="space-y-2">
                                    {returns.map(r => (
                                        <div key={r.id} className="border border-gray-200 rounded-xl p-3 text-sm">
                                            <div className="flex items-start justify-between gap-2">
                                                <div className="min-w-0">
                                                    <p className="font-medium text-dark">
                                                        #{r.return_number} · {r.product_name} x{r.quantity}
                                                    </p>
                                                    <p className="text-xs text-gray-500">Motivo: {r.reason}</p>
                                                </div>
                                                <div className="flex items-center gap-1 flex-shrink-0">
                                                    {r.status === 'aguardando' && RESOLVE_ACTION_LABEL[r.resolution] && (
                                                        <Button type="button" size="sm" onClick={() => resolveReturn(r)} disabled={busy}>
                                                            <CheckCircle2 className="w-4 h-4 mr-1" />
                                                            {RESOLVE_ACTION_LABEL[r.resolution]}
                                                        </Button>
                                                    )}
                                                    <button type="button" title="Excluir devolução (desfaz tudo)" onClick={() => deleteReturn(r)} disabled={busy} className="p-1.5 rounded-lg hover:bg-red-50 text-red-500 disabled:opacity-50">
                                                        <Trash2 className="w-4 h-4" />
                                                    </button>
                                                </div>
                                            </div>
                                            <div className="flex flex-wrap gap-1 mt-2">
                                                <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-orange-100 text-orange-700">{RESOLUTION_LABEL[r.resolution]}</span>
                                                <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${r.status === 'concluida' ? 'bg-green-100 text-green-700' : 'bg-yellow-100 text-yellow-800'}`}>
                                                    {r.status === 'concluida' ? 'Concluída' : PENDING_LABEL[r.resolution] || 'Aguardando'}
                                                </span>
                                                {r.resolution !== 'troca' && (
                                                    <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-gray-100 text-gray-700">{formatCurrency(Number(r.amount))}</span>
                                                )}
                                            </div>
                                            <p className="text-xs text-gray-400 mt-1">
                                                Devolvido em {formatDateBR(r.return_date)}
                                                {r.resolved_date ? ` · concluído em ${formatDateBR(r.resolved_date)}` : ''}
                                                {r.notes ? ` · ${r.notes}` : ''}
                                            </p>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </>
                )}
            </Card>
        </div>
    );
}
