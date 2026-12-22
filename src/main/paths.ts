import { app } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import { APP_NAME } from '@shared/constants'

/**
 * В dev-режиме ресурсы лежат рядом с исходниками, в собранном приложении —
 * в process.resourcesPath/resources (см. extraResources в electron-builder.yml).
 */
export function getResourcesPath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'resources')
    : path.join(__dirname, '../../resources')
}

/** Папка инстансов по умолчанию: %APPDATA%/EliteLauncher/instances. */
export function getDefaultInstancesDirectory(): string {
  return path.join(app.getPath('appData'), APP_NAME, 'instances')
}

export function getLogsDirectory(): string {
  return path.join(app.getPath('userData'), 'logs')
}

export async function ensureDirectory(directory: string): Promise<void> {
  await fs.mkdir(directory, { recursive: true })
}

export async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target)
    return true
  } catch {
    return false
  }
}
