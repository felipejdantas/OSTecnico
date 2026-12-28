import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import toast from 'react-hot-toast';
import {
    Plus, Search, Edit2, Trash2, Calculator, Save, FileDown, MessageCircle,
    User, Calendar, Wrench, ShoppingCart, XCircle, Undo2, CheckCircle2, AlertTriangle, UserPlus, Copy,
} from 'lucide-react';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Card } from '../components/ui/Card';
import { SearchableSelect } from '../components/ui/SearchableSelect';
import { DropdownMenu } from '../components/ui/DropdownMenu';
import QuoteItemsSection, { type QuoteItem } from '../components/QuoteItemsSection';
import QuoteServicesSection, { type QuoteServiceLine } from '../components/QuoteServicesSection';
import { supabase } from '../lib/supabase';
import { buscarTodos } from '../lib/buscarTodos';
import { useAuth } from '../contexts/AuthContext';
import { calculateOrderTotal, formatCurrency } from '../lib/orderFinance';
import { openWhatsApp, buildQuoteLink, buildQuoteMessage } from '../lib/shareLinks';
import { matchesSearchFields } from '../lib/search';
import QuoteStatusDrawer from '../components/QuoteStatusDrawer';
import { QUOTE_STATUS_CONFIG, LOST_REASONS } from '../lib/quoteStatus';

import { useCloseOnBack } from '../hooks/useCloseOnBack';
// Campos que não passam para a cópia ao duplicar um orçamento: identidade,
// numeração, conversão, aprovação e os controles de acompanhamento.
const QUOTE_FIELDS_NOT_DUPLICATED = new Set([
    'id', 'quote_number', 'created_at', 'status', 'converted_to', 'converted_order_id',
    'signature_token', 'approved_at', 'user_id',
    'motivo_perda', 'motivo_detalhe', 'data_retomar', 'enviado_em', 'ultimo_contato_cliente_em',
    'acompanhamentos_enviados', 'ultimo_acompanhamento_em', 'status_alterado_em', 'canal',
]);

// Local calendar date (YYYY-MM-DD), not UTC — toISOString() would roll the
// date forward in the evening for UTC-3.
function toDateStr(d: Date) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

const quoteSchema = z.object({
    customerId: z.string().optional(),
    guestName: z.string().optional(),
    guestPhone: z.string().optional(),
    quoteDate: z.string().min(1, 'Informe a data do orçamento'),
    validUntil: z.string().optional(),
    equipment: z.string().optional(),
    notes: z.string().optional(),
    discountType: z.enum(['fixed', 'percent']),
    discountValue: z.coerce.number().min(0, 'Valor inválido').optional(),
    otherCosts: z.coerce.number().min(0, 'Valor inválido').optional(),
}).superRefine((data, ctx) => {
    // Either an existing customer is picked, or a guest name is typed for a
    // quick quote (no customers row created until it's converted into OS/Venda).
    if (!data.customerId && !data.guestName?.trim()) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Selecione um cliente cadastrado', path: ['customerId'] });
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Informe o nome do cliente', path: ['guestName'] });
    }
});

type QuoteFormInput = z.input<typeof quoteSchema>;
type QuoteForm = z.output<typeof quoteSchema>;

const STATUS_FILTERS = ['todos', 'rascunho', 'aberto', 'em_negociacao', 'convertido', 'perdido'] as const;
type StatusFilter = typeof STATUS_FILTERS[number];

function daysSince(iso: string) {
    return Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
}

export default function Quotes() {
    const { tenantId } = useAuth();
    const navigate = useNavigate();
    const [isFormOpen, setIsFormOpen] = useState(false);
    // Voltar do celular/navegador fecha o formulário em vez de sair da tela.
    useCloseOnBack(isFormOpen, () => handleCancel());
    const [editingId, setEditingId] = useState<string | null>(null);
    const [editingStatus, setEditingStatus] = useState<{ status: string; converted_to: string | null; converted_order_id: string | null; approved_at: string | null } | null>(null);
    const [customers, setCustomers] = useState<any[]>([]);
    const [quotes, setQuotes] = useState<any[]>([]);
    const [items, setItems] = useState<QuoteItem[]>([]);
    const [services, setServices] = useState<QuoteServiceLine[]>([]);
    const [searchTerm, setSearchTerm] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [isActionLoading, setIsActionLoading] = useState(false);
    const [statusFilter, setStatusFilter] = useState<StatusFilter>('todos');
    const [statusDrawerQuote, setStatusDrawerQuote] = useState<any | null>(null);

    const [isGuestMode, setIsGuestMode] = useState(false);

    const { register, handleSubmit, control, reset, setValue, formState: { errors } } = useForm<QuoteFormInput, any, QuoteForm>({
        resolver: zodResolver(quoteSchema),
        defaultValues: {
            quoteDate: toDateStr(new Date()),
            discountType: 'fixed',
        },
    });

    useEffect(() => {
        if (tenantId) fetchAll();
    }, [tenantId]);

    const fetchAll = async () => {
        if (!tenantId) return;
        const customersData = await buscarTodos((de, ate) => supabase.from('customers').select('id, name, phone').eq('user_id', tenantId).order('name').order('id').range(de, ate)).catch((erro) => { console.error('Erro ao carregar clientes:', erro); return null; });
        if (customersData) setCustomers(customersData);
        await fetchQuotes();
    };

    const fetchQuotes = async () => {
        if (!tenantId) return;

        const { data: quotesData, error } = await supabase
            .from('quotes')
            .select('id, quote_number, quote_date, valid_until, customer_id, guest_name, guest_phone, equipment, notes, discount_type, discount_value, other_costs, status, converted_to, converted_order_id, signature_token, approved_at, motivo_perda, motivo_detalhe, data_retomar, enviado_em, acompanhamentos_enviados, canal, customers (name, phone)')
            .eq('user_id', tenantId)
            .order('quote_date', { ascending: false })
            .order('quote_number', { ascending: false });

        if (error) {
            console.error('Error fetching quotes:', error);
            return;
        }

        const list = quotesData || [];
        const quoteIds = list.map((q: any) => q.id);
        let itemsByQuote: Record<string, { quantity: number; unit_price: number }[]> = {};
        let servicesByQuote: Record<string, { quantity: number; price: number }[]> = {};
        if (quoteIds.length > 0) {
            const [{ data: itemsData }, { data: servicesData }] = await Promise.all([
                supabase.from('quote_items').select('quote_id, quantity, unit_price').in('quote_id', quoteIds),
                supabase.from('quote_services').select('quote_id, quantity, price').in('quote_id', quoteIds),
            ]);
            for (const item of itemsData || []) {
                (itemsByQuote[item.quote_id] ||= []).push(item);
            }
            for (const line of servicesData || []) {
                (servicesByQuote[line.quote_id] ||= []).push(line);
            }
        }

        const computed = list.map((q: any) => {
            const itemsTotal = (itemsByQuote[q.id] || []).reduce((sum, i) => sum + i.quantity * i.unit_price, 0);
            const servicesTotal = (servicesByQuote[q.id] || []).reduce((sum, s) => sum + s.quantity * s.price, 0);
            const { total } = calculateOrderTotal({
                itemsTotal,
                servicesTotal,
                discountType: q.discount_type || 'fixed',
                discountValue: q.discount_value || 0,
                freight: q.other_costs || 0,
                urgencyFee: 0,
            });
            return { ...q, total, itemCount: (itemsByQuote[q.id] || []).length, serviceCount: (servicesByQuote[q.id] || []).length };
        });

        setQuotes(computed);
    };

    // Toggles between picking a registered customer and typing a name/phone for
    // a quick quote — clears the other mode's fields so a stale value can't be
    // submitted alongside the one currently shown.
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

    const handleEdit = async (quote: any) => {
        setEditingId(quote.id);
        setEditingStatus({ status: quote.status, converted_to: quote.converted_to, converted_order_id: quote.converted_order_id, approved_at: quote.approved_at });
        setIsGuestMode(!quote.customer_id);
        setValue('customerId', quote.customer_id || '');
        setValue('guestName', quote.guest_name || '');
        setValue('guestPhone', quote.guest_phone || '');
        setValue('quoteDate', quote.quote_date);
        setValue('validUntil', quote.valid_until || '');
        setValue('equipment', quote.equipment || '');
        setValue('notes', quote.notes || '');
        setValue('discountType', quote.discount_type || 'fixed');
        setValue('discountValue', quote.discount_value || 0);
        setValue('otherCosts', quote.other_costs || 0);

        const [{ data: quoteItems }, { data: quoteServices }] = await Promise.all([
            supabase.from('quote_items').select('id, product_id, product_name, quantity, unit_price, warranty_days').eq('quote_id', quote.id),
            supabase.from('quote_services').select('id, service_id, service_name, description, quantity, price').eq('quote_id', quote.id),
        ]);
        setItems(quoteItems || []);
        setServices(quoteServices || []);

        setIsFormOpen(true);
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    const handleCancel = () => {
        setIsFormOpen(false);
        setEditingId(null);
        setEditingStatus(null);
        setItems([]);
        setServices([]);
        setIsGuestMode(false);
        reset({ quoteDate: toDateStr(new Date()), discountType: 'fixed' });
    };

    const onSubmit = async (data: QuoteForm) => {
        if (!tenantId) return;
        if (!editingId && items.length === 0 && services.length === 0) {
            toast.error('Adicione pelo menos um produto ou serviço ao orçamento.');
            return;
        }

        setIsSubmitting(true);
        try {
            const row = {
                customer_id: data.customerId || null,
                guest_name: data.customerId ? null : (data.guestName?.trim() || null),
                guest_phone: data.customerId ? null : (data.guestPhone?.trim() || null),
                quote_date: data.quoteDate,
                valid_until: data.validUntil || null,
                equipment: data.equipment || null,
                notes: data.notes || null,
                discount_type: data.discountType,
                discount_value: data.discountValue || 0,
                other_costs: data.otherCosts || 0,
            };

            if (editingId) {
                const { error } = await supabase.from('quotes').update(row).eq('id', editingId).eq('user_id', tenantId);
                if (error) throw error;
                toast.success('Orçamento atualizado!');
            } else {
                const { data: created, error } = await supabase
                    .from('quotes')
                    .insert([{ ...row, user_id: tenantId }])
                    .select('id')
                    .single();
                if (error) throw error;

                if (items.length > 0) {
                    const { error: itemsError } = await supabase.from('quote_items').insert(
                        items.map(item => ({
                            quote_id: created.id,
                            product_id: item.product_id,
                            product_name: item.product_name,
                            quantity: item.quantity,
                            unit_price: item.unit_price,
                            warranty_days: item.warranty_days ?? null,
                        }))
                    );
                    if (itemsError) throw itemsError;
                }

                if (services.length > 0) {
                    const { error: servicesError } = await supabase.from('quote_services').insert(
                        services.map(line => ({
                            quote_id: created.id,
                            service_id: line.service_id,
                            service_name: line.service_name,
                            description: line.description,
                            quantity: line.quantity,
                            price: line.price,
                        }))
                    );
                    if (servicesError) throw servicesError;
                }

                toast.success('Orçamento registrado!');
            }

            handleCancel();
            fetchQuotes();
        } catch (error: any) {
            toast.error('Erro ao salvar orçamento: ' + error.message);
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleDelete = async (id: string, quoteNumber: number) => {
        if (!tenantId || !confirm(`Tem certeza que deseja excluir o orçamento #${quoteNumber}?`)) return;

        try {
            const { error } = await supabase.from('quotes').delete().eq('id', id).eq('user_id', tenantId);
            if (error) throw error;
            toast.success('Orçamento excluído!');
            fetchQuotes();
        } catch (error: any) {
            toast.error('Erro ao excluir orçamento: ' + error.message);
        }
    };

    // Guest quotes (no customer_id) don't get a customers row until they're
    // actually converted into an OS or Pedido de Venda — that's the moment the
    // shop commits to the client, so that's when the registration happens.
    const ensureCustomerId = async (quote: any): Promise<string> => {
        if (quote.customer_id) return quote.customer_id;

        const { data: newCustomer, error } = await supabase
            .from('customers')
            .insert([{ user_id: tenantId!, name: quote.guest_name || 'Cliente sem nome', phone: quote.guest_phone || null }])
            .select('id, name, phone')
            .single();
        if (error) throw error;

        await supabase.from('quotes').update({ customer_id: newCustomer.id, guest_name: null, guest_phone: null }).eq('id', quote.id);
        setCustomers(prev => [...prev, newCustomer].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')));
        toast.success(`Cliente ${newCustomer.name} cadastrado automaticamente.`);
        return newCustomer.id;
    };

    const convertToOSFor = async (quote: any) => {
        if (!tenantId) return;
        if (!confirm(`Confirma converter o orçamento #${quote.quote_number} em uma nova OS?`)) return;

        setIsActionLoading(true);
        try {
            // Tudo numa transação no banco (mesma função que o bot do Telegram usa):
            // cria o cliente se for orçamento sem cadastro, a OS com status
            // "recebido", copia produtos e serviços e marca o orçamento.
            const { data: result, error } = await supabase.rpc('converter_orcamento_os', { p_quote_id: quote.id });
            if (error) throw error;
            const newOS = result as { os_id: string; os_number: number; customer_id: string };
            if (!quote.customer_id) toast.success('Cliente cadastrado automaticamente.');

            toast.success(`Convertido em OS #${newOS.os_number}!`);
            navigate(`/editar-os/${newOS.os_id}`);
        } catch (error: any) {
            toast.error('Erro ao converter em OS: ' + error.message);
        } finally {
            setIsActionLoading(false);
        }
    };

    const convertToSaleFor = async (quote: any) => {
        if (!tenantId) return;
        if (quote.serviceCount > 0) {
            const proceed = confirm(
                `Este orçamento tem ${quote.serviceCount} serviço(s) que não serão transferidos, pois Pedido de Venda não suporta serviços. Deseja continuar?`
            );
            if (!proceed) return;
        } else {
            if (!confirm(`Confirma converter o orçamento #${quote.quote_number} em um novo Pedido de Venda?`)) return;
        }

        setIsActionLoading(true);
        try {
            // A lista pode estar desatualizada (ex.: o bot do Telegram já converteu
            // em OS). Confere o status atual antes de criar a venda.
            const { data: current, error: currentError } = await supabase.from('quotes').select('status').eq('id', quote.id).single();
            if (currentError) throw currentError;
            if (current.status === 'convertido') {
                toast.error('Este orçamento já foi convertido.');
                fetchQuotes();
                return;
            }

            const customerId = await ensureCustomerId(quote);
            const { data: quoteItems } = await supabase
                .from('quote_items')
                .select('product_id, product_name, quantity, unit_price, warranty_days')
                .eq('quote_id', quote.id);

            const { data: newSale, error } = await supabase
                .from('sales_orders')
                .insert([{
                    user_id: tenantId,
                    customer_id: customerId,
                    sale_date: toDateStr(new Date()),
                    discount_type: quote.discount_type || 'fixed',
                    discount_value: quote.discount_value || 0,
                    other_costs: quote.other_costs || 0,
                    payment_status: 'nao_pago',
                }])
                .select('id, sale_number')
                .single();
            if (error) throw error;

            if (quoteItems && quoteItems.length > 0) {
                const { error: itemsError } = await supabase.from('sale_items').insert(
                    quoteItems.map(i => ({ sale_id: newSale.id, ...i }))
                );
                if (itemsError) throw itemsError;
            }

            const { error: updateError } = await supabase
                .from('quotes')
                .update({ status: 'convertido', converted_to: 'venda', converted_order_id: newSale.id })
                .eq('id', quote.id);
            if (updateError) throw updateError;

            toast.success(`Convertido em Pedido de Venda #${newSale.sale_number}!`);
            navigate('/vendas');
        } catch (error: any) {
            toast.error('Erro ao converter em Pedido de Venda: ' + error.message);
        } finally {
            setIsActionLoading(false);
        }
    };

    // Depois de mudar o status no painel lateral: recarrega a lista e, se o
    // orçamento estiver aberto no formulário, atualiza o status dele também.
    const onStatusSaved = async () => {
        const id = statusDrawerQuote?.id;
        await fetchQuotes();
        if (id && editingId === id) {
            const { data } = await supabase.from('quotes').select('status').eq('id', id).single();
            if (data) setEditingStatus(prev => prev ? { ...prev, status: data.status } : prev);
        }
    };

    const convertToOS = () => {
        const quote = quotes.find(q => q.id === editingId);
        if (quote) convertToOSFor(quote);
    };
    const convertToSale = () => {
        const quote = quotes.find(q => q.id === editingId);
        if (quote) convertToSaleFor(quote);
    };
    const openStatusDrawer = () => {
        const quote = quotes.find(q => q.id === editingId);
        if (quote) setStatusDrawerQuote(quote);
    };

    const exportPDF = async (quoteId: string) => {
        if (!tenantId) return;
        try {
            const [{ data, error }, { data: itemsData }, { data: servicesData }, { data: companyData }] = await Promise.all([
                supabase
                    .from('quotes')
                    .select('*, customers (name, cpf, phone, email, address, number, cnpj, company_name, trade_name, state_registration, municipal_registration)')
                    .eq('id', quoteId)
                    .eq('user_id', tenantId)
                    .single(),
                supabase.from('quote_items').select('*').eq('quote_id', quoteId),
                supabase.from('quote_services').select('*').eq('quote_id', quoteId),
                supabase.from('company_settings').select('*').eq('user_id', tenantId).maybeSingle(),
            ]);

            if (error) throw error;

            const { generateQuotePDF } = await import('../lib/pdfGenerator');
            await generateQuotePDF({
                quote_number: data.quote_number,
                quote_date: data.quote_date,
                valid_until: data.valid_until,
                customer: data.customers || { name: data.guest_name || 'Cliente não identificado', phone: data.guest_phone },
                equipment: data.equipment,
                notes: data.notes,
                items: itemsData || [],
                services: servicesData || [],
                discount_type: data.discount_type || 'fixed',
                discount_value: data.discount_value || 0,
                other_costs: data.other_costs || 0,
                company: companyData || undefined,
            });
        } catch (error: any) {
            console.error('Error exporting PDF:', error);
            toast.error('Erro ao gerar PDF: ' + (error.message || 'Verifique o console para mais detalhes'));
        }
    };

    // Diferente da duplicação de OS (que propositalmente não copia itens/
    // serviços, já que são consumo real de peças numa OS), aqui faz sentido
    // copiar quote_items/quote_services — um orçamento É a lista de preços,
    // duplicar sem isso devolveria um orçamento vazio. Reseta data pra hoje,
    // zera "válido até" (uma validade antiga não faz sentido na cópia), e
    // nasce sempre "aberto" — nunca conversão nem recusa do original.
    const duplicateQuoteFor = async (quote: any) => {
        if (!tenantId) return;
        if (!confirm(`Tem certeza que deseja duplicar o orçamento #${quote.quote_number}?`)) return;

        try {
            const { data: originalQuote, error: fetchError } = await supabase
                .from('quotes')
                .select('*')
                .eq('id', quote.id)
                .eq('user_id', tenantId)
                .single();
            if (fetchError) throw fetchError;

            const quoteData = Object.fromEntries(
                Object.entries(originalQuote).filter(([key]) => !QUOTE_FIELDS_NOT_DUPLICATED.has(key))
            );

            const { data: newQuote, error: insertError } = await supabase
                .from('quotes')
                .insert([{
                    ...quoteData,
                    user_id: tenantId,
                    quote_date: toDateStr(new Date()),
                    valid_until: null,
                }])
                .select('id, quote_number')
                .single();
            if (insertError) throw insertError;

            const [{ data: quoteItemsData }, { data: quoteServicesData }] = await Promise.all([
                supabase.from('quote_items').select('product_id, product_name, quantity, unit_price, warranty_days').eq('quote_id', quote.id),
                supabase.from('quote_services').select('service_id, service_name, description, quantity, price').eq('quote_id', quote.id),
            ]);

            if (quoteItemsData && quoteItemsData.length > 0) {
                const { error: itemsError } = await supabase.from('quote_items').insert(
                    quoteItemsData.map(i => ({ quote_id: newQuote.id, ...i }))
                );
                if (itemsError) throw itemsError;
            }
            if (quoteServicesData && quoteServicesData.length > 0) {
                const { error: servicesError } = await supabase.from('quote_services').insert(
                    quoteServicesData.map(s => ({ quote_id: newQuote.id, ...s }))
                );
                if (servicesError) throw servicesError;
            }

            toast.success(`Orçamento duplicado! Criado o #${newQuote.quote_number}.`);
            fetchQuotes();
        } catch (error: any) {
            console.error('Error duplicating quote:', error);
            toast.error('Erro ao duplicar orçamento: ' + (error.message || 'Erro desconhecido'));
        }
    };

    const shareViaWhatsApp = (quote: any) => {
        const phone = quote.customers?.phone || quote.guest_phone;
        const name = quote.customers?.name || quote.guest_name || 'Cliente';
        if (!phone) {
            toast.error('Cliente sem telefone cadastrado');
            return;
        }
        const link = buildQuoteLink(quote.signature_token);
        const message = buildQuoteMessage(name, quote.quote_number, link, quote.valid_until);
        openWhatsApp(phone, message);
        markAsSent(quote);
    };

    // Primeiro envio pelo app conta como "enviado": a partir daí o orçamento
    // entra no acompanhamento automático (só vale para rascunho/aberto).
    const markAsSent = async (quote: any) => {
        if (quote.enviado_em || !['rascunho', 'aberto'].includes(quote.status)) return;
        const { error } = await supabase
            .from('quotes')
            .update({ status: 'aberto', enviado_em: new Date().toISOString() })
            .eq('id', quote.id)
            .is('enviado_em', null);
        if (error) {
            console.error('Erro ao marcar orçamento como enviado:', error);
            return;
        }
        fetchQuotes();
    };

    const itemsSubtotal = items.reduce((sum, i) => sum + i.quantity * i.unit_price, 0);
    const servicesSubtotal = services.reduce((sum, l) => sum + l.quantity * l.price, 0);

    const searchedQuotes = quotes.filter(q =>
        String(q.quote_number).includes(searchTerm) ||
        matchesSearchFields([q.customers?.name, q.guest_name], searchTerm)
    );
    const filteredQuotes = statusFilter === 'todos' ? searchedQuotes : searchedQuotes.filter(q => q.status === statusFilter);
    const statusCount = (s: StatusFilter) => s === 'todos' ? searchedQuotes.length : searchedQuotes.filter(q => q.status === s).length;

    const isLocked = editingStatus?.status === 'convertido';
    const isOpenLike = (status?: string) => status === 'rascunho' || status === 'aberto' || status === 'em_negociacao';

    const quoteMenuItems = (q: any) => [
        ...(isOpenLike(q.status) ? [
            { label: 'Converter em OS', icon: <Wrench className="w-4 h-4" />, onClick: () => convertToOSFor(q) },
            { label: 'Converter em Pedido de Venda', icon: <ShoppingCart className="w-4 h-4" />, onClick: () => convertToSaleFor(q) },
            { label: 'Mudar status / marcar perdido', icon: <XCircle className="w-4 h-4" />, onClick: () => setStatusDrawerQuote(q) },
        ] : []),
        ...(q.status === 'perdido' ? [
            { label: 'Reabrir Orçamento', icon: <Undo2 className="w-4 h-4" />, onClick: () => setStatusDrawerQuote(q) },
        ] : []),
        { label: 'Exportar PDF', icon: <FileDown className="w-4 h-4" />, onClick: () => exportPDF(q.id) },
        { label: 'Enviar por WhatsApp', icon: <MessageCircle className="w-4 h-4" />, onClick: () => shareViaWhatsApp(q) },
        { label: 'Atualizar', icon: <Edit2 className="w-4 h-4" />, onClick: () => handleEdit(q) },
        { label: 'Duplicar', icon: <Copy className="w-4 h-4" />, onClick: () => duplicateQuoteFor(q) },
        { label: 'Excluir', icon: <Trash2 className="w-4 h-4" />, onClick: () => handleDelete(q.id, q.quote_number), variant: 'danger' as const },
    ];

    return (
        <div className="space-y-6">
            <div className={`flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${!isFormOpen ? 'sticky top-0 z-30 bg-white/95 backdrop-blur-sm py-3 border-b border-gray-100 -mx-2 px-2 sm:-mx-0 sm:px-0' : ''}`}>
                <div>
                    <h2 className="text-2xl font-bold text-dark">Orçamentos</h2>
                    <p className="text-gray-500">Monte um orçamento antes de virar OS ou Pedido de Venda</p>
                </div>
                <Button onClick={() => { if (isFormOpen) handleCancel(); else setIsFormOpen(true); }}>
                    {isFormOpen ? 'Cancelar' : <><Plus className="w-4 h-4 mr-2" /> Novo Orçamento</>}
                </Button>
            </div>

            {isFormOpen && (
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4 sm:space-y-6">
                    <div className="sticky top-0 z-30 flex items-center justify-between gap-3 bg-white/95 backdrop-blur-sm py-3 border-b border-gray-100 -mx-2 px-2 sm:-mx-0 sm:px-0">
                        <h3 className="font-semibold text-base sm:text-lg text-dark">
                            {editingId ? `Editando Orçamento #${quotes.find(q => q.id === editingId)?.quote_number ?? ''}` : 'Novo Orçamento'}
                        </h3>
                        <div className="flex items-center gap-2">
                            <Button type="button" variant="outline" size="sm" onClick={handleCancel}>Cancelar</Button>
                            {!isLocked && (
                                <Button type="submit" size="sm" disabled={isSubmitting} className="touch-manipulation">
                                    <Save className="w-4 h-4 mr-2" />
                                    {isSubmitting ? 'Salvando...' : editingId ? 'Salvar Alterações' : 'Registrar'}
                                </Button>
                            )}
                        </div>
                    </div>

                    <Card>
                        <h3 className="font-semibold text-base sm:text-lg mb-4">Dados do Orçamento</h3>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div className="space-y-1">
                                <div className="flex items-center justify-between gap-2">
                                    <label className="text-sm font-medium text-gray-600">Cliente</label>
                                    {!isLocked && (
                                        <button
                                            type="button"
                                            onClick={toggleGuestMode}
                                            className="text-xs text-primary-cyan hover:underline flex items-center gap-1"
                                        >
                                            <UserPlus className="w-3.5 h-3.5" />
                                            {isGuestMode ? 'Selecionar cliente cadastrado' : 'Orçamento rápido (sem cadastro)'}
                                        </button>
                                    )}
                                </div>

                                {isGuestMode ? (
                                    <div className="space-y-1">
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                            <Input
                                                placeholder="Nome do cliente"
                                                {...register('guestName')}
                                                error={errors.guestName?.message}
                                                disabled={isLocked}
                                            />
                                            <Input placeholder="Telefone (opcional)" {...register('guestPhone')} disabled={isLocked} />
                                        </div>
                                        <p className="text-xs text-gray-500">
                                            Nada é gravado em Clientes agora. O cadastro só é criado quando este orçamento virar OS ou Pedido de Venda.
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
                                                disabled={isLocked}
                                                options={customers.map(c => ({ value: c.id, label: c.name }))}
                                            />
                                        )}
                                    />
                                )}
                            </div>

                            <Input label="Equipamento (opcional)" {...register('equipment')} disabled={isLocked} placeholder="Ex: Notebook Dell Inspiron" />

                            <Input label="Data do Orçamento" type="date" {...register('quoteDate')} error={errors.quoteDate?.message} disabled={isLocked} />
                            <Input label="Válido até (opcional)" type="date" {...register('validUntil')} disabled={isLocked} />

                            <div className="sm:col-span-2">
                                <label className="text-sm font-medium text-gray-600 mb-1 block">Observações (opcional)</label>
                                <textarea
                                    {...register('notes')}
                                    disabled={isLocked}
                                    className="w-full px-4 py-2 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-primary-green/50 bg-white min-h-[80px] text-sm sm:text-base disabled:opacity-60 disabled:cursor-not-allowed disabled:bg-gray-50"
                                    placeholder="Descrição do problema, condições do orçamento..."
                                />
                            </div>
                        </div>
                    </Card>

                    <QuoteServicesSection
                        quoteId={editingId || undefined}
                        lines={services}
                        onChange={setServices}
                        disabled={isLocked}
                        approvedAt={editingStatus?.approved_at}
                        onApprovalReset={() => setEditingStatus(prev => prev ? { ...prev, approved_at: null } : prev)}
                    />
                    <QuoteItemsSection
                        quoteId={editingId || undefined}
                        items={items}
                        onChange={setItems}
                        disabled={isLocked}
                        approvedAt={editingStatus?.approved_at}
                        onApprovalReset={() => setEditingStatus(prev => prev ? { ...prev, approved_at: null } : prev)}
                    />

                    <Card>
                        <h3 className="font-semibold text-base sm:text-lg mb-4">Totais</h3>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                            <div className="space-y-1">
                                <label className="text-sm font-medium text-gray-600">Tipo de Desconto</label>
                                <select
                                    {...register('discountType')}
                                    disabled={isLocked}
                                    className="w-full px-4 py-2 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-primary-green/50 bg-white text-sm sm:text-base disabled:opacity-60 disabled:cursor-not-allowed disabled:bg-gray-50"
                                >
                                    <option value="fixed">Valor Fixo (R$)</option>
                                    <option value="percent">Percentual (%)</option>
                                </select>
                            </div>
                            <Input label="Desconto" type="number" step="0.01" {...register('discountValue')} error={errors.discountValue?.message} disabled={isLocked} />
                            <Input label="Outras Despesas (R$)" type="number" step="0.01" {...register('otherCosts')} error={errors.otherCosts?.message} disabled={isLocked} />
                        </div>
                        <div className="flex justify-between pt-4 mt-4 border-t border-gray-100 text-sm text-gray-600">
                            <span>Total dos serviços</span>
                            <span>{formatCurrency(servicesSubtotal)}</span>
                        </div>
                        <div className="flex justify-between pt-1 text-sm text-gray-600">
                            <span>Total dos produtos</span>
                            <span>{formatCurrency(itemsSubtotal)}</span>
                        </div>
                    </Card>

                    {editingId && (
                        <Card>
                            <h3 className="font-semibold text-base sm:text-lg mb-1">Ações do Orçamento</h3>
                            <p className="text-xs text-gray-500 mb-4">
                                {isLocked
                                    ? `Este orçamento já foi convertido em ${editingStatus?.converted_to === 'os' ? 'uma OS' : 'um Pedido de Venda'} e não pode mais ser editado.`
                                    : 'Converta em OS ou Pedido de Venda quando o cliente aprovar, ou mude o status (em negociação, perdido).'}
                            </p>
                            {editingStatus?.approved_at ? (
                                <div className="flex items-center gap-2 text-sm text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl p-3 mb-4">
                                    <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
                                    Aprovado pelo cliente em {new Date(editingStatus.approved_at).toLocaleString('pt-BR')}
                                </div>
                            ) : (
                                <div className="flex items-center gap-2 text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-xl p-3 mb-4">
                                    <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                                    Ainda não aprovado pelo cliente. Envie o link por WhatsApp para que ele revise e aprove.
                                </div>
                            )}
                            <div className="flex flex-wrap gap-3">
                                {!isLocked && isOpenLike(editingStatus?.status) && (
                                    <>
                                        <Button type="button" variant="primary" disabled={isActionLoading} onClick={convertToOS}>
                                            <Wrench className="w-4 h-4 mr-2" /> Converter em OS
                                        </Button>
                                        <Button type="button" variant="primary" disabled={isActionLoading} onClick={convertToSale}>
                                            <ShoppingCart className="w-4 h-4 mr-2" /> Converter em Pedido de Venda
                                        </Button>
                                        <Button type="button" variant="outline" disabled={isActionLoading} onClick={openStatusDrawer}>
                                            <XCircle className="w-4 h-4 mr-2" /> Mudar status / marcar perdido
                                        </Button>
                                    </>
                                )}
                                {!isLocked && editingStatus?.status === 'perdido' && (
                                    <Button type="button" variant="outline" onClick={openStatusDrawer}>
                                        <Undo2 className="w-4 h-4 mr-2" /> Reabrir Orçamento
                                    </Button>
                                )}
                            </div>
                        </Card>
                    )}

                    {!isLocked && (
                        <div className="flex justify-end gap-3">
                            <Button type="button" variant="outline" onClick={handleCancel}>Cancelar</Button>
                            <Button type="submit" disabled={isSubmitting}>
                                <Save className="w-4 h-4 mr-2" />
                                {isSubmitting ? 'Salvando...' : editingId ? 'Salvar Alterações' : 'Registrar Orçamento'}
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
                        placeholder="Buscar por cliente ou número do orçamento..."
                        className="bg-transparent border-none focus:outline-none w-full text-sm"
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                    />
                </div>
                <div className="px-4 pt-3 flex gap-2 overflow-x-auto">
                    {STATUS_FILTERS.map(s => (
                        <button
                            key={s}
                            type="button"
                            onClick={() => setStatusFilter(s)}
                            className={`px-3 py-1 rounded-full text-xs font-medium whitespace-nowrap border ${statusFilter === s ? 'bg-primary-cyan text-white border-primary-cyan' : 'bg-white text-gray-600 border-gray-200 hover:border-primary-cyan/50'}`}
                        >
                            {s === 'todos' ? 'Todos' : QUOTE_STATUS_CONFIG[s].label} ({statusCount(s)})
                        </button>
                    ))}
                </div>

                <div className="p-4 space-y-3">
                    {filteredQuotes.length === 0 ? (
                        <p className="text-center text-gray-500 py-8">Nenhum orçamento registrado ainda</p>
                    ) : (
                        filteredQuotes.map(quote => (
                            <div
                                key={quote.id}
                                onClick={() => handleEdit(quote)}
                                title="Clique para atualizar o orçamento"
                                className="flex flex-col sm:flex-row sm:items-center justify-between p-4 border border-gray-200 rounded-xl hover:shadow-md hover:border-primary-cyan/40 transition-all cursor-pointer"
                            >
                                <div className="flex items-start gap-4 flex-1 mb-3 sm:mb-0">
                                    <div className="w-12 h-12 rounded-full bg-primary-cyan/10 flex items-center justify-center flex-shrink-0">
                                        <Calculator className="w-6 h-6 text-primary-cyan" />
                                    </div>

                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-2 mb-2 flex-wrap">
                                            <span className="font-bold text-primary-cyan text-lg">Orçamento #{quote.quote_number}</span>
                                            <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${QUOTE_STATUS_CONFIG[quote.status]?.color || 'bg-gray-100 text-gray-600'}`}>
                                                {QUOTE_STATUS_CONFIG[quote.status]?.label || quote.status}
                                            </span>
                                            {quote.approved_at && (
                                                <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-100 text-emerald-700">
                                                    Aprovado pelo cliente
                                                </span>
                                            )}
                                            {!quote.customer_id && quote.guest_name && (
                                                <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-700">
                                                    Sem cadastro
                                                </span>
                                            )}
                                        </div>

                                        <div className="flex items-center gap-2 mb-1">
                                            <User className="w-4 h-4 text-primary-cyan" />
                                            <span className="font-semibold text-dark text-base">{quote.customers?.name || quote.guest_name || 'N/A'}</span>
                                        </div>

                                        <p className="text-sm text-gray-600 mb-1">
                                            {quote.itemCount} produto(s) · {quote.serviceCount} serviço(s) · {formatCurrency(quote.total)}
                                        </p>

                                        <div className="flex items-center gap-2 text-xs text-gray-500 flex-wrap">
                                            <Calendar className="w-3 h-3" />
                                            {new Date(quote.quote_date + 'T00:00:00').toLocaleDateString('pt-BR')}
                                            {quote.enviado_em && isOpenLike(quote.status) && (
                                                <span>· enviado há {daysSince(quote.enviado_em)} dia(s){quote.acompanhamentos_enviados > 0 ? ` · ${quote.acompanhamentos_enviados} acompanhamento(s)` : ''}</span>
                                            )}
                                            {quote.data_retomar && isOpenLike(quote.status) && (
                                                <span className="text-amber-700">· retomar em {new Date(quote.data_retomar + 'T00:00:00').toLocaleDateString('pt-BR')}</span>
                                            )}
                                            {quote.status === 'perdido' && quote.motivo_perda && (
                                                <span className="text-red-600">· {LOST_REASONS[quote.motivo_perda] || quote.motivo_perda}{quote.motivo_detalhe ? `: ${quote.motivo_detalhe}` : ''}</span>
                                            )}
                                            {quote.canal === 'telegram' && <span>· criado pelo Telegram</span>}
                                        </div>
                                    </div>
                                </div>

                                <div className="flex items-center justify-center gap-2 flex-wrap" onClick={(e) => e.stopPropagation()}>
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() => shareViaWhatsApp(quote)}
                                        className="touch-manipulation min-w-[40px] text-green-600 border-green-200 hover:bg-green-50"
                                        title="Enviar por WhatsApp"
                                    >
                                        <MessageCircle className="w-4 h-4" />
                                    </Button>

                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() => exportPDF(quote.id)}
                                        className="touch-manipulation min-w-[40px]"
                                        title="Exportar PDF"
                                    >
                                        <FileDown className="w-4 h-4" />
                                    </Button>

                                    <DropdownMenu items={quoteMenuItems(quote)} />
                                </div>
                            </div>
                        ))
                    )}
                </div>
            </Card>

            <QuoteStatusDrawer quote={statusDrawerQuote} onClose={() => setStatusDrawerQuote(null)} onSaved={onStatusSaved} />
        </div>
    );
}
