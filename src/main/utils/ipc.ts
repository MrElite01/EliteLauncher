import { ipcMain, type IpcMainInvokeEvent, type WebFrameMain } from 'electron'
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
 * Проверяем, что URL принадлежит нашему renderer:
 * - в dev-режиме сравниваем точный origin ELECTRON_RENDERER_URL (а не префикс
 *   строки, иначе `http://localhost:5173@evil.com` обошёл бы проверку);
 * - в собранной версии — точный file-URL собранного index.html.
 */
export function isTrustedRendererUrl(rawUrl: string): boolean {
  if (!rawUrl) return false

  try {
    const target = new URL(rawUrl)
    const devUrl = process.env.ELECTRON_RENDERER_URL

    if (devUrl) {
      const allowed = new URL(devUrl)
      if (allowed.protocol !== 'http:' && allowed.protocol !== 'https:') return false
      return target.protocol === allowed.protocol && target.origin === allowed.origin
    }

    if (target.protocol !== 'file:') return false
    const allowed = new URL(
      pathToFileURL(path.join(__dirname, '../renderer/index.html')).toString(),
    )
    return (
      target.host === allowed.host &&
      target.pathname === allowed.pathname &&
      target.search === allowed.search
    )
  } catch {
    return false
  }
}

function isMainFrame(frame: WebFrameMain, sender: IpcMainInvokeEvent['sender']): boolean {
  if (frame.parent !== null) return false
  const main = sender.mainFrame
  if (!main) return false
  if (frame === main) return true
  return frame.processId === main.processId && frame.routingId === main.routingId
}

/**
 * Проверяем, что вызов пришёл из нашего renderer (главного фрейма), а не из
 * встроенного iframe/webview или сторонней страницы. Дополнительная линия
 * защиты поверх contextIsolation.
 */
function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame
  if (!frame) return false
  if (!isMainFrame(frame, event.sender)) return false
  return isTrustedRendererUrl(frame.url)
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
