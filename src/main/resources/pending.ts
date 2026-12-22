import { app } from 'electron'
import Store from 'electron-store'
import fs from 'node:fs'
import path from 'node:path'
import type {
  ModInstallProgress,
  PendingResourceDownload,
  ResourceInstallSelection,
} from '@shared/types/modrinth'
import { logger } from '../utils/logger'

interface PendingSchema {
  items: PendingResourceDownload[]
}

const FLUSH_DELAY_MS = 1500

let store: Store<PendingSchema> | null = null
let flushTimer: NodeJS.Timeout | null = null
const items = new Map<string, PendingResourceDownload>()

/**
 * Незавершённые фоновые загрузки хранятся на диске: при выходе лаунчера они
 * ставятся на паузу, а после перезапуска показываются в том же списке и
 * продолжаются по кнопке. Файл маленький, поэтому пишем его с задержкой,
 * а перед выходом — синхронно.
 */
export function recordPendingDownload(
  instanceId: string,
  selection: ResourceInstallSelection,
  progress: ModInstallProgress,
): void {
  ensureLoaded()
  const key = downloadKey(instanceId, selection.projectId)
  if (progress.stage === 'done' || progress.stage === 'cancelled') {
    if (items.delete(key)) scheduleFlush()
    return
  }

  items.set(key, {
    instanceId,
    projectId: selection.projectId,
    title: progress.title || selection.title,
    stage: progress.stage,
    percent: progress.percent,
    ...(progress.detail ? { detail: progress.detail } : {}),
    installedFiles: progress.installedFiles,
    totalFiles: progress.totalFiles,
    ...(progress.downloadedBytes !== undefined
      ? { downloadedBytes: progress.downloadedBytes }
      : {}),
    ...(progress.totalBytes !== undefined ? { totalBytes: progress.totalBytes } : {}),
    updatedAt: Date.now(),
    selection,
  })
  scheduleFlush()
}

export function listPendingDownloads(): PendingResourceDownload[] {
  ensureLoaded()
  return [...items.values()].sort((a, b) => a.updatedAt - b.updatedAt)
}

export function findPendingDownload(
  instanceId: string,
  projectId: string,
): PendingResourceDownload | undefined {
  ensureLoaded()
  return items.get(downloadKey(instanceId, projectId))
}

export function dropPendingDownload(instanceId: string, projectId: string): boolean {
  ensureLoaded()
  const removed = items.delete(downloadKey(instanceId, projectId))
  if (removed) scheduleFlush()
  return removed
}

/** Синхронно сохраняет список — вызывается перед выходом из лаунчера. */
export function flushPendingDownloads(): void {
  if (!ensureLoaded()) return
  if (flushTimer) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  try {
    store?.set('items', [...items.values()])
  } catch (error) {
    logger.warn('Не удалось сохранить фоновые загрузки', error)
  }
}

function scheduleFlush(): void {
  if (flushTimer) return
  flushTimer = setTimeout(() => {
    flushTimer = null
    flushPendingDownloads()
  }, FLUSH_DELAY_MS)
  flushTimer.unref?.()
}

function downloadKey(instanceId: string, projectId: string): string {
  return `${instanceId}\u0000${projectId}`
}

function ensureLoaded(): Store<PendingSchema> | null {
  if (store) return store
  try {
    stripBomFromFile()
    store = new Store<PendingSchema>({
      name: 'downloads',
      defaults: { items: [] },
      // Повреждённый или нечитаемый файл не должен навсегда ломать сохранение:
      // electron-store начнёт с пустого списка и перезапишет его при следующей
      // записи.
      clearInvalidConfig: true,
    })
    const saved = store.get('items')
    if (Array.isArray(saved)) {
      for (const raw of saved) {
        const item = normalizePending(raw)
        if (item) items.set(downloadKey(item.instanceId, item.projectId), item)
      }
    }
  } catch (error) {
    logger.warn('Файл фоновых загрузок повреждён, начинаем с пустого списка', error)
    try {
      store = new Store<PendingSchema>({
        name: 'downloads',
        defaults: { items: [] },
        clearInvalidConfig: true,
      })
    } catch {
      store = null
    }
  }
  return store
}

/** Некоторые внешние редакторы сохраняют JSON с BOM — убираем его до чтения. */
function stripBomFromFile(): void {
  try {
    const file = path.join(app.getPath('userData'), 'downloads.json')
    const raw = fs.readFileSync(file, 'utf8')
    if (raw.charCodeAt(0) === 0xfeff) {
      fs.writeFileSync(file, raw.slice(1), 'utf8')
      logger.info('Из downloads.json удалён BOM')
    }
  } catch {
    // Файла ещё нет — electron-store создаст его сам.
  }
}

/** Отбрасываем записи из будущих версий и повреждённые элементы. */
function normalizePending(value: unknown): PendingResourceDownload | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const selection = raw.selection as Record<string, unknown> | undefined
  if (!selection || typeof selection !== 'object') return null

  const instanceId = typeof raw.instanceId === 'string' ? raw.instanceId.trim() : ''
  const projectId = typeof raw.projectId === 'string' ? raw.projectId.trim() : ''
  const versionId = typeof selection.versionId === 'string' ? selection.versionId.trim() : ''
  const kind = selection.kind
  const source = selection.source
  if (!instanceId || !projectId || !versionId) return null
  if (kind !== 'mod' && kind !== 'shader' && kind !== 'resourcepack' && kind !== 'modpack') {
    return null
  }
  if (source !== 'modrinth' && source !== 'curseforge') return null

  return {
    instanceId,
    projectId,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : projectId,
    stage: raw.stage === 'resolving' ? 'resolving' : 'downloading',
    percent: typeof raw.percent === 'number' && Number.isFinite(raw.percent) ? raw.percent : 0,
    ...(typeof raw.detail === 'string' && raw.detail ? { detail: raw.detail } : {}),
    installedFiles:
      typeof raw.installedFiles === 'number' && Number.isFinite(raw.installedFiles)
        ? raw.installedFiles
        : 0,
    totalFiles:
      typeof raw.totalFiles === 'number' && Number.isFinite(raw.totalFiles) ? raw.totalFiles : 1,
    ...(typeof raw.downloadedBytes === 'number' && Number.isFinite(raw.downloadedBytes)
      ? { downloadedBytes: raw.downloadedBytes }
      : {}),
    ...(typeof raw.totalBytes === 'number' && Number.isFinite(raw.totalBytes)
      ? { totalBytes: raw.totalBytes }
      : {}),
    updatedAt:
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
        ? raw.updatedAt
        : Date.now(),
    selection: {
      source,
      kind,
      projectId,
      title:
        typeof selection.title === 'string' && selection.title.trim()
          ? selection.title.trim()
          : projectId,
      versionId,
      ...(typeof selection.iconUrl === 'string' && /^https?:\/\//i.test(selection.iconUrl.trim())
        ? { iconUrl: selection.iconUrl.trim().slice(0, 2048) }
        : {}),
    },
  }
}
