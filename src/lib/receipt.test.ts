import { describe, expect, it } from 'vitest'
import ib from './fixtures/cupom-ib.json'
import ibNavegador from './fixtures/linhas-ib-navegador.json'
import perolaNavegador from './fixtures/linhas-perola-navegador.json'
import perola from './fixtures/cupom-perola.json'
import {
  boxesToLines,
  fixWords,
  isValidAccessKey,
  isValidCnpj,
  isValidGtin,
  monthFromAccessKey,
  parseBrNumber,
  parseReceiptLines,
} from './receipt'

// As fixtures são o que o leitor de texto (PaddleOCR) achou nas fotos de dois cupons reais.

describe('números e códigos', () => {
  it('lê números no formato brasileiro', () => {
    expect(parseBrNumber('1.234,56')).toBe(1234.56)
    expect(parseBrNumber('0,515')).toBe(0.515)
    expect(parseBrNumber('Qtde.: 3')).toBe(3)
    expect(parseBrNumber('')).toBeNull()
  })

  it('valida EAN', () => {
    expect(isValidGtin('7893500018469')).toBe(true)
    expect(isValidGtin('7893500018468')).toBe(false)
    expect(isValidGtin('2005')).toBe(false)
    expect(isValidGtin('96385074')).toBe(true)
  })

  it('valida CNPJ e chave de acesso', () => {
    expect(isValidCnpj('11050801000188')).toBe(true)
    expect(isValidCnpj('91050801000188')).toBe(false)
    expect(isValidAccessKey('33261211050801000188651160000119121000120013')).toBe(true)
    expect(isValidAccessKey('33261211050801000188651160000119121000120014')).toBe(false)
    expect(monthFromAccessKey('33261216564133000392651020004246591004248694')).toBe('12/2026')
  })

  it('arruma letras lidas como números', () => {
    expect(fixWords('PA0 PANC0 MILH0 500')).toBe('PAO PANCO MILHO 500')
    expect(fixWords('QUEIJO C0TTA6E T.200')).toBe('QUEIJO COTTAGE T.200')
    expect(fixWords('CR DENTAL 0RAL-B 4 1 70')).toBe('CR DENTAL ORAL-B 4 1 70')
    expect(fixWords('QUEIJ0 C01TAGE')).toBe('QUEIJO COITAGE')
    expect(fixWords('LEITE P.Z.L.1LT')).toBe('LEITE P.Z.L.1LT')
    expect(fixWords('ARROZ 5KG')).toBe('ARROZ 5KG')
    expect(fixWords('CR DENTAL 0RAL-B4170')).toBe('CR DENTAL ORAL-B4170')
  })
})

describe('cupom do Pérola (itens de peso, valores deslocados pela curva do papel)', () => {
  const r = parseReceiptLines(boxesToLines(perola))

  it('lê o cabeçalho e o rodapé', () => {
    expect(r.cnpj).toBe('16564133000392')
    expect(r.accessKey).toBe('33261216564133000392651020004246591004248694')
    expect(r.totalCents).toBe(12207)
    // A data ficou fora da foto.
    expect(r.issuedAt).toBeUndefined()
  })

  it('lê os 11 itens com código, nome e preço unitário', () => {
    expect(r.items.map((i) => [i.code, i.name, i.quantity, i.unit, i.unitPriceCents, i.totalCents])).toEqual([
      ['175', 'PAO FRAHCES KG', 0.27, 'KG', 2490, 672],
      ['10', 'BANANA PRATA KG', 1.15, 'KG', 899, 1033],
      ['19', 'CENOURA KG', 0.515, 'KG', 699, 359],
      ['13', 'BATATA INGLESA KG', 0.855, 'KG', 990, 846],
      ['4', 'MANGA PALMER KG', 0.49, 'KG', 899, 440],
      ['64', 'ALHO KG', 0.06, 'KG', 2490, 149],
      ['7891203010209', 'PAO PANCO MILHO 500', 1, 'UN', 1349, 1349],
      ['7896030519826', 'QUEIJO COTTAGE T.200', 1, 'UN', 1590, 1590],
      ['7896045106851', 'CAFE 3 CORACOES G.250', 1, 'UN', 2890, 2890],
      ['56', 'MORANGO BOJ', 1, 'UN', 899, 899],
      ['7894900027006', 'REFRIG COCA COLA 1500', 2, 'UN', 990, 1980],
    ])
    expect(r.items.every((i) => !i.warning)).toBe(true)
    expect(r.warnings).toEqual([])
  })
})

describe('cupom do I&B', () => {
  const r = parseReceiptLines(boxesToLines(ib))

  it('lê mercado, CNPJ (corrigido pela chave), data e total', () => {
    expect(r.marketName).toBe('I&B BE SANTA ROSA CONERCIO DE ALIHENTOS')
    expect(r.cnpj).toBe('11050801000188')
    expect(r.issuedAt).toBe(Date.parse('2026-12-12T10:47:56-03:00'))
    expect(r.totalCents).toBe(2077)
  })

  it('lê os itens', () => {
    expect(r.items.map((i) => [i.code, i.name, i.quantity, i.unitPriceCents])).toEqual([
      ['7898215152811', 'LEITE P.Z.L.1LT', 2, 789],
      ['7500435122764', 'CR DENTAL ORAL-B 4 1 70', 1, 499],
    ])
  })
})

describe('mesmas fotos lidas no navegador (Chromium)', () => {
  it('Pérola: "CHPJ" mal lido, CNPJ e nome vêm mesmo assim', () => {
    const r = parseReceiptLines(perolaNavegador)
    expect(r.cnpj).toBe('16564133000392')
    expect(r.marketName).toMatch(/^PEROLA/)
    expect(r.marketName).not.toMatch(/[^A-Z0-9 &.-]/)
    expect(r.items).toHaveLength(11)
    expect(r.items.at(-1)).toMatchObject({ code: '7894900027006', quantity: 2, unitPriceCents: 990 })
    expect(r.items[7].name).toBe('QUEIJO COITAGE T.200')
    expect(r.warnings).toEqual([])
  })

  it('I&B: chave com um número mal lido ainda é guardada', () => {
    const r = parseReceiptLines(ibNavegador)
    expect(r.cnpj).toBe('11050801000188')
    expect(r.accessKey).toHaveLength(44)
    expect(r.items.map((i) => [i.code, i.unitPriceCents])).toEqual([
      ['7898215152811', 789],
      ['7500435122764', 499],
    ])
  })
})

describe('casos difíceis', () => {
  const header = ['CNPJ: 11.050.801/0001-88 MERCADO TESTE LTDA', 'Código Descrição Qtde. Un Vl.Unit Vl.Total']

  it('avisa quando um item fica sem preço e quando a soma não bate', () => {
    const r = parseReceiptLines([
      ...header,
      '7894900027006 REFRIG COCA COLA 1500 2 UN 9,90 19,80',
      '7896045106851 CAFE 3 CORACOES G.250',
      'Qtde. total de itens 2',
      'Valor total R$ 28,79',
    ])
    expect(r.marketName).toBe('MERCADO TESTE')
    expect(r.items[1]).toMatchObject({ unitPriceCents: 0, warning: 'preço não encontrado na foto' })
    expect(r.warnings.join(' ')).toMatch(/2 itens e 1 preço/)
    expect(r.warnings.join(' ')).toMatch(/soma dos itens/)
  })

  it('marca código de barras que não fecha e conta que não bate', () => {
    const r = parseReceiptLines([
      ...header,
      '7894900027007 REFRIG COCA COLA 1500 2 UN 9,90 19,80',
      '7896045106851 CAFE 3 CORACOES G.250 1 UN 8,99 9,99',
      'Valor total R$ 29,79',
    ])
    expect(r.items[0].warning).toMatch(/código de barras/)
    expect(r.items[1].warning).toMatch(/não bate/)
    // Com quantidade inteira, o preço unitário segue o total.
    expect(r.items[1].unitPriceCents).toBe(999)
  })

  it('aceita números com dois pontos ou letra O', () => {
    const r = parseReceiptLines([...header, '56 MORANGO BDJ 2UN 9:90 19,80', 'Valor total R$ 19,8O'])
    expect(r.items[0]).toMatchObject({ code: '56', quantity: 2, unitPriceCents: 990 })
  })
})
