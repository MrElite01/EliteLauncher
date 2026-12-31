import { BrowserWindow } from '../tauri/runtime'
import { IPC } from '@shared/constants'
import { DEFAULT_SETTINGS } from '@shared/types/settings'
import { listInstances, updateInstance } from '../instances/instanceScanner'
import {
  addCustomIcon,
  customIconIdFromKey,
  listCustomIcons,
  removeCustomIcon,
} from '../icons/customIcons'
import { getSettings, updateSettings } from '../store/settings'
import { AppException, registerHandler } from '../utils/ipc'

/** Очередь удалений: параллельные запросы не оставляют висячих ссылок. */
let iconQueue: Promise<unknown> = Promise.resolve()

function withIconLock<T>(task: () => Promise<T>): Promise<T> {
  const run = iconQueue.catch(() => undefined).then(task)
  iconQueue = run
  return run
}

export function registerIconsHandlers(): void {
  registerHandler(IPC.icons.list, () => listCustomIcons(), 'VALIDATION_FAILED')

  registerHandler(IPC.icons.add, () => addCustomIcon(), 'VALIDATION_FAILED')

  registerHandler(
    IPC.icons.remove,
    async (_event, ...args) => {
      const key = typeof args[0] === 'string' ? args[0].trim() : ''
      if (!key || !customIconIdFromKey(key)) {
        throw new AppException('VALIDATION_FAILED', 'Некорректный значок.')
      }

      await withIconLock(async () => {
        // Сначала убираем все ссылки на значок: если удалить файл первым, а
        // обновление версий/настроек упадёт, останутся висячие iconKey.
        const instances = await listInstances()
        const affected = instances.filter((instance) => instance.iconKey === key)
        await Promise.all(affected.map((instance) => updateInstance(instance.id, { iconKey: '' })))

        if (getSettings().defaultInstanceIcon === key) {
          const next = updateSettings({
            defaultInstanceIcon: DEFAULT_SETTINGS.defaultInstanceIcon,
          })
          broadcastSettings(next)
        }

        // Затем удаляем сам значок. force: true не падает, если файл уже пропал.
        await removeCustomIcon(key)
      })
    },
    'VALIDATION_FAILED',
  )
}

function broadcastSettings(settings: ReturnType<typeof getSettings>): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(IPC.settings.changed, settings)
    }
  }
}
