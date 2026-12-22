import { IPC } from '@shared/constants'
import { checkForUpdates, downloadUpdate, getUpdateState, installUpdate } from '../updater'
import { registerHandler } from '../utils/ipc'

export function registerUpdaterHandlers(): void {
  registerHandler(IPC.updater.check, () => checkForUpdates(true), 'UPDATE_FAILED')
  registerHandler(IPC.updater.download, () => downloadUpdate(), 'UPDATE_FAILED')
  registerHandler(IPC.updater.install, () => installUpdate(), 'UPDATE_FAILED')
  registerHandler(IPC.updater.state, () => getUpdateState(), 'UPDATE_FAILED')
}
