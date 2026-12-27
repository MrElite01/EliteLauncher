import type { ModInstallProgress, ResourceInstallSelection } from '@shared/types/modrinth'
import { DownloadCancelledError, type DownloadControl } from '../minecraft/downloadControl'
import { dropPendingDownload, recordPendingDownload } from './pending'

type DownloadState = 'active' | 'paused' | 'cancelled'
type ProgressReporter = (progress: ModInstallProgress) => void

/**
 * Управление одной фоновой загрузкой ресурса. Прогресс проходит через неё,
 * поэтому пауза и отмена сразу видны в главном меню, даже если библиотека
 * ресурсов уже закрыта.
 */
export class ResourceDownloadControl implements DownloadControl {
  private state: DownloadState = 'active'
  private last: ModInstallProgress | null = null
  private readonly resumeWaiters = new Set<() => void>()
  private readonly cancelListeners = new Set<() => void>()

  constructor(
    private readonly instanceId: string,
    private readonly selection: ResourceInstallSelection,
    private readonly report: ProgressReporter,
  ) {}

  get cancelled(): boolean {
    return this.state === 'cancelled'
  }

  get paused(): boolean {
    return this.state === 'paused'
  }

  /** Публикует прогресс с актуальным состоянием паузы. */
  progress(progress: ModInstallProgress): void {
    this.last = progress
    const next = { ...progress, paused: this.state === 'paused' }
    // Каждый шаг загрузки сразу попадает в файл: после перезапуска лаунчера
    // незавершённые ресурсы снова появятся в списке на паузе.
    recordPendingDownload(this.instanceId, this.selection, next)
    this.report(next)
  }

  pause(): boolean {
    if (this.state !== 'active') return false
    this.state = 'paused'
    this.emitState()
    return true
  }

  resume(): boolean {
    if (this.state !== 'paused') return false
    this.state = 'active'
    this.wakeWaiters()
    this.emitState()
    return true
  }

  cancel(): boolean {
    if (this.state === 'cancelled') return false
    this.state = 'cancelled'
    this.wakeWaiters()
    for (const listener of this.cancelListeners) listener()
    this.cancelListeners.clear()
    if (this.last) {
      this.progress({ ...this.last, stage: 'cancelled', paused: false })
    } else {
      // Контрол ещё не отчитался о прогрессе, но запись на диске уже есть.
      dropPendingDownload(this.instanceId, this.selection.projectId)
    }
    return true
  }

  wait(signal?: AbortSignal): Promise<void> {
    if (this.cancelled || signal?.aborted) return Promise.reject(new DownloadCancelledError())
    if (this.state === 'active') return Promise.resolve()

    return new Promise((resolve, reject) => {
      const cleanup = (): void => {
        this.resumeWaiters.delete(wake)
        signal?.removeEventListener('abort', onAbort)
      }
      const wake = (): void => {
        cleanup()
        if (this.cancelled) reject(new DownloadCancelledError())
        else resolve()
      }
      const onAbort = (): void => {
        cleanup()
        reject(new DownloadCancelledError())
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

  private emitState(): void {
    if (!this.last) return
    // Идём через progress(), чтобы пауза/продолжение сразу попали в файл
    // незавершённых загрузок, а не только в UI.
    this.progress(this.last)
  }
}

const controls = new Map<string, ResourceDownloadControl>()

export function resourceControlKey(instanceId: string, projectId: string): string {
  return `${instanceId}\u0000${projectId}`
}

export function createResourceControl(
  instanceId: string,
  selection: ResourceInstallSelection,
  report: ProgressReporter,
): { key: string; control: ResourceDownloadControl } {
  const key = resourceControlKey(instanceId, selection.projectId)
  // Повторная установка того же проекта заменяет старую загрузку.
  controls.get(key)?.cancel()
  const control = new ResourceDownloadControl(instanceId, selection, report)
  controls.set(key, control)
  return { key, control }
}

/** Ставит на паузу все активные загрузки — вызывается перед выходом. */
export function pauseAllResourceDownloads(): number {
  let paused = 0
  for (const control of controls.values()) {
    if (control.pause()) paused += 1
  }
  return paused
}

export function disposeResourceControl(key: string, control: ResourceDownloadControl): void {
  if (controls.get(key) === control) controls.delete(key)
}

export function pauseResourceDownload(rawInstanceId: unknown, rawProjectId: unknown): boolean {
  return findControl(rawInstanceId, rawProjectId)?.pause() ?? false
}

export function resumeResourceDownload(rawInstanceId: unknown, rawProjectId: unknown): boolean {
  return findControl(rawInstanceId, rawProjectId)?.resume() ?? false
}

export function cancelResourceDownload(rawInstanceId: unknown, rawProjectId: unknown): boolean {
  return findControl(rawInstanceId, rawProjectId)?.cancel() ?? false
}

/** Есть ли живой контрол загрузки для этого ресурса (не только запись на диске). */
export function hasResourceControl(rawInstanceId: unknown, rawProjectId: unknown): boolean {
  return Boolean(findControl(rawInstanceId, rawProjectId))
}

/** Есть ли у версии активные (не отменённые) фоновые загрузки ресурсов. */
export function hasActiveResourceDownloads(rawInstanceId: string): boolean {
  const instanceId = rawInstanceId.trim()
  if (!instanceId) return false
  const prefix = `${instanceId}\u0000`
  for (const [key, control] of controls) {
    if (key.startsWith(prefix) && !control.cancelled) return true
  }
  return false
}

function findControl(
  rawInstanceId: unknown,
  rawProjectId: unknown,
): ResourceDownloadControl | undefined {
  if (typeof rawInstanceId !== 'string' || typeof rawProjectId !== 'string') return undefined
  if (!rawInstanceId.trim() || !rawProjectId.trim()) return undefined
  return controls.get(resourceControlKey(rawInstanceId.trim(), rawProjectId.trim()))
}
