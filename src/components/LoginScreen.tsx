import { useState } from 'react'
import { GoogleLogin } from './CloudSync'
import { getSyncStatus } from '../lib/sync'

/** Tela de entrada: login com Google para usar o app com os dados na nuvem. */
export function LoginScreen({ onChanged, onSkip }: { onChanged(): Promise<unknown>; onSkip(): void }) {
  const [showSkip, setShowSkip] = useState(false)
  const needsLogin = getSyncStatus().needsLogin
  return (
    <div className="login">
      <img src={`${import.meta.env.BASE_URL}icon-192.png`} alt="" width={96} height={96} />
      <h1>Meu Preço</h1>
      <p className="muted">
        {needsLogin
          ? 'A nuvem agora usa a sua conta Google. Entre para continuar; os dados que já estavam na nuvem passam para a sua conta.'
          : 'Entre com a sua conta Google para guardar seus preços na nuvem e usar em qualquer aparelho.'}
      </p>
      <div className="card">
        <GoogleLogin onChanged={onChanged} onError={() => setShowSkip(true)} />
      </div>
      {showSkip && (
        <button className="link" onClick={onSkip}>
          Usar sem entrar (os dados ficam só neste aparelho)
        </button>
      )}
    </div>
  )
}
