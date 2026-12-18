import { useState, useEffect, useRef, useCallback } from 'react';
import { useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { CheckCircle, AlertCircle, X, MapPin, Phone, Mail, Calendar, FileText, FileDown, ShieldAlert } from 'lucide-react';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { SignaturePad, type SignaturePadRef } from '../components/SignaturePad';
import { ImageViewer } from '../components/ImageViewer';
import { StatusTimeline } from '../components/StatusTimeline';
import { PublicBudget } from '../components/PublicBudget';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { dataUrlToBlob } from '../lib/dataUrl';
import { getStatusConfig } from '../lib/orderStatus';
import { warrantyReturnClientText } from '../lib/warrantyReturn';

// Only surfaces items with a problem, so the client's attention goes straight
// to what actually needs fixing instead of a long list of "OK" rows.
const ChecklistView = ({ title, items }: { title: string, items: any[] }) => {
    const problems = (items || []).filter((item: any) => item.status === 'defect');
    if (problems.length === 0) return null;
    return (
        <div className="mb-4">
            <h4 className="font-medium text-gray-700 mb-2">{title}</h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {problems.map((item: any, index: number) => (
                    <div key={index} className="flex items-center gap-2 text-sm p-2 bg-gray-50 border border-gray-200 rounded-lg">
                        <X className="w-4 h-4 text-gray-500 flex-shrink-0" />
                        <span className="text-gray-800 font-medium">{item.label}</span>
                        {item.observation && (
                            <span className="text-xs text-gray-500 italic ml-auto">({item.observation})</span>
                        )}
                    </div>
                ))}
            </div>
        </div>
    );
};

type HistoryEntry = { status: string; note: string | null; created_at: string };
type WarrantyReturnInfo = { original_os_number: number; original_completed_date: string | null; valid_until: string | null };
type NoteEntry = { note: string; created_at: string };

export default function ClientSignature() {
    const { token } = useParams<{ token: string }>();
    const { user: staffUser, loading: authLoading } = useAuth();
    const [os, setOs] = useState<any>(null);
    const [history, setHistory] = useState<HistoryEntry[]>([]);
    const [notes, setNotes] = useState<NoteEntry[]>([]);
    // Named documentNumber, not "document" — that would shadow window.document.
    const [documentNumber, setDocumentNumber] = useState('');
    // Documento já conferido: o banco só devolve a OS com ele (auditoria 17/12/2026).
    // Ref (e não state) para os fetch* e o realtime sempre usarem o valor atual.
    const docVerificado = useRef('');
    const [isVerified, setIsVerified] = useState(false);
    const [isVerifying, setIsVerifying] = useState(false);
    // While AuthContext resolves the session and, if there is one, we ask the
    // DB whether that logged-in user is staff for this specific order — keeps
    // the CPF form from flashing on screen for a técnico who's about to skip it.
    const [checkingStaffAccess, setCheckingStaffAccess] = useState(true);
    const [checkingGuestAccess, setCheckingGuestAccess] = useState(true);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [error, setError] = useState('');
    const [notFound, setNotFound] = useState(false);
    const [justSigned, setJustSigned] = useState(false);
    const [isApproving, setIsApproving] = useState(false);
    const [isDownloadingPDF, setIsDownloadingPDF] = useState(false);
    const sigPadRef = useRef<SignaturePadRef>(null);
    // Retorno em garantia: referência da OS original (null = OS comum).
    const [warrantyReturn, setWarrantyReturn] = useState<WarrantyReturnInfo | null>(null);
    // O PDF só pode sair depois de saber se é retorno (senão sairia com o prazo padrão da loja).
    const [warrantyChecked, setWarrantyChecked] = useState(false);
    const osLoaded = !!os;

    useEffect(() => {
        if (!token || !osLoaded) return;
        (async () => {
            // Erro (ex.: função ainda não criada no banco) = trata como OS comum.
            const { data, error } = await supabase.rpc('get_public_order_warranty_return', { p_token: token });
            setWarrantyReturn(!error && data && data.length > 0 ? data[0] : null);
            setWarrantyChecked(true);
        })();
    }, [token, osLoaded]);

    const warrantyReturnText = warrantyReturn
        ? warrantyReturnClientText(warrantyReturn.original_os_number, warrantyReturn.valid_until)
        : null;

    const fetchOrder = useCallback(async () => {
        if (!token) return null;
        const { data, error } = await supabase.rpc('get_public_order', { p_token: token, p_document: docVerificado.current || null });

        if (error || !data || data.length === 0) {
            setNotFound(true);
            return null;
        }

        const order = data[0];
        setOs(order);
        return order;
    }, [token]);

    const fetchHistory = useCallback(async () => {
        if (!token) return;
        const { data } = await supabase.rpc('get_public_order_history', { p_token: token, p_document: docVerificado.current || null });
        setHistory(data || []);
    }, [token]);

    const fetchNotes = useCallback(async () => {
        if (!token) return;
        const { data } = await supabase.rpc('get_public_order_notes', { p_token: token, p_document: docVerificado.current || null });
        setNotes(data || []);
    }, [token]);

    // Distinguishes "dead/mistyped link" from "valid link, wrong document" up
    // front — a lightweight existence check that reveals nothing about the
    // order itself, so a bad link doesn't just loop "CPF incorreto" forever.
    useEffect(() => {
        if (!token) return;
        (async () => {
            const { data } = await supabase.rpc('public_order_token_exists', { p_token: token });
            if (!data) setNotFound(true);
        })();
    }, [token]);

    // A "venda rápida" OS has no customer_id, so there's no CPF/CNPJ on file
    // to check the visitor against — the CPF gate below would lock the actual
    // client out forever. Those orders skip the gate entirely (same as the
    // Orçamento public link, which has no gate at all); orders with a
    // registered customer keep requiring CPF/CNPJ as usual.
    useEffect(() => {
        if (!token) return;
        (async () => {
            const { data: requiresVerification } = await supabase.rpc('public_order_requires_verification', { p_token: token });
            if (requiresVerification === false) {
                setIsVerified(true);
                const order = await fetchOrder();
                if (order) { await fetchHistory(); await fetchNotes(); }
            }
            setCheckingGuestAccess(false);
        })();
    }, [token, fetchOrder, fetchHistory, fetchNotes]);

    // Staff (the shop's owner or a técnico) shouldn't have to type the customer's
    // own CPF/CNPJ to open a link they already have access to via their own login —
    // skip the gate when the logged-in user belongs to the tenant that owns this
    // order. Anonymous visitors (the actual customer) still go through verifyDocument.
    useEffect(() => {
        if (!token || authLoading) return;
        if (!staffUser) {
            setCheckingStaffAccess(false);
            return;
        }
        (async () => {
            const { data } = await supabase.rpc('public_order_staff_access', { p_token: token });
            if (data) {
                setIsVerified(true);
                const order = await fetchOrder();
                if (order) { await fetchHistory(); await fetchNotes(); }
            }
            setCheckingStaffAccess(false);
        })();
    }, [token, authLoading, staffUser, fetchOrder, fetchHistory, fetchNotes]);

    // Live-update the tracking page whenever the shop posts a new status update —
    // only wired up once the client has verified their document and the order's
    // actually loaded, since before that there's nothing on screen to update.
    useEffect(() => {
        if (!os?.id) return;

        const channel = supabase
            .channel(`status-history-${os.id}`)
            .on(
                'postgres_changes',
                { event: 'INSERT', schema: 'public', table: 'status_history', filter: `service_order_id=eq.${os.id}` },
                async () => {
                    await fetchOrder();
                    await fetchHistory();
                }
            )
            .on(
                'postgres_changes',
                { event: '*', schema: 'public', table: 'service_order_notes', filter: `service_order_id=eq.${os.id}` },
                fetchNotes
            )
            .subscribe();

        return () => {
            supabase.removeChannel(channel);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [os?.id]);

    // Security gate: nothing about the order (customer name, address, budget,
    // photos...) is fetched until the CPF/CNPJ on file matches what's typed here —
    // so if the link reaches the wrong person, they see only this form, never the
    // order's contents. Accepts CNPJ too since a pessoa jurídica customer has no
    // CPF on file at all (see Customers.tsx).
    const verifyDocument = async () => {
        if (!token) return;
        setIsVerifying(true);
        setError('');
        try {
            const { data, error } = await supabase.rpc('verify_order_cpf', { p_token: token, p_document: documentNumber });
            if (error) throw error;
            if (data) {
                docVerificado.current = documentNumber;
                setIsVerified(true);
                const order = await fetchOrder();
                if (order) { await fetchHistory(); await fetchNotes(); }
            } else {
                setError('CPF/CNPJ incorreto. Por favor, verifique e tente novamente.');
            }
        } catch (err: any) {
            setError(String(err?.message || '').includes('Muitas tentativas')
                ? err.message
                : 'Não foi possível verificar o CPF/CNPJ. Tente novamente.');
        } finally {
            setIsVerifying(false);
        }
    };

    const handleSubmit = async () => {
        if (!token || !os) return;
        if (!sigPadRef.current?.toDataURL() || sigPadRef.current.isEmpty()) {
            setError('Por favor, assine no campo acima.');
            return;
        }

        try {
            setIsSubmitting(true);
            setError('');

            const signatureData = sigPadRef.current.toDataURL();
            const blob = dataUrlToBlob(signatureData);
            const file = new File([blob], 'client-signature.png', { type: 'image/png' });

            const filePath = `client-${crypto.randomUUID()}.png`;
            const { error: uploadError } = await supabase.storage.from('os-images').upload(filePath, file);
            if (uploadError) throw uploadError;

            const { data: urlData } = supabase.storage.from('os-images').getPublicUrl(filePath);

            const { data: success, error: signError } = await supabase.rpc('sign_public_order', {
                p_token: token,
                p_document: docVerificado.current || documentNumber,
                p_signature_url: urlData.publicUrl,
            });

            if (signError) throw signError;
            if (!success) {
                setError('Não foi possível confirmar a assinatura. Verifique o CPF e tente novamente.');
                return;
            }

            setJustSigned(true);
            await fetchOrder();
            await fetchHistory();
            await fetchNotes();
        } catch (err: any) {
            console.error('Error submitting signature:', err);
            setError('Erro ao salvar assinatura: ' + err.message);
        } finally {
            setIsSubmitting(false);
        }
    };

    const downloadPDF = async () => {
        if (!os) return;
        setIsDownloadingPDF(true);
        try {
            const { generateOSPDF } = await import('../lib/pdfGenerator');
            await generateOSPDF({
                os_number: os.os_number,
                created_at: os.created_at,
                entry_date: os.entry_date,
                estimated_completion_date: os.estimated_completion_date,
                completed_date: os.completed_date,
                customer: {
                    name: os.customer_name,
                    cpf: os.customer_cpf,
                    phone: os.customer_phone,
                    email: os.customer_email,
                    address: os.customer_address,
                    number: os.customer_number,
                    cnpj: os.customer_cnpj,
                    company_name: os.customer_company_name,
                    trade_name: os.customer_trade_name,
                    state_registration: os.customer_state_registration,
                    municipal_registration: os.customer_municipal_registration,
                },
                technician: { name: os.technician_name },
                brand: os.brand,
                equipment_type: os.equipment_type,
                equipment: os.equipment,
                serial_number: os.serial_number,
                problem_description: os.problem_description,
                physical_condition: os.physical_condition || [],
                operating_condition: os.operating_condition || [],
                technical_tests: os.technical_tests || [],
                accessories_received: os.accessories_received || { fonte: false, cabo: false, mochila: false, outro: '' },
                technician_observation: os.technician_observation,
                notes,
                status: os.status,
                client_signed_at: os.client_signed_at,
                client_signature_url: os.client_signature_url,
                photos: os.photos || [],
                // The public RPC returns items/services with a plain "name" field;
                // the PDF generator expects product_name/service_name.
                items: (os.items || []).map((i: any) => ({
                    product_name: i.name,
                    quantity: i.quantity,
                    unit_price: i.unit_price,
                    warranty_days: i.warranty_days,
                })),
                services: (os.services || []).map((s: any) => ({
                    service_name: s.name,
                    description: s.description,
                    quantity: s.quantity,
                    price: s.price,
                })),
                discount_type: os.discount_type || 'fixed',
                discount_value: os.discount_value || 0,
                freight: os.freight || 0,
                urgency_fee: os.urgency_fee || 0,
                warranty_days: os.warranty_days,
                // Retorno: texto calculado agora (a data da OS original pode ter sido corrigida).
                warranty_notes: warrantyReturnText || os.warranty_notes,
                warranty_return_of: warrantyReturn?.original_os_number ?? null,
                company: {
                    company_name: os.company_name,
                    cnpj: os.company_cnpj,
                    address: os.company_address,
                    phone: os.company_phone,
                    email: os.company_email,
                    pix_key: os.company_pix_key,
                    bank_details: os.company_bank_details,
                    warranty_days: os.company_warranty_days,
                    warranty_text: os.company_warranty_text,
                    terms_text: os.company_terms_text,
                    default_technician_signature_url: os.company_technician_signature_url,
                },
            });
        } catch (err: any) {
            console.error('Error generating PDF:', err);
            toast.error('Erro ao gerar o PDF. Tente novamente.');
        } finally {
            setIsDownloadingPDF(false);
        }
    };

    const approveBudget = async () => {
        if (!token) return;
        try {
            setIsApproving(true);
            const { data: success, error } = await supabase.rpc('approve_public_budget', { p_token: token, p_document: docVerificado.current || null });
            if (error) throw error;
            if (!success) {
                setError('Não foi possível aprovar o orçamento. Recarregue a página e tente novamente.');
                return;
            }
            await fetchOrder();
            await fetchHistory();
            await fetchNotes();
        } catch (err: any) {
            console.error('Error approving budget:', err);
            setError('Erro ao aprovar orçamento: ' + err.message);
        } finally {
            setIsApproving(false);
        }
    };

    if (notFound) {
        return (
            <div className="min-h-screen bg-gradient-to-br from-red-50 to-orange-50 flex items-center justify-center p-4">
                <Card className="max-w-md w-full text-center">
                    <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
                        <AlertCircle className="w-10 h-10 text-red-600" />
                    </div>
                    <h2 className="text-2xl font-bold text-dark mb-2">Link Inválido</h2>
                    <p className="text-gray-600">Ordem de serviço não encontrada ou link inválido.</p>
                </Card>
            </div>
        );
    }

    if (!isVerified && (authLoading || checkingStaffAccess || checkingGuestAccess)) {
        return (
            <div className="min-h-screen bg-gray-50 flex items-center justify-center">
                <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary-cyan mx-auto"></div>
            </div>
        );
    }

    if (!isVerified) {
        return (
            <div className="min-h-screen bg-gradient-to-br from-primary-cyan/5 to-primary-green/5 flex items-center justify-center p-4">
                <Card className="max-w-md w-full">
                    <div className="text-center mb-6">
                        <img src="/logo-full.jpg" alt="Dantas Info" className="h-16 mx-auto mb-4" />
                        <h1 className="text-xl font-bold text-dark">Acompanhe sua Ordem de Serviço</h1>
                    </div>
                    <h2 className="text-lg font-bold text-dark mb-2">Verificação de Identidade</h2>
                    <p className="text-gray-600 mb-6 text-sm">
                        Por segurança, confirme o CPF ou CNPJ do cliente pra ver os dados desta ordem de serviço — assim, se o link cair em outras mãos, ninguém mais consegue abrir.
                    </p>
                    <div className="space-y-4">
                        <div>
                            <label className="text-sm font-medium text-gray-600 mb-1 block">CPF ou CNPJ</label>
                            <input
                                type="text"
                                value={documentNumber}
                                onChange={(e) => setDocumentNumber(e.target.value)}
                                onKeyDown={(e) => { if (e.key === 'Enter') verifyDocument(); }}
                                placeholder="000.000.000-00 ou 00.000.000/0000-00"
                                maxLength={18}
                                className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-primary-cyan/50 bg-white text-lg"
                            />
                        </div>

                        {error && (
                            <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-red-600 text-sm">
                                {error}
                            </div>
                        )}

                        <Button onClick={verifyDocument} size="lg" className="w-full" disabled={isVerifying || !documentNumber.trim()}>
                            {isVerifying ? 'Verificando...' : 'Ver Ordem de Serviço'}
                        </Button>
                    </div>
                </Card>
            </div>
        );
    }

    if (!os) {
        return (
            <div className="min-h-screen bg-gray-50 flex items-center justify-center">
                <div className="text-center">
                    <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary-cyan mx-auto"></div>
                    <p className="mt-4 text-gray-600">Carregando...</p>
                </div>
            </div>
        );
    }

    const needsSignature = !os.client_signed_at;
    const statusConfig = getStatusConfig(os.status);

    return (
        <div className="min-h-screen bg-gradient-to-br from-primary-cyan/5 to-primary-green/5 py-8 px-4">
            <div className="max-w-3xl mx-auto space-y-6">
                {/* Logo / Header */}
                <div className="text-center mb-2">
                    <img src="/logo-full.jpg" alt="Dantas Info" className="h-16 mx-auto mb-4" />
                    <h1 className="text-2xl sm:text-3xl font-bold text-dark">Acompanhe sua Ordem de Serviço</h1>
                    <p className="text-gray-500 mt-1">OS #{os.os_number} · {os.customer_name}</p>
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={downloadPDF}
                        disabled={isDownloadingPDF || !warrantyChecked}
                        className="mt-4 touch-manipulation"
                    >
                        <FileDown className="w-4 h-4 mr-2" />
                        {isDownloadingPDF ? 'Gerando PDF...' : 'Baixar PDF da OS'}
                    </Button>
                </div>

                {justSigned && (
                    <Card className="bg-green-50 border-green-200 flex items-center gap-3">
                        <CheckCircle className="w-8 h-8 text-green-600 flex-shrink-0" />
                        <div>
                            <p className="font-semibold text-green-700">Assinatura confirmada!</p>
                            <p className="text-sm text-green-600">Acompanhe abaixo o andamento do seu equipamento.</p>
                        </div>
                    </Card>
                )}

                {needsSignature && !justSigned && (
                    <Card className="bg-primary-cyan/5 border-primary-cyan/20 text-sm text-gray-700">
                        Revise abaixo os dados da sua Ordem de Serviço. No final desta página, confirme sua assinatura para dar continuidade ao atendimento.
                    </Card>
                )}

                {warrantyReturn && (
                    <Card className="bg-violet-50 border-violet-200 flex items-start gap-3">
                        <ShieldAlert className="w-6 h-6 text-violet-600 flex-shrink-0 mt-0.5" />
                        <div>
                            <p className="font-semibold text-violet-800">Retorno em garantia da OS #{warrantyReturn.original_os_number}</p>
                            <p className="text-sm text-violet-700">
                                {warrantyReturn.valid_until
                                    ? `A garantia não reinicia: continua valendo até ${new Date(warrantyReturn.valid_until + 'T00:00:00').toLocaleDateString('pt-BR')}, conforme a OS original.`
                                    : 'A garantia não reinicia: continua contando da OS original.'}
                            </p>
                        </div>
                    </Card>
                )}

                {/* Current status */}
                <Card className={statusConfig.color.replace('text-', 'border-').split(' ')[0] + ' border'}>
                    <p className="text-xs uppercase tracking-wide text-gray-500 mb-1">Status Atual</p>
                    <p className="text-2xl font-bold text-dark">{statusConfig.label}</p>
                    <p className="text-sm text-gray-600 mt-1">{statusConfig.clientMessage}</p>
                </Card>

                {/* Timeline */}
                <Card>
                    <StatusTimeline currentStatus={os.status} history={history} />
                </Card>

                {/* Equipment & Client Info */}
                <Card>
                    {/* Provider + date */}
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b pb-4 mb-4">
                        <div>
                            <h2 className="font-bold text-lg text-dark">{os.company_name || 'Prestador de Serviço'}</h2>
                            {os.company_cnpj && <p className="text-xs text-gray-500">CNPJ: {os.company_cnpj}</p>}
                            {os.company_address && (
                                <p className="text-xs text-gray-500 flex items-center gap-1 mt-0.5">
                                    <MapPin className="w-3 h-3 flex-shrink-0" /> {os.company_address}
                                </p>
                            )}
                            <div className="flex flex-wrap gap-3 mt-1 text-xs text-gray-500">
                                {os.company_phone && <span className="flex items-center gap-1"><Phone className="w-3 h-3" />{os.company_phone}</span>}
                                {os.company_email && <span className="flex items-center gap-1"><Mail className="w-3 h-3" />{os.company_email}</span>}
                            </div>
                        </div>
                        <div className="flex items-center gap-1 text-xs text-gray-500 flex-shrink-0">
                            <Calendar className="w-3.5 h-3.5" /> {new Date(os.created_at).toLocaleDateString('pt-BR')}
                        </div>
                    </div>

                    {/* Title bar */}
                    <div className="bg-gray-100 -mx-6 px-6 py-3 mb-4">
                        <h3 className="font-bold text-primary-cyan text-xl">OS #{os.os_number}</h3>
                        {os.equipment_type && <p className="text-gray-500 text-sm">{os.equipment_type}</p>}
                        <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-xs text-gray-500">
                            {os.entry_date && <span>Entrada: {new Date(os.entry_date + 'T00:00:00').toLocaleDateString('pt-BR')}</span>}
                            {os.estimated_completion_date && <span>Previsão: {new Date(os.estimated_completion_date + 'T00:00:00').toLocaleDateString('pt-BR')}</span>}
                            {os.completed_date && <span className="text-green-700 font-medium">Concluído em: {new Date(os.completed_date + 'T00:00:00').toLocaleDateString('pt-BR')}</span>}
                        </div>
                    </div>

                    {/* Client */}
                    <div className="mb-4 pb-4 border-b border-gray-100">
                        <h3 className="font-semibold text-gray-900 text-sm mb-1">
                            Cliente: {os.customer_trade_name || os.customer_company_name || os.customer_name}
                        </h3>
                        <div className="text-xs text-gray-600 space-y-0.5">
                            {os.customer_company_name && os.customer_trade_name && <p>Razão Social: {os.customer_company_name}</p>}
                            {os.customer_cnpj && <p>CNPJ: {os.customer_cnpj}</p>}
                            {os.customer_state_registration && <p>Inscrição Estadual: {os.customer_state_registration}</p>}
                            {os.customer_municipal_registration && <p>Inscrição Municipal: {os.customer_municipal_registration}</p>}
                            {os.customer_cpf && <p>CPF: {os.customer_cpf}</p>}
                            {os.customer_address && (
                                <p className="flex items-center gap-1">
                                    <MapPin className="w-3 h-3 flex-shrink-0" />
                                    {os.customer_address}{os.customer_number ? `, ${os.customer_number}` : ''}
                                    {os.customer_cep ? ` - CEP ${os.customer_cep}` : ''}
                                </p>
                            )}
                            <div className="flex flex-wrap gap-3">
                                {os.customer_phone && <span className="flex items-center gap-1"><Phone className="w-3 h-3" />{os.customer_phone}</span>}
                                {os.customer_email && <span className="flex items-center gap-1"><Mail className="w-3 h-3" />{os.customer_email}</span>}
                            </div>
                        </div>
                    </div>

                    {/* Informações Básicas */}
                    <div className={os.technician_observation ? 'mb-4' : ''}>
                        <div className="bg-gray-100 -mx-6 px-6 py-2 mb-3">
                            <h3 className="font-bold text-gray-800 text-xs uppercase tracking-wide">Informações Básicas</h3>
                        </div>
                        <div className="grid grid-cols-2 gap-4 text-sm">
                            <div>
                                <p className="text-xs text-gray-500 font-medium mb-0.5">Marca</p>
                                <p className="text-gray-800">{os.brand || '-'}</p>
                            </div>
                            <div>
                                <p className="text-xs text-gray-500 font-medium mb-0.5">Modelo</p>
                                <p className="text-gray-800">{os.equipment || '-'}{os.serial_number ? ` (Série: ${os.serial_number})` : ''}</p>
                            </div>
                            <div>
                                <p className="text-xs text-gray-500 font-medium mb-0.5">Equipamento</p>
                                <p className="text-gray-800">{os.equipment_type || '-'}</p>
                            </div>
                            <div>
                                <p className="text-xs text-gray-500 font-medium mb-0.5">Defeito</p>
                                <p className="text-gray-800">{os.problem_description}</p>
                            </div>
                        </div>
                    </div>

                    {/* Observações */}
                    {os.technician_observation && (
                        <div className={notes.length > 0 ? 'mb-4' : ''}>
                            <h3 className="font-semibold text-gray-900 text-sm mb-2">Observações</h3>
                            <p className="text-sm text-gray-700 whitespace-pre-line">{os.technician_observation}</p>
                        </div>
                    )}

                    {/* Atualizações: técnico pode registrar o andamento ao longo do
                        tempo, sem apagar as anteriores — mais recente primeiro. */}
                    {notes.length > 0 && (
                        <div className={os.technician_observation ? 'pt-4 border-t border-gray-100' : ''}>
                            <h3 className="font-semibold text-gray-900 text-sm mb-2">Atualizações</h3>
                            <div className="space-y-3">
                                {[...notes].reverse().map((n, i) => (
                                    <div key={i} className="text-sm">
                                        <p className="text-xs text-gray-400 mb-0.5">{new Date(n.created_at).toLocaleString('pt-BR')}</p>
                                        <p className="text-gray-700 whitespace-pre-line">{n.note}</p>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </Card>

                {/* Budget: Serviços / Peças / Pagamento / Garantia */}
                <PublicBudget
                    items={os.items || []}
                    services={os.services || []}
                    discountType={os.discount_type || 'fixed'}
                    discountValue={os.discount_value || 0}
                    freight={os.freight || 0}
                    urgencyFee={os.urgency_fee || 0}
                    budgetApprovedAt={os.budget_approved_at}
                    canApprove={!os.budget_approved_at && os.status !== 'cancelado' && os.status !== 'entregue' && os.status !== 'devolucao'}
                    isApproving={isApproving}
                    onApprove={approveBudget}
                    pixKey={os.company_pix_key}
                    bankDetails={os.company_bank_details}
                    companyPhone={os.company_phone}
                    warrantyDays={warrantyReturn ? null : (os.warranty_days || os.company_warranty_days)}
                    warrantyNotice={warrantyReturn ? `Retorno em garantia da OS Nº ${warrantyReturn.original_os_number} (sem nova garantia)` : null}
                    warrantyText={os.company_warranty_text}
                />

                {/* Checklist, Accessories, Signature, Photos */}
                <Card>
                    <div>
                        <h3 className="font-semibold text-lg text-dark mb-4">Problemas Identificados no Checklist</h3>
                        {[os.physical_condition, os.operating_condition, os.technical_tests].every(
                            (list: any[]) => !(list || []).some((i: any) => i.status === 'defect')
                        ) ? (
                            <p className="text-sm text-gray-600 bg-gray-50 border border-gray-200 rounded-lg p-3">
                                Nenhum problema identificado no checklist de entrada.
                            </p>
                        ) : (
                            <>
                                <ChecklistView title="Estado Físico" items={os.physical_condition} />
                                <ChecklistView title="Condição de Funcionamento" items={os.operating_condition} />
                                <ChecklistView title="Testes Técnicos" items={os.technical_tests} />
                            </>
                        )}
                    </div>

                    {os.accessories_received && (
                        <div className="border-t pt-4 mb-4">
                            <h3 className="font-semibold text-gray-900 mb-2">Acessórios Recebidos</h3>
                            <div className="flex flex-wrap gap-2">
                                {os.accessories_received.fonte && <span className="px-2 py-1 bg-gray-100 text-gray-700 rounded text-xs">Fonte</span>}
                                {os.accessories_received.cabo && <span className="px-2 py-1 bg-gray-100 text-gray-700 rounded text-xs">Cabo de Força</span>}
                                {os.accessories_received.mochila && <span className="px-2 py-1 bg-gray-100 text-gray-700 rounded text-xs">Mochila/Case</span>}
                                {os.accessories_received.outro && <span className="px-2 py-1 bg-gray-100 text-gray-700 rounded text-xs">{os.accessories_received.outro}</span>}
                            </div>
                        </div>
                    )}

                    {(os.client_signature_url || os.company_technician_signature_url) && (
                        <div className="border-t pt-4 mb-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
                            {os.client_signature_url && (
                                <div>
                                    <h3 className="font-semibold text-gray-900 mb-2">Assinatura do Cliente</h3>
                                    <img src={os.client_signature_url} alt="Assinatura do cliente" className="h-24 border-b border-gray-300 mb-1" />
                                    <p className="text-sm text-gray-700">{os.customer_name}</p>
                                    {os.client_signed_at && (
                                        <p className="text-xs text-gray-400">Assinado em {new Date(os.client_signed_at).toLocaleString('pt-BR')}</p>
                                    )}
                                </div>
                            )}
                            {os.company_technician_signature_url && (
                                <div>
                                    <h3 className="font-semibold text-gray-900 mb-2">Assinatura do Técnico Responsável</h3>
                                    <img src={os.company_technician_signature_url} alt="Assinatura do técnico" className="h-24 border-b border-gray-300 mb-1" />
                                    <p className="text-sm text-gray-700">{os.technician_name}</p>
                                </div>
                            )}
                        </div>
                    )}

                    {os.photos && os.photos.length > 0 && (
                        <div className="border-t pt-4">
                            <h3 className="font-semibold text-gray-900 mb-2">Fotos do Equipamento</h3>
                            <ImageViewer images={os.photos} />
                        </div>
                    )}
                </Card>

                {os.company_terms_text && (
                    <Card>
                        <h2 className="text-xl font-bold text-dark mb-3 border-b pb-2 flex items-center gap-2">
                            <FileText className="w-5 h-5 text-primary-cyan" />
                            Cláusula de Serviço
                        </h2>
                        <p className="text-sm text-gray-600 whitespace-pre-line">{os.company_terms_text}</p>
                    </Card>
                )}

                {/* Signature: only after the client has reviewed everything above. No
                    separate verification gate needed here — the whole page is already
                    behind one (see the isVerified check above). */}
                {needsSignature && !justSigned && (
                    <Card>
                        <h2 className="text-xl font-bold text-dark mb-4">Sua Assinatura</h2>
                        <p className="text-gray-600 mb-4 text-sm">
                            Declaro que as informações acima conferem com o estado do equipamento entregue e autorizo a realização do serviço.
                        </p>
                        <SignaturePad ref={sigPadRef} />

                        {error && (
                            <div className="p-3 mt-4 bg-red-50 border border-red-200 rounded-lg text-red-600 text-sm">
                                {error}
                            </div>
                        )}

                        <Button onClick={handleSubmit} size="lg" className="w-full mt-4" disabled={isSubmitting}>
                            {isSubmitting ? 'Salvando...' : 'Confirmar Assinatura'}
                        </Button>
                    </Card>
                )}
            </div>
        </div>
    );
}
