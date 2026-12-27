import { create } from 'zustand'
import { DEFAULT_SETTINGS, type AppSettings, type SettingsPatch } from '@shared/types/settings'
import { ipc } from '../lib/ipc'

function sameSettings(left: AppSettings, right: AppSettings): boolean {
  if (left === right) return true
  return (
    left.theme === right.theme &&
    left.language === right.language &&
    left.syncMinecraftLanguage === right.syncMinecraftLanguage &&
    left.instancesDirectory === right.instancesDirectory &&
    left.defaultInstanceIcon === right.defaultInstanceIcon &&
    left.randomDefaultIcon === right.randomDefaultIcon &&
    left.minimizeToTray === right.minimizeToTray &&
    left.launchAtLogin === right.launchAtLogin &&
    left.launchAfterInstall === right.launchAfterInstall &&
    left.javaPath === right.javaPath &&
    left.minMemoryMb === right.minMemoryMb &&
    left.maxMemoryMb === right.maxMemoryMb &&
    left.jvmArgs === right.jvmArgs &&
    left.downloadMirror === right.downloadMirror &&
    left.curseForgeApiKey === right.curseForgeApiKey &&
    left.instancesFilter === right.instancesFilter &&
    left.instancesSort === right.instancesSort &&
    left.ungroupedOrder === right.ungroupedOrder &&
    left.showLoaderOnCards === right.showLoaderOnCards &&
    left.alwaysCreateOfflineWithElySkin === right.alwaysCreateOfflineWithElySkin &&
    left.showGameLogsButton === right.showGameLogsButton &&
    left.skinImportScope === right.skinImportScope &&
    left.cardSize === right.cardSize &&
    left.squareIcons === right.squareIcons &&
    left.autoDownloadJava === right.autoDownloadJava &&
    left.defaultFullscreen === right.defaultFullscreen &&
    left.defaultGameWidth === right.defaultGameWidth &&
    left.defaultGameHeight === right.defaultGameHeight &&
    left.defaultHideLauncher === right.defaultHideLauncher &&
    left.defaultCloseOnExit === right.defaultCloseOnExit &&
    left.downloadConcurrency === right.downloadConcurrency &&
    JSON.stringify(left.groups) === JSON.stringify(right.groups) &&
    JSON.stringify(left.hotkeys) === JSON.stringify(right.hotkeys)
  )
}

interface SettingsStore {
  settings: AppSettings
  loaded: boolean
  saving: boolean
  load: () => Promise<boolean>
  update: (patch: SettingsPatch) => Promise<AppSettings>
  reset: () => Promise<AppSettings>
  applyRemote: (settings: AppSettings) => void
}

export const useSettingsStore = create<SettingsStore>((set, get) => ({
  settings: DEFAULT_SETTINGS,
  loaded: false,
  saving: false,

  load: async () => {
    try {
      const settings = await ipc.settings.get()
      set({ settings, loaded: true })
      return true
    } catch {
      set({ loaded: true })
      return false
    }
  },

  update: async (patch) => {
    const previous = get().settings
    set({ settings: { ...previous, ...patch }, saving: true })
    try {
      const settings = await ipc.settings.update(patch)
      const current = get().settings
      set({ settings: sameSettings(current, settings) ? current : settings, saving: false })
      return settings
    } catch (error) {
      set({ settings: previous, saving: false })
      throw error
    }
  },

  reset: async () => {
    const settings = await ipc.settings.reset()
    const current = get().settings
    set({ settings: sameSettings(current, settings) ? current : settings })
    return settings
  },

  applyRemote: (settings) => {
    const current = get().settings
    if (sameSettings(current, settings)) return
    set({ settings })
  },
}))
