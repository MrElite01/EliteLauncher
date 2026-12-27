import type { LoaderType } from '@shared/types/instance'
import type { ResourceKind, ResourceSearchHit, ResourceVersion } from '@shared/types/modrinth'
import { getSettings } from '../store/settings'
import { logger } from '../utils/logger'
import { AppException } from '../utils/ipc'
import {
  acceptedModLoaders,
  curseForgeAcceptedLoaderIds,
  curseForgeLoaderId,
  isModLoaderCompatible,
  loaderFromCurseForgeId,
  normalizeLoaderToken,
  supportsLoaderFilter,
} from './loaders'

/**
 * CurseForge требует API-ключ. Официальный API пробуем первым, если ключ
 * указан, но CurseForge может отклонить поиск даже с валидным ключом
 * (ограничение для новых ключей). Поэтому при ошибке переключаемся на
 * публичное зеркало MCIM, а затем на прокси api.curse.tools.
 */
const OFFICIAL_BASE = 'https://api.curseforge.com/v1'
const MIRROR_BASE = 'https://mod.mcimirror.top/curseforge/v1'
const PROXY_BASE = 'https://api.curse.tools/v1/cf'
const MINECRAFT_GAME_ID = 432
const REQUEST_TIMEOUT_MS = 10_000
const MIRROR_ATTEMPTS = 2
const MAX_VERSION_PAGES = 20
const VERSION_PAGE_SIZE = 50
const MAX_SEARCH_RAW_ITEMS = 2000
const USER_AGENT = 'EliteLauncher/0.4.0-beta (+resource-library)'

const CLASS_IDS: Record<ResourceKind, number> = {
  mod: 6,
  resourcepack: 12,
  shader: 6552,
  modpack: 4471,
}

const KIND_BY_CLASS_ID = new Map<number, ResourceKind>(
  (Object.entries(CLASS_IDS) as Array<[ResourceKind, number]>).map(([kind, id]) => [id, kind]),
)

interface CurseForgeEndpoint {
  name: string
  base: string
  headers: Record<string, string>
  attempts: number
}

interface RawLogo {
  thumbnailUrl?: unknown
  url?: unknown
}

interface RawCategory {
  name?: unknown
}

interface RawFileIndex {
  gameVersion?: unknown
  modLoader?: unknown
  filename?: unknown
  fileId?: unknown
}

interface RawMod {
  id?: unknown
  name?: unknown
  slug?: unknown
  summary?: unknown
  downloadCount?: unknown
  dateModified?: unknown
  logo?: RawLogo
  categories?: RawCategory[]
  authors?: Array<{ name?: unknown }>
  latestFilesIndexes?: RawFileIndex[]
}

interface RawSearchResponse {
  data?: unknown
  pagination?: { totalCount?: unknown }
}

interface RawFileHash {
  value?: unknown
  algo?: unknown
}

interface RawFile {
  id?: unknown
  displayName?: unknown
  fileName?: unknown
  fileDate?: unknown
  fileLength?: unknown
  downloadUrl?: unknown
  gameVersions?: unknown
  releaseType?: unknown
  hashes?: unknown
}

interface RawFilesResponse {
  data?: unknown
  pagination?: { totalCount?: unknown }
}

export interface CurseForgeSearchParams {
  kind: ResourceKind
  query: string
  mcVersions: string[]
  loaders: LoaderType[]
  limit: number
  offset: number
}

function endpoints(): CurseForgeEndpoint[] {
  const key = getSettings().curseForgeApiKey.trim()
  const list: CurseForgeEndpoint[] = []
  if (key) {
    list.push({
      name: 'official',
      base: OFFICIAL_BASE,
      headers: { 'x-api-key': key, Accept: 'application/json' },
      attempts: 1,
    })
  }
  list.push({
    name: 'mirror',
    base: MIRROR_BASE,
    headers: { Accept: 'application/json' },
    attempts: MIRROR_ATTEMPTS,
  })
  list.push({
    name: 'proxy',
    base: PROXY_BASE,
    headers: { Accept: 'application/json' },
    attempts: 1,
  })
  return list
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel()
  } catch {
    // Тело уже закрыто или соединение прервано — это не мешает повторить запрос.
  }
}

async function requestJson<T>(path: string, params: Record<string, string>): Promise<T> {
  const search = new URLSearchParams(params)
  const query = search.toString()
  const suffix = `${path}${query ? `?${query}` : ''}`
  const hasKey = getSettings().curseForgeApiKey.trim().length > 0
  let sawForbidden = false
  let lastStatus: number | null = null
  let lastError: unknown = null

  for (const endpoint of endpoints()) {
    const url = `${endpoint.base}${suffix}`
    for (let attempt = 1; attempt <= endpoint.attempts; attempt += 1) {
      let response: Response
      try {
        response = await fetch(url, {
          headers: { ...endpoint.headers, 'User-Agent': USER_AGENT },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        })
      } catch (error) {
        lastError = error
        if (attempt < endpoint.attempts) {
          await wait(250 * attempt)
          continue
        }
        logger.warn(`CurseForge (${endpoint.name}): ошибка сети`, error)
        break
      }

      if (response.ok) {
        try {
          return (await response.json()) as T
        } catch (error) {
          await discardBody(response)
          lastError = error
          if (attempt < endpoint.attempts) {
            await wait(250 * attempt)
            continue
          }
          logger.warn(`CurseForge (${endpoint.name}): некорректный ответ`, error)
          break
        }
      }

      lastStatus = response.status
      // Всегда освобождаем соединение перед повтором или переходом на другое
      // зеркало, иначе сокеты остаются занятыми до таймаута.
      await discardBody(response)

      if (response.status === 401 || response.status === 403) {
        if (response.status === 403) sawForbidden = true
        logger.warn(`CurseForge (${endpoint.name}): ${response.status} Forbidden`)
        break
      }
      if (response.status === 400 || response.status === 404) {
        // Официальный API мог не принять запрос, а зеркало/прокси — принять:
        // пробуем следующий endpoint, но не повторяем тот же самый.
        logger.warn(`CurseForge (${endpoint.name}): ошибка ${response.status}`)
        break
      }
      if ((response.status === 429 || response.status >= 500) && attempt < endpoint.attempts) {
        await wait(250 * attempt)
        continue
      }
      logger.warn(`CurseForge (${endpoint.name}): ошибка ${response.status}`)
      break
    }
  }

  if (sawForbidden && hasKey) {
    throw new AppException(
      'DOWNLOAD_FAILED',
      'CurseForge отклонил API-ключ для этого запроса, а публичное зеркало недоступно. Попробуйте позже или проверьте ключ в настройках.',
    )
  }
  if (lastStatus === 404) {
    throw new AppException('DOWNLOAD_FAILED', 'Ресурс CurseForge не найден.')
  }
  if (lastStatus === 400) {
    throw new AppException('DOWNLOAD_FAILED', 'CurseForge отклонил параметры запроса.')
  }
  if (lastStatus !== null) {
    throw new AppException('DOWNLOAD_FAILED', `CurseForge ответил ошибкой ${lastStatus}.`)
  }
  throw new AppException(
    'DOWNLOAD_FAILED',
    'Не удалось подключиться к CurseForge. Проверьте интернет или укажите API-ключ в настройках.',
    lastError instanceof Error ? lastError.message : lastError ? String(lastError) : undefined,
  )
}

function indexMatchesFilters(
  index: RawFileIndex,
  mcVersions: Set<string>,
  acceptedLoaderIds: Set<number>,
  acceptedLoaderNames: Set<LoaderType>,
  requireMc: boolean,
  requireLoader: boolean,
): boolean {
  if (requireMc) {
    if (typeof index.gameVersion !== 'string' || !mcVersions.has(index.gameVersion)) return false
  }
  if (requireLoader) {
    const fromId = loaderFromCurseForgeId(index.modLoader)
    const loader = fromId ?? normalizeLoaderToken(index.modLoader)
    if (!loader || loader === 'vanilla') return false
    const numeric =
      typeof index.modLoader === 'number'
        ? index.modLoader
        : typeof index.modLoader === 'string' && /^\d+$/.test(index.modLoader.trim())
          ? Number(index.modLoader.trim())
          : null
    if (numeric !== null && acceptedLoaderIds.has(numeric)) return true
    return acceptedLoaderNames.has(loader)
  }
  return true
}

/** Поиск проекта в CurseForge с серверной фильтрацией и корректной пагинацией. */
export async function searchCurseForge(params: CurseForgeSearchParams): Promise<{
  hits: ResourceSearchHit[]
  totalHits: number
}> {
  const supportsLoader = supportsLoaderFilter(params.kind)
  const requestedLoaders = supportsLoader
    ? params.loaders.filter((loader) => loader !== 'vanilla')
    : []
  const mcVersions = new Set(params.mcVersions)
  const requireMc = params.mcVersions.length > 0
  const requireLoader = requestedLoaders.length > 0

  const acceptedLoaderNames = new Set<LoaderType>()
  const acceptedLoaderIds = new Set<number>()
  if (requireLoader) {
    for (const loader of requestedLoaders) {
      const names = acceptedModLoaders(loader) ?? []
      for (const name of names) {
        const normalized = normalizeLoaderToken(name)
        if (normalized && normalized !== 'vanilla') acceptedLoaderNames.add(normalized)
      }
      for (const id of curseForgeAcceptedLoaderIds(loader)) acceptedLoaderIds.add(id)
    }
  }

  const baseSearch: Record<string, string> = {
    gameId: String(MINECRAFT_GAME_ID),
    classId: String(CLASS_IDS[params.kind]),
    sortField: '2',
    sortOrder: 'desc',
  }
  const query = params.query.trim()
  if (query) baseSearch.searchFilter = query.slice(0, 100)
  // gameVersion/modLoaderType в CurseForge — одиночные параметры. Если
  // фильтров несколько, не сужаем выдачу сервера неверно, а проверяем все
  // условия на клиенте в процессе постраничного чтения.
  if (params.mcVersions.length === 1) {
    const version = params.mcVersions[0]
    if (version) baseSearch.gameVersion = version
  }
  if (supportsLoader && requestedLoaders.length === 1) {
    const loaderId = curseForgeLoaderId(requestedLoaders[0])
    if (loaderId !== undefined) baseSearch.modLoaderType = String(loaderId)
  }

  const matches = (raw: RawMod): boolean => {
    if (!requireMc && !requireLoader) return true
    const indexes = Array.isArray(raw.latestFilesIndexes) ? raw.latestFilesIndexes : []
    if (indexes.length === 0) return false
    return indexes.some((index) =>
      indexMatchesFilters(
        index,
        mcVersions,
        acceptedLoaderIds,
        acceptedLoaderNames,
        requireMc,
        requireLoader,
      ),
    )
  }

  const targetStart = params.offset
  const targetEnd = params.offset + params.limit
  const pageSize = 50
  const hits: ResourceSearchHit[] = []
  const seen = new Set<string>()
  let matchedCount = 0
  let rawOffset = 0
  let apiTotal: number | null = null
  let exhausted = false

  while (matchedCount < targetEnd && rawOffset < MAX_SEARCH_RAW_ITEMS && !exhausted) {
    const data = await requestJson<RawSearchResponse>('/mods/search', {
      ...baseSearch,
      index: String(rawOffset),
      pageSize: String(pageSize),
    })
    const raw = Array.isArray(data.data) ? (data.data as RawMod[]) : []
    if (typeof data.pagination?.totalCount === 'number') {
      apiTotal = data.pagination.totalCount
    }
    if (raw.length === 0) {
      exhausted = true
      break
    }

    let brokeEarly = false
    for (const item of raw) {
      if (!matches(item)) continue
      const hit = mapMod(item, params.kind)
      if (!hit) continue
      const key = hit.projectId.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      if (matchedCount >= targetStart && hits.length < params.limit) {
        hits.push(hit)
      }
      matchedCount += 1
      if (matchedCount >= targetEnd) {
        brokeEarly = true
        break
      }
    }

    rawOffset += raw.length
    if (!brokeEarly) {
      if (raw.length < pageSize) exhausted = true
      if (apiTotal !== null && rawOffset >= apiTotal) exhausted = true
    }
  }

  let totalHits: number
  if (exhausted) {
    totalHits = matchedCount
  } else if (hits.length < params.limit) {
    // Уперлись в защитный лимит сканирования: не даём loadMore крутиться вечно.
    totalHits = params.offset + hits.length
  } else {
    const optimistic = apiTotal !== null ? Math.max(apiTotal, targetEnd) : targetEnd
    totalHits = optimistic
  }

  return { hits, totalHits }
}

/** Список файлов (версий) проекта CurseForge с постраничной загрузкой. */
export async function listCurseForgeVersions(
  rawProjectId: string,
  mcVersion?: string,
  loader?: LoaderType,
): Promise<ResourceVersion[]> {
  const projectId = rawProjectId.trim()
  if (!projectId) return []
  const versionFilter = mcVersion?.trim() || undefined
  const loaderFilter = loader && loader !== 'vanilla' ? loader : undefined
  const accepted = acceptedModLoaders(loaderFilter)
  const baseParams: Record<string, string> = {}
  if (versionFilter) baseParams.gameVersion = versionFilter
  const loaderId = curseForgeLoaderId(loaderFilter)
  if (loaderId !== undefined) baseParams.modLoaderType = String(loaderId)

  const result: ResourceVersion[] = []
  const seen = new Set<string>()
  let rawOffset = 0
  let total: number | null = null

  for (let page = 0; page < MAX_VERSION_PAGES; page += 1) {
    const data = await requestJson<RawFilesResponse>(
      `/mods/${encodeURIComponent(projectId)}/files`,
      {
        ...baseParams,
        index: String(rawOffset),
        pageSize: String(VERSION_PAGE_SIZE),
      },
    )
    const raw = Array.isArray(data.data) ? (data.data as RawFile[]) : []
    if (typeof data.pagination?.totalCount === 'number') {
      total = data.pagination.totalCount
    }
    if (raw.length === 0) break

    for (const rawFile of raw) {
      const version = mapFile(rawFile)
      if (!version) continue
      const key = version.id.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      if (versionFilter && !version.gameVersions.includes(versionFilter)) continue
      if (loaderFilter && accepted && !isModLoaderCompatible(version.loaders, loaderFilter)) {
        continue
      }
      result.push(version)
    }

    rawOffset += raw.length
    if (raw.length < VERSION_PAGE_SIZE) break
    if (total !== null && rawOffset >= total) break
  }

  return result.sort((a, b) => publishedTime(b) - publishedTime(a))
}

/** Новая версия файла должна стоять выше старой. */
function publishedTime(version: ResourceVersion): number {
  const time = version.publishedAt ? Date.parse(version.publishedAt) : Number.NaN
  return Number.isFinite(time) ? time : 0
}

function mapMod(raw: RawMod, kind: ResourceKind): ResourceSearchHit | null {
  const id = typeof raw.id === 'number' || typeof raw.id === 'string' ? String(raw.id) : ''
  const title = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (!id || !title) return null

  const gameVersions = new Set<string>()
  for (const index of Array.isArray(raw.latestFilesIndexes) ? raw.latestFilesIndexes : []) {
    if (typeof index.gameVersion === 'string' && index.gameVersion.trim()) {
      gameVersions.add(index.gameVersion.trim())
    }
  }

  const icon =
    typeof raw.logo?.thumbnailUrl === 'string'
      ? raw.logo.thumbnailUrl
      : typeof raw.logo?.url === 'string'
        ? raw.logo.url
        : undefined

  return {
    source: 'curseforge',
    kind,
    projectId: id,
    slug: typeof raw.slug === 'string' && raw.slug ? raw.slug : id,
    title,
    description: typeof raw.summary === 'string' ? raw.summary : '',
    author:
      Array.isArray(raw.authors) && typeof raw.authors[0]?.name === 'string'
        ? raw.authors[0].name
        : '—',
    downloads: typeof raw.downloadCount === 'number' ? raw.downloadCount : 0,
    ...(icon ? { iconUrl: icon } : {}),
    categories: Array.isArray(raw.categories)
      ? raw.categories
          .map((category) => category.name)
          .filter((name): name is string => typeof name === 'string')
      : [],
    gameVersions: [...gameVersions],
    ...(typeof raw.dateModified === 'string' ? { updatedAt: raw.dateModified } : {}),
  }
}

function extractSha1(hashes: unknown): string | undefined {
  if (!Array.isArray(hashes)) return undefined
  for (const raw of hashes as RawFileHash[]) {
    if (!raw || typeof raw !== 'object') continue
    const algo = raw.algo
    const isSha1 = algo === 1 || algo === '1' || (typeof algo === 'string' && /sha-?1/i.test(algo))
    if (!isSha1) continue
    if (typeof raw.value === 'string' && /^[0-9a-f]{40}$/i.test(raw.value.trim())) {
      return raw.value.trim().toLowerCase()
    }
  }
  return undefined
}

function mapFile(raw: RawFile): ResourceVersion | null {
  const id = typeof raw.id === 'number' || typeof raw.id === 'string' ? String(raw.id) : ''
  const fileName = typeof raw.fileName === 'string' ? raw.fileName.trim() : ''
  if (!id || !fileName) return null

  const versions: string[] = []
  const loaderSet = new Set<LoaderType>()
  for (const value of Array.isArray(raw.gameVersions) ? raw.gameVersions : []) {
    if (typeof value !== 'string') continue
    const token = value.trim()
    if (!token) continue
    if (/^\d+(?:\.\d+)+/.test(token) || /^\d{2}\.\d+/.test(token)) {
      if (!versions.includes(token)) versions.push(token)
    } else {
      const loader = normalizeLoaderToken(token)
      if (loader && loader !== 'vanilla') loaderSet.add(loader)
    }
  }

  const downloadUrl = validateCurseForgeDownloadUrl(raw.downloadUrl, id, fileName) ?? undefined
  if (typeof raw.downloadUrl === 'string' && raw.downloadUrl.trim() && !downloadUrl) {
    logger.warn(`CurseForge: отклонена небезопасная ссылка на файл ${id}`)
  }
  const sha1 = extractSha1(raw.hashes)
  const fileSize =
    typeof raw.fileLength === 'number' && Number.isFinite(raw.fileLength) && raw.fileLength > 0
      ? raw.fileLength
      : undefined

  return {
    id,
    name:
      typeof raw.displayName === 'string' && raw.displayName.trim()
        ? raw.displayName.trim()
        : fileName,
    versionNumber: fileName,
    gameVersions: versions,
    loaders: [...loaderSet],
    downloads: 0,
    ...(typeof raw.fileDate === 'string' ? { publishedAt: raw.fileDate } : {}),
    fileName,
    ...(fileSize !== undefined ? { fileSize } : {}),
    ...(sha1 ? { sha1 } : {}),
    ...(downloadUrl ? { downloadUrl } : {}),
  }
}

const ALLOWED_CDN_HOSTS = new Set([
  'forgecdn.net',
  'edge.forgecdn.net',
  'media.forgecdn.net',
  'mediafilez.forgecdn.net',
  'cdn.curseforge.com',
])

/**
 * CurseForge не всегда отдаёт downloadUrl, а подставлять ссылку наугад
 * опасно. Принимаем только http(s) со ссылкой на доверенный CDN, где путь
 * соответствует ожидаемому файлу или его числовому ID.
 */
function validateCurseForgeDownloadUrl(
  rawUrl: unknown,
  fileId: string,
  fileName: string,
): string | null {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null
  let url: URL
  try {
    url = new URL(rawUrl.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (url.username || url.password) return null
  const host = url.hostname.toLowerCase()
  if (!ALLOWED_CDN_HOSTS.has(host) && !host.endsWith('.forgecdn.net')) return null

  let pathname = url.pathname
  try {
    pathname = decodeURIComponent(pathname)
  } catch {
    // Оставляем как есть — проверка ниже всё равно отклонит подозрительные пути.
  }
  if (pathname.includes('\\') || pathname.includes('..')) return null
  const segments = pathname.split('/').filter(Boolean)
  if (segments.some((segment) => segment === '.' || segment === '..')) return null

  const numericId = Number(fileId)
  const filesIndex = segments.findIndex((segment) => segment.toLowerCase() === 'files')
  let idMatches = false
  if (filesIndex >= 0) {
    const first = segments[filesIndex + 1] ?? ''
    const second = segments[filesIndex + 2] ?? ''
    if (/^\d+$/.test(first)) {
      if (/^\d+$/.test(second)) {
        if (Number.isFinite(numericId) && numericId > 0) {
          const folder = String(Math.floor(numericId / 1000))
          const suffix = String(numericId % 1000).padStart(3, '0')
          idMatches = Number(first) === Number(folder) && Number(second) === Number(suffix)
        }
      } else if (Number.isFinite(numericId) && Number(first) === numericId) {
        idMatches = true
      }
    }
  }

  const lastSegment = segments[segments.length - 1] ?? ''
  const expectedName = fileName.trim().toLowerCase()
  const nameMatches =
    expectedName.length > 0 && lastSegment.toLowerCase() === expectedName.toLowerCase()
  if (!idMatches && !nameMatches) return null
  return url.toString()
}

const projectKindCache = new Map<string, ResourceKind | null>()

/** Определяет класс проекта CurseForge по ID (для выбора папки в сборке). */
export async function fetchCurseForgeProjectKind(
  rawProjectId: string,
): Promise<ResourceKind | null> {
  const projectId = rawProjectId.trim()
  if (!projectId) return null
  const cached = projectKindCache.get(projectId)
  if (cached !== undefined) return cached

  try {
    const data = await requestJson<{ data?: unknown }>(`/mods/${encodeURIComponent(projectId)}`, {})
    const raw =
      data.data && typeof data.data === 'object' ? (data.data as Record<string, unknown>) : null
    const classIdRaw = raw?.classId
    const classId =
      typeof classIdRaw === 'number'
        ? classIdRaw
        : typeof classIdRaw === 'string' && /^\d+$/.test(classIdRaw.trim())
          ? Number(classIdRaw.trim())
          : NaN
    const kind = Number.isFinite(classId) ? (KIND_BY_CLASS_ID.get(classId) ?? null) : null
    projectKindCache.set(projectId, kind)
    return kind
  } catch (error) {
    logger.warn(`Не удалось определить тип проекта CurseForge ${projectId}`, error)
    return null
  }
}

/** Скачивает конкретный файл CurseForge (используется установкой). */
export async function fetchCurseForgeFile(
  projectId: string,
  fileId: string,
): Promise<ResourceVersion> {
  const data = await requestJson<{ data?: unknown }>(
    `/mods/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}`,
    {},
  )
  const raw = data.data && typeof data.data === 'object' ? (data.data as RawFile) : null
  const version = raw ? mapFile(raw) : null
  if (!version) {
    throw new AppException('DOWNLOAD_FAILED', 'CurseForge не вернул файл версии.')
  }
  if (typeof raw?.downloadUrl === 'string' && raw.downloadUrl.trim() && !version.downloadUrl) {
    throw new AppException(
      'DOWNLOAD_FAILED',
      'CurseForge вернул небезопасную или чужую ссылку на файл.',
    )
  }
  return version
}
