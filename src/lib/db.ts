import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { newId } from './id'
import { priceMultiplier, productKeyForName } from './listText'
import type {
  Backup,
  ImportedReceipt,
  ItemStatus,
  ListItem,
  Market,
  PriceEntry,
  Product,
  Purchase,
  ShoppingList,
} from './types'

/** Tipos de registro que vão para a nuvem (nome do store no IndexedDB). */
export type SyncKind = 'markets' | 'products' | 'prices' | 'receipts' | 'lists' | 'listItems' | 'purchases'
export const SYNC_KINDS: SyncKind[] = ['markets', 'products', 'prices', 'receipts', 'lists', 'listItems', 'purchases']
const KEY_FIELD: Record<SyncKind, string> = {
  markets: 'id',
  products: 'barcode',
  prices: 'id',
  receipts: 'key',
  lists: 'id',
  listItems: 'id',
  purchases: 'id',
}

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
  lists: { key: string; value: ShoppingList }
  listItems: { key: string; value: ListItem; indexes: { byList: string } }
  purchases: { key: string; value: Purchase }
  prices: {
    key: string
    value: PriceEntry
    indexes: { byBarcode: string; byMarket: string }
  }
}

let dbPromise: Promise<IDBPDatabase<MeuPrecoDB>> | undefined

function db() {
  dbPromise ??= openDB<MeuPrecoDB>('meu-preco', 4, {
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
      if (oldVersion < 4) {
        // Versão 4: listas de compras.
        d.createObjectStore('lists', { keyPath: 'id' })
        d.createObjectStore('listItems', { keyPath: 'id' }).createIndex('byList', 'listId')
        d.createObjectStore('purchases', { keyPath: 'id' })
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

/**
 * Liga um código de barras a um produto. Se o produto atual é "sem código"
 * (veio do cupom ou da lista), tudo dele passa para o código lido: preços,
 * códigos do cupom e itens de lista. Devolve o código final.
 */
export async function linkBarcode(fromKey: string | undefined, code: string, name?: string): Promise<string> {
  if (fromKey === code) return code
  const now = Date.now()
  const tx = (await db()).transaction(['products', 'prices', 'listItems', 'outbox'], 'readwrite')
  const products = tx.objectStore('products')
  const from = fromKey ? await products.get(fromKey) : undefined
  const existing = await products.get(code)
  const target: Product = existing
    ? { ...existing, lastSeenAt: Math.max(existing.lastSeenAt, now) }
    : { barcode: code, createdAt: now, lastSeenAt: now }
  if (!target.name) target.name = from?.name || name
  if (!target.brand && from?.brand) target.brand = from.brand
  const merge = fromKey && !/^\d+$/.test(fromKey)
  if (merge && from) {
    const aliases = [...(target.aliases ?? []), ...(from.aliases ?? [])]
    if (aliases.length) target.aliases = [...new Set(aliases)]
    const prices = tx.objectStore('prices')
    for (const p of await prices.index('byBarcode').getAll(fromKey)) {
      await prices.put({ ...p, barcode: code })
      await track(tx, 'prices', p.id, now)
    }
    await products.delete(fromKey)
    await track(tx, 'products', fromKey, now)
  }
  await products.put(target)
  await track(tx, 'products', code, now)
  if (merge) {
    const items = tx.objectStore('listItems')
    for (const it of await items.getAll()) {
      if (it.barcode !== fromKey) continue
      const next: ListItem = { ...it, barcode: code, updatedAt: now }
      delete next.linkGuess
      await items.put(next)
      await track(tx, 'listItems', it.id, now)
    }
  }
  await tx.done
  changed()
  return code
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

// ---------- Listas de compras ----------

export async function listLists(): Promise<ShoppingList[]> {
  const all = await (await db()).getAll('lists')
  return all.sort((a, b) => a.createdAt - b.createdAt)
}

export async function getList(id: string): Promise<ShoppingList | undefined> {
  return (await db()).get('lists', id)
}

export async function addList(name: string): Promise<ShoppingList> {
  const now = Date.now()
  const list: ShoppingList = { id: newId(), name: name.trim(), createdAt: now, updatedAt: now }
  const tx = (await db()).transaction(['lists', 'outbox'], 'readwrite')
  await Promise.all([tx.objectStore('lists').put(list), track(tx, 'lists', list.id, now)])
  await tx.done
  changed()
  return list
}

async function patchList(id: string, patch: Partial<ShoppingList>) {
  const now = Date.now()
  const tx = (await db()).transaction(['lists', 'outbox'], 'readwrite')
  const l = await tx.objectStore('lists').get(id)
  if (l) {
    const next = { ...l, ...patch, updatedAt: now }
    for (const k of Object.keys(patch) as (keyof ShoppingList)[]) if (patch[k] === undefined) delete next[k]
    await Promise.all([tx.objectStore('lists').put(next), track(tx, 'lists', id, now)])
  }
  await tx.done
  if (l) changed()
}

export async function renameList(id: string, name: string) {
  await patchList(id, { name: name.trim() })
}

/** Liga o Modo Compra no mercado escolhido, ou desliga (marketId undefined). */
export async function setShopping(id: string, marketId: string | undefined) {
  await patchList(id, marketId ? { shoppingSince: Date.now(), marketId } : { shoppingSince: undefined, marketId: undefined })
}

/** Troca o mercado da compra em andamento. */
export async function setListMarket(id: string, marketId: string) {
  await patchList(id, { marketId })
}

/** Apaga a lista e os itens dela (o histórico de compras fica). */
export async function deleteList(id: string) {
  const tx = (await db()).transaction(['lists', 'listItems', 'outbox'], 'readwrite')
  const keys = await tx.objectStore('listItems').index('byList').getAllKeys(id)
  await Promise.all([
    ...keys.map((k) => tx.objectStore('listItems').delete(k)),
    ...keys.map((k) => track(tx, 'listItems', k)),
    tx.objectStore('lists').delete(id),
    track(tx, 'lists', id),
  ])
  await tx.done
  changed()
}

export async function listItems(listId: string): Promise<ListItem[]> {
  const all = await (await db()).getAllFromIndex('listItems', 'byList', listId)
  return all.sort((a, b) => a.createdAt - b.createdAt)
}

/** Quantos itens cada lista tem. */
export async function countItemsByList(): Promise<Map<string, number>> {
  const map = new Map<string, number>()
  for (const i of await (await db()).getAll('listItems')) map.set(i.listId, (map.get(i.listId) ?? 0) + 1)
  return map
}

export type NewListItem = Pick<ListItem, 'name' | 'qty'> & Partial<Pick<ListItem, 'unit' | 'barcode' | 'linkGuess'>>

export async function addItems(listId: string, items: NewListItem[]): Promise<ListItem[]> {
  const now = Date.now()
  const tx = (await db()).transaction(['listItems', 'outbox'], 'readwrite')
  const out: ListItem[] = []
  items.forEach((it, i) => {
    const item: ListItem = { id: newId(), listId, name: it.name.trim(), qty: it.qty, createdAt: now + i, updatedAt: now }
    if (it.unit) item.unit = it.unit
    if (it.barcode) item.barcode = it.barcode
    if (it.barcode && it.linkGuess) item.linkGuess = true
    out.push(item)
  })
  await Promise.all(out.flatMap((it) => [tx.objectStore('listItems').put(it), track(tx, 'listItems', it.id, now)]))
  await tx.done
  changed()
  return out
}

export type ItemPatch = Partial<Pick<ListItem, 'name' | 'qty' | 'unit' | 'barcode' | 'linkGuess' | 'listId'>>

/** Altera um item. Campos com valor undefined no patch são apagados. */
export async function updateItem(id: string, patch: ItemPatch) {
  const now = Date.now()
  const tx = (await db()).transaction(['listItems', 'outbox'], 'readwrite')
  const it = await tx.objectStore('listItems').get(id)
  if (it) {
    const next: ListItem = { ...it, ...patch, updatedAt: now }
    for (const k of Object.keys(patch) as (keyof ItemPatch)[]) if (patch[k] === undefined) delete next[k]
    if (!next.barcode) delete next.linkGuess
    await Promise.all([tx.objectStore('listItems').put(next), track(tx, 'listItems', id, now)])
  }
  await tx.done
  if (it) changed()
}

export async function deleteItems(ids: string[]) {
  const tx = (await db()).transaction(['listItems', 'outbox'], 'readwrite')
  await Promise.all(ids.flatMap((id) => [tx.objectStore('listItems').delete(id), track(tx, 'listItems', id)]))
  await tx.done
  changed()
}

export async function moveItems(ids: string[], listId: string) {
  for (const id of ids) await updateItem(id, { listId })
}

/**
 * Marca o item na compra (✓ peguei, ✕ não achei, ou desmarca). Com ✓ e preço
 * pago, o preço também entra no histórico de preços do produto, no mercado
 * escolhido. Se o item não tem produto ligado, cria um produto pelo nome.
 */
export async function setItemStatus(
  id: string,
  status: ItemStatus | undefined,
  paid?: { cents?: number; marketId?: string },
) {
  const now = Date.now()
  const tx = (await db()).transaction(['listItems', 'products', 'prices', 'outbox'], 'readwrite')
  const items = tx.objectStore('listItems')
  const it = await items.get(id)
  if (!it) {
    await tx.done
    return
  }
  const next: ListItem = { ...it, updatedAt: now }
  if (status) next.status = status
  else delete next.status
  const cents = status === 'got' ? paid?.cents : undefined
  if (cents) next.paidCents = cents
  else delete next.paidCents

  const prices = tx.objectStore('prices')
  if (cents && paid?.marketId) {
    const products = tx.objectStore('products')
    const barcode = it.barcode ?? productKeyForName(it.name)
    const existing = await products.get(barcode)
    const product: Product = existing
      ? { ...existing, lastSeenAt: now }
      : { barcode, name: it.name, createdAt: now, lastSeenAt: now }
    await products.put(product)
    await track(tx, 'products', barcode, now)
    const priceId = it.priceId ?? newId()
    const old = it.priceId ? await prices.get(it.priceId) : undefined
    await prices.put({ id: priceId, barcode, marketId: paid.marketId, priceCents: cents, createdAt: old?.createdAt ?? now })
    await track(tx, 'prices', priceId, now)
    next.priceId = priceId
    next.barcode = barcode
    delete next.linkGuess
  } else if (it.priceId) {
    await prices.delete(it.priceId)
    await track(tx, 'prices', it.priceId, now)
    delete next.priceId
  }
  await items.put(next)
  await track(tx, 'listItems', id, now)
  await tx.done
  changed()
}

export type LeftoverAction = { kind: 'keep' } | { kind: 'remove' } | { kind: 'move'; listId: string }

/**
 * Finaliza a compra: guarda no histórico de compras, tira da lista o que foi
 * pego e decide o que fazer com o que faltou (fica, vai para outra lista ou sai).
 */
export async function finishPurchase(listId: string, leftover: LeftoverAction) {
  const now = Date.now()
  const tx = (await db()).transaction(['lists', 'listItems', 'purchases', 'outbox'], 'readwrite')
  const list = await tx.objectStore('lists').get(listId)
  const marketId = list?.marketId
  const items = (await tx.objectStore('listItems').index('byList').getAll(listId)).sort((a, b) => a.createdAt - b.createdAt)
  const purchase: Purchase = {
    id: newId(),
    listId,
    listName: list?.name ?? 'Lista',
    finishedAt: now,
    items: items.map((i) => {
      const p: Purchase['items'][number] = { name: i.name, qty: i.qty }
      if (i.unit) p.unit = i.unit
      if (i.barcode && !i.linkGuess) p.barcode = i.barcode
      if (i.status) p.status = i.status
      if (i.paidCents) p.paidCents = i.paidCents
      return p
    }),
    totalCents: items.reduce(
      (s, i) => s + (i.status === 'got' && i.paidCents ? Math.round(i.paidCents * priceMultiplier(i.qty, i.unit)) : 0),
      0,
    ),
  }
  if (marketId) purchase.marketId = marketId
  if (list?.shoppingSince) purchase.startedAt = list.shoppingSince
  await tx.objectStore('purchases').put(purchase)
  await track(tx, 'purchases', purchase.id, now)

  const store = tx.objectStore('listItems')
  for (const i of items) {
    if (i.status === 'got' || leftover.kind === 'remove') {
      await store.delete(i.id)
    } else {
      const next: ListItem = { ...i, updatedAt: now }
      delete next.status
      delete next.paidCents
      delete next.priceId
      if (leftover.kind === 'move') next.listId = leftover.listId
      await store.put(next)
    }
    await track(tx, 'listItems', i.id, now)
  }
  if (list) {
    const l = { ...list, updatedAt: now }
    delete l.shoppingSince
    delete l.marketId
    await tx.objectStore('lists').put(l)
    await track(tx, 'lists', listId, now)
  }
  await tx.done
  changed()
  return purchase
}

export async function listPurchases(): Promise<Purchase[]> {
  const all = await (await db()).getAll('purchases')
  return all.sort((a, b) => b.finishedAt - a.finishedAt)
}

export async function deletePurchase(id: string) {
  const tx = (await db()).transaction(['purchases', 'outbox'], 'readwrite')
  await Promise.all([tx.objectStore('purchases').delete(id), track(tx, 'purchases', id)])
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
    lists: await d.getAll('lists'),
    listItems: await d.getAll('listItems'),
    purchases: await d.getAll('purchases'),
  }
}

/** Junta o backup aos dados atuais (registros com o mesmo id são substituídos). */
export async function importBackup(data: unknown): Promise<{ markets: number; products: number; prices: number }> {
  const b = data as Partial<Backup>
  if (!b || b.app !== 'meu-preco' || !Array.isArray(b.markets) || !Array.isArray(b.products) || !Array.isArray(b.prices)) {
    throw new Error('Arquivo de backup inválido.')
  }
  const receipts = Array.isArray(b.receipts) ? b.receipts : []
  const lists = Array.isArray(b.lists) ? b.lists : []
  const listItems = Array.isArray(b.listItems) ? b.listItems : []
  const purchases = Array.isArray(b.purchases) ? b.purchases : []
  const tx = (await db()).transaction(
    ['markets', 'products', 'prices', 'receipts', 'lists', 'listItems', 'purchases', 'outbox'],
    'readwrite',
  )
  await Promise.all([
    ...lists.map((r) => tx.objectStore('lists').put(r)),
    ...lists.map((r) => track(tx, 'lists', r.id)),
    ...listItems.map((r) => tx.objectStore('listItems').put(r)),
    ...listItems.map((r) => track(tx, 'listItems', r.id)),
    ...purchases.map((r) => tx.objectStore('purchases').put(r)),
    ...purchases.map((r) => track(tx, 'purchases', r.id)),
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
  for (const r of await tx.objectStore('lists').getAll()) await add('lists', r.id, r.updatedAt)
  for (const r of await tx.objectStore('listItems').getAll()) await add('listItems', r.id, r.updatedAt)
  for (const r of await tx.objectStore('purchases').getAll()) await add('purchases', r.id, r.finishedAt)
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
