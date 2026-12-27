import path from 'node:path'

/** Проверяет, что строка — безопасное имя одного файла/папки без разделителей. */
export function isSafePathComponent(value: string): boolean {
  if (!value || value === '.' || value === '..') return false
  if (value.includes('\0') || /[\\/:*?"<>|]/.test(value)) return false
  return !/^[a-zA-Z]:/.test(value)
}

/**
 * Превращает относительный путь из внешних метаданных в абсолютный путь
 * внутри root. Возвращает null для абсолютных путей, дисков, `..` и всего,
 * что выходит за пределы root.
 */
export function resolveInsideDirectory(root: string, relative: string): string | null {
  if (!relative || relative.includes('\0')) return null
  const normalized = relative.replaceAll('\\', '/')
  if (!normalized.trim()) return null
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return null

  const rootResolved = path.resolve(root)
  const target = path.resolve(rootResolved, normalized)
  if (target === rootResolved) return null
  const prefix = rootResolved.endsWith(path.sep) ? rootResolved : `${rootResolved}${path.sep}`
  return target.startsWith(prefix) ? target : null
}
