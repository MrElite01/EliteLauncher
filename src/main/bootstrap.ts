import { app } from 'electron'
import path from 'node:path'
import { APP_NAME } from '@shared/constants'

/**
 * Имя и userData нужно выставить до создания electron-store.
 * Иначе настройки могут остаться в папке старого Aurora Launcher.
 */
app.setName(APP_NAME)
app.setPath('userData', path.join(app.getPath('appData'), APP_NAME))
