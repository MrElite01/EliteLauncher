import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import { isIP } from 'node:net'
import path from 'node:path'
import { app } from '../tauri/runtime'
import { logger } from '../utils/logger'

const SKIN_BASE = 'https://skinsystem.ely.by/skins'
const PROFILE_BY_NAME = 'https://account.ely.by/api/mojang/profiles'
const SESSION_PROFILE =
  'https://account.ely.by/api/authlib-injector/sessionserver/session/minecraft/profile'
// skinsystem.ely.by отдаёт текстуру редиректом на хранилище http(s)://ely.by/storage/skins/...,
// поэтому оба хоста должны быть разрешены: каждый шаг редиректа проверяется отдельно.
const SKIN_HOSTS: ReadonlySet<string> = new Set(['skinsystem.ely.by', 'ely.by'])
const ACCOUNT_HOSTS: ReadonlySet<string> = new Set(['account.ely.by'])
const MAX_BYTES = 2 * 1024 * 1024
const MAX_JSON_BYTES = 512 * 1024
const MAX_REDIRECTS = 4
const FETCH_TIMEOUT_MS = 15_000
const CACHE_TTL_MS = 60_000
const SKIN_CACHE_DIR = 'skin-cache'
/** Версия формата ключа кэша: старые файлы `${nick}.png` больше не читаются. */
const SKIN_CACHE_VERSION = 'v2'
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

type SkinCacheKind = 'texture'
type SkinCacheModel = 'auto' | 'slim' | 'classic'

const cache = new Map<string, { buffer: Buffer; at: number }>()
const refreshing = new Map<string, Promise<void>>()

/**
 * Ключ кэша — SHA-256 от версии формата, типа текстуры, модели скина и ника.
 * Хэш исключает коллизии «тот же ник — другой тип/модель» и любые символы
 * пути в имени файла.
 */
function skinCacheKey(
  rawName: string,
  kind: SkinCacheKind = 'texture',
  model: SkinCacheModel = 'auto',
): string {
  return createHash('sha256')
    .update(`${SKIN_CACHE_VERSION}:${kind}:${model}:${rawName.trim().toLowerCase()}`)
    .digest('hex')
}

function skinCacheDirectory(): string {
  return path.resolve(app.getPath('userData'), SKIN_CACHE_DIR)
}

function skinCachePath(key: string): string {
  if (!/^[a-f0-9]{64}$/.test(key)) {
    throw new Error('Некорректный ключ кэша скина')
  }
  const directory = skinCacheDirectory()
  const target = path.resolve(directory, `${key}.png`)
  const relative = path.relative(directory, target)
  if (
    !relative ||
    relative.startsWith('..') ||
    path.isAbsolute(relative) ||
    relative !== `${key}.png`
  ) {
    throw new Error('Путь кэша скина вне каталога кэша')
  }
  return target
}

async function readDiskCache(key: string): Promise<Buffer | null> {
  try {
    const buffer = await fs.readFile(skinCachePath(key))
    return buffer.byteLength > 0 && buffer.byteLength <= MAX_BYTES ? buffer : null
  } catch {
    return null
  }
}

async function writeDiskCache(key: string, buffer: Buffer): Promise<void> {
  const target = skinCachePath(key)
  const temporary = `${target}.${process.pid}.tmp`
  try {
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(temporary, buffer)
    try {
      await fs.rename(temporary, target)
    } catch {
      await fs.copyFile(temporary, target)
      await fs.rm(temporary, { force: true })
    }
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined)
    logger.warn('Не удалось сохранить кэш скина', error)
  }
}

/** Удаляет сохранённую текстуру скина при удалении аккаунта. */
export function deleteCachedSkin(rawName: string): void {
  const name = rawName.trim()
  if (!name) return
  const key = skinCacheKey(name)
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

  const key = skinCacheKey(name)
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
    const rawId = typeof profile?.id === 'string' ? profile.id.replaceAll('-', '') : ''
    if (!/^[0-9a-f]{32}$/i.test(rawId)) return null

    const session = await fetchJson(`${SESSION_PROFILE}/${rawId}?unsigned=true`)
    const properties = Array.isArray(session?.properties) ? session.properties : []
    for (const property of properties) {
      if (
        !property ||
        typeof property !== 'object' ||
        (property as { name?: unknown }).name !== 'textures' ||
        typeof (property as { value?: unknown }).value !== 'string'
      ) {
        continue
      }
      const value = (property as { value: string }).value
      let payload: { textures?: { SKIN?: { url?: unknown } } }
      try {
        payload = JSON.parse(Buffer.from(value, 'base64').toString('utf8')) as typeof payload
      } catch {
        continue
      }
      const url = payload?.textures?.SKIN?.url
      if (typeof url === 'string' && url) return fetchSkinTexture(url)
    }
  } catch (error) {
    logger.warn('Не удалось получить скин Ely.by по профилю', error)
  }
  return null
}

/** Проверяет URL перед сетевым запросом: только http(s), разрешённые хосты Ely.by, без IP/localhost. */
function validateRemoteUrl(rawUrl: string, allowedHosts: ReadonlySet<string>): URL | null {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (url.username || url.password) return null

  const hostname = url.hostname.toLowerCase()
  if (!hostname || hostname.startsWith('[')) return null
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
    return null
  }
  if (isIP(hostname) !== 0) return null
  if (!allowedHosts.has(hostname)) return null

  if (url.protocol === 'https:' && url.port && url.port !== '443') return null
  if (url.protocol === 'http:' && url.port && url.port !== '80') return null
  return url
}

/** fetch с ручной обработкой редиректов: каждый хоп снова проверяется по белому списку. */
async function safeFetch(
  initialUrl: string,
  allowedHosts: ReadonlySet<string>,
  headers: Record<string, string>,
): Promise<Response | null> {
  let current = initialUrl
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const url = validateRemoteUrl(current, allowedHosts)
    if (!url) {
      logger.warn('Заблокирован недопустимый URL загрузки скина', current)
      return null
    }
    const response = await fetch(url.toString(), {
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers,
    })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (response.body) await response.body.cancel().catch(() => undefined)
      if (!location) return null
      try {
        current = new URL(location, url).toString()
      } catch {
        return null
      }
      continue
    }
    return response
  }
  return null
}

/** Читает тело ответа с жёстким лимитом байт, не загружая его целиком в память. */
async function readBodyLimited(response: Response, maxBytes: number): Promise<Buffer | null> {
  const declared = response.headers.get('content-length')
  if (declared !== null) {
    const length = Number(declared)
    if (!Number.isFinite(length) || length < 0 || length > maxBytes) return null
  }

  const body = response.body
  if (!body) return null
  const reader = body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        return null
      }
      chunks.push(Buffer.from(value))
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throw error
  }
  return Buffer.concat(chunks, total)
}

async function fetchJson(url: string): Promise<Record<string, unknown> | null> {
  const response = await safeFetch(url, ACCOUNT_HOSTS, { Accept: 'application/json' })
  if (!response) return null
  if (!response.ok) {
    if (response.body) await response.body.cancel().catch(() => undefined)
    return null
  }
  const buffer = await readBodyLimited(response, MAX_JSON_BYTES)
  if (!buffer) return null
  const data: unknown = JSON.parse(buffer.toString('utf8'))
  return data && typeof data === 'object' && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : null
}

async function fetchSkinTexture(url: string): Promise<Buffer | null> {
  try {
    const response = await safeFetch(url, SKIN_HOSTS, { Accept: 'image/png' })
    if (!response) return null
    if (!response.ok) {
      if (response.body) await response.body.cancel().catch(() => undefined)
      return null
    }

    const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
    if (!contentType.startsWith('image/')) {
      if (response.body) await response.body.cancel().catch(() => undefined)
      return null
    }

    const buffer = await readBodyLimited(response, MAX_BYTES)
    if (!buffer || buffer.byteLength === 0 || buffer.byteLength > MAX_BYTES) return null
    if (!buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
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
