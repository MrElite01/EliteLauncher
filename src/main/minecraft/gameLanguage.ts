import fsp from 'node:fs/promises'
import path from 'node:path'
import { MINECRAFT_LANGUAGE_CODES, type Language } from '@shared/constants'
import { logger } from '../utils/logger'

/** Заменяет или добавляет строку `key:value` в options.txt. */
function upsertOptionLine(content: string, key: string, value: string): string {
  const pattern = new RegExp(`^${key}:.*$`, 'm')
  if (pattern.test(content)) return content.replace(pattern, `${key}:${value}`)
  const separator = content.length > 0 && !content.endsWith('\n') ? '\n' : ''
  return `${content}${separator}${key}:${value}\n`
}

/** Есть ли у версии языковые файлы в assets (Minecraft 1.6+). */
export function supportsLanguageArgument(mcVersion: string): boolean {
  if (/^[ab]\d/i.test(mcVersion)) return false
  const match = /^(\d+)\.(\d+)/.exec(mcVersion)
  if (!match?.[1] || !match[2]) return false
  const major = Number(match[1])
  const minor = Number(match[2])
  return major > 1 || (major === 1 && minor >= 6)
}

/** Язык Minecraft: язык лаунчера или английский, если синхронизация выключена. */
export function resolveMinecraftLanguage(language: Language, sync: boolean): string {
  if (!sync) return MINECRAFT_LANGUAGE_CODES.en
  return MINECRAFT_LANGUAGE_CODES[language] ?? MINECRAFT_LANGUAGE_CODES.en
}

/**
 * Синхронизирует язык Minecraft с настройкой лаунчера: при включённой опции
 * игра получает язык лаунчера, при выключенной — английский.
 *
 * До 1.6 языковые файлы лежат не в assets, а в jar, и русского там нет:
 * lang:ru_ru приводит к NullPointerException при старте. Для таких версий
 * убираем строку языка, оставляя английский по умолчанию.
 */
export async function syncMinecraftLanguage(
  gameDirectory: string,
  mcVersion: string,
  language: string,
): Promise<void> {
  try {
    const optionsPath = path.join(gameDirectory, 'options.txt')
    let content = ''
    try {
      content = await fsp.readFile(optionsPath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }

    if (!supportsLanguageArgument(mcVersion)) {
      if (!/^lang:/m.test(content)) return
      const cleaned = content
        .split(/\r?\n/)
        .filter((line) => !line.startsWith('lang:'))
        .join('\n')
      await fsp.writeFile(optionsPath, cleaned, 'utf8')
      return
    }

    const next = upsertOptionLine(content, 'lang', language)
    if (next === content) return

    await fsp.mkdir(gameDirectory, { recursive: true })
    await fsp.writeFile(optionsPath, next, 'utf8')
  } catch (error) {
    logger.warn('Не удалось синхронизировать язык Minecraft в options.txt', error)
  }
}
