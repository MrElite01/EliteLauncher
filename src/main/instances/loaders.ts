import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import AdmZip from 'adm-zip'
import type { LoaderSupportInfo, LoaderType, ModLoaderType } from '@shared/types/instance'
import { getSettings } from '../store/settings'
import { AppException } from '../utils/ipc'
import { logger } from '../utils/logger'
import {
  downloadFile,
  fetchJson as fetchJsonRequest,
  fetchText as fetchTextRequest,
  runPool,
  sha1File,
} from '../minecraft/download'
import { ensureJava } from '../minecraft/java'
import { ensureForge172Java8Patch } from '../minecraft/forgePatch'
import { LaunchCancelledError, cancellationSignal, isLaunchCancelled } from '../minecraft/cancel'
import { replaceFileAtomic } from '../minecraft/atomicFile'
import { matchesLoaderFamilyId, matchesLoaderVersionId } from '../minecraft/loaderProfile'
import { resolveInsideDirectory } from '../minecraft/safePath'
import type { LoaderReporter } from './loaderProgress'
import { readZipEntryText } from './modMetadata'

type ModLoader = Exclude<LoaderType, 'vanilla'>

const VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,31}$/
const BMCLAPI = 'https://bmclapi2.bangbang93.com'
const BMCLAPI_ALT = 'https://bmclapi.bangbang93.com'
const MAVEN_PROBE_TTL_MS = 5 * 60_000
const mavenProbeCache = new Map<string, { at: number; bases: string[] }>()
const versionCache = new Map<string, string[]>()
const candidateCache = new Map<string, string[] | null>()
const supportCache = new Map<string, LoaderSupportInfo>()

const FALLBACK_VERSIONS: Partial<Record<ModLoader, string>> = {
  fabric: '0.16.9',
  quilt: '0.30.2',
}

const LOADER_NAMES: Record<ModLoader, string> = {
  fabric: 'Fabric',
  forge: 'Forge',
  quilt: 'Quilt',
  neoforge: 'NeoForge',
}

/**
 * Forge 1.20.1 47.4.x несовместим с OptiFine I6: Forge вызывает
 * ResourceLocation.parse, а OptiFine заменяет ResourceLocation ванильной
 * патченой версией без official-name методов. 47.3.39 — последняя
 * проверенная сборка, с которой OptiFine запускается.
 */
const OPTIFINE_FORGE_MAX: Record<string, string> = { '1.20.1': '47.3.39' }

/** Последняя версия Forge, совместимая с OptiFine (если есть ограничение). */
export function maxOptiFineCompatibleForge(mcVersion: string): string | undefined {
  return OPTIFINE_FORGE_MAX[mcVersion]
}

export function isForgeOptiFineCompatible(mcVersion: string, version: string): boolean {
  const max = OPTIFINE_FORGE_MAX[mcVersion]
  return !max || compareVersions(version, max) <= 0
}

/** NeoForge: 1.21.1 → 21.1., 26.3 → 26.3., 1.20.1 → 47. */
function neoforgePrefix(mcVersion: string): string | null {
  if (mcVersion === '1.20.1') return '47.'
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(mcVersion)
  if (!match?.[1] || !match[2]) return null
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3] ?? 0)
  return major === 1 ? `${minor}.${patch}.` : `${major}.${minor}.`
}

/**
 * Minecraft 26.x компилируется под Java 25 (class file 69).
 * Quilt Loader ниже 0.29.2 несёт ASM 9.7.1/9.6 и падает с
 * «Unsupported class file major version 69» ещё до запуска игры.
 */
function quiltMinimumVersion(mcVersion: string): string | null {
  const match = /^(\d+)\./.exec(mcVersion)
  if (!match?.[1]) return null
  return Number(match[1]) >= 26 ? '0.29.2' : null
}

/**
 * Fallback только когда сеть недоступна. Для Fabric/Quilt версия загрузчика
 * не зависит от Minecraft. Для Forge/NeoForge версия привязана к версии игры,
 * поэтому лучше показать «нет версий», чем предложить загрузчик от другой MC.
 */
function fallbackLoaderVersion(loader: ModLoader, _mcVersion: string): string | null {
  if (loader === 'fabric') return FALLBACK_VERSIONS.fabric ?? null
  if (loader === 'quilt') return FALLBACK_VERSIONS.quilt ?? null
  return null
}

function parseVersion(value: string): { nums: number[]; pre: string[] } {
  const [base = '', ...preParts] = value.split('-')
  const nums = base.split(/[.+]/).map((part) => {
    const numeric = /^\d+$/.exec(part)
    return numeric ? Number(numeric[0]) : 0
  })
  const pre = preParts.join('-').split('.').filter(Boolean)
  return { nums, pre }
}

/** Сравнение версий загрузчиков по возрастанию (semver-подобное). */
function compareVersions(a: string, b: string): number {
  const left = parseVersion(a)
  const right = parseVersion(b)
  const length = Math.max(left.nums.length, right.nums.length)
  for (let index = 0; index < length; index += 1) {
    const diff = (left.nums[index] ?? 0) - (right.nums[index] ?? 0)
    if (diff !== 0) return diff
  }

  // Стабильная версия выше любого pre-release с той же базой.
  if (left.pre.length === 0 && right.pre.length > 0) return 1
  if (right.pre.length === 0 && left.pre.length > 0) return -1

  const preLength = Math.max(left.pre.length, right.pre.length)
  for (let index = 0; index < preLength; index += 1) {
    const x = left.pre[index]
    const y = right.pre[index]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xNumeric = /^\d+$/.test(x)
    const yNumeric = /^\d+$/.test(y)
    if (xNumeric && yNumeric) {
      const diff = Number(x) - Number(y)
      if (diff !== 0) return diff
    } else if (xNumeric) {
      return -1
    } else if (yNumeric) {
      return 1
    } else {
      const diff = x.localeCompare(y)
      if (diff !== 0) return diff
    }
  }
  return 0
}

async function fetchJson(url: string): Promise<unknown> {
  try {
    return await fetchJsonRequest<unknown>([url])
  } catch (error) {
    if (isLaunchCancelled(error)) throw error
    return null
  }
}

/**
 * Как fetchJson, но сохраняет HTTP-статус. Нужно для Fabric/Quilt:
 * на неподдерживаемую версию MC они отвечают 400/404, а не пустым списком.
 */
async function fetchJsonWithStatus(url: string): Promise<{ status: number; data: unknown } | null> {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(15_000),
      headers: { Accept: 'application/json' },
    })
    if (!response.ok) return { status: response.status, data: null }
    const data = (await response.json().catch((error: unknown) => {
      if (isLaunchCancelled(error)) throw error
      return null
    })) as unknown
    return { status: response.status, data }
  } catch (error) {
    if (isLaunchCancelled(error)) throw error
    return null
  }
}

async function fetchProfile(url: string): Promise<Record<string, unknown> | null> {
  const data = await fetchJson(url)
  return data && typeof data === 'object' && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : null
}

async function fetchText(url: string): Promise<string | null> {
  try {
    return await fetchTextRequest([url])
  } catch (error) {
    if (isLaunchCancelled(error)) throw error
    return null
  }
}

/**
 * Реальные версии загрузчика. null — сеть/API недоступны, [] — версий нет.
 * Нужно отдельно от fallback, чтобы отличать «не поддерживается» от «не смогли проверить».
 */
async function fetchLoaderVersionCandidates(
  loader: Exclude<LoaderType, 'vanilla'>,
  mcVersion: string,
): Promise<string[] | null> {
  if (!VERSION_PATTERN.test(mcVersion)) return []

  const cacheKey = `${loader}:${mcVersion}`
  if (candidateCache.has(cacheKey)) return candidateCache.get(cacheKey) ?? null

  let versions: string[] | null = null

  if (loader === 'fabric') {
    const result = await fetchJsonWithStatus(
      `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mcVersion)}`,
    )
    if (result) {
      if (result.status >= 400) {
        versions = []
      } else if (Array.isArray(result.data)) {
        versions = (result.data as Array<{ loader?: { version?: unknown } }>)
          .map((entry) => (typeof entry.loader?.version === 'string' ? entry.loader.version : ''))
          .filter(Boolean)
      }
    }
  } else if (loader === 'quilt') {
    const result = await fetchJsonWithStatus(
      `https://meta.quiltmc.org/v3/versions/loader/${encodeURIComponent(mcVersion)}`,
    )
    if (result) {
      if (result.status >= 400) {
        versions = []
      } else if (Array.isArray(result.data)) {
        versions = (result.data as Array<{ loader?: { version?: unknown } }>)
          .map((entry) => (typeof entry.loader?.version === 'string' ? entry.loader.version : ''))
          .filter(Boolean)
      }
      const minimum = quiltMinimumVersion(mcVersion)
      if (versions && minimum) {
        versions = versions.filter((value) => compareVersions(value, minimum) >= 0)
      }
    }
  } else if (loader === 'forge') {
    const prefix = `${mcVersion}-`
    const officialXml =
      'https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml'
    const mirrorXml = `${BMCLAPI}/maven/net/minecraftforge/forge/maven-metadata.xml`
    const altXml = `${BMCLAPI_ALT}/maven/net/minecraftforge/forge/maven-metadata.xml`
    // Список версий — только метаданные: берём доступное зеркало, а файлы
    // потом скачиваются по настройке downloadMirror.
    const xml =
      (await fetchText(mirrorXml)) ?? (await fetchText(altXml)) ?? (await fetchText(officialXml))
    if (xml) {
      versions = [...xml.matchAll(/<version>([^<]+)<\/version>/g)]
        .map((match) => match[1] ?? '')
        .filter((value) => value.startsWith(prefix))
        .map((value) => value.slice(prefix.length))
        .filter(Boolean)
        .reverse()
    } else {
      const data = await fetchJson(
        'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json',
      )
      if (data && typeof data === 'object' && 'promos' in data) {
        const promos = (data as { promos?: Record<string, unknown> }).promos
        const recommended = promos?.[`${mcVersion}-recommended`]
        const latest = promos?.[`${mcVersion}-latest`]
        versions = [recommended, latest].filter(
          (value): value is string => typeof value === 'string' && Boolean(value),
        )
      }
    }
  } else if (loader === 'neoforge') {
    const prefix = neoforgePrefix(mcVersion)
    const neoforgeXml = `${BMCLAPI}/maven/net/neoforged/neoforge/maven-metadata.xml`
    const neoforgeAltXml = `${BMCLAPI_ALT}/maven/net/neoforged/neoforge/maven-metadata.xml`
    const parseMetadata = (xml: string): string[] =>
      [...xml.matchAll(/<version>([^<]+)<\/version>/g)]
        .map((match) => match[1] ?? '')
        .filter((value) => Boolean(prefix) && value.startsWith(prefix ?? ''))
        .reverse()

    // По умолчанию сначала BMCLAPI — он доступнее и быстрее официального maven.
    if (prefix) {
      const xml = (await fetchText(neoforgeXml)) ?? (await fetchText(neoforgeAltXml))
      if (xml) versions = parseMetadata(xml)
    }

    if (versions === null) {
      const data = await fetchJson(
        'https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge',
      )
      if (data && typeof data === 'object' && 'versions' in data) {
        const raw = (data as { versions?: unknown }).versions
        if (Array.isArray(raw)) {
          const all = raw.filter((value): value is string => typeof value === 'string')
          versions = (prefix ? all.filter((value) => value.startsWith(prefix)) : []).reverse()
        }
      }
    }

    if (versions === null && prefix) {
      // API недоступен — пробуем maven-metadata напрямую, чтобы не
      // подставлять сборку от другой версии Minecraft.
      const xml = await fetchText(
        'https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml',
      )
      if (xml) versions = parseMetadata(xml)
      if (versions === null) {
        const mirrorXml = await fetchText(neoforgeXml)
        if (mirrorXml) versions = parseMetadata(mirrorXml)
      }
    }
  }

  // null (сеть недоступна) не кэшируем: иначе после восстановления связи
  // список версий останется пустым до перезапуска лаунчера.
  if (versions !== null) candidateCache.set(cacheKey, versions)
  return versions
}

/** Список версий загрузчика с fallback для выпадающего списка. */
export async function listLoaderVersions(loader: LoaderType, mcVersion: string): Promise<string[]> {
  if (loader === 'vanilla') return []
  const cacheKey = `${loader}:${mcVersion}`
  const cached = versionCache.get(cacheKey)
  if (cached) return cached

  const candidates = await fetchLoaderVersionCandidates(loader, mcVersion)
  // Пустой массив — загрузчик точно не поддерживает эту версию.
  // Fallback допустим только когда сеть/API недоступны (null).
  if (candidates !== null && candidates.length === 0) {
    versionCache.set(cacheKey, [])
    return []
  }

  let versions: string[]
  if (candidates === null) {
    const fallback = fallbackLoaderVersion(loader, mcVersion)
    if (!fallback) {
      // Не подставляем сборку от другой версии Minecraft и не кэшируем
      // пустой ответ: при следующем открытии сеть может уже работать.
      candidateCache.delete(cacheKey)
      return []
    }
    versions = [fallback]
  } else {
    versions = candidates
  }
  const unstable = /-(alpha|beta|rc|pre)/i
  // Meta-API у Quilt отдаёт версии в произвольном порядке, поэтому сортируем
  // сами: сначала стабильные, внутри групп — от новых к старым.
  const unique = [...new Set(versions)]
  const stable = unique
    .filter((value) => !unstable.test(value))
    .sort((a, b) => compareVersions(b, a))
  const prerelease = unique
    .filter((value) => unstable.test(value))
    .sort((a, b) => compareVersions(b, a))
  const ordered = [...stable, ...prerelease].filter((value) =>
    loader === 'forge' ? isForgeOptiFineCompatible(mcVersion, value) : true,
  )
  const compatible = ordered.slice(0, 60)
  versionCache.set(cacheKey, compatible)
  return compatible
}

/** Какие загрузчики вообще существуют для этой версии Minecraft. */
export async function getLoaderSupport(mcVersion: string): Promise<LoaderSupportInfo> {
  const cached = supportCache.get(mcVersion)
  if (cached) return cached

  const [fabric, quilt, forge, neoforge] = await Promise.all([
    fetchLoaderVersionCandidates('fabric', mcVersion),
    fetchLoaderVersionCandidates('quilt', mcVersion),
    fetchLoaderVersionCandidates('forge', mcVersion),
    fetchLoaderVersionCandidates('neoforge', mcVersion),
  ])

  // null означает «не удалось проверить». Для Fabric/Quilt есть безопасный
  // fallback, а для Forge/NeoForge версия привязана к MC — при сетевой ошибке
  // лучше временно скрыть загрузчик, чем показать пустой/неверный список.
  const unreliable = [fabric, quilt, forge, neoforge].some((value) => value === null)
  const supported: Record<ModLoaderType, boolean> = {
    fabric: fabric === null ? true : fabric.length > 0,
    quilt: quilt === null ? true : quilt.length > 0,
    forge: forge === null ? false : forge.length > 0,
    neoforge: neoforge === null ? false : neoforge.length > 0,
  }

  // Снапшоты и Alpha/Beta: Forge/NeoForge их не поддерживают.
  const isSnapshot = /-(snapshot|pre|rc)/i.test(mcVersion)
  const isOld = /^[ab]\d/i.test(mcVersion)
  if (isOld) {
    supported.fabric = false
    supported.quilt = false
    supported.forge = false
    supported.neoforge = false
  } else if (isSnapshot) {
    supported.forge = false
    supported.neoforge = false
  } else {
    const match = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(mcVersion)
    if (match?.[1]) {
      const major = Number(match[1])
      const minor = Number(match[2])
      const patch = Number(match[3] ?? 0)
      if (major === 1 && (minor < 20 || (minor === 20 && patch < 1))) {
        supported.neoforge = false
      }
      // Forge до 1.5.2 не имеет installer.jar (только universal.zip).
      if (major === 1 && (minor < 5 || (minor === 5 && patch < 2))) {
        supported.forge = false
      }
    }
  }

  const result = { mcVersion, supported }
  // Не кэшируем результат, полученный при недоступной сети: после восстановления
  // связи поддержку загрузчиков нужно проверить заново.
  if (!unreliable) supportCache.set(mcVersion, result)
  return result
}

/**
 * Определяет актуальную версию загрузчика для конкретной версии Minecraft.
 * Использует тот же список и сортировку, что и UI, поэтому не подставляет
 * сборку от другой версии игры.
 */
export async function resolveLoaderVersion(loader: ModLoader, mcVersion: string): Promise<string> {
  const versions = await listLoaderVersions(loader, mcVersion)
  const first = versions[0]
  if (first) return first
  throw new AppException(
    'INSTANCES_FAILED',
    `Не удалось определить версию ${LOADER_NAMES[loader]} для Minecraft ${mcVersion}. Проверьте интернет.`,
  )
}

/**
 * Устанавливает загрузчик в инстанс:
 * Fabric/Quilt — через JSON-профиль meta-API, Forge/NeoForge — через
 * официальный installer.jar с `--installClient`.
 */
export async function applyLoaderProfile(
  instanceDir: string,
  mcVersion: string,
  loader: ModLoader,
  preferredVersion?: string,
  report: LoaderReporter = () => undefined,
): Promise<string> {
  const requested =
    preferredVersion && VERSION_PATTERN.test(preferredVersion) ? preferredVersion : ''
  report('preparing', 2, `Определение версии ${LOADER_NAMES[loader]}`)
  let version = requested || (await resolveLoaderVersion(loader, mcVersion))
  // Forge 1.20.1 47.4.x ломает OptiFine: откатываем на совместимую сборку,
  // даже если она пришла из манифеста сборки или старой настройки.
  if (loader === 'forge' && !isForgeOptiFineCompatible(mcVersion, version)) {
    version = await resolveLoaderVersion('forge', mcVersion)
  }
  // Старый Quilt не умеет читать классы новых версий Minecraft.
  // Если такая версия пришла из манифеста сборки — поднимаем до актуальной.
  if (loader === 'quilt') {
    const minimum = quiltMinimumVersion(mcVersion)
    if (minimum && compareVersions(version, minimum) < 0) {
      version = await resolveLoaderVersion('quilt', mcVersion)
    }
  }
  const label = LOADER_NAMES[loader]

  if (loader === 'fabric' || loader === 'quilt') {
    report('downloading', 15, `Получение JSON-профиля ${label} ${version}`)
    const profile =
      loader === 'fabric'
        ? await fetchProfile(
            `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mcVersion)}/${encodeURIComponent(version)}/profile/json`,
          )
        : await fetchProfile(
            `https://meta.quiltmc.org/v3/versions/loader/${encodeURIComponent(mcVersion)}/${encodeURIComponent(version)}/profile/json`,
          )

    if (!profile) {
      throw new AppException(
        'INSTANCES_FAILED',
        `Не удалось получить профиль ${label} для Minecraft ${mcVersion}.`,
      )
    }

    const versionId = `${mcVersion}-${loader}-${version}`
    const json = {
      ...profile,
      id: versionId,
      inheritsFrom: mcVersion,
      type: 'release',
      time: new Date().toISOString(),
      releaseTime: new Date().toISOString(),
      libraries: Array.isArray(profile.libraries) ? profile.libraries : [],
    }

    report('finalizing', 85, `Запись профиля ${label}`)
    await writeVersionProfile(instanceDir, versionId, json)
    report('finalizing', 100, `${label} ${version} установлен`)
    return version
  }

  report('preparing', 5, `Проверка Java для ${label}`)
  const settings = getSettings()
  const java = await ensureJava(
    mcVersion,
    settings.javaPath,
    (percent, detail, downloading = true) => {
      if (downloading) {
        report('downloading', 5 + percent * 0.15, detail)
      } else {
        report('preparing', 10, detail)
      }
    },
    settings.downloadMirror,
  )

  const descriptor = installerDescriptor(loader, mcVersion, version)
  const installersDirectory = path.join(instanceDir, '.minecraft', 'installers')
  const installerPath = path.join(installersDirectory, `${loader}-${version}-installer.jar`)
  await fs.mkdir(installersDirectory, { recursive: true })

  const mavenBases = await preferredMavenBases(loader)
  const urls = mavenUrls(mavenBases, descriptor.relative)

  report('downloading', 22, `Скачивание установщика ${label} ${version}`)
  // Удаляем старый установщик (и недокачанный .part): без известного SHA1
  // downloadFile считает существующий файл готовым, даже если он повреждён.
  await fs.rm(installerPath, { force: true }).catch(() => undefined)
  await fs.rm(`${installerPath}.part`, { force: true }).catch(() => undefined)
  await downloadFile(urls, installerPath, {
    onProgress: (received, total) => {
      const fraction = total > 0 ? received / total : 0
      report('downloading', 22 + fraction * 33, `${label} installer · ${formatBytes(received)}`)
    },
  })
  if (!(await isValidZipArchive(installerPath))) {
    await fs.rm(installerPath, { force: true }).catch(() => undefined)
    throw new AppException(
      'INSTANCES_FAILED',
      `Скачанный установщик ${label} ${version} повреждён. Попробуйте ещё раз.`,
    )
  }

  report('installing', 55, `Запуск установщика ${label}`)
  const gameDirectory = path.join(instanceDir, '.minecraft')
  const legacyForge = loader === 'forge' ? await readLegacyForgeProfile(installerPath) : null
  if (legacyForge) {
    // У старых установщиков Forge (1.5.2–1.12.1) нет `--installClient`:
    // они умеют только распаковывать universal.jar. Ставим такой профиль сами.
    report('installing', 55, `Установка ${label} ${version}`)
    await installLegacyForgeProfile(
      instanceDir,
      mcVersion,
      version,
      installerPath,
      legacyForge,
      report,
    )
  } else {
    await ensureLauncherProfiles(gameDirectory)
    let unresolved = await prefillInstallerLibraries(
      installerPath,
      gameDirectory,
      report,
      mavenBases,
    )
    if (unresolved.length > 0) {
      const replaced = await substituteMissingInstallerLibraries(
        installerPath,
        gameDirectory,
        unresolved,
        report,
        mavenBases,
      )
      if (replaced) {
        unresolved = await prefillInstallerLibraries(
          installerPath,
          gameDirectory,
          report,
          mavenBases,
        )
      }
    }
    if (unresolved.length > 0) {
      logger.warn(
        `Не удалось заранее скачать ${unresolved.length} библиотек(и) ${label}; установщик попробует сам`,
      )
    }
    await runInstallerWithRetries(java.path, installerPath, gameDirectory, label, report)
  }

  report('finalizing', 92, `Поиск профиля ${label}`)
  const installed = await findInstalledLoaderProfile(instanceDir, mcVersion, loader, version)
  if (!installed) {
    throw new AppException(
      'INSTANCES_FAILED',
      `Установщик ${label} завершился, но профиль версии не найден.`,
    )
  }

  await fs.rm(installerPath, { force: true }).catch(() => undefined)
  report('finalizing', 100, `${label} ${version} установлен`)
  return version
}

/** Удаляет профили, созданные этим лаунчером при установке загрузчика. */
export async function removeLoaderProfiles(
  instanceDir: string,
  mcVersion: string,
  loader: ModLoader,
): Promise<void> {
  const versionsDir = path.join(instanceDir, '.minecraft', 'versions')
  const entries = await fs.readdir(versionsDir, { withFileTypes: true }).catch(() => [])

  await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map(async (entry) => {
        const directory = path.join(versionsDir, entry.name)
        const json = await readJson(path.join(directory, `${entry.name}.json`))
        const id = typeof json?.id === 'string' ? json.id : entry.name
        const lowerId = id.toLowerCase()
        const inherits = typeof json?.inheritsFrom === 'string' ? json.inheritsFrom : ''
        const matchesLoader = matchesLoaderFamily(lowerId, loader)
        const matchesMc =
          inherits === mcVersion ||
          lowerId.startsWith(`${mcVersion.toLowerCase()}-`) ||
          lowerId.includes(`-${mcVersion.toLowerCase()}-`)
        if (matchesLoader && matchesMc) {
          await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined)
        }
      }),
  )
}

/**
 * Сопоставляет id профиля семейству загрузчика. Подстрока «forge» есть и в
 * «neoforge», поэтому для Forge её нужно явно исключать.
 */
function matchesLoaderFamily(lowerId: string, loader: ModLoader): boolean {
  const hasForge = lowerId.includes('forge')
  const hasNeoForge = lowerId.includes('neoforge')
  switch (loader) {
    case 'forge':
      return hasForge && !hasNeoForge
    case 'neoforge':
      return hasNeoForge
    case 'fabric':
    case 'quilt':
      return lowerId.includes(loader)
    default:
      return false
  }
}

function installerDescriptor(
  loader: 'forge' | 'neoforge',
  mcVersion: string,
  version: string,
): { relative: string; official: string } {
  if (loader === 'forge') {
    const relative = `net/minecraftforge/forge/${mcVersion}-${version}/forge-${mcVersion}-${version}-installer.jar`
    return { relative, official: `https://maven.minecraftforge.net/${relative}` }
  }
  const relative = `net/neoforged/neoforge/${version}/neoforge-${version}-installer.jar`
  return {
    relative,
    official: `https://maven.neoforged.net/releases/${relative}`,
  }
}

// Maven-хосты загрузчиков: официальный и зеркала BMCLAPI.
const MAVEN_HOSTS: Record<'forge' | 'neoforge', { official: string; probePath: string }> = {
  forge: {
    official: 'https://maven.minecraftforge.net',
    probePath: 'net/minecraftforge/forge/maven-metadata.xml',
  },
  neoforge: {
    official: 'https://maven.neoforged.net/releases',
    probePath: 'net/neoforged/neoforge/maven-metadata.xml',
  },
}

/**
 * Проверяет доступность maven-хостов и возвращает их в порядке скорости.
 * BMCLAPI иногда отвечает ECONNRESET/таймаутом, и без такой проверки
 * каждая библиотека сначала ждала мёртвое зеркало по несколько секунд.
 */
async function preferredMavenBases(loader: 'forge' | 'neoforge'): Promise<string[]> {
  const cached = mavenProbeCache.get(loader)
  if (cached && Date.now() - cached.at < MAVEN_PROBE_TTL_MS) return cached.bases

  const host = MAVEN_HOSTS[loader]
  const candidates = [
    { base: host.official, url: `${host.official}/${host.probePath}` },
    { base: `${BMCLAPI}/maven`, url: `${BMCLAPI}/maven/${host.probePath}` },
    { base: `${BMCLAPI_ALT}/maven`, url: `${BMCLAPI_ALT}/maven/${host.probePath}` },
  ]

  const probes = await Promise.all(
    candidates.map(async (candidate) => {
      const started = Date.now()
      try {
        const response = await fetch(candidate.url, {
          method: 'HEAD',
          signal: AbortSignal.timeout(5000),
          headers: { 'User-Agent': 'EliteLauncher/0.4.0-beta', Accept: '*/*' },
        })
        return response.ok ? { base: candidate.base, ms: Date.now() - started } : null
      } catch {
        return null
      }
    }),
  )

  const alive = probes
    .filter((probe): probe is { base: string; ms: number } => probe !== null)
    .sort((left, right) => left.ms - right.ms)
  const bases = [...new Set(alive.map((probe) => probe.base))]
  for (const candidate of candidates) {
    if (!bases.includes(candidate.base)) bases.push(candidate.base)
  }

  mavenProbeCache.set(loader, { at: Date.now(), bases })
  logger.info(
    `Maven ${loader}: ${alive.map((probe) => `${probe.base} (${probe.ms} мс)`).join(', ') || 'все хосты не ответили'}`,
  )
  return bases
}

function mavenUrls(bases: string[], relative: string): string[] {
  return [...new Set(bases.map((base) => `${base}/${relative}`))]
}

interface LegacyForgeProfile {
  install: Record<string, unknown>
  versionInfo: Record<string, unknown>
}

/**
 * Установщики Forge 1.5.2–1.12.1 не поддерживают `--installClient`: в них
 * есть только install_profile.json с готовым versionInfo и universal.jar.
 * Такие версии устанавливаются вручную, без запуска Java-установщика.
 */
async function readLegacyForgeProfile(installerPath: string): Promise<LegacyForgeProfile | null> {
  const text = await readZipEntryText(installerPath, 'install_profile.json').catch(() => null)
  if (!text) return null

  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return null
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null

  const profile = data as { install?: unknown; versionInfo?: unknown; processors?: unknown }
  if (!profile.install || typeof profile.install !== 'object' || Array.isArray(profile.install)) {
    return null
  }
  if (
    !profile.versionInfo ||
    typeof profile.versionInfo !== 'object' ||
    Array.isArray(profile.versionInfo)
  ) {
    return null
  }
  // Новые установщики (1.12.2+) используют version.json и processors —
  // для них штатный `--installClient` работает.
  if (Array.isArray(profile.processors) && profile.processors.length > 0) return null

  return {
    install: profile.install as Record<string, unknown>,
    versionInfo: profile.versionInfo as Record<string, unknown>,
  }
}

/** Собирает профиль версии из старого install_profile.json и кладёт universal.jar. */
async function installLegacyForgeProfile(
  instanceDir: string,
  mcVersion: string,
  version: string,
  installerPath: string,
  profile: LegacyForgeProfile,
  report: LoaderReporter,
): Promise<void> {
  const info = profile.versionInfo
  const install = profile.install
  const mainClass = info.mainClass
  const argumentsLine = info.minecraftArguments

  if (typeof mainClass !== 'string' || !mainClass) {
    throw new AppException('INSTANCES_FAILED', 'В профиле Forge нет mainClass.')
  }
  if (typeof argumentsLine !== 'string' || !argumentsLine.trim()) {
    throw new AppException('INSTANCES_FAILED', 'В профиле Forge нет аргументов запуска.')
  }

  const coordinate = typeof install.path === 'string' ? install.path : ''
  const universalName = typeof install.filePath === 'string' ? install.filePath : ''
  if (!coordinate || !universalName) {
    throw new AppException('INSTANCES_FAILED', 'В профиле Forge нет universal.jar.')
  }

  report('installing', 58, `Распаковка ${path.basename(universalName)}`)
  const zip = new AdmZip(installerPath)
  const entry =
    zip.getEntry(universalName) ??
    zip
      .getEntries()
      .find((item) => path.basename(item.entryName).toLowerCase() === universalName.toLowerCase())
  if (!entry) {
    throw new AppException(
      'INSTANCES_FAILED',
      `В установщике Forge не найден ${path.basename(universalName)}.`,
    )
  }

  const data = entry.getData()
  if (data.length === 0) {
    throw new AppException('INSTANCES_FAILED', 'Universal-файл Forge пуст.')
  }

  const relative = mavenArtifactPath(coordinate)
  const librariesRoot = path.join(instanceDir, '.minecraft', 'libraries')
  const target = resolveInsideDirectory(librariesRoot, relative)
  if (!target) {
    throw new AppException('INSTANCES_FAILED', 'Некорректный путь universal.jar в профиле Forge.')
  }
  await fs.mkdir(path.dirname(target), { recursive: true })
  const temporary = `${target}.${process.pid}.${Date.now().toString(36)}.${Math.random()
    .toString(36)
    .slice(2, 8)}.tmp`
  try {
    await fs.writeFile(temporary, data)
    await replaceFileAtomic(temporary, target)
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => undefined)
  }
  if (mcVersion === '1.7.2') await ensureForge172Java8Patch(target)
  const sha1 = await sha1File(target)

  const libraries = (Array.isArray(info.libraries) ? info.libraries : [])
    .filter(
      (library): library is Record<string, unknown> =>
        Boolean(library) && typeof library === 'object' && !Array.isArray(library),
    )
    .map((library) => ({ ...library }))

  let forgeLibrary = libraries.find((library) => library.name === coordinate)
  if (!forgeLibrary) {
    forgeLibrary = { name: coordinate }
    libraries.unshift(forgeLibrary)
  }
  // Пустой url означает «файл уже создан установщиком»: installer.ts не
  // будет пытаться скачать universal.jar с maven, где его нет.
  forgeLibrary.downloads = {
    artifact: {
      path: relative,
      url: '',
      sha1,
      size: data.length,
    },
  }

  const requestedId =
    (typeof install.target === 'string' && install.target) ||
    (typeof info.id === 'string' && info.id) ||
    `${mcVersion}-forge-${version}`
  const versionId = requestedId.replace(/[\\/:*?"<>|]/g, '-')

  report('finalizing', 88, `Запись профиля Forge ${version}`)
  await writeVersionProfile(instanceDir, versionId, {
    id: versionId,
    inheritsFrom: mcVersion,
    type: 'release',
    time: new Date().toISOString(),
    releaseTime: new Date().toISOString(),
    mainClass,
    minecraftArguments: argumentsLine,
    libraries,
    ...(typeof info.jar === 'string' && info.jar ? { jar: info.jar } : {}),
  })
}

/** group:artifact:version[:classifier][@ext] → путь внутри libraries/. */
function mavenArtifactPath(coordinates: string): string {
  const [base, extension = 'jar'] = coordinates.split('@')
  const [group = '', artifact = '', artifactVersion = '', classifier] = (base ?? '').split(':')
  const fileName = `${artifact}-${artifactVersion}${classifier ? `-${classifier}` : ''}.${extension}`
  return [...group.split('.'), artifact, artifactVersion, fileName].join('/')
}

async function ensureLauncherProfiles(gameDirectory: string): Promise<void> {
  const target = path.join(gameDirectory, 'launcher_profiles.json')
  const existing = await fs.stat(target).catch(() => null)
  if (existing?.isFile()) {
    try {
      const data: unknown = JSON.parse(await fs.readFile(target, 'utf8'))
      if (data && typeof data === 'object' && !Array.isArray(data)) return
    } catch {
      // Повреждённый launcher_profiles.json перезапишем минимальным.
    }
  }

  const profile = {
    profiles: {},
    settings: {
      enableSnapshots: false,
      enableAdvanced: false,
      keepLauncherOpen: false,
      showGameLog: false,
      showMenu: false,
      soundOn: false,
    },
    version: 3,
  }
  const payload = `${JSON.stringify(profile, null, 2)}\n`
  const temporary = `${target}.${process.pid}.${Date.now().toString(36)}.${Math.random()
    .toString(36)
    .slice(2, 8)}.tmp`
  try {
    await fs.writeFile(temporary, payload, 'utf8')
    await replaceFileAtomic(temporary, target)
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => undefined)
  }
}

/** Проверяет, что скачанный файл — читаемый ZIP/JAR-архив. */
async function isValidZipArchive(filePath: string): Promise<boolean> {
  try {
    const zip = new AdmZip(filePath)
    return zip.getEntries().length > 0
  } catch {
    return false
  }
}

interface InstallerArtifact {
  path: string
  url: string
  sha1?: string
  size?: number
}

interface InstallerProfile {
  json?: unknown
  versionInfo?: unknown
  libraries?: unknown
}

/**
 * Заранее скачивает библиотеки из install_profile.json/version.json
 * в .minecraft/libraries.
 *
 * Официальный установщик Forge/NeoForge качает их напрямую с
 * maven.minecraftforge.net / maven.neoforged.net и падает, если эти хосты
 * недоступны. Через BMCLAPI те же файлы скачиваются нормально, после чего
 * установщик видит готовые файлы с верными контрольными суммами.
 */
async function prefillInstallerLibraries(
  installerPath: string,
  gameDirectory: string,
  report: LoaderReporter,
  mavenBases: string[],
): Promise<InstallerArtifact[]> {
  const text = await readZipEntryText(installerPath, 'install_profile.json').catch(() => null)
  if (!text) return []

  let profile: InstallerProfile
  try {
    profile = JSON.parse(text) as InstallerProfile
  } catch {
    return []
  }

  const artifacts = new Map<string, InstallerArtifact>()
  const librariesRoot = path.join(gameDirectory, 'libraries')

  const addLibraries = (libraries: unknown): void => {
    if (!Array.isArray(libraries)) return
    for (const library of libraries) {
      if (!library || typeof library !== 'object') continue
      const artifact = (
        library as {
          downloads?: { artifact?: { path?: string; url?: string; sha1?: string; size?: number } }
        }
      ).downloads?.artifact
      if (!artifact?.path || !artifact.url || artifacts.has(artifact.path)) continue
      // Пути из метаданных установщика — недоверенные: не выпускаем их за
      // пределы .minecraft/libraries (иначе path traversal запишет файл куда угодно).
      if (!resolveInsideDirectory(librariesRoot, artifact.path)) {
        logger.warn('Пропущена библиотека установщика с некорректным путём', artifact.path)
        continue
      }
      artifacts.set(artifact.path, {
        path: artifact.path,
        url: artifact.url,
        sha1: artifact.sha1,
        size: artifact.size,
      })
    }
  }

  addLibraries(profile.libraries)

  const versionSources: unknown[] = []
  const addVersionSource = async (entry: string): Promise<void> => {
    const versionText = await readZipEntryText(installerPath, entry).catch(() => null)
    if (!versionText) return
    try {
      versionSources.push(JSON.parse(versionText))
    } catch {
      // Некорректный version.json — просто пропускаем.
    }
  }

  if (typeof profile.json === 'string' && profile.json.trim()) {
    await addVersionSource(profile.json.replace(/^\/+/, ''))
  } else if (profile.json && typeof profile.json === 'object') {
    versionSources.push(profile.json)
  }
  if (profile.versionInfo && typeof profile.versionInfo === 'object') {
    versionSources.push(profile.versionInfo)
  }
  // У большинства установщиков Forge/NeoForge это отдельный version.json.
  await addVersionSource('version.json')

  for (const source of versionSources) {
    if (!source || typeof source !== 'object') continue
    addLibraries((source as { libraries?: unknown }).libraries)
  }

  const list = [...artifacts.values()]
  if (list.length === 0) return []

  const unresolved: InstallerArtifact[] = []
  let completed = 0
  const settings = getSettings()
  const concurrency = Math.max(4, Math.min(8, settings.downloadConcurrency))
  await runPool(list, concurrency, async (artifact) => {
    const relative = artifact.path.replaceAll('\\', '/')
    const target = resolveInsideDirectory(librariesRoot, relative)
    if (!target) {
      unresolved.push(artifact)
      return
    }
    let mavenArtifact = false
    try {
      const host = new URL(artifact.url).hostname.toLowerCase()
      // Mojang-библиотеки доступны напрямую; Forge/NeoForge — через maven-хосты.
      mavenArtifact = host.includes('neoforged') || host.includes('minecraftforge')
    } catch {
      // Некорректный URL — попробуем оригинал и зеркала.
    }
    const fallbackMirrors = [`${BMCLAPI}/maven/${relative}`, `${BMCLAPI_ALT}/maven/${relative}`]
    const urls = mavenArtifact
      ? mavenUrls(mavenBases, relative)
      : [...new Set([artifact.url, ...fallbackMirrors])]
    try {
      await downloadFile(urls, target, {
        expectedSha1: artifact.sha1,
        expectedSize: artifact.size,
        // Недостающие файлы затем докачает сам установщик; но несколько
        // повторов здесь дешевле, чем ждать его таймаутов.
        retries: 4,
      })
    } catch (error) {
      if (isLaunchCancelled(error)) throw error
      // Не валим установку: установщик попробует скачать файл сам.
      logger.warn(`Не удалось заранее скачать ${relative}`, error)
      unresolved.push(artifact)
    }
    completed += 1
    if (completed % 10 === 0 || completed === list.length) {
      report(
        'downloading',
        40 + (completed / list.length) * 10,
        `Библиотеки установщика ${completed}/${list.length}`,
      )
    }
  })
  return unresolved
}

/**
 * Некоторые сборки Forge/NeoForge ссылаются на артефакты, которых уже нет
 * на зеркалах (например, events 1.0.16 и JarJarFileSystems 0.4.0 для
 * NeoForge 20.2.x). Заменяем их ближайшими совместимыми patch-версиями и
 * обновляем sha1/размер внутри установщика, чтобы он принял готовые файлы.
 */
const INSTALLER_ARTIFACT_FALLBACKS: Record<string, string> = {
  'net/neoforged/fancymodloader/events/1.0.16/events-1.0.16.jar':
    'net/neoforged/fancymodloader/events/1.0.17/events-1.0.17.jar',
  'net/neoforged/JarJarFileSystems/0.4.0/JarJarFileSystems-0.4.0.jar':
    'net/neoforged/JarJarFileSystems/0.4.1/JarJarFileSystems-0.4.1.jar',
}

async function substituteMissingInstallerLibraries(
  installerPath: string,
  gameDirectory: string,
  unresolved: InstallerArtifact[],
  report: LoaderReporter,
  mavenBases: string[],
): Promise<boolean> {
  const replacements = new Map<string, { relative: string; sha1: string; size: number }>()
  const librariesRoot = path.join(gameDirectory, 'libraries')

  for (const artifact of unresolved) {
    const key = artifact.path.replaceAll('\\', '/')
    const fallback = INSTALLER_ARTIFACT_FALLBACKS[key]
    if (!fallback || replacements.has(key)) continue

    const target = resolveInsideDirectory(librariesRoot, key)
    if (!target) continue
    try {
      await fs.rm(target, { force: true }).catch(() => undefined)
      await fs.rm(`${target}.part`, { force: true }).catch(() => undefined)
      await downloadFile(mavenUrls(mavenBases, fallback), target, { retries: 2 })
      const stat = await fs.stat(target)
      if (!stat.isFile() || stat.size <= 0) continue
      replacements.set(key, {
        relative: fallback,
        sha1: await sha1File(target),
        size: stat.size,
      })
      report('downloading', 54, `Совместимая замена ${path.basename(key)}`)
      logger.warn(`Библиотека ${key} заменена совместимой ${fallback}`)
    } catch (error) {
      if (isLaunchCancelled(error)) throw error
      logger.warn(`Не удалось скачать совместимую замену ${fallback}`, error)
    }
  }

  if (replacements.size === 0) return false

  try {
    const zip = new AdmZip(installerPath)
    let changed = false

    for (const entryName of ['version.json', 'install_profile.json']) {
      const entry = zip.getEntry(entryName)
      if (!entry) continue

      let data: unknown
      try {
        data = JSON.parse(entry.getData().toString('utf8'))
      } catch {
        continue
      }
      if (!data || typeof data !== 'object') continue

      const libraries = (data as { libraries?: unknown }).libraries
      if (!Array.isArray(libraries)) continue

      let entryChanged = false
      for (const library of libraries) {
        if (!library || typeof library !== 'object') continue
        const artifact = (
          library as {
            downloads?: {
              artifact?: { path?: unknown; url?: unknown; sha1?: unknown; size?: unknown }
            }
          }
        ).downloads?.artifact
        if (!artifact || typeof artifact.path !== 'string') continue
        const replacement = replacements.get(artifact.path.replaceAll('\\', '/'))
        if (!replacement) continue

        artifact.url = `https://maven.neoforged.net/releases/${replacement.relative}`
        artifact.sha1 = replacement.sha1
        artifact.size = replacement.size
        entryChanged = true
      }

      if (entryChanged) {
        zip.updateFile(entry, Buffer.from(`${JSON.stringify(data, null, 2)}\n`, 'utf8'))
        changed = true
      }
    }

    if (!changed) return false
    // Не перезаписываем установщик на месте: при сбое записи он остался бы
    // наполовину записанным и все повторы падали бы.
    const temporary = `${installerPath}.${process.pid}.${Date.now().toString(36)}.${Math.random()
      .toString(36)
      .slice(2, 8)}.tmp`
    try {
      await fs.writeFile(temporary, zip.toBuffer())
      await replaceFileAtomic(temporary, installerPath)
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => undefined)
    }
    return true
  } catch (error) {
    logger.warn('Не удалось обновить профиль установщика загрузчика', error)
    return false
  }
}

function isLibraryDownloadFailure(error: unknown): boolean {
  if (!(error instanceof AppException)) return false
  return /failed to download/i.test(error.details ?? '')
}

/**
 * Установщик Forge/NeoForge не умеет повторять неудачные загрузки. Если
 * maven-хост недоступен на секунду, установка падает. Повторяем запуск:
 * уже скачанные библиотеки пропускаются, поэтому каждая попытка дешевле
 * и постепенно добирает оставшиеся файлы.
 */
async function runInstallerWithRetries(
  javaPath: string,
  installerPath: string,
  gameDirectory: string,
  label: string,
  report: LoaderReporter,
): Promise<void> {
  const attempts = 8
  let lastError: unknown = null
  const signal = cancellationSignal()

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (signal?.aborted) throw new LaunchCancelledError()
    if (attempt > 1) {
      report('installing', 60, `Повтор установки ${label} (${attempt}/${attempts})`)
      await new Promise((resolve) => setTimeout(resolve, 1200))
    }
    try {
      await runInstaller(javaPath, installerPath, gameDirectory, label, report)
      return
    } catch (error) {
      if (isLaunchCancelled(error)) throw error
      if (signal?.aborted) throw new LaunchCancelledError()
      lastError = error
      if (!isLibraryDownloadFailure(error)) throw error
      logger.warn(`Установщик ${label}: не все библиотеки скачались, повтор ${attempt}/${attempts}`)
    }
  }

  throw lastError ?? new AppException('INSTANCES_FAILED', `Не удалось установить ${label}.`)
}

function runInstaller(
  javaPath: string,
  installerPath: string,
  gameDirectory: string,
  label: string,
  report: LoaderReporter,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const signal = cancellationSignal()
    if (signal?.aborted) {
      reject(new LaunchCancelledError())
      return
    }

    const child = spawn(javaPath, ['-jar', installerPath, '--installClient', gameDirectory], {
      cwd: gameDirectory,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let output = ''
    let lastLine = ''
    let percent = 55
    let settled = false
    let abortHandler: (() => void) | null = null

    const append = (chunk: Buffer): void => {
      const text = chunk.toString()
      output = `${output}${text}`.slice(-12_000)
      const lines = text.split(/\r?\n/).filter((line) => line.trim())
      const candidate = lines.at(-1)?.trim()
      if (candidate) lastLine = candidate.slice(0, 140)
    }

    child.stdout?.on('data', append)
    child.stderr?.on('data', append)

    const timer = setInterval(() => {
      percent = Math.min(88, percent + 1)
      try {
        report('installing', percent, lastLine || `Установка ${label}...`)
      } catch (error) {
        child.kill()
        finish(error instanceof Error ? error : new Error(String(error)))
      }
    }, 1200)

    const finish = (error: Error | null): void => {
      if (settled) return
      settled = true
      clearInterval(timer)
      if (abortHandler) {
        signal?.removeEventListener('abort', abortHandler)
        abortHandler = null
      }
      if (error) {
        reject(error)
        return
      }
      try {
        report('installing', 90, `${label} установлен`)
        resolve()
      } catch (reportError) {
        reject(reportError instanceof Error ? reportError : new Error(String(reportError)))
      }
    }

    abortHandler = () => {
      child.kill()
      finish(new LaunchCancelledError())
    }
    signal?.addEventListener('abort', abortHandler, { once: true })
    if (signal?.aborted) {
      child.kill()
      finish(new LaunchCancelledError())
    }

    child.once('error', (error) => {
      finish(
        new AppException(
          'INSTANCES_FAILED',
          `Не удалось запустить установщик ${label}.`,
          error.message,
        ),
      )
    })

    child.once('exit', (code) => {
      if (signal?.aborted) {
        finish(new LaunchCancelledError())
        return
      }
      if (code === 0) {
        finish(null)
        return
      }
      logger.error(`Установщик ${label} завершился с кодом ${code}`, output.slice(-4000))
      finish(
        new AppException(
          'INSTANCES_FAILED',
          `Установщик ${label} завершился с кодом ${code ?? '—'}.`,
          output.slice(-4000),
        ),
      )
    })
  })
}

async function findInstalledLoaderProfile(
  instanceDir: string,
  mcVersion: string,
  loader: ModLoader,
  loaderVersion: string,
): Promise<boolean> {
  const versionsDir = path.join(instanceDir, '.minecraft', 'versions')
  const entries = await fs.readdir(versionsDir, { withFileTypes: true }).catch(() => [])

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const json = await readJson(path.join(versionsDir, entry.name, `${entry.name}.json`))
    if (!json) continue
    const id = typeof json.id === 'string' ? json.id : entry.name
    const lower = id.toLowerCase()
    const inherits = typeof json.inheritsFrom === 'string' ? json.inheritsFrom : ''
    const mcLower = mcVersion.toLowerCase()
    const matchesMc =
      inherits === mcVersion ||
      lower.startsWith(`${mcLower}-`) ||
      lower.includes(`-${mcLower}-`) ||
      lower.endsWith(`-${mcLower}`)
    if (
      matchesLoaderFamilyId(id, loader) &&
      matchesLoaderVersionId(id, loader, loaderVersion, mcVersion) &&
      matchesMc &&
      typeof json.mainClass === 'string'
    ) {
      logger.info(`Профиль ${loader} найден`, { id, version: loaderVersion })
      return true
    }
  }
  return false
}

async function writeVersionProfile(
  instanceDir: string,
  versionId: string,
  json: Record<string, unknown>,
): Promise<void> {
  const directory = path.join(instanceDir, '.minecraft', 'versions', versionId)
  await fs.mkdir(directory, { recursive: true })
  const target = path.join(directory, `${versionId}.json`)
  const temporary = `${target}.${process.pid}.${Date.now().toString(36)}.${Math.random()
    .toString(36)
    .slice(2, 8)}.tmp`
  try {
    await fs.writeFile(temporary, `${JSON.stringify(json, null, 2)}\n`, 'utf8')
    await replaceFileAtomic(temporary, target)
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => undefined)
  }
}

async function readJson(target: string): Promise<Record<string, unknown> | null> {
  try {
    const text = await fs.readFile(target, 'utf8')
    const data: unknown = JSON.parse(text)
    return data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null
  } catch (error) {
    if (isLaunchCancelled(error)) throw error
    return null
  }
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 Б'
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} МБ`
  if (value >= 1024) return `${Math.round(value / 1024)} КБ`
  return `${Math.round(value)} Б`
}
