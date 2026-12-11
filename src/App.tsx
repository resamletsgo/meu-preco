import { useCallback, useEffect, useState } from 'react'
import { addMarket, listMarkets, touchProduct } from './lib/db'
import type { Market } from './lib/types'
import { MarketBar } from './components/MarketBar'
import { ScanView } from './components/ScanView'
import { ProductView } from './components/ProductView'
import { HistoryView } from './components/HistoryView'
import { MarketsView } from './components/MarketsView'
import { ReceiptView } from './components/ReceiptView'
import { ListsView } from './components/ListsView'
import { DialogHost } from './components/Dialog'
import { ARTIFACT, storage } from './lib/env'
import { getSyncStatus, onRemoteData, onSyncStatus, startSync } from './lib/sync'
import { LoginScreen } from './components/LoginScreen'

type Tab = 'scan' | 'lists' | 'receipt' | 'history' | 'markets'
const CURRENT_MARKET_KEY = 'meu-preco:mercado-atual'

// localStorage pode não existir (ex.: página dentro do Claude).
function readSaved(): string | undefined {
  try {
    return localStorage.getItem(CURRENT_MARKET_KEY) ?? undefined
  } catch {
    return undefined
  }
}

function writeSaved(id: string | undefined) {
  try {
    if (id) localStorage.setItem(CURRENT_MARKET_KEY, id)
    else localStorage.removeItem(CURRENT_MARKET_KEY)
  } catch {
    // sem persistência; segue só na memória
  }
}

export default function App() {
  const [tab, setTab] = useState<Tab>('lists')
  const [markets, setMarkets] = useState<Market[]>([])
  const [currentMarketId, setCurrentMarketIdState] = useState<string | undefined>(
    readSaved,
  )
  const [openBarcode, setOpenBarcode] = useState<string | null>(null)

  const refreshMarkets = useCallback(async () => {
    const list = await listMarkets()
    setMarkets(list)
    return list
  }, [])

  useEffect(() => {
    refreshMarkets()
  }, [refreshMarkets])

  // Tela de login com Google ao abrir o app (só no app publicado).
  const cloud = !ARTIFACT && !storage.volatile
  const [sync, setSync] = useState(getSyncStatus)
  const [skipLogin, setSkipLogin] = useState(false)
  useEffect(() => (cloud ? onSyncStatus(setSync) : undefined), [cloud])

  // Banco na nuvem: quando chegam dados de outro aparelho, recarrega as listas.
  const [dataVersion, setDataVersion] = useState(0)
  useEffect(() => {
    if (ARTIFACT || storage.volatile) return
    const off = onRemoteData(() => {
      refreshMarkets()
      setDataVersion((v) => v + 1)
    })
    startSync()
    return off
  }, [refreshMarkets])

  const setCurrentMarketId = useCallback((id: string | undefined) => {
    setCurrentMarketIdState(id)
    writeSaved(id)
  }, [])

  // Se o mercado atual foi apagado, limpa a seleção.
  useEffect(() => {
    if (currentMarketId && markets.length && !markets.some((m) => m.id === currentMarketId)) {
      setCurrentMarketId(undefined)
    }
  }, [markets, currentMarketId, setCurrentMarketId])

  const createMarket = useCallback(
    async (name: string) => {
      const m = await addMarket(name)
      await refreshMarkets()
      setCurrentMarketId(m.id)
      return m
    },
    [refreshMarkets, setCurrentMarketId],
  )

  // Abrir um produto empilha uma entrada no histórico do navegador para o
  // botão "voltar" do celular fechar a tela do produto.
  const openProduct = useCallback((barcode: string) => {
    setOpenBarcode(barcode)
    try {
      history.pushState({ produto: barcode }, '')
    } catch {
      // alguns ambientes (ex.: página dentro do Claude) não deixam mexer no histórico
    }
  }, [])

  const closeProduct = useCallback(() => {
    let viaHistory = false
    try {
      viaHistory = !!history.state?.produto
    } catch {
      // idem
    }
    if (viaHistory) history.back()
    else setOpenBarcode(null)
  }, [])

  useEffect(() => {
    const onPop = () => setOpenBarcode(null)
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const onScanned = useCallback(
    async (code: string) => {
      navigator.vibrate?.(80)
      await touchProduct(code)
      openProduct(code)
    },
    [openProduct],
  )

  if (cloud && !skipLogin && (!sync.ready || !sync.connected)) {
    return sync.ready ? <LoginScreen onChanged={refreshMarkets} onSkip={() => setSkipLogin(true)} /> : null
  }

  return (
    <div className="app">
      <header className="topbar">
        <h1>Meu Preço</h1>
        {(tab !== 'lists' || openBarcode) && (
          <MarketBar
            markets={markets}
            currentMarketId={currentMarketId}
            onChange={setCurrentMarketId}
            onCreate={createMarket}
          />
        )}
      </header>

      <main className="content">
        {(ARTIFACT || storage.volatile) && !openBarcode && tab === 'scan' && (
          <p className="notice">
            Versão de teste: {ARTIFACT ? 'a câmera ao vivo não funciona aqui, use "Ler de uma foto". ' : ''}
            {storage.volatile ? 'Os dados somem ao fechar a página.' : ''}
          </p>
        )}
        {openBarcode ? (
          <ProductView
            key={openBarcode}
            barcode={openBarcode}
            markets={markets}
            currentMarketId={currentMarketId}
            onCreateMarket={createMarket}
            onClose={closeProduct}
            onReplace={setOpenBarcode}
          />
        ) : tab === 'scan' ? (
          <ScanView onCode={onScanned} onReceipt={() => setTab('receipt')} />
        ) : tab === 'lists' ? (
          <ListsView
            markets={markets}
            currentMarketId={currentMarketId}
            dataVersion={dataVersion}
            onCreateMarket={createMarket}
            onOpenProduct={openProduct}
          />
        ) : tab === 'receipt' ? (
          <ReceiptView
            markets={markets}
            currentMarketId={currentMarketId}
            onCreateMarket={createMarket}
            onMarketsChanged={refreshMarkets}
            onOpenProduct={openProduct}
          />
        ) : tab === 'history' ? (
          <HistoryView key={dataVersion} markets={markets} onOpen={openProduct} />
        ) : (
          <MarketsView
            key={dataVersion}
            markets={markets}
            currentMarketId={currentMarketId}
            onSelect={setCurrentMarketId}
            onChanged={refreshMarkets}
          />
        )}
      </main>

      <nav className="tabbar">
        {(
          [
            ['scan', 'Escanear', '▦'],
            ['lists', 'Listas', '✓'],
            ['receipt', 'Cupom', '🧾'],
            ['history', 'Histórico', '☰'],
            ['markets', 'Mercados', '⌂'],
          ] as const
        ).map(([id, label, icon]) => (
          <button
            key={id}
            className={tab === id && !openBarcode ? 'active' : ''}
            onClick={() => {
              if (openBarcode) closeProduct()
              setTab(id)
            }}
          >
            <span aria-hidden="true">{icon}</span>
            {label}
          </button>
        ))}
      </nav>
      <DialogHost />
    </div>
  )
}
