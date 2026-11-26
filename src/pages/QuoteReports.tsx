import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { BarChart3, TrendingUp, XCircle, Clock, CheckCircle2, RefreshCw, Send } from 'lucide-react';
import { Card } from '../components/ui/Card';
import { supabase } from '../lib/supabase';
import { useAuth } from '../contexts/AuthContext';
import { formatCurrency } from '../lib/orderFinance';
import { LOST_REASONS, QUOTE_STATUS_CONFIG } from '../lib/quoteStatus';

// Relatório da Central de Orçamentos. Os números vêm prontos da função
// relatorio_orcamentos (banco): coorte = orçamentos criados no período, com o
// status de hoje. Sem biblioteca de gráficos: barras em HTML/Tailwind.

type Resumo = {
    criados: number; enviados: number; convertidos: number; perdidos: number; em_andamento: number;
    valor_total: number; valor_convertido: number; valor_perdido: number; valor_em_andamento: number;
    recuperados: number; valor_recuperado: number; taxa_conversao: number | null; ticket_medio: number | null;
};
type Relatorio = {
    resumo: Resumo;
    motivos: { motivo: string; qtd: number; valor: number }[];
    canais: { canal: string; criados: number; convertidos: number }[];
    origens: { origem: string; contatos: number; com_orcamento: number; com_os: number; conversao: number | null }[];
    serie: { mes: string; criados: number; convertidos: number; perdidos: number }[];
    perdidos: { numero: number; cliente: string; total: number; motivo: string | null; detalhe: string | null; data: string }[];
    em_andamento: { numero: number; cliente: string; total: number; status: string; enviado_em: string | null; acompanhamentos: number; data_retomar: string | null }[];
};

// Paleta categórica validada (dataviz, modo claro): ordem fixa das séries.
const SERIES = [
    { key: 'criados', label: 'Criados', color: '#2a78d6' },
    { key: 'convertidos', label: 'Viraram OS', color: '#eb6834' },
    { key: 'perdidos', label: 'Perdidos', color: '#1baf7a' },
] as const;

const ORIGEM_LABEL: Record<string, string> = {
    google_ads: 'Google Ads',
    whatsapp: 'WhatsApp (outros)',
    desconhecida: 'Antes do rastreamento',
};
const CANAL_LABEL: Record<string, string> = { app: 'App', telegram: 'Telegram', fornecedor: 'Cotação de fornecedor' };
const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

function pad(n: number) { return String(n).padStart(2, '0'); }
function toDateStr(d: Date) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function monthRange(offset: number) {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    const end = new Date(now.getFullYear(), now.getMonth() + offset + 1, 0);
    return { inicio: toDateStr(start), fim: toDateStr(end) };
}
function brDate(iso: string) { return new Date(iso.length === 10 ? iso + 'T00:00:00' : iso).toLocaleDateString('pt-BR'); }
function daysSince(iso: string) { return Math.floor((Date.now() - new Date(iso).getTime()) / 86400000); }
function mesLabel(ym: string) { const [y, m] = ym.split('-'); return `${MESES[Number(m) - 1]}/${y.slice(2)}`; }

const PRESETS = [
    { id: 'mes', label: 'Este mês', range: () => monthRange(0) },
    { id: 'anterior', label: 'Mês passado', range: () => monthRange(-1) },
    { id: '3m', label: 'Últimos 3 meses', range: () => ({ inicio: monthRange(-2).inicio, fim: monthRange(0).fim }) },
] as const;

function Kpi({ icon, label, value, sub }: { icon: ReactNode; label: string; value: string; sub?: string }) {
    return (
        <Card className="p-4">
            <div className="flex items-center gap-2 text-sm text-gray-500">{icon}{label}</div>
            <div className="mt-1 text-2xl font-bold text-dark">{value}</div>
            {sub && <div className="text-xs text-gray-500 mt-0.5">{sub}</div>}
        </Card>
    );
}

export default function QuoteReports() {
    const { tenantId } = useAuth();
    const [preset, setPreset] = useState<string>('mes');
    const [range, setRange] = useState(monthRange(0));
    // Resultado guardado junto com o período que o gerou: "carregando" é
    // simplesmente o período atual ainda não ter resultado.
    const [result, setResult] = useState<{ key: string; data: Relatorio | null; error: string } | null>(null);
    const [hoverMes, setHoverMes] = useState<string | null>(null);
    const rangeKey = `${range.inicio}|${range.fim}`;

    useEffect(() => {
        if (!tenantId) return;
        let cancelled = false;
        supabase.rpc('relatorio_orcamentos', { p_inicio: range.inicio, p_fim: range.fim }).then(({ data: res, error: err }) => {
            if (cancelled) return;
            setResult(prev => ({ key: `${range.inicio}|${range.fim}`, data: err ? (prev?.data ?? null) : (res as Relatorio), error: err ? err.message : '' }));
        });
        return () => { cancelled = true; };
    }, [tenantId, range.inicio, range.fim]);

    const data = result?.data ?? null;
    const error = result?.key === rangeKey ? result.error : '';
    const loading = result?.key !== rangeKey;

    const maxSerie = useMemo(() => Math.max(1, ...(data?.serie || []).flatMap(s => [s.criados, s.convertidos, s.perdidos])), [data]);
    const maxMotivo = useMemo(() => Math.max(1, ...(data?.motivos || []).map(m => m.qtd)), [data]);
    const r = data?.resumo;

    return (
        <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                <div>
                    <h2 className="text-2xl font-bold text-dark">Relatório de Orçamentos</h2>
                    <p className="text-gray-500 text-sm">Orçamentos criados no período e a situação de cada um hoje.</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    {PRESETS.map(p => (
                        <button
                            key={p.id}
                            type="button"
                            onClick={() => { setPreset(p.id); setRange(p.range()); }}
                            className={`px-3 py-1.5 rounded-full text-xs font-medium border ${preset === p.id ? 'bg-primary-cyan text-white border-primary-cyan' : 'bg-white text-gray-600 border-gray-200 hover:border-primary-cyan/50'}`}
                        >{p.label}</button>
                    ))}
                    <input type="date" value={range.inicio} onChange={e => { setPreset('custom'); setRange(v => ({ ...v, inicio: e.target.value })); }}
                        className="px-2 py-1 rounded-lg border border-gray-200 text-xs" aria-label="Início" />
                    <span className="text-xs text-gray-400">até</span>
                    <input type="date" value={range.fim} onChange={e => { setPreset('custom'); setRange(v => ({ ...v, fim: e.target.value })); }}
                        className="px-2 py-1 rounded-lg border border-gray-200 text-xs" aria-label="Fim" />
                </div>
            </div>

            {error && <Card className="p-4 text-sm text-red-600">Erro ao carregar o relatório: {error}</Card>}
            {loading && !data && <p className="text-gray-500 text-sm">Carregando...</p>}

            {r && (
                <div className={loading ? 'opacity-60 transition-opacity' : ''}>
                    <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
                        <Kpi icon={<BarChart3 className="w-4 h-4" />} label="Orçamentos" value={String(r.criados)} sub={`${r.enviados} enviados · ${formatCurrency(r.valor_total)}`} />
                        <Kpi icon={<CheckCircle2 className="w-4 h-4" />} label="Viraram OS" value={String(r.convertidos)} sub={formatCurrency(r.valor_convertido)} />
                        <Kpi icon={<TrendingUp className="w-4 h-4" />} label="Conversão" value={r.taxa_conversao == null ? '–' : `${String(r.taxa_conversao).replace('.', ',')}%`} sub={r.ticket_medio ? `ticket médio ${formatCurrency(r.ticket_medio)}` : undefined} />
                        <Kpi icon={<XCircle className="w-4 h-4" />} label="Perdidos" value={String(r.perdidos)} sub={formatCurrency(r.valor_perdido)} />
                        <Kpi icon={<Clock className="w-4 h-4" />} label="Em andamento" value={String(r.em_andamento)} sub={formatCurrency(r.valor_em_andamento)} />
                        <Kpi icon={<RefreshCw className="w-4 h-4" />} label="Recuperados" value={String(r.recuperados)} sub={`${formatCurrency(r.valor_recuperado)} após acompanhamento`} />
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mt-4">
                        <Card className="p-5">
                            <h3 className="font-semibold text-dark">Por que perdemos</h3>
                            <p className="text-xs text-gray-500 mb-4">Orçamentos perdidos no período, por motivo.</p>
                            {data!.motivos.length === 0 ? (
                                <p className="text-sm text-gray-500">Nenhum orçamento perdido no período.</p>
                            ) : (
                                <div className="space-y-3">
                                    {data!.motivos.map(m => (
                                        <div key={m.motivo} title={`${LOST_REASONS[m.motivo] || 'Sem motivo'}: ${m.qtd} · ${formatCurrency(m.valor)}`}>
                                            <div className="flex justify-between text-sm mb-1">
                                                <span className="text-gray-700">{LOST_REASONS[m.motivo] || 'Sem motivo'}</span>
                                                <span className="text-gray-500">{m.qtd} · {formatCurrency(m.valor)}</span>
                                            </div>
                                            <div className="h-2.5 bg-gray-100 rounded-full">
                                                <div className="h-2.5 rounded-full" style={{ width: `${(m.qtd / maxMotivo) * 100}%`, background: SERIES[0].color }} />
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </Card>

                        <Card className="p-5">
                            <h3 className="font-semibold text-dark">Últimos 6 meses</h3>
                            <div className="flex flex-wrap gap-4 text-xs text-gray-600 mt-1 mb-3">
                                {SERIES.map(s => (
                                    <span key={s.key} className="flex items-center gap-1.5">
                                        <span className="w-2.5 h-2.5 rounded-sm" style={{ background: s.color }} />{s.label}
                                    </span>
                                ))}
                            </div>
                            <div className="relative h-44 border-b border-gray-200 flex items-end gap-3">
                                {[0.5, 1].map(f => <div key={f} className="absolute left-0 right-0 border-t border-dashed border-gray-100" style={{ bottom: `${f * 100}%` }} />)}
                                {data!.serie.map(s => (
                                    <div
                                        key={s.mes}
                                        className="relative flex-1 h-full flex items-end justify-center gap-0.5 cursor-default"
                                        onMouseEnter={() => setHoverMes(s.mes)}
                                        onMouseLeave={() => setHoverMes(null)}
                                    >
                                        {SERIES.map(serie => {
                                            const v = s[serie.key];
                                            return (
                                                <div key={serie.key} className="w-3 sm:w-4 flex flex-col items-center justify-end h-full">
                                                    {v > 0 && <span className="text-[10px] text-gray-500 leading-none mb-0.5">{v}</span>}
                                                    <div className="w-full rounded-t" style={{ height: `${(v / maxSerie) * 85}%`, minHeight: v > 0 ? 2 : 0, background: serie.color }} />
                                                </div>
                                            );
                                        })}
                                        {hoverMes === s.mes && (
                                            <div className="absolute bottom-full mb-1 z-10 bg-white border border-gray-200 shadow-md rounded-lg px-3 py-2 text-xs whitespace-nowrap">
                                                <div className="font-semibold text-dark mb-1">{mesLabel(s.mes)}</div>
                                                {SERIES.map(serie => (
                                                    <div key={serie.key} className="flex items-center gap-1.5 text-gray-600">
                                                        <span className="w-2 h-2 rounded-sm" style={{ background: serie.color }} />{serie.label}: <b className="text-dark">{s[serie.key]}</b>
                                                    </div>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>
                            <div className="flex gap-3 mt-1">
                                {data!.serie.map(s => <div key={s.mes} className="flex-1 text-center text-[11px] text-gray-500">{mesLabel(s.mes)}</div>)}
                            </div>
                            <p className="text-[11px] text-gray-400 mt-2">Por mês de criação do orçamento, com o status de hoje.</p>
                        </Card>
                    </div>

                    <Card className="p-5 mt-4">
                        <h3 className="font-semibold text-dark">De onde vieram os clientes</h3>
                        <p className="text-xs text-gray-500 mb-3">Contatos novos no WhatsApp no período e quantos chegaram a orçamento e a OS.</p>
                        <div className="overflow-x-auto">
                            <table className="w-full text-sm">
                                <thead>
                                    <tr className="text-left text-xs text-gray-500 border-b border-gray-100">
                                        <th className="py-2 pr-3 font-medium">Origem</th>
                                        <th className="py-2 px-3 font-medium text-right">Contatos novos</th>
                                        <th className="py-2 px-3 font-medium text-right">Com orçamento</th>
                                        <th className="py-2 px-3 font-medium text-right">Viraram OS</th>
                                        <th className="py-2 pl-3 font-medium text-right">Conversão</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {data!.origens.length === 0 && (
                                        <tr><td colSpan={5} className="py-3 text-gray-500">Nenhum contato novo no período.</td></tr>
                                    )}
                                    {data!.origens.map(o => (
                                        <tr key={o.origem} className="border-b border-gray-50">
                                            <td className="py-2 pr-3 text-gray-700">{ORIGEM_LABEL[o.origem] || o.origem}</td>
                                            <td className="py-2 px-3 text-right">{o.contatos}</td>
                                            <td className="py-2 px-3 text-right">{o.com_orcamento}</td>
                                            <td className="py-2 px-3 text-right">{o.com_os}</td>
                                            <td className="py-2 pl-3 text-right font-medium">{o.conversao == null ? '–' : `${String(o.conversao).replace('.', ',')}%`}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        {data!.canais.length > 0 && (
                            <p className="text-xs text-gray-500 mt-3 flex items-center gap-1.5">
                                <Send className="w-3.5 h-3.5" />
                                Orçamentos criados por: {data!.canais.map(c => `${CANAL_LABEL[c.canal] || c.canal} ${c.criados} (${c.convertidos} viraram OS)`).join(' · ')}
                            </p>
                        )}
                    </Card>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mt-4">
                        <Card className="p-5">
                            <h3 className="font-semibold text-dark mb-3">Em andamento ({data!.em_andamento.length})</h3>
                            {data!.em_andamento.length === 0 ? <p className="text-sm text-gray-500">Nada em andamento.</p> : (
                                <ul className="divide-y divide-gray-100">
                                    {data!.em_andamento.map(q => (
                                        <li key={q.numero} className="py-2 flex justify-between gap-3 text-sm">
                                            <div className="min-w-0">
                                                <div className="font-medium text-dark truncate">#{q.numero} · {q.cliente || 'Sem nome'}</div>
                                                <div className="text-xs text-gray-500">
                                                    <span className={`px-1.5 py-0.5 rounded-full mr-1 ${QUOTE_STATUS_CONFIG[q.status]?.color || ''}`}>{QUOTE_STATUS_CONFIG[q.status]?.label || q.status}</span>
                                                    {q.enviado_em ? `enviado há ${daysSince(q.enviado_em)} dia(s)` : 'não enviado'}
                                                    {q.acompanhamentos > 0 && ` · ${q.acompanhamentos} acompanhamento(s)`}
                                                    {q.data_retomar && ` · retomar em ${brDate(q.data_retomar)}`}
                                                </div>
                                            </div>
                                            <div className="text-gray-700 whitespace-nowrap">{formatCurrency(q.total)}</div>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </Card>
                        <Card className="p-5">
                            <h3 className="font-semibold text-dark mb-3">Perdidos ({data!.perdidos.length})</h3>
                            {data!.perdidos.length === 0 ? <p className="text-sm text-gray-500">Nenhum perdido no período.</p> : (
                                <ul className="divide-y divide-gray-100">
                                    {data!.perdidos.map(q => (
                                        <li key={q.numero} className="py-2 flex justify-between gap-3 text-sm">
                                            <div className="min-w-0">
                                                <div className="font-medium text-dark truncate">#{q.numero} · {q.cliente || 'Sem nome'}</div>
                                                <div className="text-xs text-gray-500 truncate">
                                                    {LOST_REASONS[q.motivo || ''] || 'Sem motivo'}{q.detalhe ? `: ${q.detalhe}` : ''} · {brDate(q.data)}
                                                </div>
                                            </div>
                                            <div className="text-gray-700 whitespace-nowrap">{formatCurrency(q.total)}</div>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </Card>
                    </div>
                </div>
            )}
        </div>
    );
}
