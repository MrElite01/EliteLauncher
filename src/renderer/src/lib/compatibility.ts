import type { Instance, InspectedDropFile, LoaderType } from '@shared/types/instance'
import type { ModrinthSearchHit, ResourceKind, ResourceVersion } from '@shared/types/modrinth'
import type { Translate, TranslationKey } from '../i18n'
import { LOADER_LABELS } from './loaders'

/** Минимум данных о версии, нужный для проверки совместимости. */
export type CompatibilitySubject = Pick<Instance, 'loader' | 'mcVersion'>

export interface CompatibilityCheck {
  compatible: boolean
  reason?: string
}

/**
 * Какие загрузчики модов принимает версия.
 * Quilt запускает Fabric-моды, остальные — только свои.
 */
const ACCEPTED_MOD_LOADERS: Record<LoaderType, string[]> = {
  vanilla: [],
  fabric: ['fabric'],
  quilt: ['fabric', 'quilt'],
  forge: ['forge'],
  neoforge: ['neoforge'],
}

export function acceptedModLoaders(loader: LoaderType): string[] {
  return ACCEPTED_MOD_LOADERS[loader]
}

/** Пустой/неизвестный загрузчик мода считаем совместимым. */
export function isModLoaderAccepted(loader: LoaderType, modLoader?: string | null): boolean {
  const normalized = modLoader?.trim().toLowerCase() ?? ''
  if (!normalized) return true
  return acceptedModLoaders(loader).includes(normalized)
}

function loaderDisplayName(loader: string, t: Translate): string {
  const key = (LOADER_LABELS as Record<string, TranslationKey | undefined>)[loader]
  return key ? t(key) : loader
}

function sameGameVersion(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase()
}

/**
 * Проверка версии ресурса из библиотеки: загрузчик (для модов и сборок)
 * и версия Minecraft, если источник отдал метаданные.
 */
export function resourceVersionCompatibility(
  version: ResourceVersion,
  instance: CompatibilitySubject,
  kind: ResourceKind,
  t: Translate,
): CompatibilityCheck {
  if (kind === 'mod' || kind === 'modpack') {
    const loaders = version.loaders.map((value) => value.trim().toLowerCase()).filter(Boolean)
    if (loaders.length > 0) {
      const accepted = acceptedModLoaders(instance.loader)
      if (!loaders.some((loader) => accepted.includes(loader))) {
        return {
          compatible: false,
          reason:
            instance.loader === 'vanilla'
              ? t('drop.reasonNoLoader')
              : t('drop.reasonLoaderMismatch', {
                  modLoader: version.loaders.join(', '),
                  instanceLoader: loaderDisplayName(instance.loader, t),
                }),
        }
      }
    }
  }

  if (instance.mcVersion && version.gameVersions.length > 0) {
    if (!version.gameVersions.some((value) => sameGameVersion(value, instance.mcVersion))) {
      return {
        compatible: false,
        reason: t('mods.reasonNoVersion', { version: instance.mcVersion }),
      }
    }
  }

  return { compatible: true }
}

const KNOWN_MOD_LOADERS = new Set(['fabric', 'forge', 'quilt', 'neoforge'])

/**
 * Совместимость результата поиска Modrinth: версия Minecraft и теги
 * загрузчиков (Modrinth кладёт их в categories вместе с остальными тегами).
 */
export function searchHitCompatibility(
  hit: Pick<ModrinthSearchHit, 'versions' | 'categories'>,
  instance: CompatibilitySubject,
  t: Translate,
): CompatibilityCheck {
  const loaders = hit.categories
    .map((value) => value.trim().toLowerCase())
    .filter((value) => KNOWN_MOD_LOADERS.has(value))
  if (loaders.length > 0) {
    const accepted = acceptedModLoaders(instance.loader)
    if (!loaders.some((loader) => accepted.includes(loader))) {
      return {
        compatible: false,
        reason:
          instance.loader === 'vanilla'
            ? t('drop.reasonNoLoader')
            : t('drop.reasonLoaderMismatch', {
                modLoader: loaders.map((loader) => loaderDisplayName(loader, t)).join(', '),
                instanceLoader: loaderDisplayName(instance.loader, t),
              }),
      }
    }
  }

  if (instance.mcVersion && hit.versions.length > 0) {
    if (!hit.versions.some((value) => sameGameVersion(value, instance.mcVersion))) {
      return {
        compatible: false,
        reason: t('mods.reasonNoVersion', { version: instance.mcVersion }),
      }
    }
  }

  return { compatible: true }
}

/**
 * Проверка перетаскиваемого файла для конкретной версии.
 * Загрузчик важен только модам; ресурспаки и шейдеры проверяются по формату/типу.
 */
export function dropFileCompatibility(
  file: Pick<
    InspectedDropFile,
    | 'kind'
    | 'sourceLoader'
    | 'versionCompatible'
    | 'requiredMcVersion'
    | 'bridgeLoader'
    | 'packFormatCompatible'
    | 'packFormat'
    | 'expectedPackFormat'
    | 'inspectionError'
  >,
  instance: CompatibilitySubject,
  t: Translate,
): CompatibilityCheck {
  if (file.inspectionError) return { compatible: false, reason: file.inspectionError }
  if (file.kind === 'unknown') return { compatible: false, reason: t('drop.reasonUnknown') }

  if (file.kind === 'resourcepack') {
    if (file.packFormatCompatible === false) {
      return {
        compatible: false,
        reason: t('drop.reasonPackFormat', {
          format: file.packFormat ?? '?',
          expected: file.expectedPackFormat ?? '?',
        }),
      }
    }
    return { compatible: true }
  }

  // Шейдеры не зависят от загрузчика модов: шейдерный мод ставится отдельно.
  if (file.kind === 'shader') return { compatible: true }

  const loaderCheck = dropFileLoaderCompatibility(file, instance, t)
  if (!loaderCheck.compatible) return loaderCheck

  if (file.versionCompatible === false) {
    return {
      compatible: false,
      reason: t('drop.reasonVersion', {
        version: file.requiredMcVersion || instance.mcVersion,
      }),
    }
  }

  return { compatible: true }
}

/**
 * Проверка совместимости загрузчика мода с версией Minecraft.
 * Используется там, где показываются только предупреждения о загрузчике.
 */
export function dropFileLoaderCompatibility(
  file: Pick<InspectedDropFile, 'kind' | 'sourceLoader' | 'bridgeLoader'>,
  instance: CompatibilitySubject,
  t: Translate,
): CompatibilityCheck {
  if (file.kind !== 'mod') return { compatible: true }
  if (instance.loader === 'vanilla') {
    return { compatible: false, reason: t('drop.reasonNoLoader') }
  }

  const sourceLoader = file.sourceLoader?.trim().toLowerCase() ?? ''
  if (!sourceLoader) return { compatible: true }

  // Fabric-мод на Forge/NeoForge запускается через Sinytra Connector.
  const bridgeAllowed =
    Boolean(file.bridgeLoader) &&
    sourceLoader === 'fabric' &&
    (instance.loader === 'forge' || instance.loader === 'neoforge')
  if (!bridgeAllowed && !isModLoaderAccepted(instance.loader, sourceLoader)) {
    return {
      compatible: false,
      reason: t('drop.reasonLoaderMismatch', {
        modLoader: loaderDisplayName(sourceLoader, t),
        instanceLoader: loaderDisplayName(instance.loader, t),
      }),
    }
  }

  return { compatible: true }
}
