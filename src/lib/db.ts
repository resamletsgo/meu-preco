import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { newId } from './id'
import type { Backup, Market, PriceEntry, Product } from './types'

interface MeuPrecoDB extends DBSchema {
  markets: { key: string; value: Market }
  products: { key: string; value: Product; indexes: { byLastSeen: number } }
  prices: {
    key: string
    value: PriceEntry
    indexes: { byBarcode: string; byMarket: string }
  }
}

let dbPromise: Promise<IDBPDatabase<MeuPrecoDB>> | undefined

function db() {
  dbPromise ??= openDB<MeuPrecoDB>('meu-preco', 1, {
    upgrade(d) {
      d.createObjectStore('markets', { keyPath: 'id' })
      const products = d.createObjectStore('products', { keyPath: 'barcode' })
      products.createIndex('byLastSeen', 'lastSeenAt')
      const prices = d.createObjectStore('prices', { keyPath: 'id' })
      prices.createIndex('byBarcode', 'barcode')
      prices.createIndex('byMarket', 'marketId')
    },
  })
  return dbPromise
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
  await (await db()).put('markets', market)
  return market
}

export async function renameMarket(id: string, name: string) {
  const d = await db()
  const m = await d.get('markets', id)
  if (m) await d.put('markets', { ...m, name: name.trim() })
}

/** Apaga o mercado e todos os preços registrados nele. */
export async function deleteMarket(id: string) {
  const tx = (await db()).transaction(['markets', 'prices'], 'readwrite')
  const keys = await tx.objectStore('prices').index('byMarket').getAllKeys(id)
  await Promise.all([
    ...keys.map((k) => tx.objectStore('prices').delete(k)),
    tx.objectStore('markets').delete(id),
  ])
  await tx.done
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
  const d = await db()
  const now = Date.now()
  const existing = await d.get('products', barcode)
  const product: Product = existing
    ? { ...existing, lastSeenAt: now }
    : { barcode, createdAt: now, lastSeenAt: now }
  await d.put('products', product)
  return product
}

export async function updateProduct(barcode: string, patch: Partial<Pick<Product, 'name' | 'brand'>>) {
  const d = await db()
  const p = await d.get('products', barcode)
  if (p) await d.put('products', { ...p, ...patch })
}

/** Produtos do mais recente para o mais antigo. */
export async function listProducts(): Promise<Product[]> {
  const all = await (await db()).getAllFromIndex('products', 'byLastSeen')
  return all.reverse()
}

export async function deleteProduct(barcode: string) {
  const tx = (await db()).transaction(['products', 'prices'], 'readwrite')
  const keys = await tx.objectStore('prices').index('byBarcode').getAllKeys(barcode)
  await Promise.all([
    ...keys.map((k) => tx.objectStore('prices').delete(k)),
    tx.objectStore('products').delete(barcode),
  ])
  await tx.done
}

// ---------- Preços ----------

export async function addPrice(barcode: string, marketId: string, priceCents: number): Promise<PriceEntry> {
  const entry: PriceEntry = { id: newId(), barcode, marketId, priceCents, createdAt: Date.now() }
  const d = await db()
  await d.put('prices', entry)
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
  await (await db()).delete('prices', id)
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
  }
}

/** Junta o backup aos dados atuais (registros com o mesmo id são substituídos). */
export async function importBackup(data: unknown): Promise<{ markets: number; products: number; prices: number }> {
  const b = data as Partial<Backup>
  if (!b || b.app !== 'meu-preco' || !Array.isArray(b.markets) || !Array.isArray(b.products) || !Array.isArray(b.prices)) {
    throw new Error('Arquivo de backup inválido.')
  }
  const tx = (await db()).transaction(['markets', 'products', 'prices'], 'readwrite')
  await Promise.all([
    ...b.markets.map((m) => tx.objectStore('markets').put(m)),
    ...b.products.map((p) => tx.objectStore('products').put(p)),
    ...b.prices.map((p) => tx.objectStore('prices').put(p)),
  ])
  await tx.done
  return { markets: b.markets.length, products: b.products.length, prices: b.prices.length }
}
