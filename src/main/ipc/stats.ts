import { IPC } from '@shared/constants'
import { getPlaytimeArchive } from '../store/stats'
import { registerHandler } from '../utils/ipc'

export function registerStatsHandlers(): void {
  registerHandler(IPC.stats.archive, () => getPlaytimeArchive(), 'INSTANCES_FAILED')
}
