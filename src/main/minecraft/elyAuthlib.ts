import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import AdmZip from 'adm-zip'
import { getResourcesPath } from '../paths'
import { logger } from '../utils/logger'
import { extractZip } from './archive'
import { replaceFileAtomic } from './atomicFile'
import { LaunchCancelledError, cancellationSignal, isLaunchCancelled } from './cancel'
import { downloadFile } from './download'

const ELY_SYSTEM_BASE = 'https://ely.by/minecraft/system'
const ELY_LOAD_URL = 'https://ely.by/load'
const MARKER_SUFFIX = '.ely-patch.json'
const ELY_PROFILE_CLASS = 'by/ely/authlib/ElyProfileService.class'
const ELY_MODERN_CLASS = 'by/ely/authlib/ElyModernTextures.class'
const MODERN_PATCH_DIRECTORY = 'authlib-modern'

/**
 * Версии authlib, для которых у Ely.by нет официального патча. Классы для них
 * генерируются заранее (resources/authlib-modern/<version>) и внедряются в
 * оригинальный jar при установке.
 *
 * 7.x/9.x используют старый yggdrasil-сессионный сервис, 10.x/12.x — новый
 * Minecraft Services API. Для обеих веток патч заменяет только методы,
 * отвечающие за текстуры, поэтому остальной authlib остаётся нетронутым.
 */
const MODERN_AUTHLIB_VERSIONS = new Set([
  '7.0.61',
  '7.0.63',
  '9.0.75',
  '10.0.77',
  '12.0.81',
  '12.0.82',
  '13.0.85',
])

export interface ElyAuthlibTarget {
  /** Путь к authlib.jar внутри libraries. */
  jarPath: string
  /** Версия authlib из Maven-координат, например 1.5.25. */
  version: string
}

interface PatchMarker {
  systemId: string
  authlibVersion: string
  patchedAt: number
  size: number
}

/**
 * Версия authlib → идентификатор официального патча Ely.by.
 *
 * Официальная страница https://ely.by/load отдаёт патчи по версиям Minecraft,
 * но у нескольких версий Minecraft один и тот же authlib. Сопоставление по
 * версии authlib надёжнее: именно она определяет совместимость классов.
 */
const AUTHLIB_SYSTEM_IDS: Record<string, string> = {
  '6.0.55': '1.21.2-authlib',
  '6.0.54': '1.20.5-1.21-authlib',
  '6.0.52': '1.20.3-authlib',
  '5.0.47': '1.20.2-authlib',
  '4.0.43': '1.20-authlib',
  '3.18.38': '1.19.4-authlib',
  '3.16.29': '1.19.3-authlib',
  '3.11.49': '1.19.2-authlib',
  '3.11.50': '1.19.1-authlib',
  '3.5.41': '1.19-authlib',
  '3.3.39': '1.18.2-authlib',
  '3.2.38': '1.18-authlib',
  '2.1.28': '1.17-authlib',
  '1.6.25': '1.16-authlib',
  '1.5.25': '1.12-1.15-authlib',
  '1.5.24': '1.11-authlib',
  '1.5.22': '1.9-1.10-authlib',
  '1.5.21': '1.7.10-1.8-authlib',
  '1.5.13': '1.7.9-authlib',
  '1.5.12': '1.7.8-authlib',
}

/** Обратное сопоставление — нужно, чтобы не качать заведомо чужой патч. */
const SYSTEM_AUTHLIB_VERSIONS: Record<string, string> = Object.fromEntries(
  Object.entries(AUTHLIB_SYSTEM_IDS).map(([version, systemId]) => [systemId, version]),
)

let discoveredSystemIds: string[] | null = null

/**
 * Применяет официальный патч authlib Ely.by к уже скачанной библиотеке.
 *
 * Патч заменяет сессионный сервис так, чтобы клиент искал текстуры по нику
 * игрока (ElyProfileService / fetchMissingSkins), а не только по UUID. Это
 * работает и на пиратских серверах с offline-mode.
 */
export async function ensureElyAuthlibPatch(
  target: ElyAuthlibTarget,
  mcVersion: string,
): Promise<boolean> {
  // Главная защита от повторного патча: смотрим содержимое jar, а не только
  // отметку рядом. Старые версии лаунчера могли перекачать оригинал, оставив
  // устаревший marker — из-за этого скины пропадали на сетевых серверах.
  if (await isElyAuthlibPatched(target.jarPath)) return true

  const stat = await fs.stat(target.jarPath).catch(() => null)
  if (!stat?.isFile()) return false

  // Сначала пробуем встроенный патч для новых authlib. Он не зависит от
  // страницы Ely.by и работает на 1.21.10+, 26.1+ и 26.3.
  if (MODERN_AUTHLIB_VERSIONS.has(target.version)) {
    const bundled = await applyBundledPatch(target, mcVersion)
    if (bundled) return true
    logger.warn(
      `Ely.by authlib: встроенный патч для ${target.version} не сработал, пробуем официальный`,
    )
  }

  const candidates = await elySystemCandidates(target.version, mcVersion)
  if (candidates.length === 0) {
    logger.warn(`Ely.by authlib: нет официального патча для Minecraft ${mcVersion}`)
    return false
  }

  const tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'elite-ely-authlib-'))
  try {
    for (const systemId of candidates) {
      if (cancellationSignal()?.aborted) throw new LaunchCancelledError()
      const patched = await trySystemPatch(target, systemId, tempDirectory, mcVersion)
      if (patched) return true
    }

    logger.warn(
      `Ely.by authlib: не найден патч с authlib ${target.version} для Minecraft ${mcVersion}`,
    )
    return false
  } finally {
    await fs.rm(tempDirectory, { recursive: true, force: true }).catch(() => undefined)
  }
}

/**
 * Внедряет заранее сгенерированные классы из resources/authlib-modern.
 * В отличие от официального патча, здесь заменяются только несколько
 * методов и добавляется ElyModernTextures — остальные классы authlib
 * (включая META-INF с Log4j2Plugins.dat) остаются оригинальными.
 */
async function applyBundledPatch(target: ElyAuthlibTarget, mcVersion: string): Promise<boolean> {
  const directory = path.join(getResourcesPath(), MODERN_PATCH_DIRECTORY, target.version)
  const files = await readPatchFiles(directory).catch(() => null)
  if (!files || files.size === 0) {
    logger.warn(`Ely.by authlib: не найдены встроенные классы для ${target.version} (${directory})`)
    return false
  }
  if (!files.has(ELY_MODERN_CLASS)) {
    logger.warn(`Ely.by authlib: во встроенном патче ${target.version} нет ElyModernTextures`)
    return false
  }

  try {
    await injectClassFiles(target.jarPath, files)
    const patchedStat = await fs.stat(target.jarPath)
    const marker: PatchMarker = {
      systemId: `bundled-${target.version}`,
      authlibVersion: target.version,
      patchedAt: Date.now(),
      size: patchedStat.size,
    }
    await fs.writeFile(`${target.jarPath}${MARKER_SUFFIX}`, JSON.stringify(marker), 'utf8')
    logger.info(
      `Ely.by authlib ${target.version} пропатчен встроенными классами для Minecraft ${mcVersion}`,
    )
    return true
  } catch (error) {
    if (isLaunchCancelled(error)) throw error
    logger.warn(`Не удалось применить встроенный патч Ely.by для ${target.version}`, error)
    return false
  }
}

/** Читает все файлы патча рекурсивно: путь файла = путь класса внутри jar. */
async function readPatchFiles(directory: string): Promise<Map<string, Buffer>> {
  const result = new Map<string, Buffer>()
  const walk = async (current: string): Promise<void> => {
    const entries = await fs.readdir(current, { withFileTypes: true })
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        await walk(full)
        continue
      }
      const name = path.relative(directory, full).replaceAll('\\', '/')
      result.set(name, await fs.readFile(full))
    }
  }
  await walk(directory)
  return result
}

/**
 * Проверяет, что jar уже содержит Ely-классы.
 *
 * Отметка `.ely-patch.json` — только подсказка. Если оригинальный authlib был
 * перекачан поверх патча, размер в marker перестаёт совпадать; поэтому
 * авторитетным источником считаем именно содержимое архива.
 */
export async function isElyAuthlibPatched(jarPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(jarPath)
    if (!stat.isFile()) return false

    const zip = new AdmZip(jarPath)
    return zip.getEntry(ELY_PROFILE_CLASS) !== null || zip.getEntry(ELY_MODERN_CLASS) !== null
  } catch {
    return false
  }
}

async function trySystemPatch(
  target: ElyAuthlibTarget,
  systemId: string,
  tempDirectory: string,
  mcVersion: string,
): Promise<boolean> {
  const archive = path.join(tempDirectory, `${systemId}.zip`)
  const extracted = path.join(tempDirectory, systemId)

  try {
    await fs.mkdir(extracted, { recursive: true })
    await downloadFile([`${ELY_SYSTEM_BASE}/${systemId}.zip`], archive)
    await extractZip(archive, extracted)

    const entries = await fs.readdir(extracted)
    const patchedName = entries.find((name) => /^authlib-.+\.jar$/i.test(name))
    if (!patchedName) {
      logger.warn(`Ely.by authlib: в архиве ${systemId} нет authlib.jar`)
      return false
    }

    const patchedVersion = /^authlib-(.+)\.jar$/i.exec(patchedName)?.[1]
    if (patchedVersion !== target.version) {
      logger.info(
        `Ely.by authlib: пропускаем ${systemId} — внутри authlib ${patchedVersion ?? '?'}, нужен ${target.version}`,
      )
      return false
    }

    await injectElyClasses(target.jarPath, path.join(extracted, patchedName))
    const patchedStat = await fs.stat(target.jarPath)
    const marker: PatchMarker = {
      systemId,
      authlibVersion: target.version,
      patchedAt: Date.now(),
      size: patchedStat.size,
    }
    await fs.writeFile(`${target.jarPath}${MARKER_SUFFIX}`, JSON.stringify(marker), 'utf8')
    logger.info(
      `Ely.by authlib ${target.version} пропатчен для Minecraft ${mcVersion} (${systemId})`,
    )
    return true
  } catch (error) {
    if (isLaunchCancelled(error)) throw error
    logger.warn(`Не удалось применить патч Ely.by ${systemId}`, error)
    return false
  } finally {
    await fs.rm(archive, { force: true }).catch(() => undefined)
    await fs.rm(extracted, { recursive: true, force: true }).catch(() => undefined)
  }
}

/**
 * Список кандидатов в порядке приоритета. Первым идёт точное совпадение по
 * версии authlib, затем версия Minecraft, затем официальный список со страницы
 * загрузок. Благодаря этому патч работает и на новых версиях, которых ещё нет
 * в зашитом списке.
 */
async function elySystemCandidates(authlibVersion: string, mcVersion: string): Promise<string[]> {
  const ordered: string[] = []
  const add = (id: string | null | undefined): void => {
    const value = id?.trim()
    if (value && !ordered.includes(value)) ordered.push(value)
  }

  add(AUTHLIB_SYSTEM_IDS[authlibVersion])
  add(elySystemId(mcVersion))

  const discovered = await discoverSystemIds()
  for (const id of discovered) add(id)

  // Последний резерв — все известные authlib-патчи, от новых к старым.
  for (const id of Object.values(AUTHLIB_SYSTEM_IDS)) add(id)

  // Отсекаем патчи, про которые точно известно, что внутри другая версия.
  // Неизвестные оставляем: официальный патч мог обновиться.
  return ordered.filter((id) => {
    const known = SYSTEM_AUTHLIB_VERSIONS[id]
    return !known || known === authlibVersion
  })
}

/** Читает актуальный список патчей со страницы https://ely.by/load. */
async function discoverSystemIds(): Promise<string[]> {
  if (discoveredSystemIds) return discoveredSystemIds

  try {
    const response = await fetch(ELY_LOAD_URL, {
      signal: AbortSignal.timeout(15_000),
      headers: { Accept: 'text/html', 'User-Agent': 'EliteLauncher' },
    })
    if (!response.ok) return []

    const html = await response.text()
    const match = /skinSystemVersions\s*=\s*(\[[\s\S]*?\]);/.exec(html)
    if (!match?.[1]) return []

    const parsed = JSON.parse(match[1]) as Array<{ id?: unknown }>
    discoveredSystemIds = parsed
      .map((item) => (typeof item.id === 'string' ? item.id : ''))
      .filter((id) => id.endsWith('-authlib'))
    return discoveredSystemIds
  } catch (error) {
    logger.warn('Не удалось получить список патчей Ely.by', error)
    return []
  }
}

/**
 * Собирает новый jar: файлы оригинала, кроме переопределённых патчем,
 * плюс все классы из официального authlib.jar Ely.by. META-INF оригинала
 * сохраняется целиком (в нём лежит Log4j2Plugins.dat).
 *
 * adm-zip не умеет перезаписывать уже открытый архив, поэтому результат
 * пишется во временный файл и затем атомарно заменяет оригинал.
 */
async function injectElyClasses(originalPath: string, patchedPath: string): Promise<void> {
  const original = new AdmZip(originalPath)
  const patched = new AdmZip(patchedPath)

  const patchedEntries = new Map<string, Buffer>()
  for (const entry of patched.getEntries()) {
    const name = normalizeEntryName(entry.entryName)
    if (!name || name.endsWith('/')) continue
    if (name.startsWith('META-INF/')) continue
    patchedEntries.set(name, entry.getData())
  }
  if (patchedEntries.size === 0) {
    throw new Error('Патч Ely.by не содержит классов authlib')
  }

  const result = new AdmZip()
  for (const entry of original.getEntries()) {
    const name = normalizeEntryName(entry.entryName)
    if (!name || name.endsWith('/')) continue
    if (patchedEntries.has(name)) continue
    result.addFile(name, entry.getData())
  }
  for (const [name, data] of patchedEntries) result.addFile(name, data)

  if (!patchedEntries.has(ELY_PROFILE_CLASS)) {
    throw new Error('В патче Ely.by отсутствует ElyProfileService')
  }

  const tempPath = uniquePatchTemp(originalPath)
  try {
    await fs.writeFile(tempPath, result.toBuffer())
    await replaceFileAtomic(tempPath, originalPath)
  } finally {
    await fs.rm(tempPath, { force: true }).catch(() => undefined)
  }
}

function uniquePatchTemp(originalPath: string): string {
  return `${originalPath}.${process.pid}.${Date.now().toString(36)}.${Math.random()
    .toString(36)
    .slice(2, 8)}.ely-patch.tmp`
}

function normalizeEntryName(name: string): string {
  return name.replaceAll('\\', '/')
}

/**
 * Заменяет/добавляет классы в authlib.jar. Остальные записи, включая
 * META-INF, копируются без изменений.
 */
async function injectClassFiles(
  originalPath: string,
  classFiles: Map<string, Buffer>,
): Promise<void> {
  const original = new AdmZip(originalPath)
  const result = new AdmZip()

  for (const entry of original.getEntries()) {
    const name = normalizeEntryName(entry.entryName)
    if (!name || name.endsWith('/')) continue
    if (classFiles.has(name)) continue
    result.addFile(name, entry.getData())
  }
  for (const [name, data] of classFiles) result.addFile(name, data)

  const tempPath = uniquePatchTemp(originalPath)
  try {
    await fs.writeFile(tempPath, result.toBuffer())
    await replaceFileAtomic(tempPath, originalPath)
  } finally {
    await fs.rm(tempPath, { force: true }).catch(() => undefined)
  }
}

/**
 * Версия Minecraft → идентификатор официального патча Ely.by.
 * Список взят со страницы https://ely.by/load.
 */
export function elySystemId(mcVersion: string): string | null {
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(mcVersion)
  if (!match) return null
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3] ?? 0)
  if (major !== 1) return null

  const atLeast = (minMinor: number, minPatch: number): boolean =>
    minor > minMinor || (minor === minMinor && patch >= minPatch)

  if (atLeast(21, 2)) return '1.21.2-authlib'
  if (atLeast(20, 5)) return '1.20.5-1.21-authlib'
  if (atLeast(20, 3)) return '1.20.3-authlib'
  if (atLeast(20, 2)) return '1.20.2-authlib'
  if (atLeast(20, 0)) return '1.20-authlib'
  if (atLeast(19, 4)) return '1.19.4-authlib'
  if (atLeast(19, 3)) return '1.19.3-authlib'
  if (atLeast(19, 2)) return '1.19.2-authlib'
  if (atLeast(19, 1)) return '1.19.1-authlib'
  if (atLeast(19, 0)) return '1.19-authlib'
  if (atLeast(18, 2)) return '1.18.2-authlib'
  if (atLeast(18, 0)) return '1.18-authlib'
  if (atLeast(17, 0)) return '1.17-authlib'
  if (atLeast(16, 4)) return '1.16.4-authlib'
  if (atLeast(16, 0)) return '1.16-authlib'
  if (atLeast(12, 0)) return '1.12-1.15-authlib'
  if (atLeast(11, 0)) return '1.11-authlib'
  if (atLeast(9, 0)) return '1.9-1.10-authlib'
  if (atLeast(7, 10)) return '1.7.10-1.8-authlib'
  if (atLeast(7, 9)) return '1.7.9-authlib'
  if (atLeast(7, 8)) return '1.7.8-authlib'
  return null
}
