/**
 * Перевод коротких описаний ресурсов (Modrinth / CurseForge) на русский.
 * Использует публичный endpoint Google Translate и кэш в памяти; при
 * недоступности сети просто возвращает исходный текст.
 */

const CACHE_LIMIT = 5000
const CONCURRENCY = 6
const REQUEST_TIMEOUT_MS = 5000
const FAILURE_COOLDOWN_MS = 30_000
const RATE_LIMIT_COOLDOWN_MS = 5 * 60_000

const cache = new Map<string, string>()
let disabledUntil = 0

function looksRussian(text: string): boolean {
  return /[А-Яа-яЁё]/.test(text)
}

function cacheSet(source: string, translated: string): void {
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(source, translated)
}

async function translateOne(text: string): Promise<string> {
  const cached = cache.get(text)
  if (cached !== undefined) return cached
  if (looksRussian(text)) {
    cacheSet(text, text)
    return text
  }
  if (Date.now() < disabledUntil) return text

  const url =
    'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=ru&dt=t&q=' +
    encodeURIComponent(text)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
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
  } catch {
    // Нет сети или сервис недоступен: не тормозим остальные описания.
    disabledUntil = Date.now() + FAILURE_COOLDOWN_MS
    return text
  } finally {
    clearTimeout(timer)
  }
}

/** Переводит описания на русский, сохраняя порядок и исходный текст при ошибке. */
export async function translateDescriptions(texts: string[]): Promise<string[]> {
  const unique = Array.from(
    new Set(
      texts.filter(
        (text) =>
          typeof text === 'string' &&
          Boolean(text.trim()) &&
          !cache.has(text) &&
          !looksRussian(text),
      ),
    ),
  )

  let index = 0
  const workers = Array.from({ length: Math.min(CONCURRENCY, unique.length) }, async () => {
    while (index < unique.length && Date.now() >= disabledUntil) {
      const item = unique[index]
      index += 1
      if (item === undefined) break
      await translateOne(item)
    }
  })
  await Promise.all(workers)

  return texts.map((text) => {
    if (typeof text !== 'string' || !text.trim()) return text
    return cache.get(text) ?? text
  })
}
