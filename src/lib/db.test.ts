import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import * as db from './db'

beforeEach(async () => {
  await db._resetForTests()
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase('meu-preco')
    req.onsuccess = req.onerror = () => resolve()
  })
})

describe('db', () => {
  it('registra preços e lista por produto', async () => {
    const a = await db.addMarket('Mercado A')
    const b = await db.addMarket('Mercado B')
    await db.touchProduct('789')
    await db.addPrice('789', a.id, 1000)
    await db.addPrice('789', b.id, 900)

    const prices = await db.listPrices('789')
    expect(prices).toHaveLength(2)
    expect((await db.listProducts()).map((p) => p.barcode)).toEqual(['789'])
    expect(await db.countPricesByMarket(a.id)).toBe(1)
  })

  it('apagar mercado apaga os preços dele', async () => {
    const a = await db.addMarket('A')
    const b = await db.addMarket('B')
    await db.addPrice('1', a.id, 100)
    await db.addPrice('1', b.id, 200)
    await db.deleteMarket(a.id)
    expect((await db.listMarkets()).map((m) => m.name)).toEqual(['B'])
    expect((await db.listPrices('1')).map((p) => p.priceCents)).toEqual([200])
  })

  it('exporta e importa backup', async () => {
    const a = await db.addMarket('A')
    await db.addPrice('1', a.id, 100)
    await db.updateProduct('1', { name: 'Arroz 5kg' })
    const backup = JSON.parse(JSON.stringify(await db.exportBackup()))

    await db._resetForTests()
    await new Promise<void>((r) => {
      const req = indexedDB.deleteDatabase('meu-preco')
      req.onsuccess = () => r()
    })
    expect(await db.listMarkets()).toEqual([])

    const r = await db.importBackup(backup)
    expect(r).toEqual({ markets: 1, products: 1, prices: 1 })
    expect((await db.getProduct('1'))?.name).toBe('Arroz 5kg')
    await expect(db.importBackup({ foo: 1 })).rejects.toThrow('inválido')
  })
})

describe('cupom fiscal', () => {
  it('salva vários itens de uma vez e lembra o código do mercado', async () => {
    const m = await db.addMarket('Bom Preço')
    await db.touchProduct('7893500018469')
    await db.saveReceipt(
      m.id,
      [
        { barcode: '7893500018469', name: 'ARROZ 5KG', unitPriceCents: 2490 },
        { barcode: 'cupom:123:2005', name: 'BANANA', alias: '123:2005', unitPriceCents: 699 },
      ],
      { key: 'chave', issuedAt: 1000, totalCents: 3189 },
    )
    expect((await db.listPrices('7893500018469'))[0]).toMatchObject({ priceCents: 2490, createdAt: 1000, source: 'cupom' })
    expect((await db.getProduct('7893500018469'))?.name).toBe('ARROZ 5KG')
    expect((await db.findProductByAlias('123:2005'))?.name).toBe('BANANA')
    expect(await db.getImportedReceipt('chave')).toMatchObject({ marketId: m.id, itemCount: 2, totalCents: 3189 })

    await db.setMarketCnpj(m.id, '123')
    expect((await db.listMarkets())[0].cnpj).toBe('123')
  })

  it('atualiza um banco da versão 1 sem perder dados', async () => {
    await db._resetForTests()
    const { openDB } = await import('idb')
    const old = await openDB('meu-preco', 1, {
      upgrade(d) {
        d.createObjectStore('markets', { keyPath: 'id' })
        const products = d.createObjectStore('products', { keyPath: 'barcode' })
        products.createIndex('byLastSeen', 'lastSeenAt')
        const prices = d.createObjectStore('prices', { keyPath: 'id' })
        prices.createIndex('byBarcode', 'barcode')
        prices.createIndex('byMarket', 'marketId')
      },
    })
    await old.put('markets', { id: 'm1', name: 'Antigo', createdAt: 1 })
    old.close()

    expect((await db.listMarkets()).map((m) => m.name)).toEqual(['Antigo'])
    expect(await db.getImportedReceipt('x')).toBeUndefined()
  })
})
