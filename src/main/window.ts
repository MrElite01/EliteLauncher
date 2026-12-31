import { BrowserWindow, app } from './tauri/runtime'
import { APP_NAME, DEFAULT_WINDOW, IPC, type AppView } from '@shared/constants'
import { isGameRunning, isQuitting, markQuitting } from './app-state'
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
  const bounds = { width: state.width, height: state.height, x: state.x, y: state.y }

  // Само окно, его геометрию и безопасность создаёт нативная оболочка (Rust)
  // до запуска ядра; здесь только подписываемся на его события.
  const window = new BrowserWindow({
    ...bounds,
    minWidth: DEFAULT_WINDOW.minWidth,
    minHeight: DEFAULT_WINDOW.minHeight,
    show: false,
    frame: false,
    title: APP_NAME,
    backgroundColor: '#1a1a1a',
    autoHideMenuBar: true,
  })

  mainWindow = window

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

  window.once('ready-to-show', () => revealWindow('ready-to-show'))

  // Если renderer не загрузился и ready-to-show не пришёл — показываем окно
  // принудительно, чтобы пользователь не остался без интерфейса.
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
