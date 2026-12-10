import { parseReceiptText, parseSefazDocument, type Receipt } from './receipt'

/**
 * Busca a nota na SEFAZ pelo endereço do QR code, através da função /api/nfce
 * (a SEFAZ não deixa o navegador buscar direto).
 */
export async function fetchReceiptFromQr(qrUrl: string, signal?: AbortSignal): Promise<Receipt> {
  let res: Response
  try {
    res = await fetch(`/api/nfce?url=${encodeURIComponent(qrUrl.trim())}`, { signal })
  } catch {
    throw new Error('Sem conexão com a internet. Para ler o cupom pelo QR code é preciso estar online.')
  }
  const data = (await res.json().catch(() => null)) as { body?: string; url?: string; error?: string } | null
  if (!res.ok || !data?.body) {
    throw new Error(data?.error || 'Não consegui buscar a nota na SEFAZ agora.')
  }
  const receipt = parseSefazDocument(data.body, qrUrl)
  if (!receipt.items.length) {
    throw new Error(
      'A SEFAZ respondeu, mas não encontrei os itens na página. Pode ser que a nota ainda não esteja disponível (tente de novo em alguns minutos) ou que o site do seu estado use outro formato.',
    )
  }
  return receipt
}

/** Diminui fotos muito grandes: o OCR fica bem mais rápido e quase não perde qualidade. */
async function prepareImage(file: Blob): Promise<Blob> {
  try {
    const bitmap = await createImageBitmap(file)
    const maxSide = 2400
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    const ctx = canvas.getContext('2d')!
    ctx.filter = 'grayscale(1) contrast(1.4)'
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    return await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b ?? file), 'image/png'))
  } catch {
    return file
  }
}

/**
 * Lê o texto da foto do cupom no próprio aparelho (Tesseract.js). Na primeira
 * vez baixa uns 15 MB (programa + dicionário em português).
 */
export async function readReceiptByOcr(file: Blob, onProgress?: (pct: number, status: string) => void): Promise<Receipt> {
  const { createWorker } = await import('tesseract.js')
  onProgress?.(0, 'Preparando a leitura…')
  const worker = await createWorker('por', 1, {
    logger: (m: { status: string; progress: number }) => {
      if (m.status === 'recognizing text') onProgress?.(m.progress, 'Lendo o texto da foto…')
      else onProgress?.(0, 'Baixando o leitor de texto (só na primeira vez)…')
    },
  })
  try {
    const image = await prepareImage(file)
    const { data } = await worker.recognize(image)
    return parseReceiptText(data.text)
  } finally {
    await worker.terminate()
  }
}
