import { useEffect, useMemo, useState } from 'react'
import { listAllPrices, listProducts } from '../lib/db'
import { compareEntries } from '../lib/compare'
import { displayCode } from '../lib/receiptMatch'
import { formatCents, formatDate } from '../lib/money'
import type { Market, PriceEntry, Product } from '../lib/types'

interface Props {
  markets: Market[]
  onOpen(barcode: string): void
}

export function HistoryView({ markets, onOpen }: Props) {
  const [products, setProducts] = useState<Product[] | null>(null)
  const [prices, setPrices] = useState<PriceEntry[]>([])
  const [q, setQ] = useState('')

  useEffect(() => {
    Promise.all([listProducts(), listAllPrices()]).then(([p, pr]) => {
      setProducts(p)
      setPrices(pr)
    })
  }, [])

  const byBarcode = useMemo(() => {
    const map = new Map<string, PriceEntry[]>()
    for (const p of prices) {
      const list = map.get(p.barcode) ?? []
      list.push(p)
      map.set(p.barcode, list)
    }
    return map
  }, [prices])

  const marketName = (id: string) => markets.find((m) => m.id === id)?.name ?? '—'

  if (!products) return <p className="muted center">Carregando…</p>
  if (!products.length) {
    return (
      <p className="muted center">
        Nenhum produto ainda. Escaneie um código na aba <strong>Escanear</strong>.
      </p>
    )
  }

  const term = q.trim().toLowerCase()
  const filtered = term
    ? products.filter((p) => p.barcode.includes(term) || p.name?.toLowerCase().includes(term))
    : products

  return (
    <section>
      <input
        className="search"
        type="search"
        placeholder="Buscar por nome ou código"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <ul className="list products">
        {filtered.map((p) => {
          const c = compareEntries(byBarcode.get(p.barcode) ?? [])
          return (
            <li key={p.barcode} onClick={() => onOpen(p.barcode)} role="button" tabIndex={0}>
              <span>
                <strong className="name">{p.name || 'Sem nome'}</strong>
                <div className="muted small">
                  {displayCode(p.barcode)} · visto em {formatDate(p.lastSeenAt)}
                </div>
              </span>
              {c.last ? (
                <span className="right">
                  <strong>{formatCents(c.last.priceCents)}</strong>
                  <div className="muted small">{marketName(c.last.marketId)}</div>
                  {c.lowestEver && c.lowestEver.priceCents < c.last.priceCents && (
                    <div className="small best">menor {formatCents(c.lowestEver.priceCents)}</div>
                  )}
                </span>
              ) : (
                <span className="muted small">sem preço</span>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
