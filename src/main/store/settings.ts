import Store from 'electron-store'
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { z } from 'zod'
import {
  DEFAULT_WINDOW,
  LANGUAGES,
  THEME_MODES,
  normalizeLanguage,
  type Language,
  type ThemeMode,
} from '@shared/constants'
import {
  INSTANCE_FILTERS,
  INSTANCE_SORTS,
  type InstanceFilter,
  type InstanceGroup,
  type InstanceSort,
} from '@shared/types/instance'
import {
  CARD_SIZES,
  DEFAULT_SETTINGS,
  MAX_DOWNLOAD_CONCURRENCY,
  MIN_DOWNLOAD_CONCURRENCY,
  type AppSettings,
  type CardSize,
  type SettingsPatch,
  type WindowState,
} from '@shared/types/settings'
import { CUSTOM_ICON_PREFIX } from '@shared/types/icon'
import { HOTKEY_ACTIONS, normalizeHotkeyBindings } from '@shared/hotkeys'
import { DOWNLOAD_MIRRORS, type DownloadMirror } from '@shared/types/minecraft'
import { getDefaultInstancesDirectory } from '../paths'
import { AppException } from '../utils/ipc'
import { logger } from '../utils/logger'

interface StoreSchema {
  settings: AppSettings
  window: WindowState
}

let store: Store<StoreSchema> | null = null

/** Версия схемы размеров окна для одноразовой миграции. */
const WINDOW_VERSION = 16

/** Ленивое создание: bootstrap успевает выставить userData до первого чтения. */
function getStore(): Store<StoreSchema> {
  if (store) return store

  migrateLegacyConfig()

  // Язык из установщика или системы применяем только при первом запуске:
  // существующий config.json всегда сохраняет выбор игрока.
  const configPath = path.join(app.getPath('userData'), 'config.json')
  const firstRunSettings: AppSettings = fs.existsSync(configPath)
    ? DEFAULT_SETTINGS
    : { ...DEFAULT_SETTINGS, language: resolveInitialLanguage() }

  const options = {
    name: 'config',
    defaults: {
      settings: firstRunSettings,
      window: {
        width: DEFAULT_WINDOW.width,
        height: DEFAULT_WINDOW.height,
        maximized: false,
      },
    },
    // Не позволяем electron-store молча удалить конфиг: при повреждении
    // сохраняем копию файла, чтобы настройки можно было восстановить.
    clearInvalidConfig: false,
  }

  store = new Store<StoreSchema>(options)
  try {
    store.get('settings')
  } catch (error) {
    logger.error('config.json повреждён, сохраняем копию и создаём новый', error)
    const target = path.join(app.getPath('userData'), 'config.json')
    try {
      if (fs.existsSync(target)) {
        fs.copyFileSync(target, `${target}.corrupt-${Date.now()}`)
      }
      fs.rmSync(target, { force: true })
    } catch (backupError) {
      logger.warn('Не удалось сохранить копию повреждённого config.json', backupError)
    }
    store = new Store<StoreSchema>(options)
  }

  return store
}

/** Переносим старый конфиг Aurora, если нового ещё нет. */
function migrateLegacyConfig(): void {
  try {
    const target = path.join(app.getPath('userData'), 'config.json')
    const legacy = path.join(app.getPath('appData'), 'aurora-launcher', 'aurora-config.json')
    if (fs.existsSync(target) || !fs.existsSync(legacy)) return
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(legacy, target)
  } catch {
    // Миграция не должна мешать запуску: при ошибке просто начнём с defaults.
  }
}

/**
 * Язык, выбранный в установщике: resources/installer-language.nsh записывает его код
 * в resources/installer-language.txt рядом с установленным приложением.
 */
function installerLanguage(): Language | null {
  try {
    const marker = fs.readFileSync(
      path.join(process.resourcesPath, 'installer-language.txt'),
      'utf8',
    )
    return normalizeLanguage(marker)
  } catch {
    return null
  }
}

/** Язык системы: сначала текущая локаль, затем предпочитаемые языки Windows. */
function systemLanguage(): Language | null {
  try {
    const locale = normalizeLanguage(app.getLocale())
    if (locale) return locale
  } catch {
    // До события ready локаль может быть недоступна.
  }
  try {
    for (const language of app.getPreferredSystemLanguages()) {
      const normalized = normalizeLanguage(language)
      if (normalized) return normalized
    }
  } catch {
    // Метод доступен не во всех версиях Electron.
  }
  return null
}

/** Язык первого запуска: установщик → система → значение по умолчанию. */
function resolveInitialLanguage(): Language {
  if (app.isPackaged) {
    const installer = installerLanguage()
    if (installer) return installer
  }
  return systemLanguage() ?? DEFAULT_SETTINGS.language
}

/**
 * Валидируем патч настроек до записи. Это защищает от повреждённого IPC-сообщения
 * и от случайной записи лишних полей в конфиг.
 */
const settingsPatchSchema = z
  .object({
    theme: z.enum(THEME_MODES),
    language: z.enum(LANGUAGES),
    syncMinecraftLanguage: z.boolean(),
    instancesDirectory: z.string().trim().min(1).max(4096),
    defaultInstanceIcon: z.string().trim().min(1).max(64),
    randomDefaultIcon: z.boolean(),
    minimizeToTray: z.boolean(),
    launchAtLogin: z.boolean(),
    launchAfterInstall: z.boolean(),
    javaPath: z.string().max(4096),
    minMemoryMb: z.number().int().min(512).max(65536),
    maxMemoryMb: z.number().int().min(512).max(65536),
    jvmArgs: z.string().max(8192),
    downloadMirror: z.enum(DOWNLOAD_MIRRORS),
    curseForgeApiKey: z.string().max(512),
    instancesFilter: z.enum(INSTANCE_FILTERS),
    instancesSort: z.enum(INSTANCE_SORTS),
    groups: z
      .array(
        z
          .object({
            id: z.string().min(1).max(64),
            name: z.string().min(1).max(40),
            order: z.number().int().min(0),
          })
          .strict(),
      )
      .max(50),
    ungroupedOrder: z.number().int().min(0),
    showLoaderOnCards: z.boolean(),
    alwaysCreateOfflineWithElySkin: z.boolean(),
    showGameLogsButton: z.boolean(),
    skinImportScope: z.enum(['ask', 'account', 'all']),
    cardSize: z.enum(CARD_SIZES),
    squareIcons: z.boolean(),
    autoDownloadJava: z.boolean(),
    defaultFullscreen: z.boolean(),
    defaultGameWidth: z.number().int().min(320).max(7680),
    defaultGameHeight: z.number().int().min(240).max(4320),
    defaultHideLauncher: z.boolean(),
    defaultCloseOnExit: z.boolean(),
    downloadConcurrency: z
      .number()
      .int()
      .min(MIN_DOWNLOAD_CONCURRENCY)
      .max(MAX_DOWNLOAD_CONCURRENCY),
    hotkeys: z
      .object(
        Object.fromEntries(HOTKEY_ACTIONS.map((action) => [action, z.string().max(64)])) as Record<
          (typeof HOTKEY_ACTIONS)[number],
          z.ZodString
        >,
      )
      .strict(),
  })
  .partial()
  .strict()

/** Значок по умолчанию: если пользовательский файл удалён, сбрасываем на встроенный. */
function normalizeDefaultInstanceIcon(raw: unknown): string {
  const value = typeof raw === 'string' ? raw.trim().slice(0, 64) : ''
  if (!value) return DEFAULT_SETTINGS.defaultInstanceIcon
  if (!value.startsWith(CUSTOM_ICON_PREFIX)) return value
  const id = value.slice(CUSTOM_ICON_PREFIX.length)
  if (!/^[a-z0-9]{4,40}$/.test(id)) return DEFAULT_SETTINGS.defaultInstanceIcon
  try {
    const directory = path.join(app.getPath('userData'), 'custom-icons')
    return fs.existsSync(path.join(directory, `${id}.png`))
      ? value
      : DEFAULT_SETTINGS.defaultInstanceIcon
  } catch {
    return value
  }
}

export function getSettings(): AppSettings {
  const stored = asRecord(getStore().get('settings'))

  const legacyDirectory = typeof stored.gameDirectory === 'string' ? stored.gameDirectory : ''
  const legacyIsAuroraDefault = legacyDirectory.toLowerCase().includes('aurora launcher')
  const storedDirectory =
    typeof stored.instancesDirectory === 'string' ? stored.instancesDirectory.trim() : ''
  const instancesDirectory =
    storedDirectory ||
    (!legacyIsAuroraDefault ? legacyDirectory.trim() : '') ||
    getDefaultInstancesDirectory()

  const minMemoryMb = finiteIntOr(stored.minMemoryMb, DEFAULT_SETTINGS.minMemoryMb, 512, 65536)
  const maxMemoryMb = Math.max(
    minMemoryMb,
    finiteIntOr(stored.maxMemoryMb, DEFAULT_SETTINGS.maxMemoryMb, 512, 65536),
  )
  const groups = normalizeGroups(stored.groups)

  return {
    theme: normalizeTheme(stored.theme),
    language: isLanguage(stored.language) ? stored.language : DEFAULT_SETTINGS.language,
    syncMinecraftLanguage: boolOr(
      stored.syncMinecraftLanguage,
      DEFAULT_SETTINGS.syncMinecraftLanguage,
    ),
    instancesDirectory,
    defaultInstanceIcon: normalizeDefaultInstanceIcon(stored.defaultInstanceIcon),
    randomDefaultIcon: boolOr(stored.randomDefaultIcon, DEFAULT_SETTINGS.randomDefaultIcon),
    minimizeToTray: boolOr(stored.minimizeToTray, DEFAULT_SETTINGS.minimizeToTray),
    launchAtLogin: boolOr(stored.launchAtLogin, DEFAULT_SETTINGS.launchAtLogin),
    launchAfterInstall: boolOr(stored.launchAfterInstall, DEFAULT_SETTINGS.launchAfterInstall),
    javaPath: typeof stored.javaPath === 'string' ? stored.javaPath : '',
    minMemoryMb,
    maxMemoryMb,
    jvmArgs: typeof stored.jvmArgs === 'string' ? stored.jvmArgs : '',
    downloadMirror: isMirror(stored.downloadMirror)
      ? stored.downloadMirror
      : DEFAULT_SETTINGS.downloadMirror,
    curseForgeApiKey:
      typeof stored.curseForgeApiKey === 'string'
        ? stored.curseForgeApiKey.trim().slice(0, 512)
        : DEFAULT_SETTINGS.curseForgeApiKey,
    instancesFilter:
      stored.instancesFilter === 'modpack'
        ? 'all'
        : isFilter(stored.instancesFilter)
          ? stored.instancesFilter
          : DEFAULT_SETTINGS.instancesFilter,
    instancesSort: isSort(stored.instancesSort)
      ? stored.instancesSort
      : DEFAULT_SETTINGS.instancesSort,
    groups,
    ungroupedOrder:
      typeof stored.ungroupedOrder === 'number' && Number.isFinite(stored.ungroupedOrder)
        ? Math.max(0, Math.round(stored.ungroupedOrder))
        : groups.length,
    showLoaderOnCards: boolOr(stored.showLoaderOnCards, DEFAULT_SETTINGS.showLoaderOnCards),
    alwaysCreateOfflineWithElySkin: boolOr(
      stored.alwaysCreateOfflineWithElySkin,
      DEFAULT_SETTINGS.alwaysCreateOfflineWithElySkin,
    ),
    showGameLogsButton: boolOr(stored.showGameLogsButton, DEFAULT_SETTINGS.showGameLogsButton),
    skinImportScope:
      stored.skinImportScope === 'account' || stored.skinImportScope === 'all'
        ? stored.skinImportScope
        : DEFAULT_SETTINGS.skinImportScope,
    cardSize: isCardSize(stored.cardSize) ? stored.cardSize : DEFAULT_SETTINGS.cardSize,
    squareIcons: boolOr(stored.squareIcons, DEFAULT_SETTINGS.squareIcons),
    autoDownloadJava: boolOr(stored.autoDownloadJava, DEFAULT_SETTINGS.autoDownloadJava),
    defaultFullscreen: boolOr(stored.defaultFullscreen, DEFAULT_SETTINGS.defaultFullscreen),
    defaultGameWidth: finiteIntOr(
      stored.defaultGameWidth,
      DEFAULT_SETTINGS.defaultGameWidth,
      320,
      7680,
    ),
    defaultGameHeight: finiteIntOr(
      stored.defaultGameHeight,
      DEFAULT_SETTINGS.defaultGameHeight,
      240,
      4320,
    ),
    defaultHideLauncher: boolOr(stored.defaultHideLauncher, DEFAULT_SETTINGS.defaultHideLauncher),
    defaultCloseOnExit: boolOr(stored.defaultCloseOnExit, DEFAULT_SETTINGS.defaultCloseOnExit),
    downloadConcurrency: finiteIntOr(
      stored.downloadConcurrency,
      DEFAULT_SETTINGS.downloadConcurrency,
      MIN_DOWNLOAD_CONCURRENCY,
      MAX_DOWNLOAD_CONCURRENCY,
    ),
    hotkeys: normalizeHotkeyBindings(stored.hotkeys),
  }
}

export function updateSettings(patch: unknown): AppSettings {
  const result = settingsPatchSchema.safeParse(patch)
  if (!result.success) {
    throw new AppException('VALIDATION_FAILED', 'Некорректные настройки.', result.error.message)
  }

  const parsed = result.data as SettingsPatch
  const current = getSettings()
  const next: AppSettings = {
    ...current,
    ...parsed,
    instancesDirectory: parsed.instancesDirectory ?? current.instancesDirectory,
    javaPath: parsed.javaPath?.trim() ?? current.javaPath,
    jvmArgs: parsed.jvmArgs?.trim() ?? current.jvmArgs,
  }

  const hasMin = parsed.minMemoryMb !== undefined
  const hasMax = parsed.maxMemoryMb !== undefined
  const minMemoryMb = finiteIntOr(
    hasMin ? parsed.minMemoryMb : current.minMemoryMb,
    current.minMemoryMb,
    512,
    65536,
  )
  let maxMemoryMb = finiteIntOr(
    hasMax ? parsed.maxMemoryMb : current.maxMemoryMb,
    current.maxMemoryMb,
    512,
    65536,
  )
  let normalizedMin = minMemoryMb
  if (normalizedMin > maxMemoryMb) {
    if (hasMin && hasMax) {
      throw new AppException(
        'VALIDATION_FAILED',
        'Минимальный объём памяти не может превышать максимальный.',
      )
    }
    // Не понижаем только что переданное пользователем значение: двигаем вторую границу.
    if (hasMin) maxMemoryMb = normalizedMin
    else normalizedMin = maxMemoryMb
  }
  next.minMemoryMb = normalizedMin
  next.maxMemoryMb = maxMemoryMb
  next.defaultGameWidth = clamp(next.defaultGameWidth, 320, 7680)
  next.defaultGameHeight = clamp(next.defaultGameHeight, 240, 4320)
  next.downloadConcurrency = clamp(
    next.downloadConcurrency,
    MIN_DOWNLOAD_CONCURRENCY,
    MAX_DOWNLOAD_CONCURRENCY,
  )
  next.groups = normalizeGroups(next.groups)
  next.hotkeys = normalizeHotkeyBindings(parsed.hotkeys ?? next.hotkeys)
  next.ungroupedOrder =
    typeof next.ungroupedOrder === 'number' && Number.isFinite(next.ungroupedOrder)
      ? Math.max(0, Math.round(next.ungroupedOrder))
      : next.groups.length
  getStore().set('settings', next)
  return next
}

export function resetSettings(): AppSettings {
  getStore().set('settings', {
    ...DEFAULT_SETTINGS,
    instancesDirectory: getDefaultInstancesDirectory(),
  })
  return getSettings()
}

export function getWindowState(): WindowState {
  const state = parseWindowState(asRecord(getStore().get('window')))

  // Одноразовая миграция старых размеров окна на актуальный размер.
  if ((state.windowVersion ?? 1) < WINDOW_VERSION) {
    const previousWidths = new Set([
      800, 825, 850, 875, 900, 950, 1000, 1100, 1150, 1200, 1280, 1360,
    ])
    const previousHeights = new Set([600, 636, 650, 675, 700, 720, 725, 860])
    if (previousWidths.has(state.width)) {
      const delta = Math.round((state.width - DEFAULT_WINDOW.width) / 2)
      state.width = DEFAULT_WINDOW.width
      if (state.x !== undefined) state.x += delta
    }
    if (previousHeights.has(state.height)) {
      const delta = Math.round((state.height - DEFAULT_WINDOW.height) / 2)
      state.height = DEFAULT_WINDOW.height
      if (state.y !== undefined) state.y += delta
    }
    state.windowVersion = WINDOW_VERSION
    getStore().set('window', state)
  }

  return state
}

export function saveWindowState(state: WindowState): void {
  getStore().set('window', {
    ...parseWindowState(asRecord(state)),
    windowVersion: WINDOW_VERSION,
  })
}

function parseWindowState(raw: Record<string, unknown>): WindowState {
  const x = finiteCoordinate(raw.x)
  const y = finiteCoordinate(raw.y)
  const version =
    typeof raw.windowVersion === 'number' && Number.isFinite(raw.windowVersion)
      ? Math.max(1, Math.round(raw.windowVersion))
      : 1
  return {
    ...(x !== undefined ? { x } : {}),
    ...(y !== undefined ? { y } : {}),
    width: finiteIntOr(raw.width, DEFAULT_WINDOW.width, DEFAULT_WINDOW.minWidth, 7680),
    height: finiteIntOr(raw.height, DEFAULT_WINDOW.height, DEFAULT_WINDOW.minHeight, 4320),
    maximized: raw.maximized === true,
    windowVersion: version,
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function finiteIntOr(value: unknown, fallback: number, min: number, max: number): number {
  const candidate =
    typeof value === 'number' && Number.isFinite(value)
      ? value
      : typeof fallback === 'number' && Number.isFinite(fallback)
        ? fallback
        : min
  return clamp(candidate, min, max)
}

function finiteCoordinate(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return Math.round(value)
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(Math.round(value), min), max)
}

function isTheme(value: unknown): value is ThemeMode {
  return typeof value === 'string' && (THEME_MODES as readonly string[]).includes(value)
}

/** Старые значения dark/system были частью первой палитры — переводим в Elite. */
function normalizeTheme(value: unknown): ThemeMode {
  if (value === 'dark' || value === 'system') return 'elite'
  // Тему Emerald заменила Minecraft с той же зелёной основой.
  if (value === 'emerald') return 'minecraft'
  return isTheme(value) ? value : DEFAULT_SETTINGS.theme
}

function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && (LANGUAGES as readonly string[]).includes(value)
}

function isFilter(value: unknown): value is InstanceFilter {
  return typeof value === 'string' && (INSTANCE_FILTERS as readonly string[]).includes(value)
}

function isSort(value: unknown): value is InstanceSort {
  return typeof value === 'string' && (INSTANCE_SORTS as readonly string[]).includes(value)
}

function isMirror(value: unknown): value is DownloadMirror {
  return typeof value === 'string' && (DOWNLOAD_MIRRORS as readonly string[]).includes(value)
}

function isCardSize(value: unknown): value is CardSize {
  return typeof value === 'string' && (CARD_SIZES as readonly string[]).includes(value)
}

function normalizeGroups(value: unknown): InstanceGroup[] {
  if (!Array.isArray(value)) return []

  const groups: InstanceGroup[] = []
  const seen = new Set<string>()

  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const raw = item as Record<string, unknown>
    const id = typeof raw.id === 'string' ? raw.id.trim().slice(0, 64) : ''
    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 40) : ''
    if (!id || !name || seen.has(id)) continue

    const order =
      typeof raw.order === 'number' && Number.isFinite(raw.order)
        ? Math.max(0, Math.round(raw.order))
        : groups.length

    seen.add(id)
    groups.push({ id, name, order })
    if (groups.length >= 50) break
  }

  return groups.sort((a, b) => a.order - b.order)
}
