import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Toaster } from 'react-hot-toast';
import { Layout } from './components/Layout';
// Cada tela vira um arquivo separado, baixado só quando é aberta: quem abre o
// link do cliente no celular não baixa o sistema inteiro nem o gerador de PDF.
const Dashboard = lazy(() => import('./pages/Dashboard'));
const NewOS = lazy(() => import('./pages/NewOS'));
const EditOS = lazy(() => import('./pages/EditOS'));
const Customers = lazy(() => import('./pages/Customers'));
const Technicians = lazy(() => import('./pages/Technicians'));
const Suppliers = lazy(() => import('./pages/Suppliers'));
const Products = lazy(() => import('./pages/Products'));
const Stock = lazy(() => import('./pages/Stock'));
const Quotes = lazy(() => import('./pages/Quotes'));
const QuoteReports = lazy(() => import('./pages/QuoteReports'));
const SalesOrders = lazy(() => import('./pages/SalesOrders'));
const PurchaseOrders = lazy(() => import('./pages/PurchaseOrders'));
const ImportNFe = lazy(() => import('./pages/ImportNFe'));
const Services = lazy(() => import('./pages/Services'));
const CashFlow = lazy(() => import('./pages/CashFlow'));
const FixedCosts = lazy(() => import('./pages/FixedCosts'));
const Invoices = lazy(() => import('./pages/Invoices'));
const FixedRevenues = lazy(() => import('./pages/FixedRevenues'));
const CompanySettings = lazy(() => import('./pages/CompanySettings'));
const Assistencias = lazy(() => import('./pages/Assistencias'));
const ClientSignature = lazy(() => import('./pages/ClientSignature'));
const PublicQuote = lazy(() => import('./pages/PublicQuote'));
const Login = lazy(() => import('./pages/Login'));
import { AuthProvider, useAuth } from './contexts/AuthContext';

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();

  if (loading) {
    return <div className="min-h-screen flex items-center justify-center">Carregando...</div>;
  }

  if (!user) {
    return <Navigate to="/login" />;
  }

  return <>{children}</>;
}

function RequireMaster({ children }: { children: React.ReactNode }) {
  const { isMaster, loading } = useAuth();

  if (loading) {
    return <div className="min-h-screen flex items-center justify-center">Carregando...</div>;
  }

  if (!isMaster) {
    return <Navigate to="/" />;
  }

  return <>{children}</>;
}

// Erro numa tela não derruba as outras: trocar de página zera a tela de erro.
function ErroPorPagina({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  return <ErrorBoundary key={pathname}>{children}</ErrorBoundary>;
}

function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Toaster
          position="top-right"
          toastOptions={{
            duration: 3000,
            style: {
              background: '#fff',
              color: '#1f2937',
              boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -2px rgba(0, 0, 0, 0.05)',
              borderRadius: '12px',
              padding: '16px',
              fontFamily: 'Inter, sans-serif',
            },
            success: {
              iconTheme: {
                primary: '#10b981',
                secondary: '#fff',
              },
            },
            error: {
              iconTheme: {
                primary: '#ef4444',
                secondary: '#fff',
              },
            },
          }}
        />
        <ErroPorPagina>
        <Suspense fallback={<div className="min-h-screen flex items-center justify-center">Carregando...</div>}>
        <Routes>
          {/* Public routes */}
          <Route path="/login" element={<Login />} />
          <Route path="/assinar/:token" element={<ClientSignature />} />
          <Route path="/orcamento/:token" element={<PublicQuote />} />

          {/* Protected routes with layout */}
          <Route path="/" element={<ProtectedRoute><Layout><Dashboard /></Layout></ProtectedRoute>} />
          <Route path="/nova-os" element={<ProtectedRoute><Layout><NewOS /></Layout></ProtectedRoute>} />
          <Route path="/editar-os/:id" element={<ProtectedRoute><Layout><EditOS /></Layout></ProtectedRoute>} />
          <Route path="/clientes" element={<ProtectedRoute><Layout><Customers /></Layout></ProtectedRoute>} />
          <Route path="/tecnicos" element={<ProtectedRoute><Layout><Technicians /></Layout></ProtectedRoute>} />
          <Route path="/fornecedores" element={<ProtectedRoute><Layout><Suppliers /></Layout></ProtectedRoute>} />
          <Route path="/produtos" element={<ProtectedRoute><Layout><Products /></Layout></ProtectedRoute>} />
          <Route path="/estoque" element={<ProtectedRoute><Layout><Stock /></Layout></ProtectedRoute>} />
          <Route path="/orcamentos" element={<ProtectedRoute><Layout><Quotes /></Layout></ProtectedRoute>} />
          <Route path="/relatorio-orcamentos" element={<ProtectedRoute><Layout><QuoteReports /></Layout></ProtectedRoute>} />
          <Route path="/vendas" element={<ProtectedRoute><Layout><SalesOrders /></Layout></ProtectedRoute>} />
          <Route path="/compras" element={<ProtectedRoute><Layout><PurchaseOrders /></Layout></ProtectedRoute>} />
          <Route path="/importar-nfe" element={<ProtectedRoute><Layout><ImportNFe /></Layout></ProtectedRoute>} />
          <Route path="/servicos" element={<ProtectedRoute><Layout><Services /></Layout></ProtectedRoute>} />
          <Route path="/caixa" element={<ProtectedRoute><Layout><CashFlow /></Layout></ProtectedRoute>} />
          <Route path="/custos-fixos" element={<ProtectedRoute><Layout><FixedCosts /></Layout></ProtectedRoute>} />
          <Route path="/notas-fiscais" element={<ProtectedRoute><Layout><Invoices /></Layout></ProtectedRoute>} />
          <Route path="/receita-fixa" element={<ProtectedRoute><Layout><FixedRevenues /></Layout></ProtectedRoute>} />
          <Route path="/faturamento" element={<Navigate to="/caixa" replace />} />
          <Route path="/configuracoes" element={<ProtectedRoute><Layout><CompanySettings /></Layout></ProtectedRoute>} />
          <Route path="/admin/assistencias" element={<ProtectedRoute><RequireMaster><Layout><Assistencias /></Layout></RequireMaster></ProtectedRoute>} />
        </Routes>
        </Suspense>
        </ErroPorPagina>
      </BrowserRouter>
    </AuthProvider>
  );
}

export default App;
