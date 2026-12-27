import { Menu, Tray, app, nativeImage } from 'electron'
import path from 'node:path'
import { APP_NAME, type Language } from '@shared/constants'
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

const LABELS: Record<
  Language,
  { open: string; instances: string; launch: string; settings: string; quit: string }
> = {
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
  de: {
    open: 'EliteLauncher öffnen',
    instances: 'Meine Instanzen',
    launch: 'Spielen',
    settings: 'Einstellungen',
    quit: 'Beenden',
  },
  fr: {
    open: 'Ouvrir EliteLauncher',
    instances: 'Mes instances',
    launch: 'Jouer',
    settings: 'Paramètres',
    quit: 'Quitter',
  },
  es: {
    open: 'Abrir EliteLauncher',
    instances: 'Mis instancias',
    launch: 'Jugar',
    settings: 'Ajustes',
    quit: 'Salir',
  },
  it: {
    open: 'Apri EliteLauncher',
    instances: 'Le mie istanze',
    launch: 'Gioca',
    settings: 'Impostazioni',
    quit: 'Esci',
  },
  pt: {
    open: 'Abrir EliteLauncher',
    instances: 'Minhas instâncias',
    launch: 'Jogar',
    settings: 'Configurações',
    quit: 'Sair',
  },
  pl: {
    open: 'Otwórz EliteLauncher',
    instances: 'Moje instancje',
    launch: 'Graj',
    settings: 'Ustawienia',
    quit: 'Zakończ',
  },
  tr: {
    open: "EliteLauncher'ı Aç",
    instances: 'Örneklerim',
    launch: 'Oyna',
    settings: 'Ayarlar',
    quit: 'Çıkış',
  },
  zh: {
    open: '打开 EliteLauncher',
    instances: '我的实例',
    launch: '开始游戏',
    settings: '设置',
    quit: '退出',
  },
}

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
    tray = null
    logger.error('Не удалось создать иконку в трее', error)
  }
}

/** Доступна ли иконка в трее: без неё прятать окно некуда. */
export function isTrayAvailable(): boolean {
  return Boolean(tray && !tray.isDestroyed())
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
