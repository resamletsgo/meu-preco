import { compareEntries } from './compare'
import { isValidGtin, type ReceiptItem } from './receipt'
import type { Market, PriceEntry, Product } from './types'

/** "Açúcar  REFINADO 1kg" → "acucar refinado 1kg". */
export function normalizeName(s: string | undefined): string {
  return (s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** Código do cupom que vira o código de barras do produto, quando é um EAN válido. */
export function gtinFromCode(code: string | undefined): string | undefined {
  if (!isValidGtin(code)) return undefined
  // GTIN-14 com zero na frente é o mesmo EAN-13 que a câmera lê.
  return code.length === 14 && code.startsWith('0') ? code.slice(1) : code
}

/** Apelido que liga o código interno de um mercado ao produto. */
export function receiptAlias(cnpj: string | undefined, code: string | undefined): string | undefined {
  if (!cnpj || !code || gtinFromCode(code)) return undefined
  return `${cnpj}:${code}`
}

/** Como mostrar o código do produto (produtos do cupom sem EAN têm uma chave interna). */
export function displayCode(barcode: string): string {
  if (barcode.startsWith('cupom:')) return 'sem código de barras (veio do cupom)'
  if (barcode.startsWith('nome:')) return 'sem código de barras (veio da lista)'
  return barcode
}

/** Código usado para um produto novo que veio do cupom sem EAN. */
export function newProductKey(item: Pick<ReceiptItem, 'code' | 'name'>, cnpj?: string): string {
  const gtin = gtinFromCode(item.code)
  if (gtin) return gtin
  if (item.code && cnpj) return `cupom:${cnpj}:${item.code}`
  return `cupom:${normalizeName(item.name).replace(/ /g, '-') || 'item'}`
}

export interface ProductMatch {
  barcode: string
  /** true = já existe um produto com esse código no aparelho. */
  existing: boolean
}

/**
 * Descobre qual produto já salvo corresponde ao item do cupom: pelo EAN, pelo
 * código interno do mercado (aprendido em cupons anteriores) ou pelo nome.
 */
export function matchProduct(item: ReceiptItem, products: Product[], cnpj?: string): ProductMatch {
  const byBarcode = new Map(products.map((p) => [p.barcode, p]))
  const gtin = gtinFromCode(item.code)
  if (gtin) return { barcode: gtin, existing: byBarcode.has(gtin) }

  const alias = receiptAlias(cnpj, item.code)
  if (alias) {
    const p = products.find((pr) => pr.aliases?.includes(alias))
    if (p) return { barcode: p.barcode, existing: true }
  }

  const name = normalizeName(item.name)
  if (name) {
    const p = products.find((pr) => normalizeName(pr.name) === name)
    if (p) return { barcode: p.barcode, existing: true }
  }

  const key = newProductKey(item, cnpj)
  return { barcode: key, existing: byBarcode.has(key) }
}

/** Mercado já cadastrado que emitiu o cupom (pelo CNPJ ou pelo nome). */
export function matchMarket(markets: Market[], name?: string, cnpj?: string): Market | undefined {
  if (cnpj) {
    const m = markets.find((mk) => mk.cnpj === cnpj)
    if (m) return m
  }
  const n = normalizeName(name)
  if (!n) return undefined
  return markets.find((mk) => !mk.cnpj && normalizeName(mk.name) === n)
}

// ---------- Comparação ----------

export interface CompareInput {
  key: string
  quantity: number
  unitPriceCents: number
  /** Preços já salvos deste produto (antes do cupom). */
  prior: PriceEntry[]
}

export interface ItemComparison {
  key: string
  /** Mercado mais barato (preço mais recente) entre os outros mercados. */
  best?: PriceEntry
  /** Último preço deste produto neste mesmo mercado. */
  lastHere?: PriceEntry
  /** Diferença por unidade: positivo = o cupom foi mais caro que o melhor outro mercado. */
  diffPerUnitCents?: number
  /** Mesma diferença, vezes a quantidade comprada. */
  diffTotalCents?: number
}

export interface MarketTotal {
  marketId: string
  /** Quantos itens do cupom têm preço salvo neste mercado. */
  itemCount: number
  /** Quanto esses itens custariam lá (pelo último preço de lá). */
  thereCents: number
  /** Quanto esses mesmos itens custaram no cupom. */
  hereCents: number
}

export interface ReceiptComparison {
  items: ItemComparison[]
  totalCents: number
  /** Itens que têm preço em algum outro mercado. */
  comparableCount: number
  /** Total se cada item tivesse sido comprado onde estava mais barato. */
  bestTotalCents: number
  /** totalCents - bestTotalCents. */
  savingsCents: number
  /** Um total por mercado, do que mais economizaria para o que menos economizaria. */
  markets: MarketTotal[]
}

const lineCents = (unit: number, qty: number) => Math.round(unit * qty)

export function compareReceipt(rows: CompareInput[], marketId: string | undefined): ReceiptComparison {
  let totalCents = 0
  let bestTotalCents = 0
  let comparableCount = 0
  const perMarket = new Map<string, MarketTotal>()

  const items = rows.map((row): ItemComparison => {
    const here = lineCents(row.unitPriceCents, row.quantity)
    totalCents += here
    const c = compareEntries(row.prior)
    const others = c.markets.filter((m) => m.marketId !== marketId)
    const best = others[0]?.latest
    const lastHere = c.markets.find((m) => m.marketId === marketId)?.latest

    for (const m of others) {
      const t = perMarket.get(m.marketId) ?? { marketId: m.marketId, itemCount: 0, thereCents: 0, hereCents: 0 }
      t.itemCount++
      t.thereCents += lineCents(m.latest.priceCents, row.quantity)
      t.hereCents += here
      perMarket.set(m.marketId, t)
    }

    if (!best) {
      bestTotalCents += here
      return { key: row.key, lastHere }
    }
    comparableCount++
    bestTotalCents += lineCents(Math.min(best.priceCents, row.unitPriceCents), row.quantity)
    const diffPerUnitCents = row.unitPriceCents - best.priceCents
    return {
      key: row.key,
      best,
      lastHere,
      diffPerUnitCents,
      diffTotalCents: lineCents(diffPerUnitCents, row.quantity),
    }
  })

  const markets = [...perMarket.values()].sort(
    (a, b) => a.thereCents - a.hereCents - (b.thereCents - b.hereCents) || b.itemCount - a.itemCount,
  )
  return { items, totalCents, comparableCount, bestTotalCents, savingsCents: totalCents - bestTotalCents, markets }
}
