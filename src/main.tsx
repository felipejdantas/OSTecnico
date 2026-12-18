import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.tsx'
import { ErrorBoundary, recarregarPorVersaoNova, zerarRecargas } from './components/ErrorBoundary'
import './index.css'

// O Vite avisa por este evento quando um arquivo de tela não carrega (versão
// antiga depois de um deploy): recarrega (no máximo 2 vezes) em vez de tela branca.
window.addEventListener('vite:preloadError', () => {
  recarregarPorVersaoNova()
})
setTimeout(zerarRecargas, 30_000)

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
)
