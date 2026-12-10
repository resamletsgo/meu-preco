/**
 * Leitura de códigos de barras e QR.
 * Usa o BarcodeDetector nativo quando o navegador tem (Chrome/Android, Safari
 * recente) e cai para o ZXing (JavaScript puro) nos outros.
 */

interface DetectedBarcode {
  rawValue: string
  format: string
}
interface BarcodeDetectorLike {
  detect(source: ImageBitmapSource): Promise<DetectedBarcode[]>
}
interface BarcodeDetectorCtor {
  new (opts?: { formats: string[] }): BarcodeDetectorLike
  getSupportedFormats(): Promise<string[]>
}

const WANTED_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code']

let nativeDetector: Promise<BarcodeDetectorLike | null> | undefined

function getNativeDetector(): Promise<BarcodeDetectorLike | null> {
  nativeDetector ??= (async () => {
    const Ctor = (globalThis as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector
    if (!Ctor) return null
    try {
      const supported = await Ctor.getSupportedFormats()
      const formats = WANTED_FORMATS.filter((f) => supported.includes(f))
      if (!formats.includes('ean_13')) return null
      return new Ctor({ formats })
    } catch {
      return null
    }
  })()
  return nativeDetector
}

async function getZxingReader() {
  const [{ BrowserMultiFormatReader }, { DecodeHintType, BarcodeFormat }] = await Promise.all([
    import('@zxing/browser'),
    import('@zxing/library'),
  ])
  const hints = new Map()
  hints.set(DecodeHintType.POSSIBLE_FORMATS, [
    BarcodeFormat.EAN_13,
    BarcodeFormat.EAN_8,
    BarcodeFormat.UPC_A,
    BarcodeFormat.UPC_E,
    BarcodeFormat.CODE_128,
    BarcodeFormat.CODE_39,
    BarcodeFormat.ITF,
    BarcodeFormat.QR_CODE,
  ])
  hints.set(DecodeHintType.TRY_HARDER, true)
  return new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 150 })
}

export interface CameraScan {
  stop(): void
  /** Liga/desliga a lanterna, se o aparelho permitir. */
  setTorch?(on: boolean): Promise<void>
  engine: 'nativo' | 'zxing'
}

/**
 * Abre a câmera traseira no elemento <video> e chama `onCode` a cada código
 * lido. Lança erro se não houver permissão ou câmera.
 */
export async function startCameraScan(
  video: HTMLVideoElement,
  onCode: (code: string) => void,
): Promise<CameraScan> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Este navegador não permite usar a câmera. Use a opção de foto ou digite o código.')
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
  })
  video.srcObject = stream
  video.setAttribute('playsinline', 'true')
  video.muted = true
  await video.play().catch(() => {})

  const track = stream.getVideoTracks()[0]
  const caps = (track?.getCapabilities?.() ?? {}) as MediaTrackCapabilities & { torch?: boolean }
  const setTorch = caps.torch
    ? (on: boolean) => track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] })
    : undefined

  let stopped = false
  const stopStream = () => {
    stream.getTracks().forEach((t) => t.stop())
    video.srcObject = null
  }

  const detector = await getNativeDetector()
  if (detector) {
    const loop = async () => {
      if (stopped) return
      if (video.readyState >= 2) {
        try {
          const codes = await detector.detect(video)
          if (!stopped && codes[0]?.rawValue) onCode(codes[0].rawValue)
        } catch {
          // frame ruim; tenta no próximo
        }
      }
      if (!stopped) setTimeout(loop, 120)
    }
    loop()
    return {
      engine: 'nativo',
      setTorch,
      stop() {
        stopped = true
        stopStream()
      },
    }
  }

  const reader = await getZxingReader()
  const controls = await reader.decodeFromVideoElement(video, (result) => {
    if (!stopped && result) onCode(result.getText())
  })
  return {
    engine: 'zxing',
    setTorch,
    stop() {
      stopped = true
      controls.stop()
      stopStream()
    },
  }
}

/** Lê o código a partir de uma foto (arquivo de imagem). Retorna null se não achar. */
export async function scanImageFile(file: Blob): Promise<string | null> {
  const detector = await getNativeDetector()
  if (detector) {
    try {
      const bitmap = await createImageBitmap(file)
      const codes = await detector.detect(bitmap)
      bitmap.close()
      if (codes[0]?.rawValue) return codes[0].rawValue
    } catch {
      // tenta com o ZXing abaixo
    }
  }
  const url = URL.createObjectURL(file)
  try {
    const reader = await getZxingReader()
    const result = await reader.decodeFromImageUrl(url)
    return result.getText()
  } catch {
    return null
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** Limpa espaços e caracteres invisíveis de um código digitado ou lido. */
export function normalizeCode(raw: string): string {
  return raw.replace(/[\p{Cc}\u200b]/gu, '').trim()
}
