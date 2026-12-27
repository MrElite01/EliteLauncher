import { create } from 'zustand'
import type { ModInstallProgress } from '@shared/types/modrinth'
import { ipc } from '../lib/ipc'

/** Одна активная загрузка ресурса, переживающая закрытие библиотеки. */
export interface ResourceDownload extends ModInstallProgress {
  key: string
  updatedAt: number
  /** Скачивание приостановлено пользователем. */
  paused: boolean
}

interface ResourceDownloadsStore {
  items: Record<string, ResourceDownload>

  /** Подписка на прогресс из main-процесса. Возвращает функцию отписки. */
  bind: () => () => void
  /** Убрать конкретную загрузку (например, после завершения установки). */
  dismiss: (key: string) => void
  /** Убрать все загрузки версии после завершения установки. */
  dismissInstance: (instanceId: string) => void
  /** Приостановить скачивание ресурса. */
  pause: (key: string) => Promise<void>
  /** Продолжить приостановленное скачивание. */
  resume: (key: string) => Promise<void>
  /** Отменить скачивание и убрать ресурс из списка. */
  remove: (key: string) => Promise<void>
}

let unsubscribers: Array<() => void> | null = null
let bindCount = 0
/**
 * Ключи, карточки которых пользователь уже убрал. Запоздавшие события
 * прогресса отменяемой загрузки не должны воскрешать карточку; новую
 * установку того же ресурса всегда начинает событие `resolving` с 0%.
 */
const suppressedKeys = new Set<string>()

export function resourceDownloadKey(instanceId: string, projectId: string): string {
  return `${instanceId}:${projectId}`
}

function suppressKey(key: string): void {
  suppressedKeys.add(key)
  if (suppressedKeys.size > 500) {
    const first = suppressedKeys.values().next().value
    if (first !== undefined) suppressedKeys.delete(first)
  }
}

export const useResourceDownloadsStore = create<ResourceDownloadsStore>((set, get) => ({
  items: {},

  bind: () => {
    if (!unsubscribers) {
      let disposed = false
      const unsubscribe = ipc.resources.onProgress((progress) => {
        const key = resourceDownloadKey(progress.instanceId, progress.projectId)
        // Пользователь удалил карточку, а main ещё не успел остановить поток:
        // игнорируем запоздавшие события вплоть до терминального.
        if (progress.stage === 'resolving' && progress.percent === 0) {
          suppressedKeys.delete(key)
        } else if (suppressedKeys.has(key)) {
          return
        }
        set((state) => {
          const previous = state.items[key]
          const next = { ...state.items }
          if (progress.stage === 'done' || progress.stage === 'cancelled') {
            suppressedKeys.delete(key)
            if (!previous) return state
            delete next[key]
            return { items: next }
          }

          // Байты не переносим из предыдущего события: иначе при переходе к
          // следующему файлу/этапу оставались бы устаревшие значения.
          next[key] = {
            ...progress,
            key,
            updatedAt: Date.now(),
            paused: progress.paused === true,
          }
          return { items: next }
        })
      })

      // После перезапуска лаунчера незавершённые загрузки восстанавливаются
      // из файла и показываются на паузе — их можно продолжить или удалить.
      void ipc.resources
        .pending()
        .then((pending) => {
          if (disposed || pending.length === 0) return
          set((state) => {
            const next = { ...state.items }
            let changed = false
            for (const item of pending) {
              const key = resourceDownloadKey(item.instanceId, item.projectId)
              if (next[key] || suppressedKeys.has(key)) continue
              next[key] = {
                instanceId: item.instanceId,
                projectId: item.projectId,
                title: item.title,
                stage: item.stage,
                percent: item.percent,
                ...(item.detail ? { detail: item.detail } : {}),
                installedFiles: item.installedFiles,
                totalFiles: item.totalFiles,
                ...(item.downloadedBytes !== undefined
                  ? { downloadedBytes: item.downloadedBytes }
                  : {}),
                ...(item.totalBytes !== undefined ? { totalBytes: item.totalBytes } : {}),
                key,
                updatedAt: item.updatedAt,
                paused: true,
              }
              changed = true
            }
            return changed ? { items: next } : state
          })
        })
        .catch(() => undefined)

      unsubscribers = [
        unsubscribe,
        () => {
          disposed = true
        },
      ]
    }

    bindCount += 1
    let released = false
    return () => {
      if (released) return
      released = true
      bindCount = Math.max(0, bindCount - 1)
      if (bindCount > 0) return
      for (const cleanup of unsubscribers ?? []) cleanup()
      unsubscribers = null
    }
  },

  dismiss: (key) => {
    suppressKey(key)
    set((state) => {
      if (!state.items[key]) return state
      const next = { ...state.items }
      delete next[key]
      return { items: next }
    })
  },

  dismissInstance: (instanceId) => {
    set((state) => {
      const entries = Object.values(state.items).filter((item) => item.instanceId === instanceId)
      if (entries.length === 0) return state
      const next = { ...state.items }
      for (const entry of entries) {
        suppressKey(entry.key)
        delete next[entry.key]
      }
      return { items: next }
    })
  },

  pause: async (key) => {
    const item = get().items[key]
    if (!item || item.paused) return
    const paused = await ipc.resources.pause(item.instanceId, item.projectId)
    if (!paused) return
    set((state) => {
      const current = state.items[key]
      if (!current) return state
      return { items: { ...state.items, [key]: { ...current, paused: true } } }
    })
  },

  resume: async (key) => {
    const item = get().items[key]
    if (!item || !item.paused) return
    const resumed = await ipc.resources.resume(item.instanceId, item.projectId)
    if (!resumed) return
    set((state) => {
      const current = state.items[key]
      if (!current) return state
      return { items: { ...state.items, [key]: { ...current, paused: false } } }
    })
  },

  remove: async (key) => {
    const item = get().items[key]
    if (!item) return
    // Сначала блокируем запоздавшие события прогресса, затем отменяем в main.
    suppressKey(key)
    try {
      await ipc.resources.cancel(item.instanceId, item.projectId)
    } finally {
      // Убираем карточку в любом случае: даже если main не прислал событие
      // cancelled (загрузка уже завершилась/не найдена), она не должна висеть.
      set((state) => {
        if (!state.items[key]) return state
        const next = { ...state.items }
        delete next[key]
        return { items: next }
      })
    }
  },
}))
