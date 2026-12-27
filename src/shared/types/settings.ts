import type { Language, ThemeMode } from '../constants'
import { DEFAULT_HOTKEYS, type HotkeyBindings } from '../hotkeys'
import type { SkinImportScope } from './account'
import type { InstanceFilter, InstanceGroup, InstanceSort } from './instance'
import type { DownloadMirror } from './minecraft'

/** Настройки приложения, которые сохраняются через electron-store. */
export interface AppSettings {
  theme: ThemeMode
  language: Language
  /** Менять язык Minecraft вместе с языком лаунчера. Если выключено — английский. */
  syncMinecraftLanguage: boolean
  /** Абсолютный путь. Пустая строка означает «использовать путь по умолчанию». */
  instancesDirectory: string
  /** Значок, который получают новые версии при добавлении. */
  defaultInstanceIcon: string
  /** Выдавать новым версиям случайный значок вместо стандартного. */
  randomDefaultIcon: boolean
  minimizeToTray: boolean
  launchAtLogin: boolean
  /** Автоматически запускать игру после завершения установки версии. */
  launchAfterInstall: boolean

  /** Java и память. */
  javaPath: string
  minMemoryMb: number
  maxMemoryMb: number
  jvmArgs: string

  /** Зеркало загрузки версий, библиотек и ресурсов. */
  downloadMirror: DownloadMirror

  /** Ключ CurseForge API. Пустая строка — пробуем публичный прокси. */
  curseForgeApiKey: string

  /** Последний выбранный фильтр и сортировка главного экрана. */
  instancesFilter: InstanceFilter
  instancesSort: InstanceSort

  /** Пользовательские группы инстансов. Пустой массив — только «Без группы». */
  groups: InstanceGroup[]

  /** Позиция виртуальной группы «Без группы» среди пользовательских групп. */
  ungroupedOrder: number

  /** Показывать загрузчик под названием версии на карточке. По умолчанию выключено. */
  showLoaderOnCards: boolean

  /** Создавать оффлайн-аккаунты со скином Ely.by по умолчанию. */
  alwaysCreateOfflineWithElySkin: boolean

  /** Показывать кнопку «Логи игры» на главном экране. */
  showGameLogsButton: boolean

  /** Куда добавлять скин при перетаскивании PNG во вкладку «Скины». */
  skinImportScope: SkinImportScope

  /** Размер карточек и заголовков групп на главном экране. */
  cardSize: CardSize

  /** Показывать значки версий с прямыми углами. */
  squareIcons: boolean

  /** Скачивать подходящую Java автоматически, если она не найдена. */
  autoDownloadJava: boolean

  /** Параметры запуска, которые получают новые версии при создании. */
  defaultFullscreen: boolean
  defaultGameWidth: number
  defaultGameHeight: number
  defaultHideLauncher: boolean
  defaultCloseOnExit: boolean

  /** Сколько файлов скачивать одновременно. */
  downloadConcurrency: number

  /** Горячие клавиши лаунчера. Пустая строка — действие отключено. */
  hotkeys: HotkeyBindings
}

export const MIN_DOWNLOAD_CONCURRENCY = 2
export const MAX_DOWNLOAD_CONCURRENCY = 16

export type SettingsPatch = Partial<AppSettings>

/** Размер карточек версий и заголовков групп на главном экране. */
export type CardSize = 'small' | 'medium' | 'large'

export const CARD_SIZES = ['small', 'medium', 'large'] as const

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'minecraft',
  language: 'ru',
  syncMinecraftLanguage: true,
  instancesDirectory: '',
  defaultInstanceIcon: 'tex.block.grass_block_side',
  randomDefaultIcon: false,
  minimizeToTray: true,
  launchAtLogin: false,
  launchAfterInstall: false,
  javaPath: '',
  minMemoryMb: 1024,
  maxMemoryMb: 4096,
  jvmArgs: '',
  downloadMirror: 'official',
  curseForgeApiKey: '',
  instancesFilter: 'all',
  instancesSort: 'name',
  groups: [],
  ungroupedOrder: 0,
  showLoaderOnCards: false,
  alwaysCreateOfflineWithElySkin: false,
  showGameLogsButton: false,
  skinImportScope: 'ask',
  cardSize: 'medium',
  squareIcons: false,
  autoDownloadJava: true,
  defaultFullscreen: false,
  defaultGameWidth: 854,
  defaultGameHeight: 480,
  defaultHideLauncher: false,
  defaultCloseOnExit: false,
  downloadConcurrency: 6,
  hotkeys: { ...DEFAULT_HOTKEYS },
}

/** Информация о среде — показывается в настройках и используется для диагностики. */
export interface AppInfo {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  platform: string
  arch: string
  isPackaged: boolean
  instancesDirectory: string
  userDataPath: string
  logsDirectory: string
}

export interface WindowState {
  x?: number
  y?: number
  width: number
  height: number
  maximized: boolean
  /** Версия формата состояния окна для одноразовых миграций. */
  windowVersion?: number
}
