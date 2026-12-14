/**
 * Cupom fiscal (DANFE NFC-e impresso): tipos e leitura do texto da foto.
 *
 * O texto vem do leitor de texto que roda no aparelho (ver receiptOcr.ts). Aqui
 * só entra texto, então tudo pode ser testado sem foto.
 */

export interface ReceiptItem {
  name: string
  /** Código do produto no cupom (às vezes é o EAN, às vezes um código interno da loja). */
  code?: string
  quantity: number
  unit?: string
  /** 0 quando o preço não foi lido (a pessoa preenche na revisão). */
  unitPriceCents: number
  totalCents: number
  /** O que conferir neste item (código que não fecha, conta que não bate...). */
  warning?: string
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
  /** Avisos do cupom inteiro (soma diferente do total, itens sem preço...). */
  warnings: string[]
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

/** Confere o dígito verificador de EAN-8/UPC-A/EAN-13/GTIN-14. */
export function isValidGtin(code: string | undefined): code is string {
  if (!code || !/^\d+$/.test(code) || ![8, 12, 13, 14].includes(code.length)) return false
  if (/^0+$/.test(code)) return false
  const digits = code.split('').map(Number)
  const check = digits.pop()!
  const sum = digits.reverse().reduce((acc, d, i) => acc + d * (i % 2 === 0 ? 3 : 1), 0)
  return (10 - (sum % 10)) % 10 === check
}


/** Confere os dígitos verificadores do CNPJ. */
export function isValidCnpj(cnpj: string | undefined): cnpj is string {
  if (!cnpj || !/^\d{14}$/.test(cnpj) || /^(\d)\1+$/.test(cnpj)) return false
  const dv = (base: string) => {
    let w = base.length - 7
    let sum = 0
    for (const ch of base) {
      sum += Number(ch) * w--
      if (w < 2) w = 9
    }
    const r = sum % 11
    return r < 2 ? 0 : 11 - r
  }
  const d1 = dv(cnpj.slice(0, 12))
  const d2 = dv(cnpj.slice(0, 12) + d1)
  return cnpj.endsWith(`${d1}${d2}`)
}

/** Confere o dígito verificador da chave de acesso (44 dígitos, módulo 11). */
export function isValidAccessKey(key: string | undefined): key is string {
  if (!key || !/^\d{44}$/.test(key)) return false
  let w = 2
  let sum = 0
  for (let i = 42; i >= 0; i--) {
    sum += Number(key[i]) * w
    w = w === 9 ? 2 : w + 1
  }
  const r = sum % 11
  return (r < 2 ? 0 : 11 - r) === Number(key[43])
}

/** Mês e ano de emissão que vêm na chave de acesso ("12/2026"). */
export function monthFromAccessKey(key: string | undefined): string | undefined {
  if (!key || key.length !== 44) return undefined
  return `${key.slice(4, 6)}/20${key.slice(2, 4)}`
}

// ---------- Foto: caixas de texto → linhas ----------

/** Um pedaço de texto achado na foto, com os 4 cantos da caixa (em pixels). */
export interface TextBox {
  text: string
  box: number[][]
}

/**
 * Junta os pedaços de texto em linhas, pela altura na foto, da esquerda para a
 * direita. O leitor devolve cada trecho separado (código, descrição, valores).
 */
export function boxesToLines(boxes: TextBox[]): string[] {
  const parts = boxes
    .filter((b) => b.text.trim())
    .map((b) => {
      const ys = b.box.map((p) => p[1])
      const top = Math.min(...ys)
      const bottom = Math.max(...ys)
      return { text: b.text.trim(), x: Math.min(...b.box.map((p) => p[0])), y: (top + bottom) / 2, h: bottom - top }
    })
    .sort((a, b) => a.y - b.y)
  const rows: { y: number; h: number; parts: typeof parts }[] = []
  for (const p of parts) {
    const row = rows.at(-1)
    if (row && Math.abs(row.y - p.y) < Math.min(row.h, p.h) * 0.5) row.parts.push(p)
    else rows.push({ y: p.y, h: p.h, parts: [p] })
  }
  return rows.map((r) =>
    r.parts
      .sort((a, b) => a.x - b.x)
      .map((p) => p.text)
      .join(' '),
  )
}

// ---------- Texto do cupom → itens ----------

const MONEY = String.raw`\d{1,5}[.,]\d{2}`
/** Fim da linha do item: "0,515 KG 6,99 3,59" ou "2UN 9,90 19,80" (quantidade e unidade às vezes somem). */
const VALUES_RE = new RegExp(
  String.raw`(?:^|\s)(?:(\d{1,4}(?:[.,]\d{1,3})?)\s*([A-Z][A-Z0-9]{0,2})\.?\s+)?(\d{1,5}[.,]\d{2,3})\s+(${MONEY})\s*$`,
  'i',
)
/** Começo da linha do item: código (EAN ou interno) e a descrição. */
const PRODUCT_RE = /^(\d{1,14})?\s*(.*)$/

/** Arruma números lidos com letras parecidas ("O,00" → "0,00", "9:90" → "9,90", "1、49" → "1,49"). */
function fixNumbers(line: string): string {
  return line
    .replace(/(?<![\d:])(\d{1,5})\s*[:;、，]\s*(\d{2})(?![\d:])/g, '$1,$2')
    .replace(/\b[Oo](?=[.,]\d)/g, '0')
    .replace(/(?<=\d[.,]?)[Oo]\b/g, '0')
}

/** Arruma letras lidas como números no meio das palavras ("PA0" → "PAO", "C0TTA6E" → "COTTAGE"). */
export function fixWords(text: string): string {
  const swap: Record<string, string> = { '0': 'O', '1': 'I', '5': 'S', '6': 'G', '8': 'B' }
  return text
    // Cada pedaço entre espaços, hífens, pontos e barras é visto separado ("0RAL-B4170").
    .split(/([\s.\/-])/)
    .map((word) => {
      const letters = (word.match(/[A-Za-zÀ-ú]/g) ?? []).length
      const digits = (word.match(/\d/g) ?? []).length
      if (letters < 2 || digits === 0 || digits > letters) return word
      // "0" encostado numa letra vira "O" ("PA0", "0RAL"); os outros só quando estão entre
      // duas letras ("C0TTA6E"). "500G", "1LT" e "T.200" ficam como estão.
      // Vários dígitos seguidos entre letras ("C01TAGE") também são letras.
      word = word.replace(/(?<=[A-Za-zÀ-ú])[01568]{2,3}(?=[A-Za-zÀ-ú])/g, (run) => [...run].map((d) => swap[d]).join(''))
      return word.replace(/[01568]/g, (d, i: number) => {
        const isLetter = (c: string | undefined) => !!c && /[A-Za-zÀ-ú]/.test(c)
        const isDigit = (c: string | undefined) => !!c && /\d/.test(c)
        const before = word[i - 1]
        const after = word[i + 1]
        if (isDigit(before) || isDigit(after)) return d
        if (isLetter(before) && isLetter(after)) return swap[d]
        if (d === '0' && (isLetter(before) || isLetter(after))) return 'O'
        return d
      })
    })
    .join('')
}

function normalizeUnit(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const u = raw.toUpperCase()
  if (/^K/.test(u)) return 'KG'
  if (/^U/.test(u)) return 'UN'
  if (/^L/.test(u)) return 'L'
  return u
}

const cleanName = (s: string) =>
  fixWords(s.replace(/\s+/g, ' ').trim())
    // "KG" no fim do nome às vezes sai "KO", "K6"...
    .replace(/\sK[O06Hh]$/, ' KG')

interface ValuesPart {
  quantity?: number
  unit?: string
  unitPrice: number
  total: number
}

const isHeader = (l: string) => /descri|c[óo]d[il1ig][gq9o]/i.test(l) && /qt|un|tota/i.test(l)
const isItemsEnd = (l: string) => /\bde\s*itens|valor\s*total|valor\s*a\s*pagar|forma\s*(de\s*)?pagamento/i.test(l)
const isFooterEnd = (l: string) => /FCP|consulte|tributos|chave de acesso/i.test(l)

/**
 * Lê o DANFE NFC-e no layout em colunas: Código, Descrição, Qtde, Un, Vl.Unit, Vl.Total.
 *
 * Com o papel curvo, os valores de um item podem sair na altura do item de cima ou
 * de baixo. Por isso os itens (código + descrição) e os valores são lidos em duas
 * filas e juntados pela ordem, e não pela linha.
 */
export function parseReceiptLines(rawLines: string[]): Receipt {
  const lines = rawLines.map((l) => fixNumbers(l.replace(/\s+/g, ' ').trim())).filter(Boolean)

  const headerIdx = lines.findIndex(isHeader)
  let start = headerIdx + 1
  if (headerIdx < 0) {
    const doc = lines.findIndex((l) => /documento auxiliar|nota fiscal/i.test(l))
    start = doc + 1
  }
  let end = lines.findIndex((l, i) => i >= start && isItemsEnd(l))
  if (end < 0) end = lines.length

  const products: { code?: string; name: string }[] = []
  const values: ValuesPart[] = []
  for (const line of lines.slice(start, end)) {
    let rest = line
    const v = line.match(VALUES_RE)
    if (v) {
      const unitPrice = parseBrNumber(v[3])!
      const total = parseBrNumber(v[4])!
      values.push({ quantity: parseBrNumber(v[1]) ?? undefined, unit: normalizeUnit(v[2]), unitPrice, total })
      rest = line.slice(0, v.index).trim()
    }
    const p = rest.match(PRODUCT_RE)!
    const name = cleanName(p[2])
    if ((name.match(/[A-Za-zÀ-ú]/g) ?? []).length >= 3) products.push({ code: p[1], name })
  }

  const warnings: string[] = []
  if (products.length !== values.length && products.length && values.length) {
    warnings.push(
      `Li ${products.length} ${products.length === 1 ? 'item' : 'itens'} e ${values.length} ${values.length === 1 ? 'preço' : 'preços'}: confira se cada preço ficou no item certo.`,
    )
  }

  const items: ReceiptItem[] = products.map((p, i) => {
    const v = values[i]
    const notes: string[] = []
    if (p.code && p.code.length >= 8 && !isValidGtin(p.code)) notes.push('o código de barras não fecha; confira os números')
    if (!v) {
      notes.push('preço não encontrado na foto')
      return { name: p.name, code: p.code, quantity: 1, unitPriceCents: 0, totalCents: 0, warning: notes.join('; ') }
    }
    let quantity = v.quantity && v.quantity > 0 ? v.quantity : undefined
    let unitPrice = v.unitPrice
    if (!quantity) quantity = Math.max(1, Math.round((v.total / unitPrice) * 1000) / 1000)
    // Vl.Total = Qtde × Vl.Unit (cortado nos centavos). Se não bater, alguma coisa foi mal lida.
    const expected = quantity * unitPrice
    if (Math.abs(expected - v.total) >= 0.02) {
      if (Number.isInteger(quantity) && Math.abs((v.total / quantity) * 100 - Math.round((v.total / quantity) * 100)) < 0.001) {
        unitPrice = v.total / quantity
      }
      notes.push('a conta quantidade × preço não bate com o total; confira')
    }
    return {
      name: p.name,
      code: p.code,
      quantity,
      unit: v.unit,
      unitPriceCents: toCents(unitPrice),
      totalCents: toCents(v.total),
      warning: notes.length ? notes.join('; ') : undefined,
    }
  })
  const missing = values.length - products.length
  if (missing > 0) warnings.push(`Sobraram ${missing} ${missing === 1 ? 'preço' : 'preços'} sem item: use "+ Adicionar item" se faltou algum.`)

  // ----- Cabeçalho e rodapé -----
  let accessKey: string | undefined
  for (const l of lines) {
    const digits = onlyDigits(l.replace(/[Oo]/g, '0'))
    const m = digits.match(/\d{44}/)
    if (m && isValidAccessKey(m[0])) {
      accessKey = m[0]
      break
    }
    // Chave com algum número mal lido: ainda serve para avisar de cupom repetido.
    if (!accessKey && digits.length === 44) accessKey = digits
  }

  // "CNPJ" às vezes sai "CHPJ"; o número tem o formato 00.000.000/0000-00.
  const headerEnd = Math.max(0, lines.findIndex((l) => /documento auxiliar|nota fiscal/i.test(l)))
  const cnpjLineIdx = lines.findIndex(
    (l, i) => /C\s*[NHM]\s*P\s*[JIL1]/i.test(l) || (i <= headerEnd && /\d{2,3}[.,]?\d{3}\s*\/\s*\d{4}/.test(l)),
  )
  const cnpjLine = cnpjLineIdx >= 0 ? lines[cnpjLineIdx] : ''
  const afterCnpj = cnpjLine.replace(/^.*?C\s*[NHM]\s*P\s*[JIL1]\s*[:.]?\s*/i, '')
  const cnpjMatch = afterCnpj.replace(/[Oo](?=[\d./-])/g, '0').match(/^[\d.\s/-]{14,24}/)
  let cnpj = onlyDigits(cnpjMatch?.[0]).slice(0, 14)
  const keyCnpj = accessKey?.slice(6, 20)
  if (!isValidCnpj(cnpj) && isValidCnpj(keyCnpj)) cnpj = keyCnpj

  // O nome vem na mesma linha do CNPJ ou na de cima (depende do mercado).
  const sameLine = cleanMarketName(afterCnpj.slice(cnpjMatch?.[0].length ?? 0).replace(/\b(IE|I\.E\.|TE)\s*:.*$/i, ''))
  const above = cnpjLineIdx > 0 ? cleanMarketName(lines[cnpjLineIdx - 1]) : ''
  const marketName = (sameLine.replace(/[^A-Za-z]/g, '').length >= 5 ? sameLine : above) || undefined

  let totalCents: number | undefined
  const footer = []
  for (let i = end; i < lines.length && !isFooterEnd(lines[i]); i++) footer.push(lines[i])
  for (const m of footer.join(' ').matchAll(new RegExp(String.raw`(?<![\d.,])(${MONEY})(?![\d.,])`, 'g'))) {
    const c = toCents(parseBrNumber(m[1])!)
    if (totalCents === undefined || c > totalCents) totalCents = c
  }
  const sum = items.reduce((s, i) => s + i.totalCents, 0)
  if (totalCents !== undefined && items.length && Math.abs(sum - totalCents) > 1) {
    warnings.push(
      `A soma dos itens (R$ ${(sum / 100).toFixed(2).replace('.', ',')}) é diferente do total do cupom (R$ ${(totalCents / 100).toFixed(2).replace('.', ',')}).`,
    )
  }

  // A data sai do texto original (a arrumação dos números mexe em "10:47").
  const rawJoined = rawLines.join('\n')
  const dateMatch = rawJoined.match(/\d{2}\/\d{2}\/\d{4}\s+\d{2}:\d{2}(?::\d{2})?/) ?? rawJoined.match(/\d{2}\/\d{2}\/\d{4}/)

  return {
    marketName,
    cnpj: cnpj.length === 14 ? cnpj : undefined,
    issuedAt: dateMatch ? parseBrDateTime(dateMatch[0]) : undefined,
    accessKey,
    totalCents,
    items,
    warnings,
  }
}

function cleanMarketName(s: string): string {
  return s
    .replace(/[^A-Za-zÀ-ú\d&.\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s*\b(LTDA|LIDA|LTOA|EIRELI|EPP|ME|S\.?A\.?)\.?\s*$/i, '')
    .trim()
}
