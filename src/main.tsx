import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import { AuthGate } from './cloud/AuthGate'
import './styles.css'

const updateServiceWorker = registerSW({
  immediate: true,
  onNeedRefresh() {
    ;(window as typeof window & { __jltUpdateReady?: boolean }).__jltUpdateReady = true
    window.dispatchEvent(new CustomEvent('jlt-pwa-update-ready'))
  },
  onOfflineReady() {
    window.dispatchEvent(new CustomEvent('jlt-pwa-offline-ready'))
  },
})

window.addEventListener('jlt-pwa-apply-update', () => void updateServiceWorker(true))

if ('serviceWorker' in navigator) {
  const checkForUpdate = () => {
    if (document.visibilityState !== 'visible') return
    void navigator.serviceWorker.ready.then((registration) => registration.update()).catch(() => undefined)
  }
  window.setInterval(checkForUpdate, 60 * 60 * 1000)
  document.addEventListener('visibilitychange', checkForUpdate)
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthGate />
  </StrictMode>,
)
