import type { LoaderType } from '@shared/types/instance'
import { LOADER_TYPES } from '@shared/types/instance'

/**
 * Единая таблица соответствия загрузчиков для Modrinth и CurseForge.
 * Quilt запускает Fabric-моды, поэтому для него принимаются оба варианта.
 */
export function acceptedModLoaders(loader: LoaderType | undefined): string[] | null {
  if (!loader || loader === 'vanilla') return null
  if (loader === 'quilt') return ['quilt', 'fabric']
  return [loader]
}

export function supportsLoaderFilter(kind: string): boolean {
  return kind === 'mod' || kind === 'modpack'
}

/** Нормализует название загрузчика из метаданных/ответа API. */
export function normalizeLoaderToken(value: unknown): LoaderType | null {
  if (typeof value !== 'string') return null
  const token = value
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ')
  if (!token) return null
  switch (token) {
    case 'vanilla':
    case 'minecraft':
      return 'vanilla'
    case 'fabric':
      return 'fabric'
    case 'forge':
    case 'minecraftforge':
      return 'forge'
    case 'quilt':
      return 'quilt'
    case 'neoforge':
    case 'neo forge':
      return 'neoforge'
    default:
      return null
  }
}

export function normalizeLoaderTokens(values: readonly unknown[]): LoaderType[] {
  const result = new Set<LoaderType>()
  for (const value of values) {
    const loader = normalizeLoaderToken(value)
    if (loader && loader !== 'vanilla') result.add(loader)
  }
  return [...result]
}

export function isModLoaderCompatible(
  versionLoaders: readonly string[],
  instanceLoader: LoaderType,
): boolean {
  const accepted = acceptedModLoaders(instanceLoader)
  if (!accepted) return false
  const acceptedSet = new Set(accepted)
  for (const value of versionLoaders) {
    const loader = normalizeLoaderToken(value)
    if (loader && loader !== 'vanilla' && acceptedSet.has(loader)) return true
  }
  return false
}

export function loaderFacetCategories(loaders: readonly LoaderType[]): string[] {
  const categories = new Set<string>()
  for (const loader of loaders) {
    const accepted = acceptedModLoaders(loader)
    if (!accepted) continue
    for (const value of accepted) categories.add(value)
  }
  return [...categories]
}

const CURSEFORGE_LOADER_IDS: Record<Exclude<LoaderType, 'vanilla'>, number> = {
  forge: 1,
  fabric: 4,
  quilt: 5,
  neoforge: 6,
}

export function curseForgeLoaderId(loader: LoaderType | undefined): number | undefined {
  if (!loader || loader === 'vanilla') return undefined
  // Для Quilt подходят и Quilt-, и Fabric-моды, поэтому серверный фильтр
  // по одному ID отбросил бы половину подходящих проектов.
  if (loader === 'quilt') return undefined
  return CURSEFORGE_LOADER_IDS[loader]
}

export function curseForgeAcceptedLoaderIds(loader: LoaderType | undefined): number[] {
  const accepted = acceptedModLoaders(loader)
  if (!accepted) return []
  const result: number[] = []
  for (const value of accepted) {
    if (value === 'vanilla') continue
    const id = CURSEFORGE_LOADER_IDS[value as Exclude<LoaderType, 'vanilla'>]
    if (id !== undefined) result.push(id)
  }
  return result
}

export function loaderFromCurseForgeId(value: unknown): LoaderType | null {
  const id = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (!Number.isFinite(id)) return null
  for (const loader of LOADER_TYPES) {
    if (loader === 'vanilla') continue
    if (CURSEFORGE_LOADER_IDS[loader] === id) return loader
  }
  return null
}

export function isKnownLoader(value: unknown): value is LoaderType {
  return typeof value === 'string' && (LOADER_TYPES as readonly string[]).includes(value)
}
