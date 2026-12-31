import fs from 'node:fs'
import path from 'node:path'
import { hostInfo } from '../tauri/host'
import { JsonStore } from '../tauri/jsonStore'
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

let store: JsonStore<PendingSchema> | null = null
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
  const target = pendingFilePath()
  const payload = `${JSON.stringify({ items: [...items.values()] }, null, 2)}\n`
  const temporary = `${target}.${process.pid}.${Date.now().toString(36)}.${Math.random()
    .toString(36)
    .slice(2, 8)}.tmp`
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(temporary, payload, 'utf8')
    try {
      fs.renameSync(temporary, target)
    } catch {
      // Windows иногда не даёт заменить существующий файл — пробуем через удаление.
      fs.rmSync(target, { force: true })
      fs.renameSync(temporary, target)
    }
  } catch (error) {
    logger.warn('Не удалось сохранить фоновые загрузки', error)
  } finally {
    try {
      fs.rmSync(temporary, { force: true })
    } catch {
      // Временный файл уже переименован или недоступен.
    }
  }
}

function pendingFilePath(): string {
  return path.join(hostInfo.userData, 'downloads.json')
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

function ensureLoaded(): JsonStore<PendingSchema> | null {
  if (store) return store
  try {
    stripBomFromFile()
    store = new JsonStore<PendingSchema>({
      name: 'downloads',
      defaults: { items: [] },
      // Повреждённый или нечитаемый файл не должен навсегда ломать сохранение:
      // хранилище начнёт с пустого списка и перезапишет его при следующей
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
      store = new JsonStore<PendingSchema>({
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
    const file = path.join(hostInfo.userData, 'downloads.json')
    const raw = fs.readFileSync(file, 'utf8')
    if (raw.charCodeAt(0) === 0xfeff) {
      fs.writeFileSync(file, raw.slice(1), 'utf8')
      logger.info('Из downloads.json удалён BOM')
    }
  } catch {
    // Файла ещё нет — хранилище создаст его само.
  }
}

/** Отбрасываем записи из будущих версий и повреждённые элементы. */
function normalizePending(value: unknown): PendingResourceDownload | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const selection = raw.selection as Record<string, unknown> | undefined
  if (!selection || typeof selection !== 'object') return null

  const instanceId = typeof raw.instanceId === 'string' ? raw.instanceId.trim().slice(0, 200) : ''
  const projectId = typeof raw.projectId === 'string' ? raw.projectId.trim().slice(0, 200) : ''
  const versionId =
    typeof selection.versionId === 'string' ? selection.versionId.trim().slice(0, 200) : ''
  const kind = selection.kind
  const source = selection.source
  if (!instanceId || !projectId) return null
  if (kind !== 'mod' && kind !== 'shader' && kind !== 'resourcepack' && kind !== 'modpack') {
    return null
  }
  if (source !== 'modrinth' && source !== 'curseforge') return null
  // У модов Modrinth версия может не быть выбрана заранее (последняя совместимая).
  if (!versionId && !(source === 'modrinth' && kind === 'mod')) return null

  const finiteNumber = (value: unknown, fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback
  const updatedAt = finiteNumber(raw.updatedAt, Date.now())

  return {
    instanceId,
    projectId,
    title:
      typeof raw.title === 'string' && raw.title.trim()
        ? raw.title.trim().slice(0, 200)
        : projectId.slice(0, 200),
    stage: raw.stage === 'resolving' ? 'resolving' : 'downloading',
    percent: Math.min(100, Math.max(0, finiteNumber(raw.percent, 0))),
    ...(typeof raw.detail === 'string' && raw.detail ? { detail: raw.detail.slice(0, 300) } : {}),
    installedFiles: Math.max(0, Math.trunc(finiteNumber(raw.installedFiles, 0))),
    totalFiles: Math.max(0, Math.trunc(finiteNumber(raw.totalFiles, 1))),
    ...(typeof raw.downloadedBytes === 'number' &&
    Number.isFinite(raw.downloadedBytes) &&
    raw.downloadedBytes >= 0
      ? { downloadedBytes: raw.downloadedBytes }
      : {}),
    ...(typeof raw.totalBytes === 'number' && Number.isFinite(raw.totalBytes) && raw.totalBytes >= 0
      ? { totalBytes: raw.totalBytes }
      : {}),
    updatedAt,
    selection: {
      source,
      kind,
      projectId,
      title:
        typeof selection.title === 'string' && selection.title.trim()
          ? selection.title.trim().slice(0, 200)
          : projectId,
      versionId,
      ...(typeof selection.iconUrl === 'string' && /^https?:\/\//i.test(selection.iconUrl.trim())
        ? { iconUrl: selection.iconUrl.trim().slice(0, 2048) }
        : {}),
    },
  }
}
