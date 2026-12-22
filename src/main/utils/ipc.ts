import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { AppError, AppErrorCode, IpcResult } from '@shared/ipc'
import { logger } from './logger'

export class AppException extends Error {
  readonly code: AppErrorCode
  readonly details?: string

  constructor(code: AppErrorCode, message: string, details?: string) {
    super(message)
    this.name = 'AppException'
    this.code = code
    this.details = details
  }
}

function toAppError(error: unknown, fallbackCode: AppErrorCode): AppError {
  if (error instanceof AppException) {
    return { code: error.code, message: error.message, details: error.details }
  }

  if (error instanceof Error) {
    return {
      code: fallbackCode,
      message: 'Не удалось выполнить операцию. Подробности записаны в лог.',
      details: error.message,
    }
  }

  return {
    code: fallbackCode,
    message: 'Неизвестная ошибка. Попробуйте ещё раз.',
    details: String(error),
  }
}

/**
 * Проверяем, что вызов пришёл из нашего renderer, а не из встроенного webview
 * или сторонней страницы. Дополнительная линия защиты поверх contextIsolation.
 */
function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  const frameUrl = event.senderFrame?.url ?? ''
  const devUrl = process.env.ELECTRON_RENDERER_URL

  if (devUrl) return frameUrl.startsWith(devUrl)

  const rendererUrl = pathToFileURL(path.join(__dirname, '../renderer/index.html')).toString()
  return frameUrl === rendererUrl
}

export function registerHandler<TResult>(
  channel: string,
  handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<TResult> | TResult,
  fallbackCode: AppErrorCode = 'UNKNOWN',
): void {
  ipcMain.handle(channel, async (event, ...args): Promise<IpcResult<TResult>> => {
    if (!isTrustedSender(event)) {
      logger.warn(
        `Отклонён IPC-вызов из недоверенного источника: ${channel}`,
        event.senderFrame?.url,
      )
      return {
        ok: false,
        error: { code: 'UNKNOWN', message: 'Вызов отклонён системой безопасности.' },
      }
    }

    try {
      return { ok: true, data: await handler(event, ...args) }
    } catch (error) {
      const appError = toAppError(error, fallbackCode)
      logger.error(`IPC ${channel} завершился ошибкой`, appError.details ?? appError.message)
      return { ok: false, error: appError }
    }
  })
}
