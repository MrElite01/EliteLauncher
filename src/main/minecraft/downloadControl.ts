/** Скачивание отменено пользователем из списка фоновых загрузок. */
export class DownloadCancelledError extends Error {
  constructor() {
    super('Скачивание отменено.')
    this.name = 'DownloadCancelledError'
  }
}

export function isDownloadCancelled(error: unknown): error is DownloadCancelledError {
  return error instanceof DownloadCancelledError
}

/**
 * Управление одной фоновой загрузкой: пауза и отмена. downloadFile проверяет
 * состояние между чанками, поэтому пауза не обрывает соединение и позволяет
 * продолжить с того же места.
 */
export interface DownloadControl {
  readonly cancelled: boolean
  readonly paused: boolean
  /** Ждёт снятия паузы; отклоняется при отмене или прерывании сигнала. */
  wait: (signal?: AbortSignal) => Promise<void>
  /** Вызывает слушатель при отмене — чтобы прервать текущее HTTP-соединение. */
  onCancel: (listener: () => void) => () => void
}
