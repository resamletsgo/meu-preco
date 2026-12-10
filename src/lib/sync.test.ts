import 'fake-indexeddb/auto'
import { PGlite } from '@electric-sql/pglite'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { googleClientId, handleLogin, handleLogout, handleSync, hashPassword, HttpError, type Query } from '../../api/sync'
import * as db from './db'
import * as sync from './sync'

let pg: PGlite
const q: Query = async (text, params) => (await pg.query(text, params)).rows as Record<string, unknown>[]

// Google de mentira: o "ID token" é "ok:<sub>:<email>".
const verify = async (t: string) => {
  const [ok, sub, email] = t.split(':')
  if (ok !== 'ok') throw new Error('assinatura inválida')
  return { sub, email }
}
const login = (idToken: string, legacyPassword?: string) => handleLogin(q, { idToken, legacyPassword }, { verify })

/** Liga o cliente à função de verdade, com um Postgres em memória. */
function wireFetch() {
  sync.endpoint.fetch = async (_url, init) => {
    try {
      if (!init) {
        return new Response(JSON.stringify({ googleClientId: 'cliente-teste' }), {
          headers: { 'content-type': 'application/json' },
        })
      }
      const req = JSON.parse(String(init.body))
      const body =
        req.action === 'login'
          ? await handleLogin(q, req, { verify })
          : req.action === 'logout'
            ? await handleLogout(q, req)
            : await handleSync(q, req)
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
  await pg.exec(
    'drop table if exists meu_preco_records, meu_preco_meta, meu_preco_data, meu_preco_sessions; drop sequence if exists meu_preco_seq',
  )
  await wipeDevice()
  wireFetch()
})

describe('/api/sync', () => {
  const m = (name: string, updatedAt: number) => ({
    kind: 'markets',
    id: 'm1',
    data: { id: 'm1', name, createdAt: 1 },
    deleted: false,
    updatedAt,
  })

  it('só sincroniza com sessão do login Google', async () => {
    await expect(handleSync(q, {})).rejects.toThrow('Entre com o Google')
    await expect(handleSync(q, { session: 'x'.repeat(64) })).rejects.toThrow('expirou')
    await expect(login('falso:1:a@b.com')).rejects.toThrow('Google')
    await expect(handleLogin(q, { idToken: 'ok:1:a@b.com' }, { verify, allowedEmails: ['eu@gmail.com'] })).rejects.toThrow(
      'não tem acesso',
    )
    const { session } = await login('ok:1:a@b.com')
    expect((await handleSync(q, { session })).changes).toEqual([])
    await handleLogout(q, { session })
    await expect(handleSync(q, { session })).rejects.toThrow('expirou')
  })

  it('separa os dados por conta e guarda a versão alterada por último', async () => {
    const a = (await login('ok:a:a@b.com')).session
    const b = (await login('ok:b:b@b.com')).session
    await handleSync(q, { session: a, changes: [m('Novo', 200)] })
    await handleSync(q, { session: a, changes: [m('Velho', 100)] })
    let r = await handleSync(q, { session: a, since: 0 })
    expect(r.changes).toHaveLength(1)
    expect(r.changes[0]).toMatchObject({ data: { name: 'Novo' }, updatedAt: 200 })
    expect((await handleSync(q, { session: b, since: 0 })).changes).toEqual([])

    const cursor = r.cursor
    await handleSync(q, {
      session: a,
      changes: [{ kind: 'markets', id: 'm1', data: null, deleted: true, updatedAt: 300 }],
    })
    r = await handleSync(q, { session: a, since: cursor })
    expect(r.changes).toEqual([{ kind: 'markets', id: 'm1', data: null, deleted: true, updatedAt: 300 }])
  })

  it('passa os dados da versão com senha para a primeira conta que entrar com a senha', async () => {
    await login('ok:x:x@b.com') // cria as tabelas
    await q(`insert into meu_preco_meta (key, value) values ('password', $1)`, [await hashPassword('senha-antiga')])
    await q(
      `insert into meu_preco_records (kind, id, data, deleted, updated_at, seq) values ('markets', 'm1', $1, false, 5, 1)`,
      [JSON.stringify({ id: 'm1', name: 'Antigo', createdAt: 1 })],
    )
    expect((await login('ok:a:a@b.com', 'senha-errada')).claimed).toBe(0)
    const r = await login('ok:a:a@b.com', 'senha-antiga')
    expect(r.claimed).toBe(1)
    expect((await handleSync(q, { session: r.session })).changes[0]).toMatchObject({ data: { name: 'Antigo' } })
    // Só uma vez.
    expect((await login('ok:b:b@b.com', 'senha-antiga')).claimed).toBe(0)
  })

  it('só publica um ID do cliente Google de verdade, nunca a chave secreta', () => {
    expect(googleClientId({ GOOGLE_CLIENT_ID: ' 123-abc.apps.googleusercontent.com ' })).toBe('123-abc.apps.googleusercontent.com')
    expect(googleClientId({ GOOGLE_CLIENT_ID: 'GOCSPX-segredo' })).toBeNull()
    expect(googleClientId({})).toBeNull()
  })

  it('recusa alterações inválidas', async () => {
    const { session } = await login('ok:1:a@b.com')
    await expect(
      handleSync(q, { session, changes: [{ kind: 'users', id: 'x', data: {}, deleted: false, updatedAt: 1 }] }),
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
    await sync.loginWithGoogle('ok:renato:r@gmail.com')
    expect(sync.getSyncStatus()).toMatchObject({ connected: true, pending: 0, email: 'r@gmail.com' })
    expect(sync.getSyncStatus().error).toBeUndefined()

    // Celular novo (ou navegador limpo).
    await wipeDevice()
    expect(await db.listMarkets()).toEqual([])
    await sync.startSync()
    await expect(sync.loginWithGoogle('falso')).rejects.toThrow('Google')
    await sync.loginWithGoogle('ok:renato:r@gmail.com')

    expect((await db.listMarkets()).map((m) => m.name)).toEqual(['Mercado A'])
    expect((await db.getProduct('789'))?.name).toBe('Café 500g')
    expect((await db.listPrices('789')).map((p) => p.priceCents)).toEqual([1299])
    expect((await db.listPrices('111')).map((p) => p.priceCents)).toEqual([499])
    expect(await db.getImportedReceipt('chave1')).toMatchObject({ totalCents: 499 })
  })

  it('leva alterações e exclusões para a nuvem', async () => {
    await sync.startSync()
    await sync.loginWithGoogle('ok:renato:r@gmail.com')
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
    await sync.loginWithGoogle('ok:renato:r@gmail.com')
    expect((await db.listMarkets()).map((m) => m.name)).toEqual(['B novo'])
    expect(await db.listPrices('1')).toEqual([])
  })

  it('sem internet guarda na fila e não perde nada', async () => {
    await sync.startSync()
    await sync.loginWithGoogle('ok:renato:r@gmail.com')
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

  it('aparelho que usava a senha antiga entra com o Google e leva os dados antigos', async () => {
    await login('ok:x:x@b.com')
    await q(`insert into meu_preco_meta (key, value) values ('password', $1)`, [await hashPassword('senha-antiga')])
    await q(
      `insert into meu_preco_records (kind, id, data, deleted, updated_at, seq) values ('markets', 'm9', $1, false, 5, 1)`,
      [JSON.stringify({ id: 'm9', name: 'Da nuvem antiga', createdAt: 1 })],
    )
    // Configuração salva pela versão anterior do app.
    await db.setMeta('sync', { password: 'senha-antiga', cursor: 3 })
    await db.addMarket('Só no celular')
    await sync.startSync()
    expect(sync.getSyncStatus()).toMatchObject({ connected: false, needsLogin: true })

    expect(await sync.loginWithGoogle('ok:renato:r@gmail.com')).toBe(1)
    expect((await db.listMarkets()).map((m) => m.name)).toEqual(['Da nuvem antiga', 'Só no celular'])

    await sync.logout()
    expect(sync.getSyncStatus().connected).toBe(false)
    await wipeDevice()
    await sync.startSync()
    await sync.loginWithGoogle('ok:renato:r@gmail.com')
    expect((await db.listMarkets()).map((m) => m.name)).toEqual(['Da nuvem antiga', 'Só no celular'])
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
