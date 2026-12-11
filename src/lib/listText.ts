/**
 * Texto dos itens de lista: entende "arroz 5kg", "leite 2", "2x pão",
 * lê listas coladas do WhatsApp e procura o produto salvo pelo nome.
 */
import { normalizeName } from './receiptMatch'
import type { Product } from './types'

export interface ParsedItem {
  name: string
  qty: number
  unit?: string
}

const UNITS: Record<string, string> = {
  kg: 'kg', kgs: 'kg', quilo: 'kg', quilos: 'kg', kilo: 'kg', kilos: 'kg',
  g: 'g', gr: 'g', grs: 'g', gramas: 'g',
  l: 'L', lt: 'L', lts: 'L', litro: 'L', litros: 'L',
  ml: 'ml',
  un: 'un', und: 'un', unid: 'un', unids: 'un', unidade: 'un', unidades: 'un',
  pct: 'pct', pcts: 'pct', pc: 'pct', pacote: 'pct', pacotes: 'pct',
  cx: 'cx', cxs: 'cx', caixa: 'cx', caixas: 'cx',
  dz: 'dz', duzia: 'dz', duzias: 'dz', 'dúzia': 'dz', 'dúzias': 'dz',
  lata: 'lata', latas: 'lata',
  garrafa: 'garrafa', garrafas: 'garrafa',
  bandeja: 'bandeja', bandejas: 'bandeja',
  saco: 'saco', sacos: 'saco',
  maco: 'maço', macos: 'maço', 'maço': 'maço', 'maços': 'maço',
  fardo: 'fardo', fardos: 'fardo',
}

/** Unidades de peso/volume: o preço salvo já é do pacote inteiro (ou do kg), não se multiplica pela quantidade. */
const MEASURE_UNITS = new Set(['kg', 'g', 'L', 'ml'])

const NUM = '(\\d+(?:[.,]\\d+)?)'
const UNIT_RE = Object.keys(UNITS)
  .sort((a, b) => b.length - a.length)
  .join('|')

function toNumber(s: string) {
  return parseFloat(s.replace(',', '.'))
}

function clean(s: string) {
  return s.replace(/\s+/g, ' ').trim()
}

/** Tira marcadores de lista: "- ", "• ", "1. ", "[ ] ", "✅ ". */
function stripBullet(line: string) {
  return line
    .replace(/^\s*(?:[-*•·▪◦–—>]|\[\s?[xX✓]?\s?\]|[☐☑✅✔✓🛒]️?)\s*/u, '')
    .replace(/^\s*\d+\s*[.)-]\s+(?=\D)/, '')
}

export function parseItemText(raw: string): ParsedItem {
  const text = clean(stripBullet(raw))
  const unitAt = (u?: string) => (u ? UNITS[u.toLowerCase()] : undefined)
  let m: RegExpMatchArray | null

  // "arroz 5kg", "arroz 5 kg", "leite 2", "leite x2", "leite 2x", "ovos 2 dúzias"
  m = text.match(new RegExp(`^(.*\\S)\\s+(?:x\\s*)?${NUM}\\s*(?:x|(${UNIT_RE}))?\\.?$`, 'iu'))
  if (m && m[1]) {
    const qty = toNumber(m[2])
    if (qty > 0) return { name: clean(m[1]), qty, unit: unitAt(m[3]) }
  }
  // "2x pão", "2 pães", "5kg arroz", "1,5 kg de batata"
  m = text.match(new RegExp(`^${NUM}\\s*(?:x|(${UNIT_RE}))?\\s+(?:de\\s+)?(\\D.*)$`, 'iu'))
  if (m && m[3]) {
    const qty = toNumber(m[1])
    if (qty > 0) return { name: clean(m[3]), qty, unit: unitAt(m[2]) }
  }
  return { name: text, qty: 1 }
}

/** Texto colado (ex.: WhatsApp): um item por linha, ignora linhas vazias e títulos. */
export function parsePastedList(text: string): ParsedItem[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/^\[\d{1,2}[/:.]\d{1,2}.*?\]\s*[^:]+:\s*/, '')) // "[10:32, 11/12] Ana: arroz"
    .map((l) => l.trim())
    .filter((l) => l && /[\p{L}]/u.test(l) && !/:$/.test(l))
    .map(parseItemText)
    .filter((p) => p.name)
}

export function formatQty(qty: number, unit?: string): string {
  const n = Number.isInteger(qty) ? String(qty) : qty.toLocaleString('pt-BR', { maximumFractionDigits: 3 })
  if (!unit) return qty === 1 ? '' : `${n}×`
  return MEASURE_UNITS.has(unit) ? `${n}${unit}` : `${n} ${unit}`
}

/** Quantas vezes o preço do produto entra no total (pacotes contam; kg/L não). */
export function priceMultiplier(qty: number, unit?: string): number {
  if (unit && MEASURE_UNITS.has(unit)) return 1
  return qty > 0 ? qty : 1
}

// ---------- Ligar o item ao produto salvo ----------

const STOP = new Set(['de', 'da', 'do', 'das', 'dos', 'com', 'sem', 'e', 'para', 'p'])

function tokens(s: string | undefined) {
  return normalizeName(s)
    .split(' ')
    .filter((t) => t && !STOP.has(t))
}

const singular = (t: string) => (t.length > 3 && t.endsWith('s') ? t.slice(0, -1) : t)

function tokenMatches(q: string, words: string[]) {
  const qs = singular(q)
  return words.some((w) => w === q || singular(w) === qs || (qs.length >= 3 && w.startsWith(qs)))
}

/** 0 a 1: quanto do texto buscado aparece no nome do produto. */
export function nameScore(query: string, productName: string | undefined): number {
  const q = tokens(query)
  const w = tokens(productName)
  if (!q.length || !w.length) return 0
  const hit = q.filter((t) => tokenMatches(t, w)).length
  let score = hit / q.length
  // "leite" deve preferir "Leite Integral" a "Doce de Leite".
  if (score > 0 && tokenMatches(q[0], [w[0]])) score += 0.1
  return Math.min(score, 1.1)
}

/**
 * Produtos que combinam com o texto, do melhor para o pior. Desempate: o que
 * tem preço salvo e foi visto mais recentemente.
 */
export function searchProducts(query: string, products: Product[], hasPrice: (barcode: string) => boolean = () => true) {
  return products
    .filter((p) => p.name)
    .map((p) => ({ p, s: nameScore(query, p.name) }))
    .filter((x) => x.s > 0)
    .sort(
      (a, b) =>
        b.s - a.s ||
        Number(hasPrice(b.p.barcode)) - Number(hasPrice(a.p.barcode)) ||
        b.p.lastSeenAt - a.p.lastSeenAt,
    )
    .map((x) => x.p)
}

/** Melhor palpite de produto para um item digitado (todas as palavras precisam aparecer). */
export function guessProduct(name: string, products: Product[], hasPrice?: (barcode: string) => boolean): Product | undefined {
  const best = searchProducts(name, products, hasPrice)[0]
  return best && nameScore(name, best.name) >= 1 ? best : undefined
}

/** Chave de produto para um item sem código de barras (quando a pessoa digita o preço pago). */
export function productKeyForName(name: string): string {
  return `nome:${normalizeName(name).replace(/ /g, '-') || 'item'}`
}
