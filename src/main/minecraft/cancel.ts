import { AsyncLocalStorage } from 'node:async_hooks'

/** Отмена подготовки к запуску не должна выглядеть как краш игры. */
export class LaunchCancelledError extends Error {
  constructor() {
    super('Запуск отменён.')
    this.name = 'LaunchCancelledError'
  }
}

export function isLaunchCancelled(error: unknown): error is LaunchCancelledError {
  return error instanceof LaunchCancelledError
}

/**
 * Контекст отмены конкретной операции. Раньше сигнал был один на процесс,
 * поэтому вторая установка обрывала первую. Теперь каждая установка/запуск
 * получает собственный AbortController, а вложенные загрузки читают сигнал
 * из AsyncLocalStorage — параллельные операции друг другу не мешают.
 */
const storage = new AsyncLocalStorage<AbortSignal>()

export interface Cancellation {
  signal: AbortSignal
  cancel: () => void
}

export function createCancellation(): Cancellation {
  const controller = new AbortController()
  return {
    signal: controller.signal,
    cancel: () => controller.abort(),
  }
}

/** Выполняет операцию в её собственном контексте отмены. */
export function runWithCancellation<T>(signal: AbortSignal, fn: () => T): T {
  return storage.run(signal, fn)
}

/** Сигнал текущей операции; undefined, если отмена не запрашивалась. */
export function cancellationSignal(): AbortSignal | undefined {
  return storage.getStore()
}
