import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ARTIFACT, ensureIndexedDB } from './lib/env'

// App instalado: quando sai versão nova, o service worker novo assume e a
// página recarrega sozinha (senão o celular fica preso na versão antiga).
if (!ARTIFACT && 'serviceWorker' in navigator) {
  let reloaded = false
  const hadController = !!navigator.serviceWorker.controller
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return
    reloaded = true
    location.reload()
  })
  const check = () => navigator.serviceWorker.getRegistration().then((r) => r?.update()).catch(() => undefined)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void check()
  })
  setInterval(check, 30 * 60 * 1000)
}

ensureIndexedDB().finally(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
})
