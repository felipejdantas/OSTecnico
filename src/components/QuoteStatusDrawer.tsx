import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Drawer } from './ui/Drawer';
import { Button } from './ui/Button';
import { supabase } from '../lib/supabase';
import { QUOTE_STATUS_CONFIG, LOST_REASONS, type QuoteStatusInfo } from '../lib/quoteStatus';

type TargetStatus = 'aberto' | 'em_negociacao' | 'perdido';

interface Props {
    quote: QuoteStatusInfo | null;
    onClose: () => void;
    onSaved: () => void;
}

// Muda o status do orçamento pela função do banco mudar_status_orcamento
// (a mesma que o bot do Telegram usa), para as regras ficarem num lugar só.
export default function QuoteStatusDrawer({ quote, onClose, onSaved }: Props) {
    const [status, setStatus] = useState<TargetStatus>('em_negociacao');
    const [reason, setReason] = useState('preco');
    const [detail, setDetail] = useState('');
    const [resumeOn, setResumeOn] = useState('');
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        if (!quote) return;
        // Perdido abre sugerindo reabrir; os demais sugerem "em negociação".
        setStatus(quote.status === 'perdido' ? 'aberto' : 'em_negociacao');
        setReason(quote.motivo_perda || 'preco');
        setDetail(quote.motivo_detalhe || '');
        setResumeOn(quote.data_retomar || '');
    }, [quote]);

    const save = async () => {
        if (!quote) return;
        setSaving(true);
        try {
            const { error } = await supabase.rpc('mudar_status_orcamento', {
                p_quote_id: quote.id,
                p_status: status,
                p_motivo: status === 'perdido' ? reason : null,
                p_detalhe: status === 'perdido' ? (detail.trim() || null) : null,
                p_data_retomar: status !== 'perdido' && resumeOn ? resumeOn : null,
            });
            if (error) throw error;
            toast.success(`Orçamento #${quote.quote_number}: ${QUOTE_STATUS_CONFIG[status].label}`);
            onSaved();
            onClose();
        } catch (error) {
            toast.error('Erro ao mudar status: ' + (error as Error).message);
        } finally {
            setSaving(false);
        }
    };

    const options: { value: TargetStatus; label: string; hint: string }[] = [
        { value: 'aberto', label: 'Aberto', hint: 'Enviado e aguardando o cliente. O acompanhamento automático vale para este status.' },
        { value: 'em_negociacao', label: 'Em negociação', hint: 'Cliente respondeu ou pediu para pensar. O acompanhamento automático fica pausado.' },
        { value: 'perdido', label: 'Perdido', hint: 'Cliente não fechou. Informe o motivo para o relatório do mês.' },
    ];

    return (
        <Drawer open={!!quote} onClose={onClose} title={quote ? `Status do orçamento #${quote.quote_number}` : 'Status'}>
            <div className="space-y-5">
                <div className="space-y-2">
                    {options.map(opt => (
                        <label
                            key={opt.value}
                            className={`flex gap-3 p-3 rounded-xl border cursor-pointer ${status === opt.value ? 'border-primary-cyan bg-primary-cyan/5' : 'border-gray-200'}`}
                        >
                            <input type="radio" name="quote-status" className="mt-1" checked={status === opt.value} onChange={() => setStatus(opt.value)} />
                            <span>
                                <span className="block font-medium text-dark">{opt.label}</span>
                                <span className="block text-xs text-gray-500">{opt.hint}</span>
                            </span>
                        </label>
                    ))}
                </div>

                {status === 'perdido' ? (
                    <div className="space-y-3">
                        <div className="space-y-1">
                            <label className="text-sm font-medium text-gray-600">Motivo</label>
                            <select
                                value={reason}
                                onChange={(e) => setReason(e.target.value)}
                                className="w-full px-4 py-2 rounded-xl border border-gray-200 bg-white text-sm"
                            >
                                {Object.entries(LOST_REASONS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                            </select>
                        </div>
                        <div className="space-y-1">
                            <label className="text-sm font-medium text-gray-600">Detalhe (opcional)</label>
                            <textarea
                                value={detail}
                                onChange={(e) => setDetail(e.target.value)}
                                className="w-full px-4 py-2 rounded-xl border border-gray-200 bg-white text-sm min-h-[70px]"
                                placeholder="Ex: achou caro a tela Full HD, ia ver a HD"
                            />
                        </div>
                    </div>
                ) : (
                    <div className="space-y-1">
                        <label className="text-sm font-medium text-gray-600">Me lembrar em (opcional)</label>
                        <input
                            type="date"
                            value={resumeOn}
                            onChange={(e) => setResumeOn(e.target.value)}
                            className="w-full px-4 py-2 rounded-xl border border-gray-200 bg-white text-sm"
                        />
                        <p className="text-xs text-gray-500">Nesse dia o lembrete chega no Telegram. Nada é enviado ao cliente.</p>
                    </div>
                )}

                <div className="flex justify-end gap-3 pt-2">
                    <Button type="button" variant="outline" onClick={onClose}>Cancelar</Button>
                    <Button type="button" onClick={save} disabled={saving}>{saving ? 'Salvando...' : 'Salvar'}</Button>
                </div>
            </div>
        </Drawer>
    );
}
