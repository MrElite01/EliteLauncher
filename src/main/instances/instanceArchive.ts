import { app, dialog } from '../tauri/runtime'
import archiver from 'archiver'
import { createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Instance } from '@shared/types/instance'
import { INSTANCE_NAME_MAX_LENGTH } from '@shared/constants'
import { AppException } from '../utils/ipc'
import { extractZip } from '../minecraft/archive'
import { instancePath, listInstances, readInstanceById } from './instanceScanner'
import {
  isWindowsReservedName,
  moveDirectoryWithFallback,
  moveFileWithFallback,
  uniqueTempPath,
} from './fsSafe'

const CFG_FILE = 'instance.cfg'
const MC_DIR = '.minecraft'

/** Открывает системный диалог выбора ZIP-архива сборки. */
export async function pickInstanceArchive(): Promise<string | null> {
  const result = await dialog.showOpenDialog({
    title: 'Импорт сборки',
    properties: ['openFile'],
    filters: [{ name: 'ZIP-архив', extensions: ['zip'] }],
  })
  return result.canceled ? null : (result.filePaths[0] ?? null)
}

/**
 * Распаковывает архив в новую папку instances/<id>.
 *
 * Поддерживаются архивы, созданные кнопкой «Экспорт» (внутри есть
 * instance.cfg), а также zip, где лежит только папка .minecraft или её
 * содержимое (mods, config и т.п.).
 */
export async function importInstanceArchive(rawPath: unknown): Promise<Instance> {
  const archivePath = typeof rawPath === 'string' ? rawPath.trim() : ''
  if (!archivePath) {
    throw new AppException('VALIDATION_FAILED', 'Не выбран архив для импорта.')
  }
  if (path.extname(archivePath).toLowerCase() !== '.zip') {
    throw new AppException('VALIDATION_FAILED', 'Для импорта нужен .zip архив.')
  }
  const stat = await fs.stat(archivePath).catch(() => null)
  if (!stat?.isFile()) {
    throw new AppException('VALIDATION_FAILED', 'Архив не найден.')
  }

  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'elite-instance-import-'))
  let staging: string | null = null
  try {
    await extractZip(archivePath, temp)

    const root = await locateInstanceRoot(temp)
    const rootName = path.basename(archivePath, path.extname(archivePath))

    const existing = await listInstances()
    const id = `${slugify(rootName)}-${randomSuffix()}`
    const target = instancePath(id)
    const parent = path.dirname(target)
    await fs.mkdir(parent, { recursive: true })
    // Собираем импорт в скрытую папку рядом с целевой (listInstances скрытые
    // папки игнорирует) и переименовываем в конце: при ошибке в instances/
    // не остаётся полуимпортированной версии.
    staging = await fs.mkdtemp(path.join(parent, '.import-'))
    const work = staging

    const sourceIsInstance = await exists(path.join(root, CFG_FILE))
    const sourceMinecraft = path.join(root, MC_DIR)

    if (sourceIsInstance) {
      // Копируем всё содержимое корня инстанса, включая instance.cfg,
      // logs и .minecraft.
      await fs.cp(root, work, { recursive: true, force: true })
    } else if (await exists(sourceMinecraft)) {
      await fs.cp(sourceMinecraft, path.join(work, MC_DIR), {
        recursive: true,
        force: true,
      })
    } else {
      // Архив с содержимым .minecraft (mods/config/resourcepacks и т.п.).
      await fs.cp(root, path.join(work, MC_DIR), { recursive: true, force: true })
    }

    const order = existing.reduce((max, item) => Math.max(max, item.order), -1) + 1
    const name = await readInstanceName(root, rootName)
    const mcVersion = await readInstanceVersion(root)

    const cfgPath = path.join(work, CFG_FILE)
    if (sourceIsInstance) {
      const sourceCfg = await readCfg(cfgPath)
      const ensure: Record<string, string> = {}
      if (!sourceCfg.name?.trim()) ensure.name = name
      if (!sourceCfg.mcVersion?.trim() && mcVersion !== 'unknown') ensure.mcVersion = mcVersion
      await patchCfg(cfgPath, {
        ...ensure,
        order: String(order),
        installedAt: String(Date.now()),
        imported: 'true',
      })
    } else {
      await fs.writeFile(
        cfgPath,
        [
          `name=${encodeValue(name)}`,
          `mcVersion=${encodeValue(mcVersion)}`,
          'loader=vanilla',
          'loaderVersion=',
          `order=${order}`,
          `installedAt=${Date.now()}`,
          'imported=true',
          '',
        ].join('\n'),
        'utf8',
      )
    }

    await moveDirectoryWithFallback(work, target)
    staging = null

    const imported = await readInstanceById(id)
    if (!imported) {
      throw new AppException('INSTANCES_FAILED', 'Не удалось прочитать импортированную сборку.')
    }
    return imported
  } finally {
    if (staging) await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined)
    await fs.rm(temp, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** Открывает диалог сохранения и упаковывает всю папку инстанса в ZIP. */
export async function exportInstanceArchive(
  rawId: unknown,
  onProgress?: (processed: number, total: number, done?: boolean) => void,
): Promise<string | null> {
  const id = typeof rawId === 'string' ? rawId.trim() : ''
  const instance = id ? await readInstanceById(id) : null
  if (!instance) {
    throw new AppException('INSTANCES_FAILED', 'Версия не найдена.')
  }

  const source = instancePath(instance.id)
  const stat = await fs.stat(source).catch(() => null)
  if (!stat?.isDirectory()) {
    throw new AppException('INSTANCES_FAILED', 'Папка версии не найдена.')
  }

  const result = await dialog.showSaveDialog({
    title: 'Экспорт сборки',
    defaultPath: path.join(app.getPath('downloads'), `${safeFileName(instance.name)}.zip`),
    filters: [{ name: 'ZIP-архив', extensions: ['zip'] }],
  })
  if (result.canceled || !result.filePath) return null

  const destination = result.filePath.toLowerCase().endsWith('.zip')
    ? result.filePath
    : `${result.filePath}.zip`

  // Архив нельзя сохранять внутрь самой папки версии: иначе он попадёт
  // в собственный список файлов и архивация уйдёт в бесконечный рост.
  const relativeDest = path.relative(source, destination)
  if (
    relativeDest === '' ||
    (!relativeDest.startsWith(`..${path.sep}`) &&
      relativeDest !== '..' &&
      !path.isAbsolute(relativeDest))
  ) {
    throw new AppException(
      'VALIDATION_FAILED',
      'Нельзя сохранить архив внутрь папки экспортируемой версии. Выберите другое место.',
    )
  }

  // Считаем файлы и папки заранее, чтобы прогресс-бар рос равномерно:
  // archiver учитывает в entries.processed и файлы, и каталоги.
  const totalFiles = Math.max(1, await countFiles(source))
  // Пишем во временный файл рядом и переименовываем только после успеха:
  // при ошибке существующий архив пользователя не будет удалён.
  const temporary = uniqueTempPath(destination)

  // Потоковая архивация через archiver: чтение и сжатие идут асинхронно,
  // поэтому main-процесс и окно лаунчера не зависают на больших сборках.
  try {
    await new Promise<void>((resolve, reject) => {
      const output = createWriteStream(temporary)
      const archive = archiver('zip', { zlib: { level: 6 } })
      let lastSent = 0
      let settled = false

      const fail = (error: Error): void => {
        if (settled) return
        settled = true
        archive.abort()
        output.destroy()
        void fs.rm(temporary, { force: true }).catch(() => undefined)
        reject(error)
      }

      output.on('close', () => {
        if (settled) return
        settled = true
        resolve()
      })
      output.on('error', fail)
      archive.on('warning', (error) => {
        if (error.code === 'ENOENT') return
        fail(error)
      })
      archive.on('error', fail)
      archive.on('progress', (data) => {
        const now = Date.now()
        const processed = Math.min(data.entries.processed, totalFiles)
        if (processed >= totalFiles || now - lastSent >= 120) {
          lastSent = now
          onProgress?.(processed, totalFiles)
        }
      })

      archive.pipe(output)
      archive.directory(source, false)
      void archive.finalize().catch(fail)
    })
    await moveFileWithFallback(temporary, destination)
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }

  onProgress?.(totalFiles, totalFiles, true)
  return destination
}

/** Асинхронно считает файлы и папки для прогресса архивации. */
async function countFiles(directory: string): Promise<number> {
  let count = 0
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      count += 1
      count += await countFiles(full)
    } else if (entry.isFile()) {
      count += 1
    }
  }
  return count
}

/**
 * Ищет папку инстанса внутри распакованного архива:
 * 1) каталог с instance.cfg;
 * 2) каталог, содержащий .minecraft;
 * 3) корень распаковки.
 */
async function locateInstanceRoot(temp: string): Promise<string> {
  const withCfg = await findDirectory(temp, (dir) => exists(path.join(dir, CFG_FILE)), 0)
  if (withCfg) return withCfg

  const withMinecraft = await findDirectory(temp, (dir) => exists(path.join(dir, MC_DIR)), 0)
  if (withMinecraft) return withMinecraft

  return temp
}

async function findDirectory(
  directory: string,
  predicate: (dir: string) => Promise<boolean>,
  depth: number,
): Promise<string | null> {
  if (await predicate(directory)) return directory
  if (depth >= 4) return null

  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const found = await findDirectory(path.join(directory, entry.name), predicate, depth + 1)
    if (found) return found
  }
  return null
}

async function readInstanceName(root: string, fallback: string): Promise<string> {
  const cfg = await readCfg(path.join(root, CFG_FILE))
  const name = cfg.name?.trim()
  return name && name.length <= INSTANCE_NAME_MAX_LENGTH
    ? name
    : fallback.slice(0, INSTANCE_NAME_MAX_LENGTH)
}

async function readInstanceVersion(root: string): Promise<string> {
  const cfg = await readCfg(path.join(root, CFG_FILE))
  if (cfg.mcVersion?.trim()) return cfg.mcVersion.trim()

  const versionsDirectory = path.join(root, MC_DIR, 'versions')
  const entries = await fs.readdir(versionsDirectory, { withFileTypes: true }).catch(() => [])
  const versions = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => extractProfileVersion(entry.name))
    .filter((version): version is string => Boolean(version))
    .sort((a, b) => {
      const left = a.split('.').map((part) => Number(part) || 0)
      const right = b.split('.').map((part) => Number(part) || 0)
      const length = Math.max(left.length, right.length)
      for (let index = 0; index < length; index += 1) {
        const diff = (right[index] ?? 0) - (left[index] ?? 0)
        if (diff !== 0) return diff
      }
      return b.localeCompare(a)
    })
  return versions[0] ?? 'unknown'
}

/**
 * Версия Minecraft из имени папки профиля: поддерживает ванильные папки
 * (`1.20.1`), папки с загрузчиком (`1.20.1-forge-47.2.0`, `1.20.1-fabric-0.16.9`,
 * `forge-1.20.1-47.2.0`) и снапшоты (`24w14a`).
 */
function extractProfileVersion(name: string): string | null {
  const trimmed = name.trim()
  if (!trimmed || trimmed.startsWith('.')) return null
  const vanilla = /^(\d+\.\d+(?:\.\d+)?)(?:-(?:pre|rc)\d+)?$/i.exec(trimmed)
  if (vanilla?.[1]) return vanilla[1]
  const snapshot = /^(\d{2}w\d{2}[a-z])(?:[-.]|$)/i.exec(trimmed)
  if (snapshot?.[1]) return snapshot[1]
  const withLoader = /^(\d+\.\d+(?:\.\d+)?)[-_.](?:forge|fabric|neoforge|quilt)(?:[-_.].*)?$/i.exec(
    trimmed,
  )
  if (withLoader?.[1]) return withLoader[1]
  const loaderFirst = /^(?:forge|fabric|neoforge|quilt)[-_.](\d+\.\d+(?:\.\d+)?)/i.exec(trimmed)
  if (loaderFirst?.[1]) return loaderFirst[1]
  return null
}

async function readCfg(filePath: string): Promise<Record<string, string>> {
  const text = await fs.readFile(filePath, 'utf8').catch(() => '')
  const record: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue
    const index = trimmed.indexOf('=')
    if (index <= 0) continue
    record[trimmed.slice(0, index).trim()] = decodeValue(trimmed.slice(index + 1).trim())
  }
  return record
}

/** Перезаписывает только указанные ключи, сохраняя остальные строки. */
async function patchCfg(filePath: string, values: Record<string, string>): Promise<void> {
  const text = await fs.readFile(filePath, 'utf8').catch(() => '')
  const lines = text.split(/\r?\n/).filter((line) => line.length > 0)
  const remaining = new Map(Object.entries(values))

  const updated = lines.map((line) => {
    const index = line.indexOf('=')
    if (index <= 0) return line
    const key = line.slice(0, index).trim()
    if (!remaining.has(key)) return line
    const value = remaining.get(key) ?? ''
    remaining.delete(key)
    return `${key}=${encodeValue(value)}`
  })
  for (const [key, value] of remaining) updated.push(`${key}=${encodeValue(value)}`)

  await fs.writeFile(filePath, `${updated.join('\n')}\n`, 'utf8')
}

function encodeValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n')
}

function decodeValue(value: string): string {
  return value.replace(/\\(\\|n)/g, (_match, token: string) => (token === 'n' ? '\n' : '\\'))
}

function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9._+-]+/g, '-')
    // Ведущая точка сделала бы папку скрытой и невидимой для listInstances.
    .replace(/^[.\-+_-]+|[.\-+]+$/g, '')
    .slice(0, 24)
    .replace(/[.\-+]+$/g, '')
  if (!slug) return 'build'
  // Зарезервированные имена устройств Windows нельзя использовать как папку.
  if (isWindowsReservedName(slug)) return `build-${slug}`
  return slug
}

function safeFileName(value: string): string {
  const cleaned = Array.from(value)
    .map((char) => (char.charCodeAt(0) < 32 || /[<>:"/\\|?*]/.test(char) ? '_' : char))
    .join('')
    .slice(0, 80)
  return cleaned || 'instance'
}

function randomSuffix(): string {
  return Math.random().toString(36).slice(2, 8)
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.access(target)
    return true
  } catch {
    return false
  }
}
