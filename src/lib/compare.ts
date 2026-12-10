import type { PriceEntry } from './types'

export interface MarketSummary {
  marketId: string
  /** Preço mais recente registrado neste mercado. */
  latest: PriceEntry
  /** Menor preço já registrado neste mercado. */
  min: PriceEntry
  count: number
}

export interface Comparison {
  /** Registro mais recente, em qualquer mercado. */
  last?: PriceEntry
  /** Menor preço já registrado, em qualquer mercado. */
  lowestEver?: PriceEntry
  /** Um resumo por mercado, do mais barato (preço mais recente) para o mais caro. */
  markets: MarketSummary[]
}

export function compareEntries(entries: PriceEntry[]): Comparison {
  const sorted = [...entries].sort((a, b) => b.createdAt - a.createdAt)
  const byMarket = new Map<string, MarketSummary>()
  let lowestEver: PriceEntry | undefined

  for (const e of sorted) {
    if (!lowestEver || e.priceCents < lowestEver.priceCents) lowestEver = e
    const s = byMarket.get(e.marketId)
    if (!s) {
      byMarket.set(e.marketId, { marketId: e.marketId, latest: e, min: e, count: 1 })
    } else {
      s.count++
      if (e.priceCents < s.min.priceCents) s.min = e
    }
  }

  const markets = [...byMarket.values()].sort(
    (a, b) => a.latest.priceCents - b.latest.priceCents || b.latest.createdAt - a.latest.createdAt,
  )
  return { last: sorted[0], lowestEver, markets }
}

/**
 * Compara um preço (ex.: o que a pessoa está vendo agora) com o melhor preço
 * atual de outros mercados. Diferença positiva = mais caro aqui.
 */
export function bestElsewhere(comparison: Comparison, marketId: string | undefined) {
  return comparison.markets.find((m) => m.marketId !== marketId)
}
