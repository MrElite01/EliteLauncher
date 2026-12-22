import { BUILD_CANCELLED_DETAIL } from '@shared/constants'
import type { DownloadControl } from '../minecraft/downloadControl'
import { AppException } from '../utils/ipc'

/** Установка сборки отменена пользователем из окна прогресса или фоновых загрузок. */
export class BuildCancelledError extends AppException {
  constructor() {
    super('DOWNLOAD_FAILED', 'Установка сборки отменена.', BUILD_CANCELLED_DETAIL)
    this.name = 'BuildCancelledError'
  }
}

export function isBuildCancelled(error: unknown): error is BuildCancelledError {
  return error instanceof BuildCancelledError
}

type BuildDownloadState = 'active' | 'paused' | 'cancelled'

/**
 * Управление одной установкой сборки: пауза и отмена. Тот же контракт, что и
 * у загрузки ресурса, поэтому downloadFile и циклы копирования умеют
 * останавливаться на паузе и прерываться без ожидания следующего файла.
 */
export class BuildDownloadControl implements DownloadControl {
  private state: BuildDownloadState = 'active'
  private readonly resumeWaiters = new Set<() => void>()
  private readonly cancelListeners = new Set<() => void>()

  get cancelled(): boolean {
    return this.state === 'cancelled'
  }

  get paused(): boolean {
    return this.state === 'paused'
  }

  pause(): boolean {
    if (this.state !== 'active') return false
    this.state = 'paused'
    return true
  }

  resume(): boolean {
    if (this.state !== 'paused') return false
    this.state = 'active'
    this.wakeWaiters()
    return true
  }

  cancel(): boolean {
    if (this.state === 'cancelled') return false
    this.state = 'cancelled'
    this.wakeWaiters()
    for (const listener of this.cancelListeners) listener()
    this.cancelListeners.clear()
    return true
  }

  wait(signal?: AbortSignal): Promise<void> {
    if (this.cancelled || signal?.aborted) return Promise.reject(new BuildCancelledError())
    if (this.state === 'active') return Promise.resolve()

    return new Promise((resolve, reject) => {
      const cleanup = (): void => {
        this.resumeWaiters.delete(wake)
        signal?.removeEventListener('abort', onAbort)
      }
      const wake = (): void => {
        cleanup()
        if (this.cancelled) reject(new BuildCancelledError())
        else resolve()
      }
      const onAbort = (): void => {
        cleanup()
        reject(new BuildCancelledError())
      }

      this.resumeWaiters.add(wake)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  onCancel(listener: () => void): () => void {
    if (this.cancelled) {
      listener()
      return () => undefined
    }
    this.cancelListeners.add(listener)
    return () => {
      this.cancelListeners.delete(listener)
    }
  }

  private wakeWaiters(): void {
    const waiters = [...this.resumeWaiters]
    this.resumeWaiters.clear()
    for (const wake of waiters) wake()
  }
}

interface ControlEntry {
  control: BuildDownloadControl
  claimed: boolean
  timer: NodeJS.Timeout | null
}

const controls = new Map<string, ControlEntry>()

/** Сколько ждать импорт после первого события задачи, если он так и не начался. */
const UNCLAIMED_TTL_MS = 120_000

export function parseBuildTaskId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const taskId = raw.trim()
  if (!taskId || taskId.length > 200) return null
  return taskId
}

/**
 * Создаёт контрол заранее (при проверке перетаскивания) или возвращает уже
 * существующий, чтобы пауза/отмена, нажатая до старта импорта, не потерялась.
 */
export function ensureBuildControl(rawTaskId: unknown): BuildDownloadControl | null {
  const taskId = parseBuildTaskId(rawTaskId)
  if (!taskId) return null
  return getOrCreateEntry(taskId).control
}

/** Импорт забирает контрол себе — таймер очистки неиспользованной задачи снимается. */
export function claimBuildControl(rawTaskId: unknown): BuildDownloadControl | null {
  const taskId = parseBuildTaskId(rawTaskId)
  if (!taskId) return null
  const entry = getOrCreateEntry(taskId)
  entry.claimed = true
  if (entry.timer) {
    clearTimeout(entry.timer)
    entry.timer = null
  }
  return entry.control
}

export function disposeBuildControl(rawTaskId: unknown, control: BuildDownloadControl): void {
  const taskId = parseBuildTaskId(rawTaskId)
  if (!taskId) return
  const entry = controls.get(taskId)
  if (!entry || entry.control !== control) return
  if (entry.timer) clearTimeout(entry.timer)
  controls.delete(taskId)
}

export function pauseBuildDownload(rawTaskId: unknown): boolean {
  const taskId = parseBuildTaskId(rawTaskId)
  if (!taskId) return false
  return getOrCreateEntry(taskId).control.pause()
}

export function resumeBuildDownload(rawTaskId: unknown): boolean {
  const taskId = parseBuildTaskId(rawTaskId)
  if (!taskId) return false
  return controls.get(taskId)?.control.resume() ?? false
}

export function cancelBuildDownload(rawTaskId: unknown): boolean {
  const taskId = parseBuildTaskId(rawTaskId)
  if (!taskId) return false
  return getOrCreateEntry(taskId).control.cancel()
}

function getOrCreateEntry(taskId: string): ControlEntry {
  const existing = controls.get(taskId)
  if (existing) return existing
  const entry: ControlEntry = {
    control: new BuildDownloadControl(),
    claimed: false,
    timer: null,
  }
  entry.timer = setTimeout(() => {
    if (controls.get(taskId) === entry && !entry.claimed) controls.delete(taskId)
  }, UNCLAIMED_TTL_MS)
  entry.timer.unref?.()
  controls.set(taskId, entry)
  return entry
}
