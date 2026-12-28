import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import toast from 'react-hot-toast';
import { Plus, Package, Edit2, Search, Trash2, AlertTriangle } from 'lucide-react';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Card } from '../components/ui/Card';
import { DropdownMenu } from '../components/ui/DropdownMenu';
import { ImageUpload } from '../components/ImageUpload';
import { ImageViewer } from '../components/ImageViewer';
import { supabase } from '../lib/supabase';
import { useAuth } from '../contexts/AuthContext';
import { matchesSearchFields, normalizeText } from '../lib/search';

import { useCloseOnBack } from '../hooks/useCloseOnBack';
const productSchema = z.object({
    name: z.string().min(2, 'Nome deve ter pelo menos 2 caracteres'),
    sku: z.string().optional(),
    category: z.string().optional(),
    unit: z.string().min(1, 'Informe a unidade'),
    // NCM (8 dígitos, exigido na NF-e). Aceita "8504.40.10" e guarda só os dígitos.
    ncm: z.string().optional().refine((v) => !v || v.replace(/\D/g, '').length === 8, 'NCM deve ter 8 dígitos'),
    // Aba Tributação: dados que vão para a NF-e (itens da nota)
    origem: z.coerce.number().int().min(0).max(8),
    cest: z.string().optional().refine((v) => !v || v.replace(/\D/g, '').length === 7, 'CEST deve ter 7 dígitos'),
    gtin: z.string().optional().refine(
        (v) => !v || [8, 12, 13, 14].includes(v.replace(/\D/g, '').length),
        'GTIN/EAN deve ter 8, 12, 13 ou 14 dígitos',
    ),
    tributos_pct: z.coerce.number().min(0, 'Valor inválido').max(100, 'Máximo 100%').optional(),
    cost_price: z.coerce.number().min(0, 'Valor inválido'),
    sale_price: z.coerce.number().min(0, 'Valor inválido'),
    stock_quantity: z.coerce.number().int('Deve ser um número inteiro'),
    min_stock_alert: z.coerce.number().int('Deve ser um número inteiro').min(0),
    // Cadastro pede em meses (mais natural pro lojista); convertido pra dias
    // só na hora de salvar, já que warranty_days (dias) é o que todo o resto
    // do app (OS, Venda, PDF) espera.
    warranty_months: z.coerce.number().int('Deve ser um número inteiro').min(0, 'Valor inválido').optional(),
});

type ProductFormInput = z.input<typeof productSchema>;
type ProductForm = z.output<typeof productSchema>;

type Product = Omit<ProductForm, 'warranty_months'> & { id: string; photos?: string[]; warranty_days: number | null };

export default function Products() {
    const { tenantId } = useAuth();
    const location = useLocation();
    const [isFormOpen, setIsFormOpen] = useState(false);
    // Voltar do celular/navegador fecha o formulário em vez de sair da tela.
    useCloseOnBack(isFormOpen, () => handleCancel());
    const [editingId, setEditingId] = useState<string | null>(null);
    const [products, setProducts] = useState<Product[]>([]);
    const [searchTerm, setSearchTerm] = useState(() => (location.state as any)?.prefillSearch || '');
    const [newImages, setNewImages] = useState<File[]>([]);
    const [existingPhotos, setExistingPhotos] = useState<string[]>([]);
    const { register, handleSubmit, setValue, reset, formState: { errors } } = useForm<ProductFormInput, any, ProductForm>({
        resolver: zodResolver(productSchema),
        defaultValues: { unit: 'un', cost_price: 0, sale_price: 0, stock_quantity: 0, min_stock_alert: 0, origem: 0, tributos_pct: 0 },
    });
    const [tab, setTab] = useState<'geral' | 'tributacao'>('geral');

    useEffect(() => {
        if (tenantId) fetchProducts();
    }, [tenantId]);

    const fetchProducts = async () => {
        if (!tenantId) return;

        const { data, error } = await supabase
            .from('products')
            .select('*')
            .eq('user_id', tenantId)
            .order('created_at', { ascending: false });

        if (error) console.error('Error fetching products:', error);
        else setProducts(data || []);
    };

    const handleEdit = (product: Product) => {
        setEditingId(product.id);
        setValue('name', product.name);
        setValue('sku', product.sku);
        setValue('category', product.category);
        setValue('unit', product.unit);
        setValue('ncm', product.ncm ?? '');
        setValue('origem', product.origem ?? 0);
        setValue('cest', product.cest ?? '');
        setValue('gtin', product.gtin ?? '');
        setValue('tributos_pct', product.tributos_pct ?? 0);
        setTab('geral');
        setValue('cost_price', product.cost_price);
        setValue('sale_price', product.sale_price);
        setValue('stock_quantity', product.stock_quantity);
        setValue('min_stock_alert', product.min_stock_alert);
        setValue('warranty_months', product.warranty_days ? Math.round(product.warranty_days / 30) : undefined);
        setExistingPhotos(product.photos || []);
        setIsFormOpen(true);
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    const handleCancel = () => {
        setIsFormOpen(false);
        setEditingId(null);
        setNewImages([]);
        setExistingPhotos([]);
        reset({ unit: 'un', cost_price: 0, sale_price: 0, stock_quantity: 0, min_stock_alert: 0, origem: 0, tributos_pct: 0 });
        setTab('geral');
    };

    // Se o salvamento falhar por um campo da aba Tributação, mostra essa aba para o erro ficar visível.
    const onInvalid = (errs: Record<string, unknown>) => {
        const fiscal = ['ncm', 'origem', 'cest', 'gtin', 'tributos_pct'];
        const general = Object.keys(errs).some((k) => !fiscal.includes(k));
        if (Object.keys(errs).length) setTab(general ? 'geral' : 'tributacao');
    };

    const uploadFile = async (file: File) => {
        const fileExt = file.name.split('.').pop();
        const fileName = `${Math.random()}.${fileExt}`;

        const { error: uploadError } = await supabase.storage.from('os-images').upload(fileName, file);
        if (uploadError) throw uploadError;

        const { data } = supabase.storage.from('os-images').getPublicUrl(fileName);
        return data.publicUrl;
    };

    const onSubmit = async (data: ProductForm) => {
        if (!tenantId) return;
        if (editingId && !confirm('Tem certeza que deseja atualizar este produto?')) return;

        // Catch a duplicate name before hitting the DB, so the error names the
        // conflicting product instead of a generic constraint-violation message
        // — same pattern as the CPF/CNPJ duplicate check in Customers.tsx.
        // Accent/case/whitespace-insensitive (normalizeText), so "Fonte Dell"
        // and "fonte  dell" count as the same name.
        const duplicate = products.find(p => p.id !== editingId && normalizeText(p.name) === normalizeText(data.name));
        if (duplicate) {
            toast.error(`Já existe um produto cadastrado com esse nome: "${duplicate.name}"`);
            return;
        }

        try {
            const newPhotoUrls = await Promise.all(newImages.map(uploadFile));
            const photos = [...existingPhotos, ...newPhotoUrls];
            const { warranty_months, ...rest } = data;
            const row = {
                ...rest,
                ncm: rest.ncm ? rest.ncm.replace(/\D/g, '') : null,
                cest: rest.cest ? rest.cest.replace(/\D/g, '') : null,
                gtin: rest.gtin ? rest.gtin.replace(/\D/g, '') : null,
                tributos_pct: rest.tributos_pct ?? 0,
                warranty_days: warranty_months ? warranty_months * 30 : null,
            };

            if (editingId) {
                const { error } = await supabase
                    .from('products')
                    .update({ ...row, photos })
                    .eq('id', editingId)
                    .eq('user_id', tenantId);

                if (error) throw error;
                toast.success('Produto atualizado com sucesso!');
            } else {
                const { error } = await supabase
                    .from('products')
                    .insert([{ ...row, photos, user_id: tenantId }]);

                if (error) throw error;
                toast.success('Produto salvo com sucesso!');
            }

            handleCancel();
            fetchProducts();
        } catch (error: any) {
            if (error.code === '23505') {
                toast.error('Já existe um produto cadastrado com esse nome.');
            } else {
                toast.error('Erro ao salvar produto: ' + error.message);
            }
        }
    };

    const handleDelete = async (id: string, name: string) => {
        if (!tenantId || !confirm(`Tem certeza que deseja excluir "${name}"?`)) return;

        try {
            const { error } = await supabase
                .from('products')
                .delete()
                .eq('id', id)
                .eq('user_id', tenantId);

            if (error) throw error;
            toast.success('Produto excluído com sucesso!');
            fetchProducts();
        } catch (error: any) {
            toast.error('Erro ao excluir produto: ' + error.message);
        }
    };

    const filteredProducts = products.filter(product =>
        matchesSearchFields([product.name, product.sku, product.category], searchTerm)
    );

    const isLowStock = (p: Product) => p.stock_quantity <= p.min_stock_alert;

    return (
        <div className="space-y-6">
            <div className="sticky top-0 z-30 flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white/95 backdrop-blur-sm py-3 border-b border-gray-100 -mx-2 px-2 sm:-mx-0 sm:px-0">
                <div>
                    <h2 className="text-2xl font-bold text-dark">Produtos / Estoque</h2>
                    <p className="text-gray-500">Gerencie peças, preços e quantidade em estoque</p>
                </div>
                <Button onClick={() => {
                    if (isFormOpen) handleCancel();
                    else setIsFormOpen(true);
                }}>
                    {isFormOpen ? 'Cancelar' : <><Plus className="w-4 h-4 mr-2" /> Novo Produto</>}
                </Button>
            </div>

            {isFormOpen && (
                <Card className="animate-in fade-in slide-in-from-top-4 duration-300">
                    <div className="mb-4 pb-4 border-b border-gray-100">
                        <h3 className="font-semibold text-lg text-primary-cyan">
                            {editingId ? 'Editar Produto' : 'Novo Produto'}
                        </h3>
                    </div>
                    <form onSubmit={handleSubmit(onSubmit, onInvalid)} className="space-y-4">
                        <div className="flex gap-1 border-b border-gray-200">
                            {([['geral', 'Geral'], ['tributacao', 'Tributação']] as const).map(([key, label]) => (
                                <button
                                    key={key}
                                    type="button"
                                    onClick={() => setTab(key)}
                                    className={`px-4 py-2 text-sm font-medium -mb-px border-b-2 transition-colors ${tab === key
                                        ? 'border-primary-green text-primary-green'
                                        : 'border-transparent text-gray-500 hover:text-gray-700'}`}
                                >
                                    {label}
                                    {key === 'tributacao' && (errors.ncm || errors.cest || errors.gtin || errors.tributos_pct) && (
                                        <span className="ml-1 text-red-500">•</span>
                                    )}
                                </button>
                            ))}
                        </div>

                        {/* Aba Tributação: escondida com `hidden` (não desmontada) para os campos seguirem registrados no form. */}
                        <div className={tab === 'tributacao' ? 'space-y-4' : 'hidden'}>
                            <p className="text-sm text-gray-500">
                                Dados fiscais que vão para a NF-e deste produto. Preencha o NCM antes de emitir; o resto é opcional.
                            </p>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <div className="space-y-1">
                                    <label className="block text-sm font-medium text-dark-lighter">Origem</label>
                                    <select
                                        {...register('origem')}
                                        className="w-full px-4 py-2 rounded-xl border border-gray-200 bg-white focus:outline-none focus:ring-2 focus:ring-primary-green/50 focus:border-primary-green"
                                    >
                                        <option value={0}>0 - Nacional (exceto as dos códigos 3, 4, 5 e 8)</option>
                                        <option value={1}>1 - Estrangeira, importação direta</option>
                                        <option value={2}>2 - Estrangeira, adquirida no mercado interno</option>
                                        <option value={3}>3 - Nacional, importação entre 40% e 70%</option>
                                        <option value={4}>4 - Nacional, processos produtivos básicos</option>
                                        <option value={5}>5 - Nacional, importação até 40%</option>
                                        <option value={6}>6 - Estrangeira, importação direta, sem similar nacional</option>
                                        <option value={7}>7 - Estrangeira, mercado interno, sem similar nacional</option>
                                        <option value={8}>8 - Nacional, importação superior a 70%</option>
                                    </select>
                                    {errors.origem && <p className="mt-1 text-xs text-red-500">{errors.origem.message}</p>}
                                </div>
                                <Input label="NCM" {...register('ncm')} placeholder="Ex: 8504.40.10" error={errors.ncm?.message} />
                                <Input label="CEST" {...register('cest')} placeholder="7 dígitos (só se o produto tiver)" error={errors.cest?.message} />
                                <Input label="GTIN / EAN" {...register('gtin')} placeholder="Vazio = sem GTIN" error={errors.gtin?.message} />
                                <Input label="% Tributos (aproximado)" type="number" step="0.01" {...register('tributos_pct')} error={errors.tributos_pct?.message} />
                            </div>
                            <p className="text-xs text-gray-500">
                                Peça importada comprada de fornecedor no Brasil costuma ser origem 2. Na dúvida, confirme com o contador.
                            </p>
                        </div>

                        <div className={tab === 'geral' ? 'space-y-4' : 'hidden'}>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <Input label="Nome do Produto" {...register('name')} error={errors.name?.message} />
                            <Input label="SKU / Código" {...register('sku')} />
                            <Input label="Categoria" {...register('category')} placeholder="Ex: Peças, Cabos, Baterias..." />
                            <Input label="Unidade" {...register('unit')} placeholder="un, pç, m..." error={errors.unit?.message} />
                            <Input label="Preço de Custo (R$)" type="number" step="0.01" {...register('cost_price')} error={errors.cost_price?.message} />
                            <Input label="Preço de Venda (R$)" type="number" step="0.01" {...register('sale_price')} error={errors.sale_price?.message} />
                            <Input label="Quantidade em Estoque" type="number" {...register('stock_quantity')} error={errors.stock_quantity?.message} />
                            <Input label="Alerta de Estoque Mínimo" type="number" {...register('min_stock_alert')} error={errors.min_stock_alert?.message} />
                            <Input
                                label="Garantia Padrão (meses)"
                                type="number"
                                placeholder="Ex: 3, 12... deixe em branco p/ usar a garantia padrão da OS"
                                {...register('warranty_months')}
                                error={errors.warranty_months?.message}
                            />
                        </div>

                        <div>
                            <label className="text-sm font-medium text-gray-600 mb-2 block">Fotos do Produto</label>
                            {existingPhotos.length > 0 && (
                                <div className="mb-3">
                                    <ImageViewer images={existingPhotos} />
                                </div>
                            )}
                            <ImageUpload onImagesChange={setNewImages} />
                        </div>
                        </div>

                        <div className="flex justify-end gap-3 pt-4">
                            <Button type="button" variant="outline" onClick={handleCancel}>Cancelar</Button>
                            <Button type="submit">{editingId ? 'Salvar Alterações' : 'Salvar Produto'}</Button>
                        </div>
                    </form>
                </Card>
            )}

            <Card className="p-0 overflow-hidden">
                <div className="p-4 border-b border-gray-100 bg-gray-50/50 flex items-center gap-3">
                    <Search className="w-5 h-5 text-gray-400" />
                    <input
                        type="text"
                        placeholder="Buscar por nome, SKU ou categoria..."
                        className="bg-transparent border-none focus:outline-none w-full text-sm"
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                    />
                </div>

                {/* Desktop Table */}
                <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-sm text-left">
                        <thead className="text-xs text-gray-700 uppercase bg-gray-50">
                            <tr>
                                <th className="px-6 py-3">Produto</th>
                                <th className="px-6 py-3">Categoria</th>
                                <th className="px-6 py-3">Preço Venda</th>
                                <th className="px-6 py-3">Estoque</th>
                                <th className="px-6 py-3 text-right">Ações</th>
                            </tr>
                        </thead>
                        <tbody>
                            {filteredProducts.length === 0 ? (
                                <tr>
                                    <td colSpan={5} className="px-6 py-8 text-center text-gray-500">
                                        Nenhum produto cadastrado
                                    </td>
                                </tr>
                            ) : (
                                filteredProducts.map((product) => (
                                    <tr key={product.id} className="bg-white border-b hover:bg-gray-50">
                                        <td className="px-6 py-4 font-medium text-gray-900">
                                            <div className="flex items-center gap-3">
                                                <button
                                                    type="button"
                                                    title="Clique para atualizar"
                                                    onClick={() => handleEdit(product)}
                                                    className="flex-shrink-0 cursor-pointer"
                                                >
                                                    {product.photos && product.photos.length > 0 ? (
                                                        <img src={product.photos[0]} alt={product.name} className="w-8 h-8 rounded-full object-cover hover:opacity-80 transition-opacity" />
                                                    ) : (
                                                        <div className="w-8 h-8 rounded-full bg-primary-cyan/10 text-primary-cyan flex items-center justify-center hover:bg-primary-cyan/20 transition-colors">
                                                            <Package className="w-4 h-4" />
                                                        </div>
                                                    )}
                                                </button>
                                                <div>
                                                    <div className="font-semibold">{product.name}</div>
                                                    <div className="text-xs text-gray-500">{product.sku}</div>
                                                </div>
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 text-gray-600">{product.category || '-'}</td>
                                        <td className="px-6 py-4 text-gray-600">R$ {Number(product.sale_price).toFixed(2)}</td>
                                        <td className="px-6 py-4">
                                            <span className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-medium ${isLowStock(product) ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'}`}>
                                                {isLowStock(product) && <AlertTriangle className="w-3 h-3" />}
                                                {product.stock_quantity} {product.unit}
                                            </span>
                                        </td>
                                        <td className="px-6 py-4 text-right">
                                            <DropdownMenu
                                                items={[
                                                    {
                                                        label: 'Atualizar',
                                                        icon: <Edit2 className="w-4 h-4" />,
                                                        onClick: () => handleEdit(product),
                                                    },
                                                    {
                                                        label: 'Excluir',
                                                        icon: <Trash2 className="w-4 h-4" />,
                                                        onClick: () => handleDelete(product.id, product.name),
                                                        variant: 'danger' as const,
                                                    },
                                                ]}
                                            />
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>

                {/* Mobile Cards */}
                <div className="md:hidden space-y-3 p-4">
                    {filteredProducts.length === 0 ? (
                        <div className="text-center py-8 text-gray-500">
                            Nenhum produto cadastrado
                        </div>
                    ) : (
                        filteredProducts.map((product) => (
                            <div key={product.id} className="bg-white border border-gray-200 rounded-xl p-4 space-y-3 active:bg-gray-50 transition-colors">
                                <div className="flex items-start justify-between gap-3">
                                    <div className="flex items-center gap-3 flex-1 min-w-0">
                                        <button
                                            type="button"
                                            title="Toque para atualizar"
                                            onClick={() => handleEdit(product)}
                                            className="flex-shrink-0 cursor-pointer"
                                        >
                                            {product.photos && product.photos.length > 0 ? (
                                                <img src={product.photos[0]} alt={product.name} className="w-10 h-10 rounded-full object-cover hover:opacity-80 transition-opacity" />
                                            ) : (
                                                <div className="w-10 h-10 rounded-full bg-primary-cyan/10 text-primary-cyan flex items-center justify-center hover:bg-primary-cyan/20 transition-colors">
                                                    <Package className="w-5 h-5" />
                                                </div>
                                            )}
                                        </button>
                                        <div className="min-w-0 flex-1">
                                            <div className="font-semibold text-gray-900 break-words">{product.name}</div>
                                            <div className="text-xs text-gray-500">{product.sku || product.category}</div>
                                        </div>
                                    </div>
                                    <DropdownMenu
                                        items={[
                                            {
                                                label: 'Atualizar',
                                                icon: <Edit2 className="w-4 h-4" />,
                                                onClick: () => handleEdit(product),
                                            },
                                            {
                                                label: 'Excluir',
                                                icon: <Trash2 className="w-4 h-4" />,
                                                onClick: () => handleDelete(product.id, product.name),
                                                variant: 'danger' as const,
                                            },
                                        ]}
                                    />
                                </div>

                                <div className="flex items-center justify-between text-sm">
                                    <span className="text-gray-600">R$ {Number(product.sale_price).toFixed(2)}</span>
                                    <span className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-medium ${isLowStock(product) ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'}`}>
                                        {isLowStock(product) && <AlertTriangle className="w-3 h-3" />}
                                        {product.stock_quantity} {product.unit}
                                    </span>
                                </div>
                            </div>
                        ))
                    )}
                </div>
            </Card>
        </div>
    );
}
