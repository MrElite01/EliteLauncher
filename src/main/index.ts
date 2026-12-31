import './bootstrap'
import { BrowserWindow, app, nativeTheme } from './tauri/runtime'
import { APP_ID } from '@shared/constants'
import { isGameRunning, markQuitting } from './app-state'
import { registerIpcHandlers } from './ipc'
import { shutdownGames, isGameBusy } from './minecraft/launcher'
import { warmVersionManifest } from './minecraft/versions'
import { ensureDirectory } from './paths'
import { pauseAllResourceDownloads } from './resources/controls'
import { flushPendingDownloads } from './resources/pending'
import { applySecurityPolicy } from './security'
import { getSettings } from './store/settings'
import { createTray, destroyTray } from './tray'
import { logger } from './utils/logger'
import { setupUpdater, stopUpdater } from './updater'
import { createMainWindow, showMainWindow } from './window'
import { launchFromShortcut, parseShortcutLaunchArgs } from './instances/shortcut'
import { hostInfo, startHostBridge } from './tauri/host'

const hasSingleInstanceLock = app.requestSingleInstanceLock()
const initialShortcut = parseShortcutLaunchArgs(hostInfo.argv)

if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    showMainWindow()
    const shortcut = parseShortcutLaunchArgs(argv)
    if (shortcut) void launchFromShortcut(shortcut)
  })

  app
    .whenReady()
    .then(async () => {
      app.setAppUserModelId(APP_ID)

      const settings = getSettings()
      nativeTheme.themeSource = 'dark'

      applySecurityPolicy()
      registerIpcHandlers()

      try {
        await ensureDirectory(settings.instancesDirectory)
      } catch (error) {
        logger.error('Не удалось создать папку версий при старте', error)
      }

      const window = createMainWindow()
      createTray()
      setupUpdater()
      // Список версий нужен только в окне создания, но загружаем его заранее,
      // чтобы оно открывалось без ожидания сети.
      warmVersionManifest(settings.downloadMirror)

      // Ядро готово принимать вызовы renderer; события оболочки, пришедшие
      // во время старта (например, frontend_ready), обработаются сейчас.
      startHostBridge()

      if (initialShortcut) {
        const start = (): void => {
          void launchFromShortcut(initialShortcut)
        }
        if (window.webContents.isLoading()) {
          window.webContents.once('did-finish-load', () => {
            setTimeout(start, 1200)
          })
        } else {
          setTimeout(start, 1200)
        }
      }

      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
          createMainWindow()
        } else {
          showMainWindow()
        }
      })

      logger.info(`EliteLauncher ${app.getVersion()} запущен`, {
        tauri: hostInfo.tauriVersion,
        webview: hostInfo.webviewVersion,
        platform: process.platform,
        packaged: app.isPackaged,
      })
    })
    .catch((error) => {
      logger.error('Критическая ошибка запуска приложения', error)
      app.quit()
    })

  let shutdownInProgress = false
  let shutdownComplete = false

  app.on('before-quit', (event) => {
    markQuitting()
    stopUpdater()
    destroyTray()

    // Фоновые загрузки не должны продолжать качаться после выхода: ставим их
    // на паузу и синхронно сохраняем, чтобы при следующем запуске они
    // появились в том же списке уже приостановленными.
    try {
      pauseAllResourceDownloads()
    } catch (error) {
      logger.warn('Не удалось приостановить фоновые загрузки', error)
    }
    flushPendingDownloads()

    if (shutdownComplete) return
    if (!isGameBusy()) return

    // Даём taskkill время завершить Java, иначе процесс останется сиротой.
    event.preventDefault()
    if (shutdownInProgress) return
    shutdownInProgress = true
    void shutdownGames()
      .catch((error: unknown) => {
        logger.warn('Не удалось завершить игру при выходе из лаунчера', error)
      })
      .finally(() => {
        shutdownComplete = true
        app.quit()
      })
  })

  app.on('will-quit', () => {
    destroyTray()
  })

  // Best-effort: если main завершается не через app.quit(), всё равно
  // пытаемся убрать иконку, чтобы она не осталась «призраком» в трее.
  process.on('exit', () => {
    try {
      flushPendingDownloads()
    } catch {
      // На этапе выхода оболочка может быть уже недоступна.
    }
    try {
      destroyTray()
    } catch {
      // На этапе выхода оболочка может быть уже недоступна.
    }
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !isGameRunning()) {
      destroyTray()
      app.quit()
    }
  })
}
