import { describe, expect, it } from 'vitest'
import { bestElsewhere, compareEntries } from './compare'
import type { PriceEntry } from './types'

const e = (id: string, marketId: string, priceCents: number, createdAt: number): PriceEntry => ({
  id,
  barcode: '7891000100103',
  marketId,
  priceCents,
  createdAt,
})

describe('compareEntries', () => {
  it('lida com lista vazia', () => {
    expect(compareEntries([])).toEqual({ last: undefined, lowestEver: undefined, markets: [] })
  })

  it('resume último preço, menor preço e cada mercado', () => {
    const c = compareEntries([
      e('1', 'A', 1000, 1),
      e('2', 'B', 900, 2),
      e('3', 'A', 1100, 3),
      e('4', 'C', 1050, 4),
    ])
    expect(c.last?.id).toBe('4')
    expect(c.lowestEver?.id).toBe('2')
    // Ordenado pelo preço mais recente de cada mercado: B 9,00 · C 10,50 · A 11,00
    expect(c.markets.map((m) => m.marketId)).toEqual(['B', 'C', 'A'])
    const a = c.markets.find((m) => m.marketId === 'A')!
    expect(a.latest.priceCents).toBe(1100)
    expect(a.min.priceCents).toBe(1000)
    expect(a.count).toBe(2)
  })

  it('bestElsewhere ignora o mercado atual', () => {
    const c = compareEntries([e('1', 'A', 800, 1), e('2', 'B', 900, 2)])
    expect(bestElsewhere(c, 'A')?.marketId).toBe('B')
    expect(bestElsewhere(c, 'B')?.marketId).toBe('A')
    expect(bestElsewhere(c, undefined)?.marketId).toBe('A')
  })
})
