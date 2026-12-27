import type { LoaderType } from '@shared/types/instance'

export type ProfileLoader = Exclude<LoaderType, 'vanilla'>

/**
 * Семейство загрузчика по id профиля. Границы токена не дают `forge`
 * совпасть с `neoforge`, а `quilt` — с произвольной подстрокой.
 */
const LOADER_PATTERNS: Record<ProfileLoader, RegExp> = {
  forge: /(^|[^a-z0-9])forge(?=[^a-z]|\d|$)/,
  neoforge: /(^|[^a-z0-9])neoforge(?=[^a-z]|\d|$)/,
  fabric: /(^|[^a-z0-9])fabric(?=[^a-z]|\d|$)/,
  quilt: /(^|[^a-z0-9])quilt(?=[^a-z]|\d|$)/,
}

export function matchesLoaderFamilyId(id: string, loader: ProfileLoader): boolean {
  return LOADER_PATTERNS[loader].test(id.toLowerCase())
}

/**
 * Проверяет id профиля загрузчика: семейство и точную версию загрузчика
 * сразу после его маркера. Подстрочное совпадение запрещено: версия 47.3.3
 * не должна совпадать с 47.3.39, а forge — с neoforge.
 */
export function matchesLoaderVersionId(
  id: string,
  loader: ProfileLoader,
  version: string,
  mcVersion: string,
): boolean {
  const idLower = id.toLowerCase()
  const match = LOADER_PATTERNS[loader].exec(idLower)
  if (!match) return false
  const expected = version.trim().toLowerCase()
  if (!expected) return true
  const markerEnd = match.index + match[0].length
  const tail = idLower.slice(markerEnd).replace(/^[-_+.\s]+/, '')
  if (!tail.startsWith(expected)) return false

  const rest = tail.slice(expected.length)
  if (!rest) return true
  const first = rest[0]
  if (first === '-' || first === '_') {
    const remainder = rest.slice(1).replace(/^[-_+\s]+/, '')
    const mc = mcVersion.trim().toLowerCase()
    return (
      remainder === '' ||
      remainder === mc ||
      remainder.startsWith(`${mc}-`) ||
      remainder.startsWith(`${mc}_`)
    )
  }
  return false
}
