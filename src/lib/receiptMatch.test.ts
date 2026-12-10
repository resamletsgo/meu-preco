import { describe, expect, it } from 'vitest'
import { compareReceipt, matchMarket, matchProduct, newProductKey } from './receiptMatch'
import type { Market, PriceEntry, Product } from './types'

const CNPJ = '12345678000190'
const product = (barcode: string, name?: string, aliases?: string[]): Product => ({
  barcode,
  name,
  aliases,
  createdAt: 1,
  lastSeenAt: 1,
})
const price = (barcode: string, marketId: string, priceCents: number, createdAt = 1): PriceEntry => ({
  id: `${barcode}-${marketId}-${createdAt}`,
  barcode,
  marketId,
  priceCents,
  createdAt,
})
const item = (name: string, code?: string) => ({ name, code, quantity: 1, unitPriceCents: 100, totalCents: 100 })

describe('ligar item do cupom ao produto', () => {
  const products = [
    product('7893500018469', 'Arroz Tio João 5kg'),
    product('7891000100103', 'Leite Integral', [`${CNPJ}:555`]),
    product('cupom:x', 'Açúcar Refinado 1kg'),
  ]

  it('usa o EAN quando o código do cupom é um EAN', () => {
    expect(matchProduct(item('ARROZ', '7893500018469'), products, CNPJ)).toEqual({ barcode: '7893500018469', existing: true })
    expect(matchProduct(item('ARROZ', '07893500018469'), products, CNPJ).barcode).toBe('7893500018469')
  })

  it('usa o código interno aprendido num cupom anterior do mesmo mercado', () => {
    expect(matchProduct(item('LEITE INT', '555'), products, CNPJ)).toEqual({ barcode: '7891000100103', existing: true })
    expect(matchProduct(item('LEITE INT', '555'), products, '99999999000199').existing).toBe(false)
  })

  it('usa o nome, sem acento e sem diferença de maiúsculas', () => {
    expect(matchProduct(item('ACUCAR REFINADO 1KG', '9'), products, CNPJ).barcode).toBe('cupom:x')
  })

  it('cria uma chave para produto novo', () => {
    expect(matchProduct(item('PAO FRANCES', '2005'), products, CNPJ)).toEqual({
      barcode: `cupom:${CNPJ}:2005`,
      existing: false,
    })
    expect(newProductKey({ name: 'Pão Francês' })).toBe('cupom:pao-frances')
  })

  it('acha o mercado pelo CNPJ ou pelo nome', () => {
    const markets: Market[] = [
      { id: 'a', name: 'Bom Preço', cnpj: CNPJ, createdAt: 1 },
      { id: 'b', name: 'Atacadão Centro', createdAt: 1 },
    ]
    expect(matchMarket(markets, 'BOM PRECO LTDA', CNPJ)?.id).toBe('a')
    expect(matchMarket(markets, 'ATACADÃO CENTRO', '11111111000111')?.id).toBe('b')
    expect(matchMarket(markets, 'Outro', undefined)).toBeUndefined()
  })
})

describe('comparação do cupom', () => {
  it('compara cada item e soma o total geral', () => {
    const c = compareReceipt(
      [
        // Arroz: 2 un a 24,90 aqui; B tem 22,90; C tem 26,00.
        { key: 'arroz', quantity: 2, unitPriceCents: 2490, prior: [price('a', 'B', 2290), price('a', 'C', 2600), price('a', 'here', 2390)] },
        // Banana: 1,5 kg a 6,99 aqui; B tem 7,49.
        { key: 'banana', quantity: 1.5, unitPriceCents: 699, prior: [price('b', 'B', 749)] },
        // Pão: sem preço em outro lugar.
        { key: 'pao', quantity: 1, unitPriceCents: 1000, prior: [] },
      ],
      'here',
    )
    expect(c.totalCents).toBe(4980 + 1049 + 1000)
    expect(c.comparableCount).toBe(2)
    // Melhor: arroz no B (45,80) + banana aqui (10,49) + pão aqui (10,00)
    expect(c.bestTotalCents).toBe(4580 + 1049 + 1000)
    expect(c.savingsCents).toBe(400)

    const [arroz, banana, pao] = c.items
    expect(arroz).toMatchObject({ diffPerUnitCents: 200, diffTotalCents: 400 })
    expect(arroz.best?.marketId).toBe('B')
    expect(arroz.lastHere?.priceCents).toBe(2390)
    expect(banana.diffPerUnitCents).toBe(-50)
    expect(pao.best).toBeUndefined()

    expect(c.markets).toEqual([
      { marketId: 'B', itemCount: 2, thereCents: 4580 + 1124, hereCents: 4980 + 1049 },
      { marketId: 'C', itemCount: 1, thereCents: 5200, hereCents: 4980 },
    ])
  })
})
