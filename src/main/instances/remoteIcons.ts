import fs from 'node:fs/promises'
import path from 'node:path'
import { app } from '../tauri/runtime'
import { sha1File } from '../minecraft/download'
import { logger } from '../utils/logger'

const MODRINTH_API = 'https://api.modrinth.com/v2'
const CACHE_VERSION = 1
const LOOKUP_TIMEOUT_MS = 5000
const MAX_HASHES_PER_REQUEST = 100
const HASH_CONCURRENCY = 4
const USER_AGENT = 'EliteLauncher/0.4.0-beta'

export interface RemoteIconFile {
  path: string
  size: number
  mtimeMs: number
}

interface IconCacheFile {
  version: number
  icons: Record<string, string | null>
}

let cacheLoaded = false
let cache: IconCacheFile = { version: CACHE_VERSION, icons: {} }
let saveTimer: NodeJS.Timeout | null = null
/** Хэши, уже посчитанные в этой сессии: путь|размер|mtime -> sha1. */
const hashCache = new Map<string, string>()

function cacheFile(): string {
  return path.join(app.getPath('userData'), 'resource-icons.json')
}

async function loadCache(): Promise<void> {
  if (cacheLoaded) return
  cacheLoaded = true
  try {
    const raw = JSON.parse(await fs.readFile(cacheFile(), 'utf8')) as Partial<IconCacheFile>
    if (raw.version === CACHE_VERSION && raw.icons && typeof raw.icons === 'object') {
      cache = { version: CACHE_VERSION, icons: raw.icons as Record<string, string | null> }
    }
  } catch {
    // Первый запуск или повреждённый кэш — начинаем с пустого.
  }
}

function scheduleSave(): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    const directory = path.dirname(cacheFile())
    void fs
      .mkdir(directory, { recursive: true })
      .then(() => fs.writeFile(cacheFile(), JSON.stringify(cache)))
      .catch(() => undefined)
  }, 1000)
}

/**
 * Для файлов без локальной иконки ищет проект на Modrinth по SHA-1 и
 * возвращает URL иконки проекта. Результат кэшируется на диск, поэтому
 * повторное открытие списка ресурсов не ходит в сеть.
 */
export async function resolveRemoteIcons(files: RemoteIconFile[]): Promise<Map<string, string>> {
  const result = new Map<string, string>()
  if (files.length === 0) return result

  await loadCache()
  try {
    await Promise.race([
      resolveInner(files, result).catch((error) => {
        logger.warn('Не удалось получить иконки ресурсов из Modrinth', error)
      }),
      delay(LOOKUP_TIMEOUT_MS),
    ])
  } catch (error) {
    logger.warn('Не удалось получить иконки ресурсов из Modrinth', error)
  }
  return result
}

async function resolveInner(files: RemoteIconFile[], result: Map<string, string>): Promise<void> {
  const byHash = await groupByHash(files)
  if (byHash.size === 0) return

  const missing: string[] = []
  for (const hash of byHash.keys()) {
    if (cache.icons[hash] === undefined) missing.push(hash)
  }

  const projectByHash = new Map<string, string>()
  for (const chunk of chunked(missing, MAX_HASHES_PER_REQUEST)) {
    const response = await postJson<Record<string, { project_id?: unknown }>>(
      `${MODRINTH_API}/version_files`,
      { hashes: chunk, algorithm: 'sha1' },
    )
    for (const [hash, version] of Object.entries(response)) {
      if (typeof version?.project_id === 'string' && version.project_id) {
        projectByHash.set(hash, version.project_id)
      }
    }
    for (const hash of chunk) {
      if (!projectByHash.has(hash)) cache.icons[hash] = null
    }
  }

  const projectIds = [...new Set(projectByHash.values())]
  const iconByProject = new Map<string, string>()
  for (const chunk of chunked(projectIds, MAX_HASHES_PER_REQUEST)) {
    const projects = await getJson<Array<{ id?: unknown; icon_url?: unknown }>>(
      `${MODRINTH_API}/projects?ids=${encodeURIComponent(JSON.stringify(chunk))}`,
    )
    for (const project of projects) {
      if (
        typeof project.id === 'string' &&
        typeof project.icon_url === 'string' &&
        project.icon_url
      ) {
        iconByProject.set(project.id, project.icon_url)
      }
    }
  }

  for (const [hash, projectId] of projectByHash) {
    cache.icons[hash] = iconByProject.get(projectId) ?? null
  }

  for (const [hash, paths] of byHash) {
    const icon = cache.icons[hash]
    if (typeof icon !== 'string') continue
    for (const filePath of paths) result.set(filePath, icon)
  }

  if (missing.length > 0) scheduleSave()
}

async function groupByHash(files: RemoteIconFile[]): Promise<Map<string, string[]>> {
  const byHash = new Map<string, string[]>()
  let cursor = 0
  const workers = Array.from({ length: Math.min(HASH_CONCURRENCY, files.length) }, async () => {
    for (;;) {
      const file = files[cursor]
      cursor += 1
      if (!file) return

      const identity = `${file.path}|${file.size}|${file.mtimeMs}`
      let hash = hashCache.get(identity)
      if (!hash) {
        try {
          hash = await sha1File(file.path)
        } catch {
          continue
        }
        hashCache.set(identity, hash)
      }

      const paths = byHash.get(hash) ?? []
      paths.push(file.path)
      byHash.set(hash, paths)
    }
  })
  await Promise.all(workers)
  return byHash
}

function chunked<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size))
  }
  return chunks
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const response = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': USER_AGENT },
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`Modrinth вернул ${response.status}`)
  return (await response.json()) as T
}

async function getJson<T>(url: string): Promise<T> {
  const response = await fetchWithTimeout(url, {
    headers: { 'user-agent': USER_AGENT },
  })
  if (!response.ok) throw new Error(`Modrinth вернул ${response.status}`)
  return (await response.json()) as T
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}
