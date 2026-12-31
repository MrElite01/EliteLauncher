import fs from 'node:fs/promises'
import path from 'node:path'
import { app } from '../tauri/runtime'
import type {
  DownloadMirror,
  MinecraftVersionCategory,
  MinecraftVersionList,
  MinecraftVersionSummary,
} from '@shared/types/minecraft'
import { fetchJson } from './download'
import { logger } from '../utils/logger'

const BMCLAPI = 'https://bmclapi2.bangbang93.com'
const BMCLAPI_ALT = 'https://bmclapi.bangbang93.com'
const OFFICIAL_MANIFEST = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'
/** Сколько держать список версий в памяти. */
const MANIFEST_TTL_MS = 10 * 60_000
/** Насколько старый список ещё можно показать сразу, пока он обновляется. */
const MANIFEST_DISK_TTL_MS = 7 * 24 * 60 * 60_000

interface JavaVersionJson {
  javaVersion?: { majorVersion?: number; component?: string }
}

export interface VersionManifestEntry {
  id: string
  type: string
  url: string
  sha1?: string
  releaseTime?: string
  time?: string
}

export interface VersionManifest {
  latest: { release: string; snapshot: string }
  versions: VersionManifestEntry[]
}

interface ManifestCache {
  data: VersionManifest
  at: number
}

let manifestCache: ManifestCache | null = null
let diskCache: ManifestCache | null = null
let diskCachePromise: Promise<ManifestCache | null> | null = null
let manifestRequest: Promise<VersionManifest> | null = null
let backgroundRefresh: Promise<void> | null = null

function manifestCachePath(): string {
  try {
    return path.join(app.getPath('userData'), 'version-manifest.json')
  } catch {
    return ''
  }
}

function isVersionManifest(value: unknown): value is VersionManifest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const candidate = value as { latest?: unknown; versions?: unknown }
  return (
    Boolean(candidate.latest) &&
    typeof candidate.latest === 'object' &&
    Array.isArray(candidate.versions) &&
    candidate.versions.length > 0
  )
}

async function loadDiskCache(): Promise<ManifestCache | null> {
  if (diskCache) return diskCache
  // Общий промис: параллельные вызовы ждут чтения, а не видят «флаг поднят,
  // кэш ещё пуст» и не уходят зря в сеть.
  if (!diskCachePromise) {
    const pending = (async (): Promise<ManifestCache | null> => {
      try {
        const target = manifestCachePath()
        if (!target) return null
        const raw: unknown = JSON.parse(await fs.readFile(target, 'utf8'))
        const entry = raw as { at?: unknown; data?: unknown }
        if (typeof entry.at === 'number' && isVersionManifest(entry.data)) {
          diskCache = { data: entry.data, at: entry.at }
        }
      } catch {
        // Кэша ещё нет или он повреждён — загрузим из сети.
      }
      return diskCache
    })()
    diskCachePromise = pending
    void pending.finally(() => {
      if (diskCachePromise === pending) diskCachePromise = null
    })
  }
  return diskCachePromise
}

async function saveDiskCache(entry: ManifestCache): Promise<void> {
  diskCache = entry
  const target = manifestCachePath()
  if (!target) return
  try {
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, JSON.stringify(entry), 'utf8')
  } catch (error) {
    logger.warn('Не удалось сохранить кэш списка версий', error)
  }
}

function mirrorOrder(
  mirror: DownloadMirror,
  primary: string,
  alt: string,
  official: string,
): string[] {
  if (mirror === 'bmclapi') return [primary, alt, official]
  return [official, primary, alt]
}

/**
 * Скачивает манифест с официального сервера и BMCLAPI одновременно и берёт
 * первый успешный ответ. Так медленное или недоступное зеркало больше не
 * задерживает открытие окна создания версии.
 */
async function fetchNetworkManifest(mirror: DownloadMirror): Promise<VersionManifest> {
  if (manifestRequest) return manifestRequest

  const urls = mirrorOrder(
    mirror,
    `${BMCLAPI}/mc/game/version_manifest_v2.json`,
    `${BMCLAPI_ALT}/mc/game/version_manifest_v2.json`,
    OFFICIAL_MANIFEST,
  )

  manifestRequest = (async () => {
    const data = await Promise.any(
      urls.map(async (url) => {
        const json = await fetchJson<VersionManifest>([url])
        if (!isVersionManifest(json)) throw new Error(`Некорректный список версий: ${url}`)
        return json
      }),
    )
    const entry = { data, at: Date.now() }
    manifestCache = entry
    void saveDiskCache(entry)
    return data
  })().finally(() => {
    manifestRequest = null
  })

  return manifestRequest
}

function scheduleBackgroundRefresh(mirror: DownloadMirror): void {
  if (backgroundRefresh) return
  backgroundRefresh = fetchNetworkManifest(mirror)
    .then(() => undefined)
    .catch((error) => {
      logger.warn('Не удалось обновить кэш списка версий', error)
    })
    .finally(() => {
      backgroundRefresh = null
    })
}

/**
 * Официальный манифест Mojang с кэшем в памяти и на диске. Открытие окна
 * создания версии показывает сохранённый список сразу, а свежий догружается
 * в фоне.
 */
export async function getVersionManifest(
  mirror: DownloadMirror,
  forceRefresh = false,
): Promise<VersionManifest> {
  const now = Date.now()

  if (!forceRefresh && manifestCache && now - manifestCache.at < MANIFEST_TTL_MS) {
    return manifestCache.data
  }

  if (!forceRefresh) {
    const disk = await loadDiskCache()
    if (disk && now - disk.at < MANIFEST_DISK_TTL_MS) {
      manifestCache = disk
      if (now - disk.at >= MANIFEST_TTL_MS) scheduleBackgroundRefresh(mirror)
      return disk.data
    }
  }

  try {
    return await fetchNetworkManifest(mirror)
  } catch (error) {
    // Нет сети — показываем даже старый кэш вместо пустого списка.
    const disk = diskCache ?? (await loadDiskCache())
    if (disk) {
      logger.warn('Не удалось обновить список версий, используется кэш', error)
      manifestCache = disk
      return disk.data
    }
    throw error
  }
}

/** Заранее прогревает список версий при запуске лаунчера. */
export function warmVersionManifest(mirror: DownloadMirror): void {
  void getVersionManifest(mirror).catch((error) => {
    logger.warn('Не удалось заранее загрузить список версий', error)
  })
}

/** Все версии с категориями для выбора в модалке создания. */
export async function listMinecraftVersions(mirror: DownloadMirror): Promise<MinecraftVersionList> {
  const manifest = await getVersionManifest(mirror)
  const versions: MinecraftVersionSummary[] = manifest.versions
    .filter((entry) => typeof entry.id === 'string' && entry.id)
    .map((entry) => ({
      id: entry.id,
      type: entry.type,
      category: versionCategory(entry.type),
      releaseTime: entry.releaseTime,
    }))

  return { latest: manifest.latest, versions }
}

export function versionCategory(type: string): MinecraftVersionCategory {
  if (type === 'release') return 'release'
  if (type === 'snapshot') return 'snapshot'
  return 'old'
}

const javaMajorCache = new Map<string, number>()

/**
 * Читает javaVersion.majorVersion из version JSON.
 * Нужно для новых версий: например, Minecraft 26.3 требует Java 25.
 */
export async function resolveJavaMajor(
  mcVersion: string,
  mirror: DownloadMirror,
): Promise<number | undefined> {
  const cached = javaMajorCache.get(mcVersion)
  if (cached !== undefined) return cached

  try {
    const manifest = await getVersionManifest(mirror)
    const entry = manifest.versions.find((item) => item.id === mcVersion)
    if (!entry) return undefined

    const mirrored = mirrorOrder(
      mirror,
      `${BMCLAPI}/version/${encodeURIComponent(mcVersion)}/json`,
      `${BMCLAPI_ALT}/version/${encodeURIComponent(mcVersion)}/json`,
      entry.url,
    )
    const json = await fetchJson<JavaVersionJson>(mirrored)
    const major = json.javaVersion?.majorVersion
    if (typeof major === 'number' && major > 0) {
      javaMajorCache.set(mcVersion, major)
      return major
    }
  } catch {
    // Нет сети/манифеста — вызывающий код использует fallback.
  }
  return undefined
}
