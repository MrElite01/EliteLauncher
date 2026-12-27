import { BrowserWindow, app, dialog, nativeImage } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import { CUSTOM_ICON_PREFIX, type CustomIcon } from '@shared/types/icon'
import { AppException } from '../utils/ipc'

const ICONS_DIR = 'custom-icons'
const META_FILE = 'meta.json'
const MAX_SIDE = 256
const MAX_FILE_BYTES = 20 * 1024 * 1024

type IconMeta = Record<string, string>

/** Очередь обновлений meta.json: параллельные добавления не теряют записи. */
let metaQueue: Promise<unknown> = Promise.resolve()

function withMetaLock<T>(task: () => Promise<T>): Promise<T> {
  const run = metaQueue.catch(() => undefined).then(task)
  metaQueue = run
  return run
}

function iconsDirectory(): string {
  return path.join(app.getPath('userData'), ICONS_DIR)
}

async function ensureDirectory(): Promise<string> {
  const directory = iconsDirectory()
  await fs.mkdir(directory, { recursive: true })
  return directory
}

async function readMeta(): Promise<IconMeta> {
  const text = await fs.readFile(path.join(iconsDirectory(), META_FILE), 'utf8').catch(() => '')
  if (!text) return {}
  try {
    const parsed: unknown = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const meta: IconMeta = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (isValidId(key) && typeof value === 'string' && value.trim()) {
        meta[key] = value.trim().slice(0, 60)
      }
    }
    return meta
  } catch {
    return {}
  }
}

async function writeMeta(meta: IconMeta): Promise<void> {
  const directory = await ensureDirectory()
  const file = path.join(directory, META_FILE)
  const temporary = `${file}.${process.pid}.tmp`
  await fs.writeFile(temporary, `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
  try {
    await fs.rename(temporary, file)
  } catch {
    // Копирование поверх не удаляет цель при ошибке.
    await fs.copyFile(temporary, file)
    await fs.rm(temporary, { force: true }).catch(() => undefined)
  }
}

function isValidId(value: string): boolean {
  return /^[a-z0-9]{4,40}$/.test(value)
}

/** Проверяет ключ пользовательского значка и возвращает его безопасный id. */
export function customIconIdFromKey(rawKey: unknown): string | null {
  const key = typeof rawKey === 'string' ? rawKey.trim() : ''
  if (!key.startsWith(CUSTOM_ICON_PREFIX)) return null
  const id = key.slice(CUSTOM_ICON_PREFIX.length)
  return isValidId(id) ? id : null
}

function iconPath(id: string): string {
  return path.join(iconsDirectory(), `${id}.png`)
}

function toCustomIcon(id: string, name: string, png: Buffer): CustomIcon {
  return {
    key: `${CUSTOM_ICON_PREFIX}${id}`,
    name,
    dataUrl: `data:image/png;base64,${png.toString('base64')}`,
  }
}

/** Список загруженных пользователем значков вместе с готовыми data URL. */
export async function listCustomIcons(): Promise<CustomIcon[]> {
  const directory = await ensureDirectory()
  const meta = await readMeta()
  const entries = await fs.readdir(directory).catch(() => [] as string[])
  const icons: CustomIcon[] = []

  for (const entry of entries) {
    if (!entry.toLowerCase().endsWith('.png')) continue
    const id = entry.slice(0, -4)
    if (!isValidId(id)) continue
    const png = await fs.readFile(path.join(directory, entry)).catch(() => null)
    if (!png) continue
    icons.push(toCustomIcon(id, meta[id] ?? id, png))
  }

  return icons.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
}

/** Открывает диалог выбора изображения и сохраняет его как значок версии. */
export async function addCustomIcon(): Promise<CustomIcon | null> {
  const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null
  const options = {
    title: 'Выберите изображение для значка',
    properties: ['openFile' as const],
    filters: [{ name: 'Изображения', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }],
  }

  const result = window
    ? await dialog.showOpenDialog(window, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) return null

  const file = result.filePaths[0]
  if (!file) return null
  const stat = await fs.stat(file).catch(() => null)
  if (!stat || !stat.isFile()) {
    throw new AppException('VALIDATION_FAILED', 'Не удалось прочитать выбранный файл.')
  }
  if (stat.size > MAX_FILE_BYTES) {
    throw new AppException('VALIDATION_FAILED', 'Файл значка больше 20 МБ.')
  }

  const image = nativeImage.createFromPath(file)
  if (image.isEmpty()) {
    throw new AppException('VALIDATION_FAILED', 'Не удалось распознать изображение.')
  }

  const size = image.getSize()
  const largest = Math.max(size.width, size.height)
  const scale = largest > MAX_SIDE ? MAX_SIDE / largest : 1
  const resized =
    scale < 1
      ? image.resize({
          width: Math.max(1, Math.round(size.width * scale)),
          height: Math.max(1, Math.round(size.height * scale)),
          quality: 'best',
        })
      : image

  const png = resized.toPNG()
  if (!png.length) {
    throw new AppException('VALIDATION_FAILED', 'Не удалось преобразовать изображение.')
  }

  await ensureDirectory()
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  await fs.writeFile(iconPath(id), png)

  const name = path.basename(file, path.extname(file)).replace(/\s+/g, ' ').trim().slice(0, 60)

  const displayName = await withMetaLock(async () => {
    const meta = await readMeta()
    const nextName = name || 'Значок'
    meta[id] = nextName
    await writeMeta(meta)
    return nextName
  }).catch(async (error: unknown) => {
    // Без записи в meta.json файл стал бы «безымянным» значком.
    await fs.rm(iconPath(id), { force: true }).catch(() => undefined)
    throw error
  })

  return toCustomIcon(id, displayName, png)
}

/**
 * Удаляет файл и запись значка. Версии и настройки, которые его использовали,
 * должен поправить IPC-слой (до или независимо от наличия файла).
 */
export async function removeCustomIcon(rawKey: unknown): Promise<void> {
  const id = customIconIdFromKey(rawKey)
  if (!id) {
    throw new AppException('VALIDATION_FAILED', 'Некорректный значок.')
  }

  // force: true не падает, если файл уже удалён вручную.
  await fs.rm(iconPath(id), { force: true })
  await withMetaLock(async () => {
    const meta = await readMeta()
    if (meta[id] !== undefined) {
      delete meta[id]
      await writeMeta(meta)
    }
  })
}
