import { Menu, Tray, app, nativeImage } from 'electron'
import path from 'node:path'
import { APP_NAME } from '@shared/constants'
import { markQuitting } from './app-state'
import { getResourcesPath } from './paths'
import { getSettings } from './store/settings'
import { sendLaunchSelected, sendNavigate, showMainWindow, toggleMainWindow } from './window'
import { logger } from './utils/logger'

let tray: Tray | null = null

/**
 * Стабильный GUID обязателен: без него Windows различает иконки по пути
 * к exe и оставляет «призраков» после обновлений/перезапусков из разных
 * папок. С GUID система заменяет ту же запись в трее, а не добавляет новую.
 */
const TRAY_GUID = 'd3b07384-d9a8-4b3a-9f2a-3f5c7e8b1a2c'

const LABELS = {
  ru: {
    open: 'Открыть EliteLauncher',
    instances: 'Мои версии',
    launch: 'Играть',
    settings: 'Настройки',
    quit: 'Выход',
  },
  en: {
    open: 'Open EliteLauncher',
    instances: 'My instances',
    launch: 'Play',
    settings: 'Settings',
    quit: 'Quit',
  },
} as const

export function createTray(): void {
  if (tray && !tray.isDestroyed()) return

  try {
    const iconPath = path.join(getResourcesPath(), 'tray.png')
    const image = nativeImage.createFromPath(iconPath)
    tray = new Tray(
      image.isEmpty() ? nativeImage.createEmpty() : image.resize({ width: 16, height: 16 }),
      TRAY_GUID,
    )
    tray.setToolTip(APP_NAME)
    tray.setContextMenu(buildMenu())
    tray.on('click', toggleMainWindow)
    tray.on('double-click', showMainWindow)
  } catch (error) {
    logger.error('Не удалось создать иконку в трее', error)
  }
}

export function refreshTrayMenu(): void {
  if (!tray || tray.isDestroyed()) return
  tray.setContextMenu(buildMenu())
}

function buildMenu(): Menu {
  const labels = LABELS[getSettings().language]

  return Menu.buildFromTemplate([
    {
      label: labels.open,
      click: showMainWindow,
    },
    {
      label: labels.instances,
      click: () => {
        showMainWindow()
        sendNavigate('instances')
      },
    },
    {
      label: labels.launch,
      click: () => {
        showMainWindow()
        sendLaunchSelected()
      },
    },
    { type: 'separator' },
    {
      label: labels.settings,
      click: () => {
        showMainWindow()
        sendNavigate('settings')
      },
    },
    { type: 'separator' },
    {
      label: labels.quit,
      click: () => {
        markQuitting()
        app.quit()
      },
    },
  ])
}

export function destroyTray(): void {
  if (tray && !tray.isDestroyed()) tray.destroy()
  tray = null
}
