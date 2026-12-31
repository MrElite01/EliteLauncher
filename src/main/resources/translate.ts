/**
 * Перевод коротких описаний и категорий ресурсов (Modrinth / CurseForge)
 * на язык лаунчера. Использует публичный endpoint Google Translate и LRU-кэш
 * в памяти; при недоступности сети просто возвращает исходный текст. Общее
 * ожидание ограничено, чтобы поиск не зависал на медленном сервисе перевода.
 */

import type { Language } from '@shared/constants'

const CACHE_LIMIT = 5000
const CONCURRENCY = 6
const REQUEST_TIMEOUT_MS = 5000
/** Сколько максимум ждём переводы для одного поискового запроса. */
const TOTAL_WAIT_MS = 4000
const FAILURE_COOLDOWN_MS = 30_000
const RATE_LIMIT_COOLDOWN_MS = 5 * 60_000

const TARGET_LANGUAGES: Record<Language, string> = {
  ru: 'ru',
  en: 'en',
  de: 'de',
  fr: 'fr',
  es: 'es',
  it: 'it',
  pt: 'pt',
  pl: 'pl',
  tr: 'tr',
  zh: 'zh-CN',
}

const cache = new Map<string, string>()
const inflight = new Map<string, Promise<string>>()
let disabledUntil = 0

function cacheKey(language: Language, source: string): string {
  return `${language}\u0000${source}`
}

function isCyrillic(code: number): boolean {
  return (code >= 0x0410 && code <= 0x044f) || code === 0x0401 || code === 0x0451
}

function isHan(code: number): boolean {
  return (code >= 0x3400 && code <= 0x4dbf) || (code >= 0x4e00 && code <= 0x9fff)
}

function isLatinLetter(code: number): boolean {
  return (
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    (code >= 0x00c0 && code <= 0x024f)
  )
}

function isOtherLetter(code: number): boolean {
  return (
    isCyrillic(code) ||
    isHan(code) ||
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0x0370 && code <= 0x03ff) ||
    (code >= 0x0590 && code <= 0x06ff)
  )
}

/** Текст преимущественно на русском (кириллицы больше, чем латиницы). */
function looksRussian(text: string): boolean {
  let cyrillic = 0
  let latin = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (isCyrillic(code)) cyrillic += 1
    else if (isLatinLetter(code)) latin += 1
  }
  return cyrillic > 0 && cyrillic >= latin
}

/** Текст преимущественно на китайском (иероглифов не меньше, чем латиницы). */
function looksChinese(text: string): boolean {
  let han = 0
  let latin = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (isHan(code)) han += 1
    else if (isLatinLetter(code)) latin += 1
  }
  return han > 0 && han >= latin
}

/** Текст уже на английском: латиница есть, других алфавитов нет. */
function looksEnglish(text: string): boolean {
  let latin = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (isLatinLetter(code)) latin += 1
    else if (isOtherLetter(code)) return false
  }
  return latin > 0
}

function shouldKeepSource(text: string, language: Language): boolean {
  if (language === 'ru') return looksRussian(text)
  if (language === 'zh') return looksChinese(text)
  if (language === 'en') return looksEnglish(text)
  return false
}

function hasLetters(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (isLatinLetter(code) || isOtherLetter(code)) return true
  }
  return false
}

function cacheGet(key: string): string | undefined {
  const value = cache.get(key)
  if (value === undefined) return undefined
  // LRU: обращение двигает запись в конец очереди.
  cache.delete(key)
  cache.set(key, value)
  return value
}

function cacheSet(key: string, translated: string): void {
  cache.delete(key)
  cache.set(key, translated)
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

async function translateOne(text: string, language: Language, timeoutMs: number): Promise<string> {
  const key = cacheKey(language, text)
  const cached = cacheGet(key)
  if (cached !== undefined) return cached
  if (shouldKeepSource(text, language)) {
    cacheSet(key, text)
    return text
  }
  if (Date.now() < disabledUntil) return text

  const running = inflight.get(key)
  if (running) return running

  const task = (async (): Promise<string> => {
    const url =
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${TARGET_LANGUAGES[language]}&dt=t&q=` +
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
      cacheSet(key, result)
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

  inflight.set(key, task)
  try {
    return await task
  } finally {
    if (inflight.get(key) === task) inflight.delete(key)
  }
}

/** Переводит тексты на язык лаунчера, сохраняя порядок и исходник при ошибке. */
export async function translateTexts(texts: string[], language: Language): Promise<string[]> {
  const deadline = Date.now() + TOTAL_WAIT_MS
  const unique = Array.from(
    new Set(
      texts.filter((text) => {
        if (typeof text !== 'string' || !text.trim() || !hasLetters(text)) return false
        if (shouldKeepSource(text, language)) return false
        return cacheGet(cacheKey(language, text)) === undefined
      }),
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
      await translateOne(item, language, Math.max(150, Math.min(REQUEST_TIMEOUT_MS, remaining)))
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
    if (typeof text !== 'string' || !text.trim() || !hasLetters(text)) return text
    return cacheGet(cacheKey(language, text)) ?? text
  })
}
