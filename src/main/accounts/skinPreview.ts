import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { logger } from '../utils/logger'

const SKIN_BASE = 'https://skinsystem.ely.by/skins'
const PROFILE_BY_NAME = 'https://account.ely.by/api/mojang/profiles'
const SESSION_PROFILE =
  'https://account.ely.by/api/authlib-injector/sessionserver/session/minecraft/profile'
const MAX_BYTES = 2 * 1024 * 1024
const CACHE_TTL_MS = 60_000
const SKIN_CACHE_DIR = 'skin-cache'

const cache = new Map<string, { buffer: Buffer; at: number }>()
const refreshing = new Map<string, Promise<void>>()

function skinCachePath(key: string): string {
  return path.join(app.getPath('userData'), SKIN_CACHE_DIR, `${key}.png`)
}

async function readDiskCache(key: string): Promise<Buffer | null> {
  try {
    const buffer = await fs.readFile(skinCachePath(key))
    return buffer.byteLength > 0 ? buffer : null
  } catch {
    return null
  }
}

async function writeDiskCache(key: string, buffer: Buffer): Promise<void> {
  try {
    const target = skinCachePath(key)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, buffer)
  } catch (error) {
    logger.warn('Не удалось сохранить кэш скина', error)
  }
}

/** Удаляет сохранённую голову скина при удалении аккаунта. */
export function deleteCachedSkin(rawName: string): void {
  const name = rawName.trim()
  if (!name) return
  const key = name.toLowerCase()
  cache.delete(key)
  try {
    fsSync.rmSync(skinCachePath(key), { force: true })
  } catch {
    // Кэша могло не быть.
  }
}

/**
 * Загружает сырую PNG-текстуру скина Ely.by по нику.
 * Возвращает null, если игрока/скина нет или ответ не PNG.
 */
export async function fetchElySkinPng(rawName: string, force = false): Promise<Buffer | null> {
  const name = rawName.trim()
  if (!/^[A-Za-z0-9_]{1,16}$/.test(name)) return null

  const key = name.toLowerCase()
  const cached = cache.get(key)
  if (!force && cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.buffer

  const disk = await readDiskCache(key)
  if (!force && disk) {
    // Иконка уже есть на диске: показываем её сразу, а свежую версию
    // подтягиваем в фоне. Без интернета останется сохранённая.
    cache.set(key, { buffer: disk, at: Date.now() })
    refreshInBackground(name, key)
    return disk
  }

  const buffer = await fetchSkinNetwork(name)
  if (buffer) {
    cache.set(key, { buffer, at: Date.now() })
    await writeDiskCache(key, buffer)
    return buffer
  }
  return disk ?? cached?.buffer ?? null
}

function refreshInBackground(name: string, key: string): void {
  if (refreshing.has(key)) return
  const task = fetchSkinNetwork(name)
    .then(async (buffer) => {
      if (!buffer) return
      cache.set(key, { buffer, at: Date.now() })
      await writeDiskCache(key, buffer)
    })
    .finally(() => {
      refreshing.delete(key)
    })
  refreshing.set(key, task)
}

async function fetchSkinNetwork(name: string): Promise<Buffer | null> {
  let buffer = await fetchSkinTexture(`${SKIN_BASE}/${encodeURIComponent(name)}`)
  if (!buffer) buffer = await fetchSkinFromProfile(name)
  return buffer
}

/** Резервный путь: профиль Ely.by по нику → properties.textures → URL скина. */
async function fetchSkinFromProfile(name: string): Promise<Buffer | null> {
  try {
    const profile = await fetchJson(`${PROFILE_BY_NAME}/${encodeURIComponent(name)}`)
    const id = typeof profile?.id === 'string' ? profile.id.replaceAll('-', '') : ''
    if (!id) return null

    const session = await fetchJson(`${SESSION_PROFILE}/${id}?unsigned=true`)
    const properties = Array.isArray(session?.properties) ? session.properties : []
    for (const property of properties) {
      if (!property || property.name !== 'textures' || typeof property.value !== 'string') continue
      const payload = JSON.parse(Buffer.from(property.value, 'base64').toString('utf8')) as {
        textures?: { SKIN?: { url?: string } }
      }
      const url = payload.textures?.SKIN?.url
      if (url) return fetchSkinTexture(url)
    }
  } catch (error) {
    logger.warn('Не удалось получить скин Ely.by по профилю', error)
  }
  return null
}

async function fetchJson(url: string): Promise<Record<string, unknown> | null> {
  const response = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(15_000),
    headers: { Accept: 'application/json' },
  })
  if (!response.ok) return null
  const data = (await response.json()) as unknown
  return data && typeof data === 'object' ? (data as Record<string, unknown>) : null
}

async function fetchSkinTexture(url: string): Promise<Buffer | null> {
  try {
    const response = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(15_000),
      headers: { Accept: 'image/png' },
    })
    if (!response.ok) return null

    const contentType = response.headers.get('content-type') ?? ''
    if (!contentType.startsWith('image/')) return null

    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.byteLength === 0 || buffer.byteLength > MAX_BYTES) return null
    if (
      !buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    ) {
      return null
    }
    return buffer
  } catch (error) {
    logger.warn('Не удалось загрузить текстуру скина Ely.by', error)
    return null
  }
}

/**
 * Загружает сырую текстуру скина Ely.by в main и отдаёт её renderer как data URL.
 * Сеть ходит через main, поэтому CSP renderer'а не блокирует редирект Ely.by
 * на http-хранилище и не требуется ослаблять img-src.
 */
export async function fetchElySkinPreview(rawName: string, force = false): Promise<string | null> {
  const buffer = await fetchElySkinPng(rawName, force)
  return buffer ? `data:image/png;base64,${buffer.toString('base64')}` : null
}
