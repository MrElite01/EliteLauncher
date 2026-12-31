import fs from 'node:fs/promises'
import path from 'node:path'
import { APP_NAME } from '@shared/constants'
import { hostInfo } from './tauri/host'

/**
 * Ресурсы времени выполнения (иконки, forge, rar, ...) лежат в
 * `<папка установки>/resources/resources` (в dev — `src-tauri/resources/resources`).
 */
export function getResourcesPath(): string {
  return path.join(hostInfo.resourcesPath, 'resources')
}

/** Папка инстансов по умолчанию: %APPDATA%/EliteLauncher/instances. */
export function getDefaultInstancesDirectory(): string {
  return path.join(hostInfo.appData, APP_NAME, 'instances')
}

export function getLogsDirectory(): string {
  return path.join(hostInfo.userData, 'logs')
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
