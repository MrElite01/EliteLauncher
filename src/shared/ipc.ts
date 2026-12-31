import type { AppView } from './constants'
import type {
  AccountsSnapshot,
  ElyAddInput,
  OfflineAccountOptions,
  OfflineAccountResult,
  SkinsSnapshot,
} from './types/account'
import type {
  BuildProgress,
  ContentKind,
  CopyInstanceOptions,
  CreateInstanceInput,
  CreateShortcutInput,
  ImportFileEntry,
  ImportFilesResult,
  ImportWorldsResult,
  InspectedDropFile,
  Instance,
  InstanceBuild,
  InstanceContentListing,
  InstancePatch,
  InstanceScreenshot,
  InstanceServer,
  InstanceServerHotkey,
  InstanceWorld,
  LoaderInstallProgress,
  LoaderSupportInfo,
  LoaderType,
  SmartDropInspection,
  WorldPathClassification,
} from './types/instance'
import type { CustomIcon } from './types/icon'
import type {
  GameExitInfo,
  GameLaunchResult,
  GameLogLine,
  GameProgress,
  JavaDetectionResult,
  MinecraftVersionList,
} from './types/minecraft'
import type {
  ModCompatibilityResult,
  ModInstallOptions,
  ModInstallProgress,
  ModInstallResult,
  ModLibraryEntry,
  ModLibrarySnapshot,
  ModrinthSearchRequest,
  ModrinthSearchResponse,
  PendingResourceDownload,
  ResourceInstallResult,
  ResourceInstallSelection,
  ResourceSearchRequest,
  ResourceSearchResponse,
  ResourceVersion,
  ShaderLoaderKind,
  ShaderLoaderOption,
  ShaderLoaderResult,
} from './types/modrinth'
import type { AppInfo, AppSettings, SettingsPatch } from './types/settings'
import type { PlaytimeArchive } from './types/stats'
import type { UpdateState } from './types/updater'

/** Коды ошибок, которые renderer умеет переводить в человекочитаемый текст. */
export type AppErrorCode =
  | 'VALIDATION_FAILED'
  | 'SETTINGS_READ_FAILED'
  | 'SETTINGS_WRITE_FAILED'
  | 'DIALOG_FAILED'
  | 'SHELL_FAILED'
  | 'WINDOW_FAILED'
  | 'INSTANCES_FAILED'
  | 'GAME_FAILED'
  | 'ACCOUNTS_FAILED'
  | 'JAVA_FAILED'
  | 'DOWNLOAD_FAILED'
  | 'UPDATE_FAILED'
  | 'UNINSTALL_FAILED'
  | 'UNKNOWN'

export interface AppError {
  code: AppErrorCode
  /** Сообщение, готовое к показу пользователю. */
  message: string
  /** Технические детали для логов, не показываются в статус-баре без запроса. */
  details?: string
}

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: AppError }

export interface CreateInstanceResult {
  instance: Instance
  /** Slugs модов, для которых не нашлось совместимой версии на Modrinth. */
  skippedMods: string[]
}

/**
 * Контракт preload-моста. Renderer обращается только к window.elite.
 * Все вызовы возвращают IpcResult, чтобы ошибки main не терялись в stack trace Electron.
 */
export interface LauncherApi {
  app: {
    getInfo: () => Promise<IpcResult<AppInfo>>
    openExternal: (url: string) => Promise<IpcResult<void>>
    openUserData: () => Promise<IpcResult<void>>
    quit: () => Promise<IpcResult<void>>
    uninstall: () => Promise<IpcResult<void>>
  }
  updater: {
    check: () => Promise<IpcResult<UpdateState>>
    download: () => Promise<IpcResult<void>>
    install: () => Promise<IpcResult<void>>
    state: () => Promise<IpcResult<UpdateState>>
    onState: (listener: (state: UpdateState) => void) => () => void
  }
  window: {
    minimize: () => Promise<IpcResult<void>>
    toggleMaximize: () => Promise<IpcResult<boolean>>
    close: () => Promise<IpcResult<void>>
    isMaximized: () => Promise<IpcResult<boolean>>
    onMaximizedChange: (listener: (maximized: boolean) => void) => () => void
  }
  settings: {
    get: () => Promise<IpcResult<AppSettings>>
    update: (patch: SettingsPatch) => Promise<IpcResult<AppSettings>>
    reset: () => Promise<IpcResult<AppSettings>>
    chooseInstancesDirectory: () => Promise<IpcResult<string | null>>
    chooseJavaPath: () => Promise<IpcResult<string | null>>
    openInstancesDirectory: () => Promise<IpcResult<void>>
    onChanged: (listener: (settings: AppSettings) => void) => () => void
  }
  instances: {
    list: () => Promise<IpcResult<Instance[]>>
    scan: () => Promise<IpcResult<Instance[]>>
    create: (input: CreateInstanceInput) => Promise<IpcResult<CreateInstanceResult>>
    update: (instanceId: string, patch: InstancePatch) => Promise<IpcResult<Instance>>
    delete: (instanceId: string) => Promise<IpcResult<void>>
    copy: (instanceId: string, options: CopyInstanceOptions) => Promise<IpcResult<Instance>>
    setLoader: (
      instanceId: string,
      loader: LoaderType,
      loaderVersion?: string,
    ) => Promise<IpcResult<Instance>>
    loaderVersions: (loader: LoaderType, mcVersion: string) => Promise<IpcResult<string[]>>
    loaderSupport: (mcVersion: string) => Promise<IpcResult<LoaderSupportInfo>>
    minecraftVersions: () => Promise<IpcResult<MinecraftVersionList>>
    onLoaderProgress: (listener: (progress: LoaderInstallProgress) => void) => () => void
    inspectDrops: (instanceId: string, files: File[]) => Promise<IpcResult<InspectedDropFile[]>>
    importFiles: (
      instanceId: string,
      entries: ImportFileEntry[],
    ) => Promise<IpcResult<ImportFilesResult>>
    content: (instanceId: string) => Promise<IpcResult<InstanceContentListing>>
    removeContent: (
      instanceId: string,
      kind: ContentKind,
      fileName: string,
    ) => Promise<IpcResult<InstanceContentListing>>
    openContentFolder: (instanceId: string, kind: ContentKind) => Promise<IpcResult<void>>
    openFolder: (instanceId?: string) => Promise<IpcResult<void>>
    pickImportArchive: () => Promise<IpcResult<string | null>>
    pathForFile: (file: File) => Promise<string>
    importArchive: (filePath: string) => Promise<IpcResult<Instance>>
    importArchiveFile: (file: File) => Promise<IpcResult<Instance>>
    exportArchive: (instanceId: string) => Promise<IpcResult<string | null>>
    createShortcut: (input: CreateShortcutInput) => Promise<IpcResult<string>>
    chooseShortcutFolder: () => Promise<IpcResult<string | null>>
    onExportProgress: (
      listener: (progress: {
        instanceId: string
        processed: number
        total: number
        done?: boolean
      }) => void,
    ) => () => void
    buildsList: (instanceId: string) => Promise<IpcResult<InstanceBuild[]>>
    buildsSetEnabled: (
      instanceId: string,
      buildId: string,
      enabled: boolean,
    ) => Promise<IpcResult<InstanceBuild[]>>
    buildsRemove: (instanceId: string, buildId: string) => Promise<IpcResult<InstanceBuild[]>>
    smartDropInspect: (
      instanceId: string,
      files: File[],
      taskId?: string,
    ) => Promise<IpcResult<SmartDropInspection>>
    smartDropImport: (
      instanceId: string,
      files: File[],
      force: boolean,
      skip?: string[],
      taskId?: string,
    ) => Promise<IpcResult<InstanceBuild>>
    onBuildProgress: (listener: (progress: BuildProgress) => void) => () => void
    buildPause: (taskId: string) => Promise<IpcResult<boolean>>
    buildResume: (taskId: string) => Promise<IpcResult<boolean>>
    buildCancel: (taskId: string) => Promise<IpcResult<boolean>>
    worlds: (instanceId: string) => Promise<IpcResult<InstanceWorld[]>>
    worldsRemove: (instanceId: string, folder: string) => Promise<IpcResult<InstanceWorld[]>>
    worldsOpenFolder: (instanceId: string) => Promise<IpcResult<void>>
    worldsImport: (instanceId: string, paths: string[]) => Promise<IpcResult<ImportWorldsResult>>
    worldsClassify: (paths: string[]) => Promise<IpcResult<WorldPathClassification>>
    worldsPickArchives: () => Promise<IpcResult<string[]>>
    worldsPickFolders: () => Promise<IpcResult<string[]>>
    servers: (instanceId: string) => Promise<IpcResult<InstanceServer[]>>
    serversSave: (
      instanceId: string,
      servers: InstanceServer[],
    ) => Promise<IpcResult<InstanceServer[]>>
    serverHotkeys: () => Promise<IpcResult<InstanceServerHotkey[]>>
    onServerHotkeysChanged: (listener: (hotkeys: InstanceServerHotkey[]) => void) => () => void
    screenshots: (instanceId: string) => Promise<IpcResult<InstanceScreenshot[]>>
    screenshotsRemove: (
      instanceId: string,
      name: string,
    ) => Promise<IpcResult<InstanceScreenshot[]>>
    screenshotsCopy: (instanceId: string, name: string) => Promise<IpcResult<void>>
    screenshotsOpen: (instanceId: string, name: string) => Promise<IpcResult<void>>
    screenshotsOpenFolder: (instanceId: string) => Promise<IpcResult<void>>
  }
  icons: {
    list: () => Promise<IpcResult<CustomIcon[]>>
    add: () => Promise<IpcResult<CustomIcon | null>>
    remove: (key: string) => Promise<IpcResult<void>>
  }
  game: {
    /** Сообщает main, что игра запущена: крестик должен свернуть окно в трей. */
    setRunning: (running: boolean) => Promise<IpcResult<void>>
    /** Скачивает версию при необходимости и запускает Java. */
    launch: (
      instanceId: string,
      options?: { server?: string },
    ) => Promise<IpcResult<GameLaunchResult>>
    /** Устанавливает игровые файлы без запуска. */
    install: (instanceId: string) => Promise<IpcResult<void>>
    stop: (instanceId: string) => Promise<IpcResult<void>>
    javaDetect: (mcVersion?: string, force?: boolean) => Promise<IpcResult<JavaDetectionResult>>
    onProgress: (listener: (progress: GameProgress) => void) => () => void
    onLog: (listener: (line: GameLogLine) => void) => () => void
    onExit: (listener: (info: GameExitInfo) => void) => () => void
  }
  mods: {
    search: (request: ModrinthSearchRequest) => Promise<IpcResult<ModrinthSearchResponse>>
    inspect: (instanceId: string, projectId: string) => Promise<IpcResult<ModCompatibilityResult>>
    install: (
      instanceId: string,
      projectId: string,
      options?: ModInstallOptions,
    ) => Promise<IpcResult<ModInstallResult>>
    onProgress: (listener: (progress: ModInstallProgress) => void) => () => void
    library: () => Promise<IpcResult<ModLibrarySnapshot>>
    toggleFavorite: (
      entry: Omit<ModLibraryEntry, 'addedAt'>,
    ) => Promise<IpcResult<ModLibrarySnapshot>>
    togglePinned: (
      entry: Omit<ModLibraryEntry, 'addedAt'>,
    ) => Promise<IpcResult<ModLibrarySnapshot>>
    renamePinned: (projectId: string, title: string) => Promise<IpcResult<ModLibrarySnapshot>>
  }
  resources: {
    /** Поиск модов, ресурспаков, шейдеров и сборок в Modrinth/CurseForge. */
    search: (request: ResourceSearchRequest) => Promise<IpcResult<ResourceSearchResponse>>
    /** Все версии проекта для выбора в библиотеке. */
    versions: (input: {
      source: 'modrinth' | 'curseforge'
      projectId: string
      mcVersion?: string
      loader?: LoaderType
    }) => Promise<IpcResult<ResourceVersion[]>>
    /** Устанавливает отмеченные ресурсы в версию. */
    install: (
      instanceId: string,
      selections: ResourceInstallSelection[],
    ) => Promise<IpcResult<ResourceInstallResult>>
    /** Ставит Iris/Oculus/OptiFine, чтобы в игре появился раздел шейдеров. */
    ensureShaderLoader: (
      instanceId: string,
      loader?: ShaderLoaderKind,
    ) => Promise<IpcResult<ShaderLoaderResult>>
    /** Шейдерные моды, которые можно предложить для этой сборки. */
    shaderLoaderOptions: (instanceId: string) => Promise<IpcResult<ShaderLoaderOption[]>>
    /** Есть ли для версии игры сборка OptiFine, которую можно скачать. */
    optifineAvailable: (instanceId: string) => Promise<IpcResult<boolean>>
    /** Незавершённые загрузки, пережившие перезапуск лаунчера. */
    pending: () => Promise<IpcResult<PendingResourceDownload[]>>
    /** Пауза и продолжение фоновой загрузки. */
    pause: (instanceId: string, projectId: string) => Promise<IpcResult<boolean>>
    resume: (instanceId: string, projectId: string) => Promise<IpcResult<boolean>>
    /** Отменяет загрузку и убирает её из списка. */
    cancel: (instanceId: string, projectId: string) => Promise<IpcResult<boolean>>
    onProgress: (listener: (progress: ModInstallProgress) => void) => () => void
  }
  accounts: {
    list: () => Promise<IpcResult<AccountsSnapshot>>
    addOffline: (
      name: string,
      options?: OfflineAccountOptions,
    ) => Promise<IpcResult<OfflineAccountResult>>
    addEly: (input: ElyAddInput) => Promise<IpcResult<AccountsSnapshot>>
    unlinkEly: (accountId: string) => Promise<IpcResult<AccountsSnapshot>>
    reorder: (accountIds: string[]) => Promise<IpcResult<AccountsSnapshot>>
    setActive: (accountId: string) => Promise<IpcResult<AccountsSnapshot>>
    setElySkin: (accountId: string, enabled: boolean) => Promise<IpcResult<AccountsSnapshot>>
    remove: (accountId: string) => Promise<IpcResult<AccountsSnapshot>>
    skins: (accountId: string) => Promise<IpcResult<SkinsSnapshot>>
    skinPreview: (name: string, force?: boolean) => Promise<IpcResult<string | null>>
    addSkins: (
      accountId: string,
      files: File[],
      scope?: 'account' | 'all',
    ) => Promise<IpcResult<SkinsSnapshot>>
    renameSkin: (
      accountId: string,
      skinId: string,
      name: string,
    ) => Promise<IpcResult<SkinsSnapshot>>
    applySkin: (accountId: string, skinId: string) => Promise<IpcResult<SkinsSnapshot>>
    removeSkin: (accountId: string, skinId: string) => Promise<IpcResult<SkinsSnapshot>>
  }
  stats: {
    archive: () => Promise<IpcResult<PlaytimeArchive>>
  }
  ui: {
    onNavigate: (listener: (view: AppView) => void) => () => void
    onLaunchSelected: (listener: () => void) => () => void
  }
}
