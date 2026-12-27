import { app, session, shell } from 'electron'
import { URL } from 'node:url'
import { isTrustedRendererUrl } from './utils/ipc'
import { logger } from './utils/logger'

/**
 * Политика безопасности:
 * - contextIsolation + sandbox + без nodeIntegration задаются в BrowserWindow;
 * - CSP добавляется только в production (Vite dev нужен inline-preamble для HMR);
 * - сеть ходит через main, поэтому renderer не нуждается в connect-src наружу;
 * - навигация наружу и window.open уходят в системный браузер;
 * - webview отключён полностью.
 */
const PRODUCTION_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  // Иконки ресурсов приходят с CDN Modrinth и CurseForge; остальные внешние
  // картинки renderer не загружает.
  "img-src 'self' data: blob: https://cdn.modrinth.com https://cdn-raw.modrinth.com https://media.forgecdn.net https://mediafilez.forgecdn.net",
  "font-src 'self' data:",
  "connect-src 'self'",
  "media-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

export function applySecurityPolicy(): void {
  if (app.isPackaged) {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [PRODUCTION_CSP],
        },
      })
    })
  }

  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      // Новые окна запрещены полностью: внешние http(s)-ссылки открываем в браузере.
      openExternalSafely(url)
      return { action: 'deny' }
    })

    const blockUntrustedNavigation = (
      event: Electron.Event<{ url: string; isMainFrame: boolean }>,
    ): void => {
      if (isTrustedRendererUrl(event.url)) return
      event.preventDefault()
      if (event.isMainFrame) openExternalSafely(event.url)
    }

    contents.on('will-navigate', blockUntrustedNavigation)
    contents.on('will-redirect', blockUntrustedNavigation)

    contents.on('will-attach-webview', (event) => {
      event.preventDefault()
      logger.warn('Попытка подключить webview заблокирована')
    })
  })
}

function openExternalSafely(rawUrl: string): void {
  try {
    const url = new URL(rawUrl)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return
    void shell.openExternal(url.toString())
  } catch {
    logger.warn('Заблокирована попытка открыть некорректный URL', rawUrl)
  }
}
