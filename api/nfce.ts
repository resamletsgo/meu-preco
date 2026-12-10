/**
 * Função da Vercel: baixa a página da NFC-e na SEFAZ para o app.
 *
 * O navegador não pode buscar a página da SEFAZ direto (falta CORS), então o
 * app chama /api/nfce?url=<endereço do QR code> e esta função devolve o HTML.
 * A leitura dos itens acontece no aparelho (src/lib/receipt.ts).
 *
 * Só aceita endereços de órgãos públicos (*.gov.br), para não virar um proxy
 * aberto. Nada é guardado aqui.
 */

const MAX_BYTES = 2_000_000
const TIMEOUT_MS = 25_000

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

export function isAllowedNfceUrl(raw: string): URL | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (url.username || url.password || url.port) return null
  if (!/^[a-z0-9.-]+\.gov\.br$/i.test(url.hostname)) return null
  return url
}

export async function GET(request: Request): Promise<Response> {
  const target = new URL(request.url).searchParams.get('url') ?? ''
  const url = isAllowedNfceUrl(target)
  if (!url) return json(400, { error: 'Endereço inválido. Use o endereço do QR code do cupom (site da SEFAZ).' })

  let res: Response
  try {
    res = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        // Alguns portais recusam pedidos sem cara de navegador.
        'user-agent':
          'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'pt-BR,pt;q=0.9',
      },
    })
  } catch (e) {
    const timeout = (e as Error)?.name === 'TimeoutError'
    return json(502, {
      error: timeout ? 'O site da SEFAZ demorou demais para responder.' : 'Não consegui acessar o site da SEFAZ.',
    })
  }

  const finalHost = new URL(res.url || url.href).hostname
  if (!/\.gov\.br$/i.test(finalHost)) return json(502, { error: 'A SEFAZ redirecionou para um endereço inesperado.' })
  if (!res.ok) return json(502, { error: `A SEFAZ respondeu com erro (${res.status}).` })

  const buf = await res.arrayBuffer()
  if (buf.byteLength > MAX_BYTES) return json(502, { error: 'Resposta grande demais.' })

  // Vários portais ainda usam ISO-8859-1.
  const type = res.headers.get('content-type') ?? ''
  const declared = type.match(/charset=([\w-]+)/i)?.[1]
  let text: string
  try {
    text = new TextDecoder(declared || 'utf-8', { fatal: !declared }).decode(buf)
  } catch {
    text = new TextDecoder('windows-1252').decode(buf)
  }

  return json(200, { url: res.url || url.href, contentType: type, body: text })
}

export const config = { maxDuration: 30 }
