import type { LoaderType } from '@shared/types/instance'
import type { TranslationKey } from '../i18n'

/** Ключи i18n для названий загрузчиков. */
export const LOADER_LABELS: Record<LoaderType, TranslationKey> = {
  vanilla: 'loader.vanilla',
  fabric: 'loader.fabric',
  forge: 'loader.forge',
  quilt: 'loader.quilt',
  neoforge: 'loader.neoforge',
}

/**
 * Мгновенная проверка по версии Minecraft — без запросов к API.
 * Нужна, чтобы неподдерживаемые загрузчики блокировались сразу,
 * а не после ответа сети.
 */
export function isLoaderUnsupportedByVersion(loader: LoaderType, mcVersion: string): boolean {
  if (loader === 'vanilla' || !mcVersion) return false
  if (/^[ab]\d/i.test(mcVersion)) return true
  if (/-(snapshot|pre|rc)/i.test(mcVersion)) {
    return loader === 'forge' || loader === 'neoforge'
  }

  const match = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(mcVersion)
  if (!match?.[1] || !match[2]) return false
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3] ?? 0)

  const before = (minMajor: number, minMinor: number, minPatch: number): boolean =>
    major < minMajor ||
    (major === minMajor && (minor < minMinor || (minor === minMinor && patch < minPatch)))

  if (loader === 'fabric') return before(1, 14, 0)
  if (loader === 'quilt') return before(1, 14, 4)
  if (loader === 'neoforge') return before(1, 20, 1)
  // У Forge до 1.5.2 нет installer.jar — только universal.zip, который
  // этот лаунчер не умеет устанавливать.
  if (loader === 'forge') return before(1, 5, 2)
  return false
}
