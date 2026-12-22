import Store from 'electron-store'
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { z } from 'zod'
import {
  DEFAULT_WINDOW,
  LANGUAGES,
  THEME_MODES,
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
import { HOTKEY_ACTIONS, normalizeHotkeyBindings } from '@shared/hotkeys'
import { DOWNLOAD_MIRRORS, type DownloadMirror } from '@shared/types/minecraft'
import { getDefaultInstancesDirectory } from '../paths'
import { logger } from '../utils/logger'

interface StoreSchema {
  settings: AppSettings
  window: WindowState
}

type LegacySettings = Partial<AppSettings> & {
  accent?: string
  closeToTray?: boolean
  gameDirectory?: string
}

let store: Store<StoreSchema> | null = null

/** Версия схемы размеров окна для одноразовой миграции. */
const WINDOW_VERSION = 16

/** Ленивое создание: bootstrap успевает выставить userData до первого чтения. */
function getStore(): Store<StoreSchema> {
  if (store) return store

  migrateLegacyConfig()

  const options = {
    name: 'config',
    defaults: {
      settings: DEFAULT_SETTINGS,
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
 * Валидируем патч настроек до записи. Это защищает от повреждённого IPC-сообщения
 * и от случайной записи лишних полей в конфиг.
 */
const settingsPatchSchema = z
  .object({
    theme: z.enum(THEME_MODES),
    language: z.enum(LANGUAGES),
    instancesDirectory: z.string().min(1).max(4096),
    defaultInstanceIcon: z.string().min(1).max(64),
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

export function getSettings(): AppSettings {
  const stored = (getStore().get('settings') ?? {}) as LegacySettings
  const merged = { ...DEFAULT_SETTINGS, ...stored }

  const legacyDirectory = typeof stored.gameDirectory === 'string' ? stored.gameDirectory : ''
  const legacyIsAuroraDefault = legacyDirectory.toLowerCase().includes('aurora launcher')
  const instancesDirectory =
    merged.instancesDirectory?.trim() ||
    (!legacyIsAuroraDefault ? legacyDirectory.trim() : '') ||
    getDefaultInstancesDirectory()

  const minMemoryMb = clamp(merged.minMemoryMb, 512, 65536)
  const maxMemoryMb = clamp(merged.maxMemoryMb, minMemoryMb, 65536)
  const groups = normalizeGroups(merged.groups)

  return {
    theme: normalizeTheme(merged.theme),
    language: isLanguage(merged.language) ? merged.language : DEFAULT_SETTINGS.language,
    instancesDirectory,
    defaultInstanceIcon:
      typeof merged.defaultInstanceIcon === 'string' && merged.defaultInstanceIcon.trim()
        ? merged.defaultInstanceIcon.trim().slice(0, 64)
        : DEFAULT_SETTINGS.defaultInstanceIcon,
    randomDefaultIcon:
      typeof merged.randomDefaultIcon === 'boolean'
        ? merged.randomDefaultIcon
        : DEFAULT_SETTINGS.randomDefaultIcon,
    minimizeToTray:
      typeof merged.minimizeToTray === 'boolean'
        ? merged.minimizeToTray
        : DEFAULT_SETTINGS.minimizeToTray,
    launchAtLogin:
      typeof merged.launchAtLogin === 'boolean'
        ? merged.launchAtLogin
        : DEFAULT_SETTINGS.launchAtLogin,
    launchAfterInstall:
      typeof merged.launchAfterInstall === 'boolean'
        ? merged.launchAfterInstall
        : DEFAULT_SETTINGS.launchAfterInstall,
    javaPath: typeof merged.javaPath === 'string' ? merged.javaPath : '',
    minMemoryMb,
    maxMemoryMb,
    jvmArgs: typeof merged.jvmArgs === 'string' ? merged.jvmArgs : '',
    downloadMirror: isMirror(merged.downloadMirror)
      ? merged.downloadMirror
      : DEFAULT_SETTINGS.downloadMirror,
    curseForgeApiKey:
      typeof merged.curseForgeApiKey === 'string'
        ? merged.curseForgeApiKey.trim().slice(0, 512)
        : DEFAULT_SETTINGS.curseForgeApiKey,
    instancesFilter:
      merged.instancesFilter === 'modpack'
        ? 'all'
        : isFilter(merged.instancesFilter)
          ? merged.instancesFilter
          : DEFAULT_SETTINGS.instancesFilter,
    instancesSort: isSort(merged.instancesSort)
      ? merged.instancesSort
      : DEFAULT_SETTINGS.instancesSort,
    groups,
    ungroupedOrder:
      typeof merged.ungroupedOrder === 'number' && Number.isFinite(merged.ungroupedOrder)
        ? Math.max(0, Math.round(merged.ungroupedOrder))
        : groups.length,
    showLoaderOnCards:
      typeof merged.showLoaderOnCards === 'boolean'
        ? merged.showLoaderOnCards
        : DEFAULT_SETTINGS.showLoaderOnCards,
    alwaysCreateOfflineWithElySkin:
      typeof merged.alwaysCreateOfflineWithElySkin === 'boolean'
        ? merged.alwaysCreateOfflineWithElySkin
        : DEFAULT_SETTINGS.alwaysCreateOfflineWithElySkin,
    showGameLogsButton:
      typeof merged.showGameLogsButton === 'boolean'
        ? merged.showGameLogsButton
        : DEFAULT_SETTINGS.showGameLogsButton,
    skinImportScope:
      merged.skinImportScope === 'account' || merged.skinImportScope === 'all'
        ? merged.skinImportScope
        : DEFAULT_SETTINGS.skinImportScope,
    cardSize: isCardSize(merged.cardSize) ? merged.cardSize : DEFAULT_SETTINGS.cardSize,
    squareIcons:
      typeof merged.squareIcons === 'boolean' ? merged.squareIcons : DEFAULT_SETTINGS.squareIcons,
    autoDownloadJava:
      typeof merged.autoDownloadJava === 'boolean'
        ? merged.autoDownloadJava
        : DEFAULT_SETTINGS.autoDownloadJava,
    defaultFullscreen:
      typeof merged.defaultFullscreen === 'boolean'
        ? merged.defaultFullscreen
        : DEFAULT_SETTINGS.defaultFullscreen,
    defaultGameWidth: clamp(
      typeof merged.defaultGameWidth === 'number' && Number.isFinite(merged.defaultGameWidth)
        ? merged.defaultGameWidth
        : DEFAULT_SETTINGS.defaultGameWidth,
      320,
      7680,
    ),
    defaultGameHeight: clamp(
      typeof merged.defaultGameHeight === 'number' && Number.isFinite(merged.defaultGameHeight)
        ? merged.defaultGameHeight
        : DEFAULT_SETTINGS.defaultGameHeight,
      240,
      4320,
    ),
    defaultHideLauncher:
      typeof merged.defaultHideLauncher === 'boolean'
        ? merged.defaultHideLauncher
        : DEFAULT_SETTINGS.defaultHideLauncher,
    defaultCloseOnExit:
      typeof merged.defaultCloseOnExit === 'boolean'
        ? merged.defaultCloseOnExit
        : DEFAULT_SETTINGS.defaultCloseOnExit,
    downloadConcurrency: clamp(
      typeof merged.downloadConcurrency === 'number' && Number.isFinite(merged.downloadConcurrency)
        ? merged.downloadConcurrency
        : DEFAULT_SETTINGS.downloadConcurrency,
      MIN_DOWNLOAD_CONCURRENCY,
      MAX_DOWNLOAD_CONCURRENCY,
    ),
    hotkeys: normalizeHotkeyBindings(merged.hotkeys),
  }
}

export function updateSettings(patch: unknown): AppSettings {
  const parsed = settingsPatchSchema.parse(patch) as SettingsPatch
  const current = getSettings()
  const next: AppSettings = {
    ...current,
    ...parsed,
    instancesDirectory: parsed.instancesDirectory?.trim() || current.instancesDirectory,
    javaPath: parsed.javaPath?.trim() ?? current.javaPath,
    jvmArgs: parsed.jvmArgs?.trim() ?? current.jvmArgs,
  }
  next.minMemoryMb = clamp(next.minMemoryMb, 512, next.maxMemoryMb)
  next.maxMemoryMb = clamp(next.maxMemoryMb, next.minMemoryMb, 65536)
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
  const stored = getStore().get('window')
  const state: WindowState = {
    ...DEFAULT_WINDOW,
    ...stored,
    width: clamp(stored?.width ?? DEFAULT_WINDOW.width, DEFAULT_WINDOW.minWidth, 7680),
    height: clamp(stored?.height ?? DEFAULT_WINDOW.height, DEFAULT_WINDOW.minHeight, 4320),
  }

  // Одноразовая миграция старых размеров окна на актуальный размер.
  if ((stored?.windowVersion ?? 1) < WINDOW_VERSION) {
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
  getStore().set('window', { ...state, windowVersion: WINDOW_VERSION })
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
