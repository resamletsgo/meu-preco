import { useEffect, useRef, useState } from 'react'
import { askConfirm } from './Dialog'
import { getGoogleClientId, getSyncStatus, loginWithGoogle, logout, onSyncStatus, syncNow, type SyncStatus } from '../lib/sync'
import { googleSignedOut, renderGoogleButton } from '../lib/googleSignIn'

function when(ts?: number) {
  if (!ts) return 'ainda não'
  const d = new Date(ts)
  const today = new Date().toDateString() === d.toDateString()
  return today
    ? `hoje às ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
    : d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })
}

export function GoogleLogin({ onChanged, onError }: { onChanged(): Promise<unknown>; onError?(): void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [ok, setOk] = useState('')
  const onErrorRef = useRef(onError)
  useEffect(() => {
    onErrorRef.current = onError
  })
  useEffect(() => {
    if (err) onErrorRef.current?.()
  }, [err])

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const clientId = await getGoogleClientId()
        if (!alive) return
        if (!clientId) {
          setErr('O login com Google ainda não foi configurado na Vercel: GOOGLE_CLIENT_ID precisa ser o ID do cliente, que termina em .apps.googleusercontent.com.')
          return
        }
        if (!ref.current) return
        await renderGoogleButton(ref.current, clientId, async (idToken) => {
          setBusy(true)
          setErr('')
          try {
            const claimed = await loginWithGoogle(idToken)
            if (claimed) setOk(`${claimed} registros da nuvem antiga passaram para sua conta Google.`)
            await onChanged()
          } catch (e) {
            setErr((e as Error).message)
          } finally {
            setBusy(false)
          }
        })
      } catch (e) {
        if (alive) setErr((e as Error).message)
      }
    })()
    return () => {
      alive = false
    }
  }, [onChanged])

  return (
    <>
      <div ref={ref} className="google-btn" hidden={busy} />
      {busy && <p className="muted small">Entrando…</p>}
      {err && <p className="sync-error">{err}</p>}
      {ok && <p className="ok">{ok}</p>}
    </>
  )
}

/** Cartão "Nuvem" da aba Mercados: entra com o Google e mostra a sincronização. */
export function CloudSync({ onChanged }: { onChanged(): Promise<unknown> }) {
  const [s, setS] = useState<SyncStatus>(getSyncStatus)
  useEffect(() => onSyncStatus(setS), [])

  if (!s.connected) {
    return (
      <div className="card">
        <h2>Nuvem</h2>
        <p className="muted small">
          {s.needsLogin
            ? 'A nuvem agora usa a sua conta Google no lugar da senha. Entre para continuar sincronizando; os dados que já estavam na nuvem passam para a sua conta.'
            : 'Entre com a sua conta Google para guardar os dados na nuvem, não perder nada ao trocar de celular ou limpar o navegador, e usar em mais de um aparelho.'}
        </p>
        <GoogleLogin onChanged={onChanged} />
      </div>
    )
  }

  return (
    <div className="card">
      <h2>Nuvem</h2>
      {s.email && <p className="small">Conta: {s.email}</p>}
      <p className="muted small">
        {s.running
          ? 'Sincronizando…'
          : `Última sincronização: ${when(s.lastSyncAt)}.` +
            (s.pending
              ? ` ${s.pending} ${s.pending === 1 ? 'alteração esperando' : 'alterações esperando'} para subir.`
              : ' Tudo salvo na nuvem.')}
      </p>
      {s.error && <p className="sync-error">{s.error}</p>}
      <div className="row">
        <button className="secondary" disabled={s.running} onClick={() => void syncNow()}>
          Sincronizar agora
        </button>
        <button
          className="secondary"
          onClick={async () => {
            if (await askConfirm('Sair da conta neste aparelho? Os dados continuam aqui e na nuvem.')) {
              await logout()
              googleSignedOut()
            }
          }}
        >
          Sair
        </button>
      </div>
    </div>
  )
}
