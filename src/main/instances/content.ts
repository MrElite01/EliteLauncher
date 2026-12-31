import fs from 'node:fs/promises'
import path from 'node:path'
import { shell } from '../tauri/runtime'
import type {
  ContentKind,
  Instance,
  InstanceBuild,
  InstanceContentFile,
  InstanceContentListing,
} from '@shared/types/instance'
import { instancePath, readInstanceById } from './instanceScanner'
import { forgetBuildFile, listInstanceBuilds } from './builds'
import { mergeModIssues } from './modIssues'
import { readContentIconDataUrl } from './modMetadata'
import { resolveRemoteIcons, type RemoteIconFile } from './remoteIcons'
import { removeOptiFineProfile } from '../minecraft/optifine'
import { AppException } from '../utils/ipc'
import { logger } from '../utils/logger'

const FOLDERS: Record<ContentKind, string> = {
  mod: 'mods',
  shader: 'shaderpacks',
  resourcepack: 'resourcepacks',
}

interface MissingIcon extends RemoteIconFile {
  file: InstanceContentFile
}

/** Список установленных модов, шейдеров и ресурспаков с размерами. */
export async function listInstanceContent(rawInstanceId: unknown): Promise<InstanceContentListing> {
  const instanceId = requireId(rawInstanceId)
  const instance = await readInstanceById(instanceId)
  if (!instance) throw new AppException('INSTANCES_FAILED', 'Версия не найдена.')

  const minecraftDirectory = path.join(instancePath(instanceId), '.minecraft')
  const missing: MissingIcon[] = []
  const builds = await listInstanceBuilds(instanceId).catch(() => [])
  const buildFiles = collectBuildFiles(builds)
  const [mod, shader, resourcepack] = await Promise.all([
    readFolder(path.join(minecraftDirectory, FOLDERS.mod), 'mod', missing),
    readFolder(path.join(minecraftDirectory, FOLDERS.shader), 'shader', missing),
    readFolder(path.join(minecraftDirectory, FOLDERS.resourcepack), 'resourcepack', missing),
  ])

  if (missing.length > 0) {
    const icons = await resolveRemoteIcons(missing)
    for (const item of missing) {
      const icon = icons.get(item.path)
      if (icon) item.file.icon = icon
    }
  }

  // На ванили OptiFine живёт отдельным профилем, а не в mods. Показываем его
  // в списке модов, чтобы установленный OptiFine был виден пользователю.
  const modFiles = attachBuilds(mod, FOLDERS.mod, buildFiles)
  const optifine = await vanillaOptiFineFile(instance, minecraftDirectory)
  if (
    optifine &&
    !modFiles.some((file) => file.name.toLowerCase() === optifine.name.toLowerCase())
  ) {
    modFiles.push(optifine)
  }
  sortModFiles(modFiles)

  return {
    mod: modFiles,
    shader: attachBuilds(shader, FOLDERS.shader, buildFiles),
    resourcepack: attachBuilds(resourcepack, FOLDERS.resourcepack, buildFiles),
  }
}

/** Удаляет конкретный файл ресурса, не позволяя выйти за пределы папки версии. */
export async function removeInstanceContent(
  rawInstanceId: unknown,
  rawKind: unknown,
  rawFileName: unknown,
): Promise<InstanceContentListing> {
  const instanceId = requireId(rawInstanceId)
  const kind = requireKind(rawKind)
  const fileName = requireFileName(rawFileName)
  const instance = await readInstanceById(instanceId)
  if (!instance) throw new AppException('INSTANCES_FAILED', 'Версия не найдена.')

  // OptiFine на ванили — это профиль версии, а не файл в mods.
  const optifineName = kind === 'mod' ? vanillaOptiFineFileName(instance) : null
  if (optifineName && fileName.toLowerCase() === optifineName.toLowerCase()) {
    const minecraftDirectory = path.join(instancePath(instanceId), '.minecraft')
    const removed = await removeOptiFineProfile(minecraftDirectory, instance.mcVersion)
    if (!removed) throw new AppException('INSTANCES_FAILED', 'OptiFine уже удалён.')
    return listInstanceContent(instanceId)
  }

  const directory = path.join(instancePath(instanceId), '.minecraft', FOLDERS[kind])
  const target = path.join(directory, fileName)
  if (path.dirname(target) !== directory) {
    throw new AppException('VALIDATION_FAILED', 'Некорректное имя файла.')
  }

  const stat = await fs.stat(target).catch(() => null)
  if (!stat?.isFile()) {
    throw new AppException('INSTANCES_FAILED', 'Файл уже удалён.')
  }

  await fs.rm(target, { force: true })
  if (kind === 'mod') {
    await mergeModIssues(instancePath(instanceId), [], [fileName]).catch(() => undefined)
  }
  // Файл мог входить в сборку: убираем его из списка, чтобы счётчики
  // в панели «Сборки» оставались актуальными.
  await forgetBuildFile(instanceId, `${FOLDERS[kind]}/${fileName}`).catch((error: unknown) => {
    logger.warn('Не удалось убрать удалённый файл из builds.json', error)
  })
  return listInstanceContent(instanceId)
}

/** Открывает в Проводнике папку ресурсов выбранного типа (mods/shaderpacks/resourcepacks). */
export async function openInstanceContentFolder(
  rawInstanceId: unknown,
  rawKind: unknown,
): Promise<void> {
  const instanceId = requireId(rawInstanceId)
  const kind = requireKind(rawKind)
  const instance = await readInstanceById(instanceId)
  if (!instance) throw new AppException('INSTANCES_FAILED', 'Версия не найдена.')

  const directory = path.join(instancePath(instanceId), '.minecraft', FOLDERS[kind])
  await fs.mkdir(directory, { recursive: true })
  const error = await shell.openPath(directory)
  if (error) {
    throw new AppException('SHELL_FAILED', 'Не удалось открыть папку ресурсов.', error)
  }
}

interface BuildFileRef {
  id: string
  name: string
}

/** Карта «путь файла → сборка». Живые файлы принадлежат включённой сборке. */
function collectBuildFiles(builds: InstanceBuild[]): Map<string, BuildFileRef> {
  const result = new Map<string, BuildFileRef>()
  for (const build of builds) {
    if (build.enabled) continue
    for (const file of build.files) {
      const key = buildFileKey(file.path)
      if (!result.has(key)) result.set(key, { id: build.id, name: build.name })
    }
  }
  for (const build of builds) {
    if (!build.enabled) continue
    for (const file of build.files) {
      result.set(buildFileKey(file.path), { id: build.id, name: build.name })
    }
  }
  return result
}

function attachBuilds(
  files: InstanceContentFile[],
  folder: string,
  buildFiles: Map<string, BuildFileRef>,
): InstanceContentFile[] {
  for (const file of files) {
    const build = buildFiles.get(buildFileKey(`${folder}/${file.name}`))
    if (!build) continue
    file.buildId = build.id
    file.buildName = build.name
  }
  return files
}

function buildFileKey(value: string): string {
  return value.replaceAll('\\', '/').toLowerCase()
}

/** Имя установленного на ванили OptiFine — как у скачанного jar-файла. */
function vanillaOptiFineFileName(instance: Instance): string | null {
  if (instance.loader !== 'vanilla' || !instance.optifineVersion) return null
  if (!/^[0-9][0-9A-Za-z._-]*$/.test(instance.optifineVersion)) return null
  return `OptiFine_${instance.optifineVersion}.jar`
}

/** Показывает профиль OptiFine в списке модов ванильной сборки. */
async function vanillaOptiFineFile(
  instance: Instance,
  minecraftDirectory: string,
): Promise<InstanceContentFile | null> {
  const edition = instance.optifineVersion
  const name = vanillaOptiFineFileName(instance)
  if (!name || !edition) return null

  const libraryPath = path.join(
    minecraftDirectory,
    'libraries',
    'optifine',
    'OptiFine',
    edition,
    `OptiFine-${edition}.jar`,
  )
  const stat = await fs.stat(libraryPath).catch(() => null)
  return { name, size: stat?.isFile() ? stat.size : 0 }
}

/** OptiFine всегда первым в списке модов, остальные — по алфавиту. */
function sortModFiles(files: InstanceContentFile[]): void {
  files.sort((left, right) => {
    const leftOptifine = /^optifine/i.test(left.name) ? 0 : 1
    const rightOptifine = /^optifine/i.test(right.name) ? 0 : 1
    return leftOptifine - rightOptifine || left.name.localeCompare(right.name)
  })
}

async function readFolder(
  directory: string,
  kind: ContentKind,
  missing: MissingIcon[],
): Promise<InstanceContentFile[]> {
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => [])
  const files: Array<{ name: string; size: number; mtimeMs: number; fullPath: string }> = []

  for (const entry of entries) {
    if (!entry.isFile()) continue
    if (!/\.(jar|zip)$/i.test(entry.name)) continue
    const fullPath = path.join(directory, entry.name)
    const stat = await fs.stat(fullPath).catch(() => null)
    if (!stat?.isFile()) continue
    files.push({ name: entry.name, size: stat.size, mtimeMs: stat.mtimeMs, fullPath })
  }

  // Иконки читаются из архивов параллельно, но без лавины открытых файлов.
  const result: InstanceContentFile[] = new Array(files.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(6, files.length) }, async () => {
    while (true) {
      const index = cursor
      cursor += 1
      const file = files[index]
      if (!file) return
      const icon = await readContentIconDataUrl(file.fullPath, kind).catch(() => null)
      const contentFile: InstanceContentFile = {
        name: file.name,
        size: file.size,
        ...(icon ? { icon } : {}),
      }
      result[index] = contentFile
      // Локальной иконки нет — попробуем найти проект на Modrinth по хэшу.
      if (!icon) {
        missing.push({
          path: file.fullPath,
          size: file.size,
          mtimeMs: file.mtimeMs,
          file: contentFile,
        })
      }
    }
  })
  await Promise.all(workers)

  return result.sort((a, b) => a.name.localeCompare(b.name))
}

function requireId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppException('VALIDATION_FAILED', 'Некорректный идентификатор версии.')
  }
  return value.trim()
}

function requireKind(value: unknown): ContentKind {
  if (value === 'mod' || value === 'shader' || value === 'resourcepack') return value
  throw new AppException('VALIDATION_FAILED', 'Неизвестный тип ресурса.')
}

function requireFileName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppException('VALIDATION_FAILED', 'Некорректное имя файла.')
  }
  const name = value.trim()
  if (path.basename(name) !== name) {
    throw new AppException('VALIDATION_FAILED', 'Некорректное имя файла.')
  }
  return name
}
