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

describe('listas de compras', () => {
  it('cria lista, itens, marca com preço pago e finaliza', async () => {
    const m = await db.addMarket('Mercado A')
    const l = await db.addList('Mês')
    const other = await db.addList('Próxima')
    const [arroz, leite, cafe] = await db.addItems(l.id, [
      { name: 'arroz', qty: 1, barcode: '789' },
      { name: 'leite', qty: 2 },
      { name: 'café', qty: 1 },
    ])
    await db.setShopping(l.id, m.id)
    expect((await db.getList(l.id))?.shoppingSince).toBeTypeOf('number')
    expect((await db.getList(l.id))?.marketId).toBe(m.id)

    await db.setItemStatus(arroz.id, 'got', { cents: 2590, marketId: m.id })
    await db.setItemStatus(leite.id, 'got', { cents: 499, marketId: m.id })
    await db.setItemStatus(cafe.id, 'missing')

    // O preço pago entra no histórico de preços.
    expect((await db.listPrices('789')).map((p) => p.priceCents)).toEqual([2590])
    const leiteItem = (await db.listItems(l.id)).find((i) => i.id === leite.id)!
    expect(leiteItem.barcode).toBe('nome:leite')
    expect((await db.getProduct('nome:leite'))?.name).toBe('leite')

    // Corrigir o preço atualiza o mesmo registro.
    await db.setItemStatus(arroz.id, 'got', { cents: 2490, marketId: m.id })
    expect((await db.listPrices('789')).map((p) => p.priceCents)).toEqual([2490])

    const purchase = await db.finishPurchase(l.id, { kind: 'move', listId: other.id })
    expect(purchase.marketId).toBe(m.id)
    expect(purchase.totalCents).toBe(2490 + 499 * 2)
    expect(purchase.items).toHaveLength(3)
    expect(await db.listItems(l.id)).toEqual([])
    const moved = await db.listItems(other.id)
    expect(moved.map((i) => [i.name, i.status])).toEqual([['café', undefined]])
    expect((await db.getList(l.id))?.shoppingSince).toBeUndefined()
    expect((await db.getList(l.id))?.marketId).toBeUndefined()
    expect((await db.listPurchases()).map((p) => p.id)).toEqual([purchase.id])
  })

  it('desmarcar apaga o preço do histórico', async () => {
    const m = await db.addMarket('A')
    const l = await db.addList('L')
    const [it1] = await db.addItems(l.id, [{ name: 'pão', qty: 1, barcode: '1' }])
    await db.setItemStatus(it1.id, 'got', { cents: 100, marketId: m.id })
    await db.setItemStatus(it1.id, undefined)
    expect(await db.listPrices('1')).toEqual([])
  })

  it('apagar lista apaga os itens', async () => {
    const l = await db.addList('L')
    await db.addItems(l.id, [{ name: 'a', qty: 1 }])
    await db.deleteList(l.id)
    expect(await db.listLists()).toEqual([])
    expect(await db.listItems(l.id)).toEqual([])
  })
})

describe('vincular código de barras', () => {
  it('passa preços e itens de um produto sem código para o código lido', async () => {
    const m = await db.addMarket('A')
    const l = await db.addList('L')
    const [it1] = await db.addItems(l.id, [{ name: 'leite', qty: 1 }])
    await db.setItemStatus(it1.id, 'got', { cents: 499, marketId: m.id })
    expect((await db.listItems(l.id))[0].barcode).toBe('nome:leite')

    await db.linkBarcode('nome:leite', '7891000100103')
    expect(await db.getProduct('nome:leite')).toBeUndefined()
    expect((await db.getProduct('7891000100103'))?.name).toBe('leite')
    expect((await db.listPrices('7891000100103')).map((p) => p.priceCents)).toEqual([499])
    expect((await db.listItems(l.id))[0].barcode).toBe('7891000100103')
  })

  it('não apaga um produto que já tem código', async () => {
    await db.touchProduct('111')
    await db.linkBarcode('111', '222', 'Arroz')
    expect(await db.getProduct('111')).toBeDefined()
    expect((await db.getProduct('222'))?.name).toBe('Arroz')
  })
})
