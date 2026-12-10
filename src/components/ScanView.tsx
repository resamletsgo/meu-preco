import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ARTIFACT } from '../lib/env'
import { normalizeCode, scanImageFile, startCameraScan, type CameraScan } from '../lib/scanner'

interface Props {
  onCode(code: string): void
  onReceipt?(): void
}

// Ao voltar para a câmera, ignora por alguns segundos o mesmo código que
// acabou de ser lido (a câmera provavelmente ainda está apontada para ele).
let lastCameraCode = ''
const SAME_CODE_COOLDOWN_MS = 3000

export function ScanView({ onCode, onReceipt }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const scanRef = useRef<CameraScan | null>(null)
  const doneRef = useRef(false)
  const [status, setStatus] = useState<'starting' | 'running' | 'error'>('starting')
  const [error, setError] = useState('')
  const [torch, setTorch] = useState(false)
  const [canTorch, setCanTorch] = useState(false)
  const [manual, setManual] = useState('')
  const [photoMsg, setPhotoMsg] = useState('')
  const [cameraOn, setCameraOn] = useState(!ARTIFACT)

  const mountedAtRef = useRef(0)

  const handleCode = (raw: string, fromCamera = false) => {
    const code = normalizeCode(raw)
    if (!code || doneRef.current) return
    if (fromCamera) {
      if (code === lastCameraCode && Date.now() - mountedAtRef.current < SAME_CODE_COOLDOWN_MS) return
      lastCameraCode = code
    }
    doneRef.current = true
    scanRef.current?.stop()
    onCode(code)
  }
  const handleCodeRef = useRef(handleCode)
  useLayoutEffect(() => {
    handleCodeRef.current = handleCode
  })

  useEffect(() => {
    if (!cameraOn) return
    let cancelled = false
    doneRef.current = false
    mountedAtRef.current = Date.now()
    startCameraScan(videoRef.current!, (c) => handleCodeRef.current(c, true))
      .then((scan) => {
        if (cancelled) scan.stop()
        else {
          scanRef.current = scan
          setCanTorch(!!scan.setTorch)
          setStatus('running')
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return
        const name = (e as { name?: string })?.name
        setError(
          name === 'NotAllowedError'
            ? 'Sem permissão para usar a câmera. Libere nas configurações do navegador ou use a foto.'
            : name === 'NotFoundError'
              ? 'Nenhuma câmera encontrada neste aparelho.'
              : (e as Error)?.message || 'Não foi possível abrir a câmera.',
        )
        setStatus('error')
      })
    return () => {
      cancelled = true
      scanRef.current?.stop()
      scanRef.current = null
      setStatus('starting')
      setTorch(false)
    }
  }, [cameraOn])

  const onPhoto = async (file: File | undefined) => {
    if (!file) return
    setPhotoMsg('Lendo a foto…')
    const code = await scanImageFile(file)
    if (code) {
      setPhotoMsg('')
      handleCode(code)
    } else {
      setPhotoMsg('Não encontrei um código na foto. Tente chegar mais perto e com boa luz.')
    }
  }

  return (
    <section className="scan">
      {!ARTIFACT && (
        <>
      <div className="viewfinder">
        <video ref={videoRef} playsInline muted />
        {!cameraOn ? (
          <p className="overlay">Câmera desligada</p>
        ) : status === 'running' ? (
          <div className="aim" aria-hidden="true" />
        ) : status === 'starting' ? (
          <p className="overlay">Abrindo a câmera…</p>
        ) : (
          <p className="overlay error">{error}</p>
        )}
      </div>

      <div className="row">
        <button className="secondary" onClick={() => setCameraOn((v) => !v)}>
          {cameraOn ? 'Desligar câmera' : 'Ligar câmera'}
        </button>
        {canTorch && cameraOn && status === 'running' && (
          <button
            className="secondary"
            onClick={async () => {
              await scanRef.current?.setTorch?.(!torch).catch(() => {})
              setTorch(!torch)
            }}
          >
            {torch ? 'Apagar lanterna' : 'Lanterna'}
          </button>
        )}
      </div>

        </>
      )}

      <p className="hint">
        {ARTIFACT ? 'Tire uma foto do código de barras ou QR do produto.' : 'Aponte para o código de barras ou QR do produto.'}
      </p>

      <label className={ARTIFACT ? 'button-like primary' : 'button-like'}>
        📷 Ler de uma foto
        <input
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={(e) => {
            onPhoto(e.target.files?.[0])
            e.target.value = ''
          }}
        />
      </label>
      {photoMsg && <p className="hint">{photoMsg}</p>}

      <form
        className="manual"
        onSubmit={(e) => {
          e.preventDefault()
          if (manual.trim()) handleCode(manual)
        }}
      >
        <input
          inputMode="numeric"
          placeholder="Ou digite o código"
          value={manual}
          onChange={(e) => setManual(e.target.value)}
        />
        <button type="submit">Buscar</button>
      </form>

      {onReceipt && (
        <button className="secondary" onClick={onReceipt}>
          🧾 Fez compras? Importe tudo pelo cupom fiscal
        </button>
      )}
    </section>
  )
}
