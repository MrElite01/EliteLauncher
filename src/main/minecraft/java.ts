import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { app } from '../tauri/runtime'
import type { DownloadMirror, JavaDetectionResult, JavaRuntimeInfo } from '@shared/types/minecraft'
import { getSettings } from '../store/settings'
import { AppException } from '../utils/ipc'
import { logger } from '../utils/logger'
import { extractZip } from './archive'
import { isLaunchCancelled, cancellationSignal } from './cancel'
import { downloadFile } from './download'
import { replaceFileAtomic } from './atomicFile'
import { resolveJavaMajor } from './versions'

const JAVA_TIMEOUT_MS = 12_000
const JAVA_FALLBACK_CONCURRENCY = 4
const detectionCache = new Map<string, JavaDetectionResult>()
const runtimeCache = new Map<string, RuntimeCacheEntry>()
const persistedRuntimes = new Map<string, PersistedRuntimeEntry>()
let persistedLoadPromise: Promise<void> | null = null
const temurinInstalls = new Map<string, Promise<JavaRuntimeInfo>>()
let persistDirty = false
let persistChain: Promise<void> = Promise.resolve()

interface RuntimeFileInfo {
  size: number
  mtimeMs: number
}

interface JavaVersionInfo {
  version: string
  major: number
}

interface RuntimeCacheEntry extends JavaVersionInfo, RuntimeFileInfo {}

interface PersistedRuntimeEntry extends RuntimeCacheEntry {
  path: string
}

interface RuntimeEntry extends RuntimeFileInfo {
  key: string
  real: string
  first: string
  preferred?: string
  wrapper?: boolean
  version?: string
  major?: number
}

interface DetectedRuntime extends RuntimeEntry {
  version: string
  major: number
}

function detectionKey(expectedMajor: number, settingsPath?: string): string {
  return `${expectedMajor}|${(settingsPath ?? '').trim().toLowerCase()}`
}

function persistedRuntimesPath(): string {
  return path.join(app.getPath('userData'), 'java-runtimes.json')
}

function runtimeKey(realPath: string): string {
  return process.platform === 'win32' ? realPath.toLowerCase() : realPath
}

function runtimeSource(target: string, isCustom: boolean): JavaRuntimeInfo['source'] {
  if (isCustom) return 'custom'
  const managedRoot = getManagedJavaDirectory().toLowerCase()
  return target.toLowerCase().startsWith(managedRoot) ? 'managed' : 'system'
}

function displayRuntimePath(entry: RuntimeEntry): string {
  return entry.preferred ?? entry.real
}

async function loadPersistedRuntimes(): Promise<void> {
  // Общий промис загрузки: второй параллельный вызов дождётся окончания
  // чтения, а не решит, что кэш уже готов и пуст.
  if (persistedLoadPromise) return persistedLoadPromise
  persistedLoadPromise = (async () => {
    try {
      const raw = JSON.parse(await fs.readFile(persistedRuntimesPath(), 'utf8')) as {
        version?: unknown
        runtimes?: unknown
      }
      if (raw?.version !== 1 || !raw.runtimes || typeof raw.runtimes !== 'object') return
      for (const [key, value] of Object.entries(raw.runtimes as Record<string, unknown>)) {
        if (!value || typeof value !== 'object') continue
        const entry = value as Record<string, unknown>
        if (
          typeof entry.path !== 'string' ||
          typeof entry.version !== 'string' ||
          !Number.isInteger(entry.major) ||
          typeof entry.size !== 'number' ||
          typeof entry.mtimeMs !== 'number'
        ) {
          continue
        }
        persistedRuntimes.set(key, {
          path: entry.path,
          version: entry.version,
          major: entry.major as number,
          size: entry.size,
          mtimeMs: entry.mtimeMs,
        })
      }
    } catch {
      // Кэш необязателен: при ошибке просто определим Java заново.
    }
  })()
  return persistedLoadPromise
}

function schedulePersistRuntimes(): void {
  if (!persistDirty) return
  persistDirty = false
  const payload = JSON.stringify(
    { version: 1, runtimes: Object.fromEntries(persistedRuntimes) },
    null,
    2,
  )
  persistChain = persistChain.then(async () => {
    try {
      const target = persistedRuntimesPath()
      await fs.mkdir(path.dirname(target), { recursive: true })
      const temporary = `${target}.${process.pid}.${Date.now().toString(36)}.${Math.random()
        .toString(36)
        .slice(2, 8)}.tmp`
      try {
        await fs.writeFile(temporary, payload, 'utf8')
        await replaceFileAtomic(temporary, target)
      } finally {
        await fs.rm(temporary, { force: true }).catch(() => undefined)
      }
    } catch {
      // Ошибка записи кэша не должна мешать запуску игры.
    }
  })
}

async function statRuntimeFile(target: string): Promise<RuntimeFileInfo | null> {
  const stat = await fs.stat(target).catch(() => null)
  if (!stat?.isFile()) return null
  return { size: stat.size, mtimeMs: Math.trunc(stat.mtimeMs) }
}

async function readReleaseVersion(javaPath: string): Promise<JavaVersionInfo | null> {
  try {
    const release = await fs.readFile(
      path.join(path.dirname(path.dirname(javaPath)), 'release'),
      'utf8',
    )
    const match = /^JAVA_VERSION="([^"]+)"/m.exec(release)
    return match?.[1] ? versionInfo(match[1]) : null
  } catch {
    return null
  }
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const run = async (): Promise<void> => {
    while (true) {
      const index = next++
      if (index >= items.length) return
      results[index] = await worker(items[index]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()))
  return results
}

function isOracleWrapperPath(realPath: string): boolean {
  if (process.platform !== 'win32') return false
  const normalized = realPath.toLowerCase()
  return normalized.includes(`${path.sep}common files${path.sep}oracle${path.sep}java${path.sep}`)
}

function rememberRuntime(entry: RuntimeEntry, parsed: JavaVersionInfo): void {
  const value = {
    version: parsed.version,
    major: parsed.major,
    size: entry.size,
    mtimeMs: entry.mtimeMs,
  }
  runtimeCache.set(entry.key, value)
  persistedRuntimes.set(entry.key, { path: displayRuntimePath(entry), ...value })
  persistDirty = true
}

async function detectRuntimes(
  candidates: string[],
  options: { force?: boolean; preferredPath?: string } = {},
): Promise<DetectedRuntime[]> {
  await loadPersistedRuntimes()
  const force = options.force === true
  const preferredRaw = options.preferredPath?.trim() ?? ''
  const preferredResolved = preferredRaw ? path.resolve(preferredRaw) : ''
  const preferredKey = preferredResolved
    ? process.platform === 'win32'
      ? preferredResolved.toLowerCase()
      : preferredResolved
    : ''

  const resolved = await Promise.all(
    candidates.map(async (candidate) => {
      const normalized = await normalizeJavaPath(candidate)
      if (!normalized) return null
      const real = await fs.realpath(normalized).catch(() => normalized)
      const stat = await statRuntimeFile(real)
      if (!stat) return null
      const candidateResolved = path.resolve(candidate)
      const isPreferred =
        preferredKey !== '' &&
        (process.platform === 'win32' ? candidateResolved.toLowerCase() : candidateResolved) ===
          preferredKey
      return {
        normalized,
        real,
        stat,
        isPreferred,
        wrapper: isOracleWrapperPath(real),
      }
    }),
  )

  // Обёртки Oracle javapath/java8path — это отдельные exe-лончеры, которые
  // при каждом запуске поднимают JVM (до ~1 c). Настоящий JRE обычно уже
  // найден в Program Files или реестре, поэтому такие дубли пропускаем,
  // если есть обычные кандидаты. Явно выбранный пользователем путь оставляем.
  const hasRegularCandidate = resolved.some((item) => item && !item.wrapper)
  const entries = new Map<string, RuntimeEntry>()
  for (const item of resolved) {
    if (!item) continue
    if (hasRegularCandidate && item.wrapper && !item.isPreferred) continue
    const key = runtimeKey(item.real)
    const existing = entries.get(key)
    if (existing) {
      if (item.isPreferred) existing.preferred = item.normalized
      continue
    }
    entries.set(key, {
      key,
      real: item.real,
      first: item.normalized,
      preferred: item.isPreferred ? item.normalized : undefined,
      wrapper: item.wrapper,
      ...item.stat,
    })
  }

  const needRelease: RuntimeEntry[] = []
  for (const entry of entries.values()) {
    if (!force) {
      const cached = runtimeCache.get(entry.key)
      if (cached && cached.size === entry.size && cached.mtimeMs === entry.mtimeMs) {
        entry.version = cached.version
        entry.major = cached.major
        continue
      }
      const persisted = persistedRuntimes.get(entry.key)
      if (persisted && persisted.size === entry.size && persisted.mtimeMs === entry.mtimeMs) {
        entry.version = persisted.version
        entry.major = persisted.major
        runtimeCache.set(entry.key, {
          version: persisted.version,
          major: persisted.major,
          size: persisted.size,
          mtimeMs: persisted.mtimeMs,
        })
        continue
      }
    }
    needRelease.push(entry)
  }

  await Promise.all(
    needRelease.map(async (entry) => {
      const parsed = await readReleaseVersion(entry.real)
      if (!parsed) return
      entry.version = parsed.version
      entry.major = parsed.major
      rememberRuntime(entry, parsed)
    }),
  )

  const needSpawn = needRelease.filter((entry) => entry.version === undefined)
  if (needSpawn.length > 0) {
    const fallback = await runWithConcurrency(
      needSpawn,
      JAVA_FALLBACK_CONCURRENCY,
      async (entry) => {
        const output = await runJavaVersion(entry.real)
        return { entry, parsed: output ? parseJavaVersion(output) : null }
      },
    )
    for (const { entry, parsed } of fallback) {
      if (!parsed) continue
      entry.version = parsed.version
      entry.major = parsed.major
      rememberRuntime(entry, parsed)
    }
  }

  if (persistDirty) schedulePersistRuntimes()

  const detected: DetectedRuntime[] = []
  for (const entry of entries.values()) {
    if (entry.version === undefined || entry.major === undefined) continue
    detected.push(entry as DetectedRuntime)
  }
  return detected
}

async function fileExists(target: string): Promise<boolean> {
  const stat = await fs.stat(target).catch(() => null)
  return Boolean(stat?.isFile())
}

export type JavaProgress = (percent: number, detail: string, downloading?: boolean) => void

/** Рекомендуемая Java для версии Minecraft. */
export function expectedJavaMajor(mcVersion: string): number {
  if (/^[ab]\d/i.test(mcVersion)) return 8
  const snapshot = /^(\d{2})w(\d{2})[a-z]/i.exec(mcVersion)
  if (snapshot?.[1]) {
    const year = Number(snapshot[1])
    // Снимки 1.20.5+ (24w+) требуют Java 21, 1.18–1.20.4 (21w–23w) — Java 17,
    // более старые — Java 8. Раньше все снимки ошибочно считались Java 21.
    if (year >= 24) return 21
    if (year >= 21) return 17
    return 8
  }
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(mcVersion)
  if (!match) return 21
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3] ?? 0)
  if (major > 1) return 25
  if (minor > 20 || (minor === 20 && patch >= 5)) return 21
  if (minor >= 17) return 17
  return 8
}

export function getManagedJavaDirectory(): string {
  return path.join(app.getPath('userData'), 'java')
}

/** Ищет Java в настройках, JAVA_HOME, реестре, PATH и стандартных папках. */
export async function detectJava(
  rawSettingsPath: string | undefined,
  mcVersion = '1.21.1',
  options: { force?: boolean } = {},
): Promise<JavaDetectionResult> {
  const expectedMajor = expectedJavaMajor(mcVersion)
  const settingsPath = rawSettingsPath?.trim() ?? ''
  const cacheKey = detectionKey(expectedMajor, settingsPath)
  const force = options.force === true

  // Повторный запуск не должен заново опрашивать все Java в системе.
  if (!force) {
    const cached = detectionCache.get(cacheKey)
    if (cached?.found) {
      if (await fileExists(cached.found.path)) return cached
      detectionCache.delete(cacheKey)
    }
  } else {
    detectionCache.delete(cacheKey)
  }

  const paths = new Set<string>()

  if (settingsPath) paths.add(settingsPath)
  const javaHome = process.env.JAVA_HOME?.trim()
  if (javaHome) paths.add(path.join(javaHome, 'bin', javaExecutable()))

  for (const entry of (process.env.PATH ?? '').split(path.delimiter)) {
    if (entry.trim()) paths.add(path.join(entry.trim(), javaExecutable()))
  }

  for (const candidate of await managedJavaPaths()) paths.add(candidate)
  for (const candidate of await registryJavaPaths()) paths.add(candidate)
  for (const candidate of await standardJavaPaths()) paths.add(candidate)

  const runtimes = await detectRuntimes([...paths], {
    force,
    preferredPath: settingsPath || undefined,
  })
  const detected: JavaRuntimeInfo[] = runtimes.map((entry) => {
    const target = displayRuntimePath(entry)
    return {
      path: target,
      version: entry.version,
      major: entry.major,
      source: runtimeSource(target, entry.preferred !== undefined),
    }
  })

  detected.sort((a, b) => {
    if (a.source === 'custom' && b.source !== 'custom') return -1
    if (b.source === 'custom' && a.source !== 'custom') return 1
    if (a.major !== b.major) return b.major - a.major
    return a.path.localeCompare(b.path)
  })

  // Для старых версий (Forge 1.12.2 и т. п.) подходит только Java 8:
  // более новые ломают LaunchWrapper. Для 1.17–1.20.4 нужна ровно Java 17:
  // Forge 1.20.1 не читает классы Java 21+.
  const allowNewer = expectedMajor >= 21
  const fits = (item: JavaRuntimeInfo): boolean =>
    item.major === expectedMajor || (allowNewer && item.major > expectedMajor)

  const found =
    detected.find((item) => item.source === 'custom' && fits(item)) ??
    detected.find(fits) ??
    detected[0] ??
    null

  const result: JavaDetectionResult = {
    found,
    candidates: detected,
    expectedMajor,
    managedDirectory: getManagedJavaDirectory(),
  }
  if (found) detectionCache.set(cacheKey, result)
  return result
}

/** Проверяет конкретный java(.exe) и возвращает версию. */
export async function detectJavaPath(
  rawPath: string,
  settingsPath = '',
  options: { force?: boolean } = {},
): Promise<JavaRuntimeInfo | null> {
  const rawMatchesSettings = path.resolve(rawPath) === path.resolve(settingsPath)
  const detected = await detectRuntimes([rawPath], {
    force: options.force === true,
    preferredPath: rawMatchesSettings ? rawPath : undefined,
  })
  const first = detected[0]
  if (!first) return null
  const target = displayRuntimePath(first)
  return {
    path: target,
    version: first.version,
    major: first.major,
    source: rawMatchesSettings ? 'custom' : runtimeSource(target, false),
  }
}

/**
 * Возвращает подходящую Java, а при отсутствии скачивает Temurin JDK.
 * Для 1.20.5+ это JDK 21, для 1.17–1.20.4 — 17, для старых версий — 8.
 */
export async function ensureJava(
  mcVersion: string,
  settingsJavaPath: string,
  onProgress: JavaProgress,
  mirror: DownloadMirror = 'official',
): Promise<JavaRuntimeInfo> {
  const expectedMajor = (await resolveJavaMajor(mcVersion, mirror)) ?? expectedJavaMajor(mcVersion)
  const cacheKey = detectionKey(expectedMajor, settingsJavaPath)
  // Java 9+ не подходит для старых версий: LaunchWrapper из Forge 1.12.2
  // приводит системный загрузчик классов к URLClassLoader и падает с
  // ClassCastException. Для 1.17–1.20.4 тоже нужна ровно Java 17:
  // Forge 1.20.1 (ASM в 47.3.39) не читает классы Java 21+ и падает с
  // Unsupported class file major version. Поэтому «более новая Java»
  // допустима только начиная с 1.20.5 (ожидаемая 21+).
  const allowNewer = expectedMajor >= 21

  const cached = detectionCache.get(cacheKey)
  if (
    cached?.found &&
    (cached.found.major === expectedMajor || (allowNewer && cached.found.major > expectedMajor))
  ) {
    if (await fileExists(cached.found.path)) {
      onProgress(100, `Java ${cached.found.major}: ${cached.found.path}`, false)
      return cached.found
    }
    detectionCache.delete(cacheKey)
  }

  // Если пользователь указал подходящую Java вручную, не сканируем всю систему.
  // Более новая Java допустима там же, где и в detectJava (1.20.5+).
  const customPath = settingsJavaPath.trim()
  if (customPath) {
    const custom = await detectJavaPath(customPath, customPath)
    if (
      custom &&
      (custom.major === expectedMajor || (allowNewer && custom.major > expectedMajor))
    ) {
      detectionCache.set(cacheKey, {
        found: custom,
        candidates: [custom],
        expectedMajor,
        managedDirectory: getManagedJavaDirectory(),
      })
      onProgress(100, `Java ${custom.major}: ${custom.path}`, false)
      return custom
    }
  }

  const detection = await detectJava(settingsJavaPath, mcVersion)

  const preferred =
    detection.candidates.find(
      (item) => item.path === path.resolve(settingsJavaPath) && item.major === expectedMajor,
    ) ??
    detection.candidates.find(
      (item) => item.major === expectedMajor || (allowNewer && item.major > expectedMajor),
    )

  if (preferred) {
    onProgress(100, `Java ${preferred.major}: ${preferred.path}`, false)
    return preferred
  }

  if (!getSettings().autoDownloadJava) {
    throw new AppException(
      'JAVA_FAILED',
      `Не найдена Java ${expectedMajor}. Установите её вручную или включите автоматическую загрузку Java в настройках.`,
    )
  }

  logger.info(`Подходящая Java ${expectedMajor} не найдена, скачиваем Temurin`, { mcVersion })
  return downloadTemurin(expectedMajor, onProgress)
}

/** Скачивает и распаковывает Temurin JDK нужной мажорной версии. */
export async function downloadTemurin(
  major: number,
  onProgress: JavaProgress,
): Promise<JavaRuntimeInfo> {
  // Параллельные запуски/установки одной мажорной Java не должны одновременно
  // качать и распаковывать в одни и те же папки.
  const key = String(major)
  const running = temurinInstalls.get(key)
  if (running) return running
  const task = downloadTemurinInternal(major, onProgress).finally(() => {
    if (temurinInstalls.get(key) === task) temurinInstalls.delete(key)
  })
  temurinInstalls.set(key, task)
  return task
}

async function downloadTemurinInternal(
  major: number,
  onProgress: JavaProgress,
): Promise<JavaRuntimeInfo> {
  const directory = path.join(getManagedJavaDirectory(), `temurin-${major}`)
  const existing = await findJavaInDirectory(directory)
  if (existing) {
    const detected = await detectJavaPath(existing)
    if (detected && detected.major >= major) return detected
  }

  const osName =
    process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux'
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x64'
  const archiveType = process.platform === 'win32' ? 'zip' : 'tar.gz'
  const url = `https://api.adoptium.net/v3/binary/latest/${major}/ga/${osName}/${arch}/jdk/hotspot/normal/eclipse`
  const cacheDirectory = path.join(getManagedJavaDirectory(), 'cache')
  const archivePath = path.join(cacheDirectory, `temurin-${major}-${arch}.${archiveType}`)

  await fs.mkdir(cacheDirectory, { recursive: true })
  onProgress(1, `Скачивание Temurin JDK ${major}`)

  const staging = `${directory}.new-${process.pid}-${Date.now().toString(36)}`
  await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined)

  try {
    await downloadFile([url], archivePath, {
      control: undefined,
      onProgress: (received, total) => {
        const fraction = total > 0 ? received / total : 0
        onProgress(Math.min(85, 1 + fraction * 84), `Скачивание Temurin JDK ${major}`)
      },
    })

    // Распаковываем в отдельную папку: рабочая Java не удаляется, пока
    // новая копия не распакована и не проверена.
    await fs.mkdir(staging, { recursive: true })

    if (archiveType === 'zip') {
      await extractZip(archivePath, staging, {
        exclude: ['META-INF/'],
        signal: cancellationSignal(),
        onEntry: (name, index, total) => {
          if (total > 0) {
            onProgress(85 + (index / total) * 14, `Распаковка Java: ${path.basename(name)}`)
          }
        },
      })
    } else {
      await runTar(archivePath, staging)
      if (cancellationSignal()?.aborted)
        throw new AppException('JAVA_FAILED', 'Установка Java отменена.')
    }

    const stagedJava = await findJavaInDirectory(staging)
    if (!stagedJava) {
      throw new AppException('JAVA_FAILED', 'В архиве Temurin не найден java.')
    }
    const detected = await detectJavaPath(stagedJava)
    if (!detected || detected.major < major) {
      throw new AppException('JAVA_FAILED', 'Скачанная Java не запускается.')
    }

    // Атомарная замена: старая копия остаётся, пока новая не встанет на место.
    const backup = `${directory}.old`
    await fs.rm(backup, { recursive: true, force: true }).catch(() => undefined)
    const hadPrevious = await exists(directory)
    if (hadPrevious) await fs.rename(directory, backup)
    try {
      await fs.rename(staging, directory)
    } catch (renameError) {
      if (hadPrevious) await fs.rename(backup, directory).catch(() => undefined)
      throw renameError
    }
    await fs.rm(backup, { recursive: true, force: true }).catch(() => undefined)

    const javaPath = path.join(directory, path.relative(staging, stagedJava))
    const finalDetected = (await detectJavaPath(javaPath)) ?? {
      ...detected,
      path: javaPath,
    }
    await fs.rm(archivePath, { force: true }).catch(() => undefined)
    onProgress(100, `Java ${finalDetected.major}: ${finalDetected.path}`)
    return finalDetected
  } catch (error) {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined)
    await fs.rm(archivePath, { force: true }).catch(() => undefined)
    if (isLaunchCancelled(error)) throw error
    if (error instanceof AppException) throw error
    throw new AppException(
      'JAVA_FAILED',
      `Не удалось установить Java ${major}. Укажите путь к Java вручную в настройках.`,
      error instanceof Error ? error.message : String(error),
    )
  }
}

async function runJavaVersion(javaPath: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      javaPath,
      ['-version'],
      {
        windowsHide: true,
        timeout: JAVA_TIMEOUT_MS,
        encoding: 'utf8',
        signal: cancellationSignal(),
      },
      (error, stdout, stderr) => {
        const output = `${stdout ?? ''}\n${stderr ?? ''}`.trim()
        if (!output) {
          if (error) resolve(null)
          else resolve(null)
          return
        }
        resolve(output)
      },
    )
  })
}

function versionInfo(version: string): JavaVersionInfo | null {
  const majorMatch = /^(\d+)/.exec(version)
  if (!majorMatch?.[1]) return null
  let major = Number(majorMatch[1])
  if (major === 1) {
    const legacy = /^1\.(\d+)/.exec(version)
    major = Number(legacy?.[1] ?? 8)
  }
  return { version, major }
}

export function parseJavaVersion(output: string): { version: string; major: number } | null {
  const match = /version\s+"([^"]+)"/i.exec(output)
  if (!match?.[1]) return null
  return versionInfo(match[1])
}

async function normalizeJavaPath(rawPath: string): Promise<string | null> {
  const value = rawPath.trim().replace(/^"|"$/g, '')
  if (!value) return null

  const stat = await fs.stat(value).catch(() => null)
  if (!stat) return null
  if (stat.isFile()) return value
  if (!stat.isDirectory()) return null

  const direct = path.join(value, javaExecutable())
  const directStat = await fs.stat(direct).catch(() => null)
  if (directStat?.isFile()) return direct
  const nested = path.join(value, 'bin', javaExecutable())
  const nestedStat = await fs.stat(nested).catch(() => null)
  return nestedStat?.isFile() ? nested : null
}

/** Рекурсивный поиск java внутри папки JDK (глубина 3). */
export async function findJavaInDirectory(directory: string, depth = 0): Promise<string | null> {
  if (depth > 3) return null
  const direct = path.join(directory, 'bin', javaExecutable())
  const directStat = await fs.stat(direct).catch(() => null)
  if (directStat?.isFile()) return direct

  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const found = await findJavaInDirectory(path.join(directory, entry.name), depth + 1)
    if (found) return found
  }
  return null
}

async function managedJavaPaths(): Promise<string[]> {
  const root = getManagedJavaDirectory()
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => [])
  const paths: string[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const found = await findJavaInDirectory(path.join(root, entry.name))
    if (found) paths.push(found)
  }
  return paths
}

async function standardJavaPaths(): Promise<string[]> {
  const roots = [
    process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Eclipse Adoptium') : '',
    process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Java') : '',
    process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Microsoft') : '',
    process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Amazon Corretto') : '',
    process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Zulu') : '',
    process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'BellSoft') : '',
    process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Semeru') : '',
    process.env['ProgramFiles(x86)'] ? path.join(process.env['ProgramFiles(x86)'], 'Java') : '',
    process.env['ProgramFiles(x86)']
      ? path.join(process.env['ProgramFiles(x86)'], 'Eclipse Adoptium')
      : '',
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Eclipse Adoptium')
      : '',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft') : '',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Zulu') : '',
  ].filter(Boolean)

  const paths: string[] = []
  for (const root of roots) {
    const normalizedRoot = path.join(root, 'bin', javaExecutable())
    if (await exists(normalizedRoot)) paths.push(normalizedRoot)

    const children = await fs.readdir(root, { withFileTypes: true }).catch(() => [])
    for (const entry of children) {
      if (!entry.isDirectory()) continue
      const candidate = path.join(root, entry.name, 'bin', javaExecutable())
      if (await exists(candidate)) paths.push(candidate)
      const nested = path.join(root, entry.name, 'jre', 'bin', javaExecutable())
      if (await exists(nested)) paths.push(nested)
    }
  }
  return paths
}

async function registryJavaPaths(): Promise<string[]> {
  if (process.platform !== 'win32') return []
  const keys = [
    'HKLM\\SOFTWARE\\JavaSoft\\JDK',
    'HKLM\\SOFTWARE\\JavaSoft\\JRE',
    'HKCU\\SOFTWARE\\JavaSoft\\JDK',
    'HKCU\\SOFTWARE\\JavaSoft\\JRE',
    'HKLM\\SOFTWARE\\Eclipse Adoptium\\JDK',
    'HKCU\\SOFTWARE\\Eclipse Adoptium\\JDK',
  ]

  const outputs = await Promise.all(
    keys.map(
      (key) =>
        new Promise<string>((resolve) => {
          execFile(
            'reg',
            ['query', key, '/s'],
            { windowsHide: true, timeout: 6000, encoding: 'utf8' },
            (_error, stdout) => resolve(stdout ?? ''),
          )
        }),
    ),
  )

  const paths: string[] = []
  for (const output of outputs) {
    for (const match of output.matchAll(/JavaHome\s+REG_SZ\s+([^\r\n]+)/gi)) {
      const home = match[1]?.trim()
      if (home) paths.push(path.join(home, 'bin', javaExecutable()))
    }
  }
  return paths
}

async function runTar(archivePath: string, destination: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    execFile(
      'tar',
      ['-xzf', archivePath, '-C', destination],
      { windowsHide: true, timeout: 180_000 },
      (error) => (error ? reject(error) : resolve()),
    )
  })
}

function javaExecutable(): string {
  return process.platform === 'win32' ? 'java.exe' : 'java'
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.access(target)
    return true
  } catch {
    return false
  }
}
