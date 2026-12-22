import fs from 'node:fs/promises'
import path from 'node:path'
import { downloadFile, fetchJson } from '../minecraft/download'

interface ModrinthFile {
  url?: unknown
  filename?: unknown
  primary?: unknown
}

interface ModrinthDependency {
  version_id?: unknown
  project_id?: unknown
  dependency_type?: unknown
}

interface ModrinthVersion {
  id?: unknown
  project_id?: unknown
  game_versions?: unknown
  loaders?: unknown
  files?: unknown
  dependencies?: unknown
}

interface QueueItem {
  /** Slug или project ID. */
  project?: string
  /** Конкретная версия, если зависимость её указала. */
  versionId?: string
  depth: number
  topLevel: boolean
}

const MODRINTH_API = 'https://api.modrinth.com/v2'
const MAX_DEPTH = 8
const MAX_QUEUE = 100

/**
 * Скачивает строго совместимые версии модов с Modrinth и их обязательные
 * зависимости (например, Fabric API для EntityCulling/Iris).
 * Возвращает slugs, для которых не нашлось подходящей версии.
 */
export async function installOptimizationMods(
  mcVersion: string,
  loader: 'fabric' | 'quilt',
  slugs: string[],
  modsDirectory: string,
): Promise<string[]> {
  const skipped = new Set<string>()
  await fs.mkdir(modsDirectory, { recursive: true })

  const loaders = loader === 'quilt' ? ['quilt', 'fabric'] : ['fabric']
  const query =
    `game_versions=${encodeURIComponent(JSON.stringify([mcVersion]))}` +
    `&loaders=${encodeURIComponent(JSON.stringify(loaders))}`

  const queue: QueueItem[] = slugs.map((slug) => ({
    project: slug,
    depth: 0,
    topLevel: true,
  }))
  const installedProjects = new Set<string>()
  const seenVersions = new Set<string>()

  while (queue.length > 0 && installedProjects.size < MAX_QUEUE) {
    const item = queue.shift()
    if (!item || item.depth > MAX_DEPTH) continue

    try {
      let version = item.versionId ? await fetchVersion(item.versionId) : null
      if (version && !isCompatible(version, mcVersion, loaders)) version = null
      if (!version && item.project) {
        version = await resolveProjectVersion(item.project, query)
      }
      if (!version) {
        if (item.topLevel && item.project) skipped.add(item.project)
        continue
      }

      const versionId = stringValue(version.id)
      const projectId = stringValue(version.project_id) || stringValue(item.project)
      if (versionId && seenVersions.has(versionId)) continue
      if (versionId) seenVersions.add(versionId)
      if (projectId && installedProjects.has(projectId)) continue
      if (projectId) installedProjects.add(projectId)

      const file = pickFile(version)
      if (!file) {
        if (item.topLevel && item.project) skipped.add(item.project)
        continue
      }

      const filename =
        typeof file.filename === 'string' && /\.jar$/i.test(file.filename)
          ? path.basename(file.filename)
          : `${projectId || item.project || 'mod'}.jar`
      await downloadFile([file.url as string], path.join(modsDirectory, filename))

      for (const dependency of dependenciesOf(version)) {
        if (dependency.dependency_type !== 'required') continue
        const dependencyProject = stringValue(dependency.project_id)
        const dependencyVersion = stringValue(dependency.version_id)
        if (!dependencyProject && !dependencyVersion) continue
        queue.push({
          project: dependencyProject || undefined,
          versionId: dependencyVersion || undefined,
          depth: item.depth + 1,
          topLevel: false,
        })
      }
    } catch {
      if (item.topLevel && item.project) skipped.add(item.project)
    }
  }

  return [...skipped]
}

async function fetchVersion(versionId: string): Promise<ModrinthVersion | null> {
  const data = await fetchJson<ModrinthVersion>([
    `${MODRINTH_API}/version/${encodeURIComponent(versionId)}`,
  ]).catch(() => null)
  return data && typeof data === 'object' ? data : null
}

async function resolveProjectVersion(
  project: string,
  query: string,
): Promise<ModrinthVersion | null> {
  const versions = await fetchJson<unknown>([
    `${MODRINTH_API}/project/${encodeURIComponent(project)}/version?${query}`,
  ]).catch(() => null)
  if (!Array.isArray(versions) || versions.length === 0) return null
  return versions[0] as ModrinthVersion
}

function isCompatible(version: ModrinthVersion, mcVersion: string, loaders: string[]): boolean {
  const gameVersions = Array.isArray(version.game_versions)
    ? version.game_versions.filter((item): item is string => typeof item === 'string')
    : []
  const versionLoaders = Array.isArray(version.loaders)
    ? version.loaders.filter((item): item is string => typeof item === 'string')
    : []
  const gameOk = gameVersions.length === 0 || gameVersions.includes(mcVersion)
  const loaderOk =
    versionLoaders.length === 0 || versionLoaders.some((item) => loaders.includes(item))
  return gameOk && loaderOk
}

function pickFile(version: ModrinthVersion): ModrinthFile | null {
  const files = Array.isArray(version.files) ? (version.files as ModrinthFile[]) : []
  return (
    files.find((item) => item.primary === true && typeof item.url === 'string') ??
    files.find((item) => typeof item.url === 'string') ??
    null
  )
}

function dependenciesOf(version: ModrinthVersion): ModrinthDependency[] {
  return Array.isArray(version.dependencies) ? (version.dependencies as ModrinthDependency[]) : []
}

function stringValue(value: unknown): string {
  return typeof value === 'string' && value.trim() ? value.trim() : ''
}
