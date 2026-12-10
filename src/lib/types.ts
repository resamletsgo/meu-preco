export interface Market {
  id: string
  name: string
  createdAt: number
}

export interface Product {
  /** Código lido (EAN, UPC, QR...). É a chave do produto. */
  barcode: string
  name?: string
  brand?: string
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
}

export interface Backup {
  app: 'meu-preco'
  version: 1
  exportedAt: number
  markets: Market[]
  products: Product[]
  prices: PriceEntry[]
}
