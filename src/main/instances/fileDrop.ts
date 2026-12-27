import fs from 'node:fs/promises'
import path from 'node:path'
import {
  CONTENT_KINDS,
  type ContentKind,
  type DuplicateInfo,
  type ImportFileEntry,
  type ImportFileResult,
  type ImportFilesResult,
  type InspectedDropFile,
  type Instance,
  type LoaderType,
  type ModIssue,
} from '@shared/types/instance'
import {
  expectedPackFormat,
  inferredKindFromEntries,
  matchVersionRange,
  readContentIdentity,
  readContentMetadata,
  readZipEntries,
  shaderNameFromEntries,
} from './modMetadata'
import { instancePath, readInstanceById } from './instanceScanner'
import { mergeModIssues } from './modIssues'
import { AppException } from '../utils/ipc'

const FOLDERS: Record<ContentKind, string> = {
  mod: 'mods',
  shader: 'shaderpacks',
  resourcepack: 'resourcepacks',
}

const MAX_DROP_ITEMS = 500
/** Импорт принимает столько же файлов, сколько показывает проверка перетаскивания. */
const MAX_IMPORT_ITEMS = MAX_DROP_ITEMS

interface ExistingContent {
  mods: Map<string, string>
  shaderpacks: Map<string, string>
  resourcepacks: Map<string, string>
}

/**
 * Принимает пути из webUtils.getPathForFile, рекурсивно собирает .jar/.zip
 * и проверяет каждый файл с учётом выбранной версии: тип, дубликаты,
 * загрузчик, версию Minecraft, Iris и pack_format.
 */
export async function inspectDroppedPaths(
  rawInstanceId: unknown,
  rawPaths: unknown,
  options: { allowFabricOnForge?: boolean } = {},
): Promise<InspectedDropFile[]> {
  const instanceId = requirePath(rawInstanceId)
  const paths = requirePaths(rawPaths)
  const instance = await readInstanceById(instanceId)
  if (!instance) throw new AppException('INSTANCES_FAILED', 'Версия не найдена.')

  const allowFabricOnForge =
    options.allowFabricOnForge ??
    ((instance.loader === 'forge' || instance.loader === 'neoforge') &&
      ((instance.modFiles ?? []).some((file) => /connector/i.test(file)) ||
        (await pathsContainConnector(paths))))

  const instanceDirectory = instancePath(instanceId)
  const existing = await buildExistingContent(instanceDirectory)
  const irisInstalled =
    (instance.modFiles ?? []).some((file) => /iris/i.test(file)) || existing.mods.has('iris')

  const results: InspectedDropFile[] = []
  const seen = new Set<string>()

  const walk = async (target: string, depth: number): Promise<void> => {
    if (results.length >= MAX_DROP_ITEMS) return
    const stat = await fs.stat(target).catch(() => null)
    if (!stat) return

    if (stat.isFile()) {
      const extension = path.extname(target).toLowerCase()
      if (extension !== '.jar' && extension !== '.zip') return

      const resolved = path.resolve(target)
      if (seen.has(resolved)) return
      seen.add(resolved)

      try {
        results.push(
          await inspectFile(resolved, instance, existing, irisInstalled, allowFabricOnForge),
        )
      } catch (error) {
        // Один повреждённый архив не должен ломать весь пакет, но и молча
        // пропадать из списка он не должен: показываем явную ошибку.
        results.push({
          kind: extension === '.jar' ? 'mod' : 'unknown',
          fileName: path.basename(resolved),
          path: resolved,
          inspectionError:
            error instanceof Error && error.message ? error.message : 'Не удалось проверить файл.',
        })
      }
      return
    }

    if (stat.isDirectory() && depth < 4) {
      const entries = await fs.readdir(target, { withFileTypes: true }).catch(() => [])
      for (const entry of entries) {
        if (results.length >= MAX_DROP_ITEMS) break
        if (entry.name.startsWith('.')) continue
        await walk(path.join(target, entry.name), depth + 1)
      }
    }
  }

  for (const target of paths) await walk(target, 0)
  return results.sort((a, b) => a.fileName.localeCompare(b.fileName))
}

/** Ищет признаки Sinytra Connector в перетащенных файлах/папках. */
export async function pathsContainConnector(paths: string[], depth = 0): Promise<boolean> {
  if (depth > 5) return false
  for (const target of paths) {
    const name = path.basename(target).toLowerCase()
    if (name.includes('connector') || name === '.connector') return true

    const stat = await fs.stat(target).catch(() => null)
    if (!stat?.isDirectory()) continue
    const entries = await fs.readdir(target, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.name.toLowerCase().includes('connector')) return true
    }
    const nested = entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => path.join(target, entry.name))
    if (nested.length > 0 && (await pathsContainConnector(nested, depth + 1))) return true
  }
  return false
}

/** Копирует пакет файлов и сохраняет предупреждения для проблемных установок. */
export async function importDroppedFiles(
  rawInstanceId: unknown,
  rawEntries: unknown,
): Promise<ImportFilesResult> {
  const instanceId = requirePath(rawInstanceId)
  const entries = requireEntries(rawEntries)
  const instanceDirectory = instancePath(instanceId)
  const instanceStat = await fs.stat(instanceDirectory).catch(() => null)
  if (!instanceStat?.isDirectory()) {
    throw new AppException('INSTANCES_FAILED', 'Версия не найдена.')
  }

  const items: ImportFileResult[] = []
  const forcedIssues: ModIssue[] = []
  const clearedFiles: string[] = []
  const processed = new Set<string>()

  for (const entry of entries) {
    if (processed.has(entry.path)) continue
    processed.add(entry.path)

    const copied = await copyFileToInstance(instanceDirectory, entry)
    items.push({ fileName: copied.fileName, folder: copied.folder })
    clearedFiles.push(copied.fileName)

    if (entry.forced && entry.reason) {
      forcedIssues.push({
        file: copied.fileName,
        reason: entry.reason,
        severity: 'warning',
        forced: true,
      })
    }
  }

  await mergeModIssues(instanceDirectory, forcedIssues, clearedFiles)
  return { items }
}

async function inspectFile(
  filePath: string,
  instance: Instance,
  existing: ExistingContent,
  irisInstalled: boolean,
  allowFabricOnForge: boolean,
): Promise<InspectedDropFile> {
  const fileName = path.basename(filePath)
  const extension = path.extname(fileName).toLowerCase()
  const entries = await readZipEntries(filePath).catch(() => [])
  const metadata = await readContentMetadata(filePath)
  const kind = inferredKindFromEntries(entries, extension)

  let sourceLoader: LoaderType | undefined
  let requiredMcVersion: string | undefined
  let versionCompatible: boolean | undefined
  let modId: string | undefined
  let shaderName: string | undefined
  let shaderIrisMissing: boolean | undefined
  let packName: string | undefined
  let packFormat: number | undefined
  let expectedFormat: number | undefined
  let packFormatCompatible: boolean | undefined
  let duplicate: DuplicateInfo | undefined
  let bridgeLoader = false

  if (kind === 'mod') {
    modId = metadata.mod?.id || stripExtension(fileName)
    const variants = metadata.mod?.variants ?? []
    const preferred =
      variants.find((variant) => variant.loader === instance.loader) ??
      (instance.loader === 'quilt'
        ? variants.find((variant) => variant.loader === 'fabric')
        : undefined) ??
      variants.find((variant) => variant.loader === undefined) ??
      variants[0]
    sourceLoader = preferred?.loader ?? metadata.mod?.loader ?? loaderFromFileName(fileName)
    const metadataRange = preferred?.mcRange ?? metadata.mod?.mcRange
    const fileNameVersion = detectMcVersion(fileName, instance.mcVersion)
    const rangeResult = metadataRange
      ? matchVersionRange(instance.mcVersion, metadataRange)
      : undefined

    if (rangeResult !== undefined) {
      // У многих Forge-модов versionRange в mods.toml устаревший/ошибочный.
      // Если в имени файла явно указана совпадающая версия MC — доверяем ей.
      versionCompatible =
        rangeResult === false &&
        fileNameVersion &&
        versionMatches(instance.mcVersion, fileNameVersion)
          ? true
          : rangeResult === false &&
              preferred?.legacy === true &&
              metadataRange &&
              sameLegacyLine(instance.mcVersion, metadataRange)
            ? true
            : rangeResult
    } else if (fileNameVersion) {
      versionCompatible = versionMatches(instance.mcVersion, fileNameVersion)
    }

    requiredMcVersion = metadataRange || fileNameVersion
    bridgeLoader = allowFabricOnForge && (sourceLoader === 'fabric' || sourceLoader === 'quilt')
    duplicate = findDuplicate(existing.mods, modId, fileName, FOLDERS.mod)
  } else if (kind === 'shader') {
    shaderName = metadata.shader?.name || shaderNameFromEntries(entries, fileName)
    shaderIrisMissing = !irisInstalled
    duplicate = findDuplicate(existing.shaderpacks, shaderName, fileName, FOLDERS.shader)
  } else if (kind === 'resourcepack') {
    packName = metadata.pack?.name || stripExtension(fileName)
    packFormat = metadata.pack?.packFormat
    expectedFormat = expectedPackFormat(instance.mcVersion)
    if (expectedFormat !== undefined) {
      const supported = metadata.pack?.supportedFormats
      packFormatCompatible = supported
        ? supported.includes(expectedFormat)
        : packFormat !== undefined
          ? packFormat === expectedFormat
          : undefined
    }
    duplicate = findDuplicate(existing.resourcepacks, packName, fileName, FOLDERS.resourcepack)
  } else {
    duplicate = findUnknownDuplicate(existing, fileName)
  }

  return {
    kind,
    fileName,
    path: filePath,
    sourceLoader,
    requiredMcVersion,
    versionCompatible,
    modId,
    shaderName,
    shaderIrisMissing,
    packName,
    packFormat,
    expectedPackFormat: expectedFormat,
    packFormatCompatible,
    duplicate,
    bridgeLoader,
  }
}

async function buildExistingContent(instanceDirectory: string): Promise<ExistingContent> {
  const existing: ExistingContent = {
    mods: new Map(),
    shaderpacks: new Map(),
    resourcepacks: new Map(),
  }

  const scanFolder = async (folder: string, kind: ContentKind): Promise<void> => {
    const directory = path.join(instanceDirectory, '.minecraft', folder)
    const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => [])
    const target =
      kind === 'mod'
        ? existing.mods
        : kind === 'shader'
          ? existing.shaderpacks
          : existing.resourcepacks

    for (const entry of entries) {
      // Папки внутри mods/resourcepacks (например, распакованный мод) не
      // являются установленным файлом и не должны попадать в карту дублей.
      if (!entry.isFile()) continue
      if (!/\.(jar|zip)$/i.test(entry.name)) continue
      const fullPath = path.join(directory, entry.name)
      const identity = await readContentIdentity(fullPath, kind).catch(() =>
        stripExtension(entry.name),
      )
      if (identity) target.set(identity.toLowerCase(), entry.name)
      target.set(stripExtension(entry.name).toLowerCase(), entry.name)
    }
  }

  await Promise.all([
    scanFolder('mods', 'mod'),
    scanFolder('shaderpacks', 'shader'),
    scanFolder('resourcepacks', 'resourcepack'),
  ])
  return existing
}

function findDuplicate(
  existing: Map<string, string>,
  identifier: string,
  fileName: string,
  folder: string,
): DuplicateInfo | undefined {
  const byId = existing.get(identifier.toLowerCase())
  const byName = existing.get(stripExtension(fileName).toLowerCase())
  const existingFile = byId ?? byName
  if (!existingFile) return undefined
  return { folder, existingFile, identifier }
}

function findUnknownDuplicate(
  existing: ExistingContent,
  fileName: string,
): DuplicateInfo | undefined {
  const base = stripExtension(fileName).toLowerCase()
  const mod = existing.mods.get(base)
  if (mod) return { folder: FOLDERS.mod, existingFile: mod, identifier: base }
  const pack = existing.resourcepacks.get(base)
  if (pack) return { folder: FOLDERS.resourcepack, existingFile: pack, identifier: base }
  return undefined
}

async function copyFileToInstance(
  instanceDirectory: string,
  entry: ImportFileEntry,
): Promise<ImportFileResult> {
  const sourcePath = requirePath(entry.path)
  const kind = entry.kind
  if (!isContentKind(kind)) {
    throw new AppException('VALIDATION_FAILED', 'Неизвестный тип файла.')
  }

  const sourceStat = await fs.stat(sourcePath).catch(() => null)
  if (!sourceStat?.isFile()) {
    throw new AppException('VALIDATION_FAILED', `Файл не найден: ${path.basename(sourcePath)}`)
  }

  const fileName = path.basename(sourcePath)
  const extension = path.extname(fileName).toLowerCase()
  if (kind === 'mod' && extension !== '.jar' && extension !== '.zip') {
    throw new AppException('VALIDATION_FAILED', 'Моды должны быть .jar или .zip файлами.')
  }
  if (kind === 'resourcepack' && extension !== '.zip') {
    throw new AppException('VALIDATION_FAILED', 'Ресурспаки должны быть .zip файлами.')
  }
  if (kind === 'shader' && extension !== '.zip' && extension !== '.jar') {
    throw new AppException('VALIDATION_FAILED', 'Шейдеры должны быть .zip или .jar файлами.')
  }

  const folder = FOLDERS[kind]
  const targetDirectory = path.join(instanceDirectory, '.minecraft', folder)
  await fs.mkdir(targetDirectory, { recursive: true })

  const target = await uniqueTarget(targetDirectory, fileName)
  await fs.copyFile(sourcePath, target)

  return { fileName: path.basename(target), folder }
}

function requirePaths(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new AppException('VALIDATION_FAILED', 'Нет файлов для обработки.')
  }
  if (value.length > MAX_IMPORT_ITEMS) {
    throw new AppException('VALIDATION_FAILED', 'Слишком много файлов за один раз.')
  }
  return value
    .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
    .map((item) => item.trim())
}

function requireEntries(value: unknown): ImportFileEntry[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new AppException('VALIDATION_FAILED', 'Нет файлов для установки.')
  }
  if (value.length > MAX_IMPORT_ITEMS) {
    throw new AppException('VALIDATION_FAILED', 'Слишком много файлов за один раз.')
  }

  return value.map((item, index) => {
    if (!item || typeof item !== 'object') {
      throw new AppException('VALIDATION_FAILED', `Некорректная запись файла #${index + 1}.`)
    }
    const raw = item as Record<string, unknown>
    const filePath = typeof raw.path === 'string' ? raw.path.trim() : ''
    const kind = isContentKind(raw.kind) ? raw.kind : null
    if (!filePath || !kind) {
      throw new AppException('VALIDATION_FAILED', `Некорректная запись файла #${index + 1}.`)
    }
    return {
      path: filePath,
      kind,
      forced: raw.forced === true,
      reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 500) : undefined,
    }
  })
}

function requirePath(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppException('VALIDATION_FAILED', 'Некорректный путь к файлу.')
  }
  return value.trim()
}

function isContentKind(value: unknown): value is ContentKind {
  return typeof value === 'string' && (CONTENT_KINDS as readonly string[]).includes(value)
}

function stripExtension(fileName: string): string {
  return path.basename(fileName, path.extname(fileName))
}

function detectMcVersion(fileName: string, preferredVersion?: string): string | undefined {
  const name = fileName.replace(/\.(jar|zip)$/i, '')
  const preferred = preferredVersion?.trim()
  const preferredParts = preferred?.split('.').filter(Boolean) ?? []

  const candidates = [
    ...name.matchAll(
      /(?<![\d.])(1\.(?:[7-9]|1[0-9]|2[0-9])(?:\.\d{1,2})?|26\.\d+(?:\.\d+)?)(?![\d.])/g,
    ),
  ]
    .map((match) => match[1])
    .filter((value): value is string => Boolean(value))

  if (!preferred) return candidates.at(-1)

  // Точное совпадение с версией инстанса — самый надёжный признак.
  if (candidates.includes(preferred)) return preferred

  // Версия может быть записана короче: 1.20 вместо 1.20.1.
  return candidates.find((candidate) => {
    const parts = candidate.split('.')
    if (parts.length >= preferredParts.length) return false
    return parts.every((part, index) => part === preferredParts[index])
  })
}

function loaderFromFileName(fileName: string): LoaderType | undefined {
  if (/\bneoforge\b/i.test(fileName)) return 'neoforge'
  if (/\bforge\b/i.test(fileName)) return 'forge'
  if (/\bfabric\b/i.test(fileName)) return 'fabric'
  if (/\bquilt\b/i.test(fileName)) return 'quilt'
  return undefined
}

function versionMatches(instanceVersion: string, required: string): boolean {
  return (
    instanceVersion === required ||
    instanceVersion.startsWith(`${required}.`) ||
    required.startsWith(`${instanceVersion}.`)
  )
}

/** Старые mcmod.info: 1.12.1 и 1.12.2 считаем одной совместимой линией. */
function sameLegacyLine(instanceVersion: string, range: string): boolean {
  const instance = /^(\d+)\.(\d+)/.exec(instanceVersion)
  const required = /^(\d+)\.(\d+)/.exec(range.trim())
  return Boolean(
    instance?.[1] &&
    instance[2] &&
    required?.[1] &&
    required[2] &&
    instance[1] === required[1] &&
    instance[2] === required[2],
  )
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
