import { registerAccountsHandlers } from './accounts'
import { registerAppHandlers } from './app'
import { registerGameHandlers } from './game'
import { registerIconsHandlers } from './icons'
import { registerInstancesHandlers } from './instances'
import { registerModsHandlers } from './mods'
import { registerSettingsHandlers } from './settings'
import { registerStatsHandlers } from './stats'
import { registerUpdaterHandlers } from './updater'
import { registerWindowHandlers } from './window'

export function registerIpcHandlers(): void {
  registerAppHandlers()
  registerSettingsHandlers()
  registerWindowHandlers()
  registerInstancesHandlers()
  registerIconsHandlers()
  registerGameHandlers()
  registerModsHandlers()
  registerAccountsHandlers()
  registerStatsHandlers()
  registerUpdaterHandlers()
}
