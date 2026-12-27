import fs from 'node:fs/promises'

/** Символы, недопустимые в именах файлов/папок Windows (управляющие проверяются отдельно). */
const INVALID_WINDOWS_CHARS = /[<>:"/\\|?*\u007f]/
/** Зарезервированные имена устройств Windows, в том числе с расширением. */
const RESERVED_WINDOWS_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$)(?:\.|$)/i

function hasControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) < 0x20) return true
  }
  return false
}

export function isWindowsReservedName(name: string): boolean {
  return RESERVED_WINDOWS_NAME.test(name.trim())
}

/** Проверяет один сегмент пути для Windows: без ADS, хвостовых точек/пробелов и устройств. */
export function isValidWindowsSegment(segment: string): boolean {
  if (!segment || segment === '.' || segment === '..') return false
  if (hasControlChar(segment) || INVALID_WINDOWS_CHARS.test(segment)) return false
  if (/[. ]$/.test(segment)) return false
  if (isWindowsReservedName(segment)) return false
  return true
}

/** Безопасное имя файла/папки Windows; пустую строку возвращает только если нечего оставить. */
export function sanitizeWindowsName(raw: string, fallback = ''): string {
  let clean = Array.from(raw)
    .map((char) => {
      const code = char.codePointAt(0) ?? 0
      if (code < 0x20 || code === 0x7f) return ''
      return INVALID_WINDOWS_CHARS.test(char) ? '_' : char
    })
    .join('')
    .trim()
  clean = clean.replace(/[. ]+$/g, '')
  if (!clean || clean === '.' || clean === '..') return fallback
  if (isWindowsReservedName(clean)) clean = `_${clean}`
  return clean
}

/** Длина строки в байтах modified UTF-8 (как в NBT Java), чтобы не выйти за 16 бит. */
export function modifiedUtf8ByteLength(value: string): number {
  let bytes = 0
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code === 0) {
      bytes += 2
      continue
    }
    if (code <= 0x7f) {
      bytes += 1
      continue
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        // Суррогатная пара в modified UTF-8 кодируется двумя трёхбайтовыми символами.
        bytes += 6
        index += 1
      } else {
        bytes += 3
      }
      continue
    }
    bytes += code <= 0x7ff ? 2 : 3
  }
  return bytes
}

export function uniqueTempPath(file: string): string {
  const random = Math.random().toString(36).slice(2, 8)
  return `${file}.${process.pid}.${Date.now().toString(36)}.${random}.tmp`
}

function isRenameConflict(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return (
    code === 'EPERM' ||
    code === 'EEXIST' ||
    code === 'EBUSY' ||
    code === 'EACCES' ||
    code === 'EXDEV' ||
    code === 'ENOTEMPTY'
  )
}

/** Атомарная замена файла: уникальный .tmp, rename, при конфликте Windows — копирование. */
export async function writeFileAtomic(file: string, data: string | Buffer): Promise<void> {
  const temporary = uniqueTempPath(file)
  try {
    await fs.writeFile(temporary, data)
    try {
      await fs.rename(temporary, file)
      return
    } catch (error) {
      // Windows не всегда даёт переименовать поверх занятого файла. Копия
      // поверх не удаляет цель, поэтому при ошибке старые данные целы.
      if (!isRenameConflict(error)) throw error
    }
    await fs.copyFile(temporary, file)
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => undefined)
  }
}

/** Перемещение файла с запасным копированием, если rename не сработал. */
export async function moveFileWithFallback(from: string, to: string): Promise<void> {
  try {
    await fs.rename(from, to)
    return
  } catch (error) {
    if (!isRenameConflict(error)) throw error
  }
  await fs.copyFile(from, to)
  await fs.rm(from, { force: true }).catch(() => undefined)
}

/** Перемещение папки в несуществующую цель; при конфликте rename — копирование. */
export async function moveDirectoryWithFallback(from: string, to: string): Promise<void> {
  try {
    await fs.rename(from, to)
    return
  } catch (error) {
    if (!isRenameConflict(error)) throw error
  }
  await fs.cp(from, to, { recursive: true, force: false, errorOnExist: true })
  await fs.rm(from, { recursive: true, force: true })
}
