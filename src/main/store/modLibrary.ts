import { app } from '../tauri/runtime'
import fs from 'node:fs'
import path from 'node:path'
import type { ModLibraryEntry, ModLibrarySnapshot } from '@shared/types/modrinth'
import { AppException } from '../utils/ipc'
import { logger } from '../utils/logger'

interface ModLibraryFile {
  version: 1
  favorites: ModLibraryEntry[]
  pinned: ModLibraryEntry[]
}

const LIBRARY_FILE = 'mod-library.json'
const MAX_ENTRIES = 500

let cache: ModLibraryFile | null = null

function libraryPath(): string {
  return path.join(app.getPath('userData'), LIBRARY_FILE)
}

function readFile(): ModLibraryFile {
  if (cache) return cache

  const target = libraryPath()
  if (!fs.existsSync(target)) {
    cache = { version: 1, favorites: [], pinned: [] }
    return cache
  }

  try {
    const raw = JSON.parse(fs.readFileSync(target, 'utf8')) as Partial<ModLibraryFile>
    cache = {
      version: 1,
      favorites: normalizeEntries(raw.favorites),
      pinned: normalizeEntries(raw.pinned),
    }
  } catch (error) {
    logger.error('Не удалось прочитать mod-library.json', error)
    const backup = `${target}.corrupt-${Date.now()}`
    try {
      fs.copyFileSync(target, backup)
    } catch (backupError) {
      logger.warn('Не удалось сохранить копию повреждённого mod-library.json', backupError)
    }
    cache = { version: 1, favorites: [], pinned: [] }
  }
  return cache
}

function normalizeEntries(value: unknown): ModLibraryEntry[] {
  if (!Array.isArray(value)) return []

  const entries: ModLibraryEntry[] = []
  const ids = new Set<string>()
  for (const item of value) {
    const entry = normalizeEntry(item)
    if (!entry || ids.has(entry.projectId)) continue
    ids.add(entry.projectId)
    entries.push(entry)
    if (entries.length >= MAX_ENTRIES) break
  }
  return entries
}

function normalizeEntry(value: unknown): ModLibraryEntry | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const projectId = typeof raw.projectId === 'string' ? raw.projectId.trim().slice(0, 128) : ''
  const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, 200) : ''
  if (!projectId || !title) return null

  return {
    projectId,
    slug:
      typeof raw.slug === 'string' && raw.slug.trim() ? raw.slug.trim().slice(0, 200) : projectId,
    title,
    description: typeof raw.description === 'string' ? raw.description.slice(0, 2000) : '',
    author: typeof raw.author === 'string' && raw.author ? raw.author.slice(0, 120) : '—',
    downloads:
      typeof raw.downloads === 'number' && Number.isFinite(raw.downloads)
        ? Math.max(0, Math.round(raw.downloads))
        : 0,
    ...(typeof raw.iconUrl === 'string' && raw.iconUrl
      ? { iconUrl: raw.iconUrl.slice(0, 2048) }
      : {}),
    categories: Array.isArray(raw.categories)
      ? raw.categories.filter((item): item is string => typeof item === 'string').slice(0, 30)
      : [],
    versions: Array.isArray(raw.versions)
      ? raw.versions.filter((item): item is string => typeof item === 'string').slice(0, 100)
      : [],
    ...(typeof raw.clientSide === 'string' ? { clientSide: raw.clientSide } : {}),
    ...(typeof raw.serverSide === 'string' ? { serverSide: raw.serverSide } : {}),
    addedAt:
      typeof raw.addedAt === 'number' && Number.isFinite(raw.addedAt)
        ? Math.max(0, Math.round(raw.addedAt))
        : Date.now(),
  }
}

function writeFile(data: ModLibraryFile): void {
  const target = libraryPath()
  const temporary = `${target}.${process.pid}.tmp`
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(temporary, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
    try {
      fs.renameSync(temporary, target)
      return
    } catch (error) {
      logger.warn('Не удалось атомарно заменить mod-library.json, пробуем копирование', error)
    }
    try {
      fs.copyFileSync(temporary, target)
    } finally {
      try {
        fs.rmSync(temporary, { force: true })
      } catch (cleanupError) {
        logger.warn('Не удалось удалить временный файл mod-library.json', cleanupError)
      }
    }
  } catch (error) {
    try {
      fs.rmSync(temporary, { force: true })
    } catch {
      // Не удалось очистить временный файл — исходная ошибка важнее.
    }
    logger.error('Не удалось записать mod-library.json', error)
    throw error
  }
}

function save(data: ModLibraryFile): ModLibrarySnapshot {
  writeFile(data)
  cache = data
  return snapshot(data)
}

function snapshot(data: ModLibraryFile): ModLibrarySnapshot {
  return {
    favorites: data.favorites.map((entry) => ({ ...entry })),
    pinned: data.pinned.map((entry) => ({ ...entry })),
  }
}

export function getModLibrary(): ModLibrarySnapshot {
  return snapshot(readFile())
}

export function toggleFavorite(rawEntry: unknown): ModLibrarySnapshot {
  return toggleEntry('favorites', rawEntry)
}

export function togglePinned(rawEntry: unknown): ModLibrarySnapshot {
  return toggleEntry('pinned', rawEntry)
}

/** Переименовывает мод, закреплённый на главном экране. */
export function renamePinned(rawProjectId: unknown, rawTitle: unknown): ModLibrarySnapshot {
  const projectId = typeof rawProjectId === 'string' ? rawProjectId.trim() : ''
  const title = typeof rawTitle === 'string' ? rawTitle.trim().slice(0, 200) : ''
  if (!projectId || !title) {
    throw new AppException('VALIDATION_FAILED', 'Некорректное название мода.')
  }

  const data = readFile()
  if (!data.pinned.some((entry) => entry.projectId === projectId)) {
    throw new AppException('VALIDATION_FAILED', 'Мод не найден на главном экране.')
  }

  const next: ModLibraryFile = {
    ...data,
    pinned: data.pinned.map((entry) =>
      entry.projectId === projectId ? { ...entry, title } : entry,
    ),
  }
  return save(next)
}

function toggleEntry(list: 'favorites' | 'pinned', rawEntry: unknown): ModLibrarySnapshot {
  const input = normalizeEntry(rawEntry)
  if (!input) throw new AppException('VALIDATION_FAILED', 'Некорректные данные мода.')

  const data = readFile()
  const exists = data[list].some((entry) => entry.projectId === input.projectId)
  const entries = exists
    ? data[list].filter((entry) => entry.projectId !== input.projectId)
    : [{ ...input, addedAt: Date.now() }, ...data[list]].slice(0, MAX_ENTRIES)

  const next: ModLibraryFile = { ...data, [list]: entries }
  return save(next)
}
