import fs from 'node:fs/promises'
import path from 'node:path'
import type { BuildFileEntry, InstanceBuild } from '@shared/types/instance'
import { AppException } from '../utils/ipc'
import { logger } from '../utils/logger'
import { instancePath, readInstanceById } from './instanceScanner'
import { moveFileWithFallback, writeFileAtomic } from './fsSafe'

const BUILDS_FILE = 'builds.json'
const MC_DIR = '.minecraft'
const DISABLED_DIR = '.disabled-builds'

interface StoredBuilds {
  builds: InstanceBuild[]
}

/** Возвращает сборки версии, отключённые всё ещё перечислены. */
export async function listInstanceBuilds(rawId: unknown): Promise<InstanceBuild[]> {
  const id = requireId(rawId)
  const instance = await readInstanceById(id)
  if (!instance) throw new AppException('INSTANCES_FAILED', 'Версия не найдена.')
  return (await readBuilds(id)).builds
}

/** Сохраняет новую сборку. Вызывается после раскладки файлов по папкам. */
export async function addInstanceBuild(
  id: string,
  name: string,
  files: BuildFileEntry[],
  iconUrl?: string,
  skipped?: string[],
): Promise<InstanceBuild> {
  // Несколько сборок могут устанавливаться в одну версию одновременно:
  // чтение и запись builds.json идут строго по очереди, иначе одна запись
  // перетрёт другую.
  return withBuildsLock(id, async () => {
    const data = await readBuilds(id)
    const skippedInfo = normalizeSkipped(skipped)
    const build: InstanceBuild = {
      id: randomBuildId(),
      name: normalizeName(name, data.builds.length + 1),
      createdAt: Date.now(),
      enabled: true,
      files,
      ...(isSafeIconUrl(iconUrl) ? { iconUrl: iconUrl.trim() } : {}),
      ...(skippedInfo.length > 0 ? { skipped: skippedInfo } : {}),
    }
    data.builds.unshift(build)
    await writeBuilds(id, data)
    return build
  })
}

const buildsLocks = new Map<string, Promise<void>>()

async function withBuildsLock<T>(id: string, task: () => Promise<T>): Promise<T> {
  const previous = buildsLocks.get(id) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = previous.then(() => current)
  buildsLocks.set(id, tail)
  await previous.catch(() => undefined)
  try {
    return await task()
  } finally {
    release()
    if (buildsLocks.get(id) === tail) buildsLocks.delete(id)
  }
}

/** Включает/выключает сборку: файлы физически переносятся в скрытую папку. */
export async function setInstanceBuildEnabled(
  rawId: unknown,
  rawBuildId: unknown,
  enabled: boolean,
): Promise<InstanceBuild[]> {
  const id = requireId(rawId)
  const buildId = requireBuildId(rawBuildId)
  return withBuildsLock(id, async () => {
    const instance = await readInstanceById(id)
    if (!instance) throw new AppException('INSTANCES_FAILED', 'Версия не найдена.')

    const data = await readBuilds(id)
    const build = data.builds.find((item) => item.id === buildId)
    if (!build) throw new AppException('INSTANCES_FAILED', 'Сборка не найдена.')
    if (build.enabled === enabled) return data.builds

    const root = instancePath(id)
    const live = path.join(root, MC_DIR)
    // Файлы, которые нужны другой включённой сборке, трогать нельзя.
    const otherEnabledKeys = new Set(
      data.builds
        .filter((item) => item.id !== build.id && item.enabled)
        .flatMap((item) => item.files.map((file) => fileKey(file.path))),
    )
    const undo: Array<() => Promise<void>> = []
    const cleanup: Array<() => Promise<void>> = []
    const previousEnabled = build.enabled

    try {
      if (enabled) {
        const sourceRoot = disabledBuildPath(root, build.id)
        for (const file of build.files) {
          if (!isSafeRelative(file.path)) continue
          const livePath = safeJoin(live, file.path)
          const source = safeJoin(sourceRoot, file.path)

          if (await exists(livePath)) {
            // Живая копия уже есть (в том числе её вернула другая сборка) —
            // скрытая копия этой сборки больше не нужна, но удалим её только
            // после успешной записи builds.json.
            cleanup.push(() => fs.rm(source, { force: true }).catch(() => undefined))
            continue
          }
          if (await exists(source)) {
            await moveFile(source, livePath)
            undo.push(() => moveFile(livePath, source))
            continue
          }

          // Файл мог остаться в скрытой папке другой сборки.
          const otherCopy = await findDisabledCopy(root, data.builds, file.path, build.id)
          if (otherCopy) {
            await fs.mkdir(path.dirname(livePath), { recursive: true })
            await fs.copyFile(otherCopy, livePath)
            undo.push(() => fs.rm(livePath, { force: true }).catch(() => undefined))
          }
        }
        build.enabled = true
        cleanup.push(() =>
          fs.rm(sourceRoot, { recursive: true, force: true }).catch(() => undefined),
        )
      } else {
        const targetRoot = disabledBuildPath(root, build.id)
        for (const file of build.files) {
          if (!isSafeRelative(file.path)) continue
          if (file.kind === 'saves') continue
          // Другая сборка ещё использует этот файл — оставляем его в игре.
          if (otherEnabledKeys.has(fileKey(file.path))) continue

          const livePath = safeJoin(live, file.path)
          const target = safeJoin(targetRoot, file.path)
          if (await exists(livePath)) {
            await moveFile(livePath, target)
            undo.push(() => moveFile(target, livePath))
          }
        }
        build.enabled = false
      }

      await writeBuilds(id, data)
    } catch (error) {
      build.enabled = previousEnabled
      for (const revert of undo.reverse()) {
        await revert().catch((undoError: unknown) => {
          logger.warn('Не удалось откатить перенос файлов сборки', undoError)
        })
      }
      throw error
    }

    // Метаданные уже сохранены: убираем ставшие лишними скрытые копии.
    for (const task of cleanup) await task()
    return data.builds
  })
}

/**
 * Удаляет сборку и только её файлы. Миры (saves) в сборки не записываются,
 * поэтому никогда не затрагиваются. Файлы, общие с другими сборками,
 * сохраняются для них.
 */
export async function removeInstanceBuild(
  rawId: unknown,
  rawBuildId: unknown,
): Promise<InstanceBuild[]> {
  const id = requireId(rawId)
  const buildId = requireBuildId(rawBuildId)
  return withBuildsLock(id, async () => {
    const instance = await readInstanceById(id)
    if (!instance) throw new AppException('INSTANCES_FAILED', 'Версия не найдена.')

    const data = await readBuilds(id)
    const build = data.builds.find((item) => item.id === buildId)
    if (!build) return data.builds

    const root = instancePath(id)
    const live = path.join(root, MC_DIR)
    const disabled = disabledBuildPath(root, build.id)
    const remaining = data.builds.filter((item) => item.id !== build.id)

    // Сначала фиксируем удаление в builds.json: если запись не удалась,
    // файлы и скрытые копии остаются нетронутыми.
    data.builds = remaining
    await writeBuilds(id, data)

    for (const file of build.files) {
      if (!isSafeRelative(file.path)) continue
      if (file.kind === 'saves') continue

      const key = fileKey(file.path)
      const refs = remaining.filter((item) =>
        item.files.some((entry) => fileKey(entry.path) === key),
      )
      const enabledRefs = refs.filter((item) => item.enabled)
      const livePath = safeJoin(live, file.path)
      const ownDisabled = safeJoin(disabled, file.path)

      if (enabledRefs.length > 0) {
        // Файл нужен включённой сборке — оставляем как есть.
        continue
      }

      try {
        if (refs.length > 0) {
          // Все остальные сборки выключены — прячем файл в их скрытую папку.
          const targetBuild = refs[0]
          if (!targetBuild) continue
          const targetDisabled = safeJoin(disabledBuildPath(root, targetBuild.id), file.path)
          if (build.enabled) {
            if (await exists(livePath)) {
              if (await exists(targetDisabled)) {
                await fs.rm(livePath, { force: true }).catch(() => undefined)
              } else {
                await moveFile(livePath, targetDisabled)
              }
            } else if ((await exists(ownDisabled)) && !(await exists(targetDisabled))) {
              await fs.mkdir(path.dirname(targetDisabled), { recursive: true })
              await fs.copyFile(ownDisabled, targetDisabled)
            }
          } else if ((await exists(ownDisabled)) && !(await exists(targetDisabled))) {
            // Удаляем выключенную сборку: её скрытая копия ещё может
            // понадобиться другой выключенной сборке. Живой файл не трогаем.
            await fs.mkdir(path.dirname(targetDisabled), { recursive: true })
            await fs.copyFile(ownDisabled, targetDisabled)
          }
          continue
        }

        // Живой файл принадлежит сборке, только если она включена и файл
        // числится за ней. У выключенной сборки в игре может лежать чужой
        // (ручной или другой сборки) файл с тем же именем — его не удаляем.
        if (build.enabled) {
          await fs.rm(livePath, { force: true }).catch((error: unknown) => {
            logger.warn('Не удалось удалить файл сборки', livePath, error)
          })
        }
      } catch (error) {
        logger.warn('Не удалось перенести общий файл удаляемой сборки', error)
      }
    }
    await fs.rm(disabled, { recursive: true, force: true }).catch((error: unknown) => {
      logger.warn('Не удалось удалить скрытую папку сборки', disabled, error)
    })
    return data.builds
  })
}

function fileKey(value: string): string {
  return value.replaceAll('\\', '/').toLowerCase()
}

/**
 * Убирает ссылку на файл из всех сборок: файл удалён из папки версии вручную.
 * Сама сборка остаётся, даже если файлов в ней не осталось.
 */
export async function forgetBuildFile(rawId: unknown, rawPath: unknown): Promise<InstanceBuild[]> {
  const id = requireId(rawId)
  if (typeof rawPath !== 'string') {
    throw new AppException('VALIDATION_FAILED', 'Некорректный путь файла сборки.')
  }
  const relative = rawPath.replaceAll('\\', '/')
  if (!isSafeRelative(relative)) {
    throw new AppException('VALIDATION_FAILED', 'Некорректный путь файла сборки.')
  }

  const key = fileKey(relative)
  return withBuildsLock(id, async () => {
    const data = await readBuilds(id)
    let changed = false
    for (const build of data.builds) {
      const files = build.files.filter((file) => fileKey(file.path) !== key)
      if (files.length !== build.files.length) {
        build.files = files
        changed = true
      }
    }
    if (changed) await writeBuilds(id, data)
    return data.builds
  })
}

async function moveFile(from: string, to: string): Promise<void> {
  await fs.mkdir(path.dirname(to), { recursive: true })
  await fs.rm(to, { force: true }).catch(() => undefined)
  await moveFileWithFallback(from, to)
}

/** Ищет копию файла в скрытых папках других сборок. */
async function findDisabledCopy(
  root: string,
  builds: InstanceBuild[],
  relative: string,
  excludeId: string,
): Promise<string | null> {
  for (const build of builds) {
    if (build.id === excludeId) continue
    const candidate = safeJoin(disabledBuildPath(root, build.id), relative)
    if (await exists(candidate)) return candidate
  }
  return null
}

function disabledBuildPath(root: string, buildId: string): string {
  if (buildId === '.' || buildId === '..' || !/^[A-Za-z0-9._-]+$/.test(buildId)) {
    throw new AppException('VALIDATION_FAILED', 'Некорректный идентификатор сборки.')
  }
  return path.join(root, DISABLED_DIR, buildId)
}

async function readBuilds(id: string): Promise<StoredBuilds> {
  const file = path.join(instancePath(id), BUILDS_FILE)
  let text = ''
  try {
    text = await fs.readFile(file, 'utf8')
  } catch (error) {
    // Пустой список допустим только при отсутствии файла. Любая другая
    // ошибка чтения не должна приводить к перезаписи существующих сборок.
    if (isNotFound(error)) return { builds: [] }
    throw error
  }
  if (!text.trim()) return { builds: [] }

  try {
    const parsed = JSON.parse(text) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('builds.json: ожидался объект')
    }
    const rawBuilds = (parsed as StoredBuilds).builds
    if (!Array.isArray(rawBuilds)) {
      throw new Error('builds.json: поле builds не является массивом')
    }
    return {
      builds: rawBuilds
        .map(normalizeBuild)
        .filter((build): build is InstanceBuild => build !== null),
    }
  } catch (error) {
    // Не обнуляем список молча: сохраняем повреждённый файл и пытаемся
    // восстановить хотя бы отключённые сборки из .disabled-builds.
    logger.error('builds.json повреждён, восстанавливаем список сборок', error)
    await backupCorruptFile(file)
    return { builds: await recoverBuildsFromDisabled(id) }
  }
}

/** Копия повреждённого файла рядом — чтобы данные можно было вернуть вручную. */
async function backupCorruptFile(file: string): Promise<void> {
  const backup = `${file}.corrupt-${Date.now()}`
  await fs.copyFile(file, backup).catch((error: unknown) => {
    logger.error('Не удалось сохранить копию повреждённого builds.json', error)
    throw error
  })
}

/**
 * Восстанавливает отключённые сборки: каждая папка в .disabled-builds —
 * это сборка (id = имя папки, все файлы внутри принадлежат ей).
 */
async function recoverBuildsFromDisabled(id: string): Promise<InstanceBuild[]> {
  const root = instancePath(id)
  const disabledRoot = path.join(root, DISABLED_DIR)
  const entries = await fs.readdir(disabledRoot, { withFileTypes: true }).catch(() => [])
  const builds: InstanceBuild[] = []

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (!/^[A-Za-z0-9._-]+$/.test(entry.name)) continue
    const files = await listFilesRecursive(path.join(disabledRoot, entry.name))
    builds.push({
      id: entry.name,
      name: entry.name,
      createdAt: Date.now(),
      enabled: false,
      files,
    })
  }

  return builds
}

async function listFilesRecursive(directory: string, base = ''): Promise<BuildFileEntry[]> {
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => [])
  const result: BuildFileEntry[] = []

  for (const entry of entries) {
    const relative = base ? `${base}/${entry.name}` : entry.name
    if (!isSafeRelative(relative)) continue
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      result.push(...(await listFilesRecursive(full, relative)))
      continue
    }
    if (!entry.isFile()) continue
    const stat = await fs.stat(full).catch(() => null)
    result.push({ path: relative, kind: kindFromPath(relative), size: stat?.size ?? 0 })
  }

  return result
}

function kindFromPath(relative: string): BuildFileEntry['kind'] {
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

async function writeBuilds(id: string, data: StoredBuilds): Promise<void> {
  const file = path.join(instancePath(id), BUILDS_FILE)
  await writeFileAtomic(file, JSON.stringify(data, null, 2))
}

function normalizeBuild(value: unknown): InstanceBuild | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const rawId = typeof raw.id === 'string' ? raw.id.trim().slice(0, 64) : ''
  // id используется как имя папки в .disabled-builds. Никаких разделителей
  // пути и ".." — иначе импортированный builds.json может выйти за пределы
  // папки версии.
  if (!rawId || rawId === '.' || rawId === '..' || !/^[A-Za-z0-9._-]+$/.test(rawId)) {
    return null
  }
  if (typeof raw.name !== 'string') return null
  const files: BuildFileEntry[] = []
  if (Array.isArray(raw.files)) {
    for (const item of raw.files) {
      if (!item || typeof item !== 'object') continue
      const file = item as Record<string, unknown>
      const filePath = typeof file.path === 'string' ? file.path.replaceAll('\\', '/') : ''
      if (!isSafeRelative(filePath)) continue
      const kind = isBuildFileKind(file.kind) ? file.kind : 'mod'
      files.push({
        path: filePath,
        kind,
        size: typeof file.size === 'number' && Number.isFinite(file.size) ? file.size : 0,
      })
    }
  }
  const skipped = normalizeSkipped(raw.skipped)
  return {
    id: rawId,
    name: raw.name.slice(0, 60),
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
    enabled: raw.enabled !== false,
    files,
    ...(isSafeIconUrl(raw.iconUrl) ? { iconUrl: raw.iconUrl.trim() } : {}),
    ...(skipped.length > 0 ? { skipped } : {}),
  }
}

function normalizeSkipped(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const result: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const text = item.trim()
    if (!text) continue
    const clamped = text.slice(0, 300)
    if (seen.has(clamped)) continue
    seen.add(clamped)
    result.push(clamped)
    if (result.length >= 200) break
  }
  return result
}

function isNotFound(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

function isSafeIconUrl(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 2048 && /^https?:\/\//i.test(value.trim())
}

function isBuildFileKind(value: unknown): value is BuildFileEntry['kind'] {
  return (
    value === 'mod' ||
    value === 'shader' ||
    value === 'resourcepack' ||
    value === 'config' ||
    value === 'script' ||
    value === 'root' ||
    value === 'saves'
  )
}

function requireId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppException('VALIDATION_FAILED', 'Некорректный идентификатор версии.')
  }
  return value.trim()
}

function requireBuildId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppException('VALIDATION_FAILED', 'Некорректный идентификатор сборки.')
  }
  const id = value.trim()
  if (id === '.' || id === '..' || !/^[A-Za-z0-9._-]+$/.test(id)) {
    throw new AppException('VALIDATION_FAILED', 'Некорректный идентификатор сборки.')
  }
  return id
}

function normalizeName(name: string, index: number): string {
  const trimmed = name.trim().slice(0, 60)
  return trimmed || `Сборка ${index}`
}

function randomBuildId(): string {
  return `build-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

function isSafeRelative(value: string): boolean {
  if (!value || value.startsWith('/') || /^[a-zA-Z]:/.test(value)) return false
  return !value.split('/').some((part) => part === '..' || part === '')
}

function safeJoin(root: string, relative: string): string {
  const target = path.resolve(root, relative)
  const base = path.resolve(root)
  if (target !== base && !target.startsWith(`${base}${path.sep}`)) {
    throw new AppException('VALIDATION_FAILED', 'Некорректный путь файла сборки.')
  }
  return target
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.access(target)
    return true
  } catch {
    return false
  }
}
