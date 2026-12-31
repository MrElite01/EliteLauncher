import { BrowserWindow, Notification, app } from './tauri/runtime'
import { autoUpdater, type UpdateInfo } from './tauri/autoUpdater'
import { IPC } from '@shared/constants'
import type { UpdateState } from '@shared/types/updater'
import { getMainWindow, showMainWindow } from './window'
import { logger } from './utils/logger'

const DEFAULT_CHECK_INTERVAL_HOURS = 24
const STARTUP_CHECK_DELAY_MS = 10_000

let initialized = false
let state: UpdateState = { status: 'idle' }
let manualCheck = false
let startupTimer: NodeJS.Timeout | null = null
let intervalTimer: NodeJS.Timeout | null = null

autoUpdater.autoDownload = false
autoUpdater.autoInstallOnAppQuit = true
// Версия 0.1.0-beta: разрешаем обновления на prerelease-релизы.
autoUpdater.allowPrerelease = true
autoUpdater.logger = {
  info: (message?: unknown) => logger.info(`[updater] ${String(message ?? '')}`),
  warn: (message?: unknown) => logger.warn(`[updater] ${String(message ?? '')}`),
  error: (message?: unknown) => logger.error(`[updater] ${String(message ?? '')}`),
  debug: (message?: unknown) => logger.info(`[updater] ${String(message ?? '')}`),
}

function releaseNotesText(notes: UpdateInfo['releaseNotes']): string | undefined {
  if (typeof notes === 'string') {
    const text = notes.trim()
    return text || undefined
  }
  if (Array.isArray(notes)) {
    const text = notes
      .map((item) => `${item.version ? `${item.version}: ` : ''}${item.note ?? ''}`.trim())
      .filter(Boolean)
      .join('\n')
    return text || undefined
  }
  return undefined
}

function broadcast(next: UpdateState): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(IPC.updater.state, next)
  }
}

function setState(next: Omit<UpdateState, 'manual'> & { manual?: boolean }): UpdateState {
  state = { ...next, manual: next.manual ?? manualCheck }
  broadcast(state)
  return state
}

function notifyAvailable(info: UpdateInfo): void {
  const window = getMainWindow()
  // Если окно открыто и активно, модалка в renderer уже покажет обновление.
  if (window && !window.isDestroyed() && window.isVisible() && window.isFocused()) return
  if (!Notification.isSupported()) return
  const notification = new Notification({
    title: 'Доступно обновление EliteLauncher',
    body: `Версия ${info.version}. Нажмите, чтобы открыть лаунчер.`,
  })
  notification.on('click', showMainWindow)
  notification.show()
}

function installEvents(): void {
  autoUpdater.on('checking-for-update', () => {
    setState({ status: 'checking' })
  })

  autoUpdater.on('update-available', (info) => {
    setState({
      status: 'available',
      version: info.version,
      releaseName: info.releaseName ?? undefined,
      releaseNotes: releaseNotesText(info.releaseNotes),
    })
    notifyAvailable(info)
  })

  autoUpdater.on('update-not-available', () => {
    setState({ status: 'not-available' })
  })

  autoUpdater.on('download-progress', (progress) => {
    setState({
      status: 'downloading',
      progress: Math.max(0, Math.min(100, Math.round(progress.percent))),
    })
  })

  autoUpdater.on('update-downloaded', (info) => {
    setState({
      status: 'downloaded',
      version: info.version,
      releaseName: info.releaseName ?? undefined,
      releaseNotes: releaseNotesText(info.releaseNotes),
      progress: 100,
    })
  })

  autoUpdater.on('error', (error) => {
    logger.warn('Ошибка автообновления', error)
    setState({
      status: 'error',
      error: error instanceof Error ? error.message : String(error),
    })
  })
}

function isUpdateDownloading(): boolean {
  return state.status === 'downloading' || state.status === 'downloaded'
}

/** Проверяет обновления. Возвращает актуальное состояние. */
export async function checkForUpdates(manual = false): Promise<UpdateState> {
  if (!app.isPackaged) {
    manualCheck = false
    return setState({
      status: 'disabled',
      error: 'Автообновление доступно только в установленной версии лаунчера.',
    })
  }

  // Скачиваемое или уже скачанное обновление нельзя сбрасывать новой проверкой:
  // иначе теряется подготовленная установка и прогресс загрузки.
  if (isUpdateDownloading()) {
    return state
  }

  if (state.status === 'checking') {
    // Ручная проверка во время фоновой не запускает второй запрос, но
    // помечает текущее состояние как инициированное пользователем.
    // Флаг сбросит finally той проверки, которая уже выполняется.
    if (manual) {
      manualCheck = true
      state = { ...state, manual: true }
      broadcast(state)
    }
    return state
  }

  manualCheck = manual
  setState({ status: 'checking' })
  try {
    const result = await autoUpdater.checkForUpdates()
    // Событие update-available обычно уже пришло, но на случай гонки
    // выставляем состояние по результату только если обновление реально есть.
    // Если за время проверки уже началась загрузка/подготовка — не затираем её.
    if (result?.isUpdateAvailable && result.updateInfo && !isUpdateDownloading()) {
      setState({
        status: 'available',
        version: result.updateInfo.version,
        releaseName: result.updateInfo.releaseName ?? undefined,
        releaseNotes: releaseNotesText(result.updateInfo.releaseNotes),
      })
    }
  } catch (error) {
    logger.warn('Не удалось проверить обновления', error)
    if (!isUpdateDownloading()) {
      setState({
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
      })
    }
  } finally {
    // Флаг ручной проверки не должен «протекать» в следующие фоновые события.
    manualCheck = false
  }
  return state
}

/** Скачивает обновление. */
export async function downloadUpdate(): Promise<void> {
  if (!app.isPackaged) {
    throw new Error('Автообновление доступно только в установленной версии лаунчера.')
  }
  manualCheck = false
  setState({ status: 'downloading', progress: 0, manual: state.manual === true })
  try {
    await autoUpdater.downloadUpdate()
  } catch (error) {
    logger.warn('Не удалось скачать обновление', error)
    setState({
      status: 'error',
      error: error instanceof Error ? error.message : String(error),
    })
    throw error
  }
}

/** Перезапускает приложение и устанавливает скачанное обновление. */
export function installUpdate(): void {
  if (state.status !== 'downloaded') {
    throw new Error('Обновление ещё не скачано.')
  }
  setImmediate(() => {
    autoUpdater.quitAndInstall(false, true)
  })
}

export function getUpdateState(): UpdateState {
  return state
}

/** Раз в сутки проверяет обновления в фоне. */
export function setupUpdater(): void {
  if (initialized) return
  initialized = true
  installEvents()
  refreshUpdaterSchedule()
}

/**
 * Пересобирает расписание фоновых проверок обновлений.
 * Проверка выполняется раз в сутки, настройки на это не влияют.
 */
export function refreshUpdaterSchedule(): void {
  if (!initialized) return

  if (startupTimer) {
    clearTimeout(startupTimer)
    startupTimer = null
  }
  if (intervalTimer) {
    clearInterval(intervalTimer)
    intervalTimer = null
  }

  if (!app.isPackaged) return

  startupTimer = setTimeout(() => {
    startupTimer = null
    void checkForUpdates(false)
  }, STARTUP_CHECK_DELAY_MS)

  intervalTimer = setInterval(
    () => {
      void checkForUpdates(false)
    },
    DEFAULT_CHECK_INTERVAL_HOURS * 60 * 60 * 1000,
  )
  intervalTimer.unref()
}

export function stopUpdater(): void {
  if (startupTimer) {
    clearTimeout(startupTimer)
    startupTimer = null
  }
  if (intervalTimer) {
    clearInterval(intervalTimer)
    intervalTimer = null
  }
}
