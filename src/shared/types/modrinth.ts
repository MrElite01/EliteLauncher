import type { Language } from '../constants'
import type { LoaderType } from './instance'

export interface ModrinthSearchHit {
  projectId: string
  slug: string
  title: string
  description: string
  author: string
  downloads: number
  iconUrl?: string
  categories: string[]
  versions: string[]
  clientSide?: string
  serverSide?: string
}

export interface ModrinthSearchRequest {
  query: string
  /** Пусто — искать без фильтра по версии Minecraft. */
  mcVersions?: string[]
  /** Пусто — искать без фильтра по загрузчику. */
  loaders?: LoaderType[]
  limit?: number
  offset?: number
}

export interface ModrinthSearchResponse {
  hits: ModrinthSearchHit[]
  totalHits: number
  offset: number
  limit: number
}

export type ModInstallStage = 'resolving' | 'downloading' | 'done' | 'cancelled'

export interface ModInstallProgress {
  instanceId: string
  projectId: string
  title: string
  stage: ModInstallStage
  /** Общий прогресс установки 0..100. */
  percent: number
  detail?: string
  installedFiles: number
  totalFiles: number
  /** Сколько байт уже скачано (может быть неизвестно на этапе поиска версий). */
  downloadedBytes?: number
  /** Общий размер загрузки в байтах, если источник его отдал. */
  totalBytes?: number
  /** Скачивание приостановлено пользователем. */
  paused?: boolean
}

export interface ModInstalledFile {
  projectId: string
  title: string
  fileName: string
}

export interface ModInstallSkip {
  projectId?: string
  title?: string
  reason: string
}

export interface ModInstallResult {
  installed: ModInstalledFile[]
  skipped: ModInstallSkip[]
}

export interface ModDependencyCheck {
  projectId: string
  title: string
  compatible: boolean
  reason?: string
}

export interface ModCompatibilityResult {
  projectId: string
  title: string
  instanceId: string
  instanceName: string
  mcVersion: string
  loader: LoaderType
  compatible: boolean
  reason?: string
  /** Имя уже установленного файла, если мод найден в папке mods. */
  duplicate?: string
  dependencies: ModDependencyCheck[]
}

export interface ModInstallOptions {
  /** Установить последнюю версию, даже если она не заявлена для этой MC/загрузчика. */
  force?: boolean
  /** Установить конкретную версию, выбранную пользователем в библиотеке. */
  versionId?: string
  /** Название мода для карточки фоновой загрузки. */
  title?: string
}

/** Мод, сохранённый в избранном или на главном экране. */
export interface ModLibraryEntry extends ModrinthSearchHit {
  addedAt: number
}

export interface ModLibrarySnapshot {
  favorites: ModLibraryEntry[]
  pinned: ModLibraryEntry[]
}

/* ─────────────────────────── Библиотека ресурсов ─────────────────────────── */

/** Откуда берётся ресурс. */
export const RESOURCE_SOURCES = ['modrinth', 'curseforge'] as const
export type ResourceSource = (typeof RESOURCE_SOURCES)[number]

/**
 * Тип ресурса. Совпадает с папками .minecraft; «modpack» — сборка,
 * которая разворачивается в текущую версию вместе с overrides.
 */
export const RESOURCE_KINDS = ['mod', 'resourcepack', 'shader', 'modpack'] as const
export type ResourceKind = (typeof RESOURCE_KINDS)[number]

export interface ResourceSearchRequest {
  source: ResourceSource
  kind: ResourceKind
  query: string
  /** Пусто — без фильтра по версии Minecraft. */
  mcVersions?: string[]
  /** Пусто — без фильтра по загрузчику. */
  loaders?: LoaderType[]
  /** Язык лаунчера для локализации описаний и категорий. */
  language?: Language
  limit?: number
  offset?: number
}

/** Универсальный результат поиска для Modrinth и CurseForge. */
export interface ResourceSearchHit {
  source: ResourceSource
  kind: ResourceKind
  projectId: string
  slug: string
  title: string
  description: string
  author: string
  downloads: number
  iconUrl?: string
  categories: string[]
  gameVersions: string[]
  /** ISO-дата последнего обновления, если источник её отдаёт. */
  updatedAt?: string
}

export interface ResourceSearchResponse {
  hits: ResourceSearchHit[]
  totalHits: number
  offset: number
  limit: number
}

/** Конкретная версия ресурса для выбора в библиотеке. */
export interface ResourceVersion {
  id: string
  /** Отображаемое название версии. */
  name: string
  versionNumber: string
  gameVersions: string[]
  loaders: string[]
  downloads: number
  /** ISO-дата публикации. */
  publishedAt?: string
  fileName: string
  fileSize?: number
  /** SHA1 из метаданных источника, если он его отдал. */
  sha1?: string
  /** Прямая ссылка, если источник её сразу отдаёт. */
  downloadUrl?: string
}

/** Что пользователь отметил галочкой и собирается установить. */
export interface ResourceInstallSelection {
  source: ResourceSource
  kind: ResourceKind
  projectId: string
  title: string
  versionId: string
  /** Иконка проекта — сохраняется в сборке для вкладки «Сборки». */
  iconUrl?: string
}

/** Фоновая загрузка, пережившая перезапуск лаунчера: её можно продолжить. */
export interface PendingResourceDownload {
  instanceId: string
  projectId: string
  title: string
  stage: ModInstallStage
  percent: number
  detail?: string
  installedFiles: number
  totalFiles: number
  downloadedBytes?: number
  totalBytes?: number
  updatedAt: number
  /** Исходные данные выбора, чтобы возобновить установку после перезапуска. */
  selection: ResourceInstallSelection
}

export interface ResourceInstalledFile {
  source: ResourceSource
  kind: ResourceKind
  projectId: string
  title: string
  fileName: string
}

export interface ResourceInstallResult {
  installed: ResourceInstalledFile[]
  skipped: ModInstallSkip[]
}

/** Мод, который добавляет в игру раздел шейдеров. */
export const SHADER_LOADER_KINDS = ['iris', 'oculus', 'optifine'] as const
export type ShaderLoaderKind = (typeof SHADER_LOADER_KINDS)[number]

export type ShaderLoaderResult =
  | {
      ok: true
      loader?: ShaderLoaderKind
      /** Имена установленных файлов. */
      installed: string[]
    }
  | {
      ok: false
      /** Имена установленных файлов (может быть пусто). */
      installed: string[]
      reason: string
    }

/** Шейдерный мод, который можно предложить установить в библиотеке. */
export interface ShaderLoaderOption {
  loader: ShaderLoaderKind
  available: boolean
}
