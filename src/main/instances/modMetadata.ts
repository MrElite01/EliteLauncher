import fs from 'node:fs/promises'
import path from 'node:path'
import zlib from 'node:zlib'
import { nativeImage } from 'electron'
import type { ContentKind, DetectedKind, LoaderType } from '@shared/types/instance'

export interface ZipEntryInfo {
  name: string
  compressionMethod: number
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
}

export interface ModMetadataVariant {
  loader?: LoaderType
  mcRange?: string
  /** Старый mcmod.info: Forge 1.12.2 и ниже не проверяет mcversion строго. */
  legacy?: boolean
}

export interface ModMetadata {
  id: string
  loader?: LoaderType
  mcRange?: string
  /** Несколько вариантов метаданных в одном jar (Forge + NeoForge). */
  variants?: ModMetadataVariant[]
}

export interface PackMetadata {
  name?: string
  packFormat?: number
  supportedFormats?: number[]
}

export interface ShaderMetadata {
  name: string
}

export interface ContentMetadata {
  mod?: ModMetadata
  pack?: PackMetadata
  shader?: ShaderMetadata
}

const metadataCache = new Map<
  string,
  { mtimeMs: number; size: number; metadata: ContentMetadata }
>()

const PACK_FORMAT_TABLE: Array<[string, number]> = [
  ['1.6.1', 1],
  ['1.9', 2],
  ['1.11', 3],
  ['1.13', 4],
  ['1.15', 5],
  ['1.16.2', 6],
  ['1.17', 7],
  ['1.18', 8],
  ['1.19', 9],
  ['1.19.3', 12],
  ['1.19.4', 13],
  ['1.20', 15],
  ['1.20.2', 18],
  ['1.20.3', 22],
  ['1.20.5', 32],
  ['1.21', 34],
  ['1.21.2', 42],
  ['1.21.4', 46],
  ['1.21.5', 55],
  ['1.21.6', 63],
  ['1.21.7', 64],
  ['1.21.8', 64],
]

export async function readContentMetadata(filePath: string): Promise<ContentMetadata> {
  const stat = await fs.stat(filePath).catch(() => null)
  if (!stat) return {}

  const cached = metadataCache.get(filePath)
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.metadata
  }

  const metadata = stat.isDirectory()
    ? await inspectDirectory(filePath)
    : await inspectArchive(filePath)

  metadataCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, metadata })
  return metadata
}

export async function readContentIdentity(filePath: string, kind: DetectedKind): Promise<string> {
  const metadata = await readContentMetadata(filePath)
  if (kind === 'mod') return metadata.mod?.id || basename(filePath)
  if (kind === 'shader') return metadata.shader?.name || basename(filePath)
  if (kind === 'resourcepack') return metadata.pack?.name || basename(filePath)
  return metadata.mod?.id || metadata.pack?.name || metadata.shader?.name || basename(filePath)
}

export async function readZipEntries(filePath: string): Promise<ZipEntryInfo[]> {
  const handle = await fs.open(filePath, 'r')
  try {
    const { size } = await handle.stat()
    if (size < 22) return []

    const tailSize = Math.min(size, 65_557)
    const tail = Buffer.alloc(tailSize)
    await handle.read(tail, 0, tailSize, size - tailSize)

    let eocd = -1
    for (let index = tail.length - 22; index >= 0; index -= 1) {
      if (tail.readUInt32LE(index) === 0x06054b50) {
        eocd = index
        break
      }
    }
    if (eocd < 0) return []

    const entriesCount = tail.readUInt16LE(eocd + 10)
    const centralSize = tail.readUInt32LE(eocd + 12)
    const centralOffset = tail.readUInt32LE(eocd + 16)
    if (
      entriesCount === 0xffff ||
      centralSize === 0xffffffff ||
      centralOffset === 0xffffffff ||
      centralOffset + centralSize > size ||
      centralSize > 20_000_000
    ) {
      return []
    }

    const central = Buffer.alloc(centralSize)
    await handle.read(central, 0, centralSize, centralOffset)

    const entries: ZipEntryInfo[] = []
    let offset = 0
    for (let index = 0; index < entriesCount; index += 1) {
      if (offset + 46 > central.length || central.readUInt32LE(offset) !== 0x02014b50) break
      const compressionMethod = central.readUInt16LE(offset + 10)
      const compressedSize = central.readUInt32LE(offset + 20)
      const uncompressedSize = central.readUInt32LE(offset + 24)
      const nameLength = central.readUInt16LE(offset + 28)
      const extraLength = central.readUInt16LE(offset + 30)
      const commentLength = central.readUInt16LE(offset + 32)
      const localHeaderOffset = central.readUInt32LE(offset + 42)
      const nameStart = offset + 46
      entries.push({
        name: central.toString('utf8', nameStart, nameStart + nameLength),
        compressionMethod,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
      })
      offset = nameStart + nameLength + extraLength + commentLength
    }
    return entries
  } finally {
    await handle.close()
  }
}

export async function readZipEntryText(
  filePath: string,
  targetName: string,
): Promise<string | null> {
  const data = await readZipEntryBytes(filePath, targetName, 5_000_000)
  return data ? data.toString('utf8') : null
}

/** Читает один файл из архива. Нужен для launchwrapper внутри OptiFine. */
export async function readZipEntryBytes(
  filePath: string,
  targetName: string,
  maxBytes = 5_000_000,
): Promise<Buffer | null> {
  const entries = await readZipEntries(filePath)
  const entry = entries.find((item) => item.name.toLowerCase() === targetName.toLowerCase())
  if (!entry) return null
  if (entry.compressedSize > maxBytes || entry.uncompressedSize > maxBytes) return null

  const handle = await fs.open(filePath, 'r')
  try {
    const local = Buffer.alloc(30)
    await handle.read(local, 0, 30, entry.localHeaderOffset)
    if (local.readUInt32LE(0) !== 0x04034b50) return null
    const nameLength = local.readUInt16LE(26)
    const extraLength = local.readUInt16LE(28)
    const dataStart = entry.localHeaderOffset + 30 + nameLength + extraLength
    const compressed = Buffer.alloc(entry.compressedSize)
    await handle.read(compressed, 0, entry.compressedSize, dataStart)

    if (entry.compressionMethod === 0) return compressed
    if (entry.compressionMethod === 8) {
      // Ограничиваем размер распакованных данных: подменённый заголовок
      // архива не должен позволять «раздуть» ответ больше maxBytes.
      const inflated = zlib.inflateRawSync(compressed, { maxOutputLength: maxBytes })
      return inflated.length <= maxBytes ? inflated : null
    }
    return null
  } catch {
    return null
  } finally {
    await handle.close()
  }
}

const iconCache = new Map<string, { mtimeMs: number; size: number; icon: string | null }>()

/**
 * Достаёт иконку ресурса из его архива и возвращает её как компактный
 * data URL. Для модов используются logoFile/icon из метаданных, для
 * ресурспаков — pack.png, для шейдеров — shaderpack.png/icon.png.
 */
export async function readContentIconDataUrl(
  filePath: string,
  kind: ContentKind,
): Promise<string | null> {
  const stat = await fs.stat(filePath).catch(() => null)
  if (!stat?.isFile()) return null

  const cached = iconCache.get(filePath)
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.icon
  }

  const icon = await inspectContentIcon(filePath, kind).catch(() => null)
  iconCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, icon })
  return icon
}

async function inspectContentIcon(filePath: string, kind: ContentKind): Promise<string | null> {
  const entries = await readZipEntries(filePath).catch(() => [])
  if (entries.length === 0) return null

  const normalized = new Map<string, string>()
  for (const entry of entries) {
    const name = entry.name.replaceAll('\\', '/').replace(/^\.?\//, '')
    const key = name.toLowerCase()
    if (!normalized.has(key)) normalized.set(key, name)
  }

  const candidates: string[] = []
  const add = (value: unknown): void => {
    const iconPath = iconPathFromValue(value)
    if (iconPath) candidates.push(iconPath.replaceAll('\\', '/').replace(/^\.?\//, ''))
  }

  if (kind === 'mod') {
    if (normalized.has('fabric.mod.json')) {
      add(parseJson(await readZipEntryText(filePath, 'fabric.mod.json'))?.icon)
    }
    if (normalized.has('quilt.mod.json')) {
      const data = parseJson(await readZipEntryText(filePath, 'quilt.mod.json'))
      const loader = data?.quilt_loader as Record<string, unknown> | undefined
      const metadata = loader?.metadata as Record<string, unknown> | undefined
      add(metadata?.icon)
      add(loader?.icon)
      add(data?.icon)
    }
    for (const tomlName of ['meta-inf/mods.toml', 'meta-inf/neoforge.mods.toml']) {
      const entryName = normalized.get(tomlName)
      if (!entryName) continue
      const text = await readZipEntryText(filePath, entryName)
      const logo = /^\s*logoFile\s*=\s*["']([^"']+)["']/im.exec(text ?? '')?.[1]
      if (logo) add(logo)
    }
    if (normalized.has('mcmod.info')) {
      const parsed = parseJson(await readZipEntryText(filePath, 'mcmod.info'))
      const first = Array.isArray(parsed)
        ? (parsed[0] as Record<string, unknown> | undefined)
        : undefined
      const logo = first?.logoFile
      add(logo)
      // В старом mcmod.info путь логотипа часто указан относительно assets/.
      const logoPath = iconPathFromValue(logo)
        ?.replaceAll('\\', '/')
        .replace(/^\.?\//, '')
      if (logoPath) candidates.push(`assets/${logoPath}`)
    }

    const metadata = await readModMetadataFromEntries(filePath, entries)
    const id = metadata?.id?.toLowerCase()
    if (id) {
      for (const name of [`assets/${id}/icon.png`, `assets/${id}/logo.png`]) {
        const entryName = normalized.get(name)
        if (entryName) candidates.push(entryName)
      }
    }
    candidates.push('logo.png', 'icon.png')
  } else if (kind === 'resourcepack') {
    candidates.push('pack.png')
    for (const [key, name] of normalized) {
      if (/^[^/]+\/pack\.png$/.test(key)) candidates.push(name)
    }
  } else {
    candidates.push('shaderpack.png', 'icon.png', 'logo.png')
    for (const [key, name] of normalized) {
      if (/^[^/]+\/(?:shaderpack|icon|logo)\.png$/.test(key)) candidates.push(name)
    }
  }

  for (const candidate of candidates) {
    const entryName = normalized.get(candidate.toLowerCase())
    if (!entryName) continue
    const data = await readZipEntryBytes(filePath, entryName, 1_500_000)
    if (!data || data.length === 0) continue
    const url = imageDataUrl(data, entryName)
    if (url) return url
  }
  return null
}

function iconPathFromValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const options = Object.entries(value as Record<string, unknown>)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && !!entry[1].trim())
    .sort((left, right) => {
      const leftSize = Number.parseInt(left[0], 10)
      const rightSize = Number.parseInt(right[0], 10)
      if (Number.isFinite(leftSize) && Number.isFinite(rightSize)) return rightSize - leftSize
      return right[0].localeCompare(left[0])
    })
  return options[0]?.[1].trim()
}

function imageDataUrl(data: Buffer, entryName: string): string | null {
  const image = nativeImage.createFromBuffer(data)
  if (image.isEmpty()) {
    if (data.length > 128_000) return null
    const extension = path.extname(entryName).toLowerCase()
    const mime =
      extension === '.jpg' || extension === '.jpeg'
        ? 'image/jpeg'
        : extension === '.gif'
          ? 'image/gif'
          : extension === '.webp'
            ? 'image/webp'
            : 'image/png'
    return `data:${mime};base64,${data.toString('base64')}`
  }

  const { width, height } = image.getSize()
  const maxSide = 64
  const scale = Math.min(1, maxSide / Math.max(width, height, 1))
  const resized =
    scale < 1
      ? image.resize({
          width: Math.max(1, Math.round(width * scale)),
          height: Math.max(1, Math.round(height * scale)),
        })
      : image
  const png = (resized.isEmpty() ? image : resized).toPNG()
  return png.length > 0 ? `data:image/png;base64,${png.toString('base64')}` : null
}

export function matchVersionRange(
  mcVersion: string,
  range: string | undefined,
): boolean | undefined {
  if (!range) return undefined
  const trimmed = range.trim()
  if (!trimmed) return undefined
  if (trimmed === '*' || /^any$/i.test(trimmed)) return true

  const alternatives = trimmed.split('||')
  let sawUnknown = false

  for (const alternative of alternatives) {
    const result = matchRangeAlternative(mcVersion, alternative.trim())
    if (result === true) return true
    if (result === undefined) sawUnknown = true
  }

  return sawUnknown ? undefined : false
}

function matchRangeAlternative(version: string, alternative: string): boolean | undefined {
  if (!alternative) return true

  // Maven-диапазоны: [1.20.1,1.20.2), (,1.20.1], [1.20.1] и их объединения.
  const mavenRanges = [...alternative.matchAll(/[[(][^()[\]{}]*[)\]]/g)].map((match) => match[0])
  if (mavenRanges.length > 0) {
    let sawUnknown = false
    for (const expression of mavenRanges) {
      const result = matchMavenRange(version, expression)
      if (result === true) return true
      if (result === undefined) sawUnknown = true
    }
    return sawUnknown ? undefined : false
  }

  return matchClauseGroup(version, alternative)
}

function matchMavenRange(version: string, expression: string): boolean | undefined {
  const trimmed = expression.trim()

  // [1.20.1] — точная версия.
  const exact = /^\[([^,\]]+)\]$/.exec(trimmed)
  if (exact?.[1]) return matchesExactOrPrefix(version, exact[1].trim())

  const bounds = /^([[(])\s*([^,)\]]*)\s*,\s*([^)\]]*)\s*([)\]])$/.exec(trimmed)
  if (!bounds) return undefined

  const lowerInclusive = bounds[1] === '['
  const lower = bounds[2]?.trim() ?? ''
  const upper = bounds[3]?.trim() ?? ''
  const upperInclusive = bounds[4] === ']'

  if (lower) {
    const comparison = compareVersions(version, lower)
    if (lowerInclusive ? comparison < 0 : comparison <= 0) return false
  }
  if (upper) {
    const comparison = compareVersions(version, upper)
    if (upperInclusive ? comparison > 0 : comparison >= 0) return false
  }
  return true
}

function matchClauseGroup(version: string, group: string): boolean | undefined {
  if (!group) return true

  const tokens = [...group.matchAll(/(>=|<=|>|<|=|~|\^)?\s*(\d+(?:\.\d+)*(?:\.(?:x|X|\*))?)/g)]
  if (tokens.length === 0) return undefined

  // Если остались слова/символы, которые не являются операторами и числами,
  // диапазон неизвестен — не помечаем мод несовместимым.
  const leftover = group
    .replace(/(>=|<=|>|<|=|~|\^)?\s*\d+(?:\.\d+)*(?:\.(?:x|X|\*))?/g, '')
    .replace(/[\s,]/g, '')
  if (leftover) return undefined

  for (const token of tokens) {
    const operator = token[1] ?? '='
    const target = token[2] ?? ''
    if (!target || !matchesClause(version, operator, target)) return false
  }
  return true
}

function matchesClause(version: string, operator: string, target: string): boolean {
  if (/[xX*]$/.test(target)) {
    const prefix = target.replace(/\.(?:x|X|\*)$/, '')
    return matchesExactOrPrefix(version, prefix)
  }
  if (operator === '=') return matchesExactOrPrefix(version, target)

  const comparison = compareVersions(version, target)
  if (operator === '>') return comparison > 0
  if (operator === '>=') return comparison >= 0
  if (operator === '<') return comparison < 0
  if (operator === '<=') return comparison <= 0

  if (operator === '~') {
    if (comparison < 0) return false
    const upper = nextMinor(target)
    return !upper || compareVersions(version, upper) < 0
  }
  if (operator === '^') {
    if (comparison < 0) return false
    const upper = nextMajor(target)
    return !upper || compareVersions(version, upper) < 0
  }
  return false
}

/** Совпадение точной версии или префикса: 1.20 совпадает с 1.20.1. */
function matchesExactOrPrefix(version: string, target: string): boolean {
  const targetParts = target
    .split('.')
    .filter(Boolean)
    .map((part) => Number.parseInt(part, 10))
  if (targetParts.length === 0 || targetParts.some((part) => !Number.isFinite(part))) {
    return false
  }

  const versionParts = version.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0)
  const shared = Math.min(targetParts.length, versionParts.length)
  for (let index = 0; index < shared; index += 1) {
    if (targetParts[index] !== versionParts[index]) return false
  }
  // Если в target больше компонентов, чем в version, недостающие должны быть нулями.
  for (let index = versionParts.length; index < targetParts.length; index += 1) {
    if (targetParts[index] !== 0) return false
  }
  return true
}

export function compareVersions(a: string, b: string): number {
  const left = a.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0)
  const right = b.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0)
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

export function expectedPackFormat(mcVersion: string): number | undefined {
  let result: number | undefined
  for (const [version, format] of PACK_FORMAT_TABLE) {
    if (compareVersions(mcVersion, version) >= 0) result = format
  }
  return result
}

export async function readModMetadataFromEntries(
  filePath: string,
  entries: ZipEntryInfo[],
): Promise<ModMetadata | undefined> {
  const lower = entries.map((entry) => entry.name.toLowerCase())
  const variants: ModMetadataVariant[] = []
  let id: string | undefined

  if (lower.includes('fabric.mod.json')) {
    const text = await readZipEntryText(filePath, 'fabric.mod.json')
    const data = parseJson(text)
    id = id || stringValue(data?.id)
    const depends = data?.depends as Record<string, unknown> | undefined
    variants.push({ loader: 'fabric', mcRange: rangeValue(depends?.minecraft) })
  }

  if (lower.includes('quilt.mod.json')) {
    const text = await readZipEntryText(filePath, 'quilt.mod.json')
    const data = parseJson(text)
    const quiltLoader = data?.quilt_loader as Record<string, unknown> | undefined
    id = id || stringValue(quiltLoader?.id)
    // Quilt хранит зависимости в quilt_loader.depends; старый формат — в корневом depends.
    const depends: unknown = Array.isArray(quiltLoader?.depends)
      ? quiltLoader.depends
      : Array.isArray(data?.depends)
        ? data.depends
        : (quiltLoader?.depends ?? data?.depends)
    let quiltMcRange: string | undefined
    if (Array.isArray(depends)) {
      const minecraft = depends.find(
        (item) =>
          item && typeof item === 'object' && (item as Record<string, unknown>).id === 'minecraft',
      ) as Record<string, unknown> | undefined
      quiltMcRange = rangeValue(minecraft?.versions) ?? rangeValue(minecraft?.version)
    } else if (depends && typeof depends === 'object') {
      quiltMcRange = rangeValue((depends as Record<string, unknown>).minecraft)
    }
    variants.push({ loader: 'quilt', mcRange: quiltMcRange })
  }

  if (lower.includes('meta-inf/mods.toml')) {
    const text = await readZipEntryText(filePath, 'META-INF/mods.toml')
    const metadata = parseForgeMetadata(text, basename(filePath), false)
    id = id || metadata.id
    variants.push({ loader: 'forge', mcRange: metadata.mcRange })
  }

  if (lower.includes('meta-inf/neoforge.mods.toml')) {
    const text = await readZipEntryText(filePath, 'META-INF/neoforge.mods.toml')
    const metadata = parseForgeMetadata(text, basename(filePath), true)
    id = id || metadata.id
    variants.push({ loader: 'neoforge', mcRange: metadata.mcRange })
  }

  if (variants.length === 0 && lower.includes('mcmod.info')) {
    const text = await readZipEntryText(filePath, 'mcmod.info')
    const parsed = parseJson(text)
    const first = Array.isArray(parsed)
      ? (parsed[0] as Record<string, unknown> | undefined)
      : undefined
    id = id || stringValue(first?.modid)
    variants.push({
      loader: 'forge',
      mcRange: stringValue(first?.mcversion) || undefined,
      legacy: true,
    })
  }

  if (variants.length === 0) return undefined

  return {
    id: id || basename(filePath),
    loader: variants[0]?.loader,
    mcRange: variants[0]?.mcRange,
    variants,
  }
}

export function shaderNameFromEntries(entries: ZipEntryInfo[], fileName: string): string {
  for (const entry of entries) {
    const parts = entry.name.replaceAll('\\', '/').split('/')
    const shaderIndex = parts.indexOf('shaders')
    if (shaderIndex > 0 && parts[0]) return parts[0]
    if (shaderIndex === 0) break
  }
  return basename(fileName)
}

export function inferredKindFromEntries(entries: ZipEntryInfo[], extension: string): DetectedKind {
  if (extension === '.jar') return 'mod'

  const lower = entries.map((entry) =>
    entry.name
      .toLowerCase()
      .replaceAll('\\', '/')
      .replace(/^\.\/+/, ''),
  )
  // Шейдерпак кладёт папку shaders в корень архива (иногда внутри одной
  // обёртывающей папки). Путь вида assets/minecraft/shaders/... — это
  // ресурспак, который просто переопределяет шейдеры ванилы/OptiFine/Sodium,
  // и его нельзя путать с шейдерпаком.
  const hasRootShaders = lower.some(
    (entry) => entry.startsWith('shaders/') || /^[^/]+\/shaders\//.test(entry),
  )
  const hasPackMeta = lower.some(
    (entry) => entry === 'pack.mcmeta' || /^[^/]+\/pack\.mcmeta$/.test(entry),
  )

  // pack.mcmeta в корне (или в единственной обёртывающей папке) однозначно
  // указывает на ресурспак, если только в корне нет папки shaders шейдерпака.
  if (hasPackMeta && !hasRootShaders) return 'resourcepack'
  if (hasRootShaders) return 'shader'
  if (hasPackMeta) return 'resourcepack'

  const hasTextures = lower.some(
    (entry) =>
      entry.startsWith('assets/minecraft/textures/') ||
      /^[^/]+\/assets\/minecraft\/textures\//.test(entry),
  )
  if (hasTextures) return 'resourcepack'

  return 'unknown'
}

async function inspectArchive(filePath: string): Promise<ContentMetadata> {
  const extension = path.extname(filePath).toLowerCase()
  if (extension !== '.jar' && extension !== '.zip') return {}

  const entries = await readZipEntries(filePath).catch(() => [])
  if (entries.length === 0) return {}

  const lower = entries.map((entry) => entry.name.toLowerCase())
  const metadata: ContentMetadata = {}

  if (extension === '.jar') {
    metadata.mod = await readModMetadataFromEntries(filePath, entries)
    return metadata
  }

  if (lower.some((entry) => entry.startsWith('shaders/') || entry.includes('/shaders/'))) {
    metadata.shader = { name: shaderNameFromEntries(entries, filePath) }
  }

  const packEntry = entries.find((entry) => {
    const name = entry.name.toLowerCase().replaceAll('\\', '/')
    return name === 'pack.mcmeta' || name.endsWith('/pack.mcmeta')
  })
  if (packEntry) {
    const text = await readZipEntryText(filePath, packEntry.name)
    metadata.pack = parsePackMetadata(text, basename(filePath))
  }

  return metadata
}

async function inspectDirectory(directory: string): Promise<ContentMetadata> {
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => [])
  const names = new Set(entries.map((entry) => entry.name))
  const metadata: ContentMetadata = {}

  if (names.has('shaders')) {
    metadata.shader = { name: path.basename(directory) }
  }

  if (names.has('pack.mcmeta')) {
    const text = await fs.readFile(path.join(directory, 'pack.mcmeta'), 'utf8').catch(() => '')
    metadata.pack = parsePackMetadata(text, path.basename(directory))
  }

  return metadata
}

function parseForgeMetadata(
  text: string | null,
  fallbackId: string,
  neoforge: boolean,
): ModMetadata {
  if (!text) {
    return { id: fallbackId, loader: neoforge ? 'neoforge' : 'forge' }
  }

  const idMatch = /^\s*modId\s*=\s*["']([^"']+)["']/im.exec(text)
  let mcRange: string | undefined

  // Ищем блок зависимости именно для minecraft, а не первый versionRange
  // в файле (у Forge там ещё зависимости от forge и т.д.).
  const blocks = text.split(/\[\[dependencies\.[^\]]+\]\]/i)
  for (const block of blocks) {
    const modId = /modId\s*=\s*["']([^"']+)["']/i.exec(block)?.[1]
    if (modId?.toLowerCase() !== 'minecraft') continue
    const range = /versionRange\s*=\s*["']([^"']+)["']/i.exec(block)?.[1]
    if (range) {
      mcRange = range
      break
    }
  }

  if (!mcRange) {
    mcRange =
      /modId\s*=\s*["']minecraft["'][\s\S]{0,2000}?versionRange\s*=\s*["']([^"']+)["']/i.exec(
        text,
      )?.[1]
  }

  return {
    id: idMatch?.[1] || fallbackId,
    loader: neoforge ? 'neoforge' : 'forge',
    mcRange,
  }
}

function parsePackMetadata(text: string | null, fallbackName: string): PackMetadata {
  const data = parseJson(text)
  const pack = data?.pack as Record<string, unknown> | undefined
  const description = pack?.description
  const name =
    typeof description === 'string'
      ? description
      : description && typeof description === 'object'
        ? stringValue((description as Record<string, unknown>).text) ||
          stringValue((description as Record<string, unknown>).translate)
        : undefined

  const packFormat = numberValue(pack?.pack_format)
  const supportedFormats = parseSupportedFormats(pack?.supported_formats)

  return { name: name || fallbackName, packFormat, supportedFormats }
}

function parseSupportedFormats(value: unknown): number[] | undefined {
  if (Array.isArray(value)) {
    return value.filter((item): item is number => typeof item === 'number')
  }
  if (value && typeof value === 'object') {
    const min = numberValue((value as Record<string, unknown>).min_inclusive)
    const max = numberValue((value as Record<string, unknown>).max_inclusive)
    if (min !== undefined && max !== undefined && max - min <= 50) {
      return Array.from({ length: max - min + 1 }, (_, index) => min + index)
    }
  }
  return undefined
}

function parseJson(text: string | null): Record<string, unknown> | null {
  if (!text) return null
  try {
    const parsed: unknown = JSON.parse(text)
    if (Array.isArray(parsed)) return parsed as unknown as Record<string, unknown>
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function rangeValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const parts = value.filter((item): item is string => typeof item === 'string')
    // В Fabric/Quilt несколько ограничений объединяются через AND.
    return parts.length > 0 ? parts.join(' ') : undefined
  }
  return undefined
}

function basename(filePath: string): string {
  return path.basename(filePath, path.extname(filePath))
}

function nextMinor(version: string): string | null {
  const parts = version.split('.')
  if (parts.length < 2) return null
  return `${parts[0]}.${Number(parts[1]) + 1}.0`
}

function nextMajor(version: string): string | null {
  const parts = version.split('.')
  const major = Number(parts[0])
  if (!Number.isFinite(major)) return null
  return `${major + 1}.0.0`
}
