import toast from 'react-hot-toast';
import { supabase } from './supabase';
import { getWarrantyInfo, type WarrantyInfo } from './warranty';
import { toDateStr } from './fixedCosts';
import { PHYSICAL_CONDITION_ITEMS, OPERATING_CONDITION_ITEMS, TECHNICAL_TESTS_ITEMS } from './checklistDefaults';

const blankChecklist = (labels: string[]) => labels.map(label => ({ label, status: 'na', observation: '' }));

/**
 * Retorno em garantia: o cliente volta com o equipamento de uma OS já
 * entregue. Em vez de reabrir a OS antiga (o que bagunçaria faturamento,
 * NFS-e e a data de conclusão que conta o prazo da garantia), abrimos uma OS
 * NOVA ligada à original por `warranty_of_order_id`.
 *
 * Regras decididas pelo dono em 11/12/2026:
 * - a garantia NÃO reinicia: continua contando da OS original;
 * - o cliente vê "Retorno em garantia da OS #N" no PDF e no link público.
 */

export type WarrantyOrigin = {
    id: string;
    os_number: number;
    status: string;
    info: WarrantyInfo;
};

export type WarrantyReturnRef = { id: string; os_number: number; status: string };

export const formatDateBR = (d: Date | string | null | undefined) => {
    if (!d) return '';
    const date = typeof d === 'string' ? new Date(d.length === 10 ? d + 'T00:00:00' : d) : d;
    return date.toLocaleDateString('pt-BR');
};

/** Texto mostrado ao cliente (PDF, link público) numa OS de retorno em garantia. */
export function warrantyReturnClientText(originalOsNumber: number, validUntil: Date | string | null | undefined) {
    const until = validUntil ? ` A garantia não reinicia: continua valendo até ${formatDateBR(validUntil)}, conforme a OS original.` : ' A garantia não reinicia: continua contando da OS original.';
    return `Retorno em garantia da OS Nº ${originalOsNumber}.${until}`;
}

async function companyWarrantyDays(tenantId: string): Promise<number | null> {
    const { data } = await supabase.from('company_settings').select('warranty_days').eq('user_id', tenantId).maybeSingle();
    return data?.warranty_days ?? null;
}

/**
 * Dados da OS original de um retorno em garantia, com o prazo calculado do
 * mesmo jeito que o PDF calcula (garantia da OS, senão o padrão da loja).
 */
export async function fetchWarrantyOrigin(tenantId: string, originalId: string): Promise<WarrantyOrigin | null> {
    const [{ data: original }, defaultDays] = await Promise.all([
        supabase
            .from('service_orders')
            .select('id, os_number, status, completed_date, warranty_days')
            .eq('id', originalId)
            .eq('user_id', tenantId)
            .maybeSingle(),
        companyWarrantyDays(tenantId),
    ]);
    if (!original) return null;
    return {
        id: original.id,
        os_number: original.os_number,
        status: original.status,
        info: getWarrantyInfo(original.completed_date, original.warranty_days || defaultDays),
    };
}

/** OS de retorno em garantia abertas a partir de uma OS original. */
export async function fetchWarrantyReturns(originalId: string): Promise<WarrantyReturnRef[]> {
    const { data, error } = await supabase
        .from('service_orders')
        .select('id, os_number, status')
        .eq('warranty_of_order_id', originalId)
        .order('created_at', { ascending: true });
    // Se a migration ainda não foi aplicada a coluna não existe: só não mostra nada.
    if (error) return [];
    return data || [];
}

/**
 * Abre uma OS de retorno em garantia a partir de uma OS entregue. Pergunta o
 * defeito relatado, cria a OS nova (status Recebido, valor zero, garantia sem
 * reiniciar) e registra uma atualização na OS original apontando para ela.
 * Devolve a OS nova, ou null se o usuário cancelou.
 */
export async function openWarrantyReturn(tenantId: string, orderId: string): Promise<{ id: string; os_number: number } | null> {
    const { data: order, error: fetchError } = await supabase
        .from('service_orders')
        .select('*')
        .eq('id', orderId)
        .eq('user_id', tenantId)
        .single();
    if (fetchError) throw fetchError;
    // Sem a migration 20261211000001 a coluna não existe: avisa antes de pedir o defeito.
    if (!('warranty_of_order_id' in order)) {
        throw new Error('o banco ainda não tem a atualização de retorno em garantia (migration 20261211000001). Avise o administrador.');
    }

    // Retorno de um retorno: liga sempre à primeira OS, que é de onde a garantia conta.
    const rootId: string = order.warranty_of_order_id || order.id;
    const origin = await fetchWarrantyOrigin(tenantId, rootId);
    if (!origin) throw new Error('OS original não encontrada.');

    let warrantyLine: string;
    if (origin.info.status === 'dentro') {
        warrantyLine = `Garantia da OS #${origin.os_number} válida até ${formatDateBR(origin.info.expiryDate)} (${origin.info.daysRemaining} dias restantes).`;
    } else if (origin.info.status === 'fora') {
        warrantyLine = `ATENÇÃO: a garantia da OS #${origin.os_number} VENCEU em ${formatDateBR(origin.info.expiryDate)}.`;
    } else {
        warrantyLine = `A OS #${origin.os_number} não tem prazo de garantia registrado (falta a data de conclusão ou os dias de garantia).`;
    }

    const reported = window.prompt(
        `${warrantyLine}\n\nVai ser aberta uma OS nova de RETORNO EM GARANTIA ligada à OS #${origin.os_number}, com o mesmo cliente e equipamento.\n\nQual problema o cliente relatou?`
    );
    if (reported === null) return null;
    const defect = reported.trim();
    if (defect.length < 3) {
        throw new Error('Descreva o problema relatado pelo cliente.');
    }

    const clientText = warrantyReturnClientText(origin.os_number, origin.info.expiryDate ?? null);

    const { data: newOS, error: insertError } = await supabase
        .from('service_orders')
        .insert([{
            user_id: tenantId,
            warranty_of_order_id: rootId,
            customer_id: order.customer_id,
            guest_name: order.guest_name,
            guest_phone: order.guest_phone,
            technician_id: order.technician_id,
            equipment_type: order.equipment_type,
            brand: order.brand,
            equipment: order.equipment,
            serial_number: order.serial_number,
            // "garantia" no texto também faz o pedido de avaliação do Google
            // pular esta OS (regra garantia_palavra).
            problem_description: `Retorno em garantia da OS #${origin.os_number}. Problema relatado: ${defect}`,
            status: 'recebido',
            payment_status: 'nao_pago',
            entry_date: toDateStr(new Date()),
            // Garantia não reinicia: esta OS não tem prazo próprio.
            warranty_days: 0,
            warranty_notes: clientText,
            // Checklist e acessórios em branco: o aparelho é conferido de novo na entrada.
            physical_condition: blankChecklist(PHYSICAL_CONDITION_ITEMS),
            operating_condition: blankChecklist(OPERATING_CONDITION_ITEMS),
            technical_tests: blankChecklist(TECHNICAL_TESTS_ITEMS),
            accessories_received: { fonte: false, cabo: false, mochila: false, outro: '' },
            photos: [],
        }])
        .select('id, os_number')
        .single();
    if (insertError) throw insertError;

    // Registro na OS original (aparece na linha do tempo do link público dela também).
    const { error: noteError } = await supabase.from('service_order_notes').insert([{
        service_order_id: rootId,
        user_id: tenantId,
        note: `Equipamento retornou em garantia em ${formatDateBR(new Date())}. Aberta a OS #${newOS.os_number} para nova análise.`,
    }]);

    // A primeira etapa da linha do tempo da OS nova.
    const { error: historyError } = await supabase.from('status_history').insert([{
        service_order_id: newOS.id,
        status: 'recebido',
        note: `Retorno em garantia da OS #${origin.os_number}`,
    }]);

    // A OS nova já existe; só avisa que um dos registros auxiliares falhou.
    if (noteError) toast.error(`A OS #${newOS.os_number} foi criada, mas não deu para registrar o retorno na OS #${origin.os_number}: ${noteError.message}`);
    if (historyError) toast.error(`A OS #${newOS.os_number} foi criada, mas não deu para registrar o status inicial: ${historyError.message}`);

    return newOS;
}
