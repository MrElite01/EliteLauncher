/**
 * Перевод коротких описаний ресурсов (Modrinth / CurseForge) на русский.
 * Использует публичный endpoint Google Translate и LRU-кэш в памяти; при
 * недоступности сети просто возвращает исходный текст. Общее ожидание
 * ограничено, чтобы поиск не зависал на медленном сервисе перевода.
 */

const CACHE_LIMIT = 5000
const CONCURRENCY = 6
const REQUEST_TIMEOUT_MS = 5000
/** Сколько максимум ждём переводы для одного поискового запроса. */
const TOTAL_WAIT_MS = 4000
const FAILURE_COOLDOWN_MS = 30_000
const RATE_LIMIT_COOLDOWN_MS = 5 * 60_000

const cache = new Map<string, string>()
const inflight = new Map<string, Promise<string>>()
let disabledUntil = 0

/** Текст преимущественно на русском (кириллицы больше, чем латиницы). */
function looksRussian(text: string): boolean {
  let cyrillic = 0
  let latin = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if ((code >= 0x0410 && code <= 0x044f) || code === 0x0401 || code === 0x0451) cyrillic += 1
    else if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) latin += 1
  }
  return cyrillic > 0 && cyrillic >= latin
}

function cacheGet(source: string): string | undefined {
  const value = cache.get(source)
  if (value === undefined) return undefined
  // LRU: обращение двигает запись в конец очереди.
  cache.delete(source)
  cache.set(source, value)
  return value
}

function cacheSet(source: string, translated: string): void {
  cache.delete(source)
  cache.set(source, translated)
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

async function translateOne(text: string, timeoutMs: number): Promise<string> {
  const cached = cacheGet(text)
  if (cached !== undefined) return cached
  if (looksRussian(text)) {
    cacheSet(text, text)
    return text
  }
  if (Date.now() < disabledUntil) return text

  const running = inflight.get(text)
  if (running) return running

  const task = (async (): Promise<string> => {
    const url =
      'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=ru&dt=t&q=' +
      encodeURIComponent(text)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
      })
      if (!response.ok) {
        if (response.status === 429 || response.status === 403 || response.status >= 500) {
          disabledUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS
        }
        return text
      }
      const data = (await response.json()) as unknown
      let translated = ''
      if (Array.isArray(data) && Array.isArray(data[0])) {
        for (const segment of data[0] as unknown[]) {
          if (Array.isArray(segment) && typeof segment[0] === 'string') {
            translated += segment[0]
          }
        }
      }
      const result = translated.trim() || text
      cacheSet(text, result)
      return result
    } catch (error) {
      // Обрыв по нашему общему дедлайну не должен отключать перевод надолго.
      const aborted = error instanceof Error && error.name === 'AbortError'
      if (!aborted || timeoutMs >= REQUEST_TIMEOUT_MS) {
        disabledUntil = Date.now() + FAILURE_COOLDOWN_MS
      }
      return text
    } finally {
      clearTimeout(timer)
    }
  })()

  inflight.set(text, task)
  try {
    return await task
  } finally {
    if (inflight.get(text) === task) inflight.delete(text)
  }
}

/** Переводит описания на русский, сохраняя порядок и исходный текст при ошибке. */
export async function translateDescriptions(texts: string[]): Promise<string[]> {
  const deadline = Date.now() + TOTAL_WAIT_MS
  const unique = Array.from(
    new Set(
      texts.filter(
        (text) =>
          typeof text === 'string' &&
          Boolean(text.trim()) &&
          cacheGet(text) === undefined &&
          !looksRussian(text),
      ),
    ),
  )

  let index = 0
  const workers = Array.from({ length: Math.min(CONCURRENCY, unique.length) }, async () => {
    while (index < unique.length && Date.now() < deadline && Date.now() >= disabledUntil) {
      const item = unique[index]
      index += 1
      if (item === undefined) break
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      await translateOne(item, Math.max(150, Math.min(REQUEST_TIMEOUT_MS, remaining)))
    }
  })
  await Promise.race([
    Promise.all(workers),
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, Math.max(0, deadline - Date.now()) + 50)
      timer.unref?.()
    }),
  ])

  return texts.map((text) => {
    if (typeof text !== 'string' || !text.trim()) return text
    return cacheGet(text) ?? text
  })
}
