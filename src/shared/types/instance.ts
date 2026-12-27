/**
 * Типы инстансов. Источник истины — файловая система:
 * instances/<id>/instance.cfg + .minecraft/versions/<ver>/<ver>.json.
 *
 * На этапе 3 типы заполняет main/instances/instanceScanner.ts.
 */

export const LOADER_TYPES = ['vanilla', 'fabric', 'forge', 'quilt', 'neoforge'] as const
export type LoaderType = (typeof LOADER_TYPES)[number]
export type ModLoaderType = Exclude<LoaderType, 'vanilla'>

/** Отображаемые названия загрузчиков. Совпадают в русской и английской локали. */
export const LOADER_DISPLAY_NAMES: Record<LoaderType, string> = {
  vanilla: 'Vanilla',
  fabric: 'Fabric',
  forge: 'Forge',
  quilt: 'Quilt',
  neoforge: 'NeoForge',
}

/**
 * Название версии по умолчанию: для Vanilla — просто версия Minecraft,
 * для остальных — версия с загрузчиком, например «1.20.1 Forge».
 */
export function defaultInstanceName(mcVersion: string, loader: LoaderType): string {
  return loader === 'vanilla' ? mcVersion : `${mcVersion} ${LOADER_DISPLAY_NAMES[loader]}`
}

/**
 * true, если название выглядит автоматическим (пользователь его не переименовывал).
 * Нужно, чтобы при смене или удалении загрузчика название обновлялось само.
 */
export function isDefaultInstanceName(name: string, mcVersion: string): boolean {
  if (name === mcVersion) return true
  return LOADER_TYPES.some(
    (loader) => loader !== 'vanilla' && name === `${mcVersion} ${LOADER_DISPLAY_NAMES[loader]}`,
  )
}

export interface LoaderSupportInfo {
  mcVersion: string
  supported: Record<ModLoaderType, boolean>
}

export const INSTANCE_FILTERS = [
  'all',
  'vanilla',
  'fabric',
  'forge',
  'quilt',
  'neoforge',
  'modpack',
] as const
export type InstanceFilter = (typeof INSTANCE_FILTERS)[number]

export const INSTANCE_SORTS = ['custom', 'name', 'lastLaunch', 'mods'] as const
export type InstanceSort = (typeof INSTANCE_SORTS)[number]

/** Проблема совместимости мода. Заполняется на этапе 6. */
export interface ModIssue {
  file: string
  reason: string
  severity: 'warning' | 'error'
  /** true, если пользователь добавил мод через «Всё равно добавить». */
  forced?: boolean
}

export interface InstanceGroup {
  id: string
  name: string
  order: number
}

export const LOADER_INSTALL_STAGES = [
  'preparing',
  'downloading',
  'installing',
  'finalizing',
] as const
export type LoaderInstallStage = (typeof LOADER_INSTALL_STAGES)[number]

export interface LoaderInstallProgress {
  /** id инстанса или 'create' во время создания новой версии. */
  taskId: string
  loader: LoaderType
  stage: LoaderInstallStage
  percent: number
  detail?: string
}

export interface Instance {
  id: string
  name: string
  mcVersion: string
  loader: LoaderType
  loaderVersion?: string
  /** OptiFine из отдельного профиля версии (например, 1.12.2_HD_U_G5). */
  optifineVersion?: string
  /** Ключ иконки из instance.cfg (iconKey). */
  iconKey?: string
  /** Пользовательская группа. Пусто — «Без группы». */
  groupId?: string
  modsCount: number
  /** Игровые файлы (client.jar и version.json) уже скачаны. */
  installed: boolean
  /** Имена .jar файлов в .minecraft/mods. Заполняется сканером. */
  modFiles?: string[]
  /** Имена файлов в .minecraft/shaderpacks. */
  shaderFiles?: string[]
  /** Имена файлов в .minecraft/resourcepacks. */
  resourcePackFiles?: string[]
  sizeBytes?: number
  /** Когда была установлена версия инстанса (Unix ms). */
  installedAt?: number
  /** Порядок карточки в сетке. Хранится в instance.cfg на этапе 3. */
  order: number
  modpackId?: string
  /** Инстанс добавлен через импорт архива сборки. */
  imported?: boolean
  lastLaunch?: number
  playtimeSeconds: number
  running: boolean
  modIssues: ModIssue[]

  /** Настройки инстанса. На этапе 3 читаются из instance.cfg. */
  minMemoryMb?: number
  maxMemoryMb?: number
  javaPath?: string
  jvmArgs?: string

  /** Дополнительные аргументы игры (после стандартных). */
  gameArgs?: string
  /** Скрывать лаунчер, пока игра запущена. Не задано — глобальная настройка. */
  hideLauncherOnLaunch?: boolean
  /** Закрывать лаунчер после выхода из игры. Не задано — глобальная настройка. */
  closeOnGameExit?: boolean
  /** Запускать игру на весь экран. Не задано — глобальная настройка. */
  fullscreen?: boolean
  /** Ширина окна игры. Не задано — глобальная настройка. */
  gameWidth?: number
  /** Высота окна игры. Не задано — глобальная настройка. */
  gameHeight?: number
}

/** Мир (папка в .minecraft/saves). */
export interface InstanceWorld {
  /** Имя папки внутри saves. */
  folder: string
  name: string
  /** Время последней игры (Unix ms), если удалось прочитать level.dat. */
  lastPlayed?: number
  sizeBytes: number
  modified: number
}

/** Результат импорта карт (папок или ZIP-архивов). */
export interface ImportWorldsResult {
  /** Названия добавленных миров. */
  imported: string[]
  worlds: InstanceWorld[]
  /** Ошибки отдельных путей, если часть карт добавить не удалось. */
  failed?: Array<{ path: string; reason: string }>
}

/** Разделение перетащенных путей на миры и остальные файлы. */
export interface WorldPathClassification {
  worlds: string[]
  others: string[]
}

/** Сервер из .minecraft/servers.dat. */
export interface InstanceServer {
  name: string
  ip: string
  /** base64 PNG из servers.dat. */
  icon?: string
  /** 0/1 — значение как в servers.dat; boolean оставлен для совместимости UI. */
  hidden?: boolean | 0 | 1
  /** 0 — спрашивать, 1 — включено, 2 — отключено (как в servers.dat). */
  acceptTextures?: boolean | 0 | 1 | 2
  /**
   * Комбинация для запуска версии с этим сервером. Хранится не в servers.dat,
   * а в отдельном файле лаунчера, чтобы игра её не затирала.
   */
  hotkey?: string
}

/** Сервер с назначенной горячей клавишей — для обработчика клавиатуры. */
export interface InstanceServerHotkey {
  instanceId: string
  instanceName: string
  name: string
  ip: string
  hotkey: string
}

/** Снимок экрана из .minecraft/screenshots. */
export interface InstanceScreenshot {
  name: string
  size: number
  modified: number
  width?: number
  height?: number
  /** Уменьшенная копия в виде data URL. */
  thumb: string
}

export interface CreateInstanceInput {
  name: string
  mcVersion: string
  /** Загрузчик, который нужно накатить поверх ванильной версии. */
  loader: LoaderType
  /** Конкретная версия загрузчика. Пусто — выбрать актуальную. */
  loaderVersion?: string
  /** Slugs модов оптимизации для Modrinth (только Fabric/Quilt). */
  optimizationMods?: string[]
  /** Значок новой версии. Пусто — взять значок по умолчанию из настроек. */
  iconKey?: string
}

/** Что перенести в копию версии. */
export interface CopyInstanceOptions {
  /** Название копии. Пусто — «<имя> (копия)». */
  name?: string
  /** Группа копии. Пусто — без группы. */
  groupId?: string
  copyPlaytime: boolean
  copySaves: boolean
  copyOptions: boolean
  copyResourcePacks: boolean
  copyScreenshots: boolean
  copyShaderPacks: boolean
  copyServers: boolean
  copyMods: boolean
}

export interface CreateShortcutInput {
  instanceId: string
  name: string
  /** Папка для ярлыка. Пусто — рабочий стол. */
  directory?: string
  /** Аккаунт, который нужно использовать вместо активного. */
  accountId?: string
  /** Сервер, к которому подключиться при запуске. */
  server?: string
  /** PNG-иконка ярлыка (data URL). Пусто — иконка лаунчера. */
  iconDataUrl?: string
}

export const CONTENT_KINDS = ['mod', 'shader', 'resourcepack'] as const
export type ContentKind = (typeof CONTENT_KINDS)[number]
export type DetectedKind = ContentKind | 'unknown'

export interface InstanceContentFile {
  name: string
  size: number
  /** Иконка из архива (data URL), если удалось её найти. */
  icon?: string
  /** Сборка, в которую входит файл. Пусто — обычный файл версии. */
  buildId?: string
  /** Название этой сборки для подписи в списке. */
  buildName?: string
}

/** Установленные файлы версии по папкам .minecraft. */
export interface InstanceContentListing {
  mod: InstanceContentFile[]
  shader: InstanceContentFile[]
  resourcepack: InstanceContentFile[]
}

export interface DuplicateInfo {
  folder: string
  existingFile: string
  identifier: string
}

export interface DroppedFileInfo {
  kind: DetectedKind
  fileName: string
  /** Загрузчик, для которого собран мод (по metadata внутри архива). */
  sourceLoader?: LoaderType
  /** Версия/диапазон Minecraft из метаданных мода. */
  requiredMcVersion?: string
  /** Результат проверки версии Minecraft; undefined — проверить не удалось. */
  versionCompatible?: boolean
  /** Внутренний ID мода. */
  modId?: string
  shaderName?: string
  /** Для шейдеров: установлен ли Iris. */
  shaderIrisMissing?: boolean
  packName?: string
  packFormat?: number
  expectedPackFormat?: number
  packFormatCompatible?: boolean
  duplicate?: DuplicateInfo
  /** Fabric-мод запускается на Forge/NeoForge через Sinytra Connector. */
  bridgeLoader?: boolean
  /** Ошибка проверки файла (например, повреждённый или недоступный архив). */
  inspectionError?: string
}

export interface InspectedDropFile extends DroppedFileInfo {
  /** Абсолютный путь файла для последующего копирования. */
  path: string
}

export interface ImportFileEntry {
  path: string
  kind: ContentKind
  /** true — пользователь выбрал «Всё равно установить». */
  forced?: boolean
  /** Причина предупреждения для карточки версии. */
  reason?: string
}

export interface ImportFileResult {
  fileName: string
  folder: string
}

export interface ImportFilesResult {
  items: ImportFileResult[]
}

/** Тип файла внутри сборки. */
export type BuildFileKind =
  'mod' | 'shader' | 'resourcepack' | 'config' | 'script' | 'root' | 'saves'

export interface BuildFileEntry {
  /** Путь относительно .minecraft, например mods/foo.jar. */
  path: string
  kind: BuildFileKind
  size: number
}

/** Импортированная сборка модов/ресурсов внутри одной версии. */
export interface InstanceBuild {
  id: string
  name: string
  createdAt: number
  enabled: boolean
  files: BuildFileEntry[]
  /** Иконка проекта из библиотеки ресурсов. */
  iconUrl?: string
  /** Файлы, которые уже были в версии или пропущены при импорте сборки. */
  skipped?: string[]
}

/** Результат проверки перетаскивания папки/набора файлов. */
export interface SmartDropInspection {
  /** true — это сборка, false — обычные моды/файлы. */
  isBuild: boolean
  name: string
  totalFiles: number
  /** Проверенные .jar моды (для модалки совместимости). */
  mods: InspectedDropFile[]
}

export type BuildProgressStage = 'preparing' | 'installing'

/** Прогресс подготовки и установки сборки (показывается отдельным окном). */
export interface BuildProgress {
  /** Идентификатор операции, выданный renderer-ом. */
  taskId: string
  instanceId: string
  /** Название сборки, если уже известно. */
  buildName?: string
  stage: BuildProgressStage
  percent: number
  /** Текущий файл или этап. */
  detail?: string
  /** Установка приостановлена пользователем. */
  paused?: boolean
}

export type InstancePatch = Partial<
  Pick<
    Instance,
    | 'name'
    | 'mcVersion'
    | 'loader'
    | 'loaderVersion'
    | 'iconKey'
    | 'groupId'
    | 'order'
    | 'modpackId'
    | 'installedAt'
    | 'modFiles'
    | 'shaderFiles'
    | 'resourcePackFiles'
    | 'lastLaunch'
    | 'playtimeSeconds'
    | 'running'
    | 'modIssues'
    | 'minMemoryMb'
    | 'maxMemoryMb'
    | 'javaPath'
    | 'jvmArgs'
    | 'gameArgs'
    | 'hideLauncherOnLaunch'
    | 'closeOnGameExit'
    | 'fullscreen'
    | 'gameWidth'
    | 'gameHeight'
  >
>

/** Порядок секций в режиме «Все». */
export const LOADER_ORDER: LoaderType[] = ['vanilla', 'fabric', 'forge', 'quilt', 'neoforge']

/** Цветовые маркеры загрузчиков в приглушённой янтарной палитре. */
export const LOADER_COLORS: Record<LoaderType, string> = {
  vanilla: '#a3a3a3',
  fabric: '#d97706',
  forge: '#b45309',
  quilt: '#ca8a04',
  neoforge: '#f59e0b',
}
