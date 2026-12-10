/**
 * Botão "Fazer login com o Google" (Google Identity Services).
 * Carrega o script do Google só quando o cartão Nuvem aparece.
 */

interface GoogleId {
  initialize(opts: { client_id: string; callback: (r: { credential: string }) => void; ux_mode?: string }): void
  renderButton(el: HTMLElement, opts: Record<string, unknown>): void
  disableAutoSelect(): void
}

declare global {
  interface Window {
    google?: { accounts: { id: GoogleId } }
  }
}

let loading: Promise<GoogleId> | undefined

function loadScript(): Promise<GoogleId> {
  loading ??= new Promise<GoogleId>((resolve, reject) => {
    if (window.google?.accounts?.id) return resolve(window.google.accounts.id)
    const s = document.createElement('script')
    s.src = 'https://accounts.google.com/gsi/client'
    s.async = true
    s.onload = () => (window.google?.accounts?.id ? resolve(window.google.accounts.id) : reject(new Error('Google')))
    s.onerror = () => {
      loading = undefined
      reject(new Error('Não consegui carregar o login do Google. Confira a internet.'))
    }
    document.head.appendChild(s)
  })
  return loading
}

/** Desenha o botão do Google em `el`; `onToken` recebe o ID token após o login. */
export async function renderGoogleButton(el: HTMLElement, clientId: string, onToken: (idToken: string) => void) {
  const id = await loadScript()
  id.initialize({ client_id: clientId, callback: (r) => onToken(r.credential) })
  id.renderButton(el, { theme: 'outline', size: 'large', text: 'signin_with', shape: 'pill', locale: 'pt-BR' })
}

export function googleSignedOut() {
  window.google?.accounts?.id.disableAutoSelect()
}
