import { useEffect, useMemo, useState } from 'react'
import { getImportedReceipt, listAllPrices, listProducts, saveReceipt, setMarketCnpj, type ReceiptLine } from '../lib/db'
import { formatCents, formatDate, parsePriceToCents } from '../lib/money'
import { isValidGtin, monthFromAccessKey, parseBrNumber, type Receipt } from '../lib/receipt'
import { compareReceipt, matchMarket, matchProduct, newProductKey, receiptAlias } from '../lib/receiptMatch'
import type { ImportedReceipt, Market, PriceEntry, Product } from '../lib/types'

interface Props {
  receipt: Receipt
  markets: Market[]
  currentMarketId?: string
  onCreateMarket(name: string): Promise<Market>
  onMarketsChanged(): Promise<unknown>
  onOpenProduct(barcode: string): void
  onRestart(): void
}

interface Row {
  id: number
  include: boolean
  name: string
  code?: string
  unit?: string
  quantity: string
  unitPrice: string
  /** Produto escolhido (código de barras / chave). */
  barcode: string
  warning?: string
}

const NEW_MARKET = '__novo__'
const centsToInput = (c: number) => (c / 100).toFixed(2).replace('.', ',')
/** Data no formato do campo de data ("2026-12-12"), no fuso do aparelho. */
const toDateInput = (ts: number) => {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const qtyToInput = (q: number) => String(Math.round(q * 1000) / 1000).replace('.', ',')

export function ReceiptReview({
  receipt,
  markets,
  currentMarketId,
  onCreateMarket,
  onMarketsChanged,
  onOpenProduct,
  onRestart,
}: Props) {
  const [products, setProducts] = useState<Product[] | null>(null)
  const [pricesByBarcode, setPricesByBarcode] = useState<Map<string, PriceEntry[]>>(new Map())
  const [rows, setRows] = useState<Row[]>([])
  const [already, setAlready] = useState<ImportedReceipt | undefined>()
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<{ count: number; marketName: string } | null>(null)

  const matchedMarket = useMemo(
    () => matchMarket(markets, receipt.marketName, receipt.cnpj),
    // Só na abertura: depois a pessoa escolhe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )
  const [marketChoice, setMarketChoice] = useState<string>(
    matchedMarket?.id ?? (receipt.marketName ? NEW_MARKET : currentMarketId ?? ''),
  )
  const [newMarketName, setNewMarketName] = useState(receipt.marketName ?? '')
  const [today] = useState(() => toDateInput(Date.now()))
  const [purchaseDate, setPurchaseDate] = useState(() => (receipt.issuedAt ? toDateInput(receipt.issuedAt) : today))
  const marketId = marketChoice === NEW_MARKET ? undefined : marketChoice || undefined

  // Carrega produtos e preços já salvos e sugere o produto de cada item.
  useEffect(() => {
    let alive = true
    Promise.all([listProducts(), listAllPrices(), receipt.accessKey ? getImportedReceipt(receipt.accessKey) : undefined]).then(
      ([prods, prices, imported]) => {
        if (!alive) return
        const map = new Map<string, PriceEntry[]>()
        for (const p of prices) map.set(p.barcode, [...(map.get(p.barcode) ?? []), p])
        setProducts(prods)
        setPricesByBarcode(map)
        setAlready(imported)
        setRows(
          receipt.items.map((it, i) => ({
            id: i,
            include: true,
            name: it.name,
            code: it.code,
            unit: it.unit,
            quantity: qtyToInput(it.quantity),
            unitPrice: it.unitPriceCents ? centsToInput(it.unitPriceCents) : '',
            barcode: matchProduct(it, prods, receipt.cnpj).barcode,
            warning: it.warning,
          })),
        )
      },
    )
    return () => {
      alive = false
    }
  }, [receipt])

  const productByBarcode = useMemo(() => new Map((products ?? []).map((p) => [p.barcode, p])), [products])
  const sortedProducts = useMemo(
    () => [...(products ?? [])].sort((a, b) => (a.name || a.barcode).localeCompare(b.name || b.barcode, 'pt-BR')),
    [products],
  )

  const parsed = rows.map((r) => ({
    row: r,
    quantity: parseBrNumber(r.quantity) ?? 0,
    unitPriceCents: parsePriceToCents(r.unitPrice),
  }))
  const valid = parsed.filter((p) => p.row.include && p.row.name.trim() && p.quantity > 0 && p.unitPriceCents)
  const comparison = compareReceipt(
    valid.map((p) => ({
      key: String(p.row.id),
      quantity: p.quantity,
      unitPriceCents: p.unitPriceCents!,
      prior: pricesByBarcode.get(p.row.barcode) ?? [],
    })),
    marketId,
  )
  const itemComparison = new Map(comparison.items.map((c) => [c.key, c]))

  const marketName = (id: string) => markets.find((m) => m.id === id)?.name ?? 'Mercado removido'
  const update = (id: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)))

  const save = async () => {
    if (!valid.length) return
    setSaving(true)
    try {
      let mid = marketId
      let mName = mid ? marketName(mid) : ''
      if (!mid) {
        const name = newMarketName.trim() || 'Mercado do cupom'
        const m = await onCreateMarket(name)
        mid = m.id
        mName = m.name
      }
      if (receipt.cnpj) await setMarketCnpj(mid, receipt.cnpj)

      // Um preço por produto (o mesmo item pode aparecer duas vezes no cupom).
      const lines = new Map<string, ReceiptLine>()
      for (const v of valid) {
        const name = v.row.name.trim()
        // Item novo sem código: a chave segue o nome final (que a pessoa pode ter corrigido).
        const barcode =
          productByBarcode.has(v.row.barcode) || v.row.code ? v.row.barcode : newProductKey({ name }, receipt.cnpj)
        if (lines.has(barcode)) continue
        lines.set(barcode, {
          barcode,
          name,
          alias: receiptAlias(receipt.cnpj, v.row.code),
          unitPriceCents: v.unitPriceCents!,
        })
      }
      await saveReceipt(mid, [...lines.values()], {
        key: receipt.accessKey,
        issuedAt:
          receipt.issuedAt && toDateInput(receipt.issuedAt) === purchaseDate
            ? receipt.issuedAt
            : Date.parse(`${purchaseDate}T12:00:00-03:00`) || undefined,
        totalCents: comparison.totalCents,
      })
      await onMarketsChanged()
      setMarketChoice(mid)
      setSaved({ count: lines.size, marketName: mName })
      window.scrollTo?.({ top: 0, behavior: 'smooth' })
    } finally {
      setSaving(false)
    }
  }

  if (!products) return <p className="muted center">Carregando…</p>

  const shownMarketName = marketId ? marketName(marketId) : newMarketName || 'este mercado'

  return (
    <section className="receipt">
      <button className="link back" onClick={onRestart}>
        ← Ler outro cupom
      </button>

      {saved ? (
        <div className="card">
          <p className="ok">
            {saved.count} {saved.count === 1 ? 'preço salvo' : 'preços salvos'} no {saved.marketName}.
          </p>
          <p className="muted small">A comparação abaixo usa os preços que você já tinha antes deste cupom.</p>
        </div>
      ) : (
        <div className="card">
          <h2>Cupom fiscal</h2>
          <p className="verdict same">Lido da foto: confira códigos, nomes, quantidades e preços antes de salvar.</p>
          {receipt.warnings.map((w) => (
            <p key={w} className="verdict worse">
              {w}
            </p>
          ))}
          {already && (
            <p className="verdict worse">
              Este cupom já foi importado em {formatDate(already.importedAt)}. Salvar de novo duplica os preços.
            </p>
          )}
          <label className="field">
            <span className="muted small">Mercado</span>
            <select value={marketChoice} onChange={(e) => setMarketChoice(e.target.value)}>
              <option value="">Escolha o mercado…</option>
              {markets.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
              <option value={NEW_MARKET}>+ Novo mercado…</option>
            </select>
          </label>
          {marketChoice === NEW_MARKET && (
            <input
              value={newMarketName}
              onChange={(e) => setNewMarketName(e.target.value)}
              placeholder="Nome do mercado"
              aria-label="Nome do novo mercado"
            />
          )}
          <label className="field">
            <span className="muted small">Data da compra</span>
            <input
              type="date"
              value={purchaseDate}
              max={today}
              disabled={!!saved}
              onChange={(e) => setPurchaseDate(e.target.value)}
            />
          </label>
          {!receipt.issuedAt && (
            <p className="muted small">
              A data não apareceu na foto
              {monthFromAccessKey(receipt.accessKey) ? ` (pela chave, o cupom é de ${monthFromAccessKey(receipt.accessKey)})` : ''}
              . Ajuste se não foi hoje.
            </p>
          )}
          <p className="muted small">
            {receipt.marketName && marketChoice !== NEW_MARKET && <>No cupom: {receipt.marketName}. </>}
            {rows.length} {rows.length === 1 ? 'item' : 'itens'}
            {receipt.totalCents != null && <>, total no cupom {formatCents(receipt.totalCents)}</>}.
          </p>
        </div>
      )}

      <Summary comparison={comparison} marketName={marketName} hereName={shownMarketName} itemCount={valid.length} />

      <h2 className="section-title">Itens</h2>
      <ul className="receipt-items">
        {rows.map((r) => {
          const p = parsed.find((x) => x.row.id === r.id)!
          const c = itemComparison.get(String(r.id))
          const newKey = productByBarcode.has(r.barcode)
            ? newProductKey({ code: r.code, name: r.name }, receipt.cnpj)
            : r.barcode
          const newLabel = `Produto novo${r.code ? ` (código ${r.code})` : ''}`
          return (
            <li key={r.id} className={`card${r.include ? '' : ' excluded'}`}>
              <div className="item-head">
                <input
                  type="checkbox"
                  checked={r.include}
                  disabled={!!saved}
                  onChange={(e) => update(r.id, { include: e.target.checked })}
                  aria-label="Incluir item"
                />
                <input
                  className="item-name"
                  value={r.name}
                  disabled={!!saved}
                  onChange={(e) => update(r.id, { name: e.target.value })}
                  aria-label="Nome do item"
                />
              </div>
              {r.warning && !saved && <p className="small warn">⚠ {r.warning}</p>}
              <label className="field code-field">
                <span className="muted small">Código {r.code && isValidGtin(r.code) ? '(código de barras ✓)' : ''}</span>
                <input
                  inputMode="numeric"
                  value={r.code ?? ''}
                  disabled={!!saved}
                  placeholder="sem código"
                  onChange={(e) => {
                    const code = e.target.value.replace(/\D/g, '') || undefined
                    update(r.id, {
                      code,
                      barcode: matchProduct({ name: r.name, code, quantity: 1, unitPriceCents: 0, totalCents: 0 }, products, receipt.cnpj)
                        .barcode,
                      warning: undefined,
                    })
                  }}
                />
              </label>
              <div className="item-nums">
                <label>
                  <span className="muted small">Qtd{r.unit ? ` (${r.unit})` : ''}</span>
                  <input
                    inputMode="decimal"
                    value={r.quantity}
                    disabled={!!saved}
                    onChange={(e) => update(r.id, { quantity: e.target.value })}
                  />
                </label>
                <label>
                  <span className="muted small">Preço un.</span>
                  <input
                    inputMode="decimal"
                    value={r.unitPrice}
                    disabled={!!saved}
                    onChange={(e) => update(r.id, { unitPrice: e.target.value })}
                  />
                </label>
                <div>
                  <span className="muted small">Total</span>
                  <strong>
                    {p.unitPriceCents && p.quantity ? formatCents(Math.round(p.unitPriceCents * p.quantity)) : '—'}
                  </strong>
                </div>
              </div>

              {r.include && p.unitPriceCents ? <ItemVerdict c={c} unit={p.unitPriceCents} marketName={marketName} /> : null}

              {!saved ? (
                <label className="field">
                  <span className="muted small">Produto</span>
                  <select value={r.barcode} onChange={(e) => update(r.id, { barcode: e.target.value })}>
                    {!productByBarcode.has(newKey) && <option value={newKey}>{newLabel}</option>}
                    {sortedProducts.map((pr) => (
                      <option key={pr.barcode} value={pr.barcode}>
                        {pr.name || 'Sem nome'} · {pr.barcode.startsWith('cupom:') ? 'do cupom' : pr.barcode}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <button className="link" onClick={() => onOpenProduct(r.barcode)}>
                  Ver produto →
                </button>
              )}
            </li>
          )
        })}
      </ul>

      {!saved && (
        <>
          <button
            className="secondary"
            onClick={() =>
              setRows((rs) => [
                ...rs,
                {
                  id: Math.max(-1, ...rs.map((x) => x.id)) + 1,
                  include: true,
                  name: '',
                  quantity: '1',
                  unitPrice: '',
                  barcode: newProductKey({ name: `item-${Date.now()}` }),
                },
              ])
            }
          >
            + Adicionar item
          </button>
          <button className="save-all" onClick={save} disabled={saving || !valid.length || marketChoice === ''}>
            {saving
              ? 'Salvando…'
              : marketChoice === ''
                ? 'Escolha o mercado para salvar'
                : `Salvar ${valid.length} ${valid.length === 1 ? 'preço' : 'preços'}`}
          </button>
        </>
      )}
    </section>
  )
}

function ItemVerdict({
  c,
  unit,
  marketName,
}: {
  c: ReturnType<typeof compareReceipt>['items'][number] | undefined
  unit: number
  marketName(id: string): string
}) {
  const lastHere = c?.lastHere
  const hereNote =
    lastHere && lastHere.priceCents !== unit ? (
      <span className="muted small">
        {' '}
        Da última vez aqui: {formatCents(lastHere.priceCents)} ({unit > lastHere.priceCents ? 'subiu' : 'baixou'}).
      </span>
    ) : null

  if (!c?.best) {
    return (
      <p className="muted small">
        Sem preço em outros mercados ainda.{hereNote}
      </p>
    )
  }
  const diff = c.diffPerUnitCents!
  const where = `${marketName(c.best.marketId)} (${formatCents(c.best.priceCents)} em ${formatDate(c.best.createdAt)})`
  if (diff === 0) return <p className="verdict same">Mesmo preço que no {where}.{hereNote}</p>
  return diff > 0 ? (
    <p className="verdict worse">
      {formatCents(diff)} mais caro que no {where}.{hereNote}
    </p>
  ) : (
    <p className="verdict better">
      {formatCents(-diff)} mais barato que no {where}.{hereNote}
    </p>
  )
}

function Summary({
  comparison,
  marketName,
  hereName,
  itemCount,
}: {
  comparison: ReturnType<typeof compareReceipt>
  marketName(id: string): string
  hereName: string
  itemCount: number
}) {
  const { totalCents, comparableCount, bestTotalCents, savingsCents, markets } = comparison
  return (
    <div className="card">
      <h2>Comparação geral</h2>
      <div className="stats">
        <div>
          <span className="muted small">Total desta compra</span>
          <strong>{formatCents(totalCents)}</strong>
          <span className="muted small">
            {itemCount} {itemCount === 1 ? 'item' : 'itens'}
          </span>
        </div>
        <div>
          <span className="muted small">Comprando cada item no mais barato</span>
          <strong className="best">{formatCents(bestTotalCents)}</strong>
          <span className="muted small">
            {savingsCents > 0 ? `economia de ${formatCents(savingsCents)}` : 'você já pagou o menor preço conhecido'}
          </span>
        </div>
      </div>
      <p className="muted small">
        {comparableCount === 0
          ? 'Nenhum item deste cupom tem preço salvo em outro mercado ainda. Conforme você registrar preços em outros lugares, a comparação aparece aqui.'
          : `${comparableCount} de ${itemCount} itens têm preço em outro mercado.`}
      </p>

      {markets.length > 0 && (
        <table className="markets-table">
          <thead>
            <tr>
              <th>Os mesmos itens no…</th>
              <th>Lá</th>
              <th>Aqui</th>
            </tr>
          </thead>
          <tbody>
            {markets.map((m) => {
              const diff = m.thereCents - m.hereCents
              return (
                <tr key={m.marketId}>
                  <td>
                    {marketName(m.marketId)}
                    <div className="muted small">
                      {m.itemCount} {m.itemCount === 1 ? 'item' : 'itens'} ·{' '}
                      <span className={diff < 0 ? 'best' : diff > 0 ? 'worse-text' : ''}>
                        {diff === 0
                          ? 'mesmo valor'
                          : diff < 0
                            ? `${formatCents(-diff)} mais barato lá`
                            : `${formatCents(diff)} mais caro lá`}
                      </span>
                    </div>
                  </td>
                  <td>{formatCents(m.thereCents)}</td>
                  <td>{formatCents(m.hereCents)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      {markets.length > 0 && <p className="muted small">"Aqui" = {hereName}. Usa o último preço de cada mercado.</p>}
    </div>
  )
}
