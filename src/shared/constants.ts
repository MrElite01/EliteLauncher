/**
 * Общие константы приложения.
 * Используются и в main, и в renderer — здесь не должно быть Node/DOM-зависимостей.
 */

export const APP_NAME = 'EliteLauncher'
export const APP_ID = 'com.elitelauncher.app'
export const APP_PROTOCOL = 'elitelauncher'

export const THEME_MODES = ['elite', 'prism-dark', 'coffee', 'amethyst', 'minecraft'] as const
export type ThemeMode = (typeof THEME_MODES)[number]

export const LANGUAGES = ['ru', 'en', 'de', 'fr', 'es', 'it', 'pt', 'pl', 'tr', 'zh'] as const
export type Language = (typeof LANGUAGES)[number]

/** Названия языков на самих языках — для селектора в настройках. */
export const LANGUAGE_NATIVE_NAMES: Record<Language, string> = {
  ru: 'Русский',
  en: 'English',
  de: 'Deutsch',
  fr: 'Français',
  es: 'Español',
  it: 'Italiano',
  pt: 'Português (Brasil)',
  pl: 'Polski',
  tr: 'Türkçe',
  zh: '简体中文',
}

/** BCP 47 локали для Intl: даты, числа и склонения. */
export const LANGUAGE_LOCALES: Record<Language, string> = {
  ru: 'ru-RU',
  en: 'en-US',
  de: 'de-DE',
  fr: 'fr-FR',
  es: 'es-ES',
  it: 'it-IT',
  pt: 'pt-BR',
  pl: 'pl-PL',
  tr: 'tr-TR',
  zh: 'zh-CN',
}

/** Коды языков Minecraft (options.txt и --lang) для каждого языка лаунчера. */
export const MINECRAFT_LANGUAGE_CODES: Record<Language, string> = {
  ru: 'ru_ru',
  en: 'en_us',
  de: 'de_de',
  fr: 'fr_fr',
  es: 'es_es',
  it: 'it_it',
  pt: 'pt_br',
  pl: 'pl_pl',
  tr: 'tr_tr',
  zh: 'zh_cn',
}

/**
 * Приводит код или локаль языка (ru, de-DE, pt_BR, zh-CN) к поддерживаемому
 * языку лаунчера. Неизвестные значения возвращают null.
 */
export function normalizeLanguage(value: unknown): Language | null {
  if (typeof value !== 'string') return null
  const base = value.trim().toLowerCase().replace(/_/g, '-').split('-')[0] ?? ''
  return (LANGUAGES as readonly string[]).includes(base) ? (base as Language) : null
}

export const DEFAULT_WINDOW = {
  width: 775,
  height: 700,
  minWidth: 775,
  minHeight: 700,
} as const

/** Максимальная длина названия версии. */
export const INSTANCE_NAME_MAX_LENGTH = 32

/** details у ошибки установки сборки, когда пользователь её отменил. */
export const BUILD_CANCELLED_DETAIL = 'BUILD_CANCELLED'

export const APP_VIEWS = ['instances', 'settings'] as const
export type AppView = (typeof APP_VIEWS)[number]

/** Каналы IPC. Единый источник правды для main/preload/renderer. */
export const IPC = {
  app: {
    info: 'app:info',
    openExternal: 'app:open-external',
    openUserData: 'app:open-user-data',
    quit: 'app:quit',
    uninstall: 'app:uninstall',
  },
  updater: {
    check: 'updater:check',
    download: 'updater:download',
    install: 'updater:install',
    state: 'updater:state',
  },
  window: {
    minimize: 'window:minimize',
    toggleMaximize: 'window:toggle-maximize',
    close: 'window:close',
    isMaximized: 'window:is-maximized',
    maximizedChanged: 'window:maximized-changed',
  },
  settings: {
    get: 'settings:get',
    update: 'settings:update',
    reset: 'settings:reset',
    chooseInstancesDirectory: 'settings:choose-instances-directory',
    chooseJavaPath: 'settings:choose-java-path',
    openInstancesDirectory: 'settings:open-instances-directory',
    changed: 'settings:changed',
  },
  instances: {
    openFolder: 'instances:open-folder',
    list: 'instances:list',
    scan: 'instances:scan',
    create: 'instances:create',
    update: 'instances:update',
    delete: 'instances:delete',
    copy: 'instances:copy',
    setLoader: 'instances:set-loader',
    loaderVersions: 'instances:loader-versions',
    loaderSupport: 'instances:loader-support',
    minecraftVersions: 'instances:minecraft-versions',
    loaderProgress: 'instances:loader-progress',
    inspectDrops: 'instances:inspect-drops',
    importFiles: 'instances:import-files',
    content: 'instances:content',
    removeContent: 'instances:remove-content',
    openContentFolder: 'instances:open-content-folder',
    pickImportArchive: 'instances:pick-import-archive',
    importArchive: 'instances:import-archive',
    exportArchive: 'instances:export-archive',
    exportProgress: 'instances:export-progress',
    createShortcut: 'instances:create-shortcut',
    chooseShortcutFolder: 'instances:choose-shortcut-folder',
    buildsList: 'instances:builds-list',
    buildsSetEnabled: 'instances:builds-set-enabled',
    buildsRemove: 'instances:builds-remove',
    smartDropInspect: 'instances:smart-drop-inspect',
    smartDropImport: 'instances:smart-drop-import',
    buildProgress: 'instances:build-progress',
    buildPause: 'instances:build-pause',
    buildResume: 'instances:build-resume',
    buildCancel: 'instances:build-cancel',
    worlds: 'instances:worlds',
    worldsRemove: 'instances:worlds-remove',
    worldsOpenFolder: 'instances:worlds-open-folder',
    worldsImport: 'instances:worlds-import',
    worldsClassify: 'instances:worlds-classify',
    worldsPickArchives: 'instances:worlds-pick-archives',
    worldsPickFolders: 'instances:worlds-pick-folders',
    servers: 'instances:servers',
    serversSave: 'instances:servers-save',
    serverHotkeys: 'instances:server-hotkeys',
    serverHotkeysChanged: 'instances:server-hotkeys-changed',
    screenshots: 'instances:screenshots',
    screenshotsRemove: 'instances:screenshots-remove',
    screenshotsCopy: 'instances:screenshots-copy',
    screenshotsOpen: 'instances:screenshots-open',
    screenshotsOpenFolder: 'instances:screenshots-open-folder',
  },
  icons: {
    list: 'icons:list',
    add: 'icons:add',
    remove: 'icons:remove',
  },
  game: {
    setRunning: 'game:set-running',
    launch: 'game:launch',
    install: 'game:install',
    stop: 'game:stop',
    javaDetect: 'game:java-detect',
    progress: 'game:progress',
    log: 'game:log',
    exit: 'game:exit',
  },
  mods: {
    search: 'mods:search',
    inspect: 'mods:inspect',
    install: 'mods:install',
    progress: 'mods:progress',
    library: 'mods:library',
    toggleFavorite: 'mods:toggle-favorite',
    togglePinned: 'mods:toggle-pinned',
    renamePinned: 'mods:rename-pinned',
  },
  resources: {
    search: 'resources:search',
    versions: 'resources:versions',
    install: 'resources:install',
    pending: 'resources:pending',
    pause: 'resources:pause',
    resume: 'resources:resume',
    cancel: 'resources:cancel',
    shaderLoader: 'resources:shader-loader',
    shaderLoaderOptions: 'resources:shader-loader-options',
    optifineAvailable: 'resources:optifine-available',
  },
  accounts: {
    list: 'accounts:list',
    addOffline: 'accounts:add-offline',
    addEly: 'accounts:add-ely',
    unlinkEly: 'accounts:unlink-ely',
    reorder: 'accounts:reorder',
    setActive: 'accounts:set-active',
    setElySkin: 'accounts:set-ely-skin',
    remove: 'accounts:remove',
    skins: 'accounts:skins',
    skinPreview: 'accounts:skin-preview',
    addSkins: 'accounts:add-skins',
    renameSkin: 'accounts:rename-skin',
    applySkin: 'accounts:apply-skin',
    removeSkin: 'accounts:remove-skin',
  },
  stats: {
    archive: 'stats:archive',
  },
  ui: {
    navigate: 'ui:navigate',
    launchSelected: 'ui:launch-selected',
  },
} as const
