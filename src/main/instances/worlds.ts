import { shell } from '../tauri/runtime'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type {
  ImportWorldsResult,
  InstanceWorld,
  WorldPathClassification,
} from '@shared/types/instance'
import { nbtNumber, nbtString, parseNbt, type NbtValue } from '../utils/nbt'
import { AppException } from '../utils/ipc'
import { extractZip } from '../minecraft/archive'
import { instancePath, readInstanceById } from './instanceScanner'
import { readZipEntries } from './modMetadata'

/** Папка .minecraft конкретной версии. */
export function minecraftDirectory(instanceId: string): string {
  return path.join(instancePath(instanceId), '.minecraft')
}

async function requireInstance(instanceId: string): Promise<void> {
  const instance = await readInstanceById(instanceId)
  if (!instance) throw new AppException('VALIDATION_FAILED', 'Версия не найдена.')
}

async function directorySize(directory: string): Promise<number> {
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => [])
  let total = 0
  for (const entry of entries) {
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      total += await directorySize(full)
    } else if (entry.isFile()) {
      const stat = await fs.stat(full).catch(() => null)
      total += stat?.size ?? 0
    }
  }
  return total
}

function readLevelData(buffer: Buffer): { name?: string; lastPlayed?: number } {
  try {
    const document = parseNbt(buffer)
    const data = document.root.Data
    if (!data || Array.isArray(data) || typeof data !== 'object') return {}
    const level = data as Record<string, NbtValue>
    return {
      name: nbtString(level.LevelName)?.trim() || undefined,
      lastPlayed: nbtNumber(level.LastPlayed) || undefined,
    }
  } catch {
    return {}
  }
}

/** Миры версии: папки в .minecraft/saves с названием из level.dat. */
export async function listWorlds(instanceId: string): Promise<InstanceWorld[]> {
  await requireInstance(instanceId)
  const saves = path.join(minecraftDirectory(instanceId), 'saves')
  const entries = await fs.readdir(saves, { withFileTypes: true }).catch(() => [])
  const worlds: InstanceWorld[] = []

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const folder = path.join(saves, entry.name)
    const levelDat = path.join(folder, 'level.dat')
    const levelStat = await fs.stat(levelDat).catch(() => null)
    let name = entry.name
    let lastPlayed: number | undefined
    let modified = levelStat?.mtimeMs ?? Date.now()

    if (levelStat) {
      const buffer = await fs.readFile(levelDat).catch(() => null)
      if (buffer) {
        const data = readLevelData(buffer)
        name = data.name ?? name
        lastPlayed = data.lastPlayed
      }
    } else {
      const folderStat = await fs.stat(folder).catch(() => null)
      if (folderStat) modified = folderStat.mtimeMs
    }

    worlds.push({
      folder: entry.name,
      name,
      lastPlayed,
      modified: Math.round(modified),
      sizeBytes: await directorySize(folder),
    })
  }

  return worlds.sort((a, b) => (b.lastPlayed ?? b.modified) - (a.lastPlayed ?? a.modified))
}

/** Удаляет папку мира. Имя папки приходит из renderer, поэтому проверяется. */
export async function removeWorld(
  instanceId: string,
  rawFolder: unknown,
): Promise<InstanceWorld[]> {
  const folder = typeof rawFolder === 'string' ? rawFolder.trim() : ''
  if (!folder || folder === '.' || folder === '..' || /[\\/]/.test(folder)) {
    throw new AppException('VALIDATION_FAILED', 'Некорректное имя мира.')
  }

  const saves = path.join(minecraftDirectory(instanceId), 'saves')
  const target = path.join(saves, folder)
  const resolved = path.resolve(target)
  if (!resolved.startsWith(path.resolve(saves) + path.sep)) {
    throw new AppException('VALIDATION_FAILED', 'Некорректное имя мира.')
  }

  await fs.rm(resolved, { recursive: true, force: true })
  return listWorlds(instanceId)
}

/** Открывает папку миров в проводнике. */
export async function openWorldsFolder(instanceId: string): Promise<void> {
  const saves = path.join(minecraftDirectory(instanceId), 'saves')
  await fs.mkdir(saves, { recursive: true })
  const error = await shell.openPath(saves)
  if (error) throw new AppException('INSTANCES_FAILED', 'Не удалось открыть папку миров.')
}

const INVALID_FOLDER_CHARS = /[\\/:*?"<>|]/g
const BUILD_FOLDERS = new Set(['mods', 'config', 'shaderpacks', 'resourcepacks', 'scripts'])

function requireWorldPaths(rawPaths: unknown): string[] {
  if (!Array.isArray(rawPaths)) {
    throw new AppException('VALIDATION_FAILED', 'Не переданы файлы карты.')
  }
  return rawPaths
    .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
    .map((item) => item.trim())
    .slice(0, 200)
}

async function isFile(target: string): Promise<boolean> {
  const stat = await fs.stat(target).catch(() => null)
  return Boolean(stat?.isFile())
}

async function isWorldDirectory(directory: string): Promise<boolean> {
  return isFile(path.join(directory, 'level.dat'))
}

/** ZIP содержит мир, если level.dat лежит в корне или внутри одной папки. */
async function zipContainsWorld(filePath: string): Promise<boolean> {
  const entries = await readZipEntries(filePath).catch(() => [])
  for (const entry of entries) {
    const name = entry.name.replaceAll('\\', '/').replace(/^\.\/+/, '')
    const parts = name.split('/').filter(Boolean)
    const last = parts.at(-1)?.toLowerCase()
    if (last !== 'level.dat') continue
    if (parts.length === 1) return true
    const first = parts[0] ?? ''
    if (first.startsWith('.') || first.toLowerCase() === '__macosx') continue
    if (parts.length === 2) return true
  }
  return false
}

/** Папка сама является миром или содержит папки миров. */
async function directoryContainsWorld(directory: string): Promise<boolean> {
  // То же правило поиска корней, что и при импорте: классификация и импорт
  // не должны расходиться в том, что считать миром.
  return (await findWorldRoots(directory, 'World')).length > 0
}

/** Разделяет перетащенные пути на карты (папки/ZIP с level.dat) и остальное. */
export async function classifyWorldPaths(rawPaths: unknown): Promise<WorldPathClassification> {
  const paths = requireWorldPaths(rawPaths)
  const worlds: string[] = []
  const others: string[] = []

  for (const target of paths) {
    const stat = await fs.stat(target).catch(() => null)
    if (!stat) {
      others.push(target)
      continue
    }
    if (stat.isDirectory()) {
      if (await directoryContainsWorld(target)) worlds.push(target)
      else others.push(target)
      continue
    }
    if (stat.isFile()) {
      const lower = target.toLowerCase()
      if (lower.endsWith('.zip') && (await zipContainsWorld(target))) {
        worlds.push(target)
      } else {
        others.push(target)
      }
      continue
    }
    others.push(target)
  }

  return { worlds, others }
}

function sanitizeWorldFolderName(raw: string): string {
  const cleaned = Array.from(raw.replace(INVALID_FOLDER_CHARS, '_'))
    .filter((char) => char.charCodeAt(0) >= 0x20)
    .join('')
    .trim()
    .replace(/\.+$/g, '')
  return (cleaned || 'World').slice(0, 64)
}

interface WorldRoot {
  source: string
  name: string
}

/** Находит корни миров в папке: саму папку или её непосредственные подпапки. */
async function findWorldRoots(directory: string, fallbackName: string): Promise<WorldRoot[]> {
  if (await isWorldDirectory(directory)) {
    return [{ source: directory, name: sanitizeWorldFolderName(fallbackName) }]
  }

  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => [])
  // Папку сборки/модпака не считаем контейнером миров (как и при проверке
  // перетаскивания): иначе импорт принял бы случайный level.dat внутри неё.
  if (
    entries.some(
      (entry) =>
        (entry.isFile() && /\.(jar|zip)$/i.test(entry.name)) ||
        (entry.isDirectory() && BUILD_FOLDERS.has(entry.name.toLowerCase())),
    )
  ) {
    return []
  }
  const roots: WorldRoot[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (entry.name === '__MACOSX' || entry.name.startsWith('.')) continue
    const child = path.join(directory, entry.name)
    if (await isWorldDirectory(child)) {
      roots.push({ source: child, name: sanitizeWorldFolderName(entry.name) })
    }
  }
  return roots
}

async function uniqueWorldTarget(savesDirectory: string, desiredName: string): Promise<string> {
  const base = sanitizeWorldFolderName(desiredName)
  let candidate = base
  let index = 2
  for (;;) {
    const target = path.join(savesDirectory, candidate)
    try {
      await fs.stat(target)
    } catch {
      return target
    }
    candidate = `${base} (${index})`
    index += 1
  }
}

async function copyWorldInto(
  source: string,
  savesDirectory: string,
  desiredName: string,
  importedFolders: string[],
): Promise<void> {
  const target = await uniqueWorldTarget(savesDirectory, desiredName)
  try {
    // force:false/errorOnExist:true — не перезаписываем чужой мир, если имя
    // успели занять параллельно.
    await fs.cp(source, target, { recursive: true, force: false, errorOnExist: true })
  } catch (error) {
    // Неудачное копирование не должно оставлять половину мира в saves.
    await fs.rm(target, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
  importedFolders.push(path.basename(target))
}

type FailedWorld = NonNullable<ImportWorldsResult['failed']>[number]

function describeWorldError(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error)
}

async function importZipWorld(
  archivePath: string,
  savesDirectory: string,
  importedFolders: string[],
  failed: FailedWorld[],
): Promise<void> {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'elite-world-'))
  try {
    try {
      await extractZip(archivePath, temp)
    } catch (error) {
      throw new AppException(
        'VALIDATION_FAILED',
        `Не удалось распаковать архив «${path.basename(archivePath)}»: ${describeWorldError(error)}`,
      )
    }
    const fallbackName = path.basename(archivePath, path.extname(archivePath))
    const roots = await findWorldRoots(temp, fallbackName)
    if (roots.length === 0) {
      throw new AppException(
        'VALIDATION_FAILED',
        `В архиве «${path.basename(archivePath)}» не найден мир Minecraft (level.dat).`,
      )
    }
    for (const root of roots) {
      try {
        await copyWorldInto(root.source, savesDirectory, root.name, importedFolders)
      } catch (error) {
        failed.push({
          path: archivePath,
          reason: `Не удалось импортировать мир «${root.name}» из «${path.basename(archivePath)}»: ${describeWorldError(error)}`,
        })
      }
    }
  } finally {
    await fs.rm(temp, { recursive: true, force: true }).catch(() => undefined)
  }
}

/**
 * Добавляет карты в .minecraft/saves: поддерживаются папки миров,
 * папки с несколькими мирами и ZIP-архивы с level.dat.
 */
export async function importWorlds(
  instanceId: string,
  rawPaths: unknown,
): Promise<ImportWorldsResult> {
  await requireInstance(instanceId)
  const paths = requireWorldPaths(rawPaths)
  if (paths.length === 0) {
    throw new AppException('VALIDATION_FAILED', 'Не выбраны файлы или папки с картой.')
  }

  const savesDirectory = path.join(minecraftDirectory(instanceId), 'saves')
  await fs.mkdir(savesDirectory, { recursive: true })
  const importedFolders: string[] = []
  const failed: FailedWorld[] = []

  for (const target of paths) {
    const stat = await fs.stat(target).catch(() => null)
    if (!stat) {
      failed.push({ path: target, reason: `Путь не найден: ${path.basename(target)}` })
      continue
    }

    try {
      if (stat.isDirectory()) {
        const fallbackName = path.basename(target)
        const roots = await findWorldRoots(target, fallbackName)
        if (roots.length === 0) {
          failed.push({
            path: target,
            reason: `В папке «${path.basename(target)}» не найден мир (level.dat).`,
          })
          continue
        }
        for (const root of roots) {
          try {
            await copyWorldInto(root.source, savesDirectory, root.name, importedFolders)
          } catch (error) {
            failed.push({
              path: target,
              reason: `Не удалось скопировать мир «${root.name}»: ${describeWorldError(error)}`,
            })
          }
        }
        continue
      }

      if (stat.isFile() && target.toLowerCase().endsWith('.zip')) {
        await importZipWorld(target, savesDirectory, importedFolders, failed)
        continue
      }

      failed.push({
        path: target,
        reason: `Файл «${path.basename(target)}» не является ZIP-архивом карты.`,
      })
    } catch (error) {
      failed.push({
        path: target,
        reason:
          error instanceof AppException
            ? error.message
            : `Не удалось добавить «${path.basename(target)}»: ${describeWorldError(error)}`,
      })
    }
  }

  if (importedFolders.length === 0) {
    throw new AppException(
      'VALIDATION_FAILED',
      failed[0]?.reason ?? 'Не удалось добавить карту: не найден файл level.dat.',
    )
  }

  const worlds = await listWorlds(instanceId)
  const importedSet = new Set(importedFolders)
  const imported = worlds
    .filter((world) => importedSet.has(world.folder))
    .map((world) => world.name)

  return { imported, worlds, ...(failed.length > 0 ? { failed } : {}) }
}
