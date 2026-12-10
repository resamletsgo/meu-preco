import 'fake-indexeddb/auto'
import { PGlite } from '@electric-sql/pglite'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { handleSync, HttpError, type Query } from '../../api/sync'
import * as db from './db'
import * as sync from './sync'

let pg: PGlite
const q: Query = async (text, params) => (await pg.query(text, params)).rows as Record<string, unknown>[]

/** Liga o cliente à função de verdade, com um Postgres em memória. */
function wireFetch() {
  sync.endpoint.fetch = async (_url, init) => {
    try {
      const body = await handleSync(q, JSON.parse(String(init?.body)))
      return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
    } catch (e) {
      const err = e as HttpError
      return new Response(JSON.stringify({ error: err.message, code: err.code }), {
        status: err.status ?? 500,
        headers: { 'content-type': 'application/json' },
      })
    }
  }
}

async function wipeDevice() {
  sync._resetSyncForTests()
  await db._resetForTests()
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase('meu-preco')
    req.onsuccess = req.onerror = () => resolve()
  })
}

beforeAll(async () => {
  pg = new PGlite()
})

beforeEach(async () => {
  await pg.exec('drop table if exists meu_preco_records; drop table if exists meu_preco_meta; drop sequence if exists meu_preco_seq')
  await wipeDevice()
  wireFetch()
})

describe('/api/sync', () => {
  it('a primeira senha vira a senha do banco', async () => {
    await handleSync(q, { password: 'segredo1' })
    await expect(handleSync(q, { password: 'outra-senha' })).rejects.toThrow('Senha errada')
    await expect(handleSync(q, { password: '123' })).rejects.toThrow('6 caracteres')
    expect((await handleSync(q, { password: 'segredo1' })).changes).toEqual([])
  })

  it('guarda a versão alterada por último', async () => {
    const m = (name: string, updatedAt: number) => ({
      kind: 'markets',
      id: 'm1',
      data: { id: 'm1', name, createdAt: 1 },
      deleted: false,
      updatedAt,
    })
    await handleSync(q, { password: 'segredo1', changes: [m('Novo', 200)] })
    await handleSync(q, { password: 'segredo1', changes: [m('Velho', 100)] })
    let r = await handleSync(q, { password: 'segredo1', since: 0 })
    expect(r.changes).toHaveLength(1)
    expect(r.changes[0]).toMatchObject({ data: { name: 'Novo' }, updatedAt: 200 })

    const cursor = r.cursor
    await handleSync(q, {
      password: 'segredo1',
      changes: [{ kind: 'markets', id: 'm1', data: null, deleted: true, updatedAt: 300 }],
    })
    r = await handleSync(q, { password: 'segredo1', since: cursor })
    expect(r.changes).toEqual([{ kind: 'markets', id: 'm1', data: null, deleted: true, updatedAt: 300 }])
  })

  it('recusa alterações inválidas', async () => {
    await expect(
      handleSync(q, { password: 'segredo1', changes: [{ kind: 'users', id: 'x', data: {}, deleted: false, updatedAt: 1 }] }),
    ).rejects.toThrow('inválida')
  })
})

describe('sincronização do app', () => {
  it('sobe os dados que já estavam no celular e recupera num aparelho novo', async () => {
    // Dados criados antes de ligar a nuvem.
    const a = await db.addMarket('Mercado A')
    await db.addPrice('789', a.id, 1299)
    await db.updateProduct('789', { name: 'Café 500g' })
    await db.saveReceipt(a.id, [{ barcode: '111', name: 'LEITE', unitPriceCents: 499 }], {
      key: 'chave1',
      totalCents: 499,
    })

    await sync.startSync()
    await sync.connect('minha-senha')
    expect(sync.getSyncStatus()).toMatchObject({ connected: true, pending: 0 })
    expect(sync.getSyncStatus().error).toBeUndefined()

    // Celular novo (ou navegador limpo).
    await wipeDevice()
    expect(await db.listMarkets()).toEqual([])
    await sync.startSync()
    await expect(sync.connect('senha-errada')).rejects.toThrow('Senha errada')
    await sync.connect('minha-senha')

    expect((await db.listMarkets()).map((m) => m.name)).toEqual(['Mercado A'])
    expect((await db.getProduct('789'))?.name).toBe('Café 500g')
    expect((await db.listPrices('789')).map((p) => p.priceCents)).toEqual([1299])
    expect((await db.listPrices('111')).map((p) => p.priceCents)).toEqual([499])
    expect(await db.getImportedReceipt('chave1')).toMatchObject({ totalCents: 499 })
  })

  it('leva alterações e exclusões para a nuvem', async () => {
    await sync.startSync()
    await sync.connect('minha-senha')
    const a = await db.addMarket('A')
    const b = await db.addMarket('B')
    await db.addPrice('1', a.id, 100)
    await db.renameMarket(b.id, 'B novo')
    await db.deleteMarket(a.id)
    expect(await db.countOutbox()).toBeGreaterThan(0)
    await sync.syncNow()
    expect(await db.countOutbox()).toBe(0)

    await wipeDevice()
    await sync.startSync()
    await sync.connect('minha-senha')
    expect((await db.listMarkets()).map((m) => m.name)).toEqual(['B novo'])
    expect(await db.listPrices('1')).toEqual([])
  })

  it('sem internet guarda na fila e não perde nada', async () => {
    await sync.startSync()
    await sync.connect('minha-senha')
    sync.endpoint.fetch = async () => {
      throw new TypeError('Failed to fetch')
    }
    await db.addMarket('Offline')
    await sync.syncNow()
    expect(sync.getSyncStatus().error).toMatch('Sem conexão')
    expect(await db.countOutbox()).toBe(1)

    wireFetch()
    await sync.syncNow()
    expect(sync.getSyncStatus().error).toBeUndefined()
    expect(await db.countOutbox()).toBe(0)
  })

  it('não troca uma alteração local mais nova por uma da nuvem', async () => {
    const m = await db.addMarket('Local')
    await db.clearOutbox(await db.readOutbox(10))
    await db.renameMarket(m.id, 'Local novo')
    const n = await db.applyRemote([
      { kind: 'markets', id: m.id, data: { ...m, name: 'Antigo da nuvem' }, deleted: false, updatedAt: 1 },
    ])
    expect(n).toBe(0)
    expect((await db.listMarkets())[0].name).toBe('Local novo')
  })
})
