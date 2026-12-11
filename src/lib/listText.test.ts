import { describe, expect, it } from 'vitest'
import { formatQty, guessProduct, parseItemText, parsePastedList, priceMultiplier } from './listText'
import type { Product } from './types'

describe('parseItemText', () => {
  it.each([
    ['arroz 5kg', { name: 'arroz', qty: 5, unit: 'kg' }],
    ['arroz 5 kg', { name: 'arroz', qty: 5, unit: 'kg' }],
    ['leite 2', { name: 'leite', qty: 2 }],
    ['leite x2', { name: 'leite', qty: 2 }],
    ['2x pão', { name: 'pão', qty: 2 }],
    ['pão', { name: 'pão', qty: 1 }],
    ['1,5 kg de batata', { name: 'batata', qty: 1.5, unit: 'kg' }],
    ['ovos 2 dúzias', { name: 'ovos', qty: 2, unit: 'dz' }],
    ['- detergente 3', { name: 'detergente', qty: 3 }],
    ['refrigerante 2 litros', { name: 'refrigerante', qty: 2, unit: 'L' }],
  ])('%s', (text, expected) => {
    const r = parseItemText(text)
    expect({ ...r, unit: r.unit }).toEqual({ unit: undefined, ...expected })
  })
})

describe('parsePastedList', () => {
  it('lê lista do WhatsApp', () => {
    const text = 'Lista do mercado:\n\n• arroz 5kg\n2) leite 6\n[10:32, 11/12/2026] Ana: café\n✅ pão\n'
    expect(parsePastedList(text).map((i) => [i.name, i.qty, i.unit])).toEqual([
      ['arroz', 5, 'kg'],
      ['leite', 6, undefined],
      ['café', 1, undefined],
      ['pão', 1, undefined],
    ])
  })
})

describe('quantidade', () => {
  it('formata e multiplica', () => {
    expect(formatQty(1)).toBe('')
    expect(formatQty(2)).toBe('2×')
    expect(formatQty(5, 'kg')).toBe('5kg')
    expect(formatQty(2, 'pct')).toBe('2 pct')
    expect(priceMultiplier(5, 'kg')).toBe(1)
    expect(priceMultiplier(3, 'pct')).toBe(3)
  })
})

describe('guessProduct', () => {
  const p = (barcode: string, name: string, lastSeenAt = 1): Product => ({ barcode, name, createdAt: 0, lastSeenAt })
  const products = [p('1', 'Doce de Leite Moça 395g', 5), p('2', 'Leite Integral Italac 1L', 2), p('3', 'Arroz Tio João 5kg', 3)]

  it('prefere o produto que começa com a palavra', () => {
    expect(guessProduct('leite', products)?.barcode).toBe('2')
  })
  it('ignora acentos e plural', () => {
    expect(guessProduct('Arroz', products)?.barcode).toBe('3')
    expect(guessProduct('leites italac', products)?.barcode).toBe('2')
  })
  it('não chuta quando falta palavra', () => {
    expect(guessProduct('arroz integral', products)).toBeUndefined()
    expect(guessProduct('feijão', products)).toBeUndefined()
  })
})
