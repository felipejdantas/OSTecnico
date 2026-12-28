import { useEffect, useState } from 'react';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import toast from 'react-hot-toast';
import { Plus, Search, Edit2, Trash2, ShoppingCart, Save, FileDown, MessageCircle, User, Calendar, AlertTriangle, UserPlus, Package } from 'lucide-react';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Card } from '../components/ui/Card';
import { SearchableSelect } from '../components/ui/SearchableSelect';
import { DropdownMenu } from '../components/ui/DropdownMenu';
import { WarrantyBadge } from '../components/WarrantyBadge';
import { PaymentModal } from '../components/PaymentModal';
import { EmitNfeDrawer } from '../components/EmitNfeDrawer';
import SaleItemsSection, { type SaleItem } from '../components/SaleItemsSection';
import { supabase } from '../lib/supabase';
import { buscarTodos } from '../lib/buscarTodos';
import { useAuth } from '../contexts/AuthContext';
import { calculateOrderTotal, formatCurrency, PAYMENT_STATUS_CONFIG, type PaymentStatus } from '../lib/orderFinance';
import { openWhatsApp } from '../lib/shareLinks';
import { matchesSearchFields } from '../lib/search';

import { useCloseOnBack } from '../hooks/useCloseOnBack';
// Local calendar date (YYYY-MM-DD), not UTC — toISOString() would roll the
// date forward in the evening for UTC-3.
function toDateStr(d: Date) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

const saleSchema = z.object({
    customerId: z.string().optional(),
    guestName: z.string().optional(),
    guestPhone: z.string().optional(),
    sellerTechnicianId: z.string().optional(),
    saleDate: z.string().min(1, 'Informe a data da venda'),
    billingDate: z.string().optional(),
    discountType: z.enum(['fixed', 'percent']),
    discountValue: z.coerce.number().min(0, 'Valor inválido').optional(),
    freight: z.coerce.number().min(0, 'Valor inválido').optional(),
    otherCosts: z.coerce.number().min(0, 'Valor inválido').optional(),
    warrantyDays: z.coerce.number().int('Deve ser um número inteiro').min(0, 'Valor inválido').optional(),
    warrantyNotes: z.string().optional(),
}).superRefine((data, ctx) => {
    // Either an existing customer is picked, or a guest name is typed for a
    // quick sale (no customers row is ever created — same as Orçamento's
    // guest mode, but a Venda has no later "conversion" step to do it in).
    if (!data.customerId && !data.guestName?.trim()) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Selecione um cliente cadastrado', path: ['customerId'] });
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Informe o nome do cliente', path: ['guestName'] });
    }
});

type SaleFormInput = z.input<typeof saleSchema>;
type SaleForm = z.output<typeof saleSchema>;

export default function SalesOrders() {
    const { tenantId } = useAuth();
    const [isFormOpen, setIsFormOpen] = useState(false);
    // Voltar do celular/navegador fecha o formulário em vez de sair da tela.
    useCloseOnBack(isFormOpen, () => handleCancel());
    const [editingId, setEditingId] = useState<string | null>(null);
    const [customers, setCustomers] = useState<any[]>([]);
    const [technicians, setTechnicians] = useState<any[]>([]);
    const [sales, setSales] = useState<any[]>([]);
    const [items, setItems] = useState<SaleItem[]>([]);
    const [paymentStatus, setPaymentStatus] = useState<PaymentStatus>('nao_pago');
    const [isGuestMode, setIsGuestMode] = useState(false);
    const [paymentModalSale, setPaymentModalSale] = useState<any>(null);
    const [nfeSale, setNfeSale] = useState<{ id: string; sale_number: number } | null>(null);
    const [searchTerm, setSearchTerm] = useState('');
    const [showOnlyMissingRecord, setShowOnlyMissingRecord] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);

    const { register, handleSubmit, control, reset, setValue, watch, formState: { errors } } = useForm<SaleFormInput, any, SaleForm>({
        resolver: zodResolver(saleSchema),
        defaultValues: {
            saleDate: toDateStr(new Date()),
            discountType: 'fixed',
        },
    });
    const watchedDiscountType = watch('discountType');
    // watch() returns whatever the <input> last put in form state — a string,
    // since these fields don't use valueAsNumber — so "as number" here was a
    // type-only cast with no runtime effect. That string then hit calculateOrderTotal's
    // "+" as concatenation (149 + "8" + 0 === "14980"), not addition. Number(...)
    // makes it a real number before it reaches any arithmetic. zodResolver's
    // z.coerce.number() already does this for the final onSubmit payload, which is
    // why saved totals were correct — only the live preview while typing was wrong.
    const watchedDiscountValue = Number(watch('discountValue')) || 0;
    const watchedFreight = Number(watch('freight')) || 0;
    const watchedOtherCosts = Number(watch('otherCosts')) || 0;

    useEffect(() => {
        if (tenantId) fetchAll();
    }, [tenantId]);

    const fetchAll = async () => {
        if (!tenantId) return;

        const [customersData, { data: techniciansData }] = await Promise.all([
            buscarTodos((de, ate) => supabase.from('customers').select('id, name').eq('user_id', tenantId).order('name').order('id').range(de, ate)).catch((erro) => { console.error('Erro ao carregar clientes:', erro); return null; }),
            supabase.from('technicians').select('id, name').eq('user_id', tenantId).order('name'),
        ]);
        if (customersData) setCustomers(customersData);
        if (techniciansData) setTechnicians(techniciansData);

        await fetchSales();
    };

    const fetchSales = async () => {
        if (!tenantId) return;

        const { data: salesData, error } = await supabase
            .from('sales_orders')
            .select('id, sale_number, sale_date, billing_date, customer_id, guest_name, guest_phone, seller_technician_id, discount_type, discount_value, freight, other_costs, warranty_days, warranty_notes, payment_status, customers (name, phone), technicians (name)')
            .eq('user_id', tenantId)
            .order('sale_date', { ascending: false })
            .order('sale_number', { ascending: false });

        if (error) {
            console.error('Error fetching sales orders:', error);
            return;
        }

        const list = salesData || [];
        const saleIds = list.map((s: any) => s.id);
        let itemsBySale: Record<string, { quantity: number; unit_price: number }[]> = {};
        // Which sales already have a registered payment leg (PaymentModal) —
        // drives the "Faturado sem registro" warning on old/legacy rows still
        // carrying a payment_status set the old way, before that flow existed.
        let legSaleIds = new Set<string>();
        if (saleIds.length > 0) {
            const [{ data: itemsData }, { data: paymentsData }] = await Promise.all([
                supabase.from('sale_items').select('sale_id, quantity, unit_price').in('sale_id', saleIds),
                supabase.from('order_payments').select('order_id').eq('order_type', 'venda').in('order_id', saleIds),
            ]);
            itemsBySale = {};
            for (const item of itemsData || []) {
                (itemsBySale[item.sale_id] ||= []).push(item);
            }
            legSaleIds = new Set((paymentsData || []).map((p: any) => p.order_id));
        }

        const computed = list.map((s: any) => {
            const itemsTotal = (itemsBySale[s.id] || []).reduce((sum, i) => sum + i.quantity * i.unit_price, 0);
            const { total } = calculateOrderTotal({
                itemsTotal,
                servicesTotal: 0,
                discountType: s.discount_type || 'fixed',
                discountValue: s.discount_value || 0,
                freight: s.freight || 0,
                urgencyFee: s.other_costs || 0,
            });
            return { ...s, total, itemCount: (itemsBySale[s.id] || []).length, hasPaymentRecord: legSaleIds.has(s.id) };
        });

        setSales(computed);
    };

    const handleEdit = async (sale: any) => {
        setEditingId(sale.id);
        setIsGuestMode(!sale.customer_id);
        setValue('customerId', sale.customer_id || '');
        setValue('guestName', sale.guest_name || '');
        setValue('guestPhone', sale.guest_phone || '');
        setValue('sellerTechnicianId', sale.seller_technician_id || '');
        setValue('saleDate', sale.sale_date);
        setValue('billingDate', sale.billing_date || '');
        setValue('discountType', sale.discount_type || 'fixed');
        setValue('discountValue', sale.discount_value || 0);
        setValue('freight', sale.freight || 0);
        setValue('otherCosts', sale.other_costs || 0);
        setValue('warrantyDays', sale.warranty_days ?? undefined);
        setValue('warrantyNotes', sale.warranty_notes || '');
        setPaymentStatus(sale.payment_status || 'nao_pago');

        const { data: saleItems } = await supabase
            .from('sale_items')
            .select('id, product_id, product_name, quantity, unit_price, warranty_days')
            .eq('sale_id', sale.id);
        setItems(saleItems || []);

        setIsFormOpen(true);
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    const handleCancel = () => {
        setIsFormOpen(false);
        setEditingId(null);
        setItems([]);
        setPaymentStatus('nao_pago');
        setIsGuestMode(false);
        reset({ saleDate: toDateStr(new Date()), discountType: 'fixed' });
    };

    // Toggles between picking a registered customer and typing a name/phone
    // for a quick sale — clears the other mode's fields so a stale value
    // can't be submitted alongside the one currently shown. Same pattern as
    // Orçamento's guest mode (Quotes.tsx).
    const toggleGuestMode = () => {
        setIsGuestMode(prev => {
            const next = !prev;
            if (next) {
                setValue('customerId', '');
            } else {
                setValue('guestName', '');
                setValue('guestPhone', '');
            }
            return next;
        });
    };

    const onSubmit = async (data: SaleForm) => {
        if (!tenantId) return;
        if (!editingId && items.length === 0) {
            toast.error('Adicione pelo menos um produto à venda.');
            return;
        }
        if (paymentStatus === 'pago' && grandTotal <= 0) {
            toast.error('Não é possível faturar uma venda sem valor — adicione um produto primeiro.');
            return;
        }
        if (editingId && !confirm('Tem certeza que deseja atualizar esta venda?')) return;

        setIsSubmitting(true);
        try {
            const row = {
                customer_id: data.customerId || null,
                guest_name: data.customerId ? null : (data.guestName?.trim() || null),
                guest_phone: data.customerId ? null : (data.guestPhone?.trim() || null),
                seller_technician_id: data.sellerTechnicianId || null,
                sale_date: data.saleDate,
                billing_date: data.billingDate || null,
                discount_type: data.discountType,
                discount_value: data.discountValue || 0,
                freight: data.freight || 0,
                other_costs: data.otherCosts || 0,
                warranty_days: data.warrantyDays ?? null,
                warranty_notes: data.warrantyNotes || null,
                payment_status: paymentStatus,
                paid_at: paymentStatus === 'pago' ? new Date().toISOString() : null,
            };

            if (editingId) {
                const { error } = await supabase
                    .from('sales_orders')
                    .update(row)
                    .eq('id', editingId)
                    .eq('user_id', tenantId);
                if (error) throw error;
                toast.success('Venda atualizada com sucesso!');
            } else {
                const { data: created, error } = await supabase
                    .from('sales_orders')
                    .insert([{ ...row, user_id: tenantId }])
                    .select('id')
                    .single();
                if (error) throw error;

                const { error: itemsError } = await supabase.from('sale_items').insert(
                    items.map(item => ({
                        sale_id: created.id,
                        product_id: item.product_id,
                        product_name: item.product_name,
                        quantity: item.quantity,
                        unit_price: item.unit_price,
                        warranty_days: item.warranty_days ?? null,
                    }))
                );
                if (itemsError) throw itemsError;
                toast.success('Venda registrada com sucesso!');
            }

            handleCancel();
            fetchSales();
        } catch (error: any) {
            toast.error('Erro ao salvar venda: ' + error.message);
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleDelete = async (id: string, saleNumber: number) => {
        if (!tenantId || !confirm(`Tem certeza que deseja excluir a venda #${saleNumber}? O estoque dos produtos será restaurado.`)) return;

        try {
            const { error } = await supabase.from('sales_orders').delete().eq('id', id).eq('user_id', tenantId);
            // 23503: a venda tem NF-e registrada (nfe_emissions), que precisa ficar guardada.
            if (error?.code === '23503') {
                toast.error('Esta venda tem NF-e registrada e não pode ser excluída.');
                return;
            }
            if (error) throw error;
            toast.success('Venda excluída com sucesso!');
            fetchSales();
        } catch (error: any) {
            toast.error('Erro ao excluir venda: ' + error.message);
        }
    };

    const openPaymentModal = (sale: any) => {
        if (sale.total <= 0) {
            toast.error('Não é possível faturar uma venda sem valor — adicione um produto primeiro.');
            return;
        }
        setPaymentModalSale(sale);
    };

    const exportPDF = async (saleId: string) => {
        if (!tenantId) return;

        try {
            const [{ data, error }, { data: itemsData }, { data: companyData }] = await Promise.all([
                supabase
                    .from('sales_orders')
                    .select(`
          *,
          customers (name, cpf, phone, email, address, number, cnpj, company_name, trade_name, state_registration, municipal_registration),
          technicians (name)
        `)
                    .eq('id', saleId)
                    .eq('user_id', tenantId)
                    .single(),
                supabase.from('sale_items').select('*').eq('sale_id', saleId),
                supabase.from('company_settings').select('*').eq('user_id', tenantId).maybeSingle(),
            ]);

            if (error) throw error;

            const { generateSalesPDF } = await import('../lib/pdfGenerator');
            await generateSalesPDF({
                sale_number: data.sale_number,
                sale_date: data.sale_date,
                customer: data.customers || { name: data.guest_name || 'Cliente não identificado', phone: data.guest_phone },
                seller: data.technicians,
                items: itemsData || [],
                discount_type: data.discount_type || 'fixed',
                discount_value: data.discount_value || 0,
                freight: data.freight || 0,
                other_costs: data.other_costs || 0,
                payment_status: data.payment_status,
                warranty_days: data.warranty_days,
                warranty_notes: data.warranty_notes,
                company: companyData || undefined,
            });
        } catch (error: any) {
            console.error('Error exporting PDF:', error);
            toast.error('Erro ao gerar PDF: ' + (error.message || 'Verifique o console para mais detalhes'));
        }
    };

    const shareViaWhatsApp = (sale: any) => {
        const phone = sale.customers?.phone || sale.guest_phone;
        const name = sale.customers?.name || sale.guest_name || 'Cliente';
        if (!phone) {
            toast.error('Cliente sem telefone cadastrado');
            return;
        }
        const message = `Olá ${name}! Segue o resumo do seu Pedido de Venda #${sale.sale_number}, no valor de ${formatCurrency(sale.total)}. Qualquer dúvida, estou à disposição!`;
        openWhatsApp(phone, message);
    };

    const itemsSubtotal = items.reduce((sum, i) => sum + i.quantity * i.unit_price, 0);
    const { discountAmount, total: grandTotal } = calculateOrderTotal({
        itemsTotal: itemsSubtotal,
        servicesTotal: 0,
        discountType: watchedDiscountType || 'fixed',
        discountValue: watchedDiscountValue || 0,
        freight: watchedFreight || 0,
        urgencyFee: watchedOtherCosts || 0,
    });

    const filteredSales = sales
        .filter(s =>
            String(s.sale_number).includes(searchTerm) ||
            matchesSearchFields([s.customers?.name, s.guest_name], searchTerm)
        )
        .filter(s => !showOnlyMissingRecord || (s.payment_status !== 'nao_pago' && !s.hasPaymentRecord));

    return (
        <div className="space-y-6">
            <div className={`flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${!isFormOpen ? 'sticky top-0 z-30 bg-white/95 backdrop-blur-sm py-3 border-b border-gray-100 -mx-2 px-2 sm:-mx-0 sm:px-0' : ''}`}>
                <div>
                    <h2 className="text-2xl font-bold text-dark">Pedidos de Venda</h2>
                    <p className="text-gray-500">Venda de produtos avulsos, sem vínculo com uma OS</p>
                </div>
                <Button onClick={() => { if (isFormOpen) handleCancel(); else setIsFormOpen(true); }}>
                    {isFormOpen ? 'Cancelar' : <><Plus className="w-4 h-4 mr-2" /> Nova Venda</>}
                </Button>
            </div>

            {isFormOpen && (
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4 sm:space-y-6">
                    <div className="sticky top-0 z-30 flex items-center justify-between gap-3 bg-white/95 backdrop-blur-sm py-3 border-b border-gray-100 -mx-2 px-2 sm:-mx-0 sm:px-0">
                        <h3 className="font-semibold text-base sm:text-lg text-dark">
                            {editingId ? `Editando Venda #${sales.find(s => s.id === editingId)?.sale_number ?? ''}` : 'Nova Venda'}
                        </h3>
                        <div className="flex items-center gap-2">
                            <Button type="button" variant="outline" size="sm" onClick={handleCancel}>Cancelar</Button>
                            <Button type="submit" size="sm" disabled={isSubmitting} className="touch-manipulation">
                                <Save className="w-4 h-4 mr-2" />
                                {isSubmitting ? 'Salvando...' : editingId ? 'Salvar Alterações' : 'Registrar'}
                            </Button>
                        </div>
                    </div>

                    <Card>
                        <h3 className="font-semibold text-base sm:text-lg mb-4">Dados da Venda</h3>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div className="space-y-1 sm:col-span-2">
                                <div className="flex items-center justify-between gap-2">
                                    <label className="text-sm font-medium text-gray-600">Cliente</label>
                                    <button
                                        type="button"
                                        onClick={toggleGuestMode}
                                        className="text-xs text-primary-cyan hover:underline flex items-center gap-1"
                                    >
                                        <UserPlus className="w-3.5 h-3.5" />
                                        {isGuestMode ? 'Selecionar cliente cadastrado' : 'Venda rápida (sem cadastro)'}
                                    </button>
                                </div>

                                {isGuestMode ? (
                                    <div className="space-y-1">
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                            <Input
                                                placeholder="Nome do cliente"
                                                {...register('guestName')}
                                                error={errors.guestName?.message}
                                            />
                                            <Input placeholder="Telefone (opcional)" {...register('guestPhone')} />
                                        </div>
                                        <p className="text-xs text-gray-500">
                                            Nada é gravado em Clientes — é só uma venda de balcão, sem cadastro.
                                        </p>
                                    </div>
                                ) : (
                                    <Controller
                                        name="customerId"
                                        control={control}
                                        render={({ field }) => (
                                            <SearchableSelect
                                                value={field.value || ''}
                                                onChange={field.onChange}
                                                placeholder="Buscar cliente..."
                                                error={errors.customerId?.message}
                                                options={customers.map(c => ({ value: c.id, label: c.name }))}
                                            />
                                        )}
                                    />
                                )}
                            </div>

                            <div className="space-y-1">
                                <label className="text-sm font-medium text-gray-600">Vendedor</label>
                                <select
                                    {...register('sellerTechnicianId')}
                                    className="w-full px-4 py-2 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-primary-green/50 bg-white text-sm sm:text-base"
                                >
                                    <option value="">Não informado</option>
                                    {technicians.map(t => (
                                        <option key={t.id} value={t.id}>{t.name}</option>
                                    ))}
                                </select>
                            </div>

                            <Input label="Data da Venda" type="date" {...register('saleDate')} error={errors.saleDate?.message} />

                            <div>
                                <Input label="Data de Faturamento (opcional)" type="date" {...register('billingDate')} />
                                <p className="text-xs text-gray-400 mt-1">
                                    Em qual dia essa venda deve contar no Fluxo de Caixa. Deixe em branco para usar a Data da Venda.
                                </p>
                            </div>

                            <div className="space-y-1">
                                <label className="text-sm font-medium text-gray-600">Pagamento</label>
                                {editingId ? (
                                    <button
                                        type="button"
                                        onClick={() => setPaymentModalSale({
                                            id: editingId,
                                            total: grandTotal,
                                            customers: { name: customers.find(c => c.id === watch('customerId'))?.name || watch('guestName') },
                                        })}
                                        className={`w-full px-4 py-2 rounded-xl text-sm font-medium transition-colors text-left ${PAYMENT_STATUS_CONFIG[paymentStatus].color}`}
                                    >
                                        {PAYMENT_STATUS_CONFIG[paymentStatus].label} — clique para gerenciar
                                    </button>
                                ) : (
                                    <div className="w-full px-4 py-2 rounded-xl text-sm bg-amber-50 text-amber-700 border border-amber-200">
                                        A Receber — depois de salvar, use "Registrar Pagamento" pra dar baixa. Isso garante que todo Faturado tenha um pagamento registrado por trás.
                                    </div>
                                )}
                            </div>
                        </div>
                    </Card>

                    <SaleItemsSection saleId={editingId || undefined} items={items} onChange={setItems} />

                    <Card>
                        <h3 className="font-semibold text-base sm:text-lg mb-4">Totais</h3>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                            <div className="space-y-1">
                                <label className="text-sm font-medium text-gray-600">Tipo de Desconto</label>
                                <select
                                    {...register('discountType')}
                                    className="w-full px-4 py-2 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-primary-green/50 bg-white text-sm sm:text-base"
                                >
                                    <option value="fixed">Valor Fixo (R$)</option>
                                    <option value="percent">Percentual (%)</option>
                                </select>
                            </div>
                            <Input label="Desconto" type="number" step="0.01" {...register('discountValue')} error={errors.discountValue?.message} />
                            <Input label="Frete (R$)" type="number" step="0.01" {...register('freight')} error={errors.freight?.message} />
                            <Input label="Outras Despesas (R$)" type="number" step="0.01" {...register('otherCosts')} error={errors.otherCosts?.message} />
                        </div>
                        <div className="pt-4 mt-4 border-t border-gray-100 space-y-1.5 text-sm">
                            <div className="flex justify-between text-gray-600">
                                <span>Subtotal dos itens</span>
                                <span>{formatCurrency(itemsSubtotal)}</span>
                            </div>
                            {discountAmount > 0 && (
                                <div className="flex justify-between text-gray-600">
                                    <span>Desconto</span>
                                    <span>- {formatCurrency(discountAmount)}</span>
                                </div>
                            )}
                            {(watchedFreight || 0) > 0 && (
                                <div className="flex justify-between text-gray-600">
                                    <span>Frete</span>
                                    <span>{formatCurrency(watchedFreight || 0)}</span>
                                </div>
                            )}
                            {(watchedOtherCosts || 0) > 0 && (
                                <div className="flex justify-between text-gray-600">
                                    <span>Outras Despesas</span>
                                    <span>{formatCurrency(watchedOtherCosts || 0)}</span>
                                </div>
                            )}
                            <div className="flex justify-between font-semibold text-dark text-base pt-1.5 border-t border-gray-100">
                                <span>Total</span>
                                <span>{formatCurrency(grandTotal)}</span>
                            </div>
                        </div>
                    </Card>

                    <Card>
                        <h3 className="font-semibold text-base sm:text-lg mb-4">Garantia</h3>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <Input
                                label="Dias de Garantia"
                                type="number"
                                {...register('warrantyDays')}
                                error={errors.warrantyDays?.message}
                                placeholder="Ex: 90"
                            />
                            <div className="sm:col-span-2">
                                <label className="text-sm font-medium text-gray-600 mb-1 block">Observação da Garantia</label>
                                <textarea
                                    {...register('warrantyNotes')}
                                    className="w-full px-4 py-2 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-primary-green/50 bg-white min-h-[80px] text-sm sm:text-base"
                                    placeholder="Ex: garantia cobre apenas defeito de fábrica..."
                                />
                            </div>
                        </div>
                        <p className="text-xs text-gray-400 mt-2">A contagem da garantia começa na data da venda.</p>
                    </Card>

                    <div className="flex justify-end gap-3">
                        <Button type="button" variant="outline" onClick={handleCancel}>Cancelar</Button>
                        <Button type="submit" disabled={isSubmitting}>
                            <Save className="w-4 h-4 mr-2" />
                            {isSubmitting ? 'Salvando...' : editingId ? 'Salvar Alterações' : 'Registrar Venda'}
                        </Button>
                    </div>
                </form>
            )}

            <Card className="p-0 overflow-hidden">
                <div className="p-4 border-b border-gray-100 bg-gray-50/50 flex items-center gap-3 flex-wrap">
                    <Search className="w-5 h-5 text-gray-400 flex-shrink-0" />
                    <input
                        type="text"
                        placeholder="Buscar por cliente ou número da venda..."
                        className="bg-transparent border-none focus:outline-none flex-1 min-w-[160px] text-sm"
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                    />
                    <button
                        type="button"
                        onClick={() => setShowOnlyMissingRecord(v => !v)}
                        className={`flex items-center gap-1 px-3 py-1 rounded-full text-xs font-medium transition-colors flex-shrink-0 ${showOnlyMissingRecord ? 'bg-red-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}
                    >
                        <AlertTriangle className="w-3 h-3" /> Faturado sem registro
                    </button>
                </div>

                <div className="p-4 space-y-3">
                    {filteredSales.length === 0 ? (
                        <p className="text-center text-gray-500 py-8">Nenhuma venda registrada ainda</p>
                    ) : (
                        filteredSales.map(sale => (
                            <div
                                key={sale.id}
                                className="flex flex-col sm:flex-row sm:items-center justify-between p-4 border border-gray-200 rounded-xl hover:shadow-md transition-all"
                            >
                                <div className="flex items-start gap-4 flex-1 mb-3 sm:mb-0">
                                    <div className="w-12 h-12 rounded-full bg-primary-cyan/10 flex items-center justify-center flex-shrink-0">
                                        <ShoppingCart className="w-6 h-6 text-primary-cyan" />
                                    </div>

                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-2 mb-2 flex-wrap">
                                            <span className="font-bold text-primary-cyan text-lg">Venda #{sale.sale_number}</span>
                                            <button
                                                type="button"
                                                onClick={() => openPaymentModal(sale)}
                                                className={`px-2 py-0.5 rounded-full text-xs font-medium transition-colors ${PAYMENT_STATUS_CONFIG[sale.payment_status as PaymentStatus].color}`}
                                                title="Clique para registrar pagamento"
                                            >
                                                {PAYMENT_STATUS_CONFIG[sale.payment_status as PaymentStatus].label}
                                            </button>
                                            {sale.payment_status !== 'nao_pago' && !sale.hasPaymentRecord && (
                                                <span title="Marcado como pago sem nenhum pagamento registrado — provavelmente de antes do registro de pagamento existir. Ajuste manualmente." className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-red-50 text-red-600 border border-red-200">
                                                    <AlertTriangle className="w-3 h-3" /> Sem registro
                                                </span>
                                            )}
                                            {!sale.customer_id && sale.guest_name && (
                                                <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-700">
                                                    Sem cadastro
                                                </span>
                                            )}
                                            <WarrantyBadge completedDate={sale.sale_date} warrantyDays={sale.warranty_days} />
                                        </div>

                                        <button
                                            type="button"
                                            onClick={() => handleEdit(sale)}
                                            title="Clique para atualizar a venda"
                                            className="flex items-center gap-2 mb-1 hover:underline text-left"
                                        >
                                            <User className="w-4 h-4 text-primary-cyan" />
                                            <span className="font-semibold text-dark text-base">{sale.customers?.name || sale.guest_name || 'N/A'}</span>
                                        </button>

                                        <p className="text-sm text-gray-600 mb-1">
                                            {sale.itemCount} {sale.itemCount === 1 ? 'item' : 'itens'} · {formatCurrency(sale.total)}
                                        </p>

                                        <div className="flex items-center gap-2 text-xs text-gray-500">
                                            <Calendar className="w-3 h-3" />
                                            {new Date(sale.sale_date + 'T00:00:00').toLocaleDateString('pt-BR')}
                                        </div>
                                    </div>
                                </div>

                                <div className="flex items-center justify-center gap-2 flex-wrap">
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() => shareViaWhatsApp(sale)}
                                        className="touch-manipulation min-w-[40px] text-green-600 border-green-200 hover:bg-green-50"
                                        title="Enviar por WhatsApp"
                                    >
                                        <MessageCircle className="w-4 h-4" />
                                    </Button>

                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() => exportPDF(sale.id)}
                                        className="touch-manipulation min-w-[40px]"
                                        title="Exportar PDF"
                                    >
                                        <FileDown className="w-4 h-4" />
                                    </Button>

                                    <DropdownMenu
                                        items={[
                                            {
                                                label: 'Atualizar',
                                                icon: <Edit2 className="w-4 h-4" />,
                                                onClick: () => handleEdit(sale),
                                            },
                                            {
                                                label: 'Emitir NF-e',
                                                icon: <Package className="w-4 h-4" />,
                                                onClick: () => setNfeSale({ id: sale.id, sale_number: sale.sale_number }),
                                            },
                                            {
                                                label: 'Excluir',
                                                icon: <Trash2 className="w-4 h-4" />,
                                                onClick: () => handleDelete(sale.id, sale.sale_number),
                                                variant: 'danger' as const,
                                            },
                                        ]}
                                    />
                                </div>
                            </div>
                        ))
                    )}
                </div>
            </Card>

            {nfeSale && (
                <EmitNfeDrawer
                    open={!!nfeSale}
                    onClose={() => setNfeSale(null)}
                    salesOrderId={nfeSale.id}
                    saleNumber={nfeSale.sale_number}
                />
            )}

            {paymentModalSale && (
                <PaymentModal
                    orderType="venda"
                    orderId={paymentModalSale.id}
                    orderLabel={`Venda #${paymentModalSale.sale_number ?? sales.find(s => s.id === paymentModalSale.id)?.sale_number ?? ''}`}
                    orderTotal={paymentModalSale.total}
                    customerName={paymentModalSale.customers?.name || paymentModalSale.guest_name}
                    tenantId={tenantId!}
                    onClose={() => setPaymentModalSale(null)}
                    onUpdated={(newStatus) => {
                        if (editingId === paymentModalSale.id) setPaymentStatus(newStatus);
                        fetchSales();
                    }}
                />
            )}
        </div>
    );
}
