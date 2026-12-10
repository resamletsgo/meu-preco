/**
 * Cupom fiscal (NFC-e): tipos e leitura da página da SEFAZ.
 *
 * O QR code da NFC-e é um endereço da SEFAZ do estado que mostra a nota com
 * todos os itens. O navegador não consegue baixar essa página direto (a SEFAZ
 * não libera CORS), então quem baixa é a função /api/nfce (ver api/nfce.ts) e a
 * leitura do HTML acontece aqui, no aparelho.
 */

export interface ReceiptItem {
  name: string
  /** Código do produto no cupom (às vezes é o EAN, às vezes um código interno da loja). */
  code?: string
  quantity: number
  unit?: string
  unitPriceCents: number
  totalCents: number
}

export interface Receipt {
  marketName?: string
  /** Só os 14 dígitos. */
  cnpj?: string
  issuedAt?: number
  /** Chave de acesso (44 dígitos). Serve para avisar se o cupom já foi importado. */
  accessKey?: string
  totalCents?: number
  items: ReceiptItem[]
  source: 'sefaz' | 'ocr'
}

// ---------- Números no formato brasileiro ----------

/** "1.234,56" → 1234.56; "0,515" → 0.515; "3" → 3. */
export function parseBrNumber(input: string | null | undefined): number | null {
  if (!input) return null
  let s = input.replace(/[R$\s ]/gi, '')
  const m = s.match(/-?\d[\d.,]*/)
  if (!m) return null
  s = m[0]
  const lastComma = s.lastIndexOf(',')
  const lastDot = s.lastIndexOf('.')
  if (lastComma > -1 && lastDot > -1) {
    s = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '')
  } else if (lastComma > -1) {
    s = s.replace(/,/g, '.')
  }
  const n = parseFloat(s)
  return Number.isFinite(n) ? n : null
}

export const toCents = (n: number) => Math.round(n * 100)

/** "10/12/2026 14:30:05" (horário de Brasília) → timestamp. */
export function parseBrDateTime(text: string): number | undefined {
  const m = text.match(/(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?/)
  if (!m) return undefined
  const [, d, mo, y, h = '12', mi = '00', s = '00'] = m
  const ts = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${s}-03:00`)
  return Number.isNaN(ts) ? undefined : ts
}

export function onlyDigits(s: string | undefined | null): string {
  return (s ?? '').replace(/\D/g, '')
}

/** Tira a chave de acesso (44 dígitos) do endereço do QR code. */
export function accessKeyFromUrl(url: string): string | undefined {
  const m = url.match(/(?:^|[^\d])(\d{44})(?:[^\d]|$)/)
  return m?.[1]
}

/** O conteúdo do QR parece um QR de NFC-e? */
export function looksLikeNfceUrl(text: string): boolean {
  return /^https?:\/\/[^/]+\.gov\.br\//i.test(text.trim()) && (/[?&]p=/i.test(text) || !!accessKeyFromUrl(text))
}

/** Confere o dígito verificador de EAN-8/UPC-A/EAN-13/GTIN-14. */
export function isValidGtin(code: string | undefined): code is string {
  if (!code || !/^\d+$/.test(code) || ![8, 12, 13, 14].includes(code.length)) return false
  if (/^0+$/.test(code)) return false
  const digits = code.split('').map(Number)
  const check = digits.pop()!
  const sum = digits.reverse().reduce((acc, d, i) => acc + d * (i % 2 === 0 ? 3 : 1), 0)
  return (10 - (sum % 10)) % 10 === check
}

// ---------- Página da SEFAZ ----------

const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()

/** Texto depois do rótulo: "Qtde.: 2" → "2". */
const afterLabel = (s: string | null | undefined) => clean((s ?? '').replace(/^[^:]*:/, ''))

/**
 * Lê o HTML (ou XML) que a SEFAZ devolve para o QR code. Funciona com o layout
 * usado pela maioria dos estados (tabela "tabResult") e tem uma leitura mais
 * genérica para os demais.
 */
export function parseSefazDocument(content: string, url?: string): Receipt {
  const trimmed = content.trimStart()
  if (trimmed.startsWith('<?xml') || /<nfeProc[\s>]|<NFe[\s>]/.test(trimmed.slice(0, 500))) {
    return parseNfceXml(content, url)
  }
  const doc = new DOMParser().parseFromString(content, 'text/html')
  const bodyText = clean(doc.body?.textContent)

  let items = parseTabResult(doc)
  if (!items.length && doc.body) items = parseItemsFromText(blockText(doc.body))

  const marketName =
    clean(doc.querySelector('#u20, .txtTopo')?.textContent) ||
    clean(bodyText.match(/(?:Raz[ãa]o Social|Nome \/ Raz[ãa]o Social|Emitente)\s*:?\s*([^\n]+?)\s+CNPJ/i)?.[1]) ||
    undefined

  const cnpj = onlyDigits(bodyText.match(/CNPJ\s*:?\s*([\d./-]{14,18})/i)?.[1]) || undefined
  const issued = bodyText.match(/Emiss[ãa]o\s*:?\s*(\d{2}\/\d{2}\/\d{4}[\s\d:]*)/i)?.[1]
  const total =
    bodyText.match(/Valor a pagar\s*R?\$?\s*:?\s*([\d.,]+)/i)?.[1] ??
    bodyText.match(/Valor total\s*R?\$?\s*:?\s*([\d.,]+)/i)?.[1]
  const totalNum = parseBrNumber(total)

  return {
    marketName,
    cnpj: cnpj && cnpj.length === 14 ? cnpj : undefined,
    issuedAt: issued ? parseBrDateTime(issued) : undefined,
    accessKey: (url && accessKeyFromUrl(url)) || onlyDigits(doc.querySelector('.chave')?.textContent) || accessKeyFromText(bodyText),
    totalCents: totalNum != null ? toCents(totalNum) : undefined,
    items,
    source: 'sefaz',
  }
}

function accessKeyFromText(text: string): string | undefined {
  const m = text.match(/((?:\d{4}\s?){11})/)
  const d = onlyDigits(m?.[1])
  return d.length === 44 ? d : undefined
}

function parseTabResult(doc: Document): ReceiptItem[] {
  const rows = doc.querySelectorAll('#tabResult tr')
  const items: ReceiptItem[] = []
  rows.forEach((tr) => {
    const name = clean(tr.querySelector('.txtTit')?.childNodes[0]?.textContent ?? tr.querySelector('.txtTit')?.textContent)
    if (!name) return
    const code = onlyDigits(tr.querySelector('.RCod')?.textContent) || undefined
    const quantity = parseBrNumber(afterLabel(tr.querySelector('.Rqtd')?.textContent)) ?? 1
    const unit = afterLabel(tr.querySelector('.RUN')?.textContent) || undefined
    const unitPrice = parseBrNumber(afterLabel(tr.querySelector('.RvlUnit')?.textContent))
    const total = parseBrNumber(tr.querySelector('.valor')?.textContent)
    const item = buildItem(name, code, quantity, unit, unitPrice, total)
    if (item) items.push(item)
  })
  return items
}

function buildItem(
  name: string,
  code: string | undefined,
  quantity: number,
  unit: string | undefined,
  unitPrice: number | null,
  total: number | null,
): ReceiptItem | null {
  if (unitPrice == null && total == null) return null
  const q = quantity > 0 ? quantity : 1
  const unitPriceCents = toCents(unitPrice ?? total! / q)
  const totalCents = total != null ? toCents(total) : Math.round(unitPriceCents * q)
  if (unitPriceCents <= 0) return null
  return { name, code, quantity: q, unit: unit?.toUpperCase(), unitPriceCents, totalCents }
}

const BLOCK_TAGS = new Set(['DIV', 'P', 'TR', 'LI', 'BR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TABLE', 'UL', 'SECTION'])

/** Texto do elemento com uma quebra de linha entre blocos (como o innerText). */
function blockText(root: Node): string {
  let out = ''
  const walk = (n: Node) => {
    if (n.nodeType === 3) out += n.textContent
    else if (n.nodeType === 1) {
      const tag = (n as Element).tagName
      if (tag === 'SCRIPT' || tag === 'STYLE') return
      const block = BLOCK_TAGS.has(tag)
      if (block) out += '\n'
      n.childNodes.forEach(walk)
      if (block) out += '\n'
    }
  }
  walk(root)
  return out
}

/**
 * Leitura genérica: procura no texto blocos como
 * "ARROZ 5KG (Código: 789...) Qtde.: 1 UN: UN Vl. Unit.: 24,90 Vl. Total 24,90".
 */
export function parseItemsFromText(text: string): ReceiptItem[] {
  const flat = text.replace(/[^\S\n]+/g, ' ')
  const re =
    /([^()\n]{2,120}?)\s*\(\s*C[óo]digo\s*:\s*([\w.-]+)\s*\)\s*Qtde\.?\s*:?\s*([\d.,]+)\s*UN\s*:?\s*([A-Za-z]{1,6})\s*Vl\.?\s*Unit\.?\s*:?\s*([\d.,]+)\s*Vl\.?\s*Total\s*:?\s*([\d.,]+)/gi
  const items: ReceiptItem[] = []
  for (const m of flat.matchAll(re)) {
    const name = clean(m[1].replace(/^.*Vl\.?\s*Total\s*:?\s*[\d.,]+/i, ''))
    const item = buildItem(name, onlyDigits(m[2]) || undefined, parseBrNumber(m[3]) ?? 1, m[4], parseBrNumber(m[5]), parseBrNumber(m[6]))
    if (item) items.push(item)
  }
  return items
}

/** Alguns portais devolvem o XML da nota em vez da página. */
function parseNfceXml(xml: string, url?: string): Receipt {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const tag = (el: Element | Document, name: string) => clean(el.getElementsByTagName(name)[0]?.textContent)
  const emit = doc.getElementsByTagName('emit')[0]
  const items: ReceiptItem[] = []
  for (const det of Array.from(doc.getElementsByTagName('det'))) {
    const prod = det.getElementsByTagName('prod')[0]
    if (!prod) continue
    const ean = tag(prod, 'cEAN')
    const total = (parseBrNumber(tag(prod, 'vProd')) ?? 0) - (parseBrNumber(tag(prod, 'vDesc')) ?? 0)
    const item = buildItem(
      tag(prod, 'xProd'),
      isValidGtin(ean) ? ean : tag(prod, 'cProd') || undefined,
      Number(tag(prod, 'qCom')) || 1,
      tag(prod, 'uCom') || undefined,
      Number(tag(prod, 'vUnCom')) || null,
      Math.max(0, total),
    )
    if (item) items.push(item)
  }
  const idAttr = doc.getElementsByTagName('infNFe')[0]?.getAttribute('Id') ?? ''
  const issued = tag(doc, 'dhEmi')
  const total = Number(tag(doc, 'vNF'))
  return {
    marketName: emit ? tag(emit, 'xFant') || tag(emit, 'xNome') || undefined : undefined,
    cnpj: emit ? onlyDigits(tag(emit, 'CNPJ')) || undefined : undefined,
    issuedAt: issued ? Date.parse(issued) || undefined : undefined,
    accessKey: onlyDigits(idAttr) || (url && accessKeyFromUrl(url)) || undefined,
    totalCents: total ? toCents(total) : undefined,
    items,
    source: 'sefaz',
  }
}

// ---------- Texto lido por OCR (foto do cupom impresso) ----------

const UNITS = 'UN|UND|UNID|KG|G|L|LT|ML|PC|PCT|CX|FD|DZ|BD|SC|GF|LA|PT|FR|M'

/**
 * Tenta montar os itens a partir do texto de uma foto do cupom. É uma leitura
 * aproximada: a pessoa confere tudo na tela de revisão.
 */
export function parseReceiptText(text: string): Receipt {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)

  const qtyRe = new RegExp(
    `(\\d+(?:[.,]\\d{1,3})?)\\s*(${UNITS})\\.?\\s*[xX×*]\\s*(\\d+[.,]\\d{2,4})\\s+(?:[A-Z]\\d?\\s+)?(\\d+[.,]\\d{2})\\b`,
    'i',
  )
  const items: ReceiptItem[] = []
  let pending = ''
  for (const line of lines) {
    const m = line.match(qtyRe)
    if (!m) {
      // A descrição pode vir numa linha e a quantidade/preço na seguinte.
      pending = /[A-Za-z]{3}/.test(line) && !/total|cnpj|cpf|valor|troco|pagamento|desconto/i.test(line) ? line : ''
      continue
    }
    let desc = line.slice(0, m.index).trim()
    if (!/[A-Za-z]{3}/.test(desc) && pending) desc = `${pending} ${desc}`.trim()
    pending = ''
    // Tira o número do item ("001") e o código do começo.
    const codeMatch = desc.match(/^(?:\d{1,3}\s+)?(\d{4,14})\s+/)
    const code = codeMatch?.[1]
    desc = desc.replace(/^(?:\d{1,3}\s+)?(?:\d{4,14}\s+)?/, '').trim()
    const item = buildItem(desc || 'Item', code, parseBrNumber(m[1]) ?? 1, m[2], parseBrNumber(m[3]), parseBrNumber(m[4]))
    if (item) items.push(item)
  }

  const joined = lines.join('\n')
  const cnpj = onlyDigits(joined.match(/CNPJ\s*:?\s*([\d.\s/-]{14,20})/i)?.[1])
  const cnpjLine = lines.findIndex((l) => /CNPJ/i.test(l))
  const marketName = lines.slice(0, cnpjLine > 0 ? cnpjLine : 2).find((l) => /[A-Za-z]{3}/.test(l))
  const totalMatch = joined.match(/(?:valor a pagar|valor total|total)\s*R?\$?\s*:?\s*(\d+[.,]\d{2})/i)
  const totalNum = parseBrNumber(totalMatch?.[1])
  const dateMatch = joined.match(/\d{2}\/\d{2}\/\d{4}(?:\s+\d{2}:\d{2}(?::\d{2})?)?/)

  return {
    marketName,
    cnpj: cnpj.length === 14 ? cnpj : undefined,
    issuedAt: dateMatch ? parseBrDateTime(dateMatch[0]) : undefined,
    accessKey: accessKeyFromText(joined),
    totalCents: totalNum != null ? toCents(totalNum) : undefined,
    items,
    source: 'ocr',
  }
}
