import fs from 'node:fs/promises'
import path from 'node:path'
import zlib from 'node:zlib'
import { readZipEntries } from '../instances/modMetadata'
import { LaunchCancelledError, cancellationSignal } from './cancel'

const MAX_ENTRY_UNCOMPRESSED_BYTES = 512 * 1024 * 1024
const MAX_TOTAL_UNCOMPRESSED_BYTES = 16 * 1024 * 1024 * 1024
const MAX_COMPRESSED_ENTRY_BYTES = 512 * 1024 * 1024

function assertNotAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted || cancellationSignal()?.aborted) throw new LaunchCancelledError()
}

/**
 * Минимальный ZIP-распаковщик для JDK и нативных библиотек.
 * Использует тот же central-directory ридер, что и анализ модов, поэтому
 * не тянет дополнительных зависимостей.
 */
export async function extractZip(
  archivePath: string,
  destination: string,
  options: {
    /** Префиксы, которые не нужно распаковывать (например, META-INF/). */
    exclude?: string[]
    /** Колбэк прогресса: имя файла и индекс. */
    onEntry?: (name: string, index: number, total: number) => void
    /** Отмена распаковки: проверяется перед каждым файлом архива. */
    signal?: AbortSignal
    /** Ожидание снятия паузы перед очередным файлом. */
    wait?: () => Promise<void>
  } = {},
): Promise<void> {
  const entries = await readZipEntries(archivePath)
  if (entries.length === 0) {
    throw new Error('Архив пуст или повреждён.')
  }

  const root = path.resolve(destination)
  await fs.mkdir(root, { recursive: true })

  const handle = await fs.open(archivePath, 'r')
  try {
    const archiveStat = await handle.stat().catch(() => null)
    const archiveSize = archiveStat?.isFile() ? archiveStat.size : Number.MAX_SAFE_INTEGER
    let index = 0
    let totalUncompressed = 0
    for (const entry of entries) {
      assertNotAborted(options.signal)
      await options.wait?.()
      assertNotAborted(options.signal)
      index += 1
      const name = entry.name.replaceAll('\\', '/')
      if (!name || name.endsWith('/')) continue
      if (!isSafeEntry(name)) continue
      if (options.exclude?.some((prefix) => name.startsWith(prefix))) continue
      if (entry.uncompressedSize > MAX_ENTRY_UNCOMPRESSED_BYTES) {
        throw new Error(`Слишком большой файл в архиве: ${name}`)
      }
      if (totalUncompressed + entry.uncompressedSize > MAX_TOTAL_UNCOMPRESSED_BYTES) {
        throw new Error('Архив слишком большой для распаковки.')
      }
      if (
        !Number.isFinite(entry.localHeaderOffset) ||
        entry.localHeaderOffset < 0 ||
        !Number.isFinite(entry.compressedSize) ||
        entry.compressedSize < 0 ||
        entry.compressedSize > MAX_COMPRESSED_ENTRY_BYTES ||
        entry.compressedSize > archiveSize
      ) {
        throw new Error(`Повреждённый или слишком большой файл в архиве: ${name}`)
      }

      const target = path.resolve(root, name)
      if (target !== root && !target.startsWith(`${root}${path.sep}`)) continue

      const local = Buffer.alloc(30)
      const localRead = await handle.read(local, 0, 30, entry.localHeaderOffset)
      if (localRead.bytesRead !== 30 || local.readUInt32LE(0) !== 0x04034b50) continue

      const nameLength = local.readUInt16LE(26)
      const extraLength = local.readUInt16LE(28)
      const dataStart = entry.localHeaderOffset + 30 + nameLength + extraLength
      if (dataStart < 0 || dataStart + entry.compressedSize > archiveSize) {
        throw new Error(`Повреждённый архив: ${name}`)
      }

      const compressed = Buffer.alloc(entry.compressedSize)
      if (entry.compressedSize > 0) {
        const compressedRead = await handle.read(compressed, 0, entry.compressedSize, dataStart)
        if (compressedRead.bytesRead !== entry.compressedSize) {
          throw new Error(`Не удалось полностью прочитать файл архива: ${name}`)
        }
      }

      let data: Buffer
      if (entry.compressionMethod === 0) {
        data = compressed
      } else if (entry.compressionMethod === 8) {
        try {
          data = zlib.inflateRawSync(compressed, {
            maxOutputLength: MAX_ENTRY_UNCOMPRESSED_BYTES,
          })
        } catch (error) {
          throw new Error(
            `Не удалось распаковать файл архива ${name}: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
      } else {
        continue
      }
      if (data.length > MAX_ENTRY_UNCOMPRESSED_BYTES) {
        throw new Error(`Слишком большой файл в архиве: ${name}`)
      }
      totalUncompressed += data.length
      if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) {
        throw new Error('Архив слишком большой для распаковки.')
      }

      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(target, data)
      options.onEntry?.(name, index, entries.length)
    }
  } finally {
    await handle.close()
  }
}

/** Проверяет сигнатуру ZIP/JAR: файл должен начинаться с «PK». */
export async function isZipArchive(filePath: string): Promise<boolean> {
  try {
    const handle = await fs.open(filePath, 'r')
    try {
      const header = Buffer.alloc(4)
      const { bytesRead } = await handle.read(header, 0, 4, 0)
      return bytesRead >= 2 && header[0] === 0x50 && header[1] === 0x4b
    } finally {
      await handle.close()
    }
  } catch {
    return false
  }
}

/** Защита от zip-slip: никаких абсолютных путей и `..`. */
function isSafeEntry(name: string): boolean {
  const normalized = name.replaceAll('\\', '/')
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return false
  return !normalized.split('/').some((part) => part === '..' || part === '')
}
