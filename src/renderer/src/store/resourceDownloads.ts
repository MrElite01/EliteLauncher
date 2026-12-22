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

  /** Подписка на прогресс из main-процесса. */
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

export function resourceDownloadKey(instanceId: string, projectId: string): string {
  return `${instanceId}:${projectId}`
}

export const useResourceDownloadsStore = create<ResourceDownloadsStore>((set, get) => ({
  items: {},

  bind: () => {
    if (unsubscribers) return () => undefined

    let disposed = false
    const unsubscribe = ipc.resources.onProgress((progress) => {
      const key = resourceDownloadKey(progress.instanceId, progress.projectId)
      set((state) => {
        const next = { ...state.items }
        if (progress.stage === 'done' || progress.stage === 'cancelled') {
          if (!next[key]) return state
          delete next[key]
          return { items: next }
        }

        const previous = next[key]
        const downloadedBytes = progress.downloadedBytes ?? previous?.downloadedBytes
        const totalBytes = progress.totalBytes ?? previous?.totalBytes
        next[key] = {
          ...progress,
          key,
          updatedAt: Date.now(),
          paused: progress.paused === true,
          ...(downloadedBytes !== undefined ? { downloadedBytes } : {}),
          ...(totalBytes !== undefined ? { totalBytes } : {}),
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
            if (next[key]) continue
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

    unsubscribers = [unsubscribe]
    return () => {
      disposed = true
      for (const item of unsubscribers ?? []) item()
      unsubscribers = null
    }
  },

  dismiss: (key) =>
    set((state) => {
      if (!state.items[key]) return state
      const next = { ...state.items }
      delete next[key]
      return { items: next }
    }),

  dismissInstance: (instanceId) =>
    set((state) => {
      const entries = Object.values(state.items).filter((item) => item.instanceId === instanceId)
      if (entries.length === 0) return state
      const next = { ...state.items }
      for (const entry of entries) delete next[entry.key]
      return { items: next }
    }),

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
    try {
      await ipc.resources.cancel(item.instanceId, item.projectId)
    } finally {
      get().dismiss(key)
    }
  },
}))
