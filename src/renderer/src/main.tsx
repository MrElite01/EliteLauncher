import '@fontsource-variable/inter'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { signalFrontendReady } from './lib/bridge'
import { ErrorBoundary } from './components/layout/ErrorBoundary'
import './index.css'

const rootElement = document.getElementById('root')
if (!rootElement) throw new Error('Root element #root not found')

createRoot(rootElement).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)

// The main window is created hidden; reveal it once the first frame is painted.
// requestAnimationFrame can be throttled while hidden, so a timer backs it up.
const fallbackTimer = window.setTimeout(signalFrontendReady, 300)
requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    window.clearTimeout(fallbackTimer)
    signalFrontendReady()
  })
})
