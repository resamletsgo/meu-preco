/**
 * Serviços online opcionais.
 *
 * 1) Nome do produto: busca no Open Food Facts (base aberta e gratuita) para
 *    preencher o nome automaticamente na primeira leitura. Se falhar ou
 *    estiver offline, o app segue funcionando e a pessoa digita o nome.
 *
 * 2) Preços online (para depois): implemente `OnlinePriceProvider` e
 *    adicione à lista `onlinePriceProviders`. A tela do produto já mostra uma
 *    seção "Preços online" quando houver algum provedor cadastrado.
 *    Ideias: Menor Preço (Nota Paraná), Preço da Hora (Bahia), dados de NFC-e.
 */

export interface ProductInfo {
  name?: string
  brand?: string
}

export async function lookupProductInfo(barcode: string, signal?: AbortSignal): Promise<ProductInfo | null> {
  if (!/^\d{8,14}$/.test(barcode)) return null
  try {
    const res = await fetch(
      `https://world.openfoodfacts.org/api/v2/product/${barcode}.json?fields=product_name,product_name_pt,brands`,
      { signal },
    )
    if (!res.ok) return null
    const json = (await res.json()) as {
      status?: number
      product?: { product_name?: string; product_name_pt?: string; brands?: string }
    }
    if (json.status !== 1 || !json.product) return null
    const name = (json.product.product_name_pt || json.product.product_name || '').trim()
    const brand = (json.product.brands || '').split(',')[0]?.trim()
    if (!name && !brand) return null
    return { name: name || undefined, brand: brand || undefined }
  } catch {
    return null
  }
}

export interface OnlinePrice {
  source: string
  storeName: string
  priceCents: number
  /** Data da coleta/venda, em ms. */
  observedAt?: number
  url?: string
}

export interface OnlinePriceProvider {
  id: string
  name: string
  search(barcode: string, signal?: AbortSignal): Promise<OnlinePrice[]>
}

/** Cadastre aqui os provedores de preço online. Vazio no MVP. */
export const onlinePriceProviders: OnlinePriceProvider[] = []

export async function searchOnlinePrices(barcode: string, signal?: AbortSignal): Promise<OnlinePrice[]> {
  const results = await Promise.allSettled(onlinePriceProviders.map((p) => p.search(barcode, signal)))
  return results
    .flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
    .sort((a, b) => a.priceCents - b.priceCents)
}
