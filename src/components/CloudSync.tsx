import { useEffect, useState } from 'react'
import { askConfirm } from './Dialog'
import { connect, disconnect, getSyncStatus, onSyncStatus, syncNow, type SyncStatus } from '../lib/sync'

function when(ts?: number) {
  if (!ts) return 'ainda não'
  const d = new Date(ts)
  const today = new Date().toDateString() === d.toDateString()
  return today
    ? `hoje às ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
    : d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })
}

/** Cartão "Nuvem" da aba Mercados: liga o aparelho ao banco na nuvem. */
export function CloudSync({ onChanged }: { onChanged(): Promise<unknown> }) {
  const [s, setS] = useState<SyncStatus>(getSyncStatus)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => onSyncStatus(setS), [])

  if (!s.connected) {
    return (
      <form
        className="card"
        onSubmit={async (e) => {
          e.preventDefault()
          if (password.length < 6) {
            setErr('Use pelo menos 6 caracteres.')
            return
          }
          setBusy(true)
          setErr('')
          try {
            await connect(password)
            setPassword('')
            await onChanged()
          } catch (e) {
            setErr((e as Error).message)
          } finally {
            setBusy(false)
          }
        }}
      >
        <h2>Nuvem</h2>
        <p className="muted small">
          Guarde os dados num banco na nuvem para não perder nada ao trocar de celular ou limpar o navegador, e para
          usar em mais de um aparelho. Na primeira vez, a senha que você escolher vira a senha do banco; nos outros
          aparelhos, use a mesma.
        </p>
        <div className="row">
          <input
            type="password"
            autoComplete="current-password"
            placeholder="Senha da nuvem"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <button type="submit" disabled={busy}>
            {busy ? 'Conectando…' : 'Conectar'}
          </button>
        </div>
        {err && <p className="sync-error">{err}</p>}
      </form>
    )
  }

  return (
    <div className="card">
      <h2>Nuvem</h2>
      <p className="muted small">
        {s.running
          ? 'Sincronizando…'
          : `Última sincronização: ${when(s.lastSyncAt)}.` +
            (s.pending ? ` ${s.pending} ${s.pending === 1 ? 'alteração esperando' : 'alterações esperando'} para subir.` : ' Tudo salvo na nuvem.')}
      </p>
      {s.error && <p className="sync-error">{s.error}</p>}
      <div className="row">
        <button className="secondary" disabled={s.running} onClick={() => void syncNow()}>
          Sincronizar agora
        </button>
        <button
          className="secondary"
          onClick={async () => {
            if (await askConfirm('Desconectar este aparelho da nuvem? Os dados continuam aqui e na nuvem.')) {
              await disconnect()
            }
          }}
        >
          Desconectar
        </button>
      </div>
    </div>
  )
}
