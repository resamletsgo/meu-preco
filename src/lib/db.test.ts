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
