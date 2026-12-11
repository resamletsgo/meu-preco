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
  lists?: ShoppingList[]
  listItems?: ListItem[]
  purchases?: Purchase[]
}

// ---------- Listas de compras ----------

export interface ShoppingList {
  id: string
  name: string
  createdAt: number
  updatedAt: number
  /** Quando começou o Modo Compra (ausente = lista parada). */
  shoppingSince?: number
  /** Mercado da compra em andamento (escolhido ao ir às compras). */
  marketId?: string
}

/** Situação do item durante a compra. */
export type ItemStatus = 'got' | 'missing'

export interface ListItem {
  id: string
  listId: string
  /** Como a pessoa escreveu, sem a quantidade ("arroz"). */
  name: string
  qty: number
  /** "kg", "un", "pct"... (opcional). */
  unit?: string
  /** Produto salvo ligado a este item (para mostrar o último preço). */
  barcode?: string
  /** true = ligação feita pelo app (palpite pelo nome), não confirmada. */
  linkGuess?: boolean
  status?: ItemStatus
  /** Preço pago por unidade, digitado ao marcar ✓. */
  paidCents?: number
  /** Registro no histórico de preços criado com o preço pago. */
  priceId?: string
  createdAt: number
  updatedAt: number
}

export interface PurchaseItem {
  name: string
  qty: number
  unit?: string
  barcode?: string
  status?: ItemStatus
  paidCents?: number
}

/** Compra finalizada (histórico de compras). */
export interface Purchase {
  id: string
  listId: string
  listName: string
  marketId?: string
  startedAt?: number
  finishedAt: number
  items: PurchaseItem[]
  /** Soma dos preços pagos digitados. */
  totalCents: number
}
