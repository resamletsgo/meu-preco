import { useCallback, useEffect, useMemo, useState } from 'react'
import * as db from '../lib/db'
import { askChoice, askConfirm, askText } from './Dialog'
import { formatCents, formatDateTime } from '../lib/money'
import { formatQty, guessProduct, parseItemText, priceMultiplier, type ParsedItem } from '../lib/listText'
import { cartTotal, estimateTotal, groupPrices, itemPrice, shortDate } from '../lib/listPrice'
import { normalizeName } from '../lib/receiptMatch'
import { lookupProductInfo } from '../lib/onlineServices'
import type { ListItem, Market, PriceEntry, Product, Purchase, ShoppingList } from '../lib/types'
import { FinishSheet, ItemEditor, MoveSheet, PasteSheet, PaySheet, ScanSheet } from './ListSheets'

interface Props {
  markets: Market[]
  currentMarketId?: string
  /** Muda quando chegam dados de outro aparelho. */
  dataVersion: number
  onCreateMarket(name: string): Promise<Market>
  onOpenProduct(barcode: string): void
}

// Lembra a lista aberta quando a pessoa sai para ver um produto e volta.
let lastOpenList: string | null = null
let lastShowPurchases = false

export function ListsView({ markets, currentMarketId, dataVersion, onCreateMarket, onOpenProduct }: Props) {
  const [lists, setLists] = useState<ShoppingList[] | null>(null)
  const [counts, setCounts] = useState<Map<string, number>>(new Map())
  const [openId, setOpenIdState] = useState<string | null>(lastOpenList)
  const [showPurchases, setShowPurchasesState] = useState(lastShowPurchases)

  const setOpenId = (id: string | null) => {
    lastOpenList = id
    setOpenIdState(id)
  }
  const setShowPurchases = (v: boolean) => {
    lastShowPurchases = v
    setShowPurchasesState(v)
  }

  const reload = useCallback(async () => {
    const [l, c] = await Promise.all([db.listLists(), db.countItemsByList()])
    setLists(l)
    setCounts(c)
    return l
  }, [])

  useEffect(() => {
    reload()
  }, [reload, dataVersion])

  const create = async () => {
    const name = await askText('Nome da lista', '', 'ex.: Mercado do mês')
    if (!name) return
    const l = await db.addList(name)
    await reload()
    setOpenId(l.id)
  }

  if (!lists) return <p className="muted center">Carregando…</p>

  const open = openId ? lists.find((l) => l.id === openId) : undefined
  if (open) {
    return (
      <ListDetail
        key={open.id}
        list={open}
        lists={lists}
        markets={markets}
        currentMarketId={currentMarketId}
        dataVersion={dataVersion}
        onCreateMarket={onCreateMarket}
        onBack={() => {
          setOpenId(null)
          reload()
        }}
        onListsChanged={reload}
        onOpenProduct={onOpenProduct}
      />
    )
  }

  if (showPurchases) return <PurchasesView markets={markets} onBack={() => setShowPurchases(false)} />

  return (
    <section className="lists">
      {lists.length ? (
        <ul className="list card">
          {lists.map((l) => (
            <li key={l.id} role="button" tabIndex={0} onClick={() => setOpenId(l.id)}>
              <span>
                <strong>{l.name}</strong>
                {l.shoppingSince && <span className="tag">🛒 comprando</span>}
              </span>
              <span className="muted small">
                {counts.get(l.id) ?? 0} {counts.get(l.id) === 1 ? 'item' : 'itens'} ›
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted center">
          Nenhuma lista ainda. Crie uma lista, adicione os itens e, no mercado, use o <strong>Modo Compra</strong>.
        </p>
      )}
      <button onClick={create}>＋ Nova lista</button>
      <button className="secondary purchases-btn" onClick={() => setShowPurchases(true)}>
        🧾 Compras anteriores
      </button>
    </section>
  )
}

// ---------- Uma lista ----------

type Filter = 'all' | 'todo' | 'got'

interface DetailProps {
  list: ShoppingList
  lists: ShoppingList[]
  markets: Market[]
  currentMarketId?: string
  dataVersion: number
  onCreateMarket(name: string): Promise<Market>
  onBack(): void
  onListsChanged(): Promise<unknown>
  onOpenProduct(barcode: string): void
}

function ListDetail({
  list,
  lists,
  markets,
  currentMarketId,
  dataVersion,
  onCreateMarket,
  onBack,
  onListsChanged,
  onOpenProduct,
}: DetailProps) {
  const [items, setItems] = useState<ListItem[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [prices, setPrices] = useState<Map<string, PriceEntry[]>>(new Map())
  const [text, setText] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [sheet, setSheet] = useState<
    | { kind: 'edit'; item: ListItem }
    | { kind: 'pay'; item: ListItem }
    | { kind: 'finish' }
    | { kind: 'paste' }
    | { kind: 'move' }
    | { kind: 'scan' }
    | { kind: 'linkScan'; item: ListItem }
    | null
  >(null)
  const shopping = !!list.shoppingSince
  // O mercado só entra na compra: na lista, o preço é o último pago em qualquer lugar.
  const shopMarket = shopping ? list.marketId : undefined
  const marketName = (id: string) => markets.find((m) => m.id === id)?.name ?? 'mercado removido'
  const shopMarketName = shopMarket ? markets.find((m) => m.id === shopMarket)?.name ?? 'mercado removido' : undefined

  const reload = useCallback(async () => {
    const [i, p, pr] = await Promise.all([db.listItems(list.id), db.listProducts(), db.listAllPrices()])
    setItems(i)
    setProducts(p)
    setPrices(groupPrices(pr))
  }, [list.id])

  useEffect(() => {
    reload()
  }, [reload, dataVersion])

  const hasPrice = useCallback((barcode: string) => prices.has(barcode), [prices])

  /** Adiciona perguntando se já existe item parecido. */
  const addParsed = async (parsed: ParsedItem[], opts: { barcode?: string; ask?: boolean } = {}) => {
    const toAdd: db.NewListItem[] = []
    for (const p of parsed) {
      const barcode = opts.barcode ?? guessProduct(p.name, products, hasPrice)?.barcode
      const same = items.find(
        (i) => (opts.barcode && i.barcode === opts.barcode) || normalizeName(i.name) === normalizeName(p.name),
      )
      if (same && opts.ask !== false) {
        const choice = await askChoice(`Item semelhante encontrado: "${same.name}" ${formatQty(same.qty, same.unit)}`, [
          '＋ Somar à quantidade existente',
          'Adicionar como item novo',
        ])
        if (choice === null) continue
        if (choice === 0) {
          await db.updateItem(same.id, { qty: same.qty + p.qty, unit: same.unit ?? p.unit })
          continue
        }
      }
      toAdd.push({ ...p, barcode, linkGuess: !opts.barcode && !!barcode })
    }
    if (toAdd.length) await db.addItems(list.id, toAdd)
    await reload()
    onListsChanged()
  }

  const submitText = async () => {
    const t = text.trim()
    if (!t) return
    setText('')
    await addParsed([parseItemText(t)])
  }

  const addByCode = async (code: string) => {
    setSheet(null)
    navigator.vibrate?.(80)
    let product = await db.getProduct(code)
    let name = product?.name
    if (!name) {
      const info = navigator.onLine ? await lookupProductInfo(code) : null
      name = (await askText('Nome do produto', info ? [info.name, info.brand].filter(Boolean).join(' · ') : '', 'ex.: Leite Integral 1L')) ?? undefined
      if (!name) return
      product = await db.touchProduct(code)
      await db.updateProduct(code, { name })
    }
    await addParsed([{ name, qty: 1 }], { barcode: code })
  }

  /** Pergunta em qual mercado a pessoa está (ao ir às compras). */
  const pickMarket = async (): Promise<string | undefined> => {
    // O último mercado usado aparece primeiro.
    const lastId = list.marketId ?? currentMarketId
    const ordered = [...markets.filter((m) => m.id === lastId), ...markets.filter((m) => m.id !== lastId)]
    const choice = ordered.length
      ? await askChoice('Em qual mercado você está?', [...ordered.map((m) => m.name), '＋ Novo mercado'])
      : 0
    if (choice === null) return undefined
    if (choice < ordered.length) return ordered[choice].id
    const name = await askText('Nome do mercado', '', 'ex.: Atacadão Centro')
    return name ? (await onCreateMarket(name)).id : undefined
  }

  const startShopping = async () => {
    const id = await pickMarket()
    if (!id) return
    await db.setShopping(list.id, id)
    await onListsChanged()
  }

  const changeMarket = async () => {
    const id = await pickMarket()
    if (!id) return
    await db.setListMarket(list.id, id)
    await onListsChanged()
  }

  const toggle = async (item: ListItem, status: 'got' | 'missing') => {
    if (item.status === status) {
      await db.setItemStatus(item.id, undefined)
      await reload()
      return
    }
    if (status === 'got') {
      setSheet({ kind: 'pay', item })
      return
    }
    await db.setItemStatus(item.id, 'missing')
    await reload()
  }

  const menu = async () => {
    const choice = await askChoice(list.name, ['✏️ Renomear lista', '↔️ Mover itens', '📋 Colar lista do WhatsApp', '🗑 Excluir lista'])
    if (choice === 0) {
      const name = await askText('Nome da lista', list.name)
      if (name) {
        await db.renameList(list.id, name)
        await onListsChanged()
      }
    } else if (choice === 1) setSheet({ kind: 'move' })
    else if (choice === 2) setSheet({ kind: 'paste' })
    else if (choice === 3) {
      if (await askConfirm(`Excluir a lista "${list.name}" e os ${items.length} itens dela?`)) {
        await db.deleteList(list.id)
        onBack()
      }
    }
  }

  const done = items.filter((i) => i.status).length
  const visible = shopping
    ? items.filter((i) => (filter === 'all' ? true : filter === 'got' ? i.status === 'got' : !i.status))
    : items
  const estimate = useMemo(() => estimateTotal(items, prices, shopMarket), [items, prices, shopMarket])
  const cart = cartTotal(items)

  return (
    <section className="list-detail">
      <div className="list-head">
        <button className="link" onClick={onBack}>
          ‹ Listas
        </button>
        <h2>{list.name}</h2>
        <button className="icon" aria-label="Opções da lista" onClick={menu}>
          ⋯
        </button>
      </div>

      <form
        className="add-bar"
        onSubmit={(e) => {
          e.preventDefault()
          submitText()
        }}
      >
        <input placeholder='Adicionar: "arroz 5kg", "leite 2", "pão"' value={text} onChange={(e) => setText(e.target.value)} />
        <button type="submit" aria-label="Adicionar" disabled={!text.trim()}>
          ＋
        </button>
        <button type="button" className="secondary" aria-label="Adicionar pelo código de barras" onClick={() => setSheet({ kind: 'scan' })}>
          ▦
        </button>
        {!shopping && (
          <button type="button" className="secondary" aria-label="Colar lista" onClick={() => setSheet({ kind: 'paste' })}>
            📋
          </button>
        )}
      </form>

      {shopping && (
        <div className="shop-bar">
          <span>
            <strong>
              🛒 {done} de {items.length} itens
            </strong>
            <div className="small">
              {shopMarketName ?? 'Sem mercado'}{' '}
              <button className="link small" onClick={changeMarket}>
                trocar
              </button>
            </div>
          </span>
          <div className="filters">
            {(
              [
                ['all', 'Todos'],
                ['todo', 'Faltam'],
                ['got', 'No carrinho'],
              ] as const
            ).map(([id, label]) => (
              <button key={id} className={filter === id ? '' : 'secondary'} onClick={() => setFilter(id)}>
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      {!items.length ? (
        <p className="muted center">Lista vazia. Digite um item acima, leia um código de barras ou cole uma lista.</p>
      ) : (
        <ul className="list card items">
          {visible.map((i) => (
            <ItemRow
              key={i.id}
              item={i}
              price={i.barcode ? itemPrice(prices.get(i.barcode), shopMarket) : {}}
              shopping={shopping}
              shopMarket={shopMarket}
              marketName={marketName}
              onEdit={() => setSheet({ kind: 'edit', item: i })}
              onToggle={(s) => toggle(i, s)}
            />
          ))}
          {!visible.length && <li className="muted small">Nada aqui.</li>}
        </ul>
      )}

      {items.length > 0 && (
        <div className="totals card">
          <div>
            <span className="muted small">Total estimado</span>
            <strong>{estimate.priced ? formatCents(estimate.cents) : '—'}</strong>
            <span className="muted small">
              {estimate.priced < items.length ? `${estimate.priced} de ${items.length} itens com preço` : 'pelo último preço'}
            </span>
          </div>
          {shopping && (
            <div>
              <span className="muted small">No carrinho</span>
              <strong>{formatCents(cart)}</strong>
              <span className="muted small">preços digitados</span>
            </div>
          )}
        </div>
      )}

      {shopping ? (
        <div className="row">
          <button
            className="secondary"
            onClick={async () => {
              await db.setShopping(list.id, undefined)
              await onListsChanged()
            }}
          >
            Pausar compra
          </button>
          <button onClick={() => setSheet({ kind: 'finish' })}>✓ Finalizar compra</button>
        </div>
      ) : (
        items.length > 0 && (
          <button onClick={startShopping}>
            🛒 Ir às compras
          </button>
        )
      )}

      {sheet?.kind === 'edit' && (
        <ItemEditor
          item={sheet.item}
          products={products}
          hasPrice={hasPrice}
          onClose={() => setSheet(null)}
          onOpenProduct={onOpenProduct}
          onScan={() => setSheet({ kind: 'linkScan', item: sheet.item })}
          onDelete={async () => {
            setSheet(null)
            await db.deleteItems([sheet.item.id])
            await reload()
          }}
          onSave={async (patch) => {
            setSheet(null)
            await db.updateItem(sheet.item.id, patch)
            await reload()
          }}
        />
      )}
      {sheet?.kind === 'pay' && (
        <PaySheet
          item={sheet.item}
          suggestion={sheet.item.barcode ? itemPrice(prices.get(sheet.item.barcode), shopMarket).ref : undefined}
          onClose={() => setSheet(null)}
          onDone={async (cents) => {
            setSheet(null)
            navigator.vibrate?.(30)
            await db.setItemStatus(sheet.item.id, 'got', { cents, marketId: shopMarket })
            await reload()
          }}
        />
      )}
      {sheet?.kind === 'finish' && (
        <FinishSheet
          list={list}
          items={items}
          lists={lists}
          marketName={shopMarketName}
          cartCents={cart}
          onClose={() => setSheet(null)}
          onConfirm={async (leftover) => {
            setSheet(null)
            await db.finishPurchase(list.id, leftover)
            setFilter('all')
            await reload()
            await onListsChanged()
          }}
        />
      )}
      {sheet?.kind === 'paste' && (
        <PasteSheet
          onClose={() => setSheet(null)}
          onImport={async (parsed) => {
            setSheet(null)
            await addParsed(parsed, { ask: false })
          }}
        />
      )}
      {sheet?.kind === 'move' && (
        <MoveSheet
          items={items}
          lists={lists}
          currentListId={list.id}
          onClose={() => setSheet(null)}
          onMove={async (ids, dest) => {
            setSheet(null)
            await db.moveItems(ids, dest)
            await reload()
            await onListsChanged()
          }}
        />
      )}
      {sheet?.kind === 'scan' && <ScanSheet onClose={() => setSheet(null)} onCode={addByCode} />}
      {sheet?.kind === 'linkScan' && (
        <ScanSheet
          title={`Código de barras de "${sheet.item.name}"`}
          onClose={() => setSheet({ kind: 'edit', item: sheet.item })}
          onCode={async (code) => {
            const it = sheet.item
            setSheet(null)
            navigator.vibrate?.(80)
            // Um palpite não é do item: só liga ao código, sem juntar o produto do palpite.
            await db.linkBarcode(it.linkGuess ? undefined : it.barcode, code, it.name)
            await db.updateItem(it.id, { barcode: code, linkGuess: undefined })
            await reload()
          }}
        />
      )}
    </section>
  )
}

interface RowProps {
  item: ListItem
  price: ReturnType<typeof itemPrice>
  shopping: boolean
  shopMarket?: string
  marketName(id: string): string
  onEdit(): void
  onToggle(s: 'got' | 'missing'): void
}

function ItemRow({ item, price, shopping, shopMarket, marketName, onEdit, onToggle }: RowProps) {
  const q = formatQty(item.qty, item.unit)
  const mult = priceMultiplier(item.qty, item.unit)
  const paid = item.status === 'got' && item.paidCents ? item.paidCents : undefined
  const unit = paid ?? price.ref?.priceCents
  const each = mult > 1 ? ' cada' : ''
  return (
    <li className={`item ${item.status ?? ''}`}>
      <span className="item-main" role="button" tabIndex={0} onClick={onEdit}>
        <span className="item-title">
          {item.name}
          {q && <span className="qty">{q}</span>}
        </span>
        {paid ? (
          <span className="small best">
            pago {formatCents(paid)}
            {each}
          </span>
        ) : price.last ? (
          <>
            {shopping && shopMarket && price.here && (
              <span className="small muted">
                aqui <strong className="price">{formatCents(price.here.priceCents)}</strong>
                {each} · {shortDate(price.here.createdAt)}
              </span>
            )}
            <span className="small muted">
              {shopping && shopMarket && price.last.marketId === shopMarket ? (
                <>
                  último aqui <strong className="price">{formatCents(price.last.priceCents)}</strong>
                  {each} · {shortDate(price.last.createdAt)}
                </>
              ) : (
                <>
                  último <strong className="price">{formatCents(price.last.priceCents)}</strong>
                  {each} · {marketName(price.last.marketId)} · {shortDate(price.last.createdAt)}
                </>
              )}
              {item.linkGuess && <span className="tag">palpite</span>}
            </span>
            {shopping && shopMarket && !price.here && price.last.marketId !== shopMarket && (
              <span className="small muted">sem preço aqui ainda</span>
            )}
          </>
        ) : (
          <span className="small muted">sem preço salvo</span>
        )}
      </span>
      {unit !== undefined && (
        <span className={`line-total ${paid ? 'best' : ''}`}>{formatCents(Math.round(unit * mult))}</span>
      )}
      {shopping && (
        <span className="item-actions">
          <button
            className={item.status === 'got' ? 'check on' : 'check secondary'}
            aria-label="Peguei"
            onClick={() => onToggle('got')}
          >
            ✓
          </button>
          <button
            className={item.status === 'missing' ? 'miss on' : 'miss secondary'}
            aria-label="Não encontrei"
            onClick={() => onToggle('missing')}
          >
            ✕
          </button>
        </span>
      )}
    </li>
  )
}

// ---------- Histórico de compras ----------

function PurchasesView({ markets, onBack }: { markets: Market[]; onBack(): void }) {
  const [purchases, setPurchases] = useState<Purchase[] | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const reload = () => db.listPurchases().then(setPurchases)
  useEffect(() => {
    reload()
  }, [])
  const marketName = (id?: string) => (id ? markets.find((m) => m.id === id)?.name ?? 'mercado removido' : 'sem mercado')

  return (
    <section className="list-detail">
      <div className="list-head">
        <button className="link" onClick={onBack}>
          ‹ Listas
        </button>
        <h2>Compras anteriores</h2>
        <span />
      </div>
      {!purchases ? (
        <p className="muted center">Carregando…</p>
      ) : !purchases.length ? (
        <p className="muted center">Nenhuma compra finalizada ainda.</p>
      ) : (
        <ul className="list card purchases">
          {purchases.map((p) => {
            const got = p.items.filter((i) => i.status === 'got').length
            return (
              <li key={p.id} className="purchase">
                <div role="button" tabIndex={0} className="purchase-head" onClick={() => setOpen(open === p.id ? null : p.id)}>
                  <span>
                    <strong>{p.listName}</strong>
                    <div className="muted small">
                      {formatDateTime(p.finishedAt)} · {marketName(p.marketId)}
                    </div>
                  </span>
                  <span className="right">
                    <strong>{p.totalCents ? formatCents(p.totalCents) : '—'}</strong>
                    <div className="muted small">
                      {got} de {p.items.length} itens
                    </div>
                  </span>
                </div>
                {open === p.id && (
                  <>
                    <ul className="purchase-items">
                      {p.items.map((i, n) => (
                        <li key={n} className={i.status ?? ''}>
                          <span>
                            {i.status === 'got' ? '✓' : i.status === 'missing' ? '✕' : '·'} {i.name}{' '}
                            <span className="muted">{formatQty(i.qty, i.unit)}</span>
                          </span>
                          <span>{i.paidCents ? formatCents(i.paidCents) : ''}</span>
                        </li>
                      ))}
                    </ul>
                    <button
                      className="link danger-text"
                      onClick={async () => {
                        if (await askConfirm('Apagar esta compra do histórico? (os preços salvos continuam)')) {
                          await db.deletePurchase(p.id)
                          reload()
                        }
                      }}
                    >
                      Apagar do histórico
                    </button>
                  </>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
