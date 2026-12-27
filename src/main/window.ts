import { BrowserWindow, app, screen } from 'electron'
import path from 'node:path'
import { APP_NAME, DEFAULT_WINDOW, IPC, type AppView } from '@shared/constants'
import { isGameRunning, isQuitting, markQuitting } from './app-state'
import { getResourcesPath } from './paths'
import { getWindowState, saveWindowState } from './store/settings'
import { isTrayAvailable } from './tray'
import { logger } from './utils/logger'

let mainWindow: BrowserWindow | null = null
let saveTimer: NodeJS.Timeout | null = null
/** Страховка от вечно скрытого окна, если renderer так и не прислал ready-to-show. */
const SHOW_FALLBACK_TIMEOUT_MS = 12_000

export function getMainWindow(): BrowserWindow | null {
  return mainWindow
}

export function createMainWindow(): BrowserWindow {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow

  const state = getWindowState()
  const bounds = ensureVisible(state)

  const window = new BrowserWindow({
    ...bounds,
    minWidth: DEFAULT_WINDOW.minWidth,
    minHeight: DEFAULT_WINDOW.minHeight,
    show: false,
    frame: false,
    title: APP_NAME,
    backgroundColor: '#1a1a1a',
    icon: path.join(getResourcesPath(), 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  })

  mainWindow = window
  window.setMenu(null)

  let revealed = false
  let showFallbackTimer: NodeJS.Timeout | null = null
  const revealWindow = (reason: string): void => {
    if (revealed || window.isDestroyed()) return
    revealed = true
    if (showFallbackTimer) {
      clearTimeout(showFallbackTimer)
      showFallbackTimer = null
    }
    if (state.maximized) window.maximize()
    window.show()
    window.focus()
    if (reason !== 'ready-to-show') {
      logger.warn(`Окно показано без ready-to-show: ${reason}`)
    }
  }

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(process.env.ELECTRON_RENDERER_URL).catch((error: unknown) => {
      logger.error('Не удалось загрузить renderer по dev-URL', error)
      revealWindow('load-error')
    })
  } else {
    void window.loadFile(path.join(__dirname, '../renderer/index.html')).catch((error: unknown) => {
      logger.error('Не удалось загрузить renderer', error)
      revealWindow('load-error')
    })
  }

  window.once('ready-to-show', () => revealWindow('ready-to-show'))

  // Если renderer упал/не загрузился, ready-to-show может не прийти никогда —
  // показываем окно, чтобы пользователь не остался без интерфейса.
  showFallbackTimer = setTimeout(() => revealWindow('timeout'), SHOW_FALLBACK_TIMEOUT_MS)

  window.on('maximize', () => {
    notifyMaximized(window, true)
    scheduleWindowStateSave(window)
  })

  window.on('unmaximize', () => {
    notifyMaximized(window, false)
    scheduleWindowStateSave(window)
  })

  window.on('resize', () => scheduleWindowStateSave(window))
  window.on('move', () => scheduleWindowStateSave(window))

  /**
   * По ТЗ крестик прячет окно в трей только во время игры.
   * Без запущенной игры или без доступного трея приложение закрывается полностью.
   */
  window.on('close', (event) => {
    persistWindowState(window)
    if (isGameRunning() && !isQuitting()) {
      if (isTrayAvailable()) {
        event.preventDefault()
        window.hide()
        return
      }
      // Трея нет — прятать окно некуда, поэтому закрываемся как обычно.
      logger.warn('Трей недоступен: закрываем лаунчер вместо скрытия окна')
      markQuitting()
      app.quit()
    }
  })

  window.on('closed', () => {
    if (showFallbackTimer) {
      clearTimeout(showFallbackTimer)
      showFallbackTimer = null
    }
    mainWindow = null
  })

  window.webContents.on('did-fail-load', (_event, code, description, validatedUrl, isMainFrame) => {
    if (!isMainFrame || code === -3) return
    logger.error(`Не удалось загрузить renderer: ${code} ${description}`, validatedUrl)
    revealWindow(`did-fail-load ${code}`)
  })

  window.webContents.on('render-process-gone', (_event, details) => {
    logger.error('Процесс renderer завершился аварийно', details)
    revealWindow(`render-process-gone ${details.reason}`)
  })

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

  return window
}

export function showMainWindow(): void {
  const window = mainWindow
  if (!window || window.isDestroyed()) {
    createMainWindow()
    return
  }
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

export function toggleMainWindow(): void {
  const window = mainWindow
  if (!window || window.isDestroyed()) {
    createMainWindow()
    return
  }
  if (window.isVisible() && window.isFocused()) {
    window.hide()
  } else {
    showMainWindow()
  }
}

export function sendNavigate(view: AppView): void {
  const window = mainWindow
  if (!window || window.isDestroyed()) return
  window.webContents.send(IPC.ui.navigate, view)
}

export function sendLaunchSelected(): void {
  const window = mainWindow
  if (!window || window.isDestroyed()) return
  window.webContents.send(IPC.ui.launchSelected)
}

function notifyMaximized(window: BrowserWindow, maximized: boolean): void {
  if (window.isDestroyed()) return
  window.webContents.send(IPC.window.maximizedChanged, maximized)
}

function scheduleWindowStateSave(window: BrowserWindow): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => persistWindowState(window), 400)
}

function persistWindowState(window: BrowserWindow): void {
  if (window.isDestroyed() || window.isMinimized()) return
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  const bounds = window.getNormalBounds()
  saveWindowState({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    maximized: window.isMaximized(),
  })
}

/** Если сохранённое окно оказалось за пределами всех мониторов — сбрасываем позицию. */
function ensureVisible(state: { x?: number; y?: number; width: number; height: number }): {
  x?: number
  y?: number
  width: number
  height: number
} {
  const fallback = { width: state.width, height: state.height }
  if (state.x === undefined || state.y === undefined) return fallback

  const isVisible = screen.getAllDisplays().some((display) => {
    const area = display.workArea
    return (
      state.x! < area.x + area.width &&
      state.x! + state.width > area.x &&
      state.y! < area.y + area.height &&
      state.y! + state.height > area.y
    )
  })

  return isVisible ? { x: state.x, y: state.y, width: state.width, height: state.height } : fallback
}
