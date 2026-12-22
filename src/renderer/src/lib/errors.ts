import { BUILD_CANCELLED_DETAIL } from '@shared/constants'
import type { AppErrorCode } from '@shared/ipc'
import type { TranslationKey } from '../i18n'
import { LauncherError } from './ipc'

const ERROR_KEYS: Record<AppErrorCode, TranslationKey> = {
  VALIDATION_FAILED: 'errors.VALIDATION_FAILED',
  SETTINGS_READ_FAILED: 'errors.SETTINGS_READ_FAILED',
  SETTINGS_WRITE_FAILED: 'errors.SETTINGS_WRITE_FAILED',
  DIALOG_FAILED: 'errors.DIALOG_FAILED',
  SHELL_FAILED: 'errors.SHELL_FAILED',
  WINDOW_FAILED: 'errors.WINDOW_FAILED',
  INSTANCES_FAILED: 'errors.INSTANCES_FAILED',
  GAME_FAILED: 'errors.GAME_FAILED',
  ACCOUNTS_FAILED: 'errors.ACCOUNTS_FAILED',
  JAVA_FAILED: 'errors.JAVA_FAILED',
  DOWNLOAD_FAILED: 'errors.DOWNLOAD_FAILED',
  UPDATE_FAILED: 'errors.UPDATE_FAILED',
  UNINSTALL_FAILED: 'errors.UNINSTALL_FAILED',
  UNKNOWN: 'errors.UNKNOWN',
}

/** Установка сборки отменена пользователем — это не ошибка для интерфейса. */
export function isBuildCancelledError(error: unknown): boolean {
  return error instanceof LauncherError && error.details === BUILD_CANCELLED_DETAIL
}

/** Возвращает переведённое сообщение; технические details остаются в консоли. */
export function describeError(error: unknown, translate: (key: TranslationKey) => string): string {
  if (error instanceof LauncherError) {
    if (error.details) console.error('[elite]', error.code, error.details)
    const fallback = translate(ERROR_KEYS[error.code])
    // Показываем конкретную причину от main-процесса, а не только общий код.
    return error.message.trim() || fallback
  }
  console.error('[elite]', error)
  return translate('errors.UNKNOWN')
}
