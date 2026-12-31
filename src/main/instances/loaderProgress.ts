import { BrowserWindow } from '../tauri/runtime'
import { IPC } from '@shared/constants'
import type { LoaderInstallProgress, LoaderInstallStage, LoaderType } from '@shared/types/instance'

export type LoaderReporter = (stage: LoaderInstallStage, percent: number, detail?: string) => void

/** Создаёт колбэк прогресса, который уходит во все окна renderer. */
export function createLoaderReporter(taskId: string, loader: LoaderType): LoaderReporter {
  return (stage, percent, detail) => {
    const progress: LoaderInstallProgress = {
      taskId,
      loader,
      stage,
      percent: Math.min(100, Math.max(0, Math.round(percent))),
      detail,
    }
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(IPC.instances.loaderProgress, progress)
    }
  }
}
