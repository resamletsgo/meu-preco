import { askConfirm, askText } from './Dialog'
import { useEffect, useMemo, useState } from 'react'
import { addPrice, deletePrice, deleteProduct, getProduct, linkBarcode, listPrices, updateProduct } from '../lib/db'
import { ScanSheet } from './ListSheets'
import { bestElsewhere, compareEntries } from '../lib/compare'
import { displayCode } from '../lib/receiptMatch'
import { formatCents, formatDate, formatDateTime, parsePriceToCents } from '../lib/money'
import {
  lookupProductInfo,
  onlinePriceProviders,
  searchOnlinePrices,
  type OnlinePrice,
} from '../lib/onlineServices'
import type { Market, PriceEntry, Product } from '../lib/types'

interface Props {
  barcode: string
  markets: Market[]
  currentMarketId?: string
  onCreateMarket(name: string): Promise<Market>
  onClose(): void
  /** O produto passou a ter outro código (vinculou o código de barras). */
  onReplace(barcode: string): void
}

export function ProductView({ barcode, markets, currentMarketId, onCreateMarket, onClose, onReplace }: Props) {
  const [linking, setLinking] = useState(false)
  const [product, setProduct] = useState<Product | undefined>()
  const [prices, setPrices] = useState<PriceEntry[]>([])
  const [name, setName] = useState('')
  const [lookingUp, setLookingUp] = useState(false)
  const [priceInput, setPriceInput] = useState('')
  const [chosenMarketId, setMarketId] = useState('')
  // Usa o mercado escolhido no topo, a não ser que a pessoa troque aqui.
  const marketId = chosenMarketId || currentMarketId || ''
  const [saved, setSaved] = useState('')
  const [online, setOnline] = useState<OnlinePrice[] | null>(null)

  const marketName = (id: string) => markets.find((m) => m.id === id)?.name ?? 'Mercado removido'

  const reload = async () => {
    const [p, list] = await Promise.all([getProduct(barcode), listPrices(barcode)])
    setProduct(p)
    setPrices(list)
    return p
  }

  useEffect(() => {
    const ctrl = new AbortController()
    reload().then(async (p) => {
      setName(p?.name ?? '')
      if (!p?.name && navigator.onLine) {
        setLookingUp(true)
        const info = await lookupProductInfo(barcode, ctrl.signal)
        setLookingUp(false)
        if (info && !ctrl.signal.aborted) {
          const fullName = [info.name, info.brand].filter(Boolean).join(' · ')
          await updateProduct(barcode, { name: fullName, brand: info.brand })
          setName(fullName)
          reload()
        }
      }
    })
    if (onlinePriceProviders.length) {
      searchOnlinePrices(barcode, ctrl.signal).then((r) => !ctrl.signal.aborted && setOnline(r))
    }
    return () => ctrl.abort()
  }, [barcode])

  const comparison = useMemo(() => compareEntries(prices), [prices])
  const typedCents = parsePriceToCents(priceInput)
  const elsewhere = bestElsewhere(comparison, marketId || undefined)
  const hereBefore = comparison.markets.find((m) => m.marketId === marketId)

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!typedCents) return
    let mid = marketId
    if (!mid) {
      const n = await askText('Em qual mercado você está?', '', 'ex.: Atacadão Centro')
      if (!n) return
      mid = (await onCreateMarket(n)).id
      setMarketId(mid)
    }
    await addPrice(barcode, mid, typedCents)
    setPriceInput('')
    setSaved(`Preço salvo: ${formatCents(typedCents)}.`)
    reload()
  }

  return (
    <section className="product">
      <button className="link back" onClick={onClose}>
        ← Voltar
      </button>

      <div className="card">
        <input
          className="product-name"
          placeholder={lookingUp ? 'Buscando nome…' : 'Nome do produto (toque para editar)'}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => {
            if (name.trim() !== (product?.name ?? '')) updateProduct(barcode, { name: name.trim() || undefined })
          }}
        />
        <p className="muted code">Código: {displayCode(barcode)}</p>
        {!/^\d+$/.test(barcode) && (
          <button className="secondary" onClick={() => setLinking(true)}>
            ▦ Vincular código de barras
          </button>
        )}
        {linking && (
          <ScanSheet
            title="Leia o código de barras deste produto"
            onClose={() => setLinking(false)}
            onCode={async (code) => {
              setLinking(false)
              navigator.vibrate?.(80)
              onReplace(await linkBarcode(barcode, code))
            }}
          />
        )}
      </div>

      <form className="card price-form" onSubmit={save}>
        <h2>Preço agora</h2>
        <div className="price-row">
          <select value={marketId} onChange={(e) => setMarketId(e.target.value)} aria-label="Mercado">
            <option value="">Mercado…</option>
            {markets.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
          <div className="price-input">
            <span>R$</span>
            <input
              inputMode="decimal"
              placeholder="0,00"
              value={priceInput}
              onChange={(e) => {
                setPriceInput(e.target.value)
                setSaved('')
              }}
              aria-label="Preço"
            />
          </div>
        </div>

        {typedCents != null && elsewhere && (
          <Verdict cents={typedCents} other={elsewhere.latest} otherName={marketName(elsewhere.marketId)} />
        )}
        {typedCents != null && hereBefore && (
          <p className="muted small">
            Da última vez aqui: {formatCents(hereBefore.latest.priceCents)} em {formatDate(hereBefore.latest.createdAt)}
            {typedCents !== hereBefore.latest.priceCents &&
              ` (${typedCents > hereBefore.latest.priceCents ? 'subiu' : 'baixou'} ${formatCents(Math.abs(typedCents - hereBefore.latest.priceCents))})`}
          </p>
        )}

        <button type="submit" disabled={!typedCents}>
          Salvar preço
        </button>
        {saved && <p className="ok">{saved}</p>}
      </form>

      {prices.length > 0 ? (
        <div className="card">
          <h2>Comparação</h2>
          <div className="stats">
            <div>
              <span className="muted small">Último preço</span>
              <strong>{formatCents(comparison.last!.priceCents)}</strong>
              <span className="muted small">
                {marketName(comparison.last!.marketId)} · {formatDate(comparison.last!.createdAt)}
              </span>
            </div>
            <div>
              <span className="muted small">Menor preço</span>
              <strong className="best">{formatCents(comparison.lowestEver!.priceCents)}</strong>
              <span className="muted small">
                {marketName(comparison.lowestEver!.marketId)} · {formatDate(comparison.lowestEver!.createdAt)}
              </span>
            </div>
          </div>

          <table className="markets-table">
            <thead>
              <tr>
                <th>Mercado</th>
                <th>Último</th>
                <th>Menor</th>
              </tr>
            </thead>
            <tbody>
              {comparison.markets.map((m, i) => (
                <tr key={m.marketId} className={i === 0 && comparison.markets.length > 1 ? 'cheapest' : ''}>
                  <td>
                    {marketName(m.marketId)}
                    {m.marketId === currentMarketId && <span className="tag">aqui</span>}
                    <div className="muted small">{formatDate(m.latest.createdAt)}</div>
                  </td>
                  <td>{formatCents(m.latest.priceCents)}</td>
                  <td>{formatCents(m.min.priceCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted center">Nenhum preço registrado ainda para este produto.</p>
      )}

      {online && (
        <div className="card">
          <h2>Preços online</h2>
          {online.length === 0 ? (
            <p className="muted">Nada encontrado.</p>
          ) : (
            <ul className="list">
              {online.map((o, i) => (
                <li key={i}>
                  <span>
                    {o.storeName} <span className="muted small">({o.source})</span>
                  </span>
                  <strong>{formatCents(o.priceCents)}</strong>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {prices.length > 0 && (
        <div className="card">
          <h2>Histórico de preços</h2>
          <ul className="list">
            {prices.map((p) => (
              <li key={p.id}>
                <span>
                  {marketName(p.marketId)}
                  <div className="muted small">{formatDateTime(p.createdAt)}</div>
                </span>
                <span className="row-end">
                  <strong>{formatCents(p.priceCents)}</strong>
                  <button
                    className="icon"
                    aria-label="Apagar registro"
                    onClick={async () => {
                      if (await askConfirm('Apagar este registro de preço?')) {
                        await deletePrice(p.id)
                        reload()
                      }
                    }}
                  >
                    ✕
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <button
        className="link danger"
        onClick={async () => {
          if (await askConfirm('Apagar este produto e todos os preços dele?')) {
            await deleteProduct(barcode)
            onClose()
          }
        }}
      >
        Apagar produto
      </button>
    </section>
  )
}

function Verdict({ cents, other, otherName }: { cents: number; other: PriceEntry; otherName: string }) {
  const diff = cents - other.priceCents
  if (diff === 0) {
    return (
      <p className="verdict same">
        Mesmo preço que no {otherName} ({formatDate(other.createdAt)}).
      </p>
    )
  }
  return diff > 0 ? (
    <p className="verdict worse">
      {formatCents(diff)} mais caro que no {otherName} ({formatCents(other.priceCents)} em {formatDate(other.createdAt)}).
    </p>
  ) : (
    <p className="verdict better">
      {formatCents(-diff)} mais barato que no {otherName} ({formatCents(other.priceCents)} em{' '}
      {formatDate(other.createdAt)}).
    </p>
  )
}
