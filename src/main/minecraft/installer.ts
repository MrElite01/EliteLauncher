import fs from 'node:fs/promises'
import path from 'node:path'
import type { DownloadMirror, MinecraftStage } from '@shared/types/minecraft'
import type { Instance } from '@shared/types/instance'
import { applyLoaderProfile } from '../instances/loaders'
import { instancePath } from '../instances/instanceScanner'
import { getResourcesPath } from '../paths'
import { getSettings } from '../store/settings'
import { AppException } from '../utils/ipc'
import { logger } from '../utils/logger'
import { extractZip } from './archive'
import { downloadFile, runPool, sha1File } from './download'
import { ensureForge172Java8Patch } from './forgePatch'
import { cancellationSignal, isLaunchCancelled } from './cancel'
import { ensureElyAuthlibPatch, isElyAuthlibPatched } from './elyAuthlib'
import { expectedJavaMajor } from './java'
import { matchesLoaderFamilyId, matchesLoaderVersionId } from './loaderProfile'
import { resolveInsideDirectory } from './safePath'
import { replaceFileAtomic } from './atomicFile'
import {
  findOptiFineProfile,
  installOptiFineProfile,
  isOptiFineVersion,
  optiFineFilesReady,
} from './optifine'
import { getVersionManifest } from './versions'

const BMCLAPI = 'https://bmclapi2.bangbang93.com'
const BMCLAPI_ALT = 'https://bmclapi.bangbang93.com'
const ASSET_BASE = 'https://resources.download.minecraft.net'
const LAUNCH_STATE_FILE = '.elite-launch-state.json'

/**
 * Сколько файлов качать одновременно. Пользователь задаёт общий лимит,
 * но для библиотек он ограничен четвёркой: так стабильнее и не упираемся
 * в лимиты зеркал.
 */
function downloadConcurrency(kind: 'library' | 'asset'): number {
  const configured = getSettings().downloadConcurrency
  if (kind === 'library') return Math.max(2, Math.min(configured, 4))
  return Math.max(2, configured)
}

interface MirrorHealth {
  failures: Map<string, number>
}

function createMirrorHealth(): MirrorHealth {
  return { failures: new Map() }
}

function mirrorHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

function mirrorFailureCount(health: MirrorHealth | undefined, url: string): number {
  if (!health) return 0
  return health.failures.get(mirrorHost(url)) ?? 0
}

function noteMirrorFailure(health: MirrorHealth | undefined, url: string): void {
  if (!health) return
  const host = mirrorHost(url)
  if (!host) return
  health.failures.set(host, (health.failures.get(host) ?? 0) + 1)
}

/** Сначала URL с меньшим числом ошибок, при равенстве — исходный порядок. */
function orderMirrorUrls(urls: string[], health?: MirrorHealth): string[] {
  if (!health) return urls
  return urls
    .map((url, index) => ({ url, index, failures: mirrorFailureCount(health, url) }))
    .sort((left, right) => left.failures - right.failures || left.index - right.index)
    .map((item) => item.url)
}

/** Базовый порядок источников для выбранного зеркала. */
function mirrorBaseOrder(
  mirror: DownloadMirror,
  primary: string,
  alt: string,
  official: string,
): string[] {
  if (mirror === 'bmclapi') return [primary, alt, official]
  return [official, primary, alt]
}

/**
 * Ошибка, которую можно исправить переустановкой профиля загрузчика:
 * пропал сам профиль или сгенерированная им библиотека.
 */
class LoaderRepairNeededError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LoaderRepairNeededError'
  }
}

export interface InstallGameOptions {
  /** Быстрый путь запуска: без полного хеширования и лишней распаковки. */
  fast?: boolean
}

export interface ArgumentRule {
  action: 'allow' | 'disallow'
  os?: { name?: string; arch?: string; version?: string }
  features?: Record<string, boolean>
}

export type ArgumentEntry = string | { rules?: ArgumentRule[]; value: string | string[] }

export interface DownloadInfo {
  path?: string
  sha1?: string
  size?: number
  url: string
}

export interface LibraryInfo {
  name: string
  downloads?: {
    artifact?: DownloadInfo
    classifiers?: Record<string, DownloadInfo>
  }
  /** Maven-база для профилей Fabric/Quilt (например, https://maven.fabricmc.net/). */
  url?: string
  /** Хэши и размер для профилей Fabric/Quilt без downloads.artifact. */
  sha1?: string
  size?: number
  natives?: Record<string, string>
  rules?: ArgumentRule[]
  extract?: { exclude?: string[] }
}

export interface VersionJson {
  id: string
  type?: string
  mainClass?: string
  assets?: string
  assetIndex?: DownloadInfo & { id: string; totalSize?: number }
  downloads?: { client?: DownloadInfo; server?: DownloadInfo }
  libraries?: LibraryInfo[]
  arguments?: { game?: ArgumentEntry[]; jvm?: ArgumentEntry[] }
  minecraftArguments?: string
  logging?: {
    client?: {
      argument: string
      file: DownloadInfo & { id: string }
      type?: string
    }
  }
  javaVersion?: { majorVersion?: number; component?: string }
  releaseTime?: string
  time?: string
  inheritsFrom?: string
}

export interface InstalledGame {
  versionId: string
  versionJson: VersionJson
  clientJar: string
  classpath: string[]
  nativesDirectory: string
  assetsDirectory: string
  /** Каталог для --assetsDir: у старых версий это assets/virtual/<index>. */
  gameAssetsDirectory: string
  assetIndexId: string
  logging?: { argument: string; path: string }
  javaMajor: number
}

export type InstallReporter = (stage: MinecraftStage, percent: number, detail?: string) => void

interface AssetIndex {
  objects: Record<string, { hash: string; size: number }>
  virtual?: boolean
  map_to_resources?: boolean
}

/** Небольшое состояние последнего успешного запуска/установки. */
interface LaunchState {
  natives?: {
    fingerprint: string
    count: number
    /** Время последней распаковки; более новые файлы считаются изменёнными. */
    verifiedAt?: number
  }
  librariesVerifiedAt?: number
  assetsVerifiedAt?: number
}

/**
 * Ставит ванильную версию в .minecraft: version json, client.jar,
 * libraries, assets и natives. Для Fabric/Quilt подмешивает profile,
 * который создал этап 3. Forge/NeoForge пока требуют отдельных processors.
 */
export async function installGame(
  instance: Instance,
  mirror: DownloadMirror,
  report: InstallReporter,
  options: InstallGameOptions = {},
): Promise<InstalledGame> {
  const fast = options.fast === true
  try {
    return await installGameOnce(instance, mirror, report, fast)
  } catch (error) {
    // Профиль загрузчика или его сгенерированные файлы пропали/повреждены.
    // Переустанавливаем загрузчик автоматически и повторяем установку.
    if (error instanceof LoaderRepairNeededError && instance.loader !== 'vanilla') {
      report('downloading-libraries', 15, 'Восстановление загрузчика')
      await applyLoaderProfile(
        instancePath(instance.id),
        instance.mcVersion,
        instance.loader,
        instance.loaderVersion,
        (_stage, percent, detail) => {
          report('downloading-libraries', 15 + percent * 0.03, detail)
        },
      )
      return installGameOnce(instance, mirror, report, fast)
    }
    throw error
  }
}

async function installGameOnce(
  instance: Instance,
  mirror: DownloadMirror,
  report: InstallReporter,
  fast: boolean,
): Promise<InstalledGame> {
  const minecraftDirectory = path.join(instancePath(instance.id), '.minecraft')
  console.log(
    `[installer] mirror=${mirror} instance=${instance.name} (${instance.mcVersion}) fast=${fast}`,
  )
  const versionsDirectory = path.join(minecraftDirectory, 'versions')
  const librariesDirectory = path.join(minecraftDirectory, 'libraries')
  const assetsDirectory = path.join(minecraftDirectory, 'assets')
  const statePath = path.join(minecraftDirectory, LAUNCH_STATE_FILE)
  let state = await readLaunchState(statePath)

  await Promise.all([
    fs.mkdir(versionsDirectory, { recursive: true }),
    fs.mkdir(librariesDirectory, { recursive: true }),
    fs.mkdir(assetsDirectory, { recursive: true }),
  ])

  if (fast) report('verifying-files', 0, 'Проверка файлов игры')
  report('fetching-manifest', 0, `Minecraft ${instance.mcVersion}`)
  const vanilla = await loadVanillaVersion(versionsDirectory, instance.mcVersion, mirror, report)

  let merged = vanilla
  if (instance.loader !== 'vanilla') {
    const child = await loadLoaderProfile(versionsDirectory, instance)
    merged = mergeVersions(vanilla, child)
  } else {
    // Для ванильной сборки OptiFine подключается отдельным профилем версии.
    merged = await applyOptiFineProfile(
      instance,
      vanilla,
      minecraftDirectory,
      versionsDirectory,
      librariesDirectory,
      report,
    )
  }

  report('downloading-client', 7, 'client.jar')
  const clientJar = path.join(versionsDirectory, instance.mcVersion, `${instance.mcVersion}.jar`)
  const client = merged.downloads?.client
  if (!client) {
    throw new AppException('GAME_FAILED', 'В профиле версии нет client.jar.')
  }
  await downloadFile(clientUrls(mirror, instance.mcVersion, client.url), clientJar, {
    expectedSha1: client.sha1,
    expectedSize: client.size,
    // client.jar небольшой: хеш проверяем всегда, чтобы находить повреждения.
    verifyHash: true,
    onProgress: (received, total) => {
      const fraction = total > 0 ? received / total : 0
      report('downloading-client', 7 + fraction * 11, `client.jar · ${formatBytes(received)}`)
    },
  })

  report('downloading-libraries', 18, 'Библиотеки')
  await ensureLegacyForgeLibraries(instance, minecraftDirectory, report)
  const mirrorHealth = createMirrorHealth()
  const classpath = await installLibraries(
    merged,
    librariesDirectory,
    mirror,
    report,
    fast,
    state?.librariesVerifiedAt,
    mirrorHealth,
  )
  if (instance.loader === 'forge' && instance.mcVersion === '1.7.2') {
    const forgeLibrary = merged.libraries?.find((library) =>
      /^net\.minecraftforge:(?:forge|minecraftforge):/.test(library.name),
    )
    const relative =
      forgeLibrary?.downloads?.artifact?.path ?? (forgeLibrary ? mavenPath(forgeLibrary.name) : '')
    if (relative) await ensureForge172Java8Patch(path.join(librariesDirectory, relative))
  }
  state = { ...(state ?? {}), librariesVerifiedAt: Date.now() }
  await writeLaunchState(statePath, state)

  report('downloading-libraries', 47, 'Патч скинов Ely.by')
  await patchElyAuthlib(merged, librariesDirectory, instance.mcVersion)

  report('downloading-assets', 48, 'Ресурсы')
  const assetIndex = await installAssets(
    merged,
    assetsDirectory,
    mirror,
    report,
    fast,
    state?.assetsVerifiedAt,
    mirrorHealth,
  )
  state = { ...state, assetsVerifiedAt: Date.now() }
  await writeLaunchState(statePath, state)
  const logging = await installLogging(merged, assetsDirectory, mirror)

  const nativesDirectory = path.join(versionsDirectory, merged.id, 'natives')
  await extractNatives(
    merged,
    librariesDirectory,
    nativesDirectory,
    statePath,
    mirror,
    report,
    fast,
  )
  report('extracting-natives', 100, 'Готово')

  const legacyAssets =
    merged.assets === 'pre-1.6' ||
    merged.assets === 'legacy' ||
    assetIndex === 'pre-1.6' ||
    assetIndex === 'legacy'

  return {
    versionId: merged.id,
    versionJson: merged,
    clientJar,
    // Forge/NeoForge 1.17+ загружают игру через FML-модули и сами добавляют
    // нужные классы. Ванильный jar в их classpath попадать не должен — иначе
    // он перекрывает классы игрового модуля. Для старых версий (1.6–1.16)
    // ванильный jar, наоборот, обязателен.
    classpath: usesFmlModuleSystem(instance) ? classpath : [...classpath, clientJar],
    nativesDirectory,
    assetsDirectory,
    gameAssetsDirectory: legacyAssets
      ? path.join(assetsDirectory, 'virtual', assetIndex)
      : assetsDirectory,
    assetIndexId: assetIndex,
    logging,
    javaMajor: merged.javaVersion?.majorVersion ?? expectedJavaMajor(instance.mcVersion),
  }
}

/** Forge/NeoForge с модульной загрузкой (1.17+). */
function usesFmlModuleSystem(instance: Instance): boolean {
  if (instance.loader === 'neoforge') return true
  if (instance.loader !== 'forge') return false
  const match = /^(\d+)\.(\d+)/.exec(instance.mcVersion)
  if (!match?.[1] || !match[2]) return false
  const major = Number(match[1])
  const minor = Number(match[2])
  return major > 1 || (major === 1 && minor >= 17)
}

/** SHA1 deobfuscation_data_1.5.2.zip из fmlversion.properties. */
const FORGE_152_DEOBF_SHA1 = '446e55cd986582c70fcf12cb27bc00114c5adfd9'

/**
 * FML 1.5.2 при запуске скачивает deobfuscation_data_1.5.2.zip со старого
 * files.minecraftforge.net/fmllibs, который больше не существует. Кладём
 * проверенный файл в .minecraft/lib заранее, иначе Forge не запускается.
 */
async function ensureLegacyForgeLibraries(
  instance: Instance,
  minecraftDirectory: string,
  report: InstallReporter,
): Promise<void> {
  if (instance.loader !== 'forge' || instance.mcVersion !== '1.5.2') return

  const target = path.join(minecraftDirectory, 'lib', 'deobfuscation_data_1.5.2.zip')
  const existing = await fs.stat(target).catch(() => null)
  if (existing?.isFile() && existing.size > 0) {
    const sha1 = await sha1File(target).catch(() => '')
    if (sha1 === FORGE_152_DEOBF_SHA1) return
  }

  report('downloading-libraries', 18, 'Библиотеки Forge 1.5.2')
  await fs.mkdir(path.dirname(target), { recursive: true })

  const bundled = path.join(getResourcesPath(), 'forge', 'deobfuscation_data_1.5.2.zip')
  try {
    await fs.copyFile(bundled, target)
    if ((await sha1File(target)) === FORGE_152_DEOBF_SHA1) return
    await fs.rm(target, { force: true })
  } catch {
    // Ресурс недоступен (например, запуск из исходников) — скачаем архив.
  }

  await downloadFile(
    [
      'https://web.archive.org/web/20200830040255id_/http://files.minecraftforge.net/fmllibs/deobfuscation_data_1.5.2.zip',
    ],
    target,
    { expectedSha1: FORGE_152_DEOBF_SHA1, retries: 3 },
  )
}

/**
 * Подмешивает установленный OptiFine к ванильному профилю. Если файлы
 * OptiFine пропали, пробует скачать их заново; при неудаче игра всё равно
 * запустится без шейдеров.
 */
async function applyOptiFineProfile(
  instance: Instance,
  vanilla: VersionJson,
  minecraftDirectory: string,
  versionsDirectory: string,
  librariesDirectory: string,
  report: InstallReporter,
): Promise<VersionJson> {
  let profile = await findOptiFineProfile(versionsDirectory, instance.mcVersion)
  if (!profile) return vanilla

  if (!(await optiFineFilesReady(profile, librariesDirectory))) {
    report('downloading-libraries', 8, 'OptiFine')
    try {
      await installOptiFineProfile(minecraftDirectory, instance.mcVersion, {
        onProgress: (received, total) => {
          const fraction = total > 0 ? received / total : 0
          report('downloading-libraries', 8 + fraction * 9, `OptiFine · ${formatBytes(received)}`)
        },
      })
      profile = (await findOptiFineProfile(versionsDirectory, instance.mcVersion)) ?? profile
    } catch (error) {
      logger.warn('Не удалось восстановить файлы OptiFine', error)
      return vanilla
    }
  }

  return mergeVersions(vanilla, profile)
}

async function loadVanillaVersion(
  versionsDirectory: string,
  mcVersion: string,
  mirror: DownloadMirror,
  report: InstallReporter,
): Promise<VersionJson> {
  const targetDirectory = path.join(versionsDirectory, mcVersion)
  const target = path.join(targetDirectory, `${mcVersion}.json`)

  const existing = await readVersionJson(target)
  if (existing?.downloads?.client && Array.isArray(existing.libraries)) {
    report('downloading-version', 100, `${mcVersion}.json`)
    return existing
  }

  const manifest = await getVersionManifest(mirror)
  let entry = manifest.versions.find((item) => item.id === mcVersion)
  if (!entry) {
    // Дисковый кэш мог быть создан до выхода новой версии.
    const refreshed = await getVersionManifest(mirror, true)
    entry = refreshed.versions.find((item) => item.id === mcVersion)
  }
  if (!entry) {
    throw new AppException(
      'GAME_FAILED',
      `Minecraft ${mcVersion} не найден в официальном списке версий.`,
    )
  }

  await fs.mkdir(targetDirectory, { recursive: true })
  // Повреждённый/недописанный профиль без ожидаемого SHA1 (BMCLAPI) иначе
  // считался бы готовым файлом и не перекачивался.
  await fs.rm(target, { force: true }).catch(() => undefined)
  await fs.rm(`${target}.part`, { force: true }).catch(() => undefined)
  const mirrored = [
    `${BMCLAPI}/version/${encodeURIComponent(mcVersion)}/json`,
    `${BMCLAPI_ALT}/version/${encodeURIComponent(mcVersion)}/json`,
  ]
  const urls = mirrorBaseOrder(mirror, mirrored[0]!, mirrored[1]!, entry.url)
  const officialOnly = entry.url.startsWith('https://')
  await downloadFile(urls, target, {
    expectedSha1: mirror === 'official' ? entry.sha1 : undefined,
    onProgress: (_received, _total) => report('downloading-version', 80, `${mcVersion}.json`),
  })

  let json = await readVersionJson(target)
  if (!json && officialOnly && mirror !== 'official') {
    // Зеркало вернуло страницу ошибки/битый JSON — пробуем официальный источник
    // с обязательной проверкой SHA1.
    await fs.rm(target, { force: true }).catch(() => undefined)
    await downloadFile([entry.url], target, {
      expectedSha1: entry.sha1,
      onProgress: (_received, _total) => report('downloading-version', 90, `${mcVersion}.json`),
    })
    json = await readVersionJson(target)
  }
  if (!json) {
    await fs.rm(target, { force: true }).catch(() => undefined)
    throw new AppException('GAME_FAILED', `Не удалось прочитать профиль ${mcVersion}.`)
  }
  report('downloading-version', 100, `${mcVersion}.json`)
  return json
}

async function loadLoaderProfile(
  versionsDirectory: string,
  instance: Instance,
): Promise<VersionJson> {
  const entries = await fs.readdir(versionsDirectory, { withFileTypes: true }).catch(() => [])
  const candidates: VersionJson[] = []

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const json = await readVersionJson(
      path.join(versionsDirectory, entry.name, `${entry.name}.json`),
    )
    if (!json || json.inheritsFrom !== instance.mcVersion) continue
    candidates.push(json)
  }

  const loader = instance.loader
  if (loader === 'vanilla') {
    throw new LoaderRepairNeededError('Для ванильной версии профиль загрузчика не требуется.')
  }
  const matching = candidates.filter((candidate) => {
    if (!matchesLoaderFamilyId(candidate.id, loader)) return false
    return instance.loaderVersion
      ? matchesLoaderVersionId(candidate.id, loader, instance.loaderVersion, instance.mcVersion)
      : true
  })
  // Профиль другого загрузчика/версии (или чужой mainClass) нельзя подставлять
  // молча: это приводит к запуску чужого загрузчика. Только точное совпадение.
  const profile = matching[0]
  if (!profile) {
    throw new LoaderRepairNeededError(
      `Профиль ${instance.loader} не найден. Требуется переустановка загрузчика.`,
    )
  }
  if (!profile.mainClass) {
    throw new LoaderRepairNeededError(
      `Профиль ${instance.loader} не содержит mainClass. Требуется переустановка загрузчика.`,
    )
  }
  return profile
}

function mergeVersions(parent: VersionJson, child: VersionJson): VersionJson {
  if (child.inheritsFrom !== parent.id) {
    throw new AppException('GAME_FAILED', 'Профиль загрузчика не наследуется от этой версии.')
  }

  const libraries = new Map<string, LibraryInfo>()
  const conflicts = new Map<string, Set<string>>()
  const addLibrary = (library: LibraryInfo, fromLoader: boolean): void => {
    const key = libraryKey(library.name)
    const hasRules = Array.isArray(library.rules) && library.rules.length > 0
    // OS-специфичные варианты (например, LWJGL 2.9.1 только для macOS)
    // нельзя вытеснять обычной библиотекой: на Windows она не загрузится.
    if (!hasRules) {
      const conflictKey = libraryConflictKey(library.name)
      if (fromLoader) {
        // Загрузчик может требовать более новую версию библиотеки, чем ваниль
        // (например, Guava 17 вместо 15 в Forge 1.7.10). Более старая версия
        // того же артефакта не должна попадать в classpath.
        for (const other of conflicts.get(conflictKey) ?? []) {
          if (other === key) continue
          const existing = libraries.get(other)
          if (!existing?.rules || existing.rules.length === 0) libraries.delete(other)
        }
        conflicts.set(conflictKey, new Set([key]))
      } else {
        const keys = conflicts.get(conflictKey) ?? new Set<string>()
        keys.add(key)
        conflicts.set(conflictKey, keys)
      }
    }
    const existing = libraries.get(key)
    libraries.set(key, existing ? mergeLibraryInfo(existing, library) : library)
  }
  for (const library of parent.libraries ?? []) addLibrary(library, false)
  for (const library of child.libraries ?? []) addLibrary(library, true)

  // OptiFine подключается через launchwrapper и tweak-класс. Профиль,
  // созданный официальным установщиком, уже содержит эти поля, но профиль,
  // собранный лаунчером, может их не иметь — добавляем недостающее.
  const optifine = isOptiFineVersion(child)
  const gameArguments = [...(parent.arguments?.game ?? []), ...(child.arguments?.game ?? [])]
  let minecraftArguments = child.minecraftArguments ?? parent.minecraftArguments
  const hasTweak = JSON.stringify([minecraftArguments ?? '', gameArguments]).includes(
    'optifine.OptiFineTweaker',
  )
  if (optifine && !hasTweak) {
    if (minecraftArguments) {
      minecraftArguments = `${minecraftArguments}  --tweakClass optifine.OptiFineTweaker`
    } else {
      gameArguments.push('--tweakClass', 'optifine.OptiFineTweaker')
    }
  }

  return {
    ...parent,
    ...child,
    id: child.id,
    inheritsFrom: undefined,
    mainClass: optifine
      ? (child.mainClass?.startsWith('net.minecraft.launchwrapper.') && child.mainClass) ||
        'net.minecraft.launchwrapper.Launch'
      : (child.mainClass ?? parent.mainClass),
    assets: child.assets ?? parent.assets,
    assetIndex: child.assetIndex ?? parent.assetIndex,
    downloads: { ...parent.downloads, ...child.downloads },
    libraries: [...libraries.values()],
    arguments: {
      game: gameArguments,
      jvm: [...(parent.arguments?.jvm ?? []), ...(child.arguments?.jvm ?? [])],
    },
    minecraftArguments,
    logging: child.logging ?? parent.logging,
    javaVersion: child.javaVersion ?? parent.javaVersion,
  }
}

/**
 * Старые профили Forge повторяют библиотеки Minecraft только именем.
 * Если заменить ими запись из ванильного профиля, пропадут classifiers
 * (natives), поэтому поля объединяются, а не перезаписываются целиком.
 */
function mergeLibraryInfo(parent: LibraryInfo, child: LibraryInfo): LibraryInfo {
  const downloads =
    child.downloads || parent.downloads
      ? {
          ...parent.downloads,
          ...child.downloads,
          artifact: child.downloads?.artifact ?? parent.downloads?.artifact,
          classifiers: child.downloads?.classifiers ?? parent.downloads?.classifiers,
        }
      : undefined

  return {
    ...parent,
    ...child,
    downloads,
    natives: child.natives ?? parent.natives,
    extract: child.extract ?? parent.extract,
    rules: child.rules ?? parent.rules,
    url: child.url ?? parent.url,
    sha1: child.sha1 ?? parent.sha1,
    size: child.size ?? parent.size,
  }
}

async function installLibraries(
  version: VersionJson,
  librariesDirectory: string,
  mirror: DownloadMirror,
  report: InstallReporter,
  fast: boolean,
  verifiedSince?: number,
  mirrorHealth?: MirrorHealth,
): Promise<string[]> {
  const classpath: string[] = []
  const downloads: Array<{
    urls: string[]
    target: string
    sha1?: string
    size?: number
  }> = []

  for (const library of version.libraries ?? []) {
    if (!isRuleAllowed(library.rules)) continue
    if (isForeignNative(library.name)) continue
    const artifact = library.downloads?.artifact
    if (artifact) {
      const relative = artifact.path ?? mavenPath(library.name)
      const target = resolveInsideDirectory(librariesDirectory, relative)
      if (!target) {
        throw new AppException('GAME_FAILED', `Некорректный путь библиотеки: ${relative}`)
      }
      // Патченный authlib Ely.by имеет другой SHA1 — не даём установщику
      // перекачать оригинал и затереть патч.
      if (isAuthlibLibrary(library.name) && (await isElyAuthlibPatched(target))) {
        classpath.push(target)
        continue
      }
      if (!artifact.url?.trim()) {
        const stat = await fs.stat(target).catch(() => null)
        if (!stat?.isFile()) {
          throw new LoaderRepairNeededError(
            `Не найден сгенерированный файл ${artifact.path ?? library.name}.`,
          )
        }
        classpath.push(target)
        continue
      }
      downloads.push({
        urls: libraryUrls(mirror, relative, artifact.url, mirrorHealth),
        target,
        sha1: artifact.sha1,
        size: artifact.size,
      })
      classpath.push(target)
    } else if (!library.natives && library.name) {
      // Fabric/Quilt profiles содержат maven-координаты и базу в library.url.
      const relative = mavenRelative(library.name)
      const target = resolveInsideDirectory(librariesDirectory, relative)
      if (!target) {
        throw new AppException('GAME_FAILED', `Некорректная библиотека: ${library.name}`)
      }
      // Тот же случай, что и выше, но для профилей без downloads.artifact:
      // не перекачиваем оригинал поверх уже пропатченного authlib.
      if (isAuthlibLibrary(library.name) && (await isElyAuthlibPatched(target))) {
        classpath.push(target)
        continue
      }
      downloads.push({
        urls: libraryUrls(mirror, relative, mavenUrl(library.url, relative), mirrorHealth),
        target,
        sha1: library.sha1,
        size: library.size,
      })
      classpath.push(target)
    }

    const classifier = library.natives?.[osName()]
    if (classifier) {
      const resolved = classifier.replace('${arch}', process.arch === 'ia32' ? '32' : '64')
      const native = library.downloads?.classifiers?.[resolved]
      if (native) {
        const relative = native.path ?? `${mavenPath(library.name)}-${resolved}.jar`
        const target = resolveInsideDirectory(librariesDirectory, relative)
        if (!target) {
          throw new AppException(
            'GAME_FAILED',
            `Некорректный путь нативной библиотеки: ${relative}`,
          )
        }
        downloads.push({
          urls: libraryUrls(mirror, relative, native.url, mirrorHealth),
          target,
          sha1: native.sha1,
          size: native.size,
        })
      }
    }
  }

  const queue = [...new Map(downloads.map((item) => [item.target, item])).values()]
  let completed = 0
  await runPool(queue, downloadConcurrency('library'), async (item) => {
    await downloadFile(item.urls, item.target, {
      expectedSha1: item.sha1,
      expectedSize: item.size,
      // При полной установке проверяем содержимое всех библиотек, а на
      // быстром пути — только файлы, изменённые после прошлой проверки.
      verifyHash: !fast,
      verifyModifiedSince: fast ? verifiedSince : undefined,
      retries: 2,
      onMirrorFailed: (url) => noteMirrorFailure(mirrorHealth, url),
    })
    completed += 1
    report(
      'downloading-libraries',
      18 + (completed / Math.max(1, queue.length)) * 30,
      `${completed}/${queue.length}`,
    )
  })

  return classpath
}

/**
 * Применяет официальный патч authlib Ely.by к уже скачанной библиотеке.
 * Патч ищет скины по нику и работает на offline-mode серверах.
 */
async function patchElyAuthlib(
  version: VersionJson,
  librariesDirectory: string,
  mcVersion: string,
): Promise<void> {
  const library = version.libraries?.find((item) => isAuthlibLibrary(item.name))
  if (!library) return

  const authlibVersion = library.name.split(':')[2]
  if (!authlibVersion) return

  const authlibPath = library.downloads?.artifact?.path ?? mavenPath(library.name)
  const target = resolveInsideDirectory(librariesDirectory, authlibPath)
  if (!target || !(await fs.stat(target).catch(() => null))?.isFile()) return
  await ensureElyAuthlibPatch({ jarPath: target, version: authlibVersion }, mcVersion)
}

function isAuthlibLibrary(name: string): boolean {
  return name.startsWith('com.mojang:authlib:')
}

async function extractNatives(
  version: VersionJson,
  librariesDirectory: string,
  nativesDirectory: string,
  statePath: string,
  mirror: DownloadMirror,
  report: InstallReporter,
  fast: boolean,
): Promise<void> {
  const nativeArchives: Array<{
    path: string
    key: string
    exclude: string[]
  }> = []
  const state = await readLaunchState(statePath)
  for (const library of version.libraries ?? []) {
    if (!isRuleAllowed(library.rules)) continue
    const classifier = library.natives?.[osName()]
    if (!classifier) continue
    const resolved = classifier.replace('${arch}', process.arch === 'ia32' ? '32' : '64')
    const native = library.downloads?.classifiers?.[resolved]
    if (!native) continue
    const relative = native.path ?? `${mavenPath(library.name)}-${resolved}.jar`
    const target = resolveInsideDirectory(librariesDirectory, relative)
    if (!target) {
      throw new AppException('GAME_FAILED', `Некорректный путь нативной библиотеки: ${relative}`)
    }
    const urls = libraryUrls(mirror, relative, native.url)
    await downloadFile(urls, target, {
      expectedSha1: native.sha1,
      expectedSize: native.size,
      verifyHash: !fast,
      verifyModifiedSince: fast ? state?.librariesVerifiedAt : undefined,
    })
    nativeArchives.push({
      path: target,
      key: `${relative}:${native.sha1 ?? ''}:${native.size ?? 0}`,
      exclude: [...(library.extract?.exclude ?? []), 'META-INF/'],
    })
  }

  const fingerprint = nativeArchives.map((archive) => archive.key).join('|')
  const existing = await scanFilesRecursive(nativesDirectory)

  if (
    fast &&
    state?.natives?.fingerprint === fingerprint &&
    state.natives.count === existing.count &&
    existing.newestMtime <= (state.natives.verifiedAt ?? 0)
  ) {
    report('extracting-natives', 100, 'Библиотеки готовы')
    return
  }

  // Отсутствующие/изменённые нативы распаковываем заново.
  await fs.rm(nativesDirectory, { recursive: true, force: true })
  await fs.mkdir(nativesDirectory, { recursive: true })

  let extracted = 0
  let index = 0
  for (const archive of nativeArchives) {
    index += 1
    await extractZip(archive.path, nativesDirectory, {
      exclude: archive.exclude,
      onEntry: () => {
        extracted += 1
      },
    })
    report(
      'extracting-natives',
      92 + (index / Math.max(1, nativeArchives.length)) * 8,
      `${index}/${nativeArchives.length}`,
    )
  }

  await writeLaunchState(statePath, {
    ...(state ?? {}),
    natives: { fingerprint, count: extracted, verifiedAt: Date.now() },
  })

  if (nativeArchives.length === 0) {
    report('extracting-natives', 100, 'Natives уже в classpath')
  }
}

async function readLaunchState(target: string): Promise<LaunchState | null> {
  try {
    const data = JSON.parse(await fs.readFile(target, 'utf8')) as LaunchState
    return data && typeof data === 'object' ? data : null
  } catch {
    return null
  }
}

async function writeLaunchState(target: string, state: LaunchState): Promise<void> {
  try {
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  } catch {
    // Состояние — только оптимизация; его отсутствие не мешает запуску.
  }
}

async function scanFilesRecursive(
  directory: string,
): Promise<{ count: number; newestMtime: number }> {
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => [])
  let total = 0
  let newestMtime = 0
  for (const entry of entries) {
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      const nested = await scanFilesRecursive(full)
      total += nested.count
      newestMtime = Math.max(newestMtime, nested.newestMtime)
    } else if (entry.isFile()) {
      total += 1
      const stat = await fs.stat(full).catch(() => null)
      if (stat) newestMtime = Math.max(newestMtime, stat.mtimeMs)
    }
  }
  return { count: total, newestMtime }
}

async function installAssets(
  version: VersionJson,
  assetsDirectory: string,
  mirror: DownloadMirror,
  report: InstallReporter,
  fast: boolean,
  verifiedSince?: number,
  mirrorHealth?: MirrorHealth,
): Promise<string> {
  const indexInfo = version.assetIndex
  if (!indexInfo) {
    throw new AppException('GAME_FAILED', 'В профиле версии нет assetIndex.')
  }

  const indexDirectory = path.join(assetsDirectory, 'indexes')
  const indexTarget = path.join(indexDirectory, `${indexInfo.id}.json`)
  await fs.mkdir(indexDirectory, { recursive: true })

  const primaryIndex = `${BMCLAPI}/assets/indexes/${indexInfo.id}.json`
  const altIndex = `${BMCLAPI_ALT}/assets/indexes/${indexInfo.id}.json`
  const indexUrls = mirrorBaseOrder(mirror, primaryIndex, altIndex, indexInfo.url)

  await downloadFile(indexUrls, indexTarget, {
    expectedSha1: mirror === 'official' ? indexInfo.sha1 : undefined,
    expectedSize: mirror === 'official' ? indexInfo.size : undefined,
  })

  let index = await readAssetIndex(indexTarget)
  if (!index) {
    // Повреждённый индекс ресурсов — перекачиваем и пробуем снова.
    await fs.rm(indexTarget, { force: true }).catch(() => undefined)
    await downloadFile([indexInfo.url], indexTarget, {
      expectedSha1: indexInfo.sha1,
      expectedSize: indexInfo.size,
    })
    index = await readAssetIndex(indexTarget)
  }
  if (!index) {
    throw new AppException(
      'GAME_FAILED',
      'Не удалось прочитать assetIndex после повторной загрузки.',
    )
  }

  const objects = Object.entries(index.objects ?? {})
  if (objects.length === 0) {
    report('downloading-assets', 92, 'Ресурсы не требуются')
    return indexInfo.id
  }
  // Разные имена могут ссылаться на один и тот же object; качать его
  // несколько раз одновременно нельзя — файл и .part общие.
  const pendingObjects = uniqueAssetObjects(objects)

  if (fast) {
    // Быстрая проверка: наличие/размер, плюс SHA1 только для файлов,
    // изменённых после прошлой успешной проверки.
    report('downloading-assets', 48, 'Проверка ресурсов')
    const broken = await findBrokenAssets(pendingObjects, assetsDirectory, verifiedSince)
    if (broken.length === 0) {
      await ensureVirtualAssets(indexInfo, index, assetsDirectory)
      report('downloading-assets', 92, 'Ресурсы готовы')
      return indexInfo.id
    }

    let restored = 0
    await runPool(broken, downloadConcurrency('asset'), async ([name, object]) => {
      await downloadAsset(object, assetsDirectory, mirror, true, mirrorHealth)
      restored += 1
      report(
        'downloading-assets',
        48 + (restored / Math.max(1, broken.length)) * 44,
        `Восстановление ${restored}/${broken.length} · ${name}`,
      )
    })
    await ensureVirtualAssets(indexInfo, index, assetsDirectory)
    return indexInfo.id
  }

  let completed = 0
  let lastReported = 0
  const reportEvery = 1
  const failed: Array<[string, { hash: string; size: number }]> = []

  await runPool(pendingObjects, downloadConcurrency('asset'), async ([name, object]) => {
    // Полная установка проверяет хеши всех ресурсов.
    try {
      await downloadAsset(object, assetsDirectory, mirror, true, mirrorHealth)
      completed += 1
    } catch (error) {
      if (isLaunchCancelled(error)) throw error
      failed.push([name, object])
    }
    if (
      completed - lastReported >= reportEvery ||
      completed + failed.length === pendingObjects.length
    ) {
      lastReported = completed
      report(
        'downloading-assets',
        48 + (completed / Math.max(1, pendingObjects.length)) * 44,
        `${completed}/${pendingObjects.length} · ${name}`,
      )
    }
  })

  if (failed.length > 0) {
    const retry = failed.splice(0)
    let restored = 0
    report('downloading-assets', 92, `Повтор загрузки ${retry.length} файлов`)
    await runPool(retry, Math.min(8, downloadConcurrency('asset')), async ([name, object]) => {
      try {
        await downloadAsset(object, assetsDirectory, mirror, true, mirrorHealth)
        completed += 1
        restored += 1
      } catch (error) {
        if (isLaunchCancelled(error)) throw error
        failed.push([name, object])
      }
      report(
        'downloading-assets',
        92,
        `Повтор ${restored}/${retry.length}${failed.length > 0 ? ` · ошибок ${failed.length}` : ''}`,
      )
    })
  }

  if (failed.length > 0) {
    throw new AppException(
      'DOWNLOAD_FAILED',
      `Не удалось скачать ${failed.length} файлов ресурсов. Проверьте интернет и повторите установку.`,
    )
  }

  await ensureVirtualAssets(indexInfo, index, assetsDirectory)
  return indexInfo.id
}

/** Оставляет по одному object на каждый hash: имя нужно только для прогресса. */
function uniqueAssetObjects(
  objects: Array<[string, { hash: string; size: number }]>,
): Array<[string, { hash: string; size: number }]> {
  const seen = new Set<string>()
  const unique: Array<[string, { hash: string; size: number }]> = []
  for (const entry of objects) {
    if (seen.has(entry[1].hash)) continue
    seen.add(entry[1].hash)
    unique.push(entry)
  }
  return unique
}

/**
 * Старые версии (до 1.7) не умеют читать assets/objects: им нужен обычный
 * каталог с файлами по именам. Раскладываем objects в assets/virtual/<index>,
 * а для pre-1.6 дублируем в .minecraft/resources.
 */
async function ensureVirtualAssets(
  indexInfo: NonNullable<VersionJson['assetIndex']>,
  index: AssetIndex,
  assetsDirectory: string,
): Promise<void> {
  if (!index.virtual && !index.map_to_resources) return

  const virtualDirectory = path.join(assetsDirectory, 'virtual', indexInfo.id)
  const marker = path.join(virtualDirectory, '.elite-assets-complete')
  const expected = new Map<string, { hash: string; size: number }>()

  for (const [name, object] of Object.entries(index.objects ?? {})) {
    const parts = name
      .replaceAll('\\', '/')
      .split('/')
      .filter((part) => part && part !== '.' && part !== '..')
    if (parts.length === 0) continue
    expected.set(parts.join('/'), object)
  }

  // Маркер хранит не просто факт распаковки, а состав файлов: если папку
  // virtual частично удалили/почистили, недостающие файлы будут восстановлены.
  let markerValid = false
  const markerText = await fs.readFile(marker, 'utf8').catch(() => null)
  if (markerText) {
    try {
      const parsed = JSON.parse(markerText) as { version?: unknown; files?: unknown }
      if (
        parsed?.version === 1 &&
        parsed.files &&
        typeof parsed.files === 'object' &&
        !Array.isArray(parsed.files)
      ) {
        const files = parsed.files as Record<string, unknown>
        const keys = Object.keys(files)
        markerValid =
          keys.length === expected.size &&
          [...expected].every(([key, object]) => files[key] === object.hash)
      }
    } catch {
      markerValid = false
    }
  }

  let changed = !markerValid
  const resourcesRoot = path.join(assetsDirectory, '..', 'resources')

  await runPool([...expected], 12, async ([key, object]) => {
    const source = path.join(assetsDirectory, 'objects', object.hash.slice(0, 2), object.hash)
    const virtualTarget = resolveInsideDirectory(virtualDirectory, key)
    if (!virtualTarget) return
    const existingVirtual = await fs.stat(virtualTarget).catch(() => null)
    if (!existingVirtual?.isFile() || existingVirtual.size !== object.size) {
      await fs.mkdir(path.dirname(virtualTarget), { recursive: true })
      await fs.copyFile(source, virtualTarget)
      changed = true
    }

    if (index.map_to_resources) {
      const resourcesTarget = resolveInsideDirectory(resourcesRoot, key)
      if (!resourcesTarget) return
      const existingResource = await fs.stat(resourcesTarget).catch(() => null)
      if (!existingResource?.isFile() || existingResource.size !== object.size) {
        await fs.mkdir(path.dirname(resourcesTarget), { recursive: true })
        await fs.copyFile(source, resourcesTarget)
        changed = true
      }
    }
  })

  if (!changed) return
  await fs.mkdir(virtualDirectory, { recursive: true })
  const payload = JSON.stringify({
    version: 1,
    files: Object.fromEntries([...expected].map(([key, object]) => [key, object.hash])),
  })
  const temporary = `${marker}.${process.pid}.${Date.now().toString(36)}.${Math.random()
    .toString(36)
    .slice(2, 8)}.tmp`
  try {
    await fs.writeFile(temporary, `${payload}\n`, 'utf8')
    await replaceFileAtomic(temporary, marker)
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => undefined)
  }
}

async function readAssetIndex(target: string): Promise<AssetIndex | null> {
  try {
    const text = await fs.readFile(target, 'utf8')
    const data = JSON.parse(text) as AssetIndex
    if (!data || typeof data !== 'object' || !data.objects || typeof data.objects !== 'object') {
      return null
    }
    return data
  } catch {
    return null
  }
}

/** Быстро находит отсутствующие и повреждённые ресурсы. */
async function findBrokenAssets(
  objects: Array<[string, { hash: string; size: number }]>,
  assetsDirectory: string,
  verifiedSince?: number,
): Promise<Array<[string, { hash: string; size: number }]>> {
  const broken: Array<[string, { hash: string; size: number }]> = []
  const signal = cancellationSignal()
  await runPool(objects, 32, async (entry) => {
    const [, object] = entry
    const target = path.join(assetsDirectory, 'objects', object.hash.slice(0, 2), object.hash)
    const stat = await fs.stat(target).catch(() => null)
    if (!stat?.isFile() || stat.size !== object.size) {
      broken.push(entry)
      return
    }
    // Файл изменился после прошлой проверки — сверяем содержимое.
    if (verifiedSince !== undefined && stat.mtimeMs > verifiedSince) {
      let actual = ''
      try {
        actual = await sha1File(target, signal)
      } catch (error) {
        if (isLaunchCancelled(error)) throw error
      }
      if (actual !== object.hash.toLowerCase()) broken.push(entry)
    }
  })
  return broken
}

async function downloadAsset(
  object: { hash: string; size: number },
  assetsDirectory: string,
  mirror: DownloadMirror,
  verifyHash: boolean,
  health?: MirrorHealth,
): Promise<void> {
  const prefix = object.hash.slice(0, 2)
  const target = path.join(assetsDirectory, 'objects', prefix, object.hash)
  const official = `${ASSET_BASE}/${prefix}/${object.hash}`
  const primary = `${BMCLAPI}/assets/${prefix}/${object.hash}`
  const alt = `${BMCLAPI_ALT}/assets/${prefix}/${object.hash}`
  const urls = orderMirrorUrls(mirrorBaseOrder(mirror, primary, alt, official), health)
  await downloadFile(urls, target, {
    expectedSha1: object.hash,
    expectedSize: object.size,
    verifyHash,
    retries: 1,
    timeoutMs: 15_000,
    onMirrorFailed: (url) => noteMirrorFailure(health, url),
  })
}

async function installLogging(
  version: VersionJson,
  assetsDirectory: string,
  mirror: DownloadMirror,
): Promise<{ argument: string; path: string } | undefined> {
  const client = version.logging?.client
  if (!client) return undefined

  const directory = path.join(assetsDirectory, 'log_configs')
  const target = resolveInsideDirectory(directory, client.file.id)
  if (!target) {
    throw new AppException('GAME_FAILED', 'Некорректный идентификатор файла logging в профиле.')
  }
  await fs.mkdir(directory, { recursive: true })
  const hash = client.file.sha1 ?? ''
  const primaryLog = hash ? `${BMCLAPI}/assets/${hash.slice(0, 2)}/${hash}` : ''
  const altLog = hash ? `${BMCLAPI_ALT}/assets/${hash.slice(0, 2)}/${hash}` : ''
  const urls = mirrorBaseOrder(mirror, primaryLog, altLog, client.file.url)
  await downloadFile(urls, target, {
    expectedSha1: client.file.sha1,
    expectedSize: client.file.size,
    verifyHash: true,
  })
  return { argument: client.argument, path: target }
}

export function isRuleAllowed(rules: ArgumentRule[] | undefined): boolean {
  if (!rules || rules.length === 0) return true
  let allowed = false
  for (const rule of rules) {
    if (!ruleMatches(rule)) continue
    allowed = rule.action === 'allow'
  }
  return allowed
}

function ruleMatches(rule: ArgumentRule): boolean {
  if (rule.os) {
    if (rule.os.name && rule.os.name !== osName()) return false
    if (rule.os.arch) {
      const arch =
        process.arch === 'x64' ? 'x86_64' : process.arch === 'ia32' ? 'x86' : process.arch
      if (rule.os.arch !== arch) return false
    }
  }
  if (rule.features) {
    for (const enabled of Object.values(rule.features)) {
      if (enabled) return false
    }
  }
  return true
}

function osName(): string {
  if (process.platform === 'win32') return 'windows'
  if (process.platform === 'darwin') return 'osx'
  return 'linux'
}

/**
 * Mojang кладёт в libraries natives для всех архитектур Windows.
 * На x64 нам не нужны arm64/x86-варианты — они только засоряют classpath
 * и вызывают предупреждения Forge SecureModuleFinder.
 */
function isForeignNative(name: string): boolean {
  const classifier = name.split(':')[3]
  if (!classifier?.startsWith('natives-')) return false
  const arch = process.arch === 'arm64' ? 'arm64' : process.arch === 'ia32' ? 'x86' : 'x64'
  if (classifier.endsWith('-arm64')) return arch !== 'arm64'
  if (classifier.endsWith('-x86_64')) return arch !== 'x64'
  if (classifier.endsWith('-x86')) return arch !== 'x86'
  return false
}

function libraryKey(name: string): string {
  // Разные версии одной библиотеки могут быть OS-вариантами (например,
  // LWJGL 2.9.4 для Windows и 2.9.2 для macOS). Склеивать их нельзя.
  return name
}

/** group:artifact[:classifier] — ключ замены версии библиотеки. */
function libraryConflictKey(name: string): string {
  const [coordinates] = name.split('@')
  const [group = '', artifact = '', , classifier] = (coordinates ?? '').split(':')
  return `${group}:${artifact}${classifier ? `:${classifier}` : ''}`
}

/** group:artifact:version[:classifier][@ext] → путь в libraries/. */
function mavenPath(name: string): string {
  const [coordinates, extension = 'jar'] = name.split('@')
  const parts = (coordinates ?? '').split(':')
  const [group = '', artifact = '', version = '', classifier] = parts
  const fileName = `${artifact}-${version}${classifier ? `-${classifier}` : ''}.${extension}`
  return path.join(...group.split('.'), artifact, version, fileName)
}

function mavenRelative(name: string): string {
  return mavenPath(name).replaceAll('\\', '/')
}

/** Собирает URL из Maven-базы профиля и относительного пути. */
function mavenUrl(base: string | undefined, relative: string): string {
  const root = (base?.trim() || 'https://libraries.minecraft.net/').replace(/\/?$/, '/')
  return `${root}${relative.replace(/^\/+/, '')}`
}

function clientUrls(mirror: DownloadMirror, mcVersion: string, official: string): string[] {
  const primary = `${BMCLAPI}/version/${encodeURIComponent(mcVersion)}/client`
  const alt = `${BMCLAPI_ALT}/version/${encodeURIComponent(mcVersion)}/client`
  return mirrorBaseOrder(mirror, primary, alt, official)
}

function libraryUrls(
  mirror: DownloadMirror,
  relativePath: string,
  official: string,
  health?: MirrorHealth,
): string[] {
  const path = relativePath.replaceAll('\\', '/')
  const primary = `${BMCLAPI}/maven/${path}`
  const alt = `${BMCLAPI_ALT}/maven/${path}`
  return orderMirrorUrls(mirrorBaseOrder(mirror, primary, alt, official), health)
}

async function readVersionJson(target: string): Promise<VersionJson | null> {
  try {
    const text = await fs.readFile(target, 'utf8')
    const data: unknown = JSON.parse(text)
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null
    const json = data as VersionJson
    return typeof json.id === 'string' ? json : null
  } catch {
    return null
  }
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 Б'
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} МБ`
  if (value >= 1024) return `${Math.round(value / 1024)} КБ`
  return `${Math.round(value)} Б`
}
