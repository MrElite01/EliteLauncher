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
  /** Ожидаемый размер из манифеста — используется для быстрого skip. */
  expectedSize?: number
  /**
   * Проверять SHA1 даже при совпадающем размере. Нужно для важных файлов
   * (client.jar, библиотеки при полной установке), чтобы находить повреждения.
   */
  verifyHash?: boolean
  /** Сколько раз повторять запрос при сетевой ошибке. */
  retries?: number
  /** Таймаут подключения/простоя для этого файла. */
  timeoutMs?: number
  /** Вызывается, когда конкретный URL не смог отдать файл. */
  onMirrorFailed?: (url: string) => void
  /**
   * Хешировать файл, если его mtime новее этой отметки. Позволяет замечать
   * повреждения с тем же размером, не перехешируя всё каждый запуск.
   */
  verifyModifiedSince?: number
  onProgress?: (received: number, total: number) => void
  /** Пауза и отмена конкретной фоновой загрузки. */
  control?: DownloadControl
  /** Дополнительные заголовки (например, Referer для optifine.net). */
  headers?: Record<string, string>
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
    await downloadWithControl(urls, target, options, control, signal)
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
      const modified =
        options.verifyModifiedSince !== undefined && existing.mtimeMs > options.verifyModifiedSince
      const shouldHash =
        Boolean(options.expectedSha1) &&
        (options.verifyHash === true || options.expectedSize === undefined || modified)
      if (!shouldHash || !options.expectedSha1) {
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

  // Файл могли не докачать в прошлый раз — продолжаем с места остановки.
  const partial = await fs.stat(temp).catch(() => null)
  let start = partial?.isFile() ? partial.size : 0
  if (start > 0 && options.expectedSize !== undefined) {
    if (start > options.expectedSize) {
      await fs.rm(temp, { force: true }).catch(() => undefined)
      start = 0
    } else if (start === options.expectedSize) {
      const actual = options.expectedSha1 ? await sha1File(temp, signal) : null
      if (!options.expectedSha1 || actual === options.expectedSha1.toLowerCase()) {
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
    for (let attempt = 1; attempt <= retries; attempt += 1) {
      if (signal.aborted) throw new LaunchCancelledError()
      if (control?.cancelled) throw new DownloadCancelledError()
      await control?.wait(signal)
      try {
        await downloadOnce(url, temp, options, start, signal, control)
        const actual = options.expectedSha1 ? await sha1File(temp, signal) : null
        if (options.expectedSha1 && actual !== options.expectedSha1.toLowerCase()) {
          throw new Error(
            `SHA1 не совпадает: ожидался ${options.expectedSha1}, получен ${actual ?? '—'}`,
          )
        }
        await fs.rm(target, { force: true })
        await fs.rename(temp, target)
        return
      } catch (error) {
        // Удаление из фоновых загрузок: не оставляем недокачанный файл.
        if (control?.cancelled) {
          await fs.rm(temp, { force: true }).catch(() => undefined)
          throw new DownloadCancelledError()
        }
        lastError = error
        if (isLaunchCancelled(error) || signal.aborted) {
          // Отмена: не удаляем .part — при следующем запуске продолжим.
          throw isLaunchCancelled(error) ? error : new LaunchCancelledError()
        }

        const message = error instanceof Error ? error.message : String(error)
        const corrupt = /SHA1 не совпадает|Неверный размер/.test(message)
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
        if (attempt < retries) await delay(400 * attempt, signal)
      }
    }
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
  const status = response.statusCode ?? 200
  const append = start > 0 && status === 206
  const contentLength = Number(response.headers['content-length']) || 0
  // При 206 без content-length общий размер неизвестен — используем размер
  // из манифеста, иначе прогресс уходит за 100%.
  const total = append
    ? contentLength > 0
      ? start + contentLength
      : (options.expectedSize ?? 0)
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
        const location = response.headers.location

        if (status >= 300 && status < 400 && location) {
          response.resume()
          if (redirects >= 5) {
            reject(new Error('Слишком много redirect.'))
            return
          }
          const next = new URL(location, parsed).toString()
          resolve(openResponse(next, redirects + 1, extraHeaders, signal, timeoutMs))
          return
        }

        if (status !== 200 && status !== 206) {
          response.resume()
          reject(new Error(`HTTP ${status}`))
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
