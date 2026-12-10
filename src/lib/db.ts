import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { newId } from './id'
import type { Backup, ImportedReceipt, Market, PriceEntry, Product } from './types'

/** Tipos de registro que vão para a nuvem (nome do store no IndexedDB). */
export type SyncKind = 'markets' | 'products' | 'prices' | 'receipts'
export const SYNC_KINDS: SyncKind[] = ['markets', 'products', 'prices', 'receipts']
const KEY_FIELD: Record<SyncKind, string> = { markets: 'id', products: 'barcode', prices: 'id', receipts: 'key' }

/** Alteração local ainda não enviada para a nuvem. */
export interface OutboxEntry {
  /** "<tipo>:<id>" */
  key: string
  kind: SyncKind
  id: string
  /** Quando foi alterado (vence a alteração mais recente). */
  updatedAt: number
}

interface MeuPrecoDB extends DBSchema {
  outbox: { key: string; value: OutboxEntry }
  meta: { key: string; value: unknown }
  markets: { key: string; value: Market }
  products: { key: string; value: Product; indexes: { byLastSeen: number; byAlias: string } }
  receipts: { key: string; value: ImportedReceipt }
  prices: {
    key: string
    value: PriceEntry
    indexes: { byBarcode: string; byMarket: string }
  }
}

let dbPromise: Promise<IDBPDatabase<MeuPrecoDB>> | undefined

function db() {
  dbPromise ??= openDB<MeuPrecoDB>('meu-preco', 3, {
    upgrade(d, oldVersion, _newVersion, tx) {
      if (oldVersion < 1) {
        d.createObjectStore('markets', { keyPath: 'id' })
        const products = d.createObjectStore('products', { keyPath: 'barcode' })
        products.createIndex('byLastSeen', 'lastSeenAt')
        const prices = d.createObjectStore('prices', { keyPath: 'id' })
        prices.createIndex('byBarcode', 'barcode')
        prices.createIndex('byMarket', 'marketId')
      }
      if (oldVersion < 2) {
        // Versão 2: importação de cupom fiscal.
        tx.objectStore('products').createIndex('byAlias', 'aliases', { multiEntry: true })
        d.createObjectStore('receipts', { keyPath: 'key' })
      }
      if (oldVersion < 3) {
        // Versão 3: sincronização com a nuvem.
        d.createObjectStore('outbox', { keyPath: 'key' })
        d.createObjectStore('meta')
      }
    },
  })
  return dbPromise
}

// ---------- Registro de alterações (para a sincronização) ----------

type AnyTx = { objectStore(name: 'outbox'): { put(v: OutboxEntry): Promise<unknown> } }

let changeListener: (() => void) | undefined
/** Chamado depois de cada alteração local (a sincronização usa para agendar o envio). */
export function setChangeListener(fn: (() => void) | undefined) {
  changeListener = fn
}

function track(tx: AnyTx, kind: SyncKind, id: string, updatedAt = Date.now()) {
  return tx.objectStore('outbox').put({ key: `${kind}:${id}`, kind, id, updatedAt })
}

function changed() {
  changeListener?.()
}

/** Só para testes: fecha a conexão para abrir um banco novo. */
export async function _resetForTests() {
  if (dbPromise) (await dbPromise).close()
  dbPromise = undefined
}

// ---------- Mercados ----------

export async function listMarkets(): Promise<Market[]> {
  const all = await (await db()).getAll('markets')
  return all.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
}

export async function addMarket(name: string): Promise<Market> {
  const market: Market = { id: newId(), name: name.trim(), createdAt: Date.now() }
  const tx = (await db()).transaction(['markets', 'outbox'], 'readwrite')
  await Promise.all([tx.objectStore('markets').put(market), track(tx, 'markets', market.id)])
  await tx.done
  changed()
  return market
}

async function patchMarket(id: string, fn: (m: Market) => Market | undefined) {
  const tx = (await db()).transaction(['markets', 'outbox'], 'readwrite')
  const m = await tx.objectStore('markets').get(id)
  const next = m && fn(m)
  if (next) await Promise.all([tx.objectStore('markets').put(next), track(tx, 'markets', id)])
  await tx.done
  if (next) changed()
}

export async function setMarketCnpj(id: string, cnpj: string) {
  await patchMarket(id, (m) => (m.cnpj !== cnpj ? { ...m, cnpj } : undefined))
}

export async function renameMarket(id: string, name: string) {
  await patchMarket(id, (m) => ({ ...m, name: name.trim() }))
}

/** Apaga o mercado e todos os preços registrados nele. */
export async function deleteMarket(id: string) {
  const tx = (await db()).transaction(['markets', 'prices', 'outbox'], 'readwrite')
  const keys = await tx.objectStore('prices').index('byMarket').getAllKeys(id)
  await Promise.all([
    ...keys.map((k) => tx.objectStore('prices').delete(k)),
    ...keys.map((k) => track(tx, 'prices', k)),
    tx.objectStore('markets').delete(id),
    track(tx, 'markets', id),
  ])
  await tx.done
  changed()
}

export async function countPricesByMarket(id: string): Promise<number> {
  return (await db()).countFromIndex('prices', 'byMarket', id)
}

// ---------- Produtos ----------

export async function getProduct(barcode: string): Promise<Product | undefined> {
  return (await db()).get('products', barcode)
}

/** Registra uma consulta (escaneamento). Cria o produto se for a primeira vez. */
export async function touchProduct(barcode: string): Promise<Product> {
  const tx = (await db()).transaction(['products', 'outbox'], 'readwrite')
  const now = Date.now()
  const existing = await tx.objectStore('products').get(barcode)
  const product: Product = existing
    ? { ...existing, lastSeenAt: now }
    : { barcode, createdAt: now, lastSeenAt: now }
  await Promise.all([tx.objectStore('products').put(product), track(tx, 'products', barcode)])
  await tx.done
  changed()
  return product
}

export async function updateProduct(barcode: string, patch: Partial<Pick<Product, 'name' | 'brand'>>) {
  const tx = (await db()).transaction(['products', 'outbox'], 'readwrite')
  const p = await tx.objectStore('products').get(barcode)
  if (p) await Promise.all([tx.objectStore('products').put({ ...p, ...patch }), track(tx, 'products', barcode)])
  await tx.done
  if (p) changed()
}

/** Produtos do mais recente para o mais antigo. */
export async function listProducts(): Promise<Product[]> {
  const all = await (await db()).getAllFromIndex('products', 'byLastSeen')
  return all.reverse()
}

export async function deleteProduct(barcode: string) {
  const tx = (await db()).transaction(['products', 'prices', 'outbox'], 'readwrite')
  const keys = await tx.objectStore('prices').index('byBarcode').getAllKeys(barcode)
  await Promise.all([
    ...keys.map((k) => tx.objectStore('prices').delete(k)),
    ...keys.map((k) => track(tx, 'prices', k)),
    tx.objectStore('products').delete(barcode),
    track(tx, 'products', barcode),
  ])
  await tx.done
  changed()
}

// ---------- Preços ----------

export async function addPrice(
  barcode: string,
  marketId: string,
  priceCents: number,
  opts: { createdAt?: number; source?: PriceEntry['source'] } = {},
): Promise<PriceEntry> {
  const entry: PriceEntry = { id: newId(), barcode, marketId, priceCents, createdAt: opts.createdAt ?? Date.now() }
  if (opts.source) entry.source = opts.source
  const tx = (await db()).transaction(['prices', 'outbox'], 'readwrite')
  await Promise.all([tx.objectStore('prices').put(entry), track(tx, 'prices', entry.id)])
  await tx.done
  await touchProduct(barcode)
  return entry
}

export async function listPrices(barcode: string): Promise<PriceEntry[]> {
  const all = await (await db()).getAllFromIndex('prices', 'byBarcode', barcode)
  return all.sort((a, b) => b.createdAt - a.createdAt)
}

export async function listAllPrices(): Promise<PriceEntry[]> {
  return (await db()).getAll('prices')
}

export async function deletePrice(id: string) {
  const tx = (await db()).transaction(['prices', 'outbox'], 'readwrite')
  await Promise.all([tx.objectStore('prices').delete(id), track(tx, 'prices', id)])
  await tx.done
  changed()
}

// ---------- Cupom fiscal ----------

export async function findProductByAlias(alias: string): Promise<Product | undefined> {
  return (await db()).getFromIndex('products', 'byAlias', alias)
}

export async function getImportedReceipt(key: string): Promise<ImportedReceipt | undefined> {
  return (await db()).get('receipts', key)
}

export interface ReceiptLine {
  barcode: string
  name: string
  /** Código do cupom a lembrar para este produto ("<cnpj>:<código>"). */
  alias?: string
  unitPriceCents: number
}

/**
 * Salva de uma vez os itens de um cupom: cria os produtos que faltam, guarda o
 * nome se o produto ainda não tem, lembra o código do cupom e registra o preço.
 */
export async function saveReceipt(
  marketId: string,
  lines: ReceiptLine[],
  info: { key?: string; issuedAt?: number; totalCents: number },
) {
  const d = await db()
  const now = Date.now()
  const createdAt = info.issuedAt && info.issuedAt <= now ? info.issuedAt : now
  const tx = d.transaction(['products', 'prices', 'receipts', 'outbox'], 'readwrite')
  const products = tx.objectStore('products')
  const prices = tx.objectStore('prices')
  for (const line of lines) {
    const existing = await products.get(line.barcode)
    const product: Product = existing
      ? { ...existing, lastSeenAt: Math.max(existing.lastSeenAt, createdAt) }
      : { barcode: line.barcode, createdAt: now, lastSeenAt: createdAt }
    if (!product.name && line.name) product.name = line.name
    if (line.alias && !product.aliases?.includes(line.alias)) product.aliases = [...(product.aliases ?? []), line.alias]
    await products.put(product)
    await track(tx, 'products', product.barcode)
    const priceId = newId()
    await prices.put({
      id: priceId,
      barcode: line.barcode,
      marketId,
      priceCents: line.unitPriceCents,
      createdAt,
      source: 'cupom',
    })
    await track(tx, 'prices', priceId)
  }
  if (info.key) {
    await tx.objectStore('receipts').put({
      key: info.key,
      marketId,
      issuedAt: info.issuedAt,
      totalCents: info.totalCents,
      itemCount: lines.length,
      importedAt: now,
    })
    await track(tx, 'receipts', info.key)
  }
  await tx.done
  changed()
}

// ---------- Backup ----------

export async function exportBackup(): Promise<Backup> {
  const d = await db()
  return {
    app: 'meu-preco',
    version: 1,
    exportedAt: Date.now(),
    markets: await d.getAll('markets'),
    products: await d.getAll('products'),
    prices: await d.getAll('prices'),
    receipts: await d.getAll('receipts'),
  }
}

/** Junta o backup aos dados atuais (registros com o mesmo id são substituídos). */
export async function importBackup(data: unknown): Promise<{ markets: number; products: number; prices: number }> {
  const b = data as Partial<Backup>
  if (!b || b.app !== 'meu-preco' || !Array.isArray(b.markets) || !Array.isArray(b.products) || !Array.isArray(b.prices)) {
    throw new Error('Arquivo de backup inválido.')
  }
  const receipts = Array.isArray(b.receipts) ? b.receipts : []
  const tx = (await db()).transaction(['markets', 'products', 'prices', 'receipts', 'outbox'], 'readwrite')
  await Promise.all([
    ...receipts.map((r) => tx.objectStore('receipts').put(r)),
    ...receipts.map((r) => track(tx, 'receipts', r.key)),
    ...b.markets.map((m) => tx.objectStore('markets').put(m)),
    ...b.markets.map((m) => track(tx, 'markets', m.id)),
    ...b.products.map((p) => tx.objectStore('products').put(p)),
    ...b.products.map((p) => track(tx, 'products', p.barcode)),
    ...b.prices.map((p) => tx.objectStore('prices').put(p)),
    ...b.prices.map((p) => track(tx, 'prices', p.id)),
  ])
  await tx.done
  changed()
  return { markets: b.markets.length, products: b.products.length, prices: b.prices.length }
}

// ---------- Sincronização ----------

export async function getMeta<T>(key: string): Promise<T | undefined> {
  return (await (await db()).get('meta', key)) as T | undefined
}

export async function setMeta(key: string, value: unknown) {
  const d = await db()
  if (value === undefined) await d.delete('meta', key)
  else await d.put('meta', value, key)
}

export async function countOutbox(): Promise<number> {
  return (await db()).count('outbox')
}

export async function readOutbox(limit: number): Promise<OutboxEntry[]> {
  return (await db()).getAll('outbox', undefined, limit)
}

export async function getRecord(kind: SyncKind, id: string): Promise<unknown> {
  return (await db()).get(kind, id)
}

/** Tira da fila as alterações enviadas, se não mudaram de novo durante o envio. */
export async function clearOutbox(sent: OutboxEntry[]) {
  const tx = (await db()).transaction('outbox', 'readwrite')
  for (const e of sent) {
    const cur = await tx.store.get(e.key)
    if (cur && cur.updatedAt === e.updatedAt) await tx.store.delete(e.key)
  }
  await tx.done
}

/**
 * Coloca na fila tudo o que já existe no aparelho (primeira conexão com a
 * nuvem). Usa a data do próprio registro, para que um aparelho com dados
 * antigos não apague alterações mais novas que já estão na nuvem.
 */
export async function enqueueEverything() {
  const tx = (await db()).transaction([...SYNC_KINDS, 'outbox' as const], 'readwrite')
  const outbox = tx.objectStore('outbox')
  const add = async (kind: SyncKind, id: string, at: number) => {
    if (!(await outbox.get(`${kind}:${id}`))) await track(tx, kind, id, at)
  }
  for (const m of await tx.objectStore('markets').getAll()) await add('markets', m.id, m.createdAt)
  for (const p of await tx.objectStore('products').getAll()) await add('products', p.barcode, p.lastSeenAt)
  for (const p of await tx.objectStore('prices').getAll()) await add('prices', p.id, p.createdAt)
  for (const r of await tx.objectStore('receipts').getAll()) await add('receipts', r.key, r.importedAt)
  await tx.done
}

export interface RemoteChange {
  kind: SyncKind
  id: string
  data: unknown
  deleted: boolean
  updatedAt: number
}

/**
 * Aplica alterações vindas da nuvem. Registros com alteração local ainda na
 * fila ficam como estão (a versão local vai subir no próximo envio).
 * Devolve quantas alterações foram aplicadas.
 */
export async function applyRemote(changes: RemoteChange[]): Promise<number> {
  if (!changes.length) return 0
  const tx = (await db()).transaction([...SYNC_KINDS, 'outbox' as const], 'readwrite')
  let n = 0
  for (const c of changes) {
    if (!SYNC_KINDS.includes(c.kind)) continue
    const pending = await tx.objectStore('outbox').get(`${c.kind}:${c.id}`)
    if (pending && pending.updatedAt > c.updatedAt) continue
    const store = tx.objectStore(c.kind)
    if (c.deleted || !c.data) await store.delete(c.id)
    else if ((c.data as Record<string, unknown>)[KEY_FIELD[c.kind]] === c.id) await store.put(c.data as never)
    else continue
    n++
  }
  await tx.done
  return n
}
