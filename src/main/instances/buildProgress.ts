import { BrowserWindow } from '../tauri/runtime'
import { IPC } from '@shared/constants'
import type { BuildProgress, BuildProgressStage } from '@shared/types/instance'
import type { DownloadControl } from '../minecraft/downloadControl'

export interface BuildProgressUpdate {
  stage: BuildProgressStage
  percent: number
  detail?: string
  buildName?: string
  paused?: boolean
}

export type BuildProgressReporter = (update: BuildProgressUpdate) => void

/**
 * Создаёт колбэк прогресса сборки, который уходит во все окна renderer.
 * События скачивания приходят очень часто, поэтому прогресс слегка
 * сглаживается по времени — иначе IPC заваливается сотнями сообщений в секунду.
 */
export function createBuildProgressReporter(
  instanceId: string,
  taskId: string,
  control?: DownloadControl,
): BuildProgressReporter {
  let lastSentAt = 0
  let lastPercent = -1
  let lastStage: BuildProgressStage | null = null
  let lastDetail: string | undefined
  let lastName: string | undefined
  let lastPaused = false

  return (update) => {
    const now = Date.now()
    const percent = Math.min(100, Math.max(0, Math.round(update.percent * 10) / 10))
    const paused = control ? control.paused : update.paused === true
    const nameChanged = update.buildName !== undefined && update.buildName !== lastName
    const stageChanged = update.stage !== lastStage
    const detailChanged = update.detail !== lastDetail
    const percentChanged = Math.abs(percent - lastPercent) >= 0.5
    const pausedChanged = paused !== lastPaused
    const finished = percent >= 100
    const shouldSend =
      nameChanged ||
      stageChanged ||
      pausedChanged ||
      finished ||
      ((percentChanged || (detailChanged && now - lastSentAt >= 250)) && now - lastSentAt >= 50)

    if (!shouldSend) return
    lastSentAt = now
    lastPercent = percent
    lastStage = update.stage
    lastDetail = update.detail
    lastPaused = paused
    if (update.buildName !== undefined) lastName = update.buildName

    const progress: BuildProgress = {
      taskId,
      instanceId,
      stage: update.stage,
      percent,
      paused,
      ...(lastName ? { buildName: lastName } : {}),
      ...(update.detail ? { detail: update.detail } : {}),
    }
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(IPC.instances.buildProgress, progress)
    }
  }
}
