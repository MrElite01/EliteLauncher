import fs from 'node:fs/promises'
import path from 'node:path'
import type { LibraryInfo, VersionJson } from './installer'
import { isZipArchive } from './archive'
import { downloadFile } from './download'
import type { DownloadControl } from './downloadControl'
import { readZipEntryBytes, readZipEntryText } from '../instances/modMetadata'
import { resolveOptiFineJar } from '../resources/optifine'

/**
 * OptiFine для ванильных сборок ставится отдельным профилем версии, как это
 * делает официальный установщик: профиль наследует ванильную версию, а
 * launchwrapper подключает optifine.OptiFineTweaker.
 */
export interface OptiFineProfile {
  id: string
  /** Например, 1.12.2_HD_U_G5 или 1.8.0_HD_U_I7. */
  edition: string
  /** Имя скачанного файла OptiFine_1.12.2_HD_U_G5.jar. */
  fileName: string
  /** Путь к jar внутри libraries. */
  libraryPath: string
}

export interface OptiFineInstallOptions {
  control?: DownloadControl
  onProgress?: (received: number, total: number) => void
}

/** Ошибка с текстом, который можно показать пользователю. */
export class OptiFineInstallError extends Error {
  constructor(
    message: string,
    readonly userMessage: string,
  ) {
    super(message)
    this.name = 'OptiFineInstallError'
  }
}

/** Профиль создан OptiFine, а не другим загрузчиком. */
export function isOptiFineVersion(version: Pick<VersionJson, 'libraries'>): boolean {
  return (version.libraries ?? []).some((library) =>
    /^optifine:OptiFine:/i.test(library.name ?? ''),
  )
}

/** Версия OptiFine из библиотек профиля (1.12.2_HD_U_G5). */
export function optiFineEdition(version: Pick<VersionJson, 'libraries'>): string | null {
  for (const library of version.libraries ?? []) {
    const match = /^optifine:OptiFine:(.+)$/i.exec(library.name ?? '')
    if (match?.[1]?.trim()) return match[1].trim()
  }
  return null
}

/**
 * Скачивает OptiFine с официального сайта и создаёт профиль версии.
 * Повторный вызов безопасен: уже скачанные файлы не перекачиваются.
 */
export async function installOptiFineProfile(
  minecraftDirectory: string,
  mcVersion: string,
  options: OptiFineInstallOptions = {},
): Promise<OptiFineProfile> {
  const jar = await resolveOptiFineJar(mcVersion, 'vanilla')
  if (!jar) {
    throw new OptiFineInstallError(
      `OptiFine ${mcVersion} not found`,
      `Для Minecraft ${mcVersion} OptiFine не найден.`,
    )
  }

  // Версия в имени файла может отличаться от mcVersion: для Minecraft 1.8
  // OptiFine выпускает сборки OptiFine_1.8.0_.... Берём версию из самого имени.
  const parsed = /^OptiFine_([0-9][0-9A-Za-z.]*)_(.+)\.jar$/i.exec(jar.fileName)
  const fileVersion = parsed?.[1] ?? ''
  const edition = parsed?.[2] ?? ''
  if (!fileVersion || !edition) {
    throw new OptiFineInstallError(
      `unexpected OptiFine file ${jar.fileName}`,
      'OptiFine вернул неожиданный файл. Попробуйте ещё раз.',
    )
  }
  const optifineVersion = `${fileVersion}_${edition}`

  const librariesDirectory = path.join(minecraftDirectory, 'libraries')
  const libraryRelative = `optifine/OptiFine/${optifineVersion}/OptiFine-${optifineVersion}.jar`
  const libraryPath = path.join(librariesDirectory, libraryRelative)
  await fs.mkdir(path.dirname(libraryPath), { recursive: true })

  if (!(await isZipArchive(libraryPath))) {
    await downloadFile([jar.url], libraryPath, {
      headers: { Referer: jar.referer },
      control: options.control,
      onProgress: options.onProgress,
    })
    if (!(await isZipArchive(libraryPath))) {
      await fs.rm(libraryPath, { force: true })
      throw new OptiFineInstallError(
        `invalid OptiFine jar ${jar.fileName}`,
        'OptiFine вернул повреждённый файл. Попробуйте ещё раз.',
      )
    }
  }

  // В старых сборках OptiFine (1.7.10, 1.8, 1.10) нет launchwrapper-of.
  // Для них добавляем обычный launchwrapper от Mojang — его же использует Forge.
  const launchwrapperVersion = (await readZipEntryText(libraryPath, 'launchwrapper-of.txt'))?.trim()
  const hasBundledLaunchwrapper = Boolean(
    launchwrapperVersion && /^[0-9][0-9A-Za-z._-]*$/.test(launchwrapperVersion),
  )

  let launchwrapperLibrary: LibraryInfo
  if (hasBundledLaunchwrapper && launchwrapperVersion) {
    const launchwrapperRelative = `optifine/launchwrapper-of/${launchwrapperVersion}/launchwrapper-of-${launchwrapperVersion}.jar`
    const launchwrapperPath = path.join(librariesDirectory, launchwrapperRelative)
    if (!(await isZipArchive(launchwrapperPath))) {
      const data = await readZipEntryBytes(
        libraryPath,
        `launchwrapper-of-${launchwrapperVersion}.jar`,
        32 * 1024 * 1024,
      )
      if (!data) {
        throw new OptiFineInstallError(
          'launchwrapper jar not found',
          'Не удалось распаковать launchwrapper OptiFine.',
        )
      }
      await fs.mkdir(path.dirname(launchwrapperPath), { recursive: true })
      await fs.writeFile(launchwrapperPath, data)
    }
    launchwrapperLibrary = {
      name: `optifine:launchwrapper-of:${launchwrapperVersion}`,
      downloads: { artifact: { path: launchwrapperRelative, url: '' } },
    }
  } else {
    launchwrapperLibrary = {
      name: 'net.minecraft:launchwrapper:1.12',
      url: 'https://libraries.minecraft.net/',
    }
  }

  const id = `${mcVersion}-OptiFine_${edition}`
  const now = new Date().toISOString()
  const profile: VersionJson = {
    id,
    inheritsFrom: mcVersion,
    type: 'release',
    time: now,
    releaseTime: now,
    mainClass: 'net.minecraft.launchwrapper.Launch',
    libraries: [
      launchwrapperLibrary,
      {
        name: `optifine:OptiFine:${optifineVersion}`,
        downloads: { artifact: { path: libraryRelative, url: '' } },
      },
    ],
  }
  await writeProfile(minecraftDirectory, profile)

  return { id, edition: optifineVersion, fileName: jar.fileName, libraryPath }
}

/** Ищет установленный профиль OptiFine для указанной версии игры. */
export async function findOptiFineProfile(
  versionsDirectory: string,
  mcVersion: string,
): Promise<VersionJson | null> {
  const entries = await fs.readdir(versionsDirectory, { withFileTypes: true }).catch(() => [])
  const candidates: VersionJson[] = []

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const json = await readProfileJson(
      path.join(versionsDirectory, entry.name, `${entry.name}.json`),
    )
    if (!json || json.inheritsFrom !== mcVersion || !isOptiFineVersion(json)) continue
    candidates.push(json)
  }

  candidates.sort((left, right) => profileTime(right) - profileTime(left))
  return candidates[0] ?? null
}

/** Удаляет профиль OptiFine. Скачанные библиотеки остаются для переустановки. */
export async function removeOptiFineProfile(
  minecraftDirectory: string,
  mcVersion: string,
): Promise<boolean> {
  const versionsDirectory = path.join(minecraftDirectory, 'versions')
  const profile = await findOptiFineProfile(versionsDirectory, mcVersion)
  if (!profile) return false
  await fs.rm(path.join(versionsDirectory, profile.id), { recursive: true, force: true })
  return true
}

/** Профиль есть и оба его jar-файла на месте. */
export async function optiFineFilesReady(
  profile: Pick<VersionJson, 'libraries'>,
  librariesDirectory: string,
): Promise<boolean> {
  const libraries = (profile.libraries ?? []).filter((library) =>
    /^optifine:/i.test(library.name ?? ''),
  )
  if (libraries.length === 0) return false

  for (const library of libraries) {
    const relative = library.downloads?.artifact?.path
    if (!relative) return false
    const stat = await fs.stat(path.join(librariesDirectory, relative)).catch(() => null)
    if (!stat?.isFile() || stat.size === 0) return false
  }
  return true
}

/** OptiFine уже установлен отдельным профилем и готов к запуску. */
export async function hasInstalledOptiFine(
  minecraftDirectory: string,
  mcVersion: string,
): Promise<boolean> {
  const profile = await findOptiFineProfile(path.join(minecraftDirectory, 'versions'), mcVersion)
  if (!profile) return false
  return optiFineFilesReady(profile, path.join(minecraftDirectory, 'libraries'))
}

async function writeProfile(minecraftDirectory: string, profile: VersionJson): Promise<void> {
  const directory = path.join(minecraftDirectory, 'versions', profile.id)
  await fs.mkdir(directory, { recursive: true })
  const target = path.join(directory, `${profile.id}.json`)
  const temporary = `${target}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(temporary, `${JSON.stringify(profile, null, 2)}\n`, 'utf8')
  try {
    await fs.rename(temporary, target)
  } catch {
    // Windows не всегда заменяет занятый файл переименованием.
    await fs.copyFile(temporary, target)
    await fs.rm(temporary, { force: true }).catch(() => undefined)
  }
}

async function readProfileJson(target: string): Promise<VersionJson | null> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(target, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as VersionJson
  } catch {
    return null
  }
}

function profileTime(profile: VersionJson): number {
  const time = Date.parse(profile.time ?? profile.releaseTime ?? '')
  return Number.isFinite(time) ? time : 0
}
