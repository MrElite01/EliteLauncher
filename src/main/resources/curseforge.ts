import type { LoaderType } from '@shared/types/instance'
import type { ResourceKind, ResourceSearchHit, ResourceVersion } from '@shared/types/modrinth'
import { getSettings } from '../store/settings'
import { logger } from '../utils/logger'
import { AppException } from '../utils/ipc'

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
const REQUEST_TIMEOUT_MS = 20_000
const MIRROR_ATTEMPTS = 4
const USER_AGENT = 'EliteLauncher/0.3.5 (+resource-library)'

const CLASS_IDS: Record<ResourceKind, number> = {
  mod: 6,
  resourcepack: 12,
  shader: 6552,
  modpack: 4471,
}

const LOADER_IDS: Record<Exclude<LoaderType, 'vanilla'>, number> = {
  forge: 1,
  fabric: 4,
  quilt: 5,
  neoforge: 6,
}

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

interface RawFile {
  id?: unknown
  displayName?: unknown
  fileName?: unknown
  fileDate?: unknown
  fileLength?: unknown
  downloadUrl?: unknown
  gameVersions?: unknown
  releaseType?: unknown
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
          await wait(400 * attempt)
          continue
        }
        logger.warn(`CurseForge (${endpoint.name}): ошибка сети`, error)
        break
      }

      if (response.ok) {
        try {
          return (await response.json()) as T
        } catch (error) {
          lastError = error
          if (attempt < endpoint.attempts) {
            await wait(400 * attempt)
            continue
          }
          logger.warn(`CurseForge (${endpoint.name}): некорректный ответ`, error)
          break
        }
      }

      lastStatus = response.status
      if (response.status === 403) {
        sawForbidden = true
        logger.warn(`CurseForge (${endpoint.name}): 403 Forbidden`)
        break
      }
      if (response.status === 400 || response.status === 404) {
        throw new AppException(
          'DOWNLOAD_FAILED',
          response.status === 404
            ? 'Ресурс CurseForge не найден.'
            : 'CurseForge отклонил параметры запроса.',
        )
      }
      if ((response.status === 429 || response.status >= 500) && attempt < endpoint.attempts) {
        await wait(400 * attempt)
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
  if (lastStatus !== null) {
    throw new AppException('DOWNLOAD_FAILED', `CurseForge ответил ошибкой ${lastStatus}.`)
  }
  throw new AppException(
    'DOWNLOAD_FAILED',
    'Не удалось подключиться к CurseForge. Проверьте интернет или укажите API-ключ в настройках.',
    lastError instanceof Error ? lastError.message : lastError ? String(lastError) : undefined,
  )
}

/** Поиск проекта в CurseForge. */
export async function searchCurseForge(params: CurseForgeSearchParams): Promise<{
  hits: ResourceSearchHit[]
  totalHits: number
}> {
  const search: Record<string, string> = {
    gameId: String(MINECRAFT_GAME_ID),
    classId: String(CLASS_IDS[params.kind]),
    index: String(params.offset),
    pageSize: String(params.limit),
    sortField: '2',
    sortOrder: 'desc',
  }
  if (params.query.trim()) search.searchFilter = params.query.trim()
  const gameVersion = params.mcVersions[0]
  if (gameVersion) search.gameVersion = gameVersion
  // Фильтр по загрузчику имеет смысл только для модов и сборок и работает
  // вместе с gameVersion; ресурспаки и шейдеры от загрузчика не зависят.
  const supportsLoader = params.kind === 'mod' || params.kind === 'modpack'
  const loader = supportsLoader ? params.loaders.find((value) => value !== 'vanilla') : undefined
  if (loader && gameVersion) search.modLoaderType = String(LOADER_IDS[loader])

  const data = await requestJson<RawSearchResponse>('/mods/search', search)
  const raw = Array.isArray(data.data) ? (data.data as RawMod[]) : []
  const hits = raw
    .map((item) => mapMod(item, params.kind))
    .filter((hit): hit is ResourceSearchHit => hit !== null)
    // Дополнительно проверяем версию на клиенте: даже если зеркало
    // проигнорирует параметр gameVersion, в списке не будет чужих версий.
    .filter((hit) => !gameVersion || hit.gameVersions.includes(gameVersion))
  return {
    hits,
    totalHits:
      typeof data.pagination?.totalCount === 'number' ? data.pagination.totalCount : hits.length,
  }
}

/** Список файлов (версий) проекта CurseForge. */
export async function listCurseForgeVersions(
  rawProjectId: string,
  mcVersion?: string,
  loader?: LoaderType,
): Promise<ResourceVersion[]> {
  const search: Record<string, string> = { index: '0', pageSize: '50' }
  if (mcVersion) search.gameVersion = mcVersion

  const data = await requestJson<RawFilesResponse>(
    `/mods/${encodeURIComponent(rawProjectId)}/files`,
    search,
  )
  const raw = Array.isArray(data.data) ? (data.data as RawFile[]) : []
  const acceptedLoaders =
    loader && loader !== 'vanilla' ? (loader === 'quilt' ? ['quilt', 'fabric'] : [loader]) : null

  return raw
    .map(mapFile)
    .filter((version): version is ResourceVersion => version !== null)
    .filter((version) => !mcVersion || version.gameVersions.includes(mcVersion))
    .filter(
      (version) =>
        !acceptedLoaders || version.loaders.some((value) => acceptedLoaders.includes(value)),
    )
    .sort((a, b) => publishedTime(b) - publishedTime(a))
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
    if (typeof index.gameVersion === 'string') gameVersions.add(index.gameVersion)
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

function mapFile(raw: RawFile): ResourceVersion | null {
  const id = typeof raw.id === 'number' || typeof raw.id === 'string' ? String(raw.id) : ''
  const fileName = typeof raw.fileName === 'string' ? raw.fileName : ''
  if (!id || !fileName) return null

  const versions: string[] = []
  const loaders: string[] = []
  for (const value of Array.isArray(raw.gameVersions) ? raw.gameVersions : []) {
    if (typeof value !== 'string') continue
    if (/^\d+(?:\.\d+)+/.test(value) || /^\d{2}\.\d+/.test(value)) versions.push(value)
    else loaders.push(value.toLowerCase())
  }

  const downloadUrl =
    typeof raw.downloadUrl === 'string' && raw.downloadUrl ? raw.downloadUrl : cdnUrl(id, fileName)

  return {
    id,
    name:
      typeof raw.displayName === 'string' && raw.displayName.trim()
        ? raw.displayName.trim()
        : fileName,
    versionNumber: fileName,
    gameVersions: versions,
    loaders,
    downloads: 0,
    ...(typeof raw.fileDate === 'string' ? { publishedAt: raw.fileDate } : {}),
    fileName,
    ...(typeof raw.fileLength === 'number' ? { fileSize: raw.fileLength } : {}),
    ...(downloadUrl ? { downloadUrl } : {}),
  }
}

/** CurseForge при наличии ключа отдаёт downloadUrl, но часто он пустой. */
function cdnUrl(fileId: string, fileName: string): string {
  const numeric = Number(fileId)
  if (!Number.isFinite(numeric) || numeric <= 0) return ''
  const folder = Math.floor(numeric / 1000)
  const suffix = String(numeric % 1000).padStart(3, '0')
  return `https://edge.forgecdn.net/files/${folder}/${suffix}/${encodeURIComponent(fileName)}`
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
  if (typeof raw?.downloadUrl === 'string' && raw.downloadUrl) {
    version.downloadUrl = raw.downloadUrl
  }
  return version
}
