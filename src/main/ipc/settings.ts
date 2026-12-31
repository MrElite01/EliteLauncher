import {
  BrowserWindow,
  app,
  dialog,
  nativeTheme,
  shell,
  type OpenDialogOptions,
} from '../tauri/runtime'
import { hostInfo } from '../tauri/host'
import { IPC } from '@shared/constants'
import type { AppSettings } from '@shared/types/settings'
import { ensureDirectory } from '../paths'
import { getSettings, resetSettings, updateSettings } from '../store/settings'
import { refreshTrayMenu } from '../tray'
import { isGameBusy } from '../minecraft/launcher'
import { AppException, registerHandler } from '../utils/ipc'
import { logger } from '../utils/logger'

export function registerSettingsHandlers(): void {
  registerHandler(IPC.settings.get, () => getSettings(), 'SETTINGS_READ_FAILED')

  registerHandler(
    IPC.settings.update,
    async (_event, ...args) => {
      const patch = args[0]
      const instancesDirectory = extractInstancesDirectory(patch)
      const previous = getSettings()

      // Смена папки версий во время игры/установки увела бы записи в новый
      // каталог, оставив работающий инстанс неуправляемым.
      if (
        instancesDirectory &&
        instancesDirectory !== previous.instancesDirectory &&
        isGameBusy()
      ) {
        throw new AppException(
          'SETTINGS_WRITE_FAILED',
          'Нельзя сменить папку версий, пока игра запущена или идёт установка.',
        )
      }

      // Проверяем доступность папки до записи в конфиг, чтобы не сохранить
      // заведомо нерабочий путь и не рассинхронизировать renderer/main.
      if (instancesDirectory) {
        try {
          await ensureDirectory(instancesDirectory)
        } catch (error) {
          throw new AppException(
            'SETTINGS_WRITE_FAILED',
            `Не удалось создать папку версий: ${instancesDirectory}`,
            error instanceof Error ? error.message : String(error),
          )
        }
      }

      const next = updateSettings(patch)
      applySideEffects(next, previous)
      broadcastSettings(next)
      return next
    },
    'SETTINGS_WRITE_FAILED',
  )

  registerHandler(
    IPC.settings.reset,
    async () => {
      if (isGameBusy()) {
        throw new AppException(
          'SETTINGS_WRITE_FAILED',
          'Нельзя сбросить настройки, пока игра запущена или идёт установка.',
        )
      }
      const previous = getSettings()
      const next = resetSettings()
      applySideEffects(next, previous)
      broadcastSettings(next)
      return next
    },
    'SETTINGS_WRITE_FAILED',
  )

  registerHandler(
    IPC.settings.chooseInstancesDirectory,
    async (event) => {
      const parent = BrowserWindow.fromWebContents(event.sender)
      const options: OpenDialogOptions = {
        title: 'Выберите папку для версий',
        properties: ['openDirectory', 'createDirectory'],
        buttonLabel: 'Выбрать папку',
      }

      try {
        const result = parent
          ? await dialog.showOpenDialog(parent, options)
          : await dialog.showOpenDialog(options)
        return result.canceled ? null : (result.filePaths[0] ?? null)
      } catch (error) {
        throw new AppException(
          'DIALOG_FAILED',
          'Не удалось открыть системный диалог выбора папки.',
          error instanceof Error ? error.message : String(error),
        )
      }
    },
    'DIALOG_FAILED',
  )

  registerHandler(
    IPC.settings.chooseJavaPath,
    async (event) => {
      const parent = BrowserWindow.fromWebContents(event.sender)
      const settings = getSettings()
      const options: OpenDialogOptions = {
        title: 'Выберите java.exe',
        defaultPath: settings.javaPath || undefined,
        properties: ['openFile'],
        buttonLabel: 'Выбрать Java',
        filters: process.platform === 'win32' ? [{ name: 'Java', extensions: ['exe'] }] : undefined,
      }

      try {
        const result = parent
          ? await dialog.showOpenDialog(parent, options)
          : await dialog.showOpenDialog(options)
        return result.canceled ? null : (result.filePaths[0] ?? null)
      } catch (error) {
        throw new AppException(
          'DIALOG_FAILED',
          'Не удалось открыть диалог выбора Java.',
          error instanceof Error ? error.message : String(error),
        )
      }
    },
    'DIALOG_FAILED',
  )

  registerHandler(
    IPC.settings.openInstancesDirectory,
    async () => {
      const directory = getSettings().instancesDirectory
      await ensureDirectory(directory)
      const error = await shell.openPath(directory)
      if (error) {
        throw new AppException('SHELL_FAILED', 'Не удалось открыть папку версий.', error)
      }
    },
    'SHELL_FAILED',
  )
}

function applySideEffects(settings: AppSettings, previous: AppSettings): void {
  nativeTheme.themeSource = 'dark'

  if (app.isPackaged && settings.launchAtLogin !== previous.launchAtLogin) {
    app.setLoginItemSettings({
      openAtLogin: settings.launchAtLogin,
      path: hostInfo.exePath,
    })
  }

  if (settings.language !== previous.language) {
    refreshTrayMenu()
  }

  logger.info('Настройки применены', {
    theme: settings.theme,
    language: settings.language,
    instancesDirectory: settings.instancesDirectory,
    maxMemoryMb: settings.maxMemoryMb,
  })
}

function extractInstancesDirectory(patch: unknown): string | null {
  if (!patch || typeof patch !== 'object' || !('instancesDirectory' in patch)) return null
  const value = (patch as { instancesDirectory?: unknown }).instancesDirectory
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function broadcastSettings(settings: AppSettings): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(IPC.settings.changed, settings)
    }
  }
}
