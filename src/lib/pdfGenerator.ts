import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { getStatusConfig } from './orderStatus';
import { calculateOrderTotal, formatCurrency, PAYMENT_STATUS_CONFIG, type DiscountType, type PaymentStatus } from './orderFinance';
import { formatWarrantyForClient } from './warranty';

type ChecklistItem = {
    label: string;
    status: 'ok' | 'defect' | 'na';
    observation: string;
};

type AccessoriesData = {
    fonte: boolean;
    cabo: boolean;
    mochila: boolean;
    outro: string;
};

type OrderItemRow = { product_name: string; quantity: number; unit_price: number; warranty_days?: number | null };
type OrderServiceRow = { service_name: string; description?: string | null; quantity: number; price: number };
type PhotoEntry = string | { url: string; date?: string | null };

type CompanyInfo = {
    company_name?: string;
    cnpj?: string | null;
    address?: string | null;
    phone?: string | null;
    email?: string | null;
    pix_key?: string | null;
    bank_details?: string | null;
    warranty_days?: number | null;
    warranty_text?: string | null;
    terms_text?: string | null;
    default_technician_signature_url?: string | null;
};

type CustomerInfo = {
    name: string;
    cpf?: string;
    phone?: string;
    email?: string;
    address?: string;
    number?: string;
    cnpj?: string;
    company_name?: string;
    trade_name?: string;
    state_registration?: string;
    municipal_registration?: string;
} | any;

type OSData = {
    os_number: number;
    created_at: string;
    entry_date?: string | null;
    estimated_completion_date?: string | null;
    completed_date?: string | null;
    customer: CustomerInfo;
    technician: { name: string } | any;
    brand?: string | null;
    equipment_type?: string | null;
    equipment: string;
    serial_number?: string;
    problem_description: string;
    physical_condition: ChecklistItem[];
    operating_condition: ChecklistItem[];
    technical_tests: ChecklistItem[];
    accessories_received: AccessoriesData;
    technician_observation?: string;
    notes?: { note: string; created_at: string }[];
    problem_resolution?: string;
    status: string;
    client_signed_at?: string;
    client_signature_url?: string;
    photos?: PhotoEntry[];
    items?: OrderItemRow[];
    services?: OrderServiceRow[];
    discount_type?: DiscountType;
    discount_value?: number;
    freight?: number;
    urgency_fee?: number;
    // The order's own warranty (set per-OS in Nova/Editar OS) — takes priority
    // over the shop-wide company.warranty_days default used only as a fallback.
    warranty_days?: number | null;
    warranty_notes?: string | null;
    // Retorno em garantia: número da OS original. Quando preenchido, o PDF
    // mostra a referência e NÃO usa o prazo padrão da loja (a garantia não
    // reinicia; o texto com a validade vem em warranty_notes).
    warranty_return_of?: number | null;
    company?: CompanyInfo;
};

type SalesItemRow = { product_name: string; quantity: number; unit_price: number; warranty_days?: number | null };

type SalesData = {
    sale_number: number;
    sale_date: string;
    customer: CustomerInfo;
    seller?: { name: string } | any;
    items: SalesItemRow[];
    discount_type?: DiscountType;
    discount_value?: number;
    freight?: number;
    other_costs?: number;
    payment_status?: string;
    warranty_days?: number | null;
    warranty_notes?: string | null;
    company?: CompanyInfo;
};

type QuoteData = {
    quote_number: number;
    quote_date: string;
    valid_until?: string | null;
    customer: CustomerInfo;
    equipment?: string | null;
    notes?: string | null;
    items: OrderItemRow[];
    services: OrderServiceRow[];
    discount_type?: DiscountType;
    discount_value?: number;
    other_costs?: number;
    company?: CompanyInfo;
};

const brandColor = [0, 153, 255] as [number, number, number];
const darkGray = [90, 90, 90] as [number, number, number];

export async function generateOSPDF(osData: OSData) {
    const doc = new jsPDF();
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    let yPos = 20;

    const customer = Array.isArray(osData.customer) ? osData.customer[0] : osData.customer;
    const technician = Array.isArray(osData.technician) ? osData.technician[0] : osData.technician;
    const company = osData.company;
    const isWarrantyReturn = !!osData.warranty_return_of;
    // Prazo de garantia mostrado nas tabelas e na seção Garantia. Num retorno em
    // garantia não há prazo novo, então não cai no padrão da loja.
    const orderWarrantyDays = isWarrantyReturn ? null : (osData.warranty_days || company?.warranty_days);

    const ensureSpace = (needed: number) => {
        if (yPos + needed > pageHeight - 22) {
            doc.addPage();
            yPos = 20;
        }
    };

    // ---- Header: logo + company block ----
    try {
        const logoImg = await loadImage('/logo-full.jpg');
        doc.addImage(logoImg.data, 'JPEG', 15, 10, 50, 20);
    } catch (error) {
        console.log('Logo not found, skipping');
    }

    doc.setFontSize(18);
    doc.setTextColor(brandColor[0], brandColor[1], brandColor[2]);
    doc.setFont('helvetica', 'bold');
    doc.text((company?.company_name || 'OSTECNICO').toUpperCase(), pageWidth - 15, 18, { align: 'right' });

    doc.setFontSize(10);
    doc.setTextColor(100);
    doc.setFont('helvetica', 'normal');
    doc.text('Ordem de Serviço', pageWidth - 15, 24, { align: 'right' });

    let headerY = 30;
    doc.setFontSize(8);
    const companyLines = [
        company?.cnpj && `CNPJ: ${company.cnpj}`,
        company?.address,
        [company?.phone, company?.email].filter(Boolean).join('  ·  '),
    ].filter(Boolean) as string[];
    for (const line of companyLines) {
        const wrapped = doc.splitTextToSize(line, 100);
        doc.text(wrapped, pageWidth - 15, headerY, { align: 'right' });
        headerY += wrapped.length * 4;
    }

    yPos = Math.max(38, headerY + 4);
    doc.setDrawColor(220);
    doc.line(15, yPos, pageWidth - 15, yPos);
    yPos += 8;

    // ---- Title bar: OS number + equipment type + date ----
    const formatDate = (d?: string | null) => d ? new Date(d + 'T00:00:00').toLocaleDateString('pt-BR') : null;

    doc.setFillColor(240, 240, 240);
    doc.rect(15, yPos, pageWidth - 30, osData.equipment_type || osData.warranty_return_of ? 16 : 11, 'F');
    doc.setTextColor(brandColor[0], brandColor[1], brandColor[2]);
    doc.setFontSize(15);
    doc.setFont('helvetica', 'bold');
    doc.text(`OS Nº ${osData.os_number || 'N/A'}`, 18, yPos + 7);
    if (osData.equipment_type) {
        doc.setTextColor(100);
        doc.setFontSize(9);
        doc.setFont('helvetica', 'normal');
        doc.text(osData.equipment_type, 18, yPos + 13);
    }
    doc.setTextColor(100);
    doc.setFontSize(9);
    doc.text(
        `Data: ${osData.created_at ? new Date(osData.created_at).toLocaleDateString('pt-BR') : 'N/A'}`,
        pageWidth - 18,
        yPos + 7,
        { align: 'right' }
    );
    if (isWarrantyReturn) {
        doc.setTextColor(109, 40, 217);
        doc.setFontSize(9);
        doc.setFont('helvetica', 'bold');
        doc.text(`RETORNO EM GARANTIA DA OS Nº ${osData.warranty_return_of}`, pageWidth - 18, yPos + 13, { align: 'right' });
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(100);
    }
    yPos += (osData.equipment_type || isWarrantyReturn ? 16 : 11) + 8;

    // ---- Client block (full width) ----
    const clientLines = [
        `Cliente: ${customer?.trade_name || customer?.company_name || customer?.name || 'N/A'}`,
        customer?.company_name && customer?.trade_name && `Razão Social: ${customer.company_name}`,
        customer?.cnpj && `CNPJ: ${customer.cnpj}`,
        customer?.state_registration && `Inscrição Estadual: ${customer.state_registration}`,
        customer?.municipal_registration && `Inscrição Municipal: ${customer.municipal_registration}`,
        customer?.cpf && `CPF: ${customer.cpf}`,
        customer?.phone && `Telefone: ${customer.phone}`,
        customer?.email && `E-mail: ${customer.email}`,
        customer?.address && `Endereço: ${customer.address}${customer?.number ? `, ${customer.number}` : ''}`,
    ].filter(Boolean) as string[];
    yPos = drawInfoBlock(doc, 15, yPos, pageWidth - 30, clientLines) + 6;

    // ---- Informações Básicas (gray bar + 2-column grid) ----
    ensureSpace(40);
    yPos = drawSectionBar(doc, 15, pageWidth - 30, yPos, 'Informações Básicas');
    const basicFields: [string, string][] = [
        ['Marca', osData.brand || '-'],
        ['Modelo', osData.equipment || '-'],
        ['Equipamento', osData.equipment_type || '-'],
        ['Defeito', osData.problem_description || 'Não informado'],
    ];
    yPos = drawFieldGrid(doc, 15, yPos, (pageWidth - 30 - 10) / 2, basicFields);

    const extraLines = [
        osData.serial_number && `Número de Série: ${osData.serial_number}`,
        `Técnico Responsável: ${technician?.name || 'N/A'}`,
        `Status: ${getStatusLabel(osData.status)}`,
        osData.entry_date && `Data de Entrada: ${formatDate(osData.entry_date)}`,
        osData.estimated_completion_date && `Previsão de Conclusão: ${formatDate(osData.estimated_completion_date)}`,
        osData.completed_date && `Concluído em: ${formatDate(osData.completed_date)}`,
    ].filter(Boolean) as string[];
    yPos = drawInfoBlock(doc, 15, yPos, pageWidth - 30, extraLines) + 6;

    // ---- Observações (technician's freeform notes) ----
    if (osData.technician_observation) {
        ensureSpace(20);
        doc.setTextColor(0);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10);
        doc.text('Observações:', 15, yPos);
        yPos += 5;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        const obsLines = doc.splitTextToSize(osData.technician_observation, pageWidth - 30);
        doc.text(obsLines, 15, yPos);
        yPos += obsLines.length * 5 + 8;
    }

    // ---- Atualizações (timestamped log, appended over time — separate from
    // the single Observações field above) ----
    if (osData.notes && osData.notes.length > 0) {
        ensureSpace(20);
        doc.setTextColor(0);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10);
        doc.text('Atualizações:', 15, yPos);
        yPos += 5;
        // Newest first, matching the tracking page and Editar OS.
        for (const entry of [...osData.notes].reverse()) {
            ensureSpace(14);
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(8);
            doc.setTextColor(120);
            doc.text(new Date(entry.created_at).toLocaleString('pt-BR'), 15, yPos);
            yPos += 4;
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(9);
            doc.setTextColor(0);
            const noteLines = doc.splitTextToSize(entry.note, pageWidth - 30);
            doc.text(noteLines, 15, yPos);
            yPos += noteLines.length * 5 + 4;
        }
        yPos += 4;
    }

    // ---- Resolução do Problema ----
    if (osData.problem_resolution) {
        ensureSpace(20);
        doc.setTextColor(0);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10);
        doc.text('Resolução do Problema:', 15, yPos);
        yPos += 5;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        const resolutionLines = doc.splitTextToSize(osData.problem_resolution, pageWidth - 30);
        doc.text(resolutionLines, 15, yPos);
        yPos += resolutionLines.length * 5 + 8;
    }

    // ---- Accessories ----
    ensureSpace(15);
    doc.setFont('helvetica', 'bold');
    doc.text('Acessórios Recebidos:', 15, yPos);
    yPos += 5;
    doc.setFont('helvetica', 'normal');
    const accessories = [];
    if (osData.accessories_received?.fonte) accessories.push('Fonte');
    if (osData.accessories_received?.cabo) accessories.push('Cabo');
    if (osData.accessories_received?.mochila) accessories.push('Mochila');
    if (osData.accessories_received?.outro) accessories.push(osData.accessories_received.outro);
    doc.text(accessories.length > 0 ? accessories.join(', ') : 'Nenhum', 15, yPos);
    yPos += 10;

    // ---- Checklist: only problems, to keep it emphatic ----
    ensureSpace(15);
    const checklistGroups: [string, ChecklistItem[]][] = [
        ['Estado Físico', osData.physical_condition],
        ['Condição de Funcionamento', osData.operating_condition],
        ['Testes Técnicos', osData.technical_tests],
    ];
    const anyDefect = checklistGroups.some(([, items]) => (items || []).some(i => i.status === 'defect'));

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(0);
    doc.text('Problemas Identificados no Checklist', 15, yPos);
    yPos += 6;

    if (!anyDefect) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        doc.setTextColor(90);
        doc.text('Nenhum problema identificado no checklist de entrada.', 15, yPos);
        doc.setTextColor(0);
        yPos += 10;
    } else {
        const labelColWidth = 75;
        for (const [title, items] of checklistGroups) {
            const defects = (items || []).filter(i => i.status === 'defect');
            if (defects.length === 0) continue;
            ensureSpace(20);
            autoTable(doc, {
                startY: yPos,
                head: [[title, 'Observação']],
                body: defects.map(item => [item.label, item.observation || '-']),
                theme: 'striped',
                headStyles: { fillColor: darkGray, textColor: 255 },
                styles: { fontSize: 8 },
                columnStyles: { 0: { cellWidth: labelColWidth } },
            });
            yPos = (doc as any).lastAutoTable.finalY + 8;
        }
    }

    // ---- Services performed ----
    if (osData.services && osData.services.length > 0) {
        ensureSpace(25);
        yPos = drawSectionBar(doc, 15, pageWidth - 30, yPos, 'Serviços');
        autoTable(doc, {
            startY: yPos,
            head: [['Descrição', 'Qtd', 'Preço', 'Total', 'Garantia']],
            body: osData.services.map(s => [
                s.description ? `${s.service_name}\n${s.description}` : s.service_name,
                String(s.quantity),
                formatCurrency(s.price),
                formatCurrency(s.quantity * s.price),
                formatWarrantyForClient(orderWarrantyDays) ?? '-',
            ]),
            theme: 'striped',
            headStyles: { fillColor: darkGray, textColor: 255 },
            styles: { fontSize: 8 },
        });
        yPos = (doc as any).lastAutoTable.finalY + 10;
    }

    // ---- Parts used ----
    if (osData.items && osData.items.length > 0) {
        ensureSpace(25);
        yPos = drawSectionBar(doc, 15, pageWidth - 30, yPos, 'Peças');
        autoTable(doc, {
            startY: yPos,
            head: [['Descrição', 'Qtd', 'Preço Unit.', 'Total', 'Garantia']],
            body: osData.items.map(i => [
                i.product_name,
                String(i.quantity),
                formatCurrency(i.unit_price),
                formatCurrency(i.quantity * i.unit_price),
                formatWarrantyForClient(i.warranty_days || orderWarrantyDays) ?? '-',
            ]),
            theme: 'striped',
            headStyles: { fillColor: darkGray, textColor: 255 },
            styles: { fontSize: 8 },
        });
        yPos = (doc as any).lastAutoTable.finalY + 10;
    }

    // ---- Financial summary ----
    const itemsTotal = (osData.items || []).reduce((sum, i) => sum + i.quantity * i.unit_price, 0);
    const servicesTotal = (osData.services || []).reduce((sum, s) => sum + s.quantity * s.price, 0);
    const hasFinance = itemsTotal > 0 || servicesTotal > 0 || (osData.freight || 0) > 0 || (osData.urgency_fee || 0) > 0 || (osData.discount_value || 0) > 0;

    if (hasFinance) {
        const { subtotal, discountAmount, total } = calculateOrderTotal({
            itemsTotal,
            servicesTotal,
            discountType: osData.discount_type || 'fixed',
            discountValue: osData.discount_value || 0,
            freight: osData.freight || 0,
            urgencyFee: osData.urgency_fee || 0,
        });

        ensureSpace(30);
        const financeRows: string[][] = [['Subtotal', formatCurrency(subtotal)]];
        if (discountAmount > 0) financeRows.push(['Desconto', `- ${formatCurrency(discountAmount)}`]);
        if ((osData.freight || 0) > 0) financeRows.push(['Frete', formatCurrency(osData.freight || 0)]);
        if ((osData.urgency_fee || 0) > 0) financeRows.push(['Taxa de Urgência', formatCurrency(osData.urgency_fee || 0)]);
        financeRows.push(['Total', formatCurrency(total)]);

        autoTable(doc, {
            startY: yPos,
            head: [['Resumo Financeiro', '']],
            body: financeRows,
            theme: 'grid',
            headStyles: { fillColor: darkGray, textColor: 255 },
            styles: { fontSize: 9 },
            didParseCell: (data) => {
                if (data.row.index === financeRows.length - 1) {
                    data.cell.styles.fontStyle = 'bold';
                    if (data.column.index === 1) data.cell.styles.textColor = brandColor;
                }
            },
        });
        yPos = (doc as any).lastAutoTable.finalY + 10;
    }

    // ---- Payment & warranty info ----
    const effectiveWarrantyDays = orderWarrantyDays;
    if (company?.pix_key || company?.bank_details || company?.warranty_text || effectiveWarrantyDays || isWarrantyReturn) {
        if (company?.pix_key || company?.bank_details) {
            ensureSpace(25);
            yPos = drawSectionBar(doc, 15, pageWidth - 30, yPos, 'Pagamento');
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(9);
            doc.setTextColor(0);
            if (company?.pix_key) {
                doc.text(`PIX: ${company.pix_key}`, 15, yPos);
                yPos += 5;
            }
            if (company?.bank_details) {
                const bankLines = doc.splitTextToSize(company.bank_details, pageWidth - 30);
                doc.text(bankLines, 15, yPos);
                yPos += bankLines.length * 5;
            }
            yPos += 5;
        }
        if (company?.warranty_text || effectiveWarrantyDays || isWarrantyReturn) {
            ensureSpace(20);
            yPos = drawSectionBar(doc, 15, pageWidth - 30, yPos, isWarrantyReturn ? 'Garantia (retorno)' : 'Garantia');
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(9);
            doc.setTextColor(0);
            doc.text(`Condições da garantia${formatWarrantyForClient(effectiveWarrantyDays) ? ` (${formatWarrantyForClient(effectiveWarrantyDays)})` : ''}:`, 15, yPos);
            yPos += 5;
            doc.setFont('helvetica', 'normal');
            if (osData.warranty_notes) {
                const notesLines = doc.splitTextToSize(osData.warranty_notes, pageWidth - 30);
                doc.text(notesLines, 15, yPos);
                yPos += notesLines.length * 5 + 2;
            }
            if (company?.warranty_text) {
                const warrantyLines = doc.splitTextToSize(company.warranty_text, pageWidth - 30);
                doc.text(warrantyLines, 15, yPos);
                yPos += warrantyLines.length * 5;
            }
            yPos += 5;
        }
    }

    // ---- Signatures: Client + Technician (side by side) ----
    const hasClientSig = !!osData.client_signature_url;
    const hasTechSig = !!company?.default_technician_signature_url;
    if (hasClientSig || hasTechSig) {
        ensureSpace(45);
        const sigColWidth = (pageWidth - 30 - 10) / 2;
        let clientEndY = yPos;
        let techEndY = yPos;

        if (hasClientSig) {
            clientEndY = await drawSignatureBlock(
                doc, 15, yPos, sigColWidth,
                'Assinatura do Cliente:', osData.client_signature_url!, customer?.name || '', osData.client_signed_at
            );
        }
        if (hasTechSig) {
            techEndY = await drawSignatureBlock(
                doc, 15 + sigColWidth + 10, yPos, sigColWidth,
                'Assinatura do Técnico Responsável:', company!.default_technician_signature_url!, technician?.name || ''
            );
        }
        yPos = Math.max(clientEndY, techEndY) + 4;
    }

    // ---- Photos, each tagged with its date ----
    const photos = (osData.photos || []).map(p => (typeof p === 'string' ? { url: p } : p));
    if (photos.length > 0) {
        doc.addPage();
        yPos = 20;

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(12);
        doc.setTextColor(brandColor[0], brandColor[1], brandColor[2]);
        doc.text('Fotos do Equipamento:', 15, yPos);
        yPos += 12;

        const photoWidth = 80;
        const photoHeight = 60;
        const gap = 10;
        let xPos = 15;

        for (const photo of photos) {
            try {
                const photoImg = await loadImage(photo.url);

                if (xPos + photoWidth > pageWidth - 15) {
                    xPos = 15;
                    yPos += photoHeight + 14;
                }

                if (yPos + photoHeight + 8 > pageHeight - 20) {
                    doc.addPage();
                    yPos = 20;
                    xPos = 15;
                }

                let finalWidth = photoWidth;
                let finalHeight = photoHeight;
                const ratio = photoImg.width / photoImg.height;

                if (ratio > photoWidth / photoHeight) {
                    finalHeight = photoWidth / ratio;
                } else {
                    finalWidth = photoHeight * ratio;
                }

                const xOffset = (photoWidth - finalWidth) / 2;
                const yOffset = (photoHeight - finalHeight) / 2;

                doc.addImage(photoImg.data, 'JPEG', xPos + xOffset, yPos + yOffset, finalWidth, finalHeight);

                if (photo.date) {
                    doc.setFontSize(7);
                    doc.setTextColor(120);
                    doc.text(new Date(photo.date).toLocaleDateString('pt-BR'), xPos + photoWidth / 2, yPos + photoHeight + 5, { align: 'center' });
                    doc.setTextColor(0);
                }

                xPos += photoWidth + gap;
            } catch (error) {
                console.error('Error loading photo for PDF:', error);
                doc.setDrawColor(200);
                doc.rect(xPos, yPos, photoWidth, photoHeight);
                doc.setFontSize(8);
                doc.setTextColor(150);
                doc.text('Erro ao carregar imagem', xPos + 5, yPos + photoHeight / 2);
                doc.setTextColor(0);
                xPos += photoWidth + gap;
            }
        }
    }

    // ---- Custom service clause (written by the shop, not auto-generated) ----
    if (company?.terms_text) {
        doc.addPage();
        yPos = 20;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(13);
        doc.setTextColor(brandColor[0], brandColor[1], brandColor[2]);
        doc.text('Cláusula de Serviço', 15, yPos);
        yPos += 8;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        doc.setTextColor(0);
        const termsLines = doc.splitTextToSize(company.terms_text, pageWidth - 30);
        doc.text(termsLines, 15, yPos);
    }

    // ---- Footer on every page ----
    const pageCount = doc.getNumberOfPages();
    const footerParts = [
        company?.company_name,
        company?.cnpj && `CNPJ: ${company.cnpj}`,
        company?.address,
        [company?.phone, company?.email].filter(Boolean).join(' · '),
    ].filter(Boolean) as string[];

    for (let i = 1; i <= pageCount; i++) {
        doc.setPage(i);
        doc.setDrawColor(220);
        doc.line(15, pageHeight - 18, pageWidth - 15, pageHeight - 18);
        doc.setFontSize(7);
        doc.setTextColor(120);
        doc.setFont('helvetica', 'normal');
        doc.text(footerParts.join('  |  '), 15, pageHeight - 13);
        doc.text(`Página ${i} de ${pageCount}`, pageWidth - 15, pageHeight - 13, { align: 'right' });
    }

    // Save PDF
    doc.save(`OS_${osData.os_number || '000'}_${(customer?.name || 'cliente').replace(/\s/g, '_')}.pdf`);
}

export async function generateSalesPDF(salesData: SalesData) {
    const doc = new jsPDF();
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    let yPos = 20;

    const customer = Array.isArray(salesData.customer) ? salesData.customer[0] : salesData.customer;
    const seller = Array.isArray(salesData.seller) ? salesData.seller[0] : salesData.seller;
    const company = salesData.company;

    const ensureSpace = (needed: number) => {
        if (yPos + needed > pageHeight - 22) {
            doc.addPage();
            yPos = 20;
        }
    };

    // ---- Header: logo + company block ----
    try {
        const logoImg = await loadImage('/logo-full.jpg');
        doc.addImage(logoImg.data, 'JPEG', 15, 10, 50, 20);
    } catch (error) {
        console.log('Logo not found, skipping');
    }

    doc.setFontSize(18);
    doc.setTextColor(brandColor[0], brandColor[1], brandColor[2]);
    doc.setFont('helvetica', 'bold');
    doc.text((company?.company_name || 'OSTECNICO').toUpperCase(), pageWidth - 15, 18, { align: 'right' });

    doc.setFontSize(10);
    doc.setTextColor(100);
    doc.setFont('helvetica', 'normal');
    doc.text('Pedido de Venda', pageWidth - 15, 24, { align: 'right' });

    let headerY = 30;
    doc.setFontSize(8);
    const companyLines = [
        company?.cnpj && `CNPJ: ${company.cnpj}`,
        company?.address,
        [company?.phone, company?.email].filter(Boolean).join('  ·  '),
    ].filter(Boolean) as string[];
    for (const line of companyLines) {
        const wrapped = doc.splitTextToSize(line, 100);
        doc.text(wrapped, pageWidth - 15, headerY, { align: 'right' });
        headerY += wrapped.length * 4;
    }

    yPos = Math.max(38, headerY + 4);
    doc.setDrawColor(220);
    doc.line(15, yPos, pageWidth - 15, yPos);
    yPos += 8;

    // ---- Title bar: sale number + date ----
    doc.setFillColor(240, 240, 240);
    doc.rect(15, yPos, pageWidth - 30, 11, 'F');
    doc.setTextColor(brandColor[0], brandColor[1], brandColor[2]);
    doc.setFontSize(15);
    doc.setFont('helvetica', 'bold');
    doc.text(`Pedido Nº ${salesData.sale_number || 'N/A'}`, 18, yPos + 7);
    doc.setTextColor(100);
    doc.setFontSize(9);
    doc.setFont('helvetica', 'normal');
    doc.text(
        `Data: ${salesData.sale_date ? new Date(salesData.sale_date + 'T00:00:00').toLocaleDateString('pt-BR') : 'N/A'}`,
        pageWidth - 18,
        yPos + 7,
        { align: 'right' }
    );
    yPos += 11 + 8;

    // ---- Client block (full width) ----
    const clientLines = [
        `Cliente: ${customer?.trade_name || customer?.company_name || customer?.name || 'N/A'}`,
        customer?.company_name && customer?.trade_name && `Razão Social: ${customer.company_name}`,
        customer?.cnpj && `CNPJ: ${customer.cnpj}`,
        customer?.state_registration && `Inscrição Estadual: ${customer.state_registration}`,
        customer?.municipal_registration && `Inscrição Municipal: ${customer.municipal_registration}`,
        customer?.cpf && `CPF: ${customer.cpf}`,
        customer?.phone && `Telefone: ${customer.phone}`,
        customer?.email && `E-mail: ${customer.email}`,
        customer?.address && `Endereço: ${customer.address}${customer?.number ? `, ${customer.number}` : ''}`,
        seller?.name && `Vendedor: ${seller.name}`,
    ].filter(Boolean) as string[];
    yPos = drawInfoBlock(doc, 15, yPos, pageWidth - 30, clientLines) + 6;

    // ---- Products ----
    ensureSpace(25);
    yPos = drawSectionBar(doc, 15, pageWidth - 30, yPos, 'Produtos');
    autoTable(doc, {
        startY: yPos,
        head: [['Descrição', 'Qtd', 'Preço Unit.', 'Total', 'Garantia']],
        body: salesData.items.map(i => [
            i.product_name,
            String(i.quantity),
            formatCurrency(i.unit_price),
            formatCurrency(i.quantity * i.unit_price),
            formatWarrantyForClient(i.warranty_days || salesData.warranty_days) ?? '-',
        ]),
        theme: 'striped',
        headStyles: { fillColor: darkGray, textColor: 255 },
        styles: { fontSize: 8 },
    });
    yPos = (doc as any).lastAutoTable.finalY + 10;

    // ---- Financial summary ----
    const itemsTotal = salesData.items.reduce((sum, i) => sum + i.quantity * i.unit_price, 0);
    const { subtotal, discountAmount, total } = calculateOrderTotal({
        itemsTotal,
        servicesTotal: 0,
        discountType: salesData.discount_type || 'fixed',
        discountValue: salesData.discount_value || 0,
        freight: salesData.freight || 0,
        urgencyFee: salesData.other_costs || 0,
    });

    ensureSpace(30);
    const financeRows: string[][] = [['Subtotal', formatCurrency(subtotal)]];
    if (discountAmount > 0) financeRows.push(['Desconto', `- ${formatCurrency(discountAmount)}`]);
    if ((salesData.freight || 0) > 0) financeRows.push(['Frete', formatCurrency(salesData.freight || 0)]);
    if ((salesData.other_costs || 0) > 0) financeRows.push(['Outras Despesas', formatCurrency(salesData.other_costs || 0)]);
    financeRows.push(['Total', formatCurrency(total)]);

    autoTable(doc, {
        startY: yPos,
        head: [['Resumo Financeiro', '']],
        body: financeRows,
        theme: 'grid',
        headStyles: { fillColor: darkGray, textColor: 255 },
        styles: { fontSize: 9 },
        didParseCell: (data) => {
            if (data.row.index === financeRows.length - 1) {
                data.cell.styles.fontStyle = 'bold';
                if (data.column.index === 1) data.cell.styles.textColor = brandColor;
            }
        },
    });
    yPos = (doc as any).lastAutoTable.finalY + 10;

    // ---- Payment status ----
    ensureSpace(15);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(0);
    doc.text(`Situação do Pagamento: ${PAYMENT_STATUS_CONFIG[(salesData.payment_status || 'nao_pago') as PaymentStatus].label}`, 15, yPos);
    yPos += 10;

    // ---- Payment & warranty info ----
    if (company?.pix_key || company?.bank_details || salesData.warranty_notes || salesData.warranty_days) {
        if (company?.pix_key || company?.bank_details) {
            ensureSpace(25);
            yPos = drawSectionBar(doc, 15, pageWidth - 30, yPos, 'Pagamento');
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(9);
            doc.setTextColor(0);
            if (company?.pix_key) {
                doc.text(`PIX: ${company.pix_key}`, 15, yPos);
                yPos += 5;
            }
            if (company?.bank_details) {
                const bankLines = doc.splitTextToSize(company.bank_details, pageWidth - 30);
                doc.text(bankLines, 15, yPos);
                yPos += bankLines.length * 5;
            }
            yPos += 5;
        }
        if (salesData.warranty_notes || salesData.warranty_days) {
            ensureSpace(20);
            yPos = drawSectionBar(doc, 15, pageWidth - 30, yPos, 'Garantia');
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(9);
            doc.setTextColor(0);
            doc.text(`Condições da garantia${formatWarrantyForClient(salesData.warranty_days) ? ` (${formatWarrantyForClient(salesData.warranty_days)})` : ''}:`, 15, yPos);
            yPos += 5;
            doc.setFont('helvetica', 'normal');
            if (salesData.warranty_notes) {
                const warrantyLines = doc.splitTextToSize(salesData.warranty_notes, pageWidth - 30);
                doc.text(warrantyLines, 15, yPos);
                yPos += warrantyLines.length * 5;
            }
            yPos += 5;
        }
    }

    // ---- Footer on every page ----
    const pageCount = doc.getNumberOfPages();
    const footerParts = [
        company?.company_name,
        company?.cnpj && `CNPJ: ${company.cnpj}`,
        company?.address,
        [company?.phone, company?.email].filter(Boolean).join(' · '),
    ].filter(Boolean) as string[];

    for (let i = 1; i <= pageCount; i++) {
        doc.setPage(i);
        doc.setDrawColor(220);
        doc.line(15, pageHeight - 18, pageWidth - 15, pageHeight - 18);
        doc.setFontSize(7);
        doc.setTextColor(120);
        doc.setFont('helvetica', 'normal');
        doc.text(footerParts.join('  |  '), 15, pageHeight - 13);
        doc.text(`Página ${i} de ${pageCount}`, pageWidth - 15, pageHeight - 13, { align: 'right' });
    }

    // Save PDF
    doc.save(`Venda_${salesData.sale_number || '000'}_${(customer?.name || 'cliente').replace(/\s/g, '_')}.pdf`);
}

export async function generateQuotePDF(quoteData: QuoteData) {
    const doc = new jsPDF();
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    let yPos = 20;

    const customer = Array.isArray(quoteData.customer) ? quoteData.customer[0] : quoteData.customer;
    const company = quoteData.company;
    // Garantia padrão da loja; cada produto usa a sua (do cadastro) quando tiver.
    const quoteWarrantyDays = company?.warranty_days;

    const ensureSpace = (needed: number) => {
        if (yPos + needed > pageHeight - 22) {
            doc.addPage();
            yPos = 20;
        }
    };

    // ---- Header: logo + company block ----
    try {
        const logoImg = await loadImage('/logo-full.jpg');
        doc.addImage(logoImg.data, 'JPEG', 15, 10, 50, 20);
    } catch (error) {
        console.log('Logo not found, skipping');
    }

    doc.setFontSize(18);
    doc.setTextColor(brandColor[0], brandColor[1], brandColor[2]);
    doc.setFont('helvetica', 'bold');
    doc.text((company?.company_name || 'OSTECNICO').toUpperCase(), pageWidth - 15, 18, { align: 'right' });

    doc.setFontSize(10);
    doc.setTextColor(100);
    doc.setFont('helvetica', 'normal');
    doc.text('Orçamento', pageWidth - 15, 24, { align: 'right' });

    let headerY = 30;
    doc.setFontSize(8);
    const companyLines = [
        company?.cnpj && `CNPJ: ${company.cnpj}`,
        company?.address,
        [company?.phone, company?.email].filter(Boolean).join('  ·  '),
    ].filter(Boolean) as string[];
    for (const line of companyLines) {
        const wrapped = doc.splitTextToSize(line, 100);
        doc.text(wrapped, pageWidth - 15, headerY, { align: 'right' });
        headerY += wrapped.length * 4;
    }

    yPos = Math.max(38, headerY + 4);
    doc.setDrawColor(220);
    doc.line(15, yPos, pageWidth - 15, yPos);
    yPos += 8;

    // ---- Title bar: quote number + date + validity ----
    doc.setFillColor(240, 240, 240);
    doc.rect(15, yPos, pageWidth - 30, 11, 'F');
    doc.setTextColor(brandColor[0], brandColor[1], brandColor[2]);
    doc.setFontSize(15);
    doc.setFont('helvetica', 'bold');
    doc.text(`Orçamento Nº ${quoteData.quote_number || 'N/A'}`, 18, yPos + 7);
    doc.setTextColor(100);
    doc.setFontSize(9);
    doc.setFont('helvetica', 'normal');
    const dateLabel = quoteData.valid_until
        ? `Data: ${new Date(quoteData.quote_date + 'T00:00:00').toLocaleDateString('pt-BR')}  ·  Válido até: ${new Date(quoteData.valid_until + 'T00:00:00').toLocaleDateString('pt-BR')}`
        : `Data: ${quoteData.quote_date ? new Date(quoteData.quote_date + 'T00:00:00').toLocaleDateString('pt-BR') : 'N/A'}`;
    doc.text(dateLabel, pageWidth - 18, yPos + 7, { align: 'right' });
    yPos += 11 + 8;

    // ---- Client block (full width) ----
    const clientLines = [
        `Cliente: ${customer?.trade_name || customer?.company_name || customer?.name || 'N/A'}`,
        customer?.company_name && customer?.trade_name && `Razão Social: ${customer.company_name}`,
        customer?.cnpj && `CNPJ: ${customer.cnpj}`,
        customer?.cpf && `CPF: ${customer.cpf}`,
        customer?.phone && `Telefone: ${customer.phone}`,
        customer?.email && `E-mail: ${customer.email}`,
        customer?.address && `Endereço: ${customer.address}${customer?.number ? `, ${customer.number}` : ''}`,
        quoteData.equipment && `Equipamento: ${quoteData.equipment}`,
    ].filter(Boolean) as string[];
    yPos = drawInfoBlock(doc, 15, yPos, pageWidth - 30, clientLines) + 6;

    // ---- Notes ----
    if (quoteData.notes) {
        ensureSpace(20);
        doc.setTextColor(0);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10);
        doc.text('Observações:', 15, yPos);
        yPos += 5;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        const notesLines = doc.splitTextToSize(quoteData.notes, pageWidth - 30);
        doc.text(notesLines, 15, yPos);
        yPos += notesLines.length * 5 + 8;
    }

    // ---- Services ----
    if (quoteData.services && quoteData.services.length > 0) {
        ensureSpace(25);
        yPos = drawSectionBar(doc, 15, pageWidth - 30, yPos, 'Serviços');
        autoTable(doc, {
            startY: yPos,
            head: [['Descrição', 'Qtd', 'Preço', 'Total', 'Garantia']],
            body: quoteData.services.map(s => [
                s.description ? `${s.service_name}\n${s.description}` : s.service_name,
                String(s.quantity),
                formatCurrency(s.price),
                formatCurrency(s.quantity * s.price),
                formatWarrantyForClient(quoteWarrantyDays) ?? '-',
            ]),
            theme: 'striped',
            headStyles: { fillColor: darkGray, textColor: 255 },
            styles: { fontSize: 8 },
        });
        yPos = (doc as any).lastAutoTable.finalY + 10;
    }

    // ---- Products ----
    if (quoteData.items && quoteData.items.length > 0) {
        ensureSpace(25);
        yPos = drawSectionBar(doc, 15, pageWidth - 30, yPos, 'Produtos');
        autoTable(doc, {
            startY: yPos,
            head: [['Descrição', 'Qtd', 'Preço Unit.', 'Total', 'Garantia']],
            body: quoteData.items.map(i => [
                i.product_name,
                String(i.quantity),
                formatCurrency(i.unit_price),
                formatCurrency(i.quantity * i.unit_price),
                formatWarrantyForClient(i.warranty_days || quoteWarrantyDays) ?? '-',
            ]),
            theme: 'striped',
            headStyles: { fillColor: darkGray, textColor: 255 },
            styles: { fontSize: 8 },
        });
        yPos = (doc as any).lastAutoTable.finalY + 10;
    }

    // ---- Financial summary ----
    const itemsTotal = (quoteData.items || []).reduce((sum, i) => sum + i.quantity * i.unit_price, 0);
    const servicesTotal = (quoteData.services || []).reduce((sum, s) => sum + s.quantity * s.price, 0);
    const { subtotal, discountAmount, total } = calculateOrderTotal({
        itemsTotal,
        servicesTotal,
        discountType: quoteData.discount_type || 'fixed',
        discountValue: quoteData.discount_value || 0,
        freight: quoteData.other_costs || 0,
        urgencyFee: 0,
    });

    ensureSpace(30);
    const financeRows: string[][] = [['Subtotal', formatCurrency(subtotal)]];
    if (discountAmount > 0) financeRows.push(['Desconto', `- ${formatCurrency(discountAmount)}`]);
    if ((quoteData.other_costs || 0) > 0) financeRows.push(['Outras Despesas', formatCurrency(quoteData.other_costs || 0)]);
    financeRows.push(['Total', formatCurrency(total)]);

    autoTable(doc, {
        startY: yPos,
        head: [['Resumo Financeiro', '']],
        body: financeRows,
        theme: 'grid',
        headStyles: { fillColor: darkGray, textColor: 255 },
        styles: { fontSize: 9 },
        didParseCell: (data) => {
            if (data.row.index === financeRows.length - 1) {
                data.cell.styles.fontStyle = 'bold';
                if (data.column.index === 1) data.cell.styles.textColor = brandColor;
            }
        },
    });
    yPos = (doc as any).lastAutoTable.finalY + 10;

    // ---- Footer on every page ----
    const pageCount = doc.getNumberOfPages();
    const footerParts = [
        company?.company_name,
        company?.cnpj && `CNPJ: ${company.cnpj}`,
        company?.address,
        [company?.phone, company?.email].filter(Boolean).join(' · '),
    ].filter(Boolean) as string[];

    for (let i = 1; i <= pageCount; i++) {
        doc.setPage(i);
        doc.setDrawColor(220);
        doc.line(15, pageHeight - 18, pageWidth - 15, pageHeight - 18);
        doc.setFontSize(7);
        doc.setTextColor(120);
        doc.setFont('helvetica', 'normal');
        doc.text(footerParts.join('  |  '), 15, pageHeight - 13);
        doc.text(`Página ${i} de ${pageCount}`, pageWidth - 15, pageHeight - 13, { align: 'right' });
    }

    // Save PDF
    doc.save(`Orcamento_${quoteData.quote_number || '000'}_${(customer?.name || 'cliente').replace(/\s/g, '_')}.pdf`);
}

type CashFlowPDFRow = {
    origin: 'os' | 'venda' | 'cash';
    label: string;
    category: string | null;
    party: string;
    date: string;
    payment_status?: PaymentStatus;
    amount: number; // signed: positive entrada, negative saída
};

type CashFlowPDFData = {
    periodLabel: string;
    filterNote?: string | null;
    entradas: number;
    saidas: number;
    saldo: number;
    rows: CashFlowPDFRow[];
    company?: CompanyInfo;
};

export async function generateCashFlowPDF(data: CashFlowPDFData) {
    const doc = new jsPDF();
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    let yPos = 20;
    const company = data.company;

    // ---- Header: logo + company block ----
    try {
        const logoImg = await loadImage('/logo-full.jpg');
        doc.addImage(logoImg.data, 'JPEG', 15, 10, 50, 20);
    } catch (error) {
        console.log('Logo not found, skipping');
    }

    doc.setFontSize(18);
    doc.setTextColor(brandColor[0], brandColor[1], brandColor[2]);
    doc.setFont('helvetica', 'bold');
    doc.text((company?.company_name || 'OSTECNICO').toUpperCase(), pageWidth - 15, 18, { align: 'right' });

    doc.setFontSize(10);
    doc.setTextColor(100);
    doc.setFont('helvetica', 'normal');
    doc.text('Fluxo de Caixa', pageWidth - 15, 24, { align: 'right' });

    let headerY = 30;
    doc.setFontSize(8);
    const companyLines = [
        company?.cnpj && `CNPJ: ${company.cnpj}`,
        company?.address,
        [company?.phone, company?.email].filter(Boolean).join('  ·  '),
    ].filter(Boolean) as string[];
    for (const line of companyLines) {
        const wrapped = doc.splitTextToSize(line, 100);
        doc.text(wrapped, pageWidth - 15, headerY, { align: 'right' });
        headerY += wrapped.length * 4;
    }

    yPos = Math.max(38, headerY + 4);
    doc.setDrawColor(220);
    doc.line(15, yPos, pageWidth - 15, yPos);
    yPos += 8;

    // ---- Title bar: period ----
    doc.setFillColor(240, 240, 240);
    doc.rect(15, yPos, pageWidth - 30, 11, 'F');
    doc.setTextColor(brandColor[0], brandColor[1], brandColor[2]);
    doc.setFontSize(15);
    doc.setFont('helvetica', 'bold');
    doc.text(data.periodLabel, 18, yPos + 7);
    if (data.filterNote) {
        doc.setTextColor(100);
        doc.setFontSize(9);
        doc.setFont('helvetica', 'normal');
        doc.text(data.filterNote, pageWidth - 18, yPos + 7, { align: 'right' });
    }
    yPos += 11 + 8;

    // ---- Summary ----
    autoTable(doc, {
        startY: yPos,
        head: [['Entradas', 'Saídas', 'Saldo']],
        body: [[formatCurrency(data.entradas), `- ${formatCurrency(data.saidas)}`, formatCurrency(data.saldo)]],
        theme: 'grid',
        headStyles: { fillColor: darkGray, textColor: 255, halign: 'center' },
        styles: { fontSize: 10, halign: 'center', fontStyle: 'bold' },
        didParseCell: (cellData) => {
            if (cellData.section === 'body') {
                if (cellData.column.index === 0) cellData.cell.styles.textColor = [16, 150, 80];
                if (cellData.column.index === 1) cellData.cell.styles.textColor = [220, 60, 60];
                if (cellData.column.index === 2) cellData.cell.styles.textColor = brandColor;
            }
        },
    });
    yPos = (doc as any).lastAutoTable.finalY + 8;

    // ---- Lançamentos ----
    yPos = drawSectionBar(doc, 15, pageWidth - 30, yPos, 'Lançamentos');
    autoTable(doc, {
        startY: yPos,
        head: [['Origem', 'Categoria', 'Cliente/Fornecedor', 'Data', 'Pagamento', 'Valor']],
        body: data.rows.map(r => [
            r.label,
            r.category || '-',
            r.party,
            new Date(r.date + 'T00:00:00').toLocaleDateString('pt-BR'),
            r.payment_status ? PAYMENT_STATUS_CONFIG[r.payment_status].label : '-',
            `${r.amount >= 0 ? '' : '- '}${formatCurrency(Math.abs(r.amount))}`,
        ]),
        theme: 'striped',
        headStyles: { fillColor: darkGray, textColor: 255 },
        styles: { fontSize: 8 },
        columnStyles: { 5: { halign: 'right' } },
        didParseCell: (cellData) => {
            if (cellData.section === 'body' && cellData.column.index === 5) {
                cellData.cell.styles.textColor = data.rows[cellData.row.index].amount >= 0 ? [16, 150, 80] : [220, 60, 60];
            }
        },
    });
    yPos = (doc as any).lastAutoTable.finalY + 10;

    // ---- Footer on every page ----
    const pageCount = doc.getNumberOfPages();
    const footerParts = [
        company?.company_name,
        company?.cnpj && `CNPJ: ${company.cnpj}`,
        company?.address,
        [company?.phone, company?.email].filter(Boolean).join(' · '),
    ].filter(Boolean) as string[];

    for (let i = 1; i <= pageCount; i++) {
        doc.setPage(i);
        doc.setDrawColor(220);
        doc.line(15, pageHeight - 18, pageWidth - 15, pageHeight - 18);
        doc.setFontSize(7);
        doc.setTextColor(120);
        doc.setFont('helvetica', 'normal');
        doc.text(footerParts.join('  |  '), 15, pageHeight - 13);
        doc.text(`Página ${i} de ${pageCount}`, pageWidth - 15, pageHeight - 13, { align: 'right' });
    }

    // Save PDF
    doc.save(`Fluxo_de_Caixa_${data.periodLabel.replace(/\s/g, '_')}.pdf`);
}

function drawSectionBar(doc: jsPDF, x: number, width: number, y: number, title: string): number {
    doc.setFillColor(240, 240, 240);
    doc.rect(x, y, width, 7, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(60);
    doc.text(title.toUpperCase(), x + 3, y + 5);
    doc.setTextColor(0);
    return y + 7 + 5;
}

function drawFieldGrid(doc: jsPDF, x: number, y: number, colWidth: number, fields: [string, string][]): number {
    let curY = y;
    for (let i = 0; i < fields.length; i += 2) {
        const rowFields = fields.slice(i, i + 2);
        const wrappedPerCol = rowFields.map(([, value]) => doc.splitTextToSize(value || '-', colWidth - 4));
        const maxLines = Math.max(...wrappedPerCol.map(w => w.length));

        rowFields.forEach(([label], idx) => {
            const colX = x + idx * (colWidth + 10);
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(7.5);
            doc.setTextColor(120);
            doc.text(label.toUpperCase(), colX, curY);
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(9.5);
            doc.setTextColor(30);
            doc.text(wrappedPerCol[idx], colX, curY + 4.5);
        });
        curY += 4.5 + maxLines * 4.5 + 3;
    }
    doc.setTextColor(0);
    return curY + 2;
}

async function drawSignatureBlock(
    doc: jsPDF, x: number, y: number, maxWidth: number,
    label: string, imageUrl: string, name: string, signedAt?: string
): Promise<number> {
    let curY = y;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(0);
    doc.text(label, x, curY);
    curY += 4;

    const sigHeight = 25;
    let lineWidth = Math.min(maxWidth, 75);
    try {
        const sigImg = await loadImage(imageUrl);
        const sigWidth = Math.min(maxWidth, sigHeight * (sigImg.width / sigImg.height));
        doc.addImage(sigImg.data, 'PNG', x, curY, sigWidth, sigHeight);
        lineWidth = Math.min(maxWidth, Math.max(sigWidth, 60));
    } catch (error) {
        console.error('Error loading signature image:', error);
    }
    curY += sigHeight + 2;

    doc.setDrawColor(150);
    doc.line(x, curY, x + lineWidth, curY);
    curY += 5;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(0);
    doc.text(name, x, curY);
    if (signedAt) {
        doc.setFontSize(8);
        doc.setTextColor(120);
        doc.text(`Assinado em ${new Date(signedAt).toLocaleString('pt-BR')}`, x, curY + 4);
        doc.setTextColor(0);
        curY += 4;
    }
    return curY + 8;
}

function drawInfoBlock(doc: jsPDF, x: number, y: number, maxWidth: number, lines: string[]): number {
    let curY = y;
    doc.setFontSize(9);
    for (const [index, line] of lines.entries()) {
        doc.setFont('helvetica', index === 0 ? 'bold' : 'normal');
        doc.setTextColor(index === 0 ? 0 : 90);
        const wrapped = doc.splitTextToSize(line, maxWidth);
        doc.text(wrapped, x, curY);
        curY += wrapped.length * 4.5;
    }
    doc.setTextColor(0);
    return curY;
}

function getStatusLabel(status: string): string {
    return getStatusConfig(status).label;
}

function loadImage(url: string): Promise<{ data: string; width: number; height: number }> {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = 'Anonymous'; // Critical for loading images from other domains (Supabase)

        const timeout = setTimeout(() => {
            reject(new Error('Image load timed out'));
        }, 5000); // 5 second timeout

        img.onload = () => {
            clearTimeout(timeout);
            const canvas = document.createElement('canvas');
            canvas.width = img.width;
            canvas.height = img.height;
            const ctx = canvas.getContext('2d');
            if (ctx) {
                // Fill white first: JPEG has no alpha channel, so transparent
                // pixels (e.g. signature PNGs) would otherwise render as black.
                ctx.fillStyle = '#FFFFFF';
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                ctx.drawImage(img, 0, 0);
                resolve({
                    data: canvas.toDataURL('image/jpeg', 0.9), // 0.9 quality
                    width: img.width,
                    height: img.height
                });
            } else {
                reject(new Error('Could not get canvas context'));
            }
        };
        img.onerror = (e) => {
            clearTimeout(timeout);
            reject(e);
        };
        img.src = url;
    });
}
