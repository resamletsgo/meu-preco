import { useCallback, useEffect, useState } from 'react'
import { addMarket, listMarkets, touchProduct } from './lib/db'
import type { Market } from './lib/types'
import { MarketBar } from './components/MarketBar'
import { ScanView } from './components/ScanView'
import { ProductView } from './components/ProductView'
import { HistoryView } from './components/HistoryView'
import { MarketsView } from './components/MarketsView'

type Tab = 'scan' | 'history' | 'markets'
const CURRENT_MARKET_KEY = 'meu-preco:mercado-atual'

export default function App() {
  const [tab, setTab] = useState<Tab>('scan')
  const [markets, setMarkets] = useState<Market[]>([])
  const [currentMarketId, setCurrentMarketIdState] = useState<string | undefined>(
    () => localStorage.getItem(CURRENT_MARKET_KEY) ?? undefined,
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

  const setCurrentMarketId = useCallback((id: string | undefined) => {
    setCurrentMarketIdState(id)
    if (id) localStorage.setItem(CURRENT_MARKET_KEY, id)
    else localStorage.removeItem(CURRENT_MARKET_KEY)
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
    history.pushState({ produto: barcode }, '')
  }, [])

  const closeProduct = useCallback(() => {
    if (history.state?.produto) history.back()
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

  return (
    <div className="app">
      <header className="topbar">
        <h1>Meu Preço</h1>
        <MarketBar
          markets={markets}
          currentMarketId={currentMarketId}
          onChange={setCurrentMarketId}
          onCreate={createMarket}
        />
      </header>

      <main className="content">
        {openBarcode ? (
          <ProductView
            key={openBarcode}
            barcode={openBarcode}
            markets={markets}
            currentMarketId={currentMarketId}
            onCreateMarket={createMarket}
            onClose={closeProduct}
          />
        ) : tab === 'scan' ? (
          <ScanView onCode={onScanned} />
        ) : tab === 'history' ? (
          <HistoryView markets={markets} onOpen={openProduct} />
        ) : (
          <MarketsView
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
    </div>
  )
}
