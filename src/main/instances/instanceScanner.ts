import fs from 'node:fs/promises'
import path from 'node:path'
import { INSTANCE_NAME_MAX_LENGTH } from '@shared/constants'
import {
  defaultInstanceName,
  isDefaultInstanceName,
  LOADER_TYPES,
  type CopyInstanceOptions,
  type CreateInstanceInput,
  type Instance,
  type InstancePatch,
  type LoaderType,
} from '@shared/types/instance'
import { getSettings } from '../store/settings'
import { AppException } from '../utils/ipc'
import { logger } from '../utils/logger'
import { applyLoaderProfile, isForgeOptiFineCompatible, removeLoaderProfiles } from './loaders'
import { createLoaderReporter } from './loaderProgress'
import { readModIssues } from './modIssues'
import { installOptimizationMods } from './modrinth'

const CFG_FILE = 'instance.cfg'
const MC_DIR = '.minecraft'
const VERSION_PATTERN = /^\d+\.\d+(\.\d+)?$/
const VERSION_ID_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,31}$/

type CfgRecord = Record<string, string>

/**
 * Очередь записей на инстанс. Без неё два параллельных read-modify-write
 * (например, сохранение настроек и начисление времени после игры) затирают
 * изменения друг друга.
 */
const instanceLocks = new Map<string, Promise<unknown>>()

async function withInstanceLock<T>(id: string, task: () => Promise<T>): Promise<T> {
  const previous = instanceLocks.get(id) ?? Promise.resolve()
  const run = previous.catch(() => undefined).then(task)
  instanceLocks.set(id, run)
  try {
    return await run
  } finally {
    if (instanceLocks.get(id) === run) instanceLocks.delete(id)
  }
}

/** Возвращает путь к папке инстанса, не создавая её. */
export function instancePath(id: string): string {
  const root = path.resolve(getSettings().instancesDirectory)
  if (!id) return root

  const name = id.trim()
  const invalid =
    !name ||
    name === '.' ||
    name === '..' ||
    name.includes('/') ||
    name.includes('\\') ||
    name.includes(':') ||
    name.includes('\0')
  if (invalid) {
    throw new AppException('VALIDATION_FAILED', 'Некорректный идентификатор версии.')
  }

  const target = path.resolve(root, name)
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    throw new AppException('VALIDATION_FAILED', 'Некорректный идентификатор версии.')
  }
  return target
}

export async function listInstances(): Promise<Instance[]> {
  const root = await ensureRoot()
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => [])
  const instances: Instance[] = []

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const instance = await readInstance(entry.name).catch(() => null)
    if (instance) instances.push(instance)
  }

  return instances.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
}

/** Публичное имя для IPC-канала instances:scan. */
export const scanInstances = listInstances

/** Публичное чтение одного инстанса для импорта файлов. */
export async function readInstanceById(id: string): Promise<Instance | null> {
  return readInstance(id)
}

export async function createInstance(
  rawInput: unknown,
): Promise<{ instance: Instance; skippedMods: string[] }> {
  const input = validateCreateInput(rawInput)
  const settings = getSettings()
  const root = await ensureRoot()
  const existing = await listInstances()
  const id = `${slugify(input.name)}-${randomSuffix()}`
  const directory = path.join(root, id)
  const minecraft = path.join(directory, MC_DIR)

  try {
    await fs.mkdir(path.join(minecraft, 'versions'), { recursive: true })
    await fs.mkdir(path.join(minecraft, 'mods'), { recursive: true })
    await fs.mkdir(path.join(minecraft, 'shaderpacks'), { recursive: true })
    await fs.mkdir(path.join(minecraft, 'resourcepacks'), { recursive: true })
    await fs.mkdir(path.join(minecraft, 'saves'), { recursive: true })
    await fs.mkdir(path.join(directory, 'logs'), { recursive: true })

    let loader: LoaderType = 'vanilla'
    let loaderVersion: string | undefined
    if (input.loader !== 'vanilla') {
      loaderVersion = await applyLoaderProfile(
        directory,
        input.mcVersion,
        input.loader,
        input.loaderVersion,
        createLoaderReporter('create', input.loader),
      )
      loader = input.loader
    }

    const instance: Instance = {
      id,
      name: input.name,
      mcVersion: input.mcVersion,
      loader,
      loaderVersion,
      iconKey: input.iconKey || settings.defaultInstanceIcon?.trim() || undefined,
      modsCount: 0,
      installed: false,
      modFiles: [],
      shaderFiles: [],
      resourcePackFiles: [],
      order: existing.reduce((max, item) => Math.max(max, item.order), -1) + 1,
      installedAt: Date.now(),
      playtimeSeconds: 0,
      running: false,
      modIssues: [],
      minMemoryMb: settings.minMemoryMb,
      maxMemoryMb: settings.maxMemoryMb,
      javaPath: settings.javaPath || undefined,
      jvmArgs: settings.jvmArgs || undefined,
      // Не фиксируем глобальные значения в новой версии: пока пользователь не
      // изменит их в настройках версии, действуют значения из настроек.
    }

    await writeCfg(directory, instance)

    let skippedMods: string[] = []
    if (
      (input.loader === 'fabric' || input.loader === 'quilt') &&
      input.optimizationMods.length > 0
    ) {
      skippedMods = await installOptimizationMods(
        input.mcVersion,
        input.loader,
        input.optimizationMods,
        path.join(minecraft, 'mods'),
      )
    }

    const created = await readInstance(id)
    if (!created) throw new AppException('INSTANCES_FAILED', 'Не удалось прочитать версию.')
    return { instance: created, skippedMods }
  } catch (error) {
    await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

/** Копирует версию вместе с выбранным содержимым. */
export async function copyInstance(rawId: unknown, rawOptions: unknown): Promise<Instance> {
  const id = typeof rawId === 'string' ? rawId.trim() : ''
  if (!id) throw new AppException('VALIDATION_FAILED', 'Версия не найдена.')

  const source = await readInstance(id)
  if (!source) throw new AppException('INSTANCES_FAILED', 'Версия не найдена.')

  const options = validateCopyOptions(rawOptions)
  const sourceDirectory = instancePath(id)
  const root = await ensureRoot()
  const existing = await listInstances()

  const requestedName = options.name?.trim() ?? ''
  const name = (requestedName || `${source.name} (копия)`).slice(0, INSTANCE_NAME_MAX_LENGTH)
  const newId = `${slugify(name)}-${randomSuffix()}`
  const directory = path.join(root, newId)
  const exclusions = copyExclusions(options)

  try {
    await fs.cp(sourceDirectory, directory, {
      recursive: true,
      force: true,
      errorOnExist: false,
      filter: (src) => {
        const relative = path.relative(sourceDirectory, src)
        if (!relative) return true
        const normalized = relative.split(path.sep).join('/').toLowerCase()
        return !exclusions.some(
          (excluded) => normalized === excluded || normalized.startsWith(`${excluded}/`),
        )
      },
    })

    const instance: Instance = {
      ...source,
      id: newId,
      name,
      groupId: options.groupId?.trim() || undefined,
      order: existing.reduce((max, item) => Math.max(max, item.order), -1) + 1,
      installedAt: Date.now(),
      lastLaunch: options.copyPlaytime ? source.lastLaunch : undefined,
      playtimeSeconds: options.copyPlaytime ? source.playtimeSeconds : 0,
      running: false,
      modIssues: options.copyMods ? source.modIssues : [],
      modFiles: [],
      shaderFiles: [],
      resourcePackFiles: [],
    }

    await writeCfg(directory, instance)

    const created = await readInstance(newId)
    if (!created) throw new AppException('INSTANCES_FAILED', 'Не удалось прочитать версию.')
    return created
  } catch (error) {
    await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

export async function updateInstance(id: string, rawPatch: unknown): Promise<Instance> {
  return withInstanceLock(id, async () => {
    const directory = instancePath(id)
    const current = await readInstance(id)
    if (!current) throw new AppException('INSTANCES_FAILED', 'Инстанс не найден.')

    const patch = validatePatch(rawPatch)
    const next: Instance = { ...current, ...patch }
    next.minMemoryMb = clamp(next.minMemoryMb ?? 1024, 512, 65536)
    next.maxMemoryMb = clamp(next.maxMemoryMb ?? 4096, next.minMemoryMb, 65536)

    await writeCfg(directory, next)
    const updated = await readInstance(id)
    if (!updated) throw new AppException('INSTANCES_FAILED', 'Не удалось прочитать версию.')
    return updated
  })
}

export async function removeInstance(id: string): Promise<void> {
  const directory = instancePath(id)
  await fs.rm(directory, { recursive: true, force: true })
}

/**
 * Forge 1.20.1 47.4.x не запускается с OptiFine. Если в версии уже лежит
 * OptiFine, а Forge новее совместимого, один раз переустанавливаем Forge
 * на совместимую сборку и обновляем instance.cfg.
 */
export async function ensureOptiFineForgeCompatibility(
  id: string,
  onProgress?: (percent: number, detail?: string) => void,
): Promise<Instance | null> {
  return withInstanceLock(id, async () => {
    const current = await readInstance(id)
    if (!current || current.loader !== 'forge') return null
    if (
      !current.loaderVersion ||
      isForgeOptiFineCompatible(current.mcVersion, current.loaderVersion)
    ) {
      return null
    }

    const directory = instancePath(id)
    const mods = await fs.readdir(path.join(directory, MC_DIR, 'mods')).catch(() => [])
    if (!mods.some((name) => /^optifine.*\.jar$/i.test(name))) return null

    try {
      await removeLoaderProfiles(directory, current.mcVersion, 'forge')
      const reporter = createLoaderReporter(id, 'forge')
      const loaderVersion = await applyLoaderProfile(
        directory,
        current.mcVersion,
        'forge',
        undefined,
        (stage, percent, detail) => {
          reporter(stage, percent, detail)
          onProgress?.(percent, detail)
        },
      )
      await writeCfg(directory, { ...current, loaderVersion })
      return (await readInstance(id)) ?? { ...current, loaderVersion }
    } catch (error) {
      // Профиль Forge уже удалён — возвращаем прежнюю сборку, чтобы версия
      // не осталась без рабочего профиля.
      await applyLoaderProfile(
        directory,
        current.mcVersion,
        'forge',
        current.loaderVersion,
        () => undefined,
      ).catch((rollbackError: unknown) => {
        logger.warn('Не удалось восстановить профиль Forge', rollbackError)
      })
      throw error
    }
  })
}

/**
 * Ставит загрузчик поверх ванильной версии или возвращает инстанс к Vanilla.
 * Папка mods не затрагивается.
 */
export async function setLoader(
  id: string,
  rawLoader: unknown,
  rawLoaderVersion?: string,
): Promise<Instance> {
  return withInstanceLock(id, () => setLoaderLocked(id, rawLoader, rawLoaderVersion))
}

async function setLoaderLocked(
  id: string,
  rawLoader: unknown,
  rawLoaderVersion?: string,
): Promise<Instance> {
  const loader = validateLoader(rawLoader)
  const requestedVersion =
    typeof rawLoaderVersion === 'string' ? rawLoaderVersion.trim().slice(0, 64) : ''
  const directory = instancePath(id)
  const current = await readInstance(id)
  if (!current) throw new AppException('INSTANCES_FAILED', 'Инстанс не найден.')

  // Если название не переименовывали вручную, держим в нём актуальный загрузчик:
  // «1.20.1 Forge» → «1.20.1 Fabric» → «1.20.1».
  const autoName = isDefaultInstanceName(current.name, current.mcVersion)
    ? defaultInstanceName(current.mcVersion, loader)
    : current.name

  if (loader === 'vanilla') {
    if (current.loader !== 'vanilla') {
      await removeLoaderProfiles(directory, current.mcVersion, current.loader)
    }
    await writeCfg(directory, {
      ...current,
      name: autoName,
      loader: 'vanilla',
      loaderVersion: undefined,
    })
  } else {
    const previousLoader = current.loader
    const previousVersion = current.loaderVersion
    let removedPrevious = false
    if (previousLoader !== 'vanilla' && previousLoader !== loader) {
      await removeLoaderProfiles(directory, current.mcVersion, previousLoader)
      removedPrevious = true
    }
    try {
      const loaderVersion = await applyLoaderProfile(
        directory,
        current.mcVersion,
        loader,
        requestedVersion || undefined,
        createLoaderReporter(id, loader),
      )
      await writeCfg(directory, { ...current, name: autoName, loader, loaderVersion })
    } catch (error) {
      // Если установка нового загрузчика сорвалась уже после удаления старого,
      // возвращаем профиль прежнего: instance.cfg всё ещё указывает на него.
      if (removedPrevious && previousLoader !== 'vanilla') {
        await applyLoaderProfile(
          directory,
          current.mcVersion,
          previousLoader,
          previousVersion,
          () => undefined,
        ).catch((rollbackError: unknown) => {
          logger.warn('Не удалось восстановить профиль прежнего загрузчика', rollbackError)
        })
      }
      throw error
    }
  }

  const updated = await readInstance(id)
  if (!updated) throw new AppException('INSTANCES_FAILED', 'Не удалось прочитать версию.')
  return updated
}

async function ensureRoot(): Promise<string> {
  const root = getSettings().instancesDirectory
  await fs.mkdir(root, { recursive: true })
  return root
}

async function readInstance(id: string): Promise<Instance | null> {
  const directory = instancePath(id)
  let stat

  try {
    stat = await fs.stat(directory)
  } catch {
    return null
  }
  if (!stat.isDirectory()) return null

  const [cfgText, profile] = await Promise.all([
    readText(path.join(directory, CFG_FILE)),
    detectVersionProfile(path.join(directory, MC_DIR)),
  ])
  const cfg = parseCfg(cfgText)
  const cfgVersion = cfg.mcVersion?.trim() ?? ''
  // Версия из instance.cfg — то, что пользователь выбирал при создании.
  // Профиль в versions/ может остаться от другой версии/старой установки.
  const mcVersion = cfgVersion || profile.mcVersion || 'unknown'
  const cfgProfileMatches = !cfgVersion || !profile.mcVersion || profile.mcVersion === cfgVersion
  const installed = await isGameInstalled(path.join(directory, MC_DIR, 'versions'), mcVersion)
  const loader =
    cfgProfileMatches && profile.loader !== 'vanilla'
      ? profile.loader
      : isLoader(cfg.loader)
        ? cfg.loader
        : 'vanilla'
  const loaderVersion =
    (cfgProfileMatches ? profile.loaderVersion : undefined) ||
    cfg.loaderVersion?.trim() ||
    undefined

  const [modFiles, shaderFiles, resourcePackFiles, storedIssues] = await Promise.all([
    listFiles(path.join(directory, MC_DIR, 'mods'), ['.jar']),
    listFiles(path.join(directory, MC_DIR, 'shaderpacks'), ['.zip', '.jar']),
    listFiles(path.join(directory, MC_DIR, 'resourcepacks'), ['.zip', '.jar']),
    readModIssues(directory),
  ])
  const modIssues = storedIssues.filter(
    (issue) =>
      modFiles.includes(issue.file) ||
      shaderFiles.includes(issue.file) ||
      resourcePackFiles.includes(issue.file),
  )

  const storedName = cfg.name?.trim() ?? ''
  const name =
    storedName && storedName !== path.basename(directory)
      ? storedName
      : fallbackInstanceName(directory, mcVersion)

  return {
    id,
    name,
    mcVersion,
    loader,
    loaderVersion,
    optifineVersion: cfgProfileMatches ? profile.optifineVersion : undefined,
    iconKey: cfg.iconKey?.trim() || undefined,
    groupId: cfg.groupId?.trim() || undefined,
    modpackId: cfg.modpackId?.trim() || undefined,
    imported: cfg.imported === 'true',
    modsCount: modFiles.length,
    installed,
    modFiles,
    shaderFiles,
    resourcePackFiles,
    order: numberOr(cfg.order, 0),
    installedAt: numberOr(cfg.installedAt, Math.round(stat.birthtimeMs)) || undefined,
    lastLaunch: numberOr(cfg.lastLaunchTime ?? cfg.lastLaunch, 0) || undefined,
    playtimeSeconds: numberOr(cfg.totalTimePlayed ?? cfg.playtimeSeconds, 0),
    running: false,
    modIssues,
    minMemoryMb: clamp(numberOr(cfg.minMemoryMb, 1024), 512, 65536),
    maxMemoryMb: clamp(
      numberOr(cfg.maxMemoryMb, 4096),
      clamp(numberOr(cfg.minMemoryMb, 1024), 512, 65536),
      65536,
    ),
    javaPath: cfg.javaPath?.trim() || undefined,
    jvmArgs: cfg.jvmArgs?.trim() || undefined,
    gameArgs: cfg.gameArgs?.trim() || undefined,
    // Пустое значение — настройка не переопределена в этой версии, поэтому
    // при запуске берётся глобальное значение из настроек лаунчера.
    hideLauncherOnLaunch: parseOptionalBoolean(cfg.hideLauncherOnLaunch),
    closeOnGameExit: parseOptionalBoolean(cfg.closeOnGameExit),
    fullscreen: parseOptionalBoolean(cfg.fullscreen),
    gameWidth: parseOptionalNumber(cfg.gameWidth),
    gameHeight: parseOptionalNumber(cfg.gameHeight),
  }
}

async function writeCfg(directory: string, instance: Instance): Promise<void> {
  const record: Record<string, string> = {
    name: instance.name,
    mcVersion: instance.mcVersion,
    loader: instance.loader,
    loaderVersion: instance.loaderVersion ?? '',
    iconKey: instance.iconKey ?? '',
    groupId: instance.groupId ?? '',
    modpackId: instance.modpackId ?? '',
    imported: instance.imported ? 'true' : '',
    order: String(instance.order),
    installedAt: instance.installedAt ? String(instance.installedAt) : '',
    lastLaunchTime: instance.lastLaunch ? String(instance.lastLaunch) : '',
    totalTimePlayed: String(instance.playtimeSeconds),
    minMemoryMb: instance.minMemoryMb ? String(instance.minMemoryMb) : '',
    maxMemoryMb: instance.maxMemoryMb ? String(instance.maxMemoryMb) : '',
    javaPath: instance.javaPath ?? '',
    jvmArgs: instance.jvmArgs ?? '',
    gameArgs: instance.gameArgs ?? '',
    hideLauncherOnLaunch:
      instance.hideLauncherOnLaunch === undefined
        ? ''
        : instance.hideLauncherOnLaunch
          ? 'true'
          : 'false',
    closeOnGameExit:
      instance.closeOnGameExit === undefined ? '' : instance.closeOnGameExit ? 'true' : 'false',
    fullscreen: instance.fullscreen === undefined ? '' : instance.fullscreen ? 'true' : 'false',
    gameWidth: instance.gameWidth === undefined ? '' : String(instance.gameWidth),
    gameHeight: instance.gameHeight === undefined ? '' : String(instance.gameHeight),
  }

  const text = Object.entries(record)
    .map(([key, value]) => `${key}=${encodeValue(value)}`)
    .join('\n')

  const file = path.join(directory, CFG_FILE)
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(temporary, `${text}\n`, 'utf8')
  try {
    await fs.rename(temporary, file)
  } catch {
    // Windows: переименование поверх занятого файла может не сработать.
    // Копирование не удаляет цель, поэтому при сбое старый cfg остаётся целым.
    await fs.copyFile(temporary, file)
    await fs.rm(temporary, { force: true }).catch(() => undefined)
  }
}

/** Простой INI-подобный формат Prism: key=value, по одному на строку. */
function parseCfg(text: string): CfgRecord {
  const record: CfgRecord = {}
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue
    const index = trimmed.indexOf('=')
    if (index <= 0) continue
    record[trimmed.slice(0, index).trim()] = decodeValue(trimmed.slice(index + 1).trim())
  }
  return record
}

function encodeValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n')
}

function decodeValue(value: string): string {
  return value.replace(/\\(\\|n)/g, (_match, token: string) => (token === 'n' ? '\n' : '\\'))
}

/**
 * Пустая строка в cfg означает «не переопределено»: такие настройки берут
 * значение из глобальных настроек лаунчера. Существующие cfg до появления
 * явного `false` тоже читаются как «не переопределено».
 */
function parseOptionalBoolean(value: string | undefined): boolean | undefined {
  if (value === 'true') return true
  if (value === 'false') return false
  return undefined
}

/** Пустая строка в cfg означает «не переопределено»: берётся глобальное значение. */
function parseOptionalNumber(value: string | undefined): number | undefined {
  const trimmed = value?.trim()
  if (!trimmed) return undefined
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : undefined
}

async function isGameInstalled(versionsDirectory: string, mcVersion: string): Promise<boolean> {
  if (!mcVersion || mcVersion === 'unknown') return false
  const directory = path.join(versionsDirectory, mcVersion)
  const [json, jar] = await Promise.all([
    fs.stat(path.join(directory, `${mcVersion}.json`)).catch(() => null),
    fs.stat(path.join(directory, `${mcVersion}.jar`)).catch(() => null),
  ])
  return Boolean(json?.isFile() && jar?.isFile())
}

async function readText(target: string): Promise<string> {
  try {
    return await fs.readFile(target, 'utf8')
  } catch {
    return ''
  }
}

async function listFiles(directory: string, extensions: string[]): Promise<string[]> {
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => [])
  return entries
    .filter(
      (entry) => entry.isFile() && extensions.some((ext) => entry.name.toLowerCase().endsWith(ext)),
    )
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b))
}

interface VersionProfileInfo {
  mcVersion: string
  loader: LoaderType
  loaderVersion?: string
  /** Версия OptiFine из отдельного профиля (ванильная сборка). */
  optifineVersion?: string
}

/**
 * Читает .minecraft/versions/<ver>/<ver>.json и определяет версию MC
 * и загрузчик по libraries[].name.
 */
async function detectVersionProfile(minecraft: string): Promise<VersionProfileInfo> {
  const versionsDir = path.join(minecraft, 'versions')
  const entries = await fs.readdir(versionsDir, { withFileTypes: true }).catch(() => [])
  // Сначала новые версии: если в папке остались профили от разных версий,
  // не выбираем случайный старый.
  const directories = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => compareVersionStrings(extractVersion(b), extractVersion(a)))

  let fallback: VersionProfileInfo | null = null

  for (const directory of directories) {
    const text = await readText(path.join(versionsDir, directory, `${directory}.json`))
    if (!text) continue

    let data: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(text)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
      data = parsed as Record<string, unknown>
    } catch {
      continue
    }

    const id = typeof data.id === 'string' ? data.id : directory
    const inheritsFrom = typeof data.inheritsFrom === 'string' ? data.inheritsFrom : ''
    const type = typeof data.type === 'string' ? data.type : ''
    const mcVersion =
      inheritsFrom ||
      (type && type !== 'release'
        ? id
        : extractVersion(id) || id || extractVersion(directory) || '')
    const libraries = Array.isArray(data.libraries) ? data.libraries : []
    const names = libraries
      .map((library) => {
        if (!library || typeof library !== 'object') return ''
        const name = (library as { name?: unknown }).name
        return typeof name === 'string' ? name : ''
      })
      .filter(Boolean)

    const detected = detectLoader(names, mcVersion)
    const optifineVersion = detectOptiFineVersion(names)
    if (detected.loader !== 'vanilla') {
      return { mcVersion, ...detected, optifineVersion }
    }
    if (!fallback && mcVersion) {
      fallback = { mcVersion, loader: 'vanilla', optifineVersion }
    } else if (fallback && optifineVersion && fallback.mcVersion === mcVersion) {
      fallback.optifineVersion = optifineVersion
    }
  }

  const exact = directories.find((name) => VERSION_PATTERN.test(name))
  return (
    fallback ?? {
      mcVersion: exact ?? directories[0] ?? '',
      loader: 'vanilla',
    }
  )
}

function detectLoader(
  libraries: string[],
  mcVersion: string,
): { loader: LoaderType; loaderVersion?: string } {
  for (const name of libraries) {
    const [group, artifact, version] = name.split(':')
    if (!group || !artifact || !version) continue

    if (group === 'net.fabricmc' && artifact === 'fabric-loader') {
      return { loader: 'fabric', loaderVersion: version }
    }
    if (group === 'org.quiltmc' && artifact === 'quilt-loader') {
      return { loader: 'quilt', loaderVersion: version }
    }
    if (group === 'net.neoforged' && artifact === 'neoforge') {
      return { loader: 'neoforge', loaderVersion: version }
    }
    if (group === 'net.neoforged.fancymodloader' && artifact === 'loader') {
      return { loader: 'neoforge', loaderVersion: version }
    }
    if (group === 'net.minecraftforge' && (artifact === 'forge' || artifact === 'fmlloader')) {
      const cleaned = version.startsWith(`${mcVersion}-`)
        ? version.slice(mcVersion.length + 1)
        : version
      return { loader: 'forge', loaderVersion: cleaned }
    }
  }

  return { loader: 'vanilla' }
}

/** Версия OptiFine из библиотек профиля (optifine:OptiFine:1.12.2_HD_U_G5). */
function detectOptiFineVersion(libraries: string[]): string | undefined {
  for (const name of libraries) {
    const match = /^optifine:OptiFine:(.+)$/i.exec(name)
    const version = match?.[1]?.trim()
    if (version) return version
  }
  return undefined
}

function extractVersion(value: string): string {
  const match = /^(\d+\.\d+(?:\.\d+)?)/.exec(value)
  return match?.[1] ?? ''
}

/** Сравнение версий вида 1.21.10 > 1.21.9 > 1.20.1. */
function compareVersionStrings(a: string, b: string): number {
  if (a === b) return 0
  if (!a) return 1
  if (!b) return -1
  const left = a.split('.').map((part) => Number(part) || 0)
  const right = b.split('.').map((part) => Number(part) || 0)
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

function validateCreateInput(raw: unknown): CreateInstanceInput & { optimizationMods: string[] } {
  if (!raw || typeof raw !== 'object') {
    throw new AppException('VALIDATION_FAILED', 'Некорректные данные версии.')
  }

  const data = raw as Record<string, unknown>
  const name = typeof data.name === 'string' ? data.name.trim() : ''
  const mcVersion = typeof data.mcVersion === 'string' ? data.mcVersion.trim() : ''

  if (!name || name.length > INSTANCE_NAME_MAX_LENGTH) {
    throw new AppException(
      'VALIDATION_FAILED',
      `Укажите название версии (до ${INSTANCE_NAME_MAX_LENGTH} символов).`,
    )
  }
  if (!VERSION_ID_PATTERN.test(mcVersion)) {
    throw new AppException('VALIDATION_FAILED', 'Укажите версию Minecraft, например 1.21.1.')
  }

  const loader = isLoader(data.loader) ? data.loader : 'vanilla'
  const loaderVersion =
    typeof data.loaderVersion === 'string' ? data.loaderVersion.trim().slice(0, 64) : ''
  const iconKey = typeof data.iconKey === 'string' ? data.iconKey.trim().slice(0, 64) : ''
  const optimizationMods = Array.isArray(data.optimizationMods)
    ? data.optimizationMods
        .filter(
          (value): value is string => typeof value === 'string' && /^[a-z0-9-]{2,64}$/.test(value),
        )
        .slice(0, 20)
    : []

  return {
    name,
    mcVersion,
    loader,
    loaderVersion: loaderVersion || undefined,
    optimizationMods,
    iconKey: iconKey || undefined,
  }
}

function validatePatch(raw: unknown): InstancePatch {
  if (!raw || typeof raw !== 'object') {
    throw new AppException('VALIDATION_FAILED', 'Некорректные данные версии.')
  }

  const data = raw as Record<string, unknown>
  const patch: InstancePatch = {}

  if (typeof data.name === 'string') {
    const name = data.name.trim()
    if (!name || name.length > INSTANCE_NAME_MAX_LENGTH) {
      throw new AppException(
        'VALIDATION_FAILED',
        `Укажите название версии (до ${INSTANCE_NAME_MAX_LENGTH} символов).`,
      )
    }
    patch.name = name
  }
  if (typeof data.iconKey === 'string') patch.iconKey = data.iconKey.trim().slice(0, 64)
  if (typeof data.groupId === 'string') patch.groupId = data.groupId.trim().slice(0, 64)
  if (typeof data.order === 'number' && Number.isFinite(data.order)) {
    patch.order = Math.max(0, Math.round(data.order))
  }
  if (typeof data.playtimeSeconds === 'number' && Number.isFinite(data.playtimeSeconds)) {
    patch.playtimeSeconds = Math.max(0, Math.round(data.playtimeSeconds))
  }
  if (typeof data.lastLaunch === 'number' && Number.isFinite(data.lastLaunch)) {
    patch.lastLaunch = Math.round(data.lastLaunch)
  }
  if (typeof data.minMemoryMb === 'number' && Number.isFinite(data.minMemoryMb)) {
    patch.minMemoryMb = clamp(data.minMemoryMb, 512, 65536)
  }
  if (typeof data.maxMemoryMb === 'number' && Number.isFinite(data.maxMemoryMb)) {
    patch.maxMemoryMb = clamp(data.maxMemoryMb, 512, 65536)
  }
  if (typeof data.javaPath === 'string') patch.javaPath = data.javaPath.trim().slice(0, 4096)
  if (typeof data.jvmArgs === 'string') patch.jvmArgs = data.jvmArgs.trim().slice(0, 8192)
  if (typeof data.gameArgs === 'string') patch.gameArgs = data.gameArgs.trim().slice(0, 2048)
  if (typeof data.hideLauncherOnLaunch === 'boolean') {
    patch.hideLauncherOnLaunch = data.hideLauncherOnLaunch
  }
  if (typeof data.closeOnGameExit === 'boolean') patch.closeOnGameExit = data.closeOnGameExit
  if (typeof data.fullscreen === 'boolean') patch.fullscreen = data.fullscreen
  if (typeof data.gameWidth === 'number' && Number.isFinite(data.gameWidth)) {
    patch.gameWidth = clamp(Math.round(data.gameWidth), 320, 7680)
  }
  if (typeof data.gameHeight === 'number' && Number.isFinite(data.gameHeight)) {
    patch.gameHeight = clamp(Math.round(data.gameHeight), 240, 4320)
  }
  if (typeof data.modpackId === 'string') patch.modpackId = data.modpackId.trim().slice(0, 128)

  return patch
}

function validateLoader(raw: unknown): LoaderType {
  if (isLoader(raw)) return raw
  throw new AppException('VALIDATION_FAILED', 'Неизвестный загрузчик.')
}

function validateCopyOptions(raw: unknown): CopyInstanceOptions {
  if (!raw || typeof raw !== 'object') {
    throw new AppException('VALIDATION_FAILED', 'Некорректные параметры копирования.')
  }

  const data = raw as Record<string, unknown>
  const flag = (key: keyof CopyInstanceOptions): boolean =>
    typeof data[key] === 'boolean' ? (data[key] as boolean) : true
  const name =
    typeof data.name === 'string' ? data.name.trim().slice(0, INSTANCE_NAME_MAX_LENGTH) : undefined
  const groupId = typeof data.groupId === 'string' ? data.groupId.trim().slice(0, 64) : undefined

  return {
    name,
    groupId,
    copyPlaytime: flag('copyPlaytime'),
    copySaves: flag('copySaves'),
    copyOptions: flag('copyOptions'),
    copyResourcePacks: flag('copyResourcePacks'),
    copyScreenshots: flag('copyScreenshots'),
    copyShaderPacks: flag('copyShaderPacks'),
    copyServers: flag('copyServers'),
    copyMods: flag('copyMods'),
  }
}

/** Пути относительно папки версии, которые не попадут в копию. */
function copyExclusions(options: CopyInstanceOptions): string[] {
  const excluded: string[] = []
  if (!options.copySaves) excluded.push('.minecraft/saves')
  if (!options.copyResourcePacks) excluded.push('.minecraft/resourcepacks')
  if (!options.copyScreenshots) excluded.push('.minecraft/screenshots')
  if (!options.copyShaderPacks) excluded.push('.minecraft/shaderpacks')
  if (!options.copyServers) {
    excluded.push('.minecraft/servers.dat', '.minecraft/elite-server-hotkeys.json')
  }
  if (!options.copyOptions) {
    excluded.push('.minecraft/options.txt', '.minecraft/optionsof.txt')
    excluded.push('.minecraft/optionsshaders.txt', '.minecraft/config')
  }
  if (!options.copyMods) {
    excluded.push('.minecraft/mods', '.minecraft/elite-mod-issues.json')
    excluded.push('builds.json', '.disabled-builds')
  }
  return excluded
}

function isLoader(value: unknown): value is LoaderType {
  return typeof value === 'string' && (LOADER_TYPES as readonly string[]).includes(value)
}

function numberOr(value: string | undefined, fallback: number): number {
  const trimmed = value?.trim()
  if (!trimmed) return fallback
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? Math.round(parsed) : fallback
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(Math.round(value), min), max)
}

function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  return slug || 'instance'
}

/**
 * Имя для инстанса без cfg.name. Раньше показывалось имя папки вместе
 * со случайным суффиксом (`26-3-ugtp2`). Теперь суффикс убирается,
 * а версия вида `26-3` превращается обратно в `26.3`.
 */
function fallbackInstanceName(directory: string, mcVersion: string): string {
  const id = path.basename(directory)
  const withoutSuffix = id.replace(/-[a-z0-9]{4,8}$/i, '') || id
  if (/^\d+(?:-\d+)+$/.test(withoutSuffix)) return withoutSuffix.replaceAll('-', '.').slice(0, 20)
  if (withoutSuffix) return withoutSuffix.slice(0, 20)
  return (mcVersion !== 'unknown' ? mcVersion : 'Версия').slice(0, 20)
}

function randomSuffix(): string {
  return Math.random().toString(36).slice(2, 7)
}
