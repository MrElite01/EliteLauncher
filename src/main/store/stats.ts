import { app } from '../tauri/runtime'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { LOADER_TYPES, type Instance, type LoaderType } from '@shared/types/instance'
import type {
  ArchivedInstancePlaytime,
  GameLaunchRecord,
  PlaytimeArchive,
} from '@shared/types/stats'
import { logger } from '../utils/logger'

interface StatsFile {
  version: 1
  archived: ArchivedInstancePlaytime[]
  launches: GameLaunchRecord[]
}

const STATS_FILE = 'stats.json'
const MAX_ARCHIVED = 1000
const MAX_LAUNCHES = 2000

let cache: StatsFile | null = null

function statsPath(): string {
  return path.join(app.getPath('userData'), STATS_FILE)
}

function readFile(): StatsFile {
  if (cache) return cache

  const target = statsPath()
  if (!fs.existsSync(target)) {
    cache = { version: 1, archived: [], launches: [] }
    return cache
  }

  try {
    const raw = JSON.parse(fs.readFileSync(target, 'utf8')) as Partial<StatsFile>
    cache = {
      version: 1,
      archived: normalizeArchive(raw.archived),
      launches: normalizeLaunches(raw.launches),
    }
  } catch (error) {
    logger.error('Не удалось прочитать stats.json, архив статистики пуст', error)
    const backup = `${target}.corrupt-${Date.now()}`
    try {
      fs.copyFileSync(target, backup)
    } catch (backupError) {
      logger.warn('Не удалось сохранить копию повреждённого stats.json', backupError)
    }
    cache = { version: 1, archived: [], launches: [] }
  }
  return cache
}

function normalizeArchive(value: unknown): ArchivedInstancePlaytime[] {
  if (!Array.isArray(value)) return []

  const entries: ArchivedInstancePlaytime[] = []
  const ids = new Set<string>()

  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const raw = item as Record<string, unknown>
    const id = typeof raw.id === 'string' ? raw.id.trim().slice(0, 128) : ''
    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 80) : ''
    const mcVersion = typeof raw.mcVersion === 'string' ? raw.mcVersion.trim().slice(0, 32) : ''
    if (!id || !name || !mcVersion || ids.has(id)) continue
    const iconKey = typeof raw.iconKey === 'string' ? raw.iconKey.trim().slice(0, 64) : ''

    ids.add(id)
    entries.push({
      id,
      name,
      mcVersion,
      loader: isLoader(raw.loader) ? raw.loader : 'vanilla',
      playtimeSeconds:
        typeof raw.playtimeSeconds === 'number' && Number.isFinite(raw.playtimeSeconds)
          ? Math.max(0, Math.round(raw.playtimeSeconds))
          : 0,
      ...(iconKey ? { iconKey } : {}),
      deletedAt:
        typeof raw.deletedAt === 'number' && Number.isFinite(raw.deletedAt)
          ? Math.max(0, Math.round(raw.deletedAt))
          : Date.now(),
    })
    if (entries.length >= MAX_ARCHIVED) break
  }

  return entries
}

function normalizeLaunches(value: unknown): GameLaunchRecord[] {
  if (!Array.isArray(value)) return []

  const launches: GameLaunchRecord[] = []
  const ids = new Set<string>()

  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const raw = item as Record<string, unknown>
    const id = typeof raw.id === 'string' ? raw.id.trim().slice(0, 128) : ''
    const instanceId = typeof raw.instanceId === 'string' ? raw.instanceId.trim().slice(0, 128) : ''
    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 80) : ''
    const mcVersion = typeof raw.mcVersion === 'string' ? raw.mcVersion.trim().slice(0, 32) : ''
    if (!id || !instanceId || !name || !mcVersion || ids.has(id)) continue

    ids.add(id)
    launches.push({
      id,
      instanceId,
      name,
      mcVersion,
      loader: isLoader(raw.loader) ? raw.loader : 'vanilla',
      startedAt:
        typeof raw.startedAt === 'number' && Number.isFinite(raw.startedAt)
          ? Math.max(0, Math.round(raw.startedAt))
          : Date.now(),
    })
    if (launches.length >= MAX_LAUNCHES) break
  }

  return launches
}

function writeFile(data: StatsFile): void {
  const target = statsPath()
  const temporary = `${target}.${process.pid}.tmp`
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(temporary, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
    try {
      fs.renameSync(temporary, target)
      return
    } catch (error) {
      logger.warn('Не удалось атомарно заменить stats.json, пробуем копирование', error)
    }
    try {
      fs.copyFileSync(temporary, target)
    } finally {
      try {
        fs.rmSync(temporary, { force: true })
      } catch (cleanupError) {
        logger.warn('Не удалось удалить временный файл stats.json', cleanupError)
      }
    }
  } catch (error) {
    try {
      fs.rmSync(temporary, { force: true })
    } catch {
      // Не удалось очистить временный файл — исходная ошибка важнее.
    }
    logger.error('Не удалось записать stats.json', error)
    throw error
  }
}

export function getPlaytimeArchive(): PlaytimeArchive {
  const data = readFile()
  return {
    archived: data.archived.map((entry) => ({ ...entry })),
    launches: data.launches.map((entry) => ({ ...entry })),
  }
}

/** Фиксирует факт запуска игры. Не должен ломать сам запуск при ошибке записи. */
export function recordGameLaunch(instance: Instance, startedAt: number): void {
  const data = readFile()
  const launch: GameLaunchRecord = {
    id: randomUUID(),
    instanceId: instance.id,
    name: instance.name,
    mcVersion: instance.mcVersion,
    loader: instance.loader,
    startedAt,
  }
  const next: StatsFile = {
    ...data,
    launches: [launch, ...data.launches].slice(0, MAX_LAUNCHES),
  }
  try {
    writeFile(next)
  } catch (error) {
    logger.warn('Не удалось сохранить статистику запуска', error)
    return
  }
  cache = next
}

/** Вызывается перед удалением папки версии, чтобы время игры не потерялось. */
export function archiveDeletedInstance(instance: Instance): void {
  const data = readFile()
  const entry: ArchivedInstancePlaytime = {
    id: instance.id,
    name: instance.name,
    mcVersion: instance.mcVersion,
    loader: instance.loader,
    playtimeSeconds: Math.max(0, Math.round(instance.playtimeSeconds)),
    ...(instance.iconKey ? { iconKey: instance.iconKey } : {}),
    deletedAt: Date.now(),
  }
  const archived = [entry, ...data.archived.filter((item) => item.id !== entry.id)].slice(
    0,
    MAX_ARCHIVED,
  )
  const next: StatsFile = { ...data, archived }
  writeFile(next)
  cache = next
}

function isLoader(value: unknown): value is LoaderType {
  return typeof value === 'string' && (LOADER_TYPES as readonly string[]).includes(value)
}
