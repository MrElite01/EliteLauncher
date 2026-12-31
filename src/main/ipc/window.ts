import { BrowserWindow, type IpcMainInvokeEvent } from '../tauri/runtime'
import { IPC } from '@shared/constants'
import { getSettings } from '../store/settings'
import { isTrayAvailable } from '../tray'
import { AppException, registerHandler } from '../utils/ipc'

function getWindow(event: IpcMainInvokeEvent): BrowserWindow {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window || window.isDestroyed()) {
    throw new AppException('WINDOW_FAILED', 'Окно приложения недоступно.')
  }
  return window
}

export function registerWindowHandlers(): void {
  registerHandler(
    IPC.window.minimize,
    (event) => {
      const window = getWindow(event)
      // Если включено «Сворачивать в трей» и трей действительно создан,
      // кнопка сворачивания прячет окно, а не оставляет его на панели задач.
      if (getSettings().minimizeToTray && isTrayAvailable()) {
        window.hide()
        return
      }
      window.minimize()
    },
    'WINDOW_FAILED',
  )

  registerHandler(
    IPC.window.toggleMaximize,
    (event) => {
      const window = getWindow(event)
      if (window.isMaximized()) {
        window.unmaximize()
      } else {
        window.maximize()
      }
      return window.isMaximized()
    },
    'WINDOW_FAILED',
  )

  registerHandler(
    IPC.window.close,
    (event) => {
      getWindow(event).close()
    },
    'WINDOW_FAILED',
  )

  registerHandler(
    IPC.window.isMaximized,
    (event) => getWindow(event).isMaximized(),
    'WINDOW_FAILED',
  )
}
