import { app, shell } from '../tauri/runtime'
import { APP_NAME, IPC } from '@shared/constants'
import { hostInfo } from '../tauri/host'
import { ensureDirectory, getLogsDirectory } from '../paths'
import { getSettings } from '../store/settings'
import { scheduleUninstall } from '../uninstall'
import { AppException, registerHandler } from '../utils/ipc'

export function registerAppHandlers(): void {
  registerHandler(IPC.app.info, () => {
    const settings = getSettings()
    return {
      name: APP_NAME,
      version: app.getVersion(),
      tauri: hostInfo.tauriVersion,
      webview: hostInfo.webviewVersion ?? '',
      node: process.versions.node,
      platform: process.platform,
      arch: process.arch,
      isPackaged: app.isPackaged,
      instancesDirectory: settings.instancesDirectory,
      userDataPath: app.getPath('userData'),
      logsDirectory: getLogsDirectory(),
    }
  })

  registerHandler(
    IPC.app.openExternal,
    async (_event, ...args) => {
      const rawUrl = typeof args[0] === 'string' ? args[0] : ''
      let url: URL
      try {
        url = new URL(rawUrl)
      } catch {
        throw new AppException('VALIDATION_FAILED', 'Некорректная ссылка.')
      }
      if (url.protocol !== 'https:' && url.protocol !== 'http:') {
        throw new AppException('VALIDATION_FAILED', 'Разрешены только http(s)-ссылки.')
      }
      await shell.openExternal(url.toString())
    },
    'SHELL_FAILED',
  )

  registerHandler(
    IPC.app.openUserData,
    async () => {
      const directory = app.getPath('userData')
      await ensureDirectory(directory)
      const error = await shell.openPath(directory)
      if (error) {
        throw new AppException('SHELL_FAILED', 'Не удалось открыть папку лаунчера.', error)
      }
    },
    'SHELL_FAILED',
  )

  registerHandler(IPC.app.quit, () => {
    app.quit()
  })

  registerHandler(IPC.app.uninstall, () => scheduleUninstall(), 'UNINSTALL_FAILED')
}
