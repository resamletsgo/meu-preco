/**
 * Lê o texto da foto do cupom no próprio aparelho, de graça, com o PaddleOCR
 * (modelos ONNX rodando no navegador). A foto não sai do celular e não fica salva.
 *
 * Na primeira vez o navegador baixa uns 25 MB (leitor + modelos); depois fica
 * guardado e funciona até sem internet.
 */
import detectionPath from 'ocr-models/ch_PP-OCRv4_det_infer.onnx?url'
import recognitionPath from 'ocr-models/ch_PP-OCRv4_rec_infer.onnx?url'
import dictionaryPath from 'ocr-models/ppocr_keys_v1.txt?url'
import wasmPath from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import { boxesToLines, parseReceiptLines, type Receipt, type TextBox } from './receipt'

type OcrEngine = { detect(image: { data: Uint8ClampedArray; width: number; height: number }): Promise<{ texts: TextBox[] }> }

let engine: Promise<OcrEngine> | null = null

function loadEngine(): Promise<OcrEngine> {
  engine ??= (async () => {
    const ort = await import('onnxruntime-web')
    ort.env.wasm.wasmPaths = { wasm: new URL(wasmPath, location.href).href }
    // Sem "cross-origin isolation" o navegador não deixa usar várias threads.
    ort.env.wasm.numThreads = 1
    const { default: Ocr } = await import('@gutenye/ocr-browser')
    return (await Ocr.create({ models: { detectionPath, recognitionPath, dictionaryPath } })) as unknown as OcrEngine
  })().catch((e) => {
    engine = null
    throw e
  })
  return engine
}

/** Foto em pixels, de pé (respeita a rotação do celular) e com no máximo 2000 px no lado maior. */
async function photoPixels(file: Blob) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  return ctx.getImageData(0, 0, canvas.width, canvas.height)
}

export async function readReceiptPhoto(file: Blob, onStatus?: (message: string) => void): Promise<Receipt> {
  onStatus?.('Preparando o leitor (na primeira vez baixa uns 25 MB)…')
  const ocr = await loadEngine()
  onStatus?.('Lendo o cupom…')
  const image = await photoPixels(file)
  const { texts } = await ocr.detect(image)
  return parseReceiptLines(boxesToLines(texts))
}
