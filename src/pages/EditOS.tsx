import { useState, useEffect } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import toast from 'react-hot-toast';
import { Save, ArrowLeft, Lock, UserPlus, Copy, FileText, Package, ShieldAlert } from 'lucide-react';
import { fetchWarrantyOrigin, fetchWarrantyReturns, openWarrantyReturn, formatDateBR, type WarrantyOrigin, type WarrantyReturnRef } from '../lib/warrantyReturn';
import { EmitNfseDrawer } from '../components/EmitNfseDrawer';
import { EmitNfeDrawer } from '../components/EmitNfeDrawer';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Card } from '../components/ui/Card';
import { SearchableSelect } from '../components/ui/SearchableSelect';
import { WarrantyBadge } from '../components/WarrantyBadge';
import { DaysInShopBadge } from '../components/DaysInShopBadge';
import { ServiceOrderNotes } from '../components/ServiceOrderNotes';
import { ImageUpload } from '../components/ImageUpload';
import { ImageViewer } from '../components/ImageViewer';

import ChecklistSection, { type ChecklistItem } from '../components/ChecklistSection';
import AccessoriesSection, { type AccessoriesData } from '../components/AccessoriesSection';
import ServiceOrderItemsSection, { type OrderItem } from '../components/ServiceOrderItemsSection';
import ServiceOrderServicesSection, { type OrderServiceLine } from '../components/ServiceOrderServicesSection';
import OrderBudgetSummary from '../components/OrderBudgetSummary';
import { supabase } from '../lib/supabase';
import { buscarTodos } from '../lib/buscarTodos';
import { useAuth } from '../contexts/AuthContext';
import { STATUS_STEPS, STATUS_CONFIG, getStatusConfig, canEmitNfse } from '../lib/orderStatus';
import type { DiscountType } from '../lib/orderFinance';
import { toDateStr } from '../lib/fixedCosts';
import { EQUIPMENT_TYPES } from './NewOS';

const osSchema = z.object({
    osNumber: z.string().optional(), // Allow editing OS number
    customerId: z.string().optional(),
    guestName: z.string().optional(),
    guestPhone: z.string().optional(),
    technicianId: z.string().min(1, 'Selecione um técnico'),
    equipmentType: z.string().optional(),
    brand: z.string().optional(),
    equipment: z.string().min(2, 'Modelo obrigatório'),
    serialNumber: z.string().optional(),
    problemDescription: z.string().min(10, 'Descreva o problema detalhadamente'),
    status: z.string(),
    technicianObservation: z.string().optional(),
    problemResolution: z.string().optional(),
    internalNotes: z.string().optional(),
    entryDate: z.string().min(1, 'Informe a data de entrada'),
    estimatedCompletionDate: z.string().optional(),
    completedDate: z.string().optional(),
    billingDate: z.string().optional(),
    warrantyDays: z.coerce.number().int('Deve ser um número inteiro').min(0, 'Valor inválido').optional(),
    warrantyNotes: z.string().optional(),
}).superRefine((data, ctx) => {
    if (!data.customerId && !data.guestName?.trim()) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Selecione um cliente cadastrado', path: ['customerId'] });
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Informe o nome do cliente', path: ['guestName'] });
    }
});

type OSFormInput = z.input<typeof osSchema>;
type OSForm = z.output<typeof osSchema>;

// Checklist items (same as NewOS)
const PHYSICAL_CONDITION_ITEMS = [
    'Tampa superior', 'Moldura da tela', 'Tela', 'Teclado', 'Touchpad', 'Dobradiças',
    'Carcaça inferior', 'Parafusos faltando', 'Portas USB', 'Porta HDMI / VGA', 'Porta de áudio (P2)',
];

const OPERATING_CONDITION_ITEMS = [
    'Liga normalmente', 'Bateria carrega', 'Bateria segura carga', 'Bateria estufada',
    'Desempenho lento/travando', 'Wi-Fi funciona', 'Bluetooth funciona', 'Som', 'Webcam',
];

const TECHNICAL_TESTS_ITEMS = [
    'Fonte funcionando', 'Tensão correta', 'RAM', 'SSD/HD (SMART)', 'Temperatura normal BIOS', 'Cooler funcionando',
];

export default function EditOS() {
    const { tenantId } = useAuth();
    const { id } = useParams<{ id: string }>();
    const navigate = useNavigate();
    const location = useLocation();
    // Volta para a tela de onde a OS foi aberta (lista, cliente, orçamento...).
    // Se a OS foi aberta direto pelo link (sem tela anterior no app), vai ao dashboard.
    const goBack = () => (location.key !== 'default' ? navigate(-1) : navigate('/'));
    const [loading, setLoading] = useState(true);

    // State for checklists and accessories
    const [physicalCondition, setPhysicalCondition] = useState<ChecklistItem[]>([]);
    const [operatingCondition, setOperatingCondition] = useState<ChecklistItem[]>([]);
    const [technicalTests, setTechnicalTests] = useState<ChecklistItem[]>([]);
    const [accessories, setAccessories] = useState<AccessoriesData>({
        fonte: false, cabo: false, mochila: false, outro: '',
    });

    const [customers, setCustomers] = useState<any[]>([]);
    const [technicians, setTechnicians] = useState<any[]>([]);
    const [newImages, setNewImages] = useState<File[]>([]);
    const [existingPhotos, setExistingPhotos] = useState<{ url: string; date?: string }[]>([]);
    const [items, setItems] = useState<OrderItem[]>([]);
    const [serviceLines, setServiceLines] = useState<OrderServiceLine[]>([]);
    const [discountType, setDiscountType] = useState<DiscountType>('fixed');
    const [discountValue, setDiscountValue] = useState(0);
    const [freight, setFreight] = useState(0);
    const [urgencyFee, setUrgencyFee] = useState(0);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [isGuestMode, setIsGuestMode] = useState(false);
    const [originalStatus, setOriginalStatus] = useState<string>('');
    const [budgetApprovedAt, setBudgetApprovedAt] = useState<string | null>(null);
    const [isMarkingApproved, setIsMarkingApproved] = useState(false);
    const [isDuplicating, setIsDuplicating] = useState(false);
    const [isOpeningWarranty, setIsOpeningWarranty] = useState(false);
    // Esta OS é retorno em garantia de outra (origem) / outras OS são retorno desta.
    const [warrantyOrigin, setWarrantyOrigin] = useState<WarrantyOrigin | null>(null);
    const [warrantyReturns, setWarrantyReturns] = useState<WarrantyReturnRef[]>([]);
    const [showNfse, setShowNfse] = useState(false);
    const [showNfe, setShowNfe] = useState(false);
    // Snapshot of the financials as loaded, so onSubmit can tell whether the
    // approved budget actually changed (vs. just re-saving the same numbers).
    const [originalFinancials, setOriginalFinancials] = useState({ discountType: 'fixed' as DiscountType, discountValue: 0, freight: 0, urgencyFee: 0 });

    // const sigPadRef = useRef<SignaturePadRef>(null);
    const { register, handleSubmit, control, formState: { errors }, setValue, watch } = useForm<OSFormInput, any, OSForm>({
        resolver: zodResolver(osSchema),
    });

    const watchedCompletedDate = watch('completedDate');
    const watchedWarrantyDays = watch('warrantyDays') as number | undefined;
    const watchedStatus = watch('status');
    const watchedEntryDate = watch('entryDate');
    // Once an OS is finished (pronto/entregue), everything except the status field itself
    // becomes read-only, to avoid accidental edits to a job that's already done. Changing
    // the status back is the only way to unlock it again.
    const isLocked = watchedStatus === 'pronto' || watchedStatus === 'entregue';

    useEffect(() => {
        if (tenantId) fetchData();
    }, [id, tenantId]);

    const fetchData = async () => {
        if (!tenantId) return;

        try {
            // Fetch Customers and Technicians
            const customersData = await buscarTodos((de, ate) => supabase.from('customers').select('*').eq('user_id', tenantId).order('name').order('id').range(de, ate)).catch((erro) => { console.error('Erro ao carregar clientes:', erro); return null; });
            const { data: techniciansData } = await supabase.from('technicians').select('*').eq('user_id', tenantId).order('name');

            if (customersData) setCustomers(customersData);
            if (techniciansData) setTechnicians(techniciansData);

            // Fetch OS Data
            const { data: os, error } = await supabase
                .from('service_orders')
                .select('*')
                .eq('id', id)
                .eq('user_id', tenantId)
                .single();

            if (error) throw error;

            // Populate Form
            setValue('osNumber', os.os_number.toString());
            setIsGuestMode(!os.customer_id);
            setValue('customerId', os.customer_id || '');
            setValue('guestName', os.guest_name || '');
            setValue('guestPhone', os.guest_phone || '');
            setValue('technicianId', os.technician_id);
            setValue('equipmentType', os.equipment_type || '');
            setValue('brand', os.brand || '');
            setValue('equipment', os.equipment);
            setValue('serialNumber', os.serial_number || '');
            setValue('problemDescription', os.problem_description);
            setValue('status', os.status);
            setValue('technicianObservation', os.technician_observation || '');
            setValue('problemResolution', os.problem_resolution || '');
            setValue('internalNotes', os.internal_notes || '');
            setValue('entryDate', os.entry_date || '');
            setValue('estimatedCompletionDate', os.estimated_completion_date || '');
            setValue('completedDate', os.completed_date || '');
            setValue('billingDate', os.billing_date || '');
            setValue('warrantyDays', os.warranty_days ?? undefined);
            setValue('warrantyNotes', os.warranty_notes || '');
            setOriginalStatus(os.status);
            setDiscountType((os.discount_type as DiscountType) || 'fixed');
            setDiscountValue(os.discount_value || 0);
            setFreight(os.freight || 0);
            setUrgencyFee(os.urgency_fee || 0);
            setBudgetApprovedAt(os.budget_approved_at);
            setOriginalFinancials({
                discountType: (os.discount_type as DiscountType) || 'fixed',
                discountValue: os.discount_value || 0,
                freight: os.freight || 0,
                urgencyFee: os.urgency_fee || 0,
            });

            // Fetch parts/products used on this OS
            const { data: orderItems } = await supabase
                .from('service_order_items')
                .select('*')
                .eq('service_order_id', id);
            setItems((orderItems || []).map(i => ({
                id: i.id,
                product_id: i.product_id,
                product_name: i.product_name,
                quantity: i.quantity,
                unit_price: i.unit_price,
                warranty_days: i.warranty_days,
            })));

            // Fetch services performed on this OS
            const { data: orderServices } = await supabase
                .from('service_order_services')
                .select('*')
                .eq('service_order_id', id);
            setServiceLines((orderServices || []).map(s => ({
                id: s.id,
                service_id: s.service_id,
                service_name: s.service_name,
                description: s.description || '',
                quantity: s.quantity,
                price: s.price,
            })));

            // Populate Checklists (handle if null/empty by using defaults)
            setPhysicalCondition(os.physical_condition || PHYSICAL_CONDITION_ITEMS.map(label => ({ label, status: 'na', observation: '' })));
            setOperatingCondition(os.operating_condition || OPERATING_CONDITION_ITEMS.map(label => ({ label, status: 'na', observation: '' })));
            setTechnicalTests(os.technical_tests || TECHNICAL_TESTS_ITEMS.map(label => ({ label, status: 'na', observation: '' })));
            setAccessories(os.accessories_received || { fonte: false, cabo: false, mochila: false, outro: '' });

            // Populate Photos
            setExistingPhotos(os.photos || []);

            // Retorno em garantia: de onde esta OS veio e/ou quais retornos ela teve.
            setWarrantyOrigin(os.warranty_of_order_id ? await fetchWarrantyOrigin(tenantId, os.warranty_of_order_id) : null);
            setWarrantyReturns(await fetchWarrantyReturns(os.id));

        } catch (error) {
            console.error('Error fetching data:', error);
            alert('Erro ao carregar dados da OS.');
            navigate('/');
        } finally {
            setLoading(false);
        }
    };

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

    const uploadFile = async (file: File) => {
        const fileExt = file.name.split('.').pop();
        const fileName = `${Math.random()}.${fileExt}`;
        const filePath = `${fileName}`;

        const { error: uploadError } = await supabase.storage
            .from('os-images')
            .upload(filePath, file);

        if (uploadError) throw uploadError;

        const { data } = supabase.storage.from('os-images').getPublicUrl(filePath);
        return data.publicUrl;
    };

    const onSubmit = async (data: OSForm) => {
        if (!tenantId) {
            alert('Erro: Usuário não autenticado');
            return;
        }

        try {
            setIsSubmitting(true);

            // Upload New Images
            const newImageUrls = await Promise.all(newImages.map(uploadFile));
            const uploadDate = new Date().toISOString();
            const allPhotos = [...existingPhotos, ...newImageUrls.map(url => ({ url, date: uploadDate }))];

            // If the client already approved this budget and the shop just changed
            // discount/freight/urgency fee, that approval is now stale for the new
            // total. A DB trigger (trg_reset_approval_on_os_financials) actually
            // clears budget_approved_at and sends the status back to "Aguardando
            // Aprovação" as part of this same update — this is just for the toast.
            const financialsChanged =
                discountType !== originalFinancials.discountType ||
                discountValue !== originalFinancials.discountValue ||
                freight !== originalFinancials.freight ||
                urgencyFee !== originalFinancials.urgencyFee;
            const shouldResetApproval = !!budgetApprovedAt && financialsChanged;

            // Update OS
            const { error } = await supabase
                .from('service_orders')
                .update({
                    os_number: parseInt(data.osNumber || '0'),
                    customer_id: data.customerId || null,
                    guest_name: data.customerId ? null : (data.guestName?.trim() || null),
                    guest_phone: data.customerId ? null : (data.guestPhone?.trim() || null),
                    technician_id: data.technicianId,
                    equipment_type: data.equipmentType,
                    brand: data.brand,
                    equipment: data.equipment,
                    serial_number: data.serialNumber,
                    problem_description: data.problemDescription,
                    physical_condition: physicalCondition,
                    operating_condition: operatingCondition,
                    technical_tests: technicalTests,
                    accessories_received: accessories,
                    technician_observation: data.technicianObservation,
                    problem_resolution: data.problemResolution,
                    internal_notes: data.internalNotes,
                    photos: allPhotos,
                    status: data.status,
                    entry_date: data.entryDate,
                    estimated_completion_date: data.estimatedCompletionDate || null,
                    completed_date: data.completedDate || null,
                    billing_date: data.billingDate || null,
                    warranty_days: data.warrantyDays ?? null,
                    warranty_notes: data.warrantyNotes || null,
                    discount_type: discountType,
                    discount_value: discountValue,
                    freight: freight,
                    urgency_fee: urgencyFee,
                })
                .eq('id', id)
                .eq('user_id', tenantId);

            if (error) throw error;

            if (shouldResetApproval) {
                toast('Orçamento alterado — o cliente vai precisar aprovar novamente.', { icon: '⚠️' });
            }

            // Log the transition on the timeline the client sees, only when it actually changed
            if (data.status !== originalStatus) {
                await supabase.from('status_history').insert([{ service_order_id: id, status: data.status }]);
            }

            alert('Ordem de Serviço atualizada com sucesso!');
            goBack();

        } catch (error: any) {
            console.error('Error updating OS:', error);
            alert('Erro ao atualizar OS: ' + error.message);
        } finally {
            setIsSubmitting(false);
        }
    };

    // Adding/removing a part or service line invalidates approval via a DB trigger
    // (trg_reset_approval_items/services) as a side effect of that insert/delete —
    // this just re-reads the result so the form reflects it (status included).
    const resyncApproval = async () => {
        if (!id) return;
        const { data: refreshed } = await supabase.from('service_orders').select('status, budget_approved_at').eq('id', id).single();
        if (refreshed) {
            setBudgetApprovedAt(refreshed.budget_approved_at);
            setValue('status', refreshed.status);
            setOriginalStatus(refreshed.status);
        }
    };

    // Records approval the client gave outside the digital flow (phone call, in
    // person) instead of via the public link's "Aprovar" button. A DB trigger
    // (trg_advance_status_on_budget_approval) is what actually jumps the status
    // straight to Em Reparo when it's still parked in a "waiting" status — this
    // just sets the approval timestamp and re-reads the result.
    // Mesma lógica de "Duplicar" que já existe no menu "⋮" do Dashboard —
    // copiada aqui pra ter um botão visível direto na tela de edição, já que
    // é comum o técnico querer duplicar exatamente a OS que está olhando.
    // Não copia os itens/serviços (peças usadas) nem a data de entrada/
    // faturamento/aprovação/pagamento do original — a duplicata nasce como
    // uma OS nova de verdade, não uma continuação da antiga.
    const duplicateOS = async () => {
        if (!tenantId || !id) return;
        if (!confirm('Tem certeza que deseja duplicar esta OS?')) return;

        setIsDuplicating(true);
        try {
            const { data: originalOS, error: fetchError } = await supabase
                .from('service_orders')
                .select('*')
                .eq('id', id)
                .eq('user_id', tenantId)
                .single();
            if (fetchError) throw fetchError;

            const {
                id: _id,
                created_at,
                os_number,
                signature_token,
                client_signed_at,
                client_signature_url,
                is_pinned,
                pinned_at,
                updated_at,
                user_id,
                payment_status,
                paid_at,
                budget_approved_at,
                completed_date,
                billing_date,
                entry_date,
                problem_resolution,
                ...osData
            } = originalOS;
            // Duplicata é OS comum, não retorno em garantia.
            if (osData.warranty_of_order_id) {
                osData.warranty_days = null;
                osData.warranty_notes = null;
            }
            delete osData.warranty_of_order_id;

            const { data: newOS, error: insertError } = await supabase
                .from('service_orders')
                .insert([{
                    ...osData,
                    user_id: tenantId,
                    status: 'recebido',
                    payment_status: 'nao_pago',
                    entry_date: toDateStr(new Date()),
                    physical_condition: osData.physical_condition || [],
                    operating_condition: osData.operating_condition || [],
                    technical_tests: osData.technical_tests || [],
                    photos: osData.photos || [],
                }])
                .select('id, os_number')
                .single();
            if (insertError) throw insertError;

            toast.success(`OS duplicada! Abrindo a nova OS #${newOS.os_number}...`);
            navigate(`/editar-os/${newOS.id}`, { replace: true });
        } catch (error: any) {
            console.error('Error duplicating OS:', error);
            toast.error('Erro ao duplicar OS: ' + (error.message || 'Erro desconhecido'));
        } finally {
            setIsDuplicating(false);
        }
    };

    const startWarrantyReturn = async () => {
        if (!tenantId || !id) return;
        setIsOpeningWarranty(true);
        try {
            const newOS = await openWarrantyReturn(tenantId, id);
            if (!newOS) return;
            toast.success(`Retorno em garantia aberto! Abrindo a OS #${newOS.os_number}...`);
            navigate(`/editar-os/${newOS.id}`, { replace: true });
        } catch (error: any) {
            console.error('Error opening warranty return:', error);
            toast.error('Erro ao abrir retorno em garantia: ' + (error.message || 'Erro desconhecido'));
        } finally {
            setIsOpeningWarranty(false);
        }
    };

    const markApproved = async () => {
        if (!id) return;
        if (!confirm('Confirma que o cliente aprovou o orçamento? Se a OS ainda estiver aguardando aprovação, ela vai avançar para "Em Reparo".')) return;

        setIsMarkingApproved(true);
        try {
            const { error } = await supabase.from('service_orders').update({ budget_approved_at: new Date().toISOString() }).eq('id', id);
            if (error) throw error;

            const { data: refreshed } = await supabase.from('service_orders').select('status, budget_approved_at').eq('id', id).single();
            if (refreshed) {
                setBudgetApprovedAt(refreshed.budget_approved_at);
                setValue('status', refreshed.status);
                setOriginalStatus(refreshed.status);
            }
            toast.success('Orçamento aprovado!');
        } catch (error: any) {
            toast.error('Erro ao marcar aprovação: ' + error.message);
        } finally {
            setIsMarkingApproved(false);
        }
    };

    if (loading) return <div className="flex justify-center p-8">Carregando...</div>;

    return (
        <div className="space-y-4 sm:space-y-6 pb-20">
            <form onSubmit={handleSubmit(onSubmit)} className="space-y-4 sm:space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-center gap-4">
                        <Button variant="outline" type="button" onClick={goBack}>
                            <ArrowLeft className="w-4 h-4 mr-2" />
                            Voltar
                        </Button>
                        <div>
                            <div className="flex items-center gap-2 flex-wrap">
                                <h2 className="text-xl sm:text-2xl font-bold text-dark">Editar Ordem de Serviço</h2>
                                {warrantyOrigin ? (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-violet-100 text-violet-700">
                                        <ShieldAlert className="w-3 h-3" /> Garantia da OS #{warrantyOrigin.os_number}
                                    </span>
                                ) : (
                                    <WarrantyBadge completedDate={watchedCompletedDate} warrantyDays={watchedWarrantyDays} />
                                )}
                                <DaysInShopBadge entryDate={watchedEntryDate} status={watchedStatus} />
                            </div>
                            <p className="text-sm text-gray-500">Edite todas as informações da OS</p>
                        </div>
                    </div>
                    <div className="flex items-center gap-2">
                        <Button
                            variant="outline"
                            type="button"
                            onClick={() => setShowNfse(true)}
                            disabled={!canEmitNfse(originalStatus)}
                            title={canEmitNfse(originalStatus) ? 'Emitir NFS-e' : 'Só é possível emitir NFS-e com a OS em "Pronto para Retirada" ou "Entregue" (salve o status antes)'}
                        >
                            <FileText className="w-4 h-4 mr-2" />
                            NFS-e
                        </Button>
                        <Button
                            variant="outline"
                            type="button"
                            onClick={() => setShowNfe(true)}
                            disabled={!canEmitNfse(originalStatus)}
                            title={canEmitNfse(originalStatus) ? 'Emitir NF-e dos produtos' : 'Só é possível emitir NF-e com a OS em "Pronto para Retirada" ou "Entregue" (salve o status antes)'}
                        >
                            <Package className="w-4 h-4 mr-2" />
                            NF-e
                        </Button>
                        {originalStatus === 'entregue' && (
                            <Button
                                variant="outline"
                                type="button"
                                onClick={startWarrantyReturn}
                                disabled={isOpeningWarranty}
                                title="O cliente voltou com o equipamento: abre uma OS nova de retorno em garantia ligada a esta"
                                className="text-violet-700 border-violet-200 hover:bg-violet-50"
                            >
                                <ShieldAlert className="w-4 h-4 mr-2" />
                                {isOpeningWarranty ? 'Abrindo...' : 'Retorno em garantia'}
                            </Button>
                        )}
                        <Button variant="outline" type="button" onClick={duplicateOS} disabled={isDuplicating}>
                            <Copy className="w-4 h-4 mr-2" />
                            {isDuplicating ? 'Duplicando...' : 'Duplicar'}
                        </Button>
                        <Button type="submit" size="lg" className="touch-manipulation" disabled={isSubmitting}>
                            <Save className="w-5 h-5 mr-2" />
                            {isSubmitting ? 'Salvando...' : 'Salvar'}
                        </Button>
                    </div>
                </div>

                {warrantyOrigin && (
                    <div className="flex items-start gap-2 p-3 rounded-xl bg-violet-50 border border-violet-200 text-violet-800 text-sm">
                        <ShieldAlert className="w-4 h-4 flex-shrink-0 mt-0.5" />
                        <div>
                            <strong>Retorno em garantia</strong> da{' '}
                            <button type="button" onClick={() => navigate(`/editar-os/${warrantyOrigin.id}`)} className="font-semibold underline">
                                OS #{warrantyOrigin.os_number}
                            </button>
                            .{' '}
                            {warrantyOrigin.info.status === 'dentro' && <>Garantia válida até {formatDateBR(warrantyOrigin.info.expiryDate)} ({warrantyOrigin.info.daysRemaining} dias restantes).</>}
                            {warrantyOrigin.info.status === 'fora' && <span className="text-red-700 font-semibold">Garantia vencida em {formatDateBR(warrantyOrigin.info.expiryDate)}.</span>}
                            {warrantyOrigin.info.status === 'sem_dados' && <>A OS original não tem prazo de garantia registrado.</>}
                            {' '}A garantia não reinicia com esta OS.
                        </div>
                    </div>
                )}

                {warrantyReturns.length > 0 && (
                    <div className="flex items-start gap-2 p-3 rounded-xl bg-violet-50 border border-violet-200 text-violet-800 text-sm">
                        <ShieldAlert className="w-4 h-4 flex-shrink-0 mt-0.5" />
                        <div>
                            Este equipamento retornou em garantia:{' '}
                            {warrantyReturns.map((r, i) => (
                                <span key={r.id}>
                                    {i > 0 && ', '}
                                    <button type="button" onClick={() => navigate(`/editar-os/${r.id}`)} className="font-semibold underline">
                                        OS #{r.os_number}
                                    </button>
                                    {' '}({getStatusConfig(r.status).shortLabel})
                                </span>
                            ))}
                        </div>
                    </div>
                )}

                {isLocked && (
                    <div className="flex items-center gap-2 p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-sm">
                        <Lock className="w-4 h-4 flex-shrink-0" />
                        OS finalizada ({getStatusConfig(watchedStatus).label}) — edição bloqueada para evitar mudanças acidentais. Para editar novamente, altere o status abaixo.
                    </div>
                )}

                <div className="max-w-6xl mx-auto">
                    <div className="space-y-4 sm:space-y-6">
                        <Card>
                            <h3 className="font-semibold text-base sm:text-lg mb-4">Dados Principais</h3>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div className="space-y-1">
                                    <label className="text-sm font-medium text-gray-600">Número da OS</label>
                                    <Input type="number" disabled={isLocked} {...register('osNumber')} />
                                </div>

                                <div className="space-y-1">
                                    <label className="text-sm font-medium text-gray-600">Status</label>
                                    <select
                                        {...register('status')}
                                        className="w-full px-4 py-2 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-primary-green/50 bg-white text-sm sm:text-base"
                                    >
                                        {STATUS_STEPS.map(status => (
                                            <option key={status} value={status}>{STATUS_CONFIG[status].label}</option>
                                        ))}
                                        <option value="cancelado">{STATUS_CONFIG.cancelado.label}</option>
                                        <option value="devolucao">{STATUS_CONFIG.devolucao.label}</option>
                                    </select>
                                </div>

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
                                                {isGuestMode ? 'Selecionar cliente cadastrado' : 'OS rápida (sem cadastro)'}
                                            </button>
                                        )}
                                    </div>

                                    {isGuestMode ? (
                                        <div className="space-y-1">
                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                                <Input
                                                    placeholder="Nome do cliente"
                                                    disabled={isLocked}
                                                    {...register('guestName')}
                                                    error={errors.guestName?.message}
                                                />
                                                <Input placeholder="Telefone (opcional)" disabled={isLocked} {...register('guestPhone')} />
                                            </div>
                                            <p className="text-xs text-gray-500">
                                                Nada é gravado em Clientes. O link de acompanhamento desta OS não terá a trava de CPF/CNPJ, já que não há cliente cadastrado pra conferir.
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
                                                    placeholder="Buscar por nome, CPF/CNPJ..."
                                                    error={errors.customerId?.message}
                                                    disabled={isLocked}
                                                    options={customers.map(c => ({
                                                        value: c.id,
                                                        label: c.name,
                                                        sublabel: c.cpf || c.cnpj || c.phone || undefined,
                                                    }))}
                                                />
                                            )}
                                        />
                                    )}
                                </div>

                                <div className="space-y-1">
                                    <label className="text-sm font-medium text-gray-600">Técnico Responsável</label>
                                    <select
                                        {...register('technicianId')}
                                        disabled={isLocked}
                                        className="w-full px-4 py-2 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-primary-green/50 bg-white text-sm sm:text-base disabled:opacity-60 disabled:cursor-not-allowed disabled:bg-gray-50"
                                    >
                                        <option value="">Selecione...</option>
                                        {technicians.map(t => (
                                            <option key={t.id} value={t.id}>{t.name}</option>
                                        ))}
                                    </select>
                                </div>

                                <Input label="Data de Entrada" type="date" disabled={isLocked} {...register('entryDate')} error={errors.entryDate?.message} />
                                <Input label="Previsão de Conclusão" type="date" disabled={isLocked} {...register('estimatedCompletionDate')} />
                                <Input label="Data de Finalização" type="date" disabled={isLocked} {...register('completedDate')} />
                                <div>
                                    <Input label="Data de Faturamento" type="date" {...register('billingDate')} />
                                    <p className="text-xs text-gray-400 mt-1">
                                        Em qual dia essa OS deve contar no Fluxo de Caixa. Deixe em branco para usar a Data de Finalização.
                                        {isLocked && ' Este campo continua editável mesmo com a OS finalizada.'}
                                    </p>
                                </div>
                            </div>
                        </Card>

                        <Card>
                            <h3 className="font-semibold text-base sm:text-lg mb-4">Informações do Equipamento</h3>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div className="space-y-1">
                                    <label className="text-sm font-medium text-gray-600">Tipo de Equipamento</label>
                                    <select
                                        {...register('equipmentType')}
                                        disabled={isLocked}
                                        className="w-full px-4 py-2 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-primary-green/50 bg-white text-sm sm:text-base disabled:opacity-60 disabled:cursor-not-allowed disabled:bg-gray-50"
                                    >
                                        <option value="">Selecione...</option>
                                        {EQUIPMENT_TYPES.map(t => (
                                            <option key={t} value={t}>{t}</option>
                                        ))}
                                    </select>
                                </div>
                                <Input label="Marca" disabled={isLocked} {...register('brand')} placeholder="Ex: Dell, Acer, Samsung..." />
                                <Input label="Modelo" disabled={isLocked} {...register('equipment')} error={errors.equipment?.message} placeholder="Ex: Inspiron 15 P66F" />
                                <Input label="Número de Série" disabled={isLocked} {...register('serialNumber')} />

                                <div className="sm:col-span-2">
                                    <label className="text-sm font-medium text-gray-600 mb-1 block">Descrição do Problema</label>
                                    <textarea
                                        {...register('problemDescription')}
                                        disabled={isLocked}
                                        className="w-full px-4 py-2 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-primary-green/50 bg-white min-h-[100px] text-sm sm:text-base disabled:opacity-60 disabled:cursor-not-allowed disabled:bg-gray-50"
                                    />
                                </div>
                            </div>
                        </Card>

                        <AccessoriesSection value={accessories} onChange={setAccessories} disabled={isLocked} />

                        <ChecklistSection
                            title="1. Estado Físico"
                            items={physicalCondition}
                            onUpdate={setPhysicalCondition}
                            disabled={isLocked}
                        />

                        <ChecklistSection
                            title="2. Condição de Funcionamento"
                            items={operatingCondition}
                            onUpdate={setOperatingCondition}
                            disabled={isLocked}
                        />

                        <ChecklistSection
                            title="3. Testes Técnicos Iniciais"
                            items={technicalTests}
                            onUpdate={setTechnicalTests}
                            disabled={isLocked}
                        />

                        <Card>
                            <h3 className="font-semibold text-base sm:text-lg mb-4 text-primary-green">Observação do Técnico</h3>
                            <p className="text-xs text-gray-500 mb-2">Anotações durante o diagnóstico/reparo — o que foi observado no equipamento.</p>
                            <textarea
                                {...register('technicianObservation')}
                                disabled={isLocked}
                                className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-primary-green/50 bg-white min-h-[120px] text-sm sm:text-base disabled:opacity-60 disabled:cursor-not-allowed disabled:bg-gray-50"
                            />
                        </Card>

                        {id && tenantId && (
                            <Card>
                                <h3 className="font-semibold text-base sm:text-lg mb-1 text-primary-green">Atualizações</h3>
                                <p className="text-xs text-gray-500 mb-4">Registre o andamento ao longo do tempo — cada atualização fica salva com data e hora, sem apagar as anteriores. Visível pro cliente no link de acompanhamento.</p>
                                <ServiceOrderNotes serviceOrderId={id} tenantId={tenantId} />
                            </Card>
                        )}

                        <Card>
                            <h3 className="font-semibold text-base sm:text-lg mb-4 text-primary-green">Resolução do Problema</h3>
                            <p className="text-xs text-gray-500 mb-2">O que foi feito para resolver — preencha antes de marcar como Pronto/Entregue, pois o campo trava junto com o resto da OS.</p>
                            <textarea
                                {...register('problemResolution')}
                                disabled={isLocked}
                                placeholder="Ex: Substituída fonte de alimentação, reaplicada pasta térmica e testado por 24h sem apresentar falhas."
                                className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-primary-green/50 bg-white min-h-[120px] text-sm sm:text-base disabled:opacity-60 disabled:cursor-not-allowed disabled:bg-gray-50"
                            />
                        </Card>

                        <Card className="bg-gray-50/70 border-gray-300">
                            <div className="flex items-center gap-2 mb-1">
                                <Lock className="w-4 h-4 text-gray-500" />
                                <h3 className="font-semibold text-base sm:text-lg text-gray-700">Observações Internas</h3>
                            </div>
                            <p className="text-xs text-gray-500 mb-2">Nunca aparece pro cliente — nem no link de acompanhamento, nem no PDF impresso/baixado. Fica restrito a quem está logado no sistema.</p>
                            <textarea
                                {...register('internalNotes')}
                                placeholder="Ex: cliente já reclamou desse mesmo defeito antes, atenção redobrada no diagnóstico."
                                className="w-full px-4 py-3 rounded-xl border border-gray-300 focus:outline-none focus:ring-2 focus:ring-gray-400/50 bg-white min-h-[100px] text-sm sm:text-base"
                            />
                        </Card>

                        <Card>
                            <div className="flex items-center gap-2 mb-4 flex-wrap">
                                <h3 className="font-semibold text-base sm:text-lg">Garantia</h3>
                                {!warrantyOrigin && <WarrantyBadge completedDate={watchedCompletedDate} warrantyDays={watchedWarrantyDays} />}
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <Input
                                    label="Dias de Garantia"
                                    type="number"
                                    disabled={isLocked}
                                    {...register('warrantyDays')}
                                    error={errors.warrantyDays?.message}
                                    placeholder="Ex: 90"
                                />
                                <div className="sm:col-span-2">
                                    <label className="text-sm font-medium text-gray-600 mb-1 block">Observação da Garantia</label>
                                    <textarea
                                        {...register('warrantyNotes')}
                                        disabled={isLocked}
                                        className="w-full px-4 py-2 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-primary-green/50 bg-white min-h-[80px] text-sm sm:text-base disabled:opacity-60 disabled:cursor-not-allowed disabled:bg-gray-50"
                                        placeholder="Ex: garantia cobre apenas a peça trocada, não cobre mau uso..."
                                    />
                                </div>
                            </div>
                            <p className="text-xs text-gray-400 mt-2">
                                {warrantyOrigin
                                    ? `Retorno em garantia: o prazo continua contando da OS #${warrantyOrigin.os_number}. Deixe os dias em 0 para não criar uma garantia nova.`
                                    : 'A contagem da garantia começa na "Data de Finalização" acima.'}
                            </p>
                        </Card>

                        <Card>
                            <h3 className="font-semibold text-base sm:text-lg mb-4">Fotos do Equipamento</h3>

                            {/* Existing Photos */}
                            {existingPhotos.length > 0 && (
                                <div className="mb-4">
                                    <h4 className="text-sm font-medium text-gray-700 mb-2">Fotos Salvas</h4>
                                    <ImageViewer images={existingPhotos} />
                                    <p className="text-xs text-gray-500 mt-2">Clique em uma foto para visualizar em tela cheia</p>
                                </div>
                            )}

                            <ImageUpload onImagesChange={setNewImages} disabled={isLocked} />
                        </Card>

                        <ServiceOrderItemsSection
                            orderId={id}
                            items={items}
                            onChange={setItems}
                            disabled={isLocked}
                            budgetApprovedAt={budgetApprovedAt}
                            onApprovalReset={resyncApproval}
                        />

                        <ServiceOrderServicesSection
                            orderId={id}
                            lines={serviceLines}
                            onChange={setServiceLines}
                            disabled={isLocked}
                            budgetApprovedAt={budgetApprovedAt}
                            onApprovalReset={resyncApproval}
                        />

                        <OrderBudgetSummary
                            itemsTotal={items.reduce((sum, i) => sum + i.quantity * i.unit_price, 0)}
                            servicesTotal={serviceLines.reduce((sum, l) => sum + l.quantity * l.price, 0)}
                            discountType={discountType}
                            discountValue={discountValue}
                            freight={freight}
                            urgencyFee={urgencyFee}
                            onDiscountTypeChange={setDiscountType}
                            onDiscountValueChange={setDiscountValue}
                            onFreightChange={setFreight}
                            onUrgencyFeeChange={setUrgencyFee}
                            disabled={isLocked}
                            budgetApprovedAt={budgetApprovedAt}
                            onMarkApproved={markApproved}
                            isMarkingApproved={isMarkingApproved}
                        />
                    </div>
                </div>

                {/* Bottom Action Bar */}
                <div className="fixed bottom-0 left-0 right-0 p-4 bg-white border-t border-gray-200 lg:static lg:bg-transparent lg:border-none lg:p-0 mt-6 z-20">
                    <div className="max-w-7xl mx-auto flex justify-end">
                        <Button type="submit" size="lg" className="w-full sm:w-auto min-w-[200px] touch-manipulation shadow-xl lg:shadow-none" disabled={isSubmitting}>
                            <Save className="w-5 h-5 mr-2" />
                            {isSubmitting ? 'Salvando...' : 'Salvar Alterações'}
                        </Button>
                    </div>
                </div>
            </form>

            {/* Fora do <form>: os inputs do painel não podem disparar a validação/salvamento da OS. */}
            {id && (
                <EmitNfseDrawer
                    open={showNfse}
                    onClose={() => setShowNfse(false)}
                    serviceOrderId={id}
                    osNumber={watch('osNumber')}
                />
            )}
            {id && (
                <EmitNfeDrawer
                    open={showNfe}
                    onClose={() => setShowNfe(false)}
                    serviceOrderId={id}
                    osNumber={watch('osNumber')}
                />
            )}
        </div>
    );
}
