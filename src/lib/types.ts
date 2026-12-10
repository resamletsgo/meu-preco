export interface Market {
  id: string
  name: string
  /** CNPJ (só dígitos), aprendido dos cupons fiscais. */
  cnpj?: string
  createdAt: number
}

export interface Product {
  /** Código lido (EAN, UPC, QR...). É a chave do produto. */
  barcode: string
  name?: string
  brand?: string
  /**
   * Outros códigos do mesmo produto, como o código interno que um mercado usa
   * no cupom fiscal ("<cnpj>:<código>").
   */
  aliases?: string[]
  createdAt: number
  /** Última vez que o produto foi escaneado ou teve preço registrado. */
  lastSeenAt: number
}

export interface PriceEntry {
  id: string
  barcode: string
  marketId: string
  /** Preço em centavos, para evitar erros de arredondamento. */
  priceCents: number
  createdAt: number
  /** De onde veio o preço. Ausente = digitado. */
  source?: 'cupom'
}

/** Cupom fiscal já importado (para avisar se a pessoa importar de novo). */
export interface ImportedReceipt {
  /** Chave de acesso da NFC-e (44 dígitos). */
  key: string
  marketId: string
  issuedAt?: number
  totalCents: number
  itemCount: number
  importedAt: number
}

export interface Backup {
  app: 'meu-preco'
  version: 1
  exportedAt: number
  markets: Market[]
  products: Product[]
  prices: PriceEntry[]
  receipts?: ImportedReceipt[]
}
