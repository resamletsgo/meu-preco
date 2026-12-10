import { describe, expect, it } from 'vitest'
import { formatCents, parsePriceToCents } from './money'

describe('parsePriceToCents', () => {
  it.each([
    ['12,90', 1290],
    ['12.90', 1290],
    ['R$ 7,5', 750],
    ['5', 500],
    ['1.234,56', 123456],
    ['1,234.56', 123456],
    ['1.234', 123400],
    [' 0,99 ', 99],
  ])('%s -> %i', (input, cents) => {
    expect(parsePriceToCents(input)).toBe(cents)
  })

  it.each(['', 'abc', '0', '0,00', '1,999', '-3'])('rejeita %s', (input) => {
    expect(parsePriceToCents(input)).toBeNull()
  })
})

describe('formatCents', () => {
  it('formata em reais', () => {
    expect(formatCents(1290).replace(/\s/g, ' ')).toBe('R$ 12,90')
  })
})
