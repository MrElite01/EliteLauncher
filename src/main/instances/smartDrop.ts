import fs from 'node:fs/promises'
import type { Stats } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  BuildFileEntry,
  BuildFileKind,
  InspectedDropFile,
  Instance,
  InstanceBuild,
  LoaderType,
  SmartDropInspection,
} from '@shared/types/instance'
import { AppException } from '../utils/ipc'
import { logger } from '../utils/logger'
import type { BuildProgressReporter } from './buildProgress'
import { instancePath, readInstanceById } from './instanceScanner'
import { inspectDroppedPaths, pathsContainConnector } from './fileDrop'
import { inferredKindFromEntries, readZipEntries, readZipEntryText } from './modMetadata'
import { addInstanceBuild, listInstanceBuilds } from './builds'
import { extractZip } from '../minecraft/archive'
import { extractRar, isRarArchive, readRarEntries, readRarEntryText } from '../minecraft/rar'
import { downloadFile } from '../minecraft/download'
import { isDownloadCancelled } from '../minecraft/downloadControl'
import { fetchCurseForgeFile, fetchCurseForgeProjectKind } from '../resources/curseforge'
import { BuildCancelledError, isBuildCancelled, type BuildDownloadControl } from './buildControl'

const MC_DIR = '.minecraft'
const KNOWN_FOLDERS = new Set([
  'mods',
  'config',
  'scripts',
  'resourcepacks',
  'shaderpacks',
  'saves',
])

const BUCKET_KINDS: Record<string, BuildFileKind> = {
  mods: 'mod',
  config: 'config',
  scripts: 'script',
  resourcepacks: 'resourcepack',
  shaderpacks: 'shader',
  saves: 'saves',
}

interface MappedFile {
  source: string
  /** Путь относительно .minecraft. */
  rel: string
  kind: BuildFileKind
}

/**
 * Проверяет перетаскивание: одна папка или набор с папками считается
 * сборкой, только .jar-файлы — обычными модами.
 */
export async function inspectSmartDrop(
  rawId: unknown,
  rawPaths: unknown,
  progress?: BuildProgressReporter,
): Promise<SmartDropInspection> {
  const id = requireId(rawId)
  const paths = requirePaths(rawPaths)
  const instance = await readInstanceById(id)
  if (!instance) throw new AppException('INSTANCES_FAILED', 'Версия не найдена.')

  const stats = await Promise.all(paths.map((item) => fs.stat(item).catch(() => null)))
  if (stats.every((stat) => stat === null)) {
    throw new AppException('VALIDATION_FAILED', 'Не удалось прочитать перетащенные файлы.')
  }

  const isBuild = await hasBuildContent(paths, stats)

  if (!isBuild) {
    return { isBuild: false, name: '', totalFiles: 0, mods: [] }
  }

  // Быстро сообщаем renderer-у, что это сборка: окно прогресса должно
  // открыться сразу, не дожидаясь распаковки и проверки каждого мода.
  // Сама распаковка и установка идут в importSmartDrop.
  const name = buildName(paths, await listInstanceBuilds(id))
  progress?.({ stage: 'preparing', percent: 0, buildName: name })
  return { isBuild: true, name, totalFiles: 0, mods: [] }
}

/** Раскладывает сборку по .minecraft и сохраняет её в builds.json. */
export async function importSmartDrop(
  rawId: unknown,
  rawPaths: unknown,
  force: boolean,
  rawSkip?: unknown,
  progress?: BuildProgressReporter,
  control?: BuildDownloadControl,
): Promise<InstanceBuild> {
  const id = requireId(rawId)
  const paths = requirePaths(rawPaths)
  const skip = force ? new Set<string>() : normalizeSkip(rawSkip)
  const instance = await readInstanceById(id)
  if (!instance) throw new AppException('INSTANCES_FAILED', 'Версия не найдена.')

  const existingBuilds = await listInstanceBuilds(id)
  const name = buildName(paths, existingBuilds)
  const report = (stage: 'preparing' | 'installing', percent: number, detail?: string): void => {
    progress?.({ stage, percent, detail, buildName: name })
  }
  report('preparing', 0)
  await control?.wait()

  const { mapped, tempDirs } = await mapPaths(paths, {
    onProgress: (fraction, detail) => report('preparing', fraction * 15, detail),
    control,
  })
  try {
    await control?.wait()
    const allowBridge = await allowsFabricOnForge(instance, paths, mapped)
    await control?.wait()
    const mods = await inspectMods(
      id,
      mapped,
      allowBridge,
      (fraction, detail) => report('preparing', 15 + fraction * 15, detail),
      control,
    )

    const live = path.join(instancePath(id), MC_DIR)
    const files: BuildFileEntry[] = []
    const seen = new Set<string>()
    const buildOwnedPaths = new Set(
      existingBuilds.flatMap((item) =>
        item.files.map((file) => file.path.replaceAll('\\', '/').toLowerCase()),
      ),
    )
    const duplicateBySource = new Map(
      mods
        .filter((file) => file.duplicate)
        .map((file) => [path.resolve(file.path), file.duplicate] as const),
    )

    const created: string[] = []
    await control?.wait()
    const remoteEntries = await readRemotePackFiles(paths, skip, control)
    report('preparing', 30)
    const totalUnits = Math.max(1, mapped.length + remoteEntries.length)
    const unitPercent = (unitIndex: number, fraction = 0): number =>
      30 + 70 * Math.min(1, (unitIndex + Math.min(1, Math.max(0, fraction))) / totalUnits)

    let activeRemoteTarget: string | null = null
    try {
      for (let index = 0; index < mapped.length; index += 1) {
        const item = mapped[index]
        if (!item) continue
        await control?.wait()
        report('installing', unitPercent(index), path.basename(item.rel))
        if (isSkipped(item, skip)) continue
        const duplicate = duplicateBySource.get(path.resolve(item.source))
        if (duplicate) {
          const existingRel = `${duplicate.folder}/${duplicate.existingFile}`.replaceAll('\\', '/')
          const existingKey = existingRel.toLowerCase()
          const existingPath = path.join(live, existingRel)
          const existingStat = await fs.stat(existingPath).catch(() => null)
          if (existingStat?.isFile() && buildOwnedPaths.has(existingKey)) {
            // Общая библиотека уже принадлежит другой сборке — ссылаемся на неё.
            if (!seen.has(existingKey) && item.kind !== 'saves') {
              seen.add(existingKey)
              files.push({ path: existingRel, kind: item.kind, size: existingStat.size })
            }
            continue
          }
          if (existingStat?.isFile()) {
            // Ручной мод: не перехватываем владение, просто переиспользуем.
            continue
          }
          // Файл из другой сборки удалён — копируем заново ниже.
        }

        const key = item.rel.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)

        const targetDir = path.join(live, path.dirname(item.rel))
        await fs.mkdir(targetDir, { recursive: true })
        const target = await uniqueTarget(targetDir, path.basename(item.rel))
        await control?.wait()
        await fs.copyFile(item.source, target)
        created.push(target)
        const stat = await fs.stat(target).catch(() => null)
        report('installing', unitPercent(index, 1), path.basename(item.rel))

        // Миры не считаются файлами сборки: их нельзя отключать или удалять
        // вместе со сборкой.
        if (item.kind === 'saves') continue

        // Владеем фактическим путём: uniqueTarget мог добавить « (2)».
        files.push({
          path: path.relative(live, target).replaceAll('\\', '/'),
          kind: item.kind,
          size: stat?.size ?? 0,
        })
      }

      // Файлы из манифеста сборки (CurseForge / Modrinth), которых нет внутри
      // архива: скачиваем в .minecraft и тоже привязываем к сборке.
      const localKeys = new Set(mapped.map((item) => item.rel.toLowerCase()))
      for (let index = 0; index < remoteEntries.length; index += 1) {
        const entry = remoteEntries[index]
        if (!entry) continue
        await control?.wait()
        const unitIndex = mapped.length + index
        let detail = entry.rel ? path.basename(entry.rel) : undefined
        report('installing', unitPercent(unitIndex), detail)
        try {
          let rel = entry.rel ?? ''
          let urls = entry.urls ?? []
          const sha1 = entry.sha1
          let size = entry.size
          if (!rel && entry.projectId && entry.fileId) {
            const version = await fetchCurseForgeFile(entry.projectId, entry.fileId)
            await control?.wait()
            const fileName = safePackFileName(version.fileName || '')
            // Папку выбираем по типу проекта CurseForge, а не по расширению:
            // .jar бывает у шейдеров/модов, .zip — у ресурспаков и шейдеров.
            const kind = await fetchCurseForgeProjectKind(entry.projectId)
            await control?.wait()
            const folder =
              kind === 'mod'
                ? 'mods'
                : kind === 'resourcepack'
                  ? 'resourcepacks'
                  : kind === 'shader'
                    ? 'shaderpacks'
                    : ''
            if (!folder || !fileName) continue
            rel = `${folder}/${fileName}`
            if (version.downloadUrl && isSafeRemoteUrl(version.downloadUrl)) {
              urls = [version.downloadUrl]
            } else {
              urls = []
            }
            if (version.fileSize) size = version.fileSize
          }
          const cleanRel = safePackPath(rel)
          if (!cleanRel) continue
          rel = cleanRel
          detail = path.basename(rel)
          const relKey = rel.toLowerCase()
          if (localKeys.has(relKey)) continue
          if (skip.has(path.basename(rel).toLowerCase()) || skip.has(relKey)) continue

          const target = path.join(live, ...rel.split('/'))
          const existing = await fs.stat(target).catch(() => null)
          if (existing?.isFile()) continue
          urls = urls.filter((url) => isSafeRemoteUrl(url))
          if (urls.length === 0) continue

          await control?.wait()
          report('installing', unitPercent(unitIndex), detail)
          await fs.mkdir(path.dirname(target), { recursive: true })
          activeRemoteTarget = target
          await downloadFile(urls, target, {
            ...(sha1 ? { expectedSha1: sha1 } : {}),
            ...(size ? { expectedSize: size } : {}),
            verifyHash: Boolean(sha1),
            ...(control ? { control } : {}),
            onProgress: (received, total) => {
              const fraction = total > 0 ? received / total : 0
              report('installing', unitPercent(unitIndex, fraction), detail)
            },
          })
          created.push(target)
          activeRemoteTarget = null
          const stat = await fs.stat(target).catch(() => null)
          files.push({ path: rel, kind: kindForPath(rel), size: stat?.size ?? 0 })
          report('installing', unitPercent(unitIndex, 1), detail)
        } catch (error) {
          if (control?.cancelled || isDownloadCancelled(error)) {
            throw new BuildCancelledError()
          }
          logger.warn('Не удалось скачать файл из манифеста сборки', error)
        }
      }

      if (files.length === 0) {
        throw new AppException('VALIDATION_FAILED', 'В сборке не найдено файлов для установки.')
      }

      await control?.wait()
      report('installing', 100)
      return await addInstanceBuild(id, name, files)
    } catch (error) {
      // Не оставляем نصف импортированную сборку без записи в builds.json.
      if (activeRemoteTarget && (control?.cancelled || isDownloadCancelled(error))) {
        await fs.rm(`${activeRemoteTarget}.part`, { force: true }).catch(() => undefined)
      }
      for (const target of created.reverse()) {
        await fs.rm(target, { force: true }).catch(() => undefined)
      }
      throw normalizeBuildError(error, control)
    }
  } finally {
    await cleanupTempDirs(tempDirs)
  }
}

/**
 * Сборка — это только контент с модами: .jar на верхнем уровне или папка,
 * внутри которой есть .jar. Папки/архивы только с шейдерами и ресурспаками
 * сборкой не считаются и идут обычным импортом ресурсов.
 */
async function hasBuildContent(paths: string[], stats: Array<Stats | null>): Promise<boolean> {
  const files: string[] = []
  const directories: string[] = []

  for (let index = 0; index < paths.length; index += 1) {
    const stat = stats[index]
    const target = paths[index]
    if (!stat || !target) continue
    if (stat.isDirectory()) directories.push(target)
    else if (stat.isFile()) files.push(target)
  }

  // ZIP/RAR-сборка (CurseForge/Modrinth или простой архив с mods/) — тоже сборка.
  for (const file of files) {
    if (!isArchivePath(file)) continue
    if (await isModpackArchive(file)) return true
  }

  // Без папок это обычные моды/ресурсы, а не сборка.
  if (directories.length === 0) return false

  // Одна перетащенная папка — сборка только если внутри есть моды (.jar).
  if (paths.length === 1 && directories.length === 1) {
    return containsJar(directories[0] ?? '')
  }

  const topLevelJar = files.some((file) => path.extname(file).toLowerCase() === '.jar')
  const hasJarInside = (
    await Promise.all(directories.map((directory) => containsJar(directory)))
  ).some(Boolean)
  const hasModStructure = directories.some((directory) => {
    const name = path.basename(directory).toLowerCase()
    return name === 'mods' || name === 'config'
  })

  return (topLevelJar || hasJarInside) && hasModStructure
}

async function containsJar(directory: string, depth = 0): Promise<boolean> {
  if (depth > 6) return false
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const lower = entry.name.toLowerCase()
    // Папка .minecraft внутри корня сборки — это её игровой корень, а не скрытый
    // служебный каталог, поэтому внутрь неё обязательно заходим.
    if ((entry.name.startsWith('.') && lower !== MC_DIR) || entry.name === '__MACOSX') continue
    // Шейдеры и ресурспаки — не моды, даже если внутри есть .jar.
    if (
      entry.isDirectory() &&
      (lower === 'shaderpacks' || lower === 'resourcepacks' || lower === 'saves')
    ) {
      continue
    }
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      if (await containsJar(full, depth + 1)) return true
    } else if (entry.isFile() && path.extname(entry.name).toLowerCase() === '.jar') {
      return true
    }
  }
  return false
}

interface MapPathsResult {
  mapped: MappedFile[]
  tempDirs: string[]
}

interface MapPathsOptions {
  onProgress?: (fraction: number, detail?: string) => void
  control?: BuildDownloadControl
}

async function mapPaths(paths: string[], options: MapPathsOptions = {}): Promise<MapPathsResult> {
  const result: MappedFile[] = []
  const tempDirs: string[] = []
  const total = Math.max(1, paths.length)
  try {
    for (let index = 0; index < paths.length; index += 1) {
      const target = paths[index]
      if (!target) continue
      await options.control?.wait()
      const base = index / total
      const emit = (fraction: number, detail?: string): void => {
        options.onProgress?.(Math.min(1, base + Math.max(0, Math.min(1, fraction)) / total), detail)
      }
      const stat = await fs.stat(target).catch(() => null)
      if (!stat) {
        emit(1, path.basename(target))
        continue
      }

      if (stat.isFile()) {
        if (await isModpackArchive(target)) {
          await mapExtractedPack(target, result, tempDirs, emit, options.control)
          continue
        }
        emit(0.2, path.basename(target))
        const mapped = await classifyFile(target, '')
        if (mapped) result.push(mapped)
        emit(1, path.basename(target))
        continue
      }

      if (!stat.isDirectory()) {
        emit(1, path.basename(target))
        continue
      }
      const name = path.basename(target).toLowerCase()
      emit(0.1, path.basename(target))
      if (name === MC_DIR || name === '.minecraft') {
        await walkDirectory(target, '', result, { control: options.control })
      } else if (KNOWN_FOLDERS.has(name)) {
        await walkDirectory(target, name, result, { control: options.control })
      } else {
        // Одна папка — корень сборки: её mods/config/... уже внутри.
        await walkDirectory(target, '', result, { control: options.control })
      }
      emit(1, path.basename(target))
    }
    return { mapped: dedupeMapped(result), tempDirs }
  } catch (error) {
    await cleanupTempDirs(tempDirs)
    throw error
  }
}

/** Распаковывает ZIP/RAR-сборку во временную папку и раскладывает её по .minecraft. */
async function mapExtractedPack(
  archivePath: string,
  result: MappedFile[],
  tempDirs: string[],
  onProgress?: (fraction: number, detail?: string) => void,
  control?: BuildDownloadControl,
): Promise<void> {
  await control?.wait()
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'elite-build-'))
  tempDirs.push(temp)
  const extractDir = path.join(temp, 'extract')
  const abort = new AbortController()
  const unsubscribe = control?.onCancel(() => abort.abort())
  try {
    if (isRarArchive(archivePath)) {
      await extractRar(archivePath, extractDir, {
        signal: abort.signal,
        onProgress: (fraction, detail) => {
          onProgress?.(Math.min(0.85, fraction * 0.85), detail)
        },
      })
    } else {
      await extractZip(archivePath, extractDir, {
        signal: abort.signal,
        ...(control ? { wait: () => control.wait() } : {}),
        onEntry: (entryName, index, total) => {
          onProgress?.(
            Math.min(0.85, (index / Math.max(1, total)) * 0.85),
            path.basename(entryName),
          )
        },
      })
    }
  } catch (error) {
    if (isBuildCancelled(error) || control?.cancelled) throw new BuildCancelledError()
    logger.warn('Не удалось распаковать сборку', archivePath, error)
    // Ошибку распаковки нельзя проглатывать: иначе импорт либо падает с
    // невнятным «не найдено файлов», либо молча теряет файлы архива.
    throw new AppException(
      'DOWNLOAD_FAILED',
      `Не удалось распаковать архив сборки «${path.basename(archivePath)}». Возможно, он повреждён или имеет неподдерживаемый формат.`,
    )
  } finally {
    unsubscribe?.()
  }
  await control?.wait()

  const manifest = await readPackManifest(archivePath).catch(() => null)
  const root = await resolveExtractRoot(extractDir)
  const overrideDirs = dedupeOverrideDirs(manifest?.overrides ?? ['overrides', 'client-overrides'])
  const skipDirs = new Set(
    overrideDirs.filter((dir) => !dir.includes('/')).map((dir) => dir.toLowerCase()),
  )

  const local: MappedFile[] = []
  await walkDirectory(root, '', local, {
    skipFiles: PACK_ROOT_SKIP_FILES,
    skipDirs,
    ...(control ? { control } : {}),
  })
  // overrides идут после основного контента, client-overrides — последними,
  // чтобы они могли перекрыть overrides (dedupeMapped оставляет последний).
  for (const dir of overrideDirs) {
    await control?.wait()
    const full = path.join(root, ...dir.split('/'))
    const stat = await fs.stat(full).catch(() => null)
    if (!stat?.isDirectory()) continue
    await walkDirectory(full, '', local, control ? { control } : {})
  }

  await control?.wait()
  result.push(...local)
  onProgress?.(1, path.basename(archivePath))
}

const PACK_ROOT_SKIP_FILES = new Set(['manifest.json', 'modrinth.index.json', 'modlist.html'])

function dedupeOverrideDirs(raw: string[]): string[] {
  const dirs: string[] = []
  const seen = new Set<string>()
  for (const value of raw) {
    const clean = value
      .replaceAll('\\', '/')
      .replace(/^\.\/+/, '')
      .replace(/^\/+|\/+$/g, '')
    if (!clean) continue
    if (clean.split('/').some((part) => part === '..' || part === '.' || !part)) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    dirs.push(clean)
  }
  // Всегда обрабатываем стандартные overrides, даже если манифест указал свой.
  for (const fallback of ['overrides', 'client-overrides']) {
    if (!seen.has(fallback)) {
      seen.add(fallback)
      dirs.push(fallback)
    }
  }
  return dirs
}

function dedupeMapped(items: MappedFile[]): MappedFile[] {
  const byRel = new Map<string, MappedFile>()
  for (const item of items) {
    const key = item.rel.toLowerCase()
    if (byRel.has(key)) byRel.delete(key)
    byRel.set(key, item)
  }
  return [...byRel.values()]
}

async function resolveExtractRoot(directory: string): Promise<string> {
  let current = directory
  for (let depth = 0; depth < 4; depth += 1) {
    const entries = await fs.readdir(current, { withFileTypes: true }).catch(() => [])
    const visible = entries.filter(
      (entry) => !entry.name.startsWith('.') && entry.name.toLowerCase() !== '__macosx',
    )
    if (visible.length !== 1) break
    const only = visible[0]
    if (!only?.isDirectory()) break
    if (ARCHIVE_STRUCTURE_NAMES.has(only.name.toLowerCase())) break
    current = path.join(current, only.name)
  }
  return current
}

const ARCHIVE_STRUCTURE_NAMES = new Set([
  ...KNOWN_FOLDERS,
  MC_DIR,
  'overrides',
  'client-overrides',
  'manifest.json',
  'modrinth.index.json',
  'modlist.html',
])

async function walkDirectory(
  directory: string,
  baseRel: string,
  result: MappedFile[],
  options: {
    skipFiles?: Set<string>
    skipDirs?: Set<string>
    control?: BuildDownloadControl
  } = {},
): Promise<void> {
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    await options.control?.wait()
    const lower = entry.name.toLowerCase()
    // .minecraft — это игровой корень сборки; остальные скрытые файлы пропускаем.
    if ((entry.name.startsWith('.') && lower !== MC_DIR) || entry.name === '__MACOSX') continue
    const full = path.join(directory, entry.name)

    if (entry.isDirectory()) {
      if (baseRel === '' && options.skipDirs?.has(lower)) continue
      if (KNOWN_FOLDERS.has(lower)) {
        await walkDirectory(full, lower, result, options)
      } else if (lower === MC_DIR || (baseRel === '' && lower === 'overrides')) {
        await walkDirectory(full, '', result, options)
      } else if (baseRel === '' && lower === 'client-overrides') {
        await walkDirectory(full, '', result, options)
      } else {
        await walkDirectory(
          full,
          baseRel ? `${baseRel}/${entry.name}` : entry.name,
          result,
          options,
        )
      }
      continue
    }

    if (!entry.isFile()) continue
    if (baseRel === '' && options.skipFiles?.has(lower)) continue
    const mapped = await classifyFile(full, baseRel)
    if (mapped) result.push(mapped)
  }
}

async function classifyFile(source: string, baseRel: string): Promise<MappedFile | null> {
  const fileName = path.basename(source)
  const lower = fileName.toLowerCase()
  const extension = path.extname(lower)

  if (baseRel) {
    const bucket = baseRel.split('/')[0] ?? ''
    const kind = BUCKET_KINDS[bucket] ?? 'root'
    // Внутри mods оставляем только моды, внутри shaderpacks/resourcepacks — архивы.
    if (bucket === 'mods' && extension !== '.jar' && extension !== '.zip') return null
    return { source, rel: `${baseRel}/${fileName}`, kind }
  }

  if (lower === 'options.txt' || lower === 'servers.dat') {
    return { source, rel: fileName, kind: 'root' }
  }

  if (extension === '.jar') {
    return { source, rel: `mods/${fileName}`, kind: 'mod' }
  }

  if (extension === '.zip') {
    const kind = await detectZipKind(source)
    return {
      source,
      rel: `${kind === 'shader' ? 'shaderpacks' : 'resourcepacks'}/${fileName}`,
      kind,
    }
  }

  if (extension === '.json' || extension === '.cfg' || extension === '.toml') {
    return { source, rel: `config/${fileName}`, kind: 'config' }
  }

  // Неизвестные файлы в корне сборки не копируем: иначе они могут затереть
  // options.txt, servers.dat и другие файлы игрока.
  return null
}

async function detectZipKind(source: string): Promise<'shader' | 'resourcepack'> {
  const entries = await readZipEntries(source).catch(() => [])
  const inferred = inferredKindFromEntries(entries, '.zip')
  return inferred === 'shader' ? 'shader' : 'resourcepack'
}

async function inspectMods(
  id: string,
  mapped: MappedFile[],
  allowFabricOnForge: boolean,
  onProgress?: (fraction: number, detail?: string) => void,
  control?: BuildDownloadControl,
): Promise<InspectedDropFile[]> {
  const mods: InspectedDropFile[] = []
  const modItems = mapped.filter((item) => item.kind === 'mod')
  for (let index = 0; index < modItems.length; index += 1) {
    const item = modItems[index]
    if (!item) continue
    await control?.wait()
    onProgress?.(index / Math.max(1, modItems.length), path.basename(item.source))
    try {
      const inspected = await inspectDroppedPaths(id, [item.source], { allowFabricOnForge })
      mods.push(...inspected)
    } catch (error) {
      // Ошибку проверки конкретного мода показываем в списке совместимости,
      // а не теряем молча.
      logger.warn('Не удалось проверить мод из сборки', item.source, error)
      mods.push({
        kind: 'mod',
        fileName: path.basename(item.source),
        path: item.source,
        inspectionError:
          error instanceof Error && error.message ? error.message : 'Не удалось проверить мод.',
      })
    }
  }
  await control?.wait()
  onProgress?.(1)
  return mods
}

/** Sinytra Connector позволяет запускать Fabric-моды на Forge/NeoForge. */
async function allowsFabricOnForge(
  instance: Instance,
  paths: string[],
  mapped: MappedFile[],
): Promise<boolean> {
  if (instance.loader !== 'forge' && instance.loader !== 'neoforge') return false
  if ((instance.modFiles ?? []).some((file) => /connector/i.test(file))) return true
  if (mapped.some((item) => item.kind === 'mod' && /connector/i.test(path.basename(item.rel)))) {
    return true
  }
  return pathsContainConnector(paths)
}

function buildName(paths: string[], builds: InstanceBuild[]): string {
  if (paths.length === 1) {
    const name = path.basename(paths[0] ?? '').replace(/\.(zip|rar)$/i, '')
    if (name) return name.slice(0, 60)
  }
  return `Сборка ${builds.length + 1}`
}

function isArchivePath(filePath: string): boolean {
  const extension = path.extname(filePath).toLowerCase()
  return extension === '.zip' || extension === '.rar'
}

async function readArchiveEntries(filePath: string) {
  return isRarArchive(filePath) ? readRarEntries(filePath) : readZipEntries(filePath)
}

async function readArchiveEntryText(filePath: string, targetName: string): Promise<string | null> {
  return isRarArchive(filePath)
    ? readRarEntryText(filePath, targetName)
    : readZipEntryText(filePath, targetName)
}

function requireId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppException('VALIDATION_FAILED', 'Некорректный идентификатор версии.')
  }
  return value.trim()
}

function requirePaths(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new AppException('VALIDATION_FAILED', 'Нет файлов для импорта.')
  }
  return value
    .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
    .map((item) => item.trim())
}

async function uniqueTarget(directory: string, fileName: string): Promise<string> {
  const extension = path.extname(fileName)
  const base = path.basename(fileName, extension)
  let candidate = fileName
  let index = 2
  while (await exists(path.join(directory, candidate))) {
    candidate = `${base} (${index})${extension}`
    index += 1
  }
  return path.join(directory, candidate)
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.access(target)
    return true
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// ZIP-сборки: определение, манифесты и проверка совместимости
// ---------------------------------------------------------------------------

interface RemotePackFile {
  /** Путь относительно .minecraft (Modrinth). */
  rel?: string
  urls?: string[]
  sha1?: string
  size?: number
  /** CurseForge: проект и файл, ссылку получаем через API. */
  projectId?: string
  fileId?: string
}

interface PackManifestInfo {
  kind: 'modrinth' | 'curseforge'
  mcVersion?: string
  loader?: LoaderType
  loaderVersion?: string
  overrides: string[]
  remote: RemotePackFile[]
}

function normalizeZipName(name: string): string {
  return name.replaceAll('\\', '/').replace(/^\.\/+/, '')
}

/** Префикс общей корневой папки архива (например «pack/») или пустая строка. */
function archiveRootPrefix(names: string[]): string {
  const firstEntry = names[0] ?? ''
  const first = firstEntry.split('/')[0] ?? ''
  if (!first || !firstEntry.includes('/')) return ''
  if (ARCHIVE_STRUCTURE_NAMES.has(first.toLowerCase())) return ''
  const prefix = `${first}/`
  return names.every((name) => name.startsWith(prefix)) ? prefix : ''
}

/**
 * ZIP/RAR считается сборкой, если в нём есть манифест CurseForge/Modrinth или
 * моды (.jar) в mods/, .minecraft/mods/ либо overrides/.
 */
async function isModpackArchive(archivePath: string): Promise<boolean> {
  if (!isArchivePath(archivePath)) return false
  const entries = await readArchiveEntries(archivePath).catch(() => [])
  if (entries.length === 0) return false
  const names = entries.map((entry) => normalizeZipName(entry.name)).filter(Boolean)
  const prefix = archiveRootPrefix(names)
  const relative = names.map((name) => (prefix ? name.slice(prefix.length) : name))
  const lower = new Set(relative.map((name) => name.toLowerCase()))

  if (lower.has('modrinth.index.json') || lower.has('manifest.json')) {
    if (await readPackManifest(archivePath).catch(() => null)) return true
  }

  return relative.some((name) => {
    const lowerName = name.toLowerCase()
    if (!lowerName.endsWith('.jar')) return false
    const parts = lowerName.split('/')
    return (
      parts.includes('mods') || parts.includes('overrides') || parts.includes('client-overrides')
    )
  })
}

async function readPackManifest(archivePath: string): Promise<PackManifestInfo | null> {
  if (!isArchivePath(archivePath)) return null
  const entries = await readArchiveEntries(archivePath).catch(() => [])
  const names = entries.map((entry) => normalizeZipName(entry.name)).filter(Boolean)
  if (names.length === 0) return null
  const prefix = archiveRootPrefix(names)
  const relative = new Set(
    names.map((name) =>
      (prefix && name.startsWith(prefix) ? name.slice(prefix.length) : name).toLowerCase(),
    ),
  )

  if (relative.has('modrinth.index.json')) {
    const text = await readArchiveEntryText(archivePath, `${prefix}modrinth.index.json`).catch(
      () => null,
    )
    const data = parseJsonObject(text)
    if (!data) return null
    const deps = isRecord(data.dependencies) ? data.dependencies : {}
    const loader = loaderFromModrinthDeps(deps)
    const mcVersion = readString(deps.minecraft)
    const remote: RemotePackFile[] = []
    for (const raw of Array.isArray(data.files) ? data.files : []) {
      if (!isRecord(raw)) continue
      const env = isRecord(raw.env) ? raw.env : {}
      if (env.client === 'unsupported') continue
      const rel = safePackPath(raw.path)
      if (!rel) continue
      const urls = Array.isArray(raw.downloads)
        ? raw.downloads.filter((url): url is string => isSafeRemoteUrl(url))
        : []
      if (urls.length === 0) continue
      const hashes = isRecord(raw.hashes) ? raw.hashes : {}
      const sha1 = readString(hashes.sha1)?.toLowerCase()
      const size =
        typeof raw.fileSize === 'number' && raw.fileSize > 0 ? Math.round(raw.fileSize) : undefined
      remote.push({
        rel,
        urls,
        ...(sha1 ? { sha1 } : {}),
        ...(size ? { size } : {}),
      })
    }
    return {
      kind: 'modrinth',
      ...(mcVersion ? { mcVersion } : {}),
      ...(loader.loader ? { loader: loader.loader } : {}),
      ...(loader.loaderVersion ? { loaderVersion: loader.loaderVersion } : {}),
      overrides: ['overrides', 'client-overrides'],
      remote,
    }
  }

  if (relative.has('manifest.json')) {
    const text = await readArchiveEntryText(archivePath, `${prefix}manifest.json`).catch(() => null)
    const data = parseJsonObject(text)
    if (!data) return null
    const minecraft = isRecord(data.minecraft) ? data.minecraft : null
    const rawFiles = Array.isArray(data.files) ? data.files : null
    if (!minecraft && !rawFiles) return null
    const mcVersion = minecraft ? readString(minecraft.version) : undefined
    const loader = loaderFromCurseManifest(minecraft)
    const rawOverrides = readString(data.overrides)
      ?.replaceAll('\\', '/')
      .replace(/^\/+|\/+$/g, '')
    const overrides =
      rawOverrides && !rawOverrides.split('/').includes('..')
        ? [rawOverrides, 'client-overrides']
        : ['overrides', 'client-overrides']
    const remote: RemotePackFile[] = []
    for (const raw of rawFiles ?? []) {
      if (!isRecord(raw)) continue
      if (raw.required === false) continue
      const projectId = readId(raw.projectID)
      const fileId = readId(raw.fileID)
      if (!projectId || !fileId) continue
      remote.push({ projectId, fileId })
    }
    return {
      kind: 'curseforge',
      ...(mcVersion ? { mcVersion } : {}),
      ...(loader.loader ? { loader: loader.loader } : {}),
      ...(loader.loaderVersion ? { loaderVersion: loader.loaderVersion } : {}),
      overrides,
      remote,
    }
  }

  return null
}

function loaderFromModrinthDeps(deps: Record<string, unknown>): {
  loader?: LoaderType
  loaderVersion?: string
} {
  const fabric = readString(deps['fabric-loader'])
  if (fabric) return { loader: 'fabric', loaderVersion: fabric }
  const quilt = readString(deps['quilt-loader'])
  if (quilt) return { loader: 'quilt', loaderVersion: quilt }
  const neoforge = readString(deps.neoforge)
  if (neoforge) return { loader: 'neoforge', loaderVersion: neoforge }
  const forge = readString(deps.forge)
  if (forge) return { loader: 'forge', loaderVersion: forge }
  return {}
}

function loaderFromCurseManifest(minecraft: Record<string, unknown> | null): {
  loader?: LoaderType
  loaderVersion?: string
} {
  if (!minecraft) return {}
  const loaders = Array.isArray(minecraft.loaders) ? minecraft.loaders : []
  const ordered = [...loaders].sort(
    (a, b) => Number(isRecord(b) && b.primary === true) - Number(isRecord(a) && a.primary === true),
  )
  for (const entry of ordered) {
    if (!isRecord(entry)) continue
    const id = readString(entry.id)
    if (!id) continue
    const match = /^(forge|fabric|quilt|neoforge)-(.+)$/i.exec(id)
    if (!match) continue
    const name = (match[1] ?? '').toLowerCase()
    if (name === 'forge' || name === 'fabric' || name === 'quilt' || name === 'neoforge') {
      const version = match[2]?.trim()
      return { loader: name, ...(version ? { loaderVersion: version } : {}) }
    }
  }
  return {}
}

/** Удалённые файлы из манифестов сборок (CurseForge / Modrinth). */
async function readRemotePackFiles(
  paths: string[],
  skip: Set<string>,
  control?: BuildDownloadControl,
): Promise<RemotePackFile[]> {
  const files: RemotePackFile[] = []
  const seenRel = new Set<string>()
  const seenCurse = new Set<string>()
  for (const target of paths) {
    await control?.wait()
    if (!isArchivePath(target)) continue
    const base = path.basename(target).toLowerCase()
    if (skip.has(`${base}#manifest`) || skip.has(base)) continue
    const manifest = await readPackManifest(target).catch(() => null)
    if (!manifest) continue
    for (const file of manifest.remote) {
      // Один и тот же файл не должен скачиваться дважды, даже если он
      // упомянут в нескольких манифестах или строках списка.
      if (file.rel) {
        const key = file.rel.toLowerCase()
        if (seenRel.has(key)) continue
        seenRel.add(key)
      } else if (file.projectId && file.fileId) {
        const key = `${file.projectId}:${file.fileId}`
        if (seenCurse.has(key)) continue
        seenCurse.add(key)
      }
      files.push(file)
    }
  }
  return files
}

function normalizeSkip(value: unknown): Set<string> {
  const result = new Set<string>()
  if (!Array.isArray(value)) return result
  for (const item of value) {
    if (typeof item !== 'string') continue
    const clean = item.trim().replaceAll('\\', '/').toLowerCase()
    if (clean) result.add(clean)
  }
  return result
}

function isSkipped(item: MappedFile, skip: Set<string>): boolean {
  if (skip.size === 0) return false
  if (skip.has(path.basename(item.source).toLowerCase())) return true
  if (skip.has(item.rel.toLowerCase())) return true
  return false
}

function kindForPath(rel: string): BuildFileKind {
  const bucket = rel.split('/')[0]?.toLowerCase() ?? ''
  return BUCKET_KINDS[bucket] ?? 'root'
}

function safePackFileName(value: string): string {
  const base = value.replaceAll('\\', '/').split('/').pop()?.trim() ?? ''
  if (!base || base === '.' || base === '..') return ''
  let clean = ''
  for (const char of base) {
    const code = char.charCodeAt(0)
    if (code < 32) continue
    clean += '<>:"|?*'.includes(char) ? '_' : char
  }
  return clean
}

/** Безопасный путь относительно .minecraft: без абсолютных путей и «..». */
function safePackPath(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const clean = value
    .replaceAll('\\', '/')
    .replace(/^\.\/+/, '')
    .replace(/\/+/g, '/')
    .trim()
  if (!clean) return null
  if (clean.startsWith('/') || /^[a-zA-Z]:/.test(clean)) return null
  const parts = clean.split('/')
  if (parts.some((part) => part === '..' || part === '.' || part === '')) return null
  return parts.join('/')
}

/** Ссылка из манифеста сборки: только http(s), без логина/пароля и мусора. */
function isSafeRemoteUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false
  const clean = value.trim()
  if (!clean || /\s/.test(clean)) return false
  try {
    const parsed = new URL(clean)
    return (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      Boolean(parsed.hostname) &&
      !parsed.username &&
      !parsed.password
    )
  } catch {
    return false
  }
}

function parseJsonObject(text: string | null): Record<string, unknown> | null {
  if (!text) return null
  try {
    const data: unknown = JSON.parse(text)
    return isRecord(data) ? data : null
  } catch {
    return null
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const clean = value.trim()
  return clean ? clean : undefined
}

function readId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return readString(value)
}

function normalizeBuildError(error: unknown, control?: BuildDownloadControl): unknown {
  if (isBuildCancelled(error)) return error
  if (control?.cancelled || isDownloadCancelled(error)) return new BuildCancelledError()
  return error
}

async function cleanupTempDirs(dirs: string[]): Promise<void> {
  await Promise.all(
    dirs.map((dir) => fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)),
  )
}
