import { IPC } from '@shared/constants'
import { listInstances, updateInstance } from '../instances/instanceScanner'
import { addCustomIcon, listCustomIcons, removeCustomIcon } from '../icons/customIcons'
import { AppException, registerHandler } from '../utils/ipc'

export function registerIconsHandlers(): void {
  registerHandler(IPC.icons.list, () => listCustomIcons(), 'VALIDATION_FAILED')

  registerHandler(IPC.icons.add, () => addCustomIcon(), 'VALIDATION_FAILED')

  registerHandler(
    IPC.icons.remove,
    async (_event, ...args) => {
      const key = typeof args[0] === 'string' ? args[0].trim() : ''
      if (!key) throw new AppException('VALIDATION_FAILED', 'Некорректный значок.')

      await removeCustomIcon(key)

      // Версии, которые использовали удалённый значок, возвращаются к стандартному.
      const instances = await listInstances()
      const affected = instances.filter((instance) => instance.iconKey === key)
      await Promise.all(affected.map((instance) => updateInstance(instance.id, { iconKey: '' })))
    },
    'VALIDATION_FAILED',
  )
}
