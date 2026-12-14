/** Último preço de cada item da lista, a partir do histórico de preços salvo. */
import { compareEntries } from './compare'
import { priceMultiplier } from './listText'
import type { ListItem, PriceEntry } from './types'

export interface ItemPrice {
  /** Preço mais recente, em qualquer mercado. */
  last?: PriceEntry
  /** Preço mais recente no mercado escolhido agora (se for diferente do último). */
  here?: PriceEntry
  /** Mercado mais barato (preço mais recente de lá), se for outro e mais barato. */
  cheaper?: PriceEntry
  /** Preço usado no total estimado: o daqui, senão o último. */
  ref?: PriceEntry
}

export function groupPrices(prices: PriceEntry[]): Map<string, PriceEntry[]> {
  const map = new Map<string, PriceEntry[]>()
  for (const p of prices) {
    const list = map.get(p.barcode)
    if (list) list.push(p)
    else map.set(p.barcode, [p])
  }
  return map
}

export function itemPrice(entries: PriceEntry[] | undefined, marketId: string | undefined): ItemPrice {
  if (!entries?.length) return {}
  const c = compareEntries(entries)
  const hereSummary = marketId ? c.markets.find((m) => m.marketId === marketId) : undefined
  const here = hereSummary && hereSummary.latest.id !== c.last?.id ? hereSummary.latest : undefined
  const ref = hereSummary?.latest ?? c.last
  const best = c.markets[0]?.latest
  const cheaper = best && ref && best.marketId !== ref.marketId && best.priceCents < ref.priceCents ? best : undefined
  return { last: c.last, here, cheaper, ref }
}

/** Total estimado: soma do preço de referência de cada item com preço conhecido. */
export function estimateTotal(items: ListItem[], prices: Map<string, PriceEntry[]>, marketId: string | undefined) {
  let cents = 0
  let priced = 0
  for (const i of items) {
    const ref = i.barcode ? itemPrice(prices.get(i.barcode), marketId).ref : undefined
    if (!ref) continue
    cents += Math.round(ref.priceCents * priceMultiplier(i.qty, i.unit))
    priced++
  }
  return { cents, priced }
}

/** Soma do que foi pago nos itens marcados com ✓. */
export function cartTotal(items: ListItem[]) {
  return items.reduce(
    (s, i) => s + (i.status === 'got' && i.paidCents ? Math.round(i.paidCents * priceMultiplier(i.qty, i.unit)) : 0),
    0,
  )
}

/** Data curta do preço: "12/12", ou "12/12/25" se for de outro ano. */
export function shortDate(ts: number, now = Date.now()): string {
  const d = new Date(ts)
  const sameYear = d.getFullYear() === new Date(now).getFullYear()
  return d.toLocaleDateString('pt-BR', sameYear ? { day: '2-digit', month: '2-digit' } : { day: '2-digit', month: '2-digit', year: '2-digit' })
}

/** "hoje", "ontem", "há 12 dias", ou a data. */
export function ago(ts: number, now = Date.now()): string {
  const day = (t: number) => Math.floor((t - new Date(t).getTimezoneOffset() * 60000) / 86400000)
  const d = day(now) - day(ts)
  if (d <= 0) return 'hoje'
  if (d === 1) return 'ontem'
  if (d < 60) return `há ${d} dias`
  return new Date(ts).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit' })
}
