import { gunzipSync } from 'node:zlib'

/**
 * Минимальный NBT: чтение любых тегов и запись простых структур.
 * Нужен для servers.dat (без сжатия) и level.dat (gzip).
 */

export const TAG_END = 0
export const TAG_BYTE = 1
export const TAG_SHORT = 2
export const TAG_INT = 3
export const TAG_LONG = 4
export const TAG_FLOAT = 5
export const TAG_DOUBLE = 6
export const TAG_BYTE_ARRAY = 7
export const TAG_STRING = 8
export const TAG_LIST = 9
export const TAG_COMPOUND = 10
export const TAG_INT_ARRAY = 11
export const TAG_LONG_ARRAY = 12

export interface NbtLong {
  type: 'long'
  value: bigint
}

export type NbtValue =
  number | string | boolean | NbtLong | NbtValue[] | { [key: string]: NbtValue }

export interface NbtDocument {
  /** Корневой компаунд без обёртки имени. */
  root: Record<string, NbtValue>
}

class Reader {
  private offset = 0

  constructor(private readonly buffer: Buffer) {}

  get remaining(): number {
    return this.buffer.length - this.offset
  }

  byte(): number {
    if (this.remaining < 1) throw new Error('NBT: неожиданный конец файла')
    return this.buffer[this.offset++]!
  }

  short(): number {
    const value = this.buffer.readInt16BE(this.offset)
    this.offset += 2
    return value
  }

  ushort(): number {
    const value = this.buffer.readUInt16BE(this.offset)
    this.offset += 2
    return value
  }

  int(): number {
    const value = this.buffer.readInt32BE(this.offset)
    this.offset += 4
    return value
  }

  long(): bigint {
    const value = this.buffer.readBigInt64BE(this.offset)
    this.offset += 8
    return value
  }

  float(): number {
    const value = this.buffer.readFloatBE(this.offset)
    this.offset += 4
    return value
  }

  double(): number {
    const value = this.buffer.readDoubleBE(this.offset)
    this.offset += 8
    return value
  }

  string(): string {
    const length = this.ushort()
    if (length === 0) return ''
    const value = this.buffer.toString('utf8', this.offset, this.offset + length)
    this.offset += length
    return value
  }

  bytes(length: number): Buffer {
    if (this.remaining < length) throw new Error('NBT: неожиданный конец файла')
    const value = this.buffer.subarray(this.offset, this.offset + length)
    this.offset += length
    return value
  }
}

/** Максимальная вложенность тегов: защита от переполнения стека на битом файле. */
const MAX_DEPTH = 512
/** Разумный предел длины массива/списка, чтобы не выделять память вслепую. */
const MAX_COLLECTION_LENGTH = 1_000_000

function assertLength(length: number, remaining: number, minBytes: number): void {
  if (length < 0 || length > MAX_COLLECTION_LENGTH || length * minBytes > remaining) {
    throw new Error('NBT: некорректная длина массива или списка')
  }
}

function readPayload(reader: Reader, type: number, depth = 0): NbtValue {
  if (depth > MAX_DEPTH) throw new Error('NBT: слишком большая вложенность тегов')

  switch (type) {
    case TAG_BYTE:
      return reader.byte()
    case TAG_SHORT:
      return reader.short()
    case TAG_INT:
      return reader.int()
    case TAG_LONG:
      return { type: 'long', value: reader.long() }
    case TAG_FLOAT:
      return reader.float()
    case TAG_DOUBLE:
      return reader.double()
    case TAG_BYTE_ARRAY: {
      const length = reader.int()
      assertLength(length, reader.remaining, 1)
      return Array.from(reader.bytes(length))
    }
    case TAG_STRING:
      return reader.string()
    case TAG_LIST: {
      const elementType = reader.byte()
      const length = reader.int()
      // Каждый элемент занимает минимум один байт, поэтому больше остатка
      // списка быть не может.
      assertLength(length, reader.remaining, 1)
      const items: NbtValue[] = []
      for (let index = 0; index < length; index += 1) {
        items.push(readPayload(reader, elementType, depth + 1))
      }
      return items
    }
    case TAG_COMPOUND: {
      const result: Record<string, NbtValue> = {}
      for (;;) {
        const childType = reader.byte()
        if (childType === TAG_END) break
        const name = reader.string()
        result[name] = readPayload(reader, childType, depth + 1)
      }
      return result
    }
    case TAG_INT_ARRAY: {
      const length = reader.int()
      assertLength(length, reader.remaining, 4)
      const items: number[] = []
      for (let index = 0; index < length; index += 1) items.push(reader.int())
      return items
    }
    case TAG_LONG_ARRAY: {
      const length = reader.int()
      assertLength(length, reader.remaining, 8)
      const items: NbtValue[] = []
      for (let index = 0; index < length; index += 1) {
        items.push({ type: 'long', value: reader.long() })
      }
      return items
    }
    default:
      throw new Error(`NBT: неизвестный тег ${type}`)
  }
}

/** Читает NBT-документ. Поддерживает gzip и несжатый формат. */
export function parseNbt(buffer: Buffer): NbtDocument {
  const gzipped = buffer.length > 2 && buffer[0] === 0x1f && buffer[1] === 0x8b
  const raw = gzipped ? gunzipSync(buffer) : buffer
  const reader = new Reader(raw)
  const type = reader.byte()
  if (type !== TAG_COMPOUND) throw new Error('NBT: корневой тег не compound')
  reader.string()
  return { root: readPayload(reader, TAG_COMPOUND) as Record<string, NbtValue> }
}

/** Значение тега как число (long приходит обёрткой). */
export function nbtNumber(value: NbtValue | undefined): number | undefined {
  if (typeof value === 'number') return value
  if (value && typeof value === 'object' && !Array.isArray(value) && 'type' in value) {
    return Number(value.value)
  }
  return undefined
}

/** Значение тега как строка. */
export function nbtString(value: NbtValue | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function encodeString(value: string): Buffer {
  const bytes = Buffer.from(value, 'utf8')
  const header = Buffer.alloc(2)
  header.writeUInt16BE(Math.min(bytes.length, 0xffff), 0)
  return Buffer.concat([header, bytes.subarray(0, 0xffff)])
}

export function tagString(name: string, value: string): Buffer {
  return Buffer.concat([Buffer.from([TAG_STRING]), encodeString(name), encodeString(value)])
}

export function tagByte(name: string, value: number): Buffer {
  return Buffer.concat([Buffer.from([TAG_BYTE]), encodeString(name), Buffer.from([value & 0xff])])
}

export function tagInt(name: string, value: number): Buffer {
  const body = Buffer.alloc(4)
  body.writeInt32BE(Math.round(value), 0)
  return Buffer.concat([Buffer.from([TAG_INT]), encodeString(name), body])
}

/** Список, элементы которого — компаунды (без имени у элементов). */
export function tagCompoundList(name: string, items: Buffer[]): Buffer {
  const count = Buffer.alloc(4)
  count.writeInt32BE(items.length, 0)
  return Buffer.concat([
    Buffer.from([TAG_LIST]),
    encodeString(name),
    Buffer.from([TAG_COMPOUND]),
    count,
    ...items,
  ])
}

/** Тело компаунда: теги + TAG_End. */
export function compoundBody(entries: Buffer[]): Buffer {
  return Buffer.concat([...entries, Buffer.from([TAG_END])])
}

/** Корневой документ: compound с пустым именем. */
export function buildNbtDocument(entries: Buffer[]): Buffer {
  return Buffer.concat([
    Buffer.from([TAG_COMPOUND]),
    encodeString(''),
    ...entries,
    Buffer.from([TAG_END]),
  ])
}
