import type { Instance } from '@shared/types/instance'

function normalize(value: string): string {
  return value.toLowerCase().replaceAll('ё', 'е').trim()
}

/** Простой fuzzy-score без внешних зависимостей: substring → токены → subsequence. */
export function fuzzyScore(query: string, text: string): number {
  const q = normalize(query)
  if (!q) return 1

  const target = normalize(text)
  const direct = target.indexOf(q)
  if (direct >= 0) return 100 - direct

  const tokens = q.split(/\s+/).filter(Boolean)
  if (tokens.length > 1 && tokens.every((token) => target.includes(token))) return 70

  let position = 0
  let matched = 0
  for (const char of q) {
    const found = target.indexOf(char, position)
    if (found < 0) continue
    matched += 1
    position = found + 1
  }

  return matched === q.length ? 30 : 0
}

export function matchesInstance(instance: Instance, query: string): boolean {
  if (!query.trim()) return true
  const haystack = [
    instance.name,
    instance.mcVersion,
    instance.loader,
    instance.loaderVersion ?? '',
    instance.modpackId ?? '',
  ].join(' ')
  return fuzzyScore(query, haystack) > 0
}
