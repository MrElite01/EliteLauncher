import { shell } from '../tauri/runtime'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { InstanceScreenshot } from '@shared/types/instance'
import { copyImageToClipboard, thumbnailFromPath } from '../tauri/images'
import { AppException } from '../utils/ipc'
import { minecraftDirectory } from './worlds'

const IMAGE_FILE = /\.(png|jpe?g)$/i
const MAX_ITEMS = 200
const THUMB_WIDTH = 320
const thumbCache = new Map<string, { thumb: string; width?: number; height?: number }>()

function screenshotsDirectory(instanceId: string): string {
  return path.join(minecraftDirectory(instanceId), 'screenshots')
}

function safeName(rawName: unknown): string {
  const name = typeof rawName === 'string' ? rawName.trim() : ''
  if (!name || name === '.' || name === '..' || /[\\/]/.test(name) || !IMAGE_FILE.test(name)) {
    throw new AppException('VALIDATION_FAILED', 'Некорректное имя снимка.')
  }
  return name
}

function screenshotPath(instanceId: string, name: string): string {
  const directory = screenshotsDirectory(instanceId)
  const full = path.join(directory, name)
  if (!path.resolve(full).startsWith(path.resolve(directory) + path.sep)) {
    throw new AppException('VALIDATION_FAILED', 'Некорректное имя снимка.')
  }
  return full
}

/** Снимки экрана версии, новые сверху, с уменьшенными копиями. */
export async function listScreenshots(instanceId: string): Promise<InstanceScreenshot[]> {
  const directory = screenshotsDirectory(instanceId)
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => [])
  const files: Array<{ name: string; full: string; mtime: number; size: number }> = []

  for (const entry of entries) {
    if (!entry.isFile() || !IMAGE_FILE.test(entry.name)) continue
    const full = path.join(directory, entry.name)
    const stat = await fs.stat(full).catch(() => null)
    if (!stat) continue
    files.push({ name: entry.name, full, mtime: stat.mtimeMs, size: stat.size })
  }

  files.sort((a, b) => b.mtime - a.mtime)
  const screenshots: InstanceScreenshot[] = []

  for (const file of files.slice(0, MAX_ITEMS)) {
    // Ключ включает версию: одинаковые имя/размер/время в разных версиях —
    // это разные снимки. Размеры храним вместе с превью, чтобы не терять их
    // при попадании в кэш.
    const key = `${instanceId}:${file.name}:${Math.round(file.mtime)}:${file.size}`
    const cached = thumbCache.get(key)
    let entry = cached
    if (!entry) {
      const thumbnail = await thumbnailFromPath(file.full, { width: THUMB_WIDTH }).catch(() => null)
      if (!thumbnail?.ok || !thumbnail.pngBase64) continue
      entry = {
        thumb: `data:image/png;base64,${thumbnail.pngBase64}`,
        width: thumbnail.width,
        height: thumbnail.height,
      }
      if (thumbCache.size > 300) thumbCache.clear()
      thumbCache.set(key, entry)
    }

    screenshots.push({
      name: file.name,
      size: file.size,
      modified: Math.round(file.mtime),
      width: entry.width,
      height: entry.height,
      thumb: entry.thumb,
    })
  }

  return screenshots
}

export async function removeScreenshot(
  instanceId: string,
  rawName: unknown,
): Promise<InstanceScreenshot[]> {
  await fs.rm(screenshotPath(instanceId, safeName(rawName)), { force: true })
  return listScreenshots(instanceId)
}

/** Копирует снимок в буфер обмена как изображение. */
export async function copyScreenshot(instanceId: string, rawName: unknown): Promise<void> {
  const full = screenshotPath(instanceId, safeName(rawName))
  try {
    await copyImageToClipboard(full)
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (message.includes('прочитать изображение')) {
      throw new AppException('VALIDATION_FAILED', 'Не удалось прочитать снимок.')
    }
    throw error
  }
}

/** Открывает снимок программой просмотра. */
export async function openScreenshot(instanceId: string, rawName: unknown): Promise<void> {
  const full = screenshotPath(instanceId, safeName(rawName))
  const error = await shell.openPath(full)
  if (error) throw new AppException('INSTANCES_FAILED', 'Не удалось открыть снимок.')
}

/** Открывает папку снимков в проводнике. */
export async function openScreenshotsFolder(instanceId: string): Promise<void> {
  const directory = screenshotsDirectory(instanceId)
  await fs.mkdir(directory, { recursive: true })
  const error = await shell.openPath(directory)
  if (error) throw new AppException('INSTANCES_FAILED', 'Не удалось открыть папку снимков.')
}
