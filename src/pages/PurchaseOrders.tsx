import { useEffect, useState } from 'react';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import toast from 'react-hot-toast';
import { Plus, Search, Edit2, Trash2, Truck, Save, PackageCheck, Wallet, CheckCircle2, UserPlus, Undo2, Eye, RotateCcw } from 'lucide-react';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Card } from '../components/ui/Card';
import { SearchableSelect } from '../components/ui/SearchableSelect';
import { DropdownMenu } from '../components/ui/DropdownMenu';
import PurchaseItemsSection, { type PurchaseItem } from '../components/PurchaseItemsSection';
import { PurchaseOrderDetailsModal } from '../components/PurchaseOrderDetailsModal';
import { supabase } from '../lib/supabase';
import { useAuth } from '../contexts/AuthContext';
import { formatCurrency } from '../lib/orderFinance';
import { matchesSearchFields } from '../lib/search';
import { PurchaseReturnDrawer } from '../components/PurchaseReturnDrawer';
import { purchaseTotal, fetchSupplierCredits } from '../lib/purchaseReturns';

import { useCloseOnBack } from '../hooks/useCloseOnBack';
// Local calendar date (YYYY-MM-DD), not UTC — toISOString() would roll the
// date forward in the evening for any timezone behind UTC (like Brazil's
// UTC-3), making a purchase entered at night default to tomorrow.
function toDateStr(d: Date) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

const purchaseSchema = z.object({
    supplierId: z.string().min(1, 'Selecione um fornecedor'),
    purchaseDate: z.string().min(1, 'Informe a data da compra'),
    expectedDate: z.string().optional(),
    discountValue: z.coerce.number().min(0, 'Valor inválido').optional(),
    freight: z.coerce.number().min(0, 'Valor inválido').optional(),
    creditUsed: z.coerce.number().min(0, 'Valor inválido').optional(),
});

type PurchaseFormInput = z.input<typeof purchaseSchema>;
type PurchaseForm = z.output<typeof purchaseSchema>;

export default function PurchaseOrders() {
    const { tenantId } = useAuth();
    const [isFormOpen, setIsFormOpen] = useState(false);
    // Voltar do celular/navegador fecha o formulário em vez de sair da tela.
    useCloseOnBack(isFormOpen, () => handleCancel());
    const [editingId, setEditingId] = useState<string | null>(null);
    const [editingStatus, setEditingStatus] = useState<{ status: string; stock_added: boolean; account_added: boolean } | null>(null);
    const [suppliers, setSuppliers] = useState<any[]>([]);
    const [purchases, setPurchases] = useState<any[]>([]);
    const [items, setItems] = useState<PurchaseItem[]>([]);
    const [searchTerm, setSearchTerm] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [isActionLoading, setIsActionLoading] = useState(false);
    const [viewingId, setViewingId] = useState<string | null>(null);
    const [returnFor, setReturnFor] = useState<any | null>(null);
    const [detailsRefreshKey, setDetailsRefreshKey] = useState(0);
    // Saldo de crédito por fornecedor (devoluções em crédito - crédito já usado).
    const [supplierCredits, setSupplierCredits] = useState<Record<string, number>>({});

    const [isNewSupplierOpen, setIsNewSupplierOpen] = useState(false);
    const [newSupplierName, setNewSupplierName] = useState('');
    const [newSupplierPhone, setNewSupplierPhone] = useState('');

    const { register, handleSubmit, control, reset, setValue, watch, formState: { errors } } = useForm<PurchaseFormInput, any, PurchaseForm>({
        resolver: zodResolver(purchaseSchema),
        defaultValues: { purchaseDate: toDateStr(new Date()) },
    });

    useEffect(() => {
        if (tenantId) fetchAll();
    }, [tenantId]);

    const fetchAll = async () => {
        if (!tenantId) return;
        const { data: suppliersData } = await supabase.from('suppliers').select('id, name, phone').eq('user_id', tenantId).order('name');
        if (suppliersData) setSuppliers(suppliersData);
        await fetchPurchases();
    };

    const refreshCredits = async () => {
        if (!tenantId) return;
        try {
            setSupplierCredits(await fetchSupplierCredits(tenantId));
        } catch (error) {
            console.error('Error fetching supplier credits:', error);
        }
    };

    const fetchPurchases = async () => {
        if (!tenantId) return;

        const { data: purchasesData, error } = await supabase
            .from('purchase_orders')
            .select('id, purchase_number, purchase_date, expected_date, discount_value, freight, credit_used, status, stock_added, account_added, supplier_id, suppliers (name)')
            .eq('user_id', tenantId)
            .order('purchase_date', { ascending: false })
            .order('purchase_number', { ascending: false });

        if (error) {
            console.error('Error fetching purchase orders:', error);
            return;
        }

        const list = purchasesData || [];
        const purchaseIds = list.map((p: any) => p.id);
        const itemsByPurchase: Record<string, { quantity: number; unit_price: number }[]> = {};
        const returnsByPurchase: Record<string, { resolution: string; amount: number; status: string }[]> = {};
        if (purchaseIds.length > 0) {
            const [{ data: itemsData }, { data: returnsData }] = await Promise.all([
                supabase
                    .from('purchase_order_items')
                    .select('purchase_order_id, quantity, unit_price')
                    .in('purchase_order_id', purchaseIds),
                supabase
                    .from('purchase_returns')
                    .select('purchase_order_id, resolution, amount, status')
                    .in('purchase_order_id', purchaseIds),
            ]);
            for (const item of itemsData || []) {
                (itemsByPurchase[item.purchase_order_id] ||= []).push(item);
            }
            for (const r of returnsData || []) {
                (returnsByPurchase[r.purchase_order_id] ||= []).push(r);
            }
        }

        const computed = list.map((p: any) => {
            const itemsTotal = (itemsByPurchase[p.id] || []).reduce((sum, i) => sum + i.quantity * i.unit_price, 0);
            const returns = returnsByPurchase[p.id] || [];
            const abatimentos = returns.filter(r => r.resolution === 'abatimento').reduce((sum, r) => sum + Number(r.amount), 0);
            const total = purchaseTotal(itemsTotal, p.discount_value, p.freight, Number(p.credit_used) || 0, abatimentos);
            return {
                ...p,
                total,
                abatimentos,
                returns_count: returns.length,
                returns_pending: returns.filter(r => r.status === 'aguardando').length,
            };
        });

        setPurchases(computed);
        await refreshCredits();
    };

    const createSupplier = async () => {
        if (!tenantId || !newSupplierName.trim()) return;
        try {
            const { data, error } = await supabase
                .from('suppliers')
                .insert([{ user_id: tenantId, name: newSupplierName.trim(), phone: newSupplierPhone.trim() || null }])
                .select('id, name, phone')
                .single();
            if (error) throw error;
            setSuppliers(prev => [...prev, data].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')));
            setValue('supplierId', data.id);
            setNewSupplierName('');
            setNewSupplierPhone('');
            setIsNewSupplierOpen(false);
            toast.success('Fornecedor cadastrado!');
        } catch (error: any) {
            toast.error('Erro ao cadastrar fornecedor: ' + error.message);
        }
    };

    const handleEdit = async (purchase: any) => {
        setEditingId(purchase.id);
        setEditingStatus({ status: purchase.status, stock_added: purchase.stock_added, account_added: purchase.account_added });
        setValue('supplierId', purchase.supplier_id);
        setValue('purchaseDate', purchase.purchase_date);
        setValue('expectedDate', purchase.expected_date || '');
        setValue('discountValue', purchase.discount_value || 0);
        setValue('freight', purchase.freight || 0);
        setValue('creditUsed', Number(purchase.credit_used) || 0);

        const { data: purchaseItems } = await supabase
            .from('purchase_order_items')
            .select('id, product_id, product_name, quantity, unit_price')
            .eq('purchase_order_id', purchase.id);
        setItems(purchaseItems || []);

        setIsFormOpen(true);
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    const handleCancel = () => {
        setIsFormOpen(false);
        setEditingId(null);
        setEditingStatus(null);
        setItems([]);
        setIsNewSupplierOpen(false);
        reset({ purchaseDate: toDateStr(new Date()), creditUsed: 0 });
    };

    const onSubmit = async (data: PurchaseForm) => {
        if (!tenantId) return;
        if (!editingId && items.length === 0) {
            toast.error('Adicione pelo menos um item ao pedido.');
            return;
        }

        const creditUsed = Number(data.creditUsed) || 0;
        if (creditUsed > 0) {
            const available = creditAvailableFor(data.supplierId);
            if (creditUsed > available + 0.005) {
                toast.error(`Crédito usado maior que o disponível com este fornecedor (${formatCurrency(available)}).`);
                return;
            }
            // Crédito acima do valor do pedido zeraria o total e a sobra sumiria do saldo.
            const beforeCredit = purchaseTotal(itemsSubtotal, Number(data.discountValue) || 0, Number(data.freight) || 0, 0, editingAbatimentos);
            if (creditUsed > beforeCredit + 0.005) {
                toast.error(`O crédito usado não pode passar do valor do pedido (${formatCurrency(beforeCredit)}). A sobra continua guardada para o próximo pedido.`);
                return;
            }
        }

        setIsSubmitting(true);
        try {
            const row = {
                credit_used: creditUsed,
                supplier_id: data.supplierId,
                purchase_date: data.purchaseDate,
                expected_date: data.expectedDate || null,
                discount_value: data.discountValue || 0,
                freight: data.freight || 0,
            };

            if (editingId) {
                const { error } = await supabase.from('purchase_orders').update(row).eq('id', editingId).eq('user_id', tenantId);
                if (error) throw error;
                toast.success('Pedido de compra atualizado!');
            } else {
                const { data: created, error } = await supabase
                    .from('purchase_orders')
                    .insert([{ ...row, user_id: tenantId }])
                    .select('id')
                    .single();
                if (error) throw error;

                const { error: itemsError } = await supabase.from('purchase_order_items').insert(
                    items.map(item => ({
                        purchase_order_id: created.id,
                        product_id: item.product_id,
                        product_name: item.product_name,
                        quantity: item.quantity,
                        unit_price: item.unit_price,
                    }))
                );
                if (itemsError) throw itemsError;
                toast.success('Pedido de compra registrado!');
            }

            handleCancel();
            fetchPurchases();
        } catch (error: any) {
            toast.error('Erro ao salvar pedido: ' + error.message);
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleDelete = async (id: string, purchaseNumber: number, stockAdded: boolean, accountAdded: boolean, returnsCount = 0) => {
        const warning = (stockAdded || accountAdded
            ? ' O estoque adicionado e/ou o lançamento no caixa gerados por este pedido serão desfeitos automaticamente.'
            : '') + (returnsCount > 0 ? ` As ${returnsCount} devolução(ões) deste pedido também serão excluídas e desfeitas.` : '');
        if (!tenantId || !confirm(`Tem certeza que deseja excluir o pedido de compra #${purchaseNumber}?${warning}`)) return;

        try {
            const { error } = await supabase.from('purchase_orders').delete().eq('id', id).eq('user_id', tenantId);
            if (error) throw error;
            toast.success('Pedido de compra excluído!');
            fetchPurchases();
        } catch (error: any) {
            toast.error('Erro ao excluir pedido: ' + error.message);
        }
    };

    // Generic versions take a purchase row (from the list or the form) so the 3-button
    // workflow can run either from the open form or directly from the list's action menu.
    const addStockFor = async (purchase: any, itemsOverride?: { product_id: string | null; quantity: number }[]) => {
        if (!tenantId) return;
        if (!confirm(`Confirma adicionar as quantidades do pedido #${purchase.purchase_number} ao estoque dos produtos?`)) return;

        setIsActionLoading(true);
        try {
            // Atomically claim this purchase order before touching stock — if two
            // clicks land before the list refreshes and hides this action (e.g. a
            // double-tap on mobile), only the first update actually matches
            // stock_added = false and returns a row; the second is a no-op instead
            // of adding the same quantities to stock twice.
            const { data: claimed, error: claimError } = await supabase
                .from('purchase_orders')
                .update({ stock_added: true })
                .eq('id', purchase.id)
                .eq('stock_added', false)
                .select('id')
                .maybeSingle();
            if (claimError) throw claimError;
            if (!claimed) {
                toast.error('Esse pedido já teve o estoque adicionado.');
                return;
            }

            let orderItems: { product_id: string | null; quantity: number }[] = itemsOverride ?? [];
            if (!itemsOverride) {
                const { data, error: itemsError } = await supabase
                    .from('purchase_order_items')
                    .select('product_id, quantity')
                    .eq('purchase_order_id', purchase.id);
                if (itemsError) throw itemsError;
                orderItems = data || [];
            }

            const movements = orderItems
                .filter(i => i.product_id)
                .map(i => ({
                    user_id: tenantId,
                    product_id: i.product_id,
                    type: 'entrada' as const,
                    quantity: i.quantity,
                    note: `Pedido de Compra #${purchase.purchase_number}${purchase.suppliers?.name ? ' - ' + purchase.suppliers.name : ''}`,
                    purchase_order_id: purchase.id,
                }));

            if (movements.length > 0) {
                const { error: movError } = await supabase.from('stock_movements').insert(movements);
                if (movError) throw movError;
            }

            if (editingId === purchase.id) setEditingStatus(prev => prev ? { ...prev, stock_added: true } : prev);
            toast.success('Estoque atualizado com sucesso!');
            fetchPurchases();
        } catch (error: any) {
            toast.error('Erro ao adicionar estoque: ' + error.message);
        } finally {
            setIsActionLoading(false);
        }
    };

    const addAccountFor = async (purchase: any) => {
        if (!tenantId) return;
        if (!confirm(`Confirma lançar o valor do pedido #${purchase.purchase_number} como saída no Fluxo de Caixa?`)) return;

        setIsActionLoading(true);
        try {
            // Same atomic-claim guard as addStockFor — a double-click here would
            // otherwise create two cash_entries rows for the same purchase order
            // (this is the exact bug that produced two "Pedido de Compra #X"
            // lançamentos in the Fluxo de Caixa).
            const { data: claimed, error: claimError } = await supabase
                .from('purchase_orders')
                .update({ account_added: true })
                .eq('id', purchase.id)
                .eq('account_added', false)
                .select('id')
                .maybeSingle();
            if (claimError) throw claimError;
            if (!claimed) {
                toast.error('Esse pedido já teve a conta lançada.');
                return;
            }

            const { data: entry, error: entryError } = await supabase
                .from('cash_entries')
                .insert([{
                    user_id: tenantId,
                    entry_date: purchase.purchase_date,
                    competence_date: purchase.purchase_date,
                    type: 'saida',
                    category: 'Compra de Mercadoria',
                    amount: purchase.total,
                    description: `Pedido de Compra #${purchase.purchase_number}`,
                    related_party: purchase.suppliers?.name || null,
                    source: 'compra',
                    purchase_order_id: purchase.id,
                }])
                .select('id')
                .single();
            if (entryError) throw entryError;

            const { error } = await supabase
                .from('purchase_orders')
                .update({ cash_entry_id: entry.id })
                .eq('id', purchase.id);
            if (error) throw error;

            if (editingId === purchase.id) setEditingStatus(prev => prev ? { ...prev, account_added: true } : prev);
            toast.success('Lançamento de saída criado no Fluxo de Caixa!');
            fetchPurchases();
        } catch (error: any) {
            toast.error('Erro ao lançar no caixa: ' + error.message);
        } finally {
            setIsActionLoading(false);
        }
    };

    const finalizeFor = async (purchase: any) => {
        if (!confirm(`Finalizar o pedido de compra #${purchase.purchase_number}? Ele deixará de poder ser editado.`)) return;

        try {
            const { error } = await supabase.from('purchase_orders').update({ status: 'finalizado' }).eq('id', purchase.id);
            if (error) throw error;
            if (editingId === purchase.id) setEditingStatus(prev => prev ? { ...prev, status: 'finalizado' } : prev);
            toast.success('Pedido de compra finalizado!');
            fetchPurchases();
        } catch (error: any) {
            toast.error('Erro ao finalizar pedido: ' + error.message);
        }
    };

    // Reverses each of the 3 workflow steps, mirroring what the delete-cascade trigger
    // already does when a purchase order is removed, but without deleting the order itself.
    const undoStockFor = async (purchase: any) => {
        if (purchase.returns_count > 0) {
            toast.error('Este pedido tem devoluções registradas. Exclua as devoluções (em "Ver Detalhes") antes de desfazer o estoque.');
            return;
        }
        if (!confirm(`Confirma desfazer a entrada de estoque do pedido #${purchase.purchase_number}? As quantidades serão subtraídas do estoque novamente.`)) return;

        setIsActionLoading(true);
        try {
            const { error: delError } = await supabase
                .from('stock_movements')
                .delete()
                .eq('purchase_order_id', purchase.id)
                .eq('type', 'entrada');
            if (delError) throw delError;

            const { error } = await supabase.from('purchase_orders').update({ stock_added: false }).eq('id', purchase.id);
            if (error) throw error;

            if (editingId === purchase.id) setEditingStatus(prev => prev ? { ...prev, stock_added: false } : prev);
            toast.success('Entrada de estoque desfeita!');
            fetchPurchases();
        } catch (error: any) {
            toast.error('Erro ao desfazer estoque: ' + error.message);
        } finally {
            setIsActionLoading(false);
        }
    };

    const undoAccountFor = async (purchase: any) => {
        if (!confirm(`Confirma remover o lançamento de saída do pedido #${purchase.purchase_number} do Fluxo de Caixa?`)) return;

        setIsActionLoading(true);
        try {
            const { error: delError } = await supabase.from('cash_entries').delete().eq('purchase_order_id', purchase.id);
            if (delError) throw delError;

            const { error } = await supabase
                .from('purchase_orders')
                .update({ account_added: false, cash_entry_id: null })
                .eq('id', purchase.id);
            if (error) throw error;

            if (editingId === purchase.id) setEditingStatus(prev => prev ? { ...prev, account_added: false } : prev);
            toast.success('Lançamento removido do Fluxo de Caixa!');
            fetchPurchases();
        } catch (error: any) {
            toast.error('Erro ao desfazer conta: ' + error.message);
        } finally {
            setIsActionLoading(false);
        }
    };

    const unfinalizeFor = async (purchase: any) => {
        if (!confirm(`Reabrir o pedido de compra #${purchase.purchase_number} para edição?`)) return;

        try {
            const { error } = await supabase.from('purchase_orders').update({ status: 'pendente' }).eq('id', purchase.id);
            if (error) throw error;
            if (editingId === purchase.id) setEditingStatus(prev => prev ? { ...prev, status: 'pendente' } : prev);
            toast.success('Pedido de compra reaberto!');
            fetchPurchases();
        } catch (error: any) {
            toast.error('Erro ao reabrir pedido: ' + error.message);
        }
    };

    const addStock = () => {
        const purchase = purchases.find(p => p.id === editingId);
        if (purchase) addStockFor(purchase, items);
    };
    const addAccount = () => {
        const purchase = purchases.find(p => p.id === editingId);
        if (purchase) addAccountFor(purchase);
    };
    const finalizePurchase = () => {
        const purchase = purchases.find(p => p.id === editingId);
        if (purchase) finalizeFor(purchase);
    };
    const undoStock = () => {
        const purchase = purchases.find(p => p.id === editingId);
        if (purchase) undoStockFor(purchase);
    };
    const undoAccount = () => {
        const purchase = purchases.find(p => p.id === editingId);
        if (purchase) undoAccountFor(purchase);
    };
    const unfinalize = () => {
        const purchase = purchases.find(p => p.id === editingId);
        if (purchase) unfinalizeFor(purchase);
    };

    const editFromDetailsModal = () => {
        const purchase = purchases.find(p => p.id === viewingId);
        setViewingId(null);
        if (purchase) handleEdit(purchase);
    };

    const itemsSubtotal = items.reduce((sum, i) => sum + i.quantity * i.unit_price, 0);
    const discountValue = Number(watch('discountValue')) || 0;
    const freight = Number(watch('freight')) || 0;
    const creditUsedValue = Number(watch('creditUsed')) || 0;
    const editingPurchase = purchases.find(p => p.id === editingId);
    const editingAbatimentos = editingPurchase?.abatimentos || 0;
    const editingHasReturns = (editingPurchase?.returns_count || 0) > 0;
    const orderTotal = purchaseTotal(itemsSubtotal, discountValue, freight, creditUsedValue, editingAbatimentos);

    // Crédito disponível pra este pedido: saldo do fornecedor + o que este mesmo
    // pedido já está usando (senão, ao reabrir, o próprio uso contaria contra ele).
    function creditAvailableFor(supplierId: string | undefined) {
        if (!supplierId) return 0;
        const balance = supplierCredits[supplierId] || 0;
        const ownUse = editingPurchase && editingPurchase.supplier_id === supplierId ? Number(editingPurchase.credit_used) || 0 : 0;
        return Math.max(0, balance + ownUse);
    }
    const selectedSupplierId = watch('supplierId');
    const creditAvailable = creditAvailableFor(selectedSupplierId);

    const filteredPurchases = purchases.filter(p =>
        String(p.purchase_number).includes(searchTerm) ||
        matchesSearchFields([p.suppliers?.name], searchTerm)
    );

    const isFinalized = editingStatus?.status === 'finalizado';
    // Once "Adicionar Conta" has run, the cash_entries row is a frozen snapshot
    // of fornecedor/itens/desconto/frete/data — none of those actually update it
    // afterward (no sync-back), so editing them here silently desyncs the Fluxo
    // de Caixa from what this screen shows. Lock them until "Desfazer Conta".
    const financeLocked = isFinalized || !!editingStatus?.account_added;

    // Once finalized, stock/conta can only be undone after reabrindo the order first —
    // mirrors the existing rule that finalized orders can't have stock/conta touched.
    const purchaseMenuItems = (p: any) => [
        { label: 'Ver Detalhes', icon: <Eye className="w-4 h-4" />, onClick: () => setViewingId(p.id) },
        ...(p.status === 'finalizado'
            ? [{ label: 'Reabrir Pedido', icon: <Undo2 className="w-4 h-4" />, onClick: () => unfinalizeFor(p) }]
            : [
                !p.stock_added
                    ? { label: 'Adicionar Estoque', icon: <PackageCheck className="w-4 h-4" />, onClick: () => addStockFor(p) }
                    : { label: 'Desfazer Estoque', icon: <Undo2 className="w-4 h-4" />, onClick: () => undoStockFor(p) },
                !p.account_added
                    ? { label: 'Adicionar Conta', icon: <Wallet className="w-4 h-4" />, onClick: () => addAccountFor(p) }
                    : { label: 'Desfazer Conta', icon: <Undo2 className="w-4 h-4" />, onClick: () => undoAccountFor(p) },
                { label: 'Finalizar Pedido', icon: <CheckCircle2 className="w-4 h-4" />, onClick: () => finalizeFor(p) },
            ]),
        ...(p.stock_added ? [{ label: 'Devolução / Troca', icon: <RotateCcw className="w-4 h-4" />, onClick: () => setReturnFor(p) }] : []),
        { label: 'Atualizar', icon: <Edit2 className="w-4 h-4" />, onClick: () => handleEdit(p) },
        { label: 'Excluir', icon: <Trash2 className="w-4 h-4" />, onClick: () => handleDelete(p.id, p.purchase_number, p.stock_added, p.account_added, p.returns_count), variant: 'danger' as const },
    ];

    return (
        <div className="space-y-6">
            <div className={`flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${!isFormOpen ? 'sticky top-0 z-30 bg-white/95 backdrop-blur-sm py-3 border-b border-gray-100 -mx-2 px-2 sm:-mx-0 sm:px-0' : ''}`}>
                <div>
                    <h2 className="text-2xl font-bold text-dark">Pedidos de Compra</h2>
                    <p className="text-gray-500">Compra de produtos de fornecedores para reposição de estoque</p>
                </div>
                <Button onClick={() => { if (isFormOpen) handleCancel(); else setIsFormOpen(true); }}>
                    {isFormOpen ? 'Cancelar' : <><Plus className="w-4 h-4 mr-2" /> Novo Pedido</>}
                </Button>
            </div>

            {isFormOpen && (
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4 sm:space-y-6">
                    <div className="sticky top-0 z-30 flex items-center justify-between gap-3 bg-white/95 backdrop-blur-sm py-3 border-b border-gray-100 -mx-2 px-2 sm:-mx-0 sm:px-0">
                        <h3 className="font-semibold text-base sm:text-lg text-dark">
                            {editingId ? `Editando Pedido #${purchases.find(p => p.id === editingId)?.purchase_number ?? ''}` : 'Novo Pedido'}
                        </h3>
                        <div className="flex items-center gap-2">
                            <Button type="button" variant="outline" size="sm" onClick={handleCancel}>Cancelar</Button>
                            {!isFinalized && (
                                <Button type="submit" size="sm" disabled={isSubmitting} className="touch-manipulation">
                                    <Save className="w-4 h-4 mr-2" />
                                    {isSubmitting ? 'Salvando...' : editingId ? 'Salvar Alterações' : 'Registrar'}
                                </Button>
                            )}
                        </div>
                    </div>

                    <Card>
                        <h3 className="font-semibold text-base sm:text-lg mb-4">Fornecedor</h3>
                        <div className="flex gap-2 items-start">
                            <div className="flex-1">
                                <Controller
                                    name="supplierId"
                                    control={control}
                                    render={({ field }) => (
                                        <SearchableSelect
                                            value={field.value || ''}
                                            onChange={field.onChange}
                                            placeholder="Buscar fornecedor..."
                                            error={errors.supplierId?.message}
                                            disabled={financeLocked}
                                            options={suppliers.map(s => ({ value: s.id, label: s.name, sublabel: s.phone || undefined }))}
                                        />
                                    )}
                                />
                            </div>
                            {!financeLocked && (
                                <Button type="button" variant="outline" onClick={() => setIsNewSupplierOpen(!isNewSupplierOpen)}>
                                    <UserPlus className="w-4 h-4" />
                                </Button>
                            )}
                        </div>

                        {isNewSupplierOpen && (
                            <div className="mt-3 p-3 bg-gray-50 rounded-xl grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <Input placeholder="Nome do fornecedor" value={newSupplierName} onChange={(e) => setNewSupplierName(e.target.value)} />
                                <div className="flex gap-2">
                                    <Input placeholder="Telefone (opcional)" value={newSupplierPhone} onChange={(e) => setNewSupplierPhone(e.target.value)} />
                                    <Button type="button" onClick={createSupplier} disabled={!newSupplierName.trim()}>Salvar</Button>
                                </div>
                            </div>
                        )}
                    </Card>

                    <PurchaseItemsSection purchaseOrderId={editingId || undefined} items={items} onChange={setItems} disabled={financeLocked || editingHasReturns} />
                    {editingHasReturns && (
                        <p className="text-xs text-orange-700 -mt-2">Os itens ficam travados porque este pedido tem devoluções registradas — o histórico da compra original é mantido. Veja as devoluções em "Ver Detalhes".</p>
                    )}

                    <Card>
                        <h3 className="font-semibold text-base sm:text-lg mb-4">Totais da Compra</h3>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <Input label="Desconto (R$)" type="number" step="0.01" {...register('discountValue')} error={errors.discountValue?.message} disabled={financeLocked} />
                            <Input label="Frete (R$)" type="number" step="0.01" {...register('freight')} error={errors.freight?.message} disabled={financeLocked} />
                        </div>
                        {(creditAvailable > 0 || creditUsedValue > 0) && (
                            <div className="mt-4 p-3 rounded-xl bg-green-50 border border-green-200">
                                <p className="text-sm text-green-800 mb-2">
                                    Este fornecedor tem <strong>{formatCurrency(creditAvailable)}</strong> de crédito (de devoluções).
                                </p>
                                <Input label="Usar crédito neste pedido (R$)" type="number" step="0.01" min={0} {...register('creditUsed')} error={errors.creditUsed?.message} disabled={financeLocked} />
                            </div>
                        )}
                        <div className="flex justify-between pt-4 mt-4 border-t border-gray-100 text-sm text-gray-600">
                            <span>Total dos produtos</span>
                            <span>{formatCurrency(itemsSubtotal)}</span>
                        </div>
                        {creditUsedValue > 0 && (
                            <div className="flex justify-between pt-1 text-sm text-gray-600">
                                <span>Crédito do fornecedor</span>
                                <span>- {formatCurrency(creditUsedValue)}</span>
                            </div>
                        )}
                        {editingAbatimentos > 0 && (
                            <div className="flex justify-between pt-1 text-sm text-gray-600">
                                <span>Abatido por devolução</span>
                                <span>- {formatCurrency(editingAbatimentos)}</span>
                            </div>
                        )}
                        <div className="flex justify-between pt-1 font-bold text-lg text-dark">
                            <span>Total do Pedido</span>
                            <span className="text-primary-cyan">{formatCurrency(orderTotal)}</span>
                        </div>
                    </Card>

                    <Card>
                        <h3 className="font-semibold text-base sm:text-lg mb-4">Detalhes da Compra</h3>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <Input label="Data da Compra" type="date" {...register('purchaseDate')} error={errors.purchaseDate?.message} disabled={financeLocked} />
                            <Input label="Data Prevista" type="date" {...register('expectedDate')} disabled={isFinalized} />
                        </div>
                    </Card>

                    {editingId && (
                        <Card>
                            <h3 className="font-semibold text-base sm:text-lg mb-1">Ações do Pedido</h3>
                            <p className="text-xs text-gray-500 mb-4">
                                Adicione o estoque e lance a saída no caixa quando o pedido chegar. Finalize quando não precisar mais editar.
                            </p>
                            <div className="flex flex-wrap gap-3">
                                <Button
                                    type="button"
                                    variant={editingStatus?.stock_added ? 'outline' : 'primary'}
                                    disabled={isActionLoading || isFinalized}
                                    onClick={editingStatus?.stock_added ? undoStock : addStock}
                                >
                                    {editingStatus?.stock_added ? <Undo2 className="w-4 h-4 mr-2" /> : <PackageCheck className="w-4 h-4 mr-2" />}
                                    {editingStatus?.stock_added ? 'Desfazer Estoque' : 'Adicionar Estoque'}
                                </Button>
                                <Button
                                    type="button"
                                    variant={editingStatus?.account_added ? 'outline' : 'primary'}
                                    disabled={isActionLoading || isFinalized}
                                    onClick={editingStatus?.account_added ? undoAccount : addAccount}
                                >
                                    {editingStatus?.account_added ? <Undo2 className="w-4 h-4 mr-2" /> : <Wallet className="w-4 h-4 mr-2" />}
                                    {editingStatus?.account_added ? 'Desfazer Conta' : 'Adicionar Conta'}
                                </Button>
                                <Button
                                    type="button"
                                    variant={isFinalized ? 'outline' : 'secondary'}
                                    onClick={isFinalized ? unfinalize : finalizePurchase}
                                >
                                    {isFinalized ? <Undo2 className="w-4 h-4 mr-2" /> : <CheckCircle2 className="w-4 h-4 mr-2" />}
                                    {isFinalized ? 'Reabrir Pedido' : 'Finalizar Pedido'}
                                </Button>
                            </div>
                            {isFinalized && (
                                <p className="text-xs text-gray-400 mt-2">Reabra o pedido para poder desfazer o estoque ou a conta lançada.</p>
                            )}
                            {!isFinalized && editingStatus?.account_added && (
                                <p className="text-xs text-gray-400 mt-2">Fornecedor, itens, desconto, frete e data da compra ficam travados enquanto a conta estiver lançada — o lançamento no Fluxo de Caixa não atualiza sozinho se você mudar algo aqui. Desfaça a conta pra poder editar.</p>
                            )}
                        </Card>
                    )}

                    {!isFinalized && (
                        <div className="flex justify-end gap-3">
                            <Button type="button" variant="outline" onClick={handleCancel}>Cancelar</Button>
                            <Button type="submit" disabled={isSubmitting}>
                                <Save className="w-4 h-4 mr-2" />
                                {isSubmitting ? 'Salvando...' : editingId ? 'Salvar Alterações' : 'Registrar Pedido'}
                            </Button>
                        </div>
                    )}
                </form>
            )}

            <Card className="p-0 overflow-hidden">
                <div className="p-4 border-b border-gray-100 bg-gray-50/50 flex items-center gap-3">
                    <Search className="w-5 h-5 text-gray-400" />
                    <input
                        type="text"
                        placeholder="Buscar por fornecedor ou número do pedido..."
                        className="bg-transparent border-none focus:outline-none w-full text-sm"
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                    />
                </div>

                <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-sm text-left">
                        <thead className="text-xs text-gray-700 uppercase bg-gray-50">
                            <tr>
                                <th className="px-6 py-3">Pedido</th>
                                <th className="px-6 py-3">Fornecedor</th>
                                <th className="px-6 py-3">Data</th>
                                <th className="px-6 py-3">Situação</th>
                                <th className="px-6 py-3 text-right">Total</th>
                                <th className="px-6 py-3 text-right">Ações</th>
                            </tr>
                        </thead>
                        <tbody>
                            {filteredPurchases.length === 0 ? (
                                <tr>
                                    <td colSpan={6} className="px-6 py-8 text-center text-gray-500">Nenhum pedido de compra registrado ainda</td>
                                </tr>
                            ) : (
                                filteredPurchases.map(p => (
                                    <tr
                                        key={p.id}
                                        className="bg-white border-b hover:bg-gray-50 cursor-pointer"
                                        onClick={() => setViewingId(p.id)}
                                        title="Clique para ver os detalhes do pedido"
                                    >
                                        <td className="px-6 py-4 font-semibold text-primary-cyan">
                                            <div className="flex items-center gap-2">
                                                <Truck className="w-4 h-4" />
                                                #{p.purchase_number}
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 text-gray-900">{p.suppliers?.name || 'N/A'}</td>
                                        <td className="px-6 py-4 text-gray-600">{new Date(p.purchase_date + 'T00:00:00').toLocaleDateString('pt-BR')}</td>
                                        <td className="px-6 py-4">
                                            <div className="flex flex-wrap gap-1">
                                                <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${p.status === 'finalizado' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'}`}>
                                                    {p.status === 'finalizado' ? 'Finalizado' : 'Pendente'}
                                                </span>
                                                {p.stock_added && <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-700">Estoque OK</span>}
                                                {p.account_added && <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-purple-100 text-purple-700">Caixa OK</span>}
                                                {p.returns_count > 0 && (
                                                    <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${p.returns_pending > 0 ? 'bg-yellow-100 text-yellow-800' : 'bg-orange-100 text-orange-700'}`}>
                                                        {p.returns_pending > 0 ? 'Devolução pendente' : 'Com devolução'}
                                                    </span>
                                                )}
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 text-right font-medium text-dark">{formatCurrency(p.total)}</td>
                                        <td className="px-6 py-4 text-right" onClick={(e) => e.stopPropagation()}>
                                            <DropdownMenu items={purchaseMenuItems(p)} disabled={isActionLoading} />
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>

                <div className="md:hidden space-y-3 p-4">
                    {filteredPurchases.length === 0 ? (
                        <div className="text-center py-8 text-gray-500">Nenhum pedido de compra registrado ainda</div>
                    ) : (
                        filteredPurchases.map(p => (
                            <div
                                key={p.id}
                                className="bg-white border border-gray-200 rounded-xl p-4 space-y-2 cursor-pointer"
                                onClick={() => setViewingId(p.id)}
                            >
                                <div className="flex items-start justify-between gap-3">
                                    <span className="flex items-center gap-2 font-semibold text-primary-cyan">
                                        <Truck className="w-4 h-4" />
                                        #{p.purchase_number}
                                    </span>
                                    <div onClick={(e) => e.stopPropagation()}>
                                        <DropdownMenu items={purchaseMenuItems(p)} disabled={isActionLoading} />
                                    </div>
                                </div>
                                <p className="text-sm text-gray-700">{p.suppliers?.name || 'N/A'}</p>
                                <p className="text-xs text-gray-400">{new Date(p.purchase_date + 'T00:00:00').toLocaleDateString('pt-BR')}</p>
                                <div className="flex flex-wrap gap-1">
                                    <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${p.status === 'finalizado' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'}`}>
                                        {p.status === 'finalizado' ? 'Finalizado' : 'Pendente'}
                                    </span>
                                    {p.stock_added && <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-700">Estoque OK</span>}
                                    {p.account_added && <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-purple-100 text-purple-700">Caixa OK</span>}
                                                {p.returns_count > 0 && (
                                                    <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${p.returns_pending > 0 ? 'bg-yellow-100 text-yellow-800' : 'bg-orange-100 text-orange-700'}`}>
                                                        {p.returns_pending > 0 ? 'Devolução pendente' : 'Com devolução'}
                                                    </span>
                                                )}
                                </div>
                                <div className="text-right font-bold text-dark">{formatCurrency(p.total)}</div>
                            </div>
                        ))
                    )}
                </div>
            </Card>

            {viewingId && (
                <PurchaseOrderDetailsModal
                    purchaseId={viewingId}
                    onClose={() => setViewingId(null)}
                    onEdit={editFromDetailsModal}
                    onNewReturn={() => setReturnFor(purchases.find(p => p.id === viewingId) || null)}
                    onChanged={fetchPurchases}
                    refreshKey={detailsRefreshKey}
                />
            )}

            <PurchaseReturnDrawer
                open={!!returnFor}
                purchase={returnFor}
                onClose={() => setReturnFor(null)}
                onSaved={() => { fetchPurchases(); setDetailsRefreshKey(k => k + 1); }}
            />
        </div>
    );
}
