import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { AppException } from '../utils/ipc'
import { logger } from '../utils/logger'
import { LaunchCancelledError, cancellationSignal, isLaunchCancelled } from './cancel'
import { DownloadCancelledError, type DownloadControl } from './downloadControl'

const USER_AGENT = 'EliteLauncher/0.1.0 (minecraft-installer)'
const RETRIES = 3
const SOCKET_TIMEOUT_MS = 30_000
const CONNECT_TIMEOUT_MS = 12_000
const MAX_JSON_BYTES = 20_000_000

export interface DownloadOptions {
  expectedSha1?: string
  /** Ожидаемый размер из манифеста — используется для проверки и продолжения. */
  expectedSize?: number
  /**
   * Оставлено для совместимости: при заданном expectedSha1 SHA1 уже
   * проверяется всегда, чтобы находить повреждения независимо от размера.
   */
  verifyHash?: boolean
  /** Сколько раз повторять запрос при сетевой ошибке. */
  retries?: number
  /** Таймаут подключения/простоя для этого файла. */
  timeoutMs?: number
  /** Вызывается, когда конкретный URL не смог отдать файл. */
  onMirrorFailed?: (url: string) => void
  /**
   * Оставлено для совместимости. Теперь при наличии expectedSha1 кэш
   * проверяется всегда.
   */
  verifyModifiedSince?: number
  onProgress?: (received: number, total: number) => void
  /** Пауза и отмена конкретной фоновой загрузки. */
  control?: DownloadControl
  /** Дополнительные заголовки (например, Referer для optifine.net). */
  headers?: Record<string, string>
}

class HttpStatusError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`)
    this.name = 'HttpStatusError'
  }
}

class RangeMismatchError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RangeMismatchError'
  }
}

function isRangeMismatchError(error: unknown): boolean {
  return (
    error instanceof RangeMismatchError ||
    (error instanceof HttpStatusError && error.status === 416)
  )
}

interface ContentRange {
  start: number
  end: number
  total: number | null
}

function parseContentRange(value: string | undefined): ContentRange | null {
  if (!value) return null
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(value.trim())
  if (!match?.[1] || !match[2] || !match[3]) return null
  const start = Number(match[1])
  const end = Number(match[2])
  const total = match[3] === '*' ? null : Number(match[3])
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return null
  if (total !== null && (!Number.isSafeInteger(total) || total <= end)) return null
  return { start, end, total }
}

/**
 * Очередь загрузок одного и того же целевого файла: две параллельные
 * операции не должны одновременно писать в общий `.part`.
 */
const targetLocks = new Map<string, Promise<void>>()

function targetLockKey(target: string): string {
  const resolved = path.resolve(target)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

async function withTargetLock<T>(target: string, task: () => Promise<T>): Promise<T> {
  const key = targetLockKey(target)
  const previous = targetLocks.get(key) ?? Promise.resolve()
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const queued = previous.catch(() => undefined).then(() => gate)
  targetLocks.set(key, queued)
  await previous.catch(() => undefined)
  try {
    return await task()
  } finally {
    release()
    if (targetLocks.get(key) === queued) targetLocks.delete(key)
  }
}

/**
 * Скачивает файл по первому доступному URL, проверяет SHA1 и атомарно
 * переименовывает `.part` в целевой файл. Уже скачанные файлы пропускаются.
 *
 * Используется Node http/https, а не fetch: undici в Electron иногда падает
 * с `assert(this.paused)` при прерывании потока (например, при отмене).
 */
export async function downloadFile(
  urls: string[],
  target: string,
  options: DownloadOptions = {},
): Promise<void> {
  const external = cancellationSignal()
  if (external?.aborted) throw new LaunchCancelledError()

  const control = options.control
  if (control?.cancelled) throw new DownloadCancelledError()

  // Отмена из списка фоновых загрузок должна обрывать и текущее соединение,
  // а не ждать следующего чанка.
  const abort = new AbortController()
  const forwardAbort = (): void => abort.abort()
  external?.addEventListener('abort', forwardAbort, { once: true })
  const unsubscribe = control?.onCancel(() => abort.abort())
  const signal = abort.signal

  try {
    await withTargetLock(target, async () => {
      if (external?.aborted) throw new LaunchCancelledError()
      if (control?.cancelled) throw new DownloadCancelledError()
      await downloadWithControl(urls, target, options, control, signal)
    })
  } finally {
    external?.removeEventListener('abort', forwardAbort)
    unsubscribe?.()
  }
}

async function downloadWithControl(
  urls: string[],
  target: string,
  options: DownloadOptions,
  control: DownloadControl | undefined,
  signal: AbortSignal,
): Promise<void> {
  const existing = await fs.stat(target).catch(() => null)
  if (existing?.isFile()) {
    const sizeMatches = options.expectedSize === undefined || existing.size === options.expectedSize
    if (sizeMatches) {
      if (!options.expectedSha1) {
        options.onProgress?.(existing.size, existing.size)
        return
      }
      const actual = await sha1File(target, signal)
      if (actual === options.expectedSha1.toLowerCase()) {
        options.onProgress?.(existing.size, existing.size)
        return
      }
      // Размер совпал, но содержимое повреждено — перекачиваем.
    }
  }

  await fs.mkdir(path.dirname(target), { recursive: true })
  const temp = `${target}.part`
  const retries = Math.max(1, options.retries ?? RETRIES)
  let lastError: unknown = null

  try {
    // Файл могли не докачать в прошлый раз — продолжаем с места остановки.
    const partial = await fs.stat(temp).catch(() => null)
    let start = partial?.isFile() ? partial.size : 0
    if (start > 0 && options.expectedSize !== undefined) {
      if (start > options.expectedSize) {
        await fs.rm(temp, { force: true }).catch(() => undefined)
        start = 0
      } else if (start === options.expectedSize) {
        if (signal.aborted) throw new LaunchCancelledError()
        const actual = options.expectedSha1
          ? await sha1File(temp, signal).catch((error: unknown) => {
              if (isLaunchCancelled(error)) throw error
              return ''
            })
          : null
        if (!options.expectedSha1 || actual === options.expectedSha1.toLowerCase()) {
          if (signal.aborted) throw new LaunchCancelledError()
          if (control?.cancelled) throw new DownloadCancelledError()
          await fs.rm(target, { force: true })
          await fs.rename(temp, target)
          options.onProgress?.(start, start)
          return
        }
        await fs.rm(temp, { force: true }).catch(() => undefined)
        start = 0
      }
    }

    const usableUrls = urls.filter((url) => Boolean(url.trim()))
    if (usableUrls.length === 0) {
      throw new AppException(
        'DOWNLOAD_FAILED',
        `Нет URL для скачивания ${path.basename(target)}. Переустановите версию или загрузчик.`,
      )
    }

    for (const url of usableUrls) {
      console.log(`[download] ${url}${start > 0 ? ` (resume from ${start})` : ''}`)
      let attempt = 1
      let rangeRestarts = 0
      while (attempt <= retries) {
        if (signal.aborted) throw new LaunchCancelledError()
        if (control?.cancelled) throw new DownloadCancelledError()
        await control?.wait(signal)
        try {
          await downloadOnce(url, temp, options, start, signal, control)
          if (control?.cancelled) throw new DownloadCancelledError()
          if (signal.aborted) throw new LaunchCancelledError()
          const actual = options.expectedSha1 ? await sha1File(temp, signal) : null
          if (
            options.expectedSha1 &&
            actual?.toLowerCase() !== options.expectedSha1.toLowerCase()
          ) {
            throw new Error(
              `SHA1 не совпадает: ожидался ${options.expectedSha1}, получен ${actual ?? '—'}`,
            )
          }
          if (control?.cancelled) throw new DownloadCancelledError()
          if (signal.aborted) throw new LaunchCancelledError()
          await fs.rm(target, { force: true })
          await fs.rename(temp, target)
          return
        } catch (error) {
          // Удаление из фоновых загрузок: не оставляем недокачанный файл.
          if (control?.cancelled) {
            throw new DownloadCancelledError()
          }
          if (isLaunchCancelled(error) || signal.aborted) {
            // Отмена: не удаляем .part — при следующем запуске продолжим.
            throw isLaunchCancelled(error) ? error : new LaunchCancelledError()
          }

          if (isRangeMismatchError(error) && start > 0 && rangeRestarts < 1) {
            // Устаревший .part или сервер не принял диапазон: начинаем с нуля.
            await fs.rm(temp, { force: true }).catch(() => undefined)
            start = 0
            rangeRestarts += 1
            continue
          }

          lastError = error
          const message = error instanceof Error ? error.message : String(error)
          const corrupt =
            /SHA1 не совпадает|Неверный размер/.test(message) || isRangeMismatchError(error)
          if (corrupt || isPermanentHttpError(error)) {
            await fs.rm(temp, { force: true }).catch(() => undefined)
            start = 0
          } else {
            // Сетевая ошибка: сохраняем скачанные байты, чтобы следующая
            // попытка продолжила с места обрыва, а не с нуля.
            const partial = await fs.stat(temp).catch(() => null)
            start = partial?.isFile() ? partial.size : 0
          }
          options.onMirrorFailed?.(url)
          // 404/403 повторять бессмысленно — переходим к следующему зеркалу.
          if (isPermanentHttpError(error)) break
          logger.warn(`Повтор загрузки ${url} (${attempt}/${retries})`, error)
          const failedAttempt = attempt
          attempt += 1
          if (attempt <= retries) await delay(400 * failedAttempt, signal)
        }
      }
    }
  } catch (error) {
    if (error instanceof DownloadCancelledError || control?.cancelled) {
      await fs.rm(temp, { force: true }).catch(() => undefined)
      if (error instanceof DownloadCancelledError) throw error
      throw new DownloadCancelledError()
    }
    throw error
  }

  throw new AppException(
    'DOWNLOAD_FAILED',
    `Не удалось скачать ${path.basename(target)}. Проверьте интернет или выберите другое зеркало.`,
    lastError instanceof Error ? lastError.message : String(lastError),
  )
}

async function downloadOnce(
  url: string,
  temp: string,
  options: DownloadOptions,
  start: number,
  signal?: AbortSignal,
  control?: DownloadControl,
): Promise<void> {
  await control?.wait(signal)
  const response = await openResponse(
    url,
    0,
    {
      ...(options.headers ?? {}),
      ...(start > 0 ? { Range: `bytes=${start}-` } : {}),
    },
    signal,
    options.timeoutMs,
  )
  try {
    const status = response.statusCode ?? 200
    const append = start > 0 && status === 206
    if (status === 206 && !append) {
      throw new RangeMismatchError('Сервер вернул частичный ответ без запроса диапазона.')
    }
    const contentRangeHeader = response.headers['content-range']
    let contentRange: ContentRange | null = null
    if (append) {
      contentRange = parseContentRange(
        Array.isArray(contentRangeHeader) ? contentRangeHeader[0] : contentRangeHeader,
      )
      if (!contentRange || contentRange.start !== start) {
        throw new RangeMismatchError('Сервер вернул неверный диапазон Content-Range.')
      }
      if (
        contentRange.total !== null &&
        options.expectedSize !== undefined &&
        contentRange.total !== options.expectedSize
      ) {
        throw new RangeMismatchError('Размер файла на сервере не совпадает с ожидаемым.')
      }
    }
    const contentLength = Number(response.headers['content-length']) || 0
    // При 206 без content-length общий размер неизвестен — используем размер
    // из манифеста, иначе прогресс уходит за 100%.
    const total = append
      ? contentLength > 0
        ? start + contentLength
        : (contentRange?.total ?? options.expectedSize ?? 0)
      : contentLength || options.expectedSize || 0
    let received = append ? start : 0
    options.onProgress?.(received, total)

    const progress = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        void (async () => {
          try {
            if (control?.paused) {
              // Пока загрузка на паузе, не даём inactivity-таймауту оборвать
              // соединение. Поток останавливается естественным backpressure.
              const socket = response.socket
              socket?.setTimeout(0)
              try {
                await control.wait(signal)
              } finally {
                socket?.setTimeout(options.timeoutMs ?? SOCKET_TIMEOUT_MS)
              }
            }
            if (signal?.aborted) throw new LaunchCancelledError()
            if (control?.cancelled) throw new DownloadCancelledError()
            received += chunk.length
            options.onProgress?.(received, total)
            callback(null, chunk)
          } catch (error) {
            callback(error as Error)
          }
        })()
      },
    })

    await pipeline(response, progress, createWriteStream(temp, append ? { flags: 'a' } : undefined))

    if (options.expectedSize && received !== options.expectedSize) {
      throw new Error(`Неверный размер: ожидался ${options.expectedSize}, получен ${received}`)
    }
  } catch (error) {
    response.destroy()
    throw error
  }
}

/** GET с ручным следованием redirect и inactivity-таймаутом. */
function openResponse(
  url: string,
  redirects = 0,
  extraHeaders?: Record<string, string>,
  signal?: AbortSignal,
  timeoutMs = SOCKET_TIMEOUT_MS,
): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new LaunchCancelledError())
      return
    }

    let parsed: URL
    try {
      parsed = new URL(url)
    } catch (error) {
      reject(error)
      return
    }

    const client = parsed.protocol === 'https:' ? https : http
    const request = client.get(
      parsed,
      {
        headers: {
          'User-Agent': USER_AGENT,
          'Accept-Encoding': 'identity',
          ...(extraHeaders ?? {}),
        },
        signal,
      },
      (response) => {
        const status = response.statusCode ?? 0
        const locationHeader = response.headers.location
        const location = Array.isArray(locationHeader) ? locationHeader[0] : locationHeader

        if (status >= 300 && status < 400 && location) {
          response.resume()
          if (redirects >= 5) {
            reject(new Error('Слишком много redirect.'))
            return
          }
          let next: string
          try {
            next = new URL(location, parsed).toString()
          } catch {
            reject(new Error('Некорректный адрес перенаправления.'))
            return
          }
          resolve(openResponse(next, redirects + 1, extraHeaders, signal, timeoutMs))
          return
        }

        if (status !== 200 && status !== 206) {
          response.resume()
          reject(new HttpStatusError(status))
          return
        }

        resolve(response)
      },
    )

    request.setTimeout(timeoutMs, () => {
      request.destroy(new Error('Таймаут соединения с сервером.'))
    })

    // Отдельный таймаут на подключение: иначе недоступный хост может
    // висеть до системного таймаута TCP (десятки секунд).
    const connectTimer = setTimeout(
      () => {
        request.destroy(new Error('Таймаут подключения к серверу.'))
      },
      Math.min(CONNECT_TIMEOUT_MS, timeoutMs),
    )
    request.once('response', () => clearTimeout(connectTimer))
    request.on('error', (error) => {
      clearTimeout(connectTimer)
      reject(signal?.aborted ? new LaunchCancelledError() : error)
    })
  })
}

async function getText(url: string, signal?: AbortSignal): Promise<string> {
  const response = await openResponse(url, 0, undefined, signal)
  return new Promise((resolve, reject) => {
    let text = ''
    response.setEncoding('utf8')
    response.on('data', (chunk: string) => {
      if (signal?.aborted) {
        response.destroy(new LaunchCancelledError())
        return
      }
      text += chunk
      if (text.length > MAX_JSON_BYTES) {
        response.destroy(new Error('Ответ сервера слишком большой.'))
        reject(new Error('Ответ сервера слишком большой.'))
      }
    })
    response.on('end', () => resolve(text))
    response.on('error', (error) => {
      reject(signal?.aborted ? new LaunchCancelledError() : error)
    })
  })
}

export async function sha1File(filePath: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha1')
  for await (const chunk of createReadStream(filePath)) {
    if (signal?.aborted) throw new LaunchCancelledError()
    hash.update(chunk as Buffer)
  }
  return hash.digest('hex')
}

/** Последовательный JSON-запрос с ретраями и поддержкой нескольких зеркал. */
export async function fetchJson<T>(urls: string[]): Promise<T> {
  return JSON.parse(await fetchText(urls)) as T
}

/** Текстовый GET с ретраями и поддержкой нескольких зеркал. */
export async function fetchText(urls: string[]): Promise<string> {
  const signal = cancellationSignal()
  let lastError: unknown = null
  for (const url of urls) {
    console.log(`[fetch] ${url}`)
    for (let attempt = 1; attempt <= RETRIES; attempt += 1) {
      if (signal?.aborted) throw new LaunchCancelledError()
      try {
        return await getText(url, signal)
      } catch (error) {
        if (isLaunchCancelled(error) || signal?.aborted) {
          throw isLaunchCancelled(error) ? error : new LaunchCancelledError()
        }
        lastError = error
        if (attempt < RETRIES) await delay(400 * attempt, signal)
      }
    }
  }

  throw new AppException(
    'DOWNLOAD_FAILED',
    'Не удалось получить данные из интернета. Проверьте соединение или зеркало.',
    lastError instanceof Error ? lastError.message : String(lastError),
  )
}

/** Параллельная очередь с ограничением и ожиданием всех ошибок. */
export async function runPool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  const signal = cancellationSignal()
  let failure: unknown = null
  let next = 0
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    for (;;) {
      // После отмены не берём новые файлы и не ждём оставшуюся очередь.
      if (signal?.aborted) throw new LaunchCancelledError()
      // После первой ошибки не запускаем новые загрузки: дожидаемся
      // только тех, что уже выполняются, чтобы не оставлять «хвосты».
      if (failure) throw failure

      const index = next
      next += 1
      const item = items[index]
      if (item === undefined) return

      try {
        await worker(item, index)
      } catch (error) {
        failure ??= error
        throw error
      }
    }
  })
  const results = await Promise.allSettled(runners)
  const rejected = results.find(
    (result): result is PromiseRejectedResult => result.status === 'rejected',
  )
  if (rejected) throw rejected.reason
}

function isPermanentHttpError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /\bHTTP (?:400|401|403|404|405|410)\b/.test(message)
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new LaunchCancelledError())
      return
    }

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new LaunchCancelledError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
