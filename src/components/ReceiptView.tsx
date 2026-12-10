import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ARTIFACT } from '../lib/env'
import { looksLikeNfceUrl, type Receipt } from '../lib/receipt'
import { fetchReceiptFromQr, readReceiptByOcr } from '../lib/receiptSources'
import { normalizeCode, scanImageFile, startCameraScan, type CameraScan } from '../lib/scanner'
import type { Market } from '../lib/types'
import { ReceiptReview } from './ReceiptReview'

interface Props {
  markets: Market[]
  currentMarketId?: string
  onCreateMarket(name: string): Promise<Market>
  onMarketsChanged(): Promise<unknown>
  onOpenProduct(barcode: string): void
}

type Step =
  | { kind: 'capture'; message?: string; error?: string; photo?: Blob }
  | { kind: 'loading'; message: string; progress?: number }
  | { kind: 'review'; receipt: Receipt }

export function ReceiptView(props: Props) {
  const [step, setStep] = useState<Step>({ kind: 'capture' })
  const [pasted, setPasted] = useState('')
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => () => abortRef.current?.abort(), [])

  const loadFromQr = async (url: string) => {
    abortRef.current?.abort()
    const ctrl = new AbortController()
    abortRef.current = ctrl
    setStep({ kind: 'loading', message: 'Buscando a nota no site da SEFAZ…' })
    try {
      const receipt = await fetchReceiptFromQr(url, ctrl.signal)
      if (!ctrl.signal.aborted) setStep({ kind: 'review', receipt })
    } catch (e) {
      if (!ctrl.signal.aborted) setStep({ kind: 'capture', error: (e as Error).message })
    }
  }

  const runOcr = async (photo: Blob) => {
    setStep({ kind: 'loading', message: 'Preparando a leitura…', progress: 0 })
    try {
      const receipt = await readReceiptByOcr(photo, (progress, message) =>
        setStep({ kind: 'loading', message, progress }),
      )
      if (!receipt.items.length) {
        setStep({
          kind: 'capture',
          error:
            'Não consegui entender os itens na foto. Tente uma foto bem reta, com boa luz e o cupom inteiro, ou leia o QR code.',
        })
        return
      }
      setStep({ kind: 'review', receipt })
    } catch {
      setStep({ kind: 'capture', error: 'Não foi possível ler o texto da foto. Verifique a internet na primeira vez.' })
    }
  }

  const onPhoto = async (file: File | undefined) => {
    if (!file) return
    setStep({ kind: 'loading', message: 'Procurando o QR code na foto…' })
    const code = await scanImageFile(file)
    if (code && looksLikeNfceUrl(normalizeCode(code))) {
      loadFromQr(normalizeCode(code))
      return
    }
    setStep({
      kind: 'capture',
      photo: file,
      message: code
        ? 'O código da foto não é o QR code de um cupom fiscal.'
        : 'Não encontrei o QR code do cupom na foto.',
    })
  }

  if (step.kind === 'review') {
    return (
      <ReceiptReview
        receipt={step.receipt}
        {...props}
        onRestart={() => setStep({ kind: 'capture' })}
      />
    )
  }

  if (step.kind === 'loading') {
    return (
      <section className="receipt">
        <div className="card center">
          <p>{step.message}</p>
          {step.progress != null && step.progress > 0 && (
            <progress max={1} value={step.progress} style={{ width: '100%' }} />
          )}
          <button
            className="secondary"
            onClick={() => {
              abortRef.current?.abort()
              setStep({ kind: 'capture' })
            }}
          >
            Cancelar
          </button>
        </div>
      </section>
    )
  }

  return (
    <section className="receipt scan">
      <p className="hint">
        Leia o <strong>QR code</strong> do cupom fiscal (NFC-e) e o app traz todos os itens, o mercado e os preços.
      </p>

      {ARTIFACT ? (
        <p className="notice">
          Nesta versão de teste o QR code não consegue buscar a nota (precisa do app publicado). A leitura do texto da
          foto funciona.
        </p>
      ) : (
        <QrCamera onCode={loadFromQr} />
      )}

      {step.error && <p className="verdict worse">{step.error}</p>}
      {step.message && <p className="hint">{step.message}</p>}
      {step.photo && (
        <button onClick={() => runOcr(step.photo!)}>Ler o texto da foto (mais lento, confira os itens)</button>
      )}

      <label className={ARTIFACT ? 'button-like primary' : 'button-like'}>
        🧾 Tirar foto do cupom
        <input
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (ARTIFACT && f) runOcr(f)
            else onPhoto(f)
          }}
        />
      </label>

      {!ARTIFACT && (
        <form
          className="manual"
          onSubmit={(e) => {
            e.preventDefault()
            const v = pasted.trim()
            if (looksLikeNfceUrl(v)) loadFromQr(v)
            else setStep({ kind: 'capture', error: 'Cole o endereço completo do QR code (começa com http).' })
          }}
        >
          <input
            placeholder="Ou cole o link do QR code"
            value={pasted}
            onChange={(e) => setPasted(e.target.value)}
            inputMode="url"
          />
          <button type="submit">Buscar</button>
        </form>
      )}

      <p className="muted small">
        Dica: o QR code fica no fim do cupom. Depois de ler, você confere e corrige os itens antes de salvar.
      </p>
    </section>
  )
}

/** Câmera ao vivo que só aceita QR code de NFC-e. */
function QrCamera({ onCode }: { onCode(url: string): void }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [on, setOn] = useState(true)
  const [status, setStatus] = useState<'starting' | 'running' | 'error'>('starting')
  const [error, setError] = useState('')
  const [wrongCode, setWrongCode] = useState(false)
  const onCodeRef = useRef(onCode)
  useLayoutEffect(() => {
    onCodeRef.current = onCode
  })

  useEffect(() => {
    if (!on) return
    let cancelled = false
    let scan: CameraScan | null = null
    let done = false
    startCameraScan(videoRef.current!, (raw) => {
      const code = normalizeCode(raw)
      if (done) return
      if (!looksLikeNfceUrl(code)) {
        setWrongCode(true)
        return
      }
      done = true
      navigator.vibrate?.(80)
      scan?.stop()
      onCodeRef.current(code)
    })
      .then((s) => {
        if (cancelled) s.stop()
        else {
          scan = s
          setStatus('running')
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setError(
          (e as { name?: string })?.name === 'NotAllowedError'
            ? 'Sem permissão para usar a câmera. Use a foto do cupom.'
            : 'Não foi possível abrir a câmera. Use a foto do cupom.',
        )
        setStatus('error')
      })
    return () => {
      cancelled = true
      scan?.stop()
      setStatus('starting')
    }
  }, [on])

  return (
    <>
      <div className="viewfinder">
        <video ref={videoRef} playsInline muted />
        {!on ? (
          <p className="overlay">Câmera desligada</p>
        ) : status === 'running' ? (
          <div className="aim qr" aria-hidden="true" />
        ) : status === 'starting' ? (
          <p className="overlay">Abrindo a câmera…</p>
        ) : (
          <p className="overlay error">{error}</p>
        )}
      </div>
      {wrongCode && on && <p className="hint">Esse não é o QR code do cupom. Aponte para o QR no fim da nota.</p>}
      <button className="secondary" onClick={() => setOn((v) => !v)}>
        {on ? 'Desligar câmera' : 'Ligar câmera'}
      </button>
    </>
  )
}
