import fs from 'node:fs/promises'
import path from 'node:path'
import type { BuildFileEntry, BuildFileKind, Instance, LoaderType } from '@shared/types/instance'
import { LOADER_TYPES } from '@shared/types/instance'
import type {
  ModInstallProgress,
  ModInstallSkip,
  ResourceInstalledFile,
  ResourceInstallResult,
  ResourceInstallSelection,
  ResourceKind,
  ResourceSearchHit,
  ResourceSearchRequest,
  ResourceSearchResponse,
  ResourceSource,
  ResourceVersion,
  ShaderLoaderKind,
  ShaderLoaderOption,
  ShaderLoaderResult,
} from '@shared/types/modrinth'
import { RESOURCE_KINDS, RESOURCE_SOURCES, SHADER_LOADER_KINDS } from '@shared/types/modrinth'
import { normalizeLanguage, type Language } from '@shared/constants'
import { instancePath, readInstanceById } from '../instances/instanceScanner'
import { isQuitting } from '../app-state'
import { addInstanceBuild } from '../instances/builds'
import { readZipEntryText } from '../instances/modMetadata'
import { extractZip, isZipArchive } from '../minecraft/archive'
import { downloadFile, fetchJson } from '../minecraft/download'
import {
  hasInstalledOptiFine,
  installOptiFineProfile,
  OptiFineInstallError,
} from '../minecraft/optifine'
import {
  DownloadCancelledError,
  isDownloadCancelled,
  type DownloadControl,
} from '../minecraft/downloadControl'
import { hasCompatibleModVersion, installMod } from '../modrinth/api'
import { AppException } from '../utils/ipc'
import { logger } from '../utils/logger'
import { createResourceControl, disposeResourceControl } from './controls'
import {
  fetchCurseForgeFile,
  fetchCurseForgeProjectKind,
  listCurseForgeVersions,
  searchCurseForge,
} from './curseforge'
import { hasOptiFineVersion, resolveOptiFineJar } from './optifine'
import { translateTexts } from './translate'
import { getSettings } from '../store/settings'
import { readContentMetadata } from '../instances/modMetadata'

const MODRINTH_API = 'https://api.modrinth.com/v2'
const FOLDERS: Record<Exclude<ResourceKind, 'modpack'>, string> = {
  mod: 'mods',
  resourcepack: 'resourcepacks',
  shader: 'shaderpacks',
}

type ProgressReporter = (progress: ModInstallProgress) => void

interface RawModrinthHit {
  project_id?: unknown
  slug?: unknown
  title?: unknown
  description?: unknown
  author?: unknown
  downloads?: unknown
  icon_url?: unknown
  categories?: unknown
  versions?: unknown
  date_modified?: unknown
}

interface RawModrinthSearch {
  hits?: unknown
  total_hits?: unknown
}

interface RawModrinthFile {
  url?: unknown
  filename?: unknown
  primary?: unknown
  size?: unknown
  hashes?: { sha1?: unknown }
}

interface RawModrinthVersion {
  id?: unknown
  project_id?: unknown
  name?: unknown
  version_number?: unknown
  game_versions?: unknown
  loaders?: unknown
  downloads?: unknown
  date_published?: unknown
  files?: unknown
}

/**
 * Технические метки категорий (загрузчики, разрешения текстур, названия
 * шейдерных модов), которые не нужно переводить как обычные слова.
 */
const UNTRANSLATED_CATEGORY_LABELS = new Set([
  'fabric',
  'forge',
  'neoforge',
  'quilt',
  'liteloader',
  'modloader',
  'rift',
  'iris',
  'optifine',
  'canvas',
  '16x',
  '32x',
  '48x',
  '64x',
  '128x',
  '256x',
  '512x',
])

async function localizeResourceHits(
  hits: ResourceSearchHit[],
  language: Language,
): Promise<ResourceSearchHit[]> {
  if (hits.length === 0) return hits
  try {
    const categoryLabels = Array.from(
      new Set(
        hits
          .flatMap((hit) => hit.categories)
          .filter(
            (category) =>
              typeof category === 'string' &&
              category.trim() &&
              !UNTRANSLATED_CATEGORY_LABELS.has(category.trim().toLowerCase()),
          ),
      ),
    )
    const translated = await translateTexts(
      [...categoryLabels, ...hits.map((hit) => hit.description)],
      language,
    )
    const categoryMap = new Map(
      categoryLabels.map((category, index) => [category, translated[index] ?? category]),
    )
    const descriptionOffset = categoryLabels.length
    let changed = false
    const localized = hits.map((hit, index) => {
      const description = translated[descriptionOffset + index] ?? hit.description
      const categories = hit.categories.map((category) => categoryMap.get(category) ?? category)
      const categoriesChanged = categories.some((category, i) => category !== hit.categories[i])
      if (description === hit.description && !categoriesChanged) return hit
      changed = true
      return { ...hit, description, categories }
    })
    return changed ? localized : hits
  } catch {
    return hits
  }
}

/** Поиск ресурсов в выбранном источнике. */
export async function searchResources(raw: unknown): Promise<ResourceSearchResponse> {
  const request = validateSearch(raw)
  const mcVersions = request.mcVersions
  const loaders = request.loaders
  if (request.source === 'curseforge') {
    const result = await searchCurseForge({
      kind: request.kind,
      query: request.query,
      mcVersions,
      loaders,
      limit: request.limit,
      offset: request.offset,
    })
    return {
      hits: await localizeResourceHits(result.hits, request.language),
      totalHits: result.totalHits,
      offset: request.offset,
      limit: request.limit,
    }
  }

  const projectType = MODRINTH_PROJECT_TYPES[request.kind]
  const facets: string[][] = [[`project_type:${projectType}`]]
  if (request.kind === 'mod' && loaders.length > 0) {
    const categories = new Set<string>()
    for (const loader of loaders) {
      if (loader === 'vanilla') continue
      categories.add(loader)
      if (loader === 'quilt') categories.add('fabric')
    }
    if (categories.size > 0) {
      facets.push([...categories].map((category) => `categories:${category}`))
    }
  }
  if (mcVersions.length > 0) {
    facets.push(mcVersions.map((version) => `versions:${version}`))
  }

  const params = new URLSearchParams({
    query: request.query,
    limit: String(request.limit),
    offset: String(request.offset),
    index: 'relevance',
    facets: JSON.stringify(facets),
  })
  const data = await fetchJson<RawModrinthSearch>([`${MODRINTH_API}/search?${params.toString()}`])
  const rawHits = Array.isArray(data.hits) ? (data.hits as RawModrinthHit[]) : []
  const hits = await localizeResourceHits(
    rawHits
      .map((hit) => mapModrinthHit(hit, request.kind))
      .filter((hit): hit is ResourceSearchHit => hit !== null),
    request.language,
  )
  return {
    hits,
    totalHits: typeof data.total_hits === 'number' ? data.total_hits : hits.length,
    offset: request.offset,
    limit: request.limit,
  }
}

/** Список версий проекта для выпадающего списка. */
export async function listResourceVersions(raw: unknown): Promise<ResourceVersion[]> {
  const data =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const source = parseSource(data.source)
  const projectId = requireString(data.projectId, 'Не указан ресурс.')
  const mcVersion = typeof data.mcVersion === 'string' ? data.mcVersion.trim() : ''
  const loader = isLoader(data.loader) ? data.loader : undefined

  if (source === 'curseforge') {
    return listCurseForgeVersions(projectId, mcVersion || undefined, loader)
  }

  // Принимаемые загрузчики: Quilt запускает и Fabric-моды, поэтому для него
  // запрашиваем оба варианта.
  const acceptedLoaders =
    loader && loader !== 'vanilla' ? (loader === 'quilt' ? ['quilt', 'fabric'] : [loader]) : null

  const params = new URLSearchParams()
  if (mcVersion) params.set('game_versions', JSON.stringify([mcVersion]))
  if (acceptedLoaders) params.set('loaders', JSON.stringify(acceptedLoaders))
  const query = params.toString()

  const versions = await fetchJson<unknown>([
    `${MODRINTH_API}/project/${encodeURIComponent(projectId)}/version${query ? `?${query}` : ''}`,
  ])
  if (!Array.isArray(versions)) return []
  return (versions as RawModrinthVersion[])
    .map(mapModrinthVersion)
    .filter((version): version is ResourceVersion => version !== null)
    .filter((version) => !mcVersion || version.gameVersions.includes(mcVersion))
    .filter(
      (version) =>
        !acceptedLoaders || version.loaders.some((value) => acceptedLoaders.includes(value)),
    )
    .sort((a, b) => publishedTime(b) - publishedTime(a))
    .slice(0, 100)
}

/**
 * Устанавливает выбранные ресурсы в версию. Моды Modrinth ставятся вместе
 * с обязательными зависимостями; ресурспаки и шейдеры просто скачиваются
 * в свои папки. Сборка разворачивается в текущую версию: её файлы и overrides
 * копируются в .minecraft без создания новой версии.
 */
export async function installResources(
  rawInstanceId: unknown,
  rawSelections: unknown,
  report: ProgressReporter = () => undefined,
): Promise<ResourceInstallResult> {
  const instanceId = requireString(rawInstanceId, 'Некорректный идентификатор версии.')

  const selections = normalizeSelections(rawSelections)
  const installed: ResourceInstalledFile[] = []
  const skipped: ResourceInstallResult['skipped'] = []

  // Сначала синхронно создаём контролы и показываем все выбранные ресурсы
  // сразу (в том числе снимаем паузу у возобновляемой очереди), и только
  // затем читаем версию с диска: вызывающий код получает актуальное
  // состояние ещё до первого await.
  const pending = selections.map((selection) => {
    const created = createResourceControl(instanceId, selection, report)
    const reportSelection: ProgressReporter = (progress) => created.control.progress(progress)
    created.control.progress({
      instanceId,
      projectId: selection.projectId,
      title: selection.title,
      stage: 'resolving',
      percent: 0,
      installedFiles: 0,
      totalFiles: selections.length,
    })
    return { selection, controlKey: created.key, control: created.control, reportSelection }
  })

  let instance: Instance | null
  try {
    instance = await readInstanceById(instanceId)
  } catch (error) {
    for (const { controlKey, control, selection } of pending) {
      if (!control.cancelled) {
        control.progress({
          instanceId,
          projectId: selection.projectId,
          title: selection.title,
          stage: 'cancelled',
          percent: 0,
          installedFiles: 0,
          totalFiles: selections.length,
        })
      }
      disposeResourceControl(controlKey, control)
    }
    throw error
  }
  if (!instance) {
    for (const { controlKey, control, selection } of pending) {
      if (!control.cancelled) {
        control.progress({
          instanceId,
          projectId: selection.projectId,
          title: selection.title,
          stage: 'cancelled',
          percent: 0,
          installedFiles: 0,
          totalFiles: selections.length,
        })
      }
      disposeResourceControl(controlKey, control)
    }
    throw new AppException('INSTANCES_FAILED', 'Версия не найдена.')
  }

  for (const { selection, controlKey, control, reportSelection } of pending) {
    try {
      if (control.cancelled) continue
      if (selection.kind === 'modpack') {
        const outcome = await installModpack(instanceId, selection, reportSelection, control)
        installed.push(...outcome.installed)
        skipped.push(...outcome.skipped)
        continue
      }

      if (selection.kind === 'mod' && selection.source === 'modrinth') {
        const result = await installMod(
          instanceId,
          selection.projectId,
          { versionId: selection.versionId || undefined },
          reportSelection,
          control,
        )
        for (const file of result.installed) {
          installed.push({
            source: selection.source,
            kind: selection.kind,
            projectId: file.projectId,
            title: file.title,
            fileName: file.fileName,
          })
        }
        skipped.push(...result.skipped)
        continue
      }

      const version =
        selection.source === 'modrinth'
          ? await fetchModrinthVersion(selection.versionId)
          : await fetchCurseForgeFile(selection.projectId, selection.versionId)
      if (!version) {
        skipped.push({
          projectId: selection.projectId,
          title: selection.title,
          reason: 'Версия не найдена в источнике.',
        })
        continue
      }

      // Сначала убеждаемся, что сам файл ресурса доступен: иначе нельзя
      // ставить шейдерный загрузчик ради шейдера, который не скачать.
      const fileName = safeFileName(version.fileName || `${selection.projectId}.jar`)
      const folder = FOLDERS[selection.kind]
      const directory = path.join(instancePath(instanceId), '.minecraft', folder)
      await fs.mkdir(directory, { recursive: true })

      if (!version.downloadUrl || !/^https?:\/\//i.test(version.downloadUrl)) {
        skipped.push({
          projectId: selection.projectId,
          title: selection.title,
          reason: 'Источник не отдал ссылку на файл.',
        })
        continue
      }

      // Без Iris/OptiFine в игре нет раздела шейдеров, поэтому шейдерпак
      // бесполезен сам по себе — сначала ставим подходящий шейдерный мод.
      // Терминальный этап вложенной установки не должен закрывать карточку
      // самого шейдерпака: он завершится только после скачивания.
      if (selection.kind === 'shader') {
        const nestedReport: ProgressReporter = (progress) =>
          reportSelection(
            progress.stage === 'done'
              ? { ...progress, stage: 'downloading', percent: Math.min(progress.percent, 95) }
              : progress,
          )
        const shaderLoader = await ensureShaderLoader(
          instance,
          instanceId,
          selection,
          nestedReport,
          control,
        )
        if (!shaderLoader.ok) {
          skipped.push({
            projectId: selection.projectId,
            title: selection.title,
            reason: shaderLoader.reason,
          })
          continue
        }
      }

      reportSelection({
        instanceId,
        projectId: selection.projectId,
        title: selection.title,
        stage: 'downloading',
        percent: 10,
        detail: fileName,
        installedFiles: installed.length,
        totalFiles: selections.length,
        ...(version.fileSize ? { downloadedBytes: 0, totalBytes: version.fileSize } : {}),
      })
      const targetPath = path.join(directory, fileName)
      const existedBefore = Boolean(await fs.stat(targetPath).catch(() => null))
      await downloadFile([version.downloadUrl], targetPath, {
        ...(version.sha1 ? { expectedSha1: version.sha1, verifyHash: true } : {}),
        expectedSize: version.fileSize,
        ...(control ? { control } : {}),
        onProgress: (received, total) => {
          const fraction = total > 0 ? received / total : 0
          const totalBytes = total > 0 ? total : version.fileSize
          reportSelection({
            instanceId,
            projectId: selection.projectId,
            title: selection.title,
            stage: 'downloading',
            percent: Math.round(10 + fraction * 85),
            detail: fileName,
            installedFiles: installed.length,
            totalFiles: selections.length,
            ...(totalBytes && totalBytes > 0 ? { downloadedBytes: received, totalBytes } : {}),
          })
        },
      }).catch(async (error: unknown) => {
        // Неудачная/отменённая загрузка не должна оставлять недокачанный
        // целевой файл (раньше его там не было) или осиротевший .part.
        await fs.rm(`${targetPath}.part`, { force: true }).catch(() => undefined)
        if (!existedBefore) await fs.rm(targetPath, { force: true }).catch(() => undefined)
        throw error
      })
      installed.push({
        source: selection.source,
        kind: selection.kind,
        projectId: selection.projectId,
        title: selection.title,
        fileName,
      })
    } catch (error) {
      if (control.cancelled || isDownloadCancelled(error)) {
        // Пользователь удалил загрузку из главного меню — это не сбой установки.
      } else {
        logger.warn(`Не удалось установить ресурс ${selection.title}`, error)
        skipped.push({
          projectId: selection.projectId,
          title: selection.title,
          reason: error instanceof Error ? error.message : String(error),
        })
      }
    } finally {
      if (!control.cancelled && !isQuitting()) {
        // Ресурс установлен или пропущен: убираем его из «Фоновых загрузок»
        // сразу, не дожидаясь остальных файлов очереди. При выходе из
        // лаунчера запись не трогаем: прерванная загрузка должна остаться
        // на паузе после перезапуска.
        control.progress({
          instanceId,
          projectId: selection.projectId,
          title: selection.title,
          stage: 'done',
          percent: 100,
          installedFiles: installed.length,
          totalFiles: selections.length,
        })
      }
      disposeResourceControl(controlKey, control)
    }
  }

  return { installed, skipped }
}

interface PackFileEntry {
  /** Путь внутри .minecraft, разделители — прямые слэши. */
  path: string
  downloadUrls: string[]
  sha1?: string
  fileSize?: number
}

interface PackContents {
  entries: PackFileEntry[]
  /** Папки внутри архива, которые нужно скопировать в .minecraft. */
  overrides: string[]
  skipped: ModInstallSkip[]
}

interface PackInstallOutcome {
  installed: ResourceInstalledFile[]
  skipped: ModInstallSkip[]
}

/**
 * Разворачивает сборку в уже существующую версию: скачивает архив, кладёт
 * перечисленные в манифесте файлы в .minecraft и копирует overrides поверх.
 * Новая версия не создаётся.
 */
async function installModpack(
  instanceId: string,
  selection: ResourceInstallSelection,
  report: ProgressReporter,
  control: DownloadControl,
): Promise<PackInstallOutcome> {
  if (control.cancelled) throw new DownloadCancelledError()
  const root = instancePath(instanceId)
  const minecraftDir = path.join(root, '.minecraft')
  await fs.mkdir(minecraftDir, { recursive: true })

  const version =
    selection.source === 'modrinth'
      ? await fetchModrinthVersion(selection.versionId)
      : await fetchCurseForgeFile(selection.projectId, selection.versionId)
  if (!version) throw new Error('Версия сборки не найдена в источнике.')
  if (!version.downloadUrl) throw new Error('Источник не отдал ссылку на архив сборки.')

  const tempDir = await fs.mkdtemp(path.join(root, '.modpack-'))
  const archivePath = path.join(
    tempDir,
    safeFileName(version.fileName || `${selection.projectId}.mrpack`),
  )
  const installed: ResourceInstalledFile[] = []
  const skipped: ModInstallSkip[] = []
  const buildFiles: BuildFileEntry[] = []
  const claimedPaths = new Set<string>()

  const progress = (
    stage: ModInstallProgress['stage'],
    percent: number,
    detail: string | undefined,
    installedFiles: number,
    totalFiles: number,
    bytes?: { downloaded: number; total: number },
  ): void => {
    report({
      instanceId,
      projectId: selection.projectId,
      title: selection.title,
      stage,
      percent: clamp(percent, 0, 100),
      ...(detail ? { detail } : {}),
      installedFiles,
      totalFiles,
      ...(bytes && bytes.total > 0
        ? {
            downloadedBytes: Math.max(0, Math.min(Math.round(bytes.downloaded), bytes.total)),
            totalBytes: Math.max(0, Math.round(bytes.total)),
          }
        : {}),
    })
  }

  const archiveSize = version.fileSize && version.fileSize > 0 ? version.fileSize : 0
  let archiveReceived = 0

  try {
    progress(
      'resolving',
      2,
      'Скачивание сборки…',
      0,
      1,
      archiveSize > 0 ? { downloaded: 0, total: archiveSize } : undefined,
    )
    await downloadFile([version.downloadUrl], archivePath, {
      ...(version.sha1 ? { expectedSha1: version.sha1, verifyHash: true } : {}),
      ...(version.fileSize ? { expectedSize: version.fileSize } : {}),
      control,
      onProgress: (received, total) => {
        archiveReceived = received
        const fraction = total > 0 ? Math.min(received / total, 1) : 0
        const size = total > 0 ? total : archiveSize
        progress(
          'resolving',
          2 + fraction * 8,
          'Скачивание сборки…',
          0,
          1,
          size > 0 ? { downloaded: received, total: size } : undefined,
        )
      },
    })

    const pack =
      selection.source === 'modrinth'
        ? await readModrinthPack(archivePath)
        : await readCursePack(archivePath)
    skipped.push(...pack.skipped)

    let downloadedBytes = archiveSize || archiveReceived
    const knownEntryBytes = pack.entries.reduce(
      (sum, entry) => sum + (entry.fileSize && entry.fileSize > 0 ? entry.fileSize : 0),
      0,
    )
    const totalBytes = downloadedBytes + knownEntryBytes

    const total = pack.entries.length
    for (const [index, entry] of pack.entries.entries()) {
      if (control.cancelled) throw new DownloadCancelledError()
      const target = packTargetPath(minecraftDir, entry.path)
      if (!target) {
        skipped.push({
          projectId: selection.projectId,
          title: selection.title,
          reason: `Небезопасный путь в сборке: ${entry.path}`,
        })
        continue
      }

      progress(
        'downloading',
        10 + (index / Math.max(total, 1)) * 85,
        entry.path,
        installed.length,
        total,
        totalBytes > 0
          ? { downloaded: downloadedBytes, total: Math.max(totalBytes, downloadedBytes) }
          : undefined,
      )
      let entryReceived = 0
      try {
        await downloadFile(entry.downloadUrls, target, {
          ...(entry.sha1 ? { expectedSha1: entry.sha1 } : {}),
          ...(entry.fileSize ? { expectedSize: entry.fileSize } : {}),
          verifyHash: Boolean(entry.sha1),
          control,
          onProgress: (received, size) => {
            entryReceived = received
            const fraction = size > 0 ? Math.min(received / size, 1) : 0
            const current = downloadedBytes + received
            const totalKnown = Math.max(totalBytes, current)
            progress(
              'downloading',
              10 + ((index + fraction) / Math.max(total, 1)) * 85,
              entry.path,
              installed.length,
              total,
              totalKnown > 0 ? { downloaded: current, total: totalKnown } : undefined,
            )
          },
        })
        downloadedBytes += entry.fileSize && entry.fileSize > 0 ? entry.fileSize : entryReceived
        installed.push({
          source: selection.source,
          kind: 'modpack',
          projectId: selection.projectId,
          title: selection.title,
          fileName: safeFileName(entry.path),
        })
        const stat = await fs.stat(target).catch(() => null)
        const normalized = entry.path.replaceAll('\\', '/')
        const pathKey = normalized.toLowerCase()
        if (stat?.isFile() && !claimedPaths.has(pathKey)) {
          claimedPaths.add(pathKey)
          buildFiles.push({
            path: normalized,
            kind: kindForBuildPath(normalized),
            size: stat.size,
          })
        }
      } catch (error) {
        if (control.cancelled) throw new DownloadCancelledError()
        if (entryReceived > 0) downloadedBytes += entryReceived
        skipped.push({
          projectId: selection.projectId,
          title: selection.title,
          reason: `${entry.path}: ${error instanceof Error ? error.message : String(error)}`,
        })
      }
    }

    progress(
      'downloading',
      96,
      'Распаковка overrides…',
      installed.length,
      total,
      totalBytes > 0 ? { downloaded: totalBytes, total: totalBytes } : undefined,
    )
    const overrides = await applyPackOverrides(
      archivePath,
      path.join(tempDir, 'extract'),
      minecraftDir,
      pack.overrides,
      control,
    )
    for (const file of overrides.files) {
      const pathKey = file.path.toLowerCase()
      if (claimedPaths.has(pathKey)) continue
      claimedPaths.add(pathKey)
      buildFiles.push(file)
    }
    if (installed.length === 0 && overrides.totalFiles === 0) {
      throw new Error('Сборка не содержит файлов для установки.')
    }

    // Сборка из библиотеки должна появиться в «Настройки → Сборки», чтобы её
    // можно было включать/выключать и удалять вместе с её файлами.
    await addInstanceBuild(instanceId, selection.title, buildFiles, selection.iconUrl)

    progress(
      'done',
      100,
      undefined,
      installed.length,
      total,
      totalBytes > 0 ? { downloaded: totalBytes, total: totalBytes } : undefined,
    )
    return { installed, skipped }
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** Читает modrinth.index.json: список файлов и папки overrides. */
async function readModrinthPack(archivePath: string): Promise<PackContents> {
  const text = await readZipEntryText(archivePath, 'modrinth.index.json')
  if (!text) throw new Error('В архиве нет modrinth.index.json — это не сборка Modrinth.')

  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('Не удалось прочитать modrinth.index.json.')
  }

  const root = data && typeof data === 'object' ? (data as Record<string, unknown>) : {}
  const files = Array.isArray(root.files) ? root.files : []
  const entries: PackFileEntry[] = []

  for (const raw of files) {
    if (!raw || typeof raw !== 'object') continue
    const file = raw as Record<string, unknown>
    const env =
      file.env && typeof file.env === 'object' ? (file.env as Record<string, unknown>) : {}
    if (env.client === 'unsupported') continue

    const relative = safeRelativePath(file.path)
    if (!relative) continue

    const downloads = Array.isArray(file.downloads)
      ? file.downloads.filter(
          (url): url is string => typeof url === 'string' && /^https?:/i.test(url),
        )
      : []
    if (downloads.length === 0) continue

    const hashes =
      file.hashes && typeof file.hashes === 'object' ? (file.hashes as Record<string, unknown>) : {}
    const sha1 = typeof hashes.sha1 === 'string' ? hashes.sha1.toLowerCase() : undefined
    const fileSize =
      typeof file.fileSize === 'number' && file.fileSize > 0 ? file.fileSize : undefined
    entries.push({
      path: relative,
      downloadUrls: downloads,
      ...(sha1 ? { sha1 } : {}),
      ...(fileSize ? { fileSize } : {}),
    })
  }

  return { entries, overrides: ['overrides', 'client-overrides'], skipped: [] }
}

/** Читает manifest.json CurseForge и превращает файлы манифеста в ссылки. */
async function readCursePack(archivePath: string): Promise<PackContents> {
  const text = await readZipEntryText(archivePath, 'manifest.json')
  if (!text) throw new Error('В архиве нет manifest.json — это не сборка CurseForge.')

  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('Не удалось прочитать manifest.json.')
  }

  const root = data && typeof data === 'object' ? (data as Record<string, unknown>) : {}
  const files = Array.isArray(root.files) ? root.files : []
  const overridesName =
    typeof root.overrides === 'string' && root.overrides.trim()
      ? root.overrides.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '')
      : 'overrides'
  const overrides =
    overridesName && !overridesName.includes('..')
      ? [overridesName, 'client-overrides']
      : ['client-overrides']

  const entries: PackFileEntry[] = []
  const skipped: ModInstallSkip[] = []
  const seen = new Set<string>()
  const packFolders: Record<Exclude<ResourceKind, 'modpack'>, string> = {
    mod: 'mods',
    resourcepack: 'resourcepacks',
    shader: 'shaderpacks',
  }
  const projectKinds = new Map<string, ResourceKind | null>()

  for (const raw of files) {
    if (!raw || typeof raw !== 'object') continue
    const file = raw as Record<string, unknown>
    if (file.required === false) continue

    const projectId =
      typeof file.projectID === 'number' || typeof file.projectID === 'string'
        ? String(file.projectID).trim()
        : ''
    const fileId =
      typeof file.fileID === 'number' || typeof file.fileID === 'string'
        ? String(file.fileID).trim()
        : ''
    if (!projectId || !fileId) continue

    try {
      const resolved = await fetchCurseForgeFile(projectId, fileId)
      if (!resolved.downloadUrl || !/^https?:\/\//i.test(resolved.downloadUrl)) {
        skipped.push({
          projectId,
          title: resolved.fileName || `${projectId}:${fileId}`,
          reason: 'CurseForge не отдал безопасную ссылку на файл.',
        })
        continue
      }

      const name = safeFileName(resolved.fileName || `${projectId}-${fileId}.jar`)
      if (!projectKinds.has(projectId)) {
        projectKinds.set(projectId, await fetchCurseForgeProjectKind(projectId))
      }
      const kind = projectKinds.get(projectId) ?? null
      // Папку выбираем по типу проекта CurseForge, а не по расширению:
      // .jar бывает у шейдеров/модов, .zip — у ресурспаков и шейдеров.
      const folder = kind && kind !== 'modpack' ? packFolders[kind] : ''
      if (!folder) {
        skipped.push({
          projectId,
          title: name,
          reason: 'Не удалось определить тип файла в сборке CurseForge.',
        })
        continue
      }

      const relative = `${folder}/${name}`
      const relativeKey = relative.toLowerCase()
      if (seen.has(relativeKey)) continue
      seen.add(relativeKey)

      entries.push({
        path: relative,
        downloadUrls: [resolved.downloadUrl],
        ...(resolved.sha1 ? { sha1: resolved.sha1 } : {}),
        ...(resolved.fileSize ? { fileSize: resolved.fileSize } : {}),
      })
    } catch (error) {
      skipped.push({
        projectId,
        title: `${projectId}:${fileId}`,
        reason: error instanceof Error ? error.message : String(error),
      })
    }
  }

  return { entries, overrides, skipped }
}

interface PackOverridesResult {
  totalFiles: number
  /** Новые файлы, которые появились в .minecraft именно из overrides. */
  files: BuildFileEntry[]
}

/**
 * Извлекает архив и копирует папки overrides поверх .minecraft.
 * Уже существовавшие файлы не присваиваются сборке: иначе её удаление
 * могло бы стереть ручные настройки пользователя. При ошибке/отмене
 * изменения откатываются, чтобы не оставлять полураспакованную сборку.
 */
async function applyPackOverrides(
  archivePath: string,
  extractDir: string,
  minecraftDir: string,
  folders: string[],
  control?: DownloadControl,
): Promise<PackOverridesResult> {
  await extractZip(archivePath, extractDir)
  const backupDir = path.join(extractDir, '.elite-overrides-backup')

  const seen = new Set<string>()
  const files: BuildFileEntry[] = []
  const originals: Array<{ relative: string; existed: boolean }> = []
  const tracked = new Set<string>()
  let copied = 0
  try {
    for (const folder of folders) {
      if (control?.cancelled) throw new DownloadCancelledError()
      const clean = folder.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '')
      if (!clean || clean.split('/').some((part) => part === '..' || part === '.')) continue
      if (seen.has(clean)) continue
      seen.add(clean)

      const source = path.join(extractDir, ...clean.split('/'))
      const stat = await fs.stat(source).catch(() => null)
      if (!stat?.isDirectory()) continue

      const relativeFiles = await listFilesRelative(source)
      copied += relativeFiles.length

      const fresh: string[] = []
      for (const relative of relativeFiles) {
        const target = path.join(minecraftDir, ...relative.split('/'))
        const existing = await fs.stat(target).catch(() => null)
        if (!existing) fresh.push(relative)
        if (!tracked.has(relative)) {
          tracked.add(relative)
          originals.push({ relative, existed: Boolean(existing) })
          if (existing?.isFile()) {
            const backup = path.join(backupDir, ...relative.split('/'))
            await fs.mkdir(path.dirname(backup), { recursive: true })
            await fs.copyFile(target, backup)
          }
        }
      }

      await fs.cp(source, minecraftDir, { recursive: true, force: true })

      for (const relative of fresh) {
        const target = path.join(minecraftDir, ...relative.split('/'))
        const targetStat = await fs.stat(target).catch(() => null)
        if (!targetStat?.isFile()) continue
        files.push({
          path: relative,
          kind: kindForBuildPath(relative),
          size: targetStat.size,
        })
      }
    }
  } catch (error) {
    for (const item of originals.reverse()) {
      const target = path.join(minecraftDir, ...item.relative.split('/'))
      if (item.existed) {
        const backup = path.join(backupDir, ...item.relative.split('/'))
        await fs.cp(backup, target, { force: true }).catch(() => undefined)
      } else {
        await fs.rm(target, { force: true }).catch(() => undefined)
      }
    }
    throw error
  }
  return { totalFiles: copied, files }
}

async function listFilesRelative(directory: string, base = ''): Promise<string[]> {
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => [])
  const result: string[] = []
  for (const entry of entries) {
    const relative = base ? `${base}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      result.push(...(await listFilesRelative(path.join(directory, entry.name), relative)))
    } else if (entry.isFile()) {
      result.push(relative)
    }
  }
  return result
}

/** Тип файла сборки по первому сегменту пути внутри .minecraft. */
function kindForBuildPath(relative: string): BuildFileKind {
  const folder = relative.split('/')[0]?.toLowerCase() ?? ''
  switch (folder) {
    case 'mods':
      return 'mod'
    case 'shaderpacks':
      return 'shader'
    case 'resourcepacks':
      return 'resourcepack'
    case 'config':
      return 'config'
    case 'scripts':
      return 'script'
    case 'saves':
      return 'saves'
    default:
      return 'root'
  }
}

/** Безопасный путь внутри .minecraft или null, если путь выходит за пределы. */
function packTargetPath(minecraftDir: string, relative: string): string | null {
  const target = path.join(minecraftDir, ...relative.split('/'))
  const guard = path.relative(minecraftDir, target)
  if (!guard || guard.startsWith('..') || path.isAbsolute(guard)) return null
  return target
}

/** Проверяет относительный путь из манифеста, отбрасывая абсолютные и .. */
function safeRelativePath(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const normalized = value.replaceAll('\\', '/').replace(/^\/+/, '')
  if (!normalized || /^[a-zA-Z]:/.test(normalized)) return null
  const parts = normalized.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..')) return null
  return parts.join('/')
}

interface ShaderLoaderCandidate {
  projectId: string
  loader: ShaderLoaderKind
}

/**
 * Проекты шейдерных модов для каждого загрузчика (Modrinth).
 * Iris покрывает Fabric/Quilt/NeoForge, Oculus — Forge 1.16.5–1.20.1 и
 * NeoForge 1.20.1. Для Vanilla и Forge основным остаётся OptiFine.
 */
const SHADER_LOADER_PROJECTS: Record<
  Exclude<LoaderType, 'vanilla' | 'forge'>,
  ShaderLoaderCandidate[]
> = {
  fabric: [{ projectId: 'YL57xq9U', loader: 'iris' }], // Iris Shaders (+ Sodium)
  quilt: [{ projectId: 'YL57xq9U', loader: 'iris' }],
  neoforge: [
    { projectId: 'YL57xq9U', loader: 'iris' },
    { projectId: 'GchcoXML', loader: 'oculus' }, // Oculus (+ Embeddium/Rubidium)
  ],
}

/** Oculus для Forge: совместим с 1.16.5–1.20.1 и ставит зависимость сам. */
const OCULUS_FORGE_CANDIDATE: ShaderLoaderCandidate = {
  projectId: 'GchcoXML',
  loader: 'oculus',
}

/** Проверка OptiFine не должна ронять библиотеку при проблемах с сетью. */
async function isOptiFineAvailable(mcVersion: string, loader: LoaderType): Promise<boolean> {
  try {
    return await hasOptiFineVersion(mcVersion, loader)
  } catch (error) {
    logger.warn('Не удалось проверить наличие OptiFine', error)
    return false
  }
}

async function isModLoaderAvailable(
  candidate: ShaderLoaderCandidate,
  instance: Instance,
): Promise<boolean> {
  try {
    return await hasCompatibleModVersion(candidate.projectId, instance.mcVersion, instance.loader)
  } catch (error) {
    logger.warn(`Не удалось проверить шейдерный мод ${candidate.projectId}`, error)
    return false
  }
}

/**
 * Шейдерные моды, которые можно предложить для сборки, в порядке приоритета.
 * Для Forge сначала OptiFine (если есть сборка для Forge), затем Oculus.
 */
export async function getShaderLoaderOptions(instance: Instance): Promise<ShaderLoaderOption[]> {
  if (instance.loader === 'vanilla') {
    return [
      {
        loader: 'optifine',
        available: await isOptiFineAvailable(instance.mcVersion, 'vanilla'),
      },
    ]
  }
  if (instance.loader === 'forge') {
    const [optifine, oculus] = await Promise.all([
      isOptiFineAvailable(instance.mcVersion, 'forge'),
      isModLoaderAvailable(OCULUS_FORGE_CANDIDATE, instance),
    ])
    return [
      { loader: 'optifine', available: optifine },
      { loader: 'oculus', available: oculus },
    ]
  }
  const candidates = SHADER_LOADER_PROJECTS[instance.loader]
  return Promise.all(
    candidates.map(async (candidate) => ({
      loader: candidate.loader,
      available: await isModLoaderAvailable(candidate, instance),
    })),
  )
}

/** Список шейдерных модов для библиотеки по id сборки. */
export async function getShaderLoaderOptionsForInstance(
  rawInstanceId: unknown,
): Promise<ShaderLoaderOption[]> {
  const instanceId = requireString(rawInstanceId, 'Некорректный идентификатор версии.')
  const instance = await readInstanceById(instanceId)
  if (!instance) throw new AppException('INSTANCES_FAILED', 'Версия не найдена.')
  return getShaderLoaderOptions(instance)
}

/** Iris, Oculus или OptiFine уже установлены — раздел шейдеров появится. */
async function hasShaderLoader(instance: Instance): Promise<boolean> {
  if (instance.optifineVersion) return true
  // На ванили OptiFine из папки mods не загружается: нужен профиль версии.
  if (instance.loader === 'vanilla') return false
  const modFiles = instance.modFiles ?? []
  const modsDirectory = path.join(instancePath(instance.id), '.minecraft', 'mods')
  const modIds = new Set<string>()
  for (const file of modFiles) {
    if (!/\.jar$/i.test(file)) continue
    try {
      const metadata = await readContentMetadata(path.join(modsDirectory, file))
      const id = metadata.mod?.id?.trim().toLowerCase()
      if (id) modIds.add(id)
    } catch {
      // Нераспознанный jar проверим по строгому шаблону имени ниже.
    }
  }

  const allowsIris =
    instance.loader === 'fabric' || instance.loader === 'quilt' || instance.loader === 'neoforge'
  if (allowsIris && (modIds.has('iris') || modFiles.some((file) => /^iris[-_.]/i.test(file)))) {
    return true
  }

  const allowsOculus = instance.loader === 'forge' || instance.loader === 'neoforge'
  if (
    allowsOculus &&
    (modIds.has('oculus') || modFiles.some((file) => /^oculus[-_.]/i.test(file)))
  ) {
    return true
  }

  if (instance.loader !== 'forge') return false
  if (modIds.has('optifine')) return true
  // OptiFine-мод может не содержать mods.toml: узнаём его только по строгому
  // имени файла и только если сборка OptiFine под Forge для этой версии есть.
  if (!modFiles.some((file) => /^optifine[-_].*\.jar$/i.test(file))) return false
  try {
    return await hasOptiFineVersion(instance.mcVersion, instance.loader)
  } catch (error) {
    logger.warn('Не удалось проверить совместимость установленного OptiFine', error)
    return false
  }
}

/** Ставит шейдерный мод с Modrinth вместе с его обязательными зависимостями. */
async function installModShaderLoader(
  candidate: ShaderLoaderCandidate,
  instanceId: string,
  selection: Pick<ResourceInstallSelection, 'projectId' | 'title'> | undefined,
  report: ProgressReporter,
  control?: DownloadControl,
): Promise<ShaderLoaderResult | null> {
  try {
    const result = await installMod(
      instanceId,
      candidate.projectId,
      // Шейдерный мод обязан подходить версии игры и загрузчику.
      {},
      (progress) => {
        // Показываем установку шейдерного мода под выбранным шейдером,
        // чтобы прогресс и запись на диск оставались в одной карточке.
        report({
          ...progress,
          instanceId,
          projectId: selection?.projectId ?? progress.projectId,
          title: selection?.title ?? progress.title,
        })
      },
      control,
    )
    if (result.installed.length > 0) {
      return {
        ok: true,
        loader: candidate.loader,
        installed: result.installed.map((file) => file.fileName),
      }
    }
  } catch (error) {
    if (isDownloadCancelled(error)) throw error
    logger.warn(`Не удалось установить шейдерный мод ${candidate.projectId}`, error)
  }
  return null
}

/**
 * Шейдерпак сам по себе ничего не делает: вкладку/раздел шейдеров в игре
 * создают Iris (Fabric/Quilt/NeoForge), Oculus (Forge/NeoForge 1.20.1)
 * или OptiFine (Vanilla/Forge). Ставим загрузчик автоматически с первым шейдером.
 */
async function ensureShaderLoader(
  instance: Instance,
  instanceId: string,
  selection?: Pick<ResourceInstallSelection, 'projectId' | 'title'>,
  report: ProgressReporter = () => undefined,
  control?: DownloadControl,
  preferred?: ShaderLoaderKind,
): Promise<ShaderLoaderResult> {
  if (await hasShaderLoader(instance)) return { ok: true, installed: [] }

  if (instance.loader === 'vanilla') {
    if (preferred && preferred !== 'optifine') {
      return {
        ok: false,
        installed: [],
        reason: `Для Minecraft ${instance.mcVersion} на Vanilla можно установить только OptiFine.`,
      }
    }
    return installOptiFineForVanilla(instance, instanceId, selection, report, control)
  }

  if (instance.loader === 'forge') {
    if (preferred === 'oculus') {
      const oculus = await installModShaderLoader(
        OCULUS_FORGE_CANDIDATE,
        instanceId,
        selection,
        report,
        control,
      )
      if (oculus) return oculus
      return {
        ok: false,
        installed: [],
        reason: `Для Minecraft ${instance.mcVersion} на Forge не найден подходящий Oculus.`,
      }
    }
    if (!preferred || preferred === 'optifine') {
      return installForgeShaderLoader(instance, instanceId, selection, report, control)
    }
    return {
      ok: false,
      installed: [],
      reason: 'Iris поддерживает только Fabric, Quilt и NeoForge.',
    }
  }

  // Fabric/Quilt: Iris. NeoForge: Iris, а для 1.20.1 — ещё и Oculus.
  const candidates = SHADER_LOADER_PROJECTS[instance.loader].filter(
    (candidate) => !preferred || candidate.loader === preferred,
  )
  for (const candidate of candidates) {
    const result = await installModShaderLoader(candidate, instanceId, selection, report, control)
    if (result) return result
  }

  return {
    ok: false,
    installed: [],
    reason:
      preferred === 'oculus'
        ? `Для Minecraft ${instance.mcVersion} не найден подходящий Oculus.`
        : 'Не удалось установить Iris: для этой версии игры нет подходящего шейдерного мода.',
  }
}

/** Forge: сначала OptiFine (если есть Forge-сборка), иначе Oculus. */
async function installForgeShaderLoader(
  instance: Instance,
  instanceId: string,
  selection: Pick<ResourceInstallSelection, 'projectId' | 'title'> | undefined,
  report: ProgressReporter,
  control?: DownloadControl,
): Promise<ShaderLoaderResult> {
  if (await isOptiFineAvailable(instance.mcVersion, 'forge')) {
    const result = await installOptiFineJar(instance, instanceId, selection, report, control)
    if (result.ok) return result
    // OptiFine не скачался — пробуем Oculus, если он есть для этой версии.
    const oculus = await installModShaderLoader(
      OCULUS_FORGE_CANDIDATE,
      instanceId,
      selection,
      report,
      control,
    )
    return oculus ?? result
  }

  // Сборка OptiFine только для NeoForge (например, 26.3) на Forge не запустится.
  const oculus = await installModShaderLoader(
    OCULUS_FORGE_CANDIDATE,
    instanceId,
    selection,
    report,
    control,
  )
  if (oculus) return oculus
  return {
    ok: false,
    installed: [],
    reason: `Для Minecraft ${instance.mcVersion} OptiFine не найден.`,
  }
}

/** Скачивает OptiFine с официального сайта в папку mods (Forge). */
async function installOptiFineJar(
  instance: Instance,
  instanceId: string,
  selection: Pick<ResourceInstallSelection, 'projectId' | 'title'> | undefined,
  report: ProgressReporter,
  control?: DownloadControl,
): Promise<ShaderLoaderResult> {
  let jar
  try {
    jar = await resolveOptiFineJar(instance.mcVersion, instance.loader)
  } catch (error) {
    if (isQuitting() || control?.cancelled) throw error
    logger.warn('Не удалось получить список версий OptiFine', error)
    return {
      ok: false,
      installed: [],
      reason: 'Не удалось получить OptiFine с официального сайта.',
    }
  }
  if (!jar) {
    return {
      ok: false,
      installed: [],
      reason: `Для Minecraft ${instance.mcVersion} OptiFine не найден.`,
    }
  }

  const directory = path.join(instancePath(instanceId), '.minecraft', 'mods')
  await fs.mkdir(directory, { recursive: true })
  const target = path.join(directory, jar.fileName)

  try {
    await downloadFile([jar.url], target, {
      // optifine.net отдаёт файл только при переходе со страницы adloadx.
      headers: { Referer: jar.referer },
      control,
      onProgress: (received, total) => {
        report({
          instanceId,
          projectId: selection?.projectId ?? 'optifine',
          title: selection?.title ?? 'OptiFine',
          stage: 'downloading',
          percent: total > 0 ? Math.min(99, Math.round((received / total) * 100)) : 0,
          detail: jar.fileName,
          installedFiles: 0,
          totalFiles: 1,
          ...(total > 0 ? { downloadedBytes: received, totalBytes: total } : {}),
        })
      },
    })

    // Вместо jar иногда приходит HTML-заглушка (например, при блокировке).
    if (!(await isZipArchive(target))) {
      await fs.rm(target, { force: true })
      return {
        ok: false,
        installed: [],
        reason: 'OptiFine вернул повреждённый файл. Попробуйте ещё раз.',
      }
    }
  } catch (error) {
    if (isDownloadCancelled(error)) throw error
    if (isQuitting()) throw error
    logger.warn(`Не удалось скачать OptiFine ${jar.fileName}`, error)
    return {
      ok: false,
      installed: [],
      reason: 'Не удалось скачать OptiFine с официального сайта.',
    }
  }

  report({
    instanceId,
    projectId: selection?.projectId ?? 'optifine',
    title: selection?.title ?? 'OptiFine',
    stage: 'done',
    percent: 100,
    detail: jar.fileName,
    installedFiles: 1,
    totalFiles: 1,
  })
  return { ok: true, loader: 'optifine', installed: [jar.fileName] }
}

/** OptiFine для ванильной сборки: отдельный профиль версии, а не мод в mods. */
async function installOptiFineForVanilla(
  instance: Instance,
  instanceId: string,
  selection: Pick<ResourceInstallSelection, 'projectId' | 'title'> | undefined,
  report: ProgressReporter,
  control?: DownloadControl,
): Promise<ShaderLoaderResult> {
  const minecraftDirectory = path.join(instancePath(instanceId), '.minecraft')
  // Профиль мог быть создан в этой же серии установок — не скачиваем повторно.
  if (await hasInstalledOptiFine(minecraftDirectory, instance.mcVersion)) {
    return { ok: true, loader: 'optifine', installed: [] }
  }

  try {
    const profile = await installOptiFineProfile(minecraftDirectory, instance.mcVersion, {
      control,
      onProgress: (received, total) => {
        report({
          instanceId,
          projectId: selection?.projectId ?? 'optifine',
          title: selection?.title ?? 'OptiFine',
          stage: 'downloading',
          percent: total > 0 ? Math.min(99, Math.round((received / total) * 100)) : 0,
          detail: `OptiFine ${instance.mcVersion}`,
          installedFiles: 0,
          totalFiles: 1,
          ...(total > 0 ? { downloadedBytes: received, totalBytes: total } : {}),
        })
      },
    })
    report({
      instanceId,
      projectId: selection?.projectId ?? 'optifine',
      title: selection?.title ?? 'OptiFine',
      stage: 'done',
      percent: 100,
      detail: profile.fileName,
      installedFiles: 1,
      totalFiles: 1,
    })
    return { ok: true, loader: 'optifine', installed: [profile.fileName] }
  } catch (error) {
    if (isDownloadCancelled(error) || isQuitting() || control?.cancelled) throw error
    logger.warn('Не удалось установить OptiFine', error)
    return {
      ok: false,
      installed: [],
      reason:
        error instanceof OptiFineInstallError
          ? error.userMessage
          : 'Не удалось скачать OptiFine с официального сайта.',
    }
  }
}

/** Ставит шейдерный мод по кнопке из библиотеки (без скачивания шейдера). */
export async function ensureShaderLoaderForInstance(
  rawInstanceId: unknown,
  rawPreferred?: unknown,
): Promise<ShaderLoaderResult> {
  const instanceId = requireString(rawInstanceId, 'Некорректный идентификатор версии.')
  const preferred =
    typeof rawPreferred === 'string' &&
    (SHADER_LOADER_KINDS as readonly string[]).includes(rawPreferred)
      ? (rawPreferred as ShaderLoaderKind)
      : undefined
  const instance = await readInstanceById(instanceId)
  if (!instance) throw new AppException('INSTANCES_FAILED', 'Версия не найдена.')
  return ensureShaderLoader(instance, instanceId, undefined, undefined, undefined, preferred)
}

/** Новая версия ресурса должна стоять выше старой. */
function publishedTime(version: ResourceVersion): number {
  const time = version.publishedAt ? Date.parse(version.publishedAt) : Number.NaN
  return Number.isFinite(time) ? time : 0
}

const MODRINTH_PROJECT_TYPES: Record<ResourceKind, string> = {
  mod: 'mod',
  resourcepack: 'resourcepack',
  shader: 'shader',
  modpack: 'modpack',
}

async function fetchModrinthVersion(versionId: string): Promise<ResourceVersion | null> {
  const raw = await fetchJson<RawModrinthVersion>([
    `${MODRINTH_API}/version/${encodeURIComponent(versionId)}`,
  ])
  return mapModrinthVersion(raw)
}

function mapModrinthHit(raw: RawModrinthHit, kind: ResourceKind): ResourceSearchHit | null {
  if (typeof raw.project_id !== 'string' || typeof raw.title !== 'string') return null
  return {
    source: 'modrinth',
    kind,
    projectId: raw.project_id,
    slug: typeof raw.slug === 'string' ? raw.slug : raw.project_id,
    title: raw.title,
    description: typeof raw.description === 'string' ? raw.description : '',
    author: typeof raw.author === 'string' && raw.author ? raw.author : '—',
    downloads: typeof raw.downloads === 'number' ? raw.downloads : 0,
    ...(typeof raw.icon_url === 'string' && raw.icon_url ? { iconUrl: raw.icon_url } : {}),
    categories: Array.isArray(raw.categories)
      ? raw.categories.filter((value): value is string => typeof value === 'string')
      : [],
    gameVersions: Array.isArray(raw.versions)
      ? raw.versions.filter((value): value is string => typeof value === 'string')
      : [],
    ...(typeof raw.date_modified === 'string' ? { updatedAt: raw.date_modified } : {}),
  }
}

function mapModrinthVersion(raw: RawModrinthVersion): ResourceVersion | null {
  if (typeof raw.id !== 'string') return null
  const files = Array.isArray(raw.files) ? (raw.files as RawModrinthFile[]) : []
  const usable = files.filter(
    (file) => typeof file.url === 'string' && typeof file.filename === 'string',
  )
  const file = usable.find((item) => item.primary === true) ?? usable[0]
  if (!file || typeof file.url !== 'string' || typeof file.filename !== 'string') return null

  return {
    id: raw.id,
    name:
      typeof raw.name === 'string' && raw.name.trim()
        ? raw.name.trim()
        : typeof raw.version_number === 'string'
          ? raw.version_number
          : raw.id,
    versionNumber: typeof raw.version_number === 'string' ? raw.version_number : '',
    gameVersions: Array.isArray(raw.game_versions)
      ? raw.game_versions.filter((value): value is string => typeof value === 'string')
      : [],
    loaders: Array.isArray(raw.loaders)
      ? raw.loaders.filter((value): value is string => typeof value === 'string')
      : [],
    downloads: typeof raw.downloads === 'number' ? raw.downloads : 0,
    ...(typeof raw.date_published === 'string' ? { publishedAt: raw.date_published } : {}),
    fileName: file.filename,
    ...(typeof file.size === 'number' ? { fileSize: file.size } : {}),
    ...(typeof file.hashes?.sha1 === 'string' && /^[0-9a-f]{40}$/i.test(file.hashes.sha1.trim())
      ? { sha1: file.hashes.sha1.trim().toLowerCase() }
      : {}),
    downloadUrl: file.url,
  }
}

function validateSearch(raw: unknown): ResourceSearchRequest & {
  mcVersions: string[]
  loaders: LoaderType[]
  limit: number
  offset: number
  language: Language
} {
  const data =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const source = parseSource(data.source)
  const kind = parseKind(data.kind)
  const query = typeof data.query === 'string' ? data.query.trim().slice(0, 100) : ''
  const language = normalizeLanguage(data.language) ?? getSettings().language
  const mcVersions = Array.isArray(data.mcVersions)
    ? data.mcVersions
        .filter((value): value is string => typeof value === 'string')
        .map((value) => value.trim())
        .filter(Boolean)
        .slice(0, 8)
    : []
  const loaders = Array.isArray(data.loaders) ? data.loaders.filter(isLoader).slice(0, 4) : []
  const limit = clamp(Number(data.limit) || 24, 1, 50)
  const offset = clamp(Number(data.offset) || 0, 0, 10_000)
  return { source, kind, query, mcVersions, loaders, limit, offset, language }
}

function normalizeSelections(raw: unknown): ResourceInstallSelection[] {
  if (!Array.isArray(raw)) {
    throw new AppException('VALIDATION_FAILED', 'Не выбраны ресурсы для установки.')
  }
  const result: ResourceInstallSelection[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const data = item as Record<string, unknown>
    const source = parseSource(data.source)
    const kind = parseKind(data.kind)
    const projectId = requireString(data.projectId, 'Не указан ресурс.')
    const versionId = typeof data.versionId === 'string' ? data.versionId.trim() : ''
    if (!versionId && !(source === 'modrinth' && kind === 'mod')) {
      throw new AppException('VALIDATION_FAILED', 'Не указана версия ресурса.')
    }
    const title =
      typeof data.title === 'string' && data.title.trim() ? data.title.trim() : projectId
    const iconUrl =
      typeof data.iconUrl === 'string' && /^https?:\/\//i.test(data.iconUrl.trim())
        ? data.iconUrl.trim().slice(0, 2048)
        : undefined
    // Один проект не может ставиться в очередь дважды: контролы и целевые
    // файлы у него общие, вторая установка отменила бы первую.
    const key = `${source}:${projectId}:${kind}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push({ source, kind, projectId, title, versionId, ...(iconUrl ? { iconUrl } : {}) })
    if (result.length >= 100) break
  }
  return result
}

function parseSource(value: unknown): ResourceSource {
  if (typeof value === 'string' && (RESOURCE_SOURCES as readonly string[]).includes(value)) {
    return value as ResourceSource
  }
  throw new AppException('VALIDATION_FAILED', 'Неизвестный источник ресурсов.')
}

function parseKind(value: unknown): ResourceKind {
  if (typeof value === 'string' && (RESOURCE_KINDS as readonly string[]).includes(value)) {
    return value as ResourceKind
  }
  throw new AppException('VALIDATION_FAILED', 'Неизвестный тип ресурса.')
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

function safeFileName(value: string): string {
  const name = [...path.basename(value)]
    .map((char) => (char.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(char) ? '_' : char))
    .join('')
  return name || 'resource.jar'
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(Math.round(value), min), max)
}
