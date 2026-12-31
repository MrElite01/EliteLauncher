import { BrowserWindow } from '../tauri/runtime'
import { IPC } from '@shared/constants'
import type {
  ModInstallProgress,
  PendingResourceDownload,
  ResourceInstallSelection,
} from '@shared/types/modrinth'
import { inspectMod, installMod, searchMods } from '../modrinth/api'
import { readInstanceById } from '../instances/instanceScanner'
import {
  ensureShaderLoaderForInstance,
  getShaderLoaderOptionsForInstance,
  installResources,
  listResourceVersions,
  searchResources,
} from '../resources/library'
import {
  cancelResourceDownload,
  createResourceControl,
  disposeResourceControl,
  hasResourceControl,
  pauseResourceDownload,
  resumeResourceDownload,
} from '../resources/controls'
import {
  dropPendingDownload,
  findPendingDownload,
  listPendingDownloads,
} from '../resources/pending'
import { getModLibrary, renamePinned, toggleFavorite, togglePinned } from '../store/modLibrary'
import { hasOptiFineVersion } from '../resources/optifine'
import { AppException, registerHandler } from '../utils/ipc'
import { logger } from '../utils/logger'

/** Версии, для которых сейчас восстанавливается очередь загрузок. */
const resumingInstances = new Set<string>()

export function registerModsHandlers(): void {
  registerHandler(
    IPC.mods.search,
    async (_event, ...args) => searchMods(args[0]),
    'DOWNLOAD_FAILED',
  )

  registerHandler(
    IPC.mods.inspect,
    async (_event, ...args) => {
      const instanceId = typeof args[0] === 'string' ? args[0] : ''
      const projectId = typeof args[1] === 'string' ? args[1] : ''
      return inspectMod(instanceId, projectId)
    },
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.mods.install,
    async (_event, ...args) => {
      const instanceId = typeof args[0] === 'string' ? args[0].trim() : ''
      const projectId = typeof args[1] === 'string' ? args[1].trim() : ''
      if (!instanceId || !projectId) {
        throw new AppException('VALIDATION_FAILED', 'Не указан мод или версия для установки.')
      }
      const options =
        args[2] && typeof args[2] === 'object' && !Array.isArray(args[2])
          ? (args[2] as Record<string, unknown>)
          : {}
      const selection: ResourceInstallSelection = {
        source: 'modrinth',
        kind: 'mod',
        projectId,
        title:
          typeof options.title === 'string' && options.title.trim()
            ? options.title.trim()
            : projectId,
        versionId: typeof options.versionId === 'string' ? options.versionId.trim() : '',
      }
      // Установка мода из старой модалки тоже становится фоновой загрузкой:
      // её видно в главном меню, можно поставить на паузу/отменить и продолжить
      // после перезапуска.
      const { key, control } = createResourceControl(instanceId, selection, broadcastProgress)
      try {
        return await installMod(
          instanceId,
          projectId,
          args[2],
          (progress) => control.progress(progress),
          control,
        )
      } catch (error) {
        if (!control.cancelled) {
          // Терминальное событие при ошибке: карточка загрузки не должна
          // остаться в списке навсегда.
          control.progress({
            instanceId,
            projectId,
            title: selection.title,
            stage: 'cancelled',
            percent: 0,
            installedFiles: 0,
            totalFiles: 0,
          })
        }
        throw error
      } finally {
        disposeResourceControl(key, control)
      }
    },
    'INSTANCES_FAILED',
  )

  registerHandler(IPC.mods.library, () => getModLibrary(), 'INSTANCES_FAILED')

  registerHandler(
    IPC.mods.toggleFavorite,
    (_event, ...args) => toggleFavorite(args[0]),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.mods.togglePinned,
    (_event, ...args) => togglePinned(args[0]),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.mods.renamePinned,
    (_event, ...args) => renamePinned(args[0], args[1]),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.resources.search,
    async (_event, ...args) => searchResources(args[0]),
    'DOWNLOAD_FAILED',
  )

  registerHandler(
    IPC.resources.versions,
    async (_event, ...args) => listResourceVersions(args[0]),
    'DOWNLOAD_FAILED',
  )

  registerHandler(
    IPC.resources.install,
    async (_event, ...args) => {
      const instanceId = typeof args[0] === 'string' ? args[0] : ''
      return installResources(instanceId, args[1], broadcastProgress)
    },
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.resources.shaderLoader,
    async (_event, ...args) => ensureShaderLoaderForInstance(args[0], args[1]),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.resources.shaderLoaderOptions,
    async (_event, ...args) => getShaderLoaderOptionsForInstance(args[0]),
    'DOWNLOAD_FAILED',
  )

  registerHandler(
    IPC.resources.optifineAvailable,
    async (_event, ...args) => {
      const instanceId = typeof args[0] === 'string' ? args[0] : ''
      const instance = await readInstanceById(instanceId)
      if (!instance) throw new AppException('INSTANCES_FAILED', 'Версия не найдена.')
      return hasOptiFineVersion(instance.mcVersion, instance.loader)
    },
    'DOWNLOAD_FAILED',
  )

  registerHandler(
    IPC.resources.pending,
    async () => {
      // Записи удалённых версий нечего возобновлять — заодно чистим файл.
      const restored: PendingResourceDownload[] = []
      for (const item of listPendingDownloads()) {
        const instance = await readInstanceById(item.instanceId)
        if (!instance) {
          dropPendingDownload(item.instanceId, item.projectId)
          continue
        }
        restored.push(item)
      }
      return restored
    },
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.resources.pause,
    (_event, ...args) => pauseResourceDownload(args[0], args[1]),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.resources.resume,
    async (_event, ...args) => {
      // Сначала пробуем снять паузу у живой загрузки.
      if (resumeResourceDownload(args[0], args[1])) return true

      // После перезапуска контрола нет: возобновляем установку из записи.
      const ids = parseDownloadIds(args[0], args[1])
      if (!ids) return false
      const pending = findPendingDownload(ids.instanceId, ids.projectId)
      if (!pending) return false

      if (resumingInstances.has(ids.instanceId)) return false
      // Продолжаем все ожидающие загрузки этой версии одной очередью:
      // после завершения одного мода следующий начнётся сам, без нажатий.
      const queue = [
        pending,
        ...listPendingDownloads().filter(
          (item) =>
            item.instanceId === ids.instanceId &&
            item.projectId !== pending.projectId &&
            !hasResourceControl(item.instanceId, item.projectId),
        ),
      ]
      resumingInstances.add(ids.instanceId)
      void installResources(
        ids.instanceId,
        queue.map((item) => item.selection),
        broadcastProgress,
      )
        .catch((error: unknown) => {
          logger.warn(`Не удалось возобновить загрузки версии «${pending.title}»`, error)
        })
        .finally(() => {
          resumingInstances.delete(ids.instanceId)
        })
      return true
    },
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.resources.cancel,
    (_event, ...args) => {
      if (cancelResourceDownload(args[0], args[1])) return true

      // Контрола нет — значит загрузка ждёт продолжения после перезапуска.
      const ids = parseDownloadIds(args[0], args[1])
      if (!ids) return false
      const pending = findPendingDownload(ids.instanceId, ids.projectId)
      if (!pending) return false
      dropPendingDownload(ids.instanceId, ids.projectId)
      broadcastProgress({
        instanceId: ids.instanceId,
        projectId: ids.projectId,
        title: pending.title,
        stage: 'cancelled',
        percent: pending.percent,
        installedFiles: pending.installedFiles,
        totalFiles: pending.totalFiles,
      })
      return true
    },
    'INSTANCES_FAILED',
  )
}

/** Проверяет пару идентификаторов из IPC перед работой с файлом загрузок. */
function parseDownloadIds(
  rawInstanceId: unknown,
  rawProjectId: unknown,
): { instanceId: string; projectId: string } | null {
  if (typeof rawInstanceId !== 'string' || typeof rawProjectId !== 'string') return null
  const instanceId = rawInstanceId.trim()
  const projectId = rawProjectId.trim()
  if (!instanceId || !projectId) return null
  return { instanceId, projectId }
}

function broadcastProgress(progress: ModInstallProgress): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(IPC.mods.progress, progress)
  }
}
