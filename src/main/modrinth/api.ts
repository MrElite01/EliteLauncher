import fs from 'node:fs/promises'
import path from 'node:path'
import type { LoaderType } from '@shared/types/instance'
import { LOADER_TYPES } from '@shared/types/instance'
import type {
  ModCompatibilityResult,
  ModDependencyCheck,
  ModInstallProgress,
  ModInstallResult,
  ModInstallSkip,
  ModrinthSearchHit,
  ModrinthSearchResponse,
} from '@shared/types/modrinth'
import { instancePath, readInstanceById } from '../instances/instanceScanner'
import { downloadFile, fetchJson } from '../minecraft/download'
import { DownloadCancelledError, type DownloadControl } from '../minecraft/downloadControl'
import { AppException } from '../utils/ipc'

const MODRINTH_API = 'https://api.modrinth.com/v2'
const MAX_DEPENDENCIES = 30

interface RawSearchHit {
  project_id?: unknown
  slug?: unknown
  title?: unknown
  description?: unknown
  author?: unknown
  downloads?: unknown
  icon_url?: unknown
  categories?: unknown
  versions?: unknown
  client_side?: unknown
  server_side?: unknown
}

interface RawSearchResponse {
  hits?: unknown
  total_hits?: unknown
  offset?: unknown
  limit?: unknown
}

interface RawProject {
  id?: unknown
  slug?: unknown
  title?: unknown
}

interface RawFile {
  url?: unknown
  filename?: unknown
  primary?: unknown
  size?: unknown
  hashes?: { sha1?: unknown }
}

interface RawDependency {
  version_id?: unknown
  project_id?: unknown
  dependency_type?: unknown
}

interface RawVersion {
  id?: unknown
  project_id?: unknown
  name?: unknown
  version_number?: unknown
  game_versions?: unknown
  loaders?: unknown
  files?: unknown
  dependencies?: unknown
}

interface ResolvedVersion {
  id: string
  projectId: string
  name: string
  gameVersions: string[]
  loaders: string[]
  files: RawFile[]
  dependencies: RawDependency[]
}

interface InstallTarget {
  projectId: string
  title: string
  version: ResolvedVersion
}

export type ModProgressReporter = (progress: ModInstallProgress) => void

/** Поиск модов. Фильтры по версиям MC и загрузчикам необязательны и множественные. */
export async function searchMods(raw: unknown): Promise<ModrinthSearchResponse> {
  const request = validateSearchRequest(raw)
  const facets: string[][] = [['project_type:mod']]
  if (request.loaders.length > 0) {
    const categories = new Set<string>()
    for (const loader of request.loaders) {
      if (loader === 'vanilla') continue
      categories.add(loader)
      // Quilt-профили запускают Fabric-моды, поэтому показываем оба варианта.
      if (loader === 'quilt') categories.add('fabric')
    }
    if (categories.size > 0) {
      facets.push([...categories].map((category) => `categories:${category}`))
    }
  }
  if (request.mcVersions.length > 0) {
    facets.push(request.mcVersions.map((version) => `versions:${version}`))
  }

  const params = new URLSearchParams({
    query: request.query,
    limit: String(request.limit),
    offset: String(request.offset),
    index: 'relevance',
    facets: JSON.stringify(facets),
  })

  const data = await fetchJson<RawSearchResponse>([`${MODRINTH_API}/search?${params.toString()}`])
  const rawHits = Array.isArray(data.hits) ? (data.hits as RawSearchHit[]) : []

  return {
    hits: rawHits.map(mapSearchHit).filter((hit): hit is ModrinthSearchHit => hit !== null),
    totalHits: typeof data.total_hits === 'number' ? data.total_hits : rawHits.length,
    offset: typeof data.offset === 'number' ? data.offset : request.offset,
    limit: typeof data.limit === 'number' ? data.limit : request.limit,
  }
}

/** Проверяет совместимость мода с версией и собирает обязательные зависимости. */
export async function inspectMod(
  rawInstanceId: unknown,
  rawProject: unknown,
): Promise<ModCompatibilityResult> {
  const instanceId = requireString(rawInstanceId, 'Некорректный идентификатор версии.')
  const projectQuery = requireString(rawProject, 'Не указан мод для установки.')
  const instance = await readInstanceById(instanceId)
  if (!instance) throw new AppException('INSTANCES_FAILED', 'Версия не найдена.')

  const project = await fetchJson<RawProject>([
    `${MODRINTH_API}/project/${encodeURIComponent(projectQuery)}`,
  ])
  const projectId = requireString(project.id, 'Modrinth не вернул ID проекта.')
  const projectTitle =
    typeof project.title === 'string' && project.title.trim() ? project.title.trim() : projectQuery
  const projectSlug = typeof project.slug === 'string' ? project.slug : ''
  const duplicate = (instance.modFiles ?? []).find((file) =>
    fileBelongsToProject(file, projectSlug, projectId),
  )

  const loaders = loaderFilter(instance.loader)
  const baseVersion = await resolveVersion(projectId, instance.mcVersion, loaders)
  const compatible = Boolean(baseVersion && isCompatible(baseVersion, instance.mcVersion, loaders))

  const dependencies: ModDependencyCheck[] = []
  if (baseVersion) {
    const seen = new Set<string>([projectId])
    const titleCache = new Map<string, string>([[projectId, projectTitle]])

    const walk = async (version: ResolvedVersion, depth: number): Promise<void> => {
      if (depth > MAX_DEPENDENCIES || dependencies.length >= MAX_DEPENDENCIES) return
      for (const dependency of version.dependencies) {
        if (dependency.dependency_type !== 'required') continue
        let dependencyProjectId =
          typeof dependency.project_id === 'string' ? dependency.project_id : ''
        const dependencyVersionId =
          typeof dependency.version_id === 'string' ? dependency.version_id : undefined

        if (!dependencyProjectId && dependencyVersionId) {
          const rawVersion = await fetchVersion(dependencyVersionId).catch(() => null)
          dependencyProjectId = rawVersion?.projectId ?? ''
        }
        if (!dependencyProjectId || seen.has(dependencyProjectId)) continue
        seen.add(dependencyProjectId)

        let dependencyTitle = titleCache.get(dependencyProjectId)
        if (!dependencyTitle) {
          const rawProject = await fetchJson<RawProject>([
            `${MODRINTH_API}/project/${encodeURIComponent(dependencyProjectId)}`,
          ]).catch(() => null)
          dependencyTitle =
            rawProject && typeof rawProject.title === 'string' && rawProject.title.trim()
              ? rawProject.title.trim()
              : dependencyProjectId
          titleCache.set(dependencyProjectId, dependencyTitle)
        }

        const dependencyVersion = await resolveVersion(
          dependencyProjectId,
          instance.mcVersion,
          loaders,
          dependencyVersionId,
        )
        dependencies.push({
          projectId: dependencyProjectId,
          title: dependencyTitle,
          compatible: Boolean(dependencyVersion),
        })
        if (dependencyVersion) await walk(dependencyVersion, depth + 1)
      }
    }

    await walk(baseVersion, 0)
  }

  return {
    projectId,
    title: projectTitle,
    instanceId,
    instanceName: instance.name,
    mcVersion: instance.mcVersion,
    loader: instance.loader,
    compatible,
    ...(compatible ? {} : { reason: `Нет версии для ${instance.loader} ${instance.mcVersion}.` }),
    ...(duplicate ? { duplicate } : {}),
    dependencies,
  }
}

/**
 * Устанавливает проект Modrinth и обязательные зависимости в .minecraft/mods.
 * Сначала резолвит дерево версий, затем скачивает файлы с общим прогрессом.
 */
export async function installMod(
  rawInstanceId: unknown,
  rawProject: unknown,
  rawOptions: unknown = {},
  report: ModProgressReporter = () => undefined,
  control?: DownloadControl,
): Promise<ModInstallResult> {
  const options =
    rawOptions && typeof rawOptions === 'object' && !Array.isArray(rawOptions)
      ? (rawOptions as Record<string, unknown>)
      : {}
  // Без явного «Всё равно установить» версия обязана подходить версии игры
  // и загрузчику — и для корневого мода, и для зависимостей.
  const force = options.force === true
  const versionId =
    typeof options.versionId === 'string' && options.versionId.trim()
      ? options.versionId.trim()
      : undefined
  const instanceId = requireString(rawInstanceId, 'Некорректный идентификатор версии.')
  const projectQuery = requireString(rawProject, 'Не указан мод для установки.')
  const instance = await readInstanceById(instanceId)
  if (!instance) throw new AppException('INSTANCES_FAILED', 'Версия не найдена.')

  const project = await fetchJson<RawProject>([
    `${MODRINTH_API}/project/${encodeURIComponent(projectQuery)}`,
  ])
  const projectId = requireString(project.id, 'Modrinth не вернул ID проекта.')
  const projectTitle =
    typeof project.title === 'string' && project.title.trim() ? project.title.trim() : projectQuery
  const projectSlug = typeof project.slug === 'string' ? project.slug : ''

  report({
    instanceId,
    projectId,
    title: projectTitle,
    stage: 'resolving',
    percent: 2,
    installedFiles: 0,
    totalFiles: 0,
  })

  const loaders = loaderFilter(instance.loader)
  const targets: InstallTarget[] = []
  const skipped: ModInstallSkip[] = []
  const seen = new Set<string>()

  const resolve = async (
    dependencyProjectId: string,
    dependencyVersionId?: string,
    depth = 0,
    allowIncompatible = false,
  ): Promise<void> => {
    if (depth > MAX_DEPENDENCIES || targets.length >= MAX_DEPENDENCIES) return
    if (seen.has(dependencyProjectId)) return
    seen.add(dependencyProjectId)

    const version = await resolveVersion(
      dependencyProjectId,
      instance.mcVersion,
      loaders,
      dependencyVersionId,
      allowIncompatible,
    )
    if (!version) {
      skipped.push({
        projectId: dependencyProjectId,
        title: dependencyProjectId,
        reason: `Нет версии для ${instance.loader} ${instance.mcVersion}`,
      })
      return
    }

    targets.push({
      projectId: dependencyProjectId,
      title: version.name,
      version,
    })
    report({
      instanceId,
      projectId,
      title: projectTitle,
      stage: 'resolving',
      percent: Math.min(25, 3 + targets.length * 2),
      detail: version.name,
      installedFiles: 0,
      totalFiles: targets.length,
    })

    for (const dependency of version.dependencies) {
      if (dependency.dependency_type !== 'required') continue
      const dependencyProject =
        typeof dependency.project_id === 'string' ? dependency.project_id : null
      const dependencyVersion =
        typeof dependency.version_id === 'string' ? dependency.version_id : undefined

      if (dependencyProject) {
        await resolve(dependencyProject, dependencyVersion, depth + 1, allowIncompatible)
      } else if (dependencyVersion) {
        const rawVersion = await fetchVersion(dependencyVersion).catch(() => null)
        if (rawVersion?.projectId) {
          await resolve(rawVersion.projectId, dependencyVersion, depth + 1, allowIncompatible)
        }
      }
    }
  }

  await resolve(projectId, versionId, 0, force)

  const rootTarget = targets.find((target) => target.projectId === projectId)
  if (!rootTarget) {
    throw new AppException(
      'INSTANCES_FAILED',
      `Для ${projectTitle} нет версии под ${instance.loader} ${instance.mcVersion}.`,
    )
  }

  const modsDirectory = path.join(instancePath(instanceId), '.minecraft', 'mods')
  await fs.mkdir(modsDirectory, { recursive: true })

  const installed: ModInstallResult['installed'] = []
  const totalFiles = targets.length
  const totalBytes = targets.reduce((sum, target) => {
    const file = chooseFile(target.version.files)
    return sum + (file?.size && file.size > 0 ? file.size : 0)
  }, 0)
  let downloadedBytes = 0
  const existingMods = (instance.modFiles ?? []).map((name) => name.toLowerCase())
  const plannedTargets = new Set<string>()

  for (let index = 0; index < targets.length; index += 1) {
    if (control?.cancelled) throw new DownloadCancelledError()
    const target = targets[index]
    if (!target) continue
    const file = chooseFile(target.version.files)
    if (!file) {
      skipped.push({
        projectId: target.projectId,
        title: target.title,
        reason: 'Нет .jar файла в версии Modrinth.',
      })
      continue
    }

    let fileName = sanitizeJarName(path.basename(file.filename))
    if (!fileName) {
      skipped.push({
        projectId: target.projectId,
        title: target.title,
        reason: 'Некорректное имя файла в версии Modrinth.',
      })
      continue
    }
    const existingPath = path.join(modsDirectory, fileName)
    const existingStat = await fs.stat(existingPath).catch(() => null)
    const ownFile = fileBelongsToProject(fileName, projectSlug, target.projectId)
    if (plannedTargets.has(fileName.toLowerCase()) || (existingStat && !ownFile)) {
      // Не перезаписываем чужой мод с тем же именем: добавляем суффикс проекта.
      const extension = path.extname(fileName)
      const base = fileName.slice(0, fileName.length - extension.length)
      fileName = `${base}-${target.projectId.slice(0, 8)}${extension}`
    }
    plannedTargets.add(fileName.toLowerCase())
    const targetPath = path.join(modsDirectory, fileName)

    report({
      instanceId,
      projectId,
      title: target.title,
      stage: 'downloading',
      percent: (index / totalFiles) * 100,
      detail: fileName,
      installedFiles: index,
      totalFiles,
      ...(totalBytes > 0 ? { downloadedBytes, totalBytes } : {}),
    })

    let receivedBytes = 0
    try {
      await downloadFile([file.url], targetPath, {
        expectedSha1: file.sha1,
        expectedSize: file.size,
        ...(control ? { control } : {}),
        onProgress: (received, total) => {
          receivedBytes = received
          const fraction = total > 0 ? received / total : 0
          const current = downloadedBytes + received
          report({
            instanceId,
            projectId,
            title: target.title,
            stage: 'downloading',
            percent: ((index + fraction) / totalFiles) * 100,
            detail: fileName,
            installedFiles: index,
            totalFiles,
            ...(totalBytes > 0
              ? { downloadedBytes: current, totalBytes: Math.max(totalBytes, current) }
              : {}),
          })
        },
      })
      downloadedBytes += file.size && file.size > 0 ? file.size : receivedBytes
      installed.push({ projectId: target.projectId, title: target.title, fileName })
      if (target.projectId === projectId) {
        // Обновление мода: старая версия того же проекта не должна оставаться
        // рядом с новой (иначе игра увидит два jar одного мода).
        const oldNames = new Set([...existingMods, ...(instance.modFiles ?? [])])
        for (const oldName of oldNames) {
          if (oldName.toLowerCase() === fileName.toLowerCase()) continue
          if (!fileBelongsToProject(oldName, projectSlug, projectId)) continue
          await fs.rm(path.join(modsDirectory, oldName), { force: true }).catch(() => undefined)
        }
      }
    } catch (error) {
      if (control?.cancelled) throw new DownloadCancelledError()
      if (target.projectId === projectId) throw error
      skipped.push({
        projectId: target.projectId,
        title: target.title,
        reason: error instanceof Error ? error.message : String(error),
      })
    }
  }

  report({
    instanceId,
    projectId,
    title: projectTitle,
    stage: 'done',
    percent: 100,
    detail: `Установлено файлов: ${installed.length}`,
    installedFiles: installed.length,
    totalFiles,
    ...(totalBytes > 0 ? { downloadedBytes: totalBytes, totalBytes } : {}),
  })

  return { installed, skipped }
}

async function resolveVersion(
  projectId: string,
  mcVersion: string,
  loaders: string[],
  preferredVersionId?: string,
  acceptIncompatible = false,
): Promise<ResolvedVersion | null> {
  if (preferredVersionId) {
    // Ошибка загрузки выбранной версии/зависимости не должна срывать установку:
    // пробуем подобрать совместимую версию из списка проекта.
    const preferred = await fetchVersion(preferredVersionId).catch(() => null)
    if (preferred && (acceptIncompatible || isCompatible(preferred, mcVersion, loaders))) {
      return preferred
    }
  }

  const findVersion = async (params: URLSearchParams | null): Promise<ResolvedVersion | null> => {
    const query = params ? `?${params.toString()}` : ''
    const versions = await fetchJson<unknown>([
      `${MODRINTH_API}/project/${encodeURIComponent(projectId)}/version${query}`,
    ])
    if (!Array.isArray(versions)) return null

    for (const raw of versions as RawVersion[]) {
      const version = mapVersion(raw)
      if (version && (acceptIncompatible || isCompatible(version, mcVersion, loaders))) {
        return version
      }
    }
    return null
  }

  const params = new URLSearchParams({
    loaders: JSON.stringify(loaders),
    game_versions: JSON.stringify([mcVersion]),
  })
  const compatible = await findVersion(params)
  if (compatible || !acceptIncompatible) return compatible

  // «Всё равно установить»: если совместимой версии нет, берём последнюю
  // версию проекта — сначала для того же загрузчика, затем любую.
  const loadersOnly = new URLSearchParams({ loaders: JSON.stringify(loaders) })
  return (await findVersion(loadersOnly)) ?? (await findVersion(null))
}

/** Есть ли у проекта на Modrinth версия под эту версию игры и загрузчик. */
export async function hasCompatibleModVersion(
  projectId: string,
  mcVersion: string,
  loader: LoaderType,
): Promise<boolean> {
  const version = await resolveVersion(projectId, mcVersion.trim(), loaderFilter(loader))
  return Boolean(version && chooseFile(version.files))
}

async function fetchVersion(versionId: string): Promise<ResolvedVersion | null> {
  const raw = await fetchJson<RawVersion>([
    `${MODRINTH_API}/version/${encodeURIComponent(versionId)}`,
  ])
  return mapVersion(raw)
}

function mapVersion(raw: RawVersion): ResolvedVersion | null {
  if (typeof raw.id !== 'string' || typeof raw.project_id !== 'string') return null
  const files = Array.isArray(raw.files) ? (raw.files as RawFile[]) : []
  const dependencies = Array.isArray(raw.dependencies) ? (raw.dependencies as RawDependency[]) : []

  return {
    id: raw.id,
    projectId: raw.project_id,
    name:
      typeof raw.name === 'string' && raw.name.trim()
        ? raw.name.trim()
        : typeof raw.version_number === 'string'
          ? raw.version_number
          : raw.id,
    gameVersions: Array.isArray(raw.game_versions)
      ? raw.game_versions.filter((value): value is string => typeof value === 'string')
      : [],
    loaders: Array.isArray(raw.loaders)
      ? raw.loaders.filter((value): value is string => typeof value === 'string')
      : [],
    files,
    dependencies,
  }
}

function isCompatible(version: ResolvedVersion, mcVersion: string, loaders: string[]): boolean {
  return (
    version.gameVersions.includes(mcVersion) &&
    version.loaders.some((loader) => loaders.includes(loader))
  )
}

function chooseFile(files: RawFile[]): {
  url: string
  filename: string
  size?: number
  sha1?: string
} | null {
  const usable = files.filter(
    (file) =>
      typeof file.url === 'string' &&
      typeof file.filename === 'string' &&
      /\.jar$/i.test(file.filename),
  )
  const file = usable.find((item) => item.primary === true) ?? usable[0]
  const url = typeof file?.url === 'string' ? file.url : ''
  const filename = typeof file?.filename === 'string' ? file.filename : ''
  if (!url || !filename) return null
  return {
    url,
    filename,
    size: typeof file?.size === 'number' ? file.size : undefined,
    sha1: typeof file?.hashes?.sha1 === 'string' ? file.hashes.sha1 : undefined,
  }
}

function mapSearchHit(raw: RawSearchHit): ModrinthSearchHit | null {
  if (typeof raw.project_id !== 'string' || typeof raw.title !== 'string') return null
  return {
    projectId: raw.project_id,
    slug: typeof raw.slug === 'string' ? raw.slug : raw.project_id,
    title: raw.title,
    description: typeof raw.description === 'string' ? raw.description : '',
    author: typeof raw.author === 'string' && raw.author ? raw.author : '—',
    downloads: typeof raw.downloads === 'number' ? raw.downloads : 0,
    iconUrl: typeof raw.icon_url === 'string' && raw.icon_url ? raw.icon_url : undefined,
    categories: Array.isArray(raw.categories)
      ? raw.categories.filter((value): value is string => typeof value === 'string')
      : [],
    versions: Array.isArray(raw.versions)
      ? raw.versions.filter((value): value is string => typeof value === 'string')
      : [],
    clientSide: typeof raw.client_side === 'string' ? raw.client_side : undefined,
    serverSide: typeof raw.server_side === 'string' ? raw.server_side : undefined,
  }
}

function validateSearchRequest(raw: unknown): {
  query: string
  mcVersions: string[]
  loaders: LoaderType[]
  limit: number
  offset: number
} {
  const data =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const query = typeof data.query === 'string' ? data.query.trim().slice(0, 100) : ''
  const mcVersions = uniqueStrings(data.mcVersions, 64).map((version) => version.trim())
  const loaders = Array.isArray(data.loaders)
    ? data.loaders.filter((value): value is LoaderType => isLoader(value)).slice(0, 8)
    : []
  const limit = clamp(Number(data.limit) || 20, 1, 30)
  const offset = clamp(Number(data.offset) || 0, 0, 10_000)

  for (const version of mcVersions) {
    if (!/^[0-9A-Za-z][0-9A-Za-z._+-]{0,31}$/.test(version)) {
      throw new AppException('VALIDATION_FAILED', 'Некорректная версия Minecraft.')
    }
  }

  return {
    query,
    mcVersions,
    loaders: [...new Set(loaders)],
    limit,
    offset,
  }
}

function uniqueStrings(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return []
  const result: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    result.push(trimmed)
    if (result.length >= limit) break
  }
  return result
}

function loaderFilter(loader: LoaderType): string[] {
  return loader === 'quilt' ? ['quilt', 'fabric'] : [loader]
}

/**
 * Имя файла мода принадлежит проекту: slug/id должен быть отдельным токеном
 * в начале или конце имени, а не произвольной подстрокой.
 */
function fileBelongsToProject(fileName: string, slug: string, projectId: string): boolean {
  const base = fileName
    .toLowerCase()
    .replace(/\.jar$/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (!base) return false
  for (const rawToken of [slug, projectId]) {
    const token = rawToken
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
    if (!token) continue
    if (base === token) return true
    if (base.startsWith(`${token}-`) || base.endsWith(`-${token}`)) return true
  }
  return false
}

function sanitizeJarName(value: string): string | null {
  const name = path.basename(value).trim()
  if (!name || name === '.' || name === '..') return null
  if (!/\.jar$/i.test(name)) return null
  const clean = [...name]
    .map((char) => (char.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(char) ? '_' : char))
    .join('')
  return clean.length > 200 ? `${clean.slice(0, 196)}.jar` : clean
}

function isLoader(value: unknown): value is LoaderType {
  return typeof value === 'string' && (LOADER_TYPES as readonly string[]).includes(value)
}

function requireString(value: unknown, message: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppException('VALIDATION_FAILED', message)
  }
  return value.trim()
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(Math.round(value), min), max)
}
