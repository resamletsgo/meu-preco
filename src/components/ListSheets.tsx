import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { formatCents, parsePriceToCents } from '../lib/money'
import { formatQty, parsePastedList, searchProducts, type ParsedItem } from '../lib/listText'
import type { ListItem, Market, PriceEntry, Product, ShoppingList } from '../lib/types'
import type { ItemPatch, LeftoverAction } from '../lib/db'
import { ScanView } from './ScanView'

/** Janela que sobe de baixo (mesmo visual dos diálogos). */
export function Sheet({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }) {
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog sheet" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <p className="dialog-title">{title}</p>
        {children}
      </div>
    </div>
  )
}

function MarketSelect({ markets, value, onChange }: { markets: Market[]; value: string; onChange(v: string): void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Sem mercado</option>
      {markets.map((m) => (
        <option key={m.id} value={m.id}>
          {m.name}
        </option>
      ))}
    </select>
  )
}

// ---------- Editar item ----------

interface EditProps {
  item: ListItem
  products: Product[]
  hasPrice(barcode: string): boolean
  onSave(patch: ItemPatch): void
  onDelete(): void
  onOpenProduct(barcode: string): void
  onClose(): void
}

export function ItemEditor({ item, products, hasPrice, onSave, onDelete, onOpenProduct, onClose }: EditProps) {
  const [name, setName] = useState(item.name)
  const [qty, setQty] = useState(String(item.qty).replace('.', ','))
  const [unit, setUnit] = useState(item.unit ?? '')
  const [barcode, setBarcode] = useState(item.barcode)
  const [search, setSearch] = useState('')
  const [picking, setPicking] = useState(false)

  const linked = products.find((p) => p.barcode === barcode)
  const options = useMemo(
    () => searchProducts(search || name, products, hasPrice).slice(0, 8),
    [search, name, products, hasPrice],
  )
  const qtyNum = parseFloat(qty.replace(',', '.'))

  return (
    <Sheet title="Editar item" onClose={onClose}>
      <label className="field">
        Nome
        <input value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="row">
        <label className="field">
          Quantidade
          <input inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} />
        </label>
        <label className="field">
          Unidade (opcional)
          <input value={unit} placeholder="kg, un, pct…" onChange={(e) => setUnit(e.target.value)} />
        </label>
      </div>

      <div className="field">
        Produto salvo (para o último preço)
        {!picking ? (
          <div className="linked">
            <span>
              {linked ? (
                <>
                  <strong>{linked.name || linked.barcode}</strong>
                  {barcode === item.barcode && item.linkGuess && <span className="tag">palpite</span>}
                </>
              ) : (
                <span className="muted">Nenhum</span>
              )}
            </span>
            <button type="button" className="link" onClick={() => setPicking(true)}>
              Trocar
            </button>
            {linked && (
              <button type="button" className="link" onClick={() => onOpenProduct(linked.barcode)}>
                Ver preços
              </button>
            )}
          </div>
        ) : (
          <>
            <input
              type="search"
              placeholder="Buscar produto salvo"
              value={search}
              autoFocus
              onChange={(e) => setSearch(e.target.value)}
            />
            <ul className="picker">
              {options.map((p) => (
                <li key={p.barcode}>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      setBarcode(p.barcode)
                      setPicking(false)
                    }}
                  >
                    {p.name}
                  </button>
                </li>
              ))}
              {!options.length && <li className="muted small">Nenhum produto com esse nome.</li>}
              <li>
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    setBarcode(undefined)
                    setPicking(false)
                  }}
                >
                  Não ligar a nenhum produto
                </button>
              </li>
            </ul>
          </>
        )}
      </div>

      <div className="row">
        <button type="button" className="secondary danger-text" onClick={onDelete}>
          🗑 Excluir
        </button>
        <button
          type="button"
          disabled={!name.trim() || !(qtyNum > 0)}
          onClick={() =>
            onSave({
              name: name.trim(),
              qty: qtyNum,
              unit: unit.trim() || undefined,
              barcode,
              linkGuess: barcode === item.barcode ? item.linkGuess : undefined,
            })
          }
        >
          Salvar
        </button>
      </div>
    </Sheet>
  )
}

// ---------- Preço pago ao marcar ✓ ----------

interface PayProps {
  item: ListItem
  markets: Market[]
  marketId: string
  /** Último preço conhecido (sugestão). */
  suggestion?: PriceEntry
  onDone(cents: number | undefined, marketId: string): void
  onClose(): void
}

export function PaySheet({ item, markets, marketId: initialMarket, suggestion, onDone, onClose }: PayProps) {
  const [value, setValue] = useState(item.paidCents ? (item.paidCents / 100).toFixed(2).replace('.', ',') : '')
  const [marketId, setMarketId] = useState(initialMarket)
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => inputRef.current?.focus(), [])
  const cents = value.trim() ? parsePriceToCents(value) : undefined
  const q = formatQty(item.qty, item.unit)

  return (
    <Sheet title={`✓ ${item.name}${q ? ` (${q})` : ''}`} onClose={onClose}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          if (cents !== null) onDone(cents, marketId)
        }}
      >
        <label className="field">
          Preço pago {item.unit && ['kg', 'g', 'L', 'ml'].includes(item.unit) ? '' : 'por unidade '}(opcional)
          <input
            ref={inputRef}
            inputMode="decimal"
            placeholder={suggestion ? `último: ${formatCents(suggestion.priceCents)}` : 'R$ 0,00'}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        </label>
        {cents === null && <p className="small worse-text">Preço inválido.</p>}
        {cents ? (
          <label className="field">
            Mercado
            <MarketSelect markets={markets} value={marketId} onChange={setMarketId} />
            {!marketId && <span className="small muted">Sem mercado, o preço não entra no histórico de preços.</span>}
          </label>
        ) : null}
        <div className="row">
          <button type="button" className="secondary" onClick={() => onDone(undefined, marketId)}>
            Sem preço
          </button>
          <button type="submit" disabled={cents === null || !cents}>
            Salvar preço
          </button>
        </div>
      </form>
    </Sheet>
  )
}

// ---------- Finalizar compra ----------

interface FinishProps {
  list: ShoppingList
  items: ListItem[]
  lists: ShoppingList[]
  markets: Market[]
  marketId: string
  cartCents: number
  onConfirm(marketId: string, leftover: LeftoverAction): void
  onClose(): void
}

export function FinishSheet({ list, items, lists, markets, marketId: initialMarket, cartCents, onConfirm, onClose }: FinishProps) {
  const got = items.filter((i) => i.status === 'got').length
  const missing = items.filter((i) => i.status === 'missing').length
  const unmarked = items.length - got - missing
  const others = lists.filter((l) => l.id !== list.id)
  const [marketId, setMarketId] = useState(initialMarket)
  const [action, setAction] = useState<'keep' | 'move' | 'remove'>('keep')
  const [dest, setDest] = useState(others[0]?.id ?? '')
  const left = missing + unmarked

  return (
    <Sheet title="🎉 Finalizar compra" onClose={onClose}>
      <p className="small">
        <strong>{got}</strong> no carrinho · <strong>{missing}</strong> não encontrado{missing === 1 ? '' : 's'}
        {unmarked ? (
          <>
            {' '}
            · <strong>{unmarked}</strong> sem marcar
          </>
        ) : null}
        {cartCents ? (
          <>
            <br />
            Total digitado: <strong>{formatCents(cartCents)}</strong>
          </>
        ) : null}
      </p>
      <label className="field">
        Mercado
        <MarketSelect markets={markets} value={marketId} onChange={setMarketId} />
      </label>
      {left > 0 && (
        <fieldset className="field choices">
          <legend>O que faltou ({left})</legend>
          <label>
            <input type="radio" checked={action === 'keep'} onChange={() => setAction('keep')} /> Continua nesta lista
          </label>
          {others.length > 0 && (
            <label>
              <input type="radio" checked={action === 'move'} onChange={() => setAction('move')} /> Vai para a lista{' '}
              <select
                className="inline"
                value={dest}
                onChange={(e) => {
                  setDest(e.target.value)
                  setAction('move')
                }}
              >
                {others.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            <input type="radio" checked={action === 'remove'} onChange={() => setAction('remove')} /> Sai da lista
          </label>
        </fieldset>
      )}
      <p className="small muted">O que foi pego sai da lista e a compra fica no histórico de compras.</p>
      <div className="row">
        <button type="button" className="secondary" onClick={onClose}>
          Voltar
        </button>
        <button
          type="button"
          onClick={() =>
            onConfirm(marketId, action === 'move' && dest ? { kind: 'move', listId: dest } : action === 'remove' ? { kind: 'remove' } : { kind: 'keep' })
          }
        >
          ✓ Confirmar
        </button>
      </div>
    </Sheet>
  )
}

// ---------- Colar lista (WhatsApp) ----------

export function PasteSheet({ onImport, onClose }: { onImport(items: ParsedItem[]): void; onClose(): void }) {
  const [text, setText] = useState('')
  const [parsed, setParsed] = useState<ParsedItem[] | null>(null)
  const [skip, setSkip] = useState<Set<number>>(new Set())

  if (!parsed) {
    return (
      <Sheet title="📋 Colar lista" onClose={onClose}>
        <p className="small muted">Copie a lista do WhatsApp (ou de outro lugar) e cole aqui. Um item por linha.</p>
        <textarea rows={8} value={text} placeholder={'arroz 5kg\nleite 6\npão'} onChange={(e) => setText(e.target.value)} />
        <div className="row">
          <button type="button" className="secondary" onClick={onClose}>
            Cancelar
          </button>
          <button type="button" disabled={!text.trim()} onClick={() => setParsed(parsePastedList(text))}>
            Analisar
          </button>
        </div>
      </Sheet>
    )
  }
  const chosen = parsed.filter((_, i) => !skip.has(i))
  return (
    <Sheet title="Itens identificados" onClose={onClose}>
      {!parsed.length && <p className="muted small">Não encontrei itens no texto.</p>}
      <ul className="checklist">
        {parsed.map((p, i) => (
          <li key={i}>
            <label>
              <input
                type="checkbox"
                checked={!skip.has(i)}
                onChange={() =>
                  setSkip((s) => {
                    const n = new Set(s)
                    if (n.has(i)) n.delete(i)
                    else n.add(i)
                    return n
                  })
                }
              />
              {p.name} <span className="muted">{formatQty(p.qty, p.unit)}</span>
            </label>
          </li>
        ))}
      </ul>
      <div className="row">
        <button type="button" className="secondary" onClick={() => setParsed(null)}>
          Voltar
        </button>
        <button type="button" disabled={!chosen.length} onClick={() => onImport(chosen)}>
          Importar {chosen.length}
        </button>
      </div>
    </Sheet>
  )
}

// ---------- Mover itens ----------

interface MoveProps {
  items: ListItem[]
  lists: ShoppingList[]
  currentListId: string
  onMove(ids: string[], listId: string): void
  onClose(): void
}

export function MoveSheet({ items, lists, currentListId, onMove, onClose }: MoveProps) {
  const others = lists.filter((l) => l.id !== currentListId)
  const [dest, setDest] = useState(others[0]?.id ?? '')
  const [sel, setSel] = useState<Set<string>>(new Set())
  const all = sel.size === items.length && items.length > 0

  return (
    <Sheet title="↔️ Mover itens" onClose={onClose}>
      {!others.length ? (
        <p className="muted small">Crie outra lista para poder mover itens.</p>
      ) : (
        <>
          <label className="field">
            Lista de destino
            <select value={dest} onChange={(e) => setDest(e.target.value)}>
              {others.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
          <label className="small">
            <input type="checkbox" checked={all} onChange={() => setSel(all ? new Set() : new Set(items.map((i) => i.id)))} />{' '}
            Selecionar todos
          </label>
          <ul className="checklist">
            {items.map((i) => (
              <li key={i.id}>
                <label>
                  <input
                    type="checkbox"
                    checked={sel.has(i.id)}
                    onChange={() =>
                      setSel((s) => {
                        const n = new Set(s)
                        if (n.has(i.id)) n.delete(i.id)
                        else n.add(i.id)
                        return n
                      })
                    }
                  />
                  {i.name} <span className="muted">{formatQty(i.qty, i.unit)}</span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="row">
        <button type="button" className="secondary" onClick={onClose}>
          Cancelar
        </button>
        <button type="button" disabled={!sel.size || !dest} onClick={() => onMove([...sel], dest)}>
          Mover {sel.size || ''}
        </button>
      </div>
    </Sheet>
  )
}

// ---------- Ler código para adicionar ----------

export function ScanSheet({ onCode, onClose }: { onCode(code: string): void; onClose(): void }) {
  return (
    <Sheet title="Adicionar pelo código de barras" onClose={onClose}>
      <div className="sheet-scroll">
        <ScanView onCode={onCode} />
      </div>
      <button type="button" className="secondary" onClick={onClose}>
        Fechar
      </button>
    </Sheet>
  )
}
