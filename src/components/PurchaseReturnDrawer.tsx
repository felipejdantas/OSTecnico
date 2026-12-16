import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { Save } from 'lucide-react';
import { Drawer } from './ui/Drawer';
import { Button } from './ui/Button';
import { Input } from './ui/Input';
import { supabase } from '../lib/supabase';
import { formatCurrency } from '../lib/orderFinance';
import { RESOLUTION_LABEL, type ReturnResolution } from '../lib/purchaseReturns';

type ItemRow = { id: string; product_id: string | null; product_name: string; quantity: number; unit_price: number };

type Props = {
    open: boolean;
    onClose: () => void;
    onSaved: () => void;
    purchase: { id: string; purchase_number: number; stock_added: boolean; account_added: boolean } | null;
};

function toDateStr(d: Date) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

const RESOLUTION_HELP: Record<ReturnResolution, string> = {
    troca: 'O fornecedor vai mandar outra peça. O item sai do estoque agora e entra de novo quando a reposição chegar.',
    reembolso: 'O fornecedor devolve o dinheiro. Quando receber, o valor entra no Fluxo de Caixa.',
    credito: 'O valor fica de crédito com o fornecedor, para usar em um próximo Pedido de Compra.',
    abatimento: 'O pedido ainda não foi pago: o valor é descontado do total antes de lançar a conta no caixa.',
};

export function PurchaseReturnDrawer({ open, onClose, onSaved, purchase }: Props) {
    const [items, setItems] = useState<ItemRow[]>([]);
    const [returnedByItem, setReturnedByItem] = useState<Record<string, number>>({});
    const [itemId, setItemId] = useState('');
    // string pra deixar apagar o campo e digitar outro número
    const [quantityText, setQuantityText] = useState('1');
    const quantity = Math.max(0, Math.floor(Number(quantityText) || 0));
    const [reason, setReason] = useState('');
    const [resolution, setResolution] = useState<ReturnResolution>('troca');
    const [amount, setAmount] = useState(0);
    const [returnDate, setReturnDate] = useState(toDateStr(new Date()));
    const [alreadyResolved, setAlreadyResolved] = useState(false);
    const [resolvedDate, setResolvedDate] = useState(toDateStr(new Date()));
    const [notes, setNotes] = useState('');
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        if (!open || !purchase) return;
        setItemId('');
        setQuantityText('1');
        setReason('');
        setResolution('troca');
        setAmount(0);
        setReturnDate(toDateStr(new Date()));
        setAlreadyResolved(false);
        setResolvedDate(toDateStr(new Date()));
        setNotes('');
        let cancelled = false;
        (async () => {
            const [{ data: itemsData }, { data: returnsData }] = await Promise.all([
                supabase.from('purchase_order_items').select('id, product_id, product_name, quantity, unit_price').eq('purchase_order_id', purchase.id),
                supabase.from('purchase_returns').select('purchase_order_item_id, quantity, resolution, status').eq('purchase_order_id', purchase.id),
            ]);
            if (cancelled) return;
            setItems(itemsData || []);
            const map: Record<string, number> = {};
            for (const r of returnsData || []) {
                // troca concluída já repôs a peça (mesma regra do banco)
                if (r.resolution === 'troca' && r.status === 'concluida') continue;
                if (r.purchase_order_item_id) map[r.purchase_order_item_id] = (map[r.purchase_order_item_id] || 0) + r.quantity;
            }
            setReturnedByItem(map);
        })();
        return () => { cancelled = true; };
    }, [open, purchase]);

    const selectedItem = items.find(i => i.id === itemId);
    const available = selectedItem ? selectedItem.quantity - (returnedByItem[selectedItem.id] || 0) : 0;

    // Valor sugerido = quantidade x preço pago; pode ser ajustado (ex.: fornecedor devolveu menos).
    useEffect(() => {
        if (selectedItem) setAmount(Number((quantity * Number(selectedItem.unit_price)).toFixed(2)));
    }, [itemId, quantity]); // eslint-disable-line react-hooks/exhaustive-deps

    const resolutionOptions = useMemo(() => {
        const opts: { value: ReturnResolution; disabled: boolean; why?: string }[] = [
            { value: 'troca', disabled: false },
            { value: 'reembolso', disabled: !purchase?.account_added, why: 'só depois de lançar a conta (pedido pago)' },
            { value: 'credito', disabled: false },
            { value: 'abatimento', disabled: !!purchase?.account_added, why: 'a conta já foi lançada no caixa' },
        ];
        return opts;
    }, [purchase]);

    const save = async () => {
        if (!purchase) return;
        if (!selectedItem) return toast.error('Escolha o item devolvido.');
        if (quantity < 1 || quantity > available) return toast.error(`Quantidade inválida (disponível para devolver: ${available}).`);
        if (!reason.trim()) return toast.error('Informe o motivo da devolução.');
        if (resolution !== 'troca' && !(amount > 0)) return toast.error('Informe o valor.');
        const maxAmount = Number((quantity * Number(selectedItem.unit_price)).toFixed(2));
        if (resolution !== 'troca' && amount > maxAmount + 0.005) return toast.error(`O valor não pode passar do que foi pago pelos itens devolvidos (${formatCurrency(maxAmount)}).`);

        setSaving(true);
        try {
            const { error } = await supabase.rpc('register_purchase_return', {
                p_purchase_order_item_id: selectedItem.id,
                p_quantity: quantity,
                p_amount: resolution === 'troca' ? 0 : amount,
                p_reason: reason.trim(),
                p_resolution: resolution,
                p_return_date: returnDate,
                p_already_resolved: alreadyResolved,
                p_resolved_date: alreadyResolved ? resolvedDate : null,
                p_notes: notes.trim() || null,
            });
            if (error) throw error;
            toast.success('Devolução registrada!');
            onSaved();
            onClose();
        } catch (error: any) {
            toast.error('Erro ao registrar devolução: ' + error.message);
        } finally {
            setSaving(false);
        }
    };

    const canResolveNow = resolution === 'troca' || resolution === 'reembolso';

    return (
        <Drawer open={open} onClose={onClose} title={`Devolução / Troca — Pedido #${purchase?.purchase_number ?? ''}`}>
            {!purchase?.stock_added ? (
                <p className="text-sm text-gray-600">
                    O estoque deste pedido ainda não foi adicionado. Se o item com problema nem chegou a entrar, basta editar o pedido
                    (tirar o item ou mudar a quantidade). Se ele entrou, use primeiro "Adicionar Estoque".
                </p>
            ) : (
                <div className="space-y-4">
                    <div>
                        <label className="block text-sm font-medium text-dark-lighter mb-1">Item devolvido</label>
                        <select
                            className="w-full px-4 py-2 rounded-xl border border-gray-200 bg-white focus:outline-none focus:ring-2 focus:ring-primary-green/50"
                            value={itemId}
                            onChange={(e) => { setItemId(e.target.value); setQuantityText('1'); }}
                        >
                            <option value="">Selecione...</option>
                            {items.map(i => {
                                const left = i.quantity - (returnedByItem[i.id] || 0);
                                return (
                                    <option key={i.id} value={i.id} disabled={left <= 0}>
                                        {i.product_name} — comprado {i.quantity}{returnedByItem[i.id] ? `, já devolvido ${returnedByItem[i.id]}` : ''} ({formatCurrency(Number(i.unit_price))} un.)
                                    </option>
                                );
                            })}
                        </select>
                        {selectedItem && !selectedItem.product_id && (
                            <p className="text-xs text-amber-600 mt-1">Este item não está ligado a um produto cadastrado, então o estoque não será alterado.</p>
                        )}
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                        <Input label={`Quantidade${selectedItem ? ` (máx. ${available})` : ''}`} type="number" min={1} max={available || undefined} value={quantityText} onChange={(e) => setQuantityText(e.target.value)} />
                        <Input label="Data da devolução" type="date" value={returnDate} onChange={(e) => setReturnDate(e.target.value)} />
                    </div>

                    <Input label="Motivo (defeito)" placeholder="Ex.: tela com pixel morto, não liga, modelo errado..." value={reason} onChange={(e) => setReason(e.target.value)} />

                    <div>
                        <label className="block text-sm font-medium text-dark-lighter mb-1">O que o fornecedor vai fazer?</label>
                        <div className="space-y-2">
                            {resolutionOptions.map(o => (
                                <label
                                    key={o.value}
                                    className={`flex items-start gap-2 p-3 rounded-xl border ${resolution === o.value ? 'border-primary-cyan bg-cyan-50/50' : 'border-gray-200'} ${o.disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
                                >
                                    <input
                                        type="radio"
                                        name="resolution"
                                        className="mt-1"
                                        checked={resolution === o.value}
                                        disabled={o.disabled}
                                        onChange={() => { setResolution(o.value); setAlreadyResolved(false); }}
                                    />
                                    <span>
                                        <span className="block text-sm font-medium text-dark">{RESOLUTION_LABEL[o.value]}</span>
                                        <span className="block text-xs text-gray-500">{o.disabled ? `Indisponível: ${o.why}.` : RESOLUTION_HELP[o.value]}</span>
                                    </span>
                                </label>
                            ))}
                        </div>
                    </div>

                    {resolution !== 'troca' && (
                        <Input label="Valor (R$)" type="number" step="0.01" min={0} value={amount} onChange={(e) => setAmount(Number(e.target.value) || 0)} />
                    )}

                    {canResolveNow && (
                        <div className="p-3 rounded-xl bg-gray-50 border border-gray-200 space-y-2">
                            <label className="flex items-center gap-2 text-sm text-dark cursor-pointer">
                                <input type="checkbox" checked={alreadyResolved} onChange={(e) => setAlreadyResolved(e.target.checked)} />
                                {resolution === 'troca' ? 'Já recebi a peça de reposição' : 'Já recebi o dinheiro'}
                            </label>
                            {alreadyResolved && (
                                <Input label={resolution === 'troca' ? 'Data em que a reposição chegou' : 'Data em que o dinheiro entrou'} type="date" value={resolvedDate} onChange={(e) => setResolvedDate(e.target.value)} />
                            )}
                            {!alreadyResolved && (
                                <p className="text-xs text-gray-500">Fica como pendente. Quando chegar, marque em "Ver Detalhes" do pedido.</p>
                            )}
                        </div>
                    )}

                    <Input label="Observações (opcional)" placeholder="Ex.: protocolo de RMA, código de rastreio..." value={notes} onChange={(e) => setNotes(e.target.value)} />

                    <div className="flex justify-end gap-2 pt-2">
                        <Button type="button" variant="outline" onClick={onClose}>Cancelar</Button>
                        <Button type="button" onClick={save} disabled={saving}>
                            <Save className="w-4 h-4 mr-2" />
                            {saving ? 'Salvando...' : 'Registrar Devolução'}
                        </Button>
                    </div>
                </div>
            )}
        </Drawer>
    );
}
