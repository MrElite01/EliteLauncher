import { BrowserWindow, dialog, shell, type OpenDialogOptions } from '../tauri/runtime'
import { IPC } from '@shared/constants'
import {
  LOADER_TYPES,
  type CreateShortcutInput,
  type Instance,
  type InstanceServerHotkey,
  type LoaderType,
} from '@shared/types/instance'
import { ensureDirectory } from '../paths'
import { getSettings } from '../store/settings'
import { AppException, registerHandler } from '../utils/ipc'
import {
  copyInstance,
  createInstance,
  instancePath,
  listInstances,
  readInstanceById,
  removeInstance,
  scanInstances,
  setLoader,
  updateInstance,
} from '../instances/instanceScanner'
import { isInstanceInUse, runningInstanceId } from '../minecraft/launcher'
import { importDroppedFiles, inspectDroppedPaths } from '../instances/fileDrop'
import {
  exportInstanceArchive,
  importInstanceArchive,
  pickInstanceArchive,
} from '../instances/instanceArchive'
import {
  listInstanceBuilds,
  removeInstanceBuild,
  setInstanceBuildEnabled,
} from '../instances/builds'
import { importSmartDrop, inspectSmartDrop } from '../instances/smartDrop'
import { createBuildProgressReporter } from '../instances/buildProgress'
import {
  cancelBuildDownload,
  claimBuildControl,
  disposeBuildControl,
  ensureBuildControl,
  pauseBuildDownload,
  resumeBuildDownload,
} from '../instances/buildControl'
import {
  classifyWorldPaths,
  importWorlds,
  listWorlds,
  openWorldsFolder,
  removeWorld,
} from '../instances/worlds'
import { listServerHotkeys, listServers, saveServers } from '../instances/servers'
import {
  copyScreenshot,
  listScreenshots,
  openScreenshot,
  openScreenshotsFolder,
  removeScreenshot,
} from '../instances/screenshots'
import {
  listInstanceContent,
  openInstanceContentFolder,
  removeInstanceContent,
} from '../instances/content'
import { getLoaderSupport, listLoaderVersions } from '../instances/loaders'
import { listMinecraftVersions } from '../minecraft/versions'
import { archiveDeletedInstance } from '../store/stats'
import { createInstanceShortcut } from '../instances/shortcut'
import { hasActiveResourceDownloads } from '../resources/controls'
import { logger } from '../utils/logger'

/** Версии, удаление которых уже выполняется: защищает от повторного запроса. */
const deletingIds = new Set<string>()

/**
 * Инстансы живут на диске: instances/<id>/instance.cfg + .minecraft.
 * Renderer не работает с файлами напрямую — только через эти каналы.
 */
export function registerInstancesHandlers(): void {
  registerHandler(
    IPC.instances.list,
    async () => {
      const list = await listInstances()
      return withRunning(list)
    },
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.scan,
    async () => {
      const list = await scanInstances()
      return withRunning(list)
    },
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.create,
    async (_event, ...args) => createInstance(args[0]),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.update,
    async (_event, ...args) => {
      const id = stringArg(args[0])
      return updateInstance(id, args[1])
    },
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.delete,
    async (_event, ...args) => {
      const id = stringArg(args[0])
      if (deletingIds.has(id)) {
        throw new AppException('INSTANCES_FAILED', 'Удаление этой версии уже выполняется.')
      }
      assertInstanceDeletable(id)
      deletingIds.add(id)
      try {
        const instance = await readInstanceById(id)
        // Повторная проверка сужает окно гонки: пока читали конфиг, могли
        // стартовать игру или загрузку ресурсов.
        assertInstanceDeletable(id)
        await removeInstance(id)
        if (instance) {
          try {
            archiveDeletedInstance(instance)
          } catch (error) {
            logger.warn('Не удалось сохранить статистику удалённой версии', error)
          }
        }
      } finally {
        deletingIds.delete(id)
      }
    },
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.copy,
    async (_event, ...args) => {
      const id = stringArg(args[0])
      if (isInstanceInUse(id)) {
        throw new AppException(
          'INSTANCES_FAILED',
          'Сначала остановите игру или дождитесь окончания установки.',
        )
      }
      return copyInstance(id, args[1])
    },
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.setLoader,
    async (_event, ...args) => {
      const id = stringArg(args[0])
      if (isInstanceInUse(id)) {
        throw new AppException(
          'INSTANCES_FAILED',
          'Сначала остановите игру или дождитесь окончания установки.',
        )
      }
      return setLoader(id, args[1], typeof args[2] === 'string' ? args[2].trim() : undefined)
    },
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.loaderVersions,
    async (_event, ...args) => {
      const loader = isLoader(args[0]) ? args[0] : 'vanilla'
      const mcVersion = typeof args[1] === 'string' ? args[1].trim() : ''
      return listLoaderVersions(loader, mcVersion)
    },
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.minecraftVersions,
    async () => listMinecraftVersions(getSettings().downloadMirror),
    'DOWNLOAD_FAILED',
  )

  registerHandler(
    IPC.instances.loaderSupport,
    async (_event, ...args) => {
      const mcVersion = typeof args[0] === 'string' ? args[0].trim() : ''
      if (!mcVersion) {
        throw new AppException('VALIDATION_FAILED', 'Не указана версия Minecraft.')
      }
      return getLoaderSupport(mcVersion)
    },
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.inspectDrops,
    async (_event, ...args) => inspectDroppedPaths(args[0], args[1]),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.importFiles,
    async (_event, ...args) => importDroppedFiles(args[0], args[1]),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.content,
    async (_event, ...args) => listInstanceContent(args[0]),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.removeContent,
    async (_event, ...args) => removeInstanceContent(args[0], args[1], args[2]),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.openContentFolder,
    async (_event, ...args) => {
      await openInstanceContentFolder(args[0], args[1])
    },
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.openFolder,
    async (_event, ...args) => {
      const rawId = args[0]
      const instanceId = typeof rawId === 'string' ? rawId.trim() : ''
      const target = instanceId ? instancePath(instanceId) : getSettings().instancesDirectory

      await ensureDirectory(target)
      const error = await shell.openPath(target)
      if (error) {
        throw new AppException('SHELL_FAILED', 'Не удалось открыть папку версии.', error)
      }
    },
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.pickImportArchive,
    async () => pickInstanceArchive(),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.importArchive,
    async (_event, ...args) => importInstanceArchive(args[0]),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.exportArchive,
    async (event, ...args) => {
      const instanceId = typeof args[0] === 'string' ? args[0].trim() : ''
      const send = (processed: number, total: number, done?: boolean): void => {
        if (!event.sender.isDestroyed()) {
          event.sender.send(IPC.instances.exportProgress, {
            instanceId,
            processed,
            total,
            done: done === true,
          })
        }
      }
      try {
        return await exportInstanceArchive(args[0], send)
      } finally {
        send(0, 0, true)
      }
    },
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.createShortcut,
    async (_event, ...args) => {
      const input = args[0]
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new AppException('VALIDATION_FAILED', 'Некорректные параметры ярлыка.')
      }
      const value = input as Record<string, unknown>
      const instanceId = typeof value.instanceId === 'string' ? value.instanceId.trim() : ''
      if (!instanceId) {
        throw new AppException('VALIDATION_FAILED', 'Не указана версия для ярлыка.')
      }
      const instance = await readInstanceById(instanceId)
      const name =
        typeof value.name === 'string' && value.name.trim()
          ? value.name.trim()
          : (instance?.name ?? 'Minecraft')
      const shortcut: CreateShortcutInput = {
        instanceId,
        name,
        directory: typeof value.directory === 'string' ? value.directory : undefined,
        accountId: typeof value.accountId === 'string' ? value.accountId : undefined,
        server: typeof value.server === 'string' ? value.server : undefined,
        iconDataUrl: typeof value.iconDataUrl === 'string' ? value.iconDataUrl : undefined,
      }
      return createInstanceShortcut(shortcut)
    },
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.chooseShortcutFolder,
    async (event) => {
      const parent = BrowserWindow.fromWebContents(event.sender)
      const options: OpenDialogOptions = {
        title: 'Куда сохранить ярлык',
        properties: ['openDirectory', 'createDirectory'],
        buttonLabel: 'Выбрать папку',
      }
      try {
        const result = parent
          ? await dialog.showOpenDialog(parent, options)
          : await dialog.showOpenDialog(options)
        return result.canceled ? null : (result.filePaths[0] ?? null)
      } catch (error) {
        throw new AppException(
          'DIALOG_FAILED',
          'Не удалось открыть системный диалог выбора папки.',
          error instanceof Error ? error.message : String(error),
        )
      }
    },
    'DIALOG_FAILED',
  )

  registerHandler(
    IPC.instances.buildsList,
    async (_event, ...args) => listInstanceBuilds(args[0]),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.buildsSetEnabled,
    async (_event, ...args) => setInstanceBuildEnabled(args[0], args[1], args[2] === true),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.buildsRemove,
    async (_event, ...args) => removeInstanceBuild(args[0], args[1]),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.smartDropInspect,
    async (_event, ...args) => {
      const instanceId = stringArg(args[0])
      const taskId = typeof args[2] === 'string' ? args[2].trim() : ''
      const control = taskId ? ensureBuildControl(taskId) : null
      const progress = taskId
        ? createBuildProgressReporter(instanceId, taskId, control ?? undefined)
        : undefined
      try {
        const inspection = await inspectSmartDrop(args[0], args[1], progress)
        // Контрол нужен только если следом начнётся импорт сборки.
        if (!inspection.isBuild && control) disposeBuildControl(taskId, control)
        return inspection
      } catch (error) {
        if (control) disposeBuildControl(taskId, control)
        throw error
      }
    },
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.smartDropImport,
    async (_event, ...args) => {
      const instanceId = stringArg(args[0])
      const taskId = typeof args[4] === 'string' ? args[4].trim() : ''
      const control = taskId ? claimBuildControl(taskId) : null
      const progress = taskId
        ? createBuildProgressReporter(instanceId, taskId, control ?? undefined)
        : undefined
      try {
        return await importSmartDrop(
          args[0],
          args[1],
          args[2] === true,
          args[3],
          progress,
          control ?? undefined,
        )
      } finally {
        if (control) disposeBuildControl(taskId, control)
      }
    },
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.buildPause,
    (_event, ...args) => pauseBuildDownload(args[0]),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.buildResume,
    (_event, ...args) => resumeBuildDownload(args[0]),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.buildCancel,
    (_event, ...args) => cancelBuildDownload(args[0]),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.worlds,
    async (_event, ...args) => listWorlds(stringArg(args[0])),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.worldsRemove,
    async (_event, ...args) => removeWorld(stringArg(args[0]), args[1]),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.worldsOpenFolder,
    async (_event, ...args) => {
      await openWorldsFolder(stringArg(args[0]))
    },
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.worldsImport,
    async (_event, ...args) => importWorlds(stringArg(args[0]), args[1]),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.worldsClassify,
    async (_event, ...args) => classifyWorldPaths(args[0]),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.worldsPickArchives,
    async (event) => {
      const parent = BrowserWindow.fromWebContents(event.sender)
      const options: OpenDialogOptions = {
        title: 'Выберите архив карты (ZIP)',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Архивы карт', extensions: ['zip'] }],
      }
      const result = parent
        ? await dialog.showOpenDialog(parent, options)
        : await dialog.showOpenDialog(options)
      return result.canceled ? [] : result.filePaths
    },
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.worldsPickFolders,
    async (event) => {
      const parent = BrowserWindow.fromWebContents(event.sender)
      const options: OpenDialogOptions = {
        title: 'Выберите папку мира',
        properties: ['openDirectory', 'multiSelections'],
      }
      const result = parent
        ? await dialog.showOpenDialog(parent, options)
        : await dialog.showOpenDialog(options)
      return result.canceled ? [] : result.filePaths
    },
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.servers,
    async (_event, ...args) => listServers(stringArg(args[0])),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.serversSave,
    async (_event, ...args) => {
      const saved = await saveServers(stringArg(args[0]), args[1])
      broadcastServerHotkeys(await listServerHotkeys())
      return saved
    },
    'INSTANCES_FAILED',
  )

  registerHandler(IPC.instances.serverHotkeys, async () => listServerHotkeys(), 'INSTANCES_FAILED')

  registerHandler(
    IPC.instances.screenshots,
    async (_event, ...args) => listScreenshots(stringArg(args[0])),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.screenshotsRemove,
    async (_event, ...args) => removeScreenshot(stringArg(args[0]), args[1]),
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.screenshotsCopy,
    async (_event, ...args) => {
      await copyScreenshot(stringArg(args[0]), args[1])
    },
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.screenshotsOpen,
    async (_event, ...args) => {
      await openScreenshot(stringArg(args[0]), args[1])
    },
    'INSTANCES_FAILED',
  )

  registerHandler(
    IPC.instances.screenshotsOpenFolder,
    async (_event, ...args) => {
      await openScreenshotsFolder(stringArg(args[0]))
    },
    'INSTANCES_FAILED',
  )
}

function stringArg(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppException('VALIDATION_FAILED', 'Некорректный идентификатор версии.')
  }
  return value.trim()
}

/** Не даёт удалить версию, которая используется игрой, установкой или загрузкой ресурсов. */
function assertInstanceDeletable(id: string): void {
  if (isInstanceInUse(id)) {
    throw new AppException(
      'INSTANCES_FAILED',
      'Сначала остановите игру или дождитесь окончания установки.',
    )
  }
  if (hasActiveResourceDownloads(id)) {
    throw new AppException(
      'INSTANCES_FAILED',
      'Сначала дождитесь окончания активных загрузок ресурсов для этой версии или отмените их.',
    )
  }
}

/** Сообщает открытому окну, что список серверных горячих клавиш изменился. */
function broadcastServerHotkeys(hotkeys: InstanceServerHotkey[]): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(IPC.instances.serverHotkeysChanged, hotkeys)
    }
  }
}

/** Синхронизирует флаг running с реально запущенным Java-процессом. */
function withRunning(list: Instance[]): Instance[] {
  const runningId = runningInstanceId()
  return list.map((instance) => ({ ...instance, running: instance.id === runningId }))
}

function isLoader(value: unknown): value is LoaderType {
  return typeof value === 'string' && (LOADER_TYPES as readonly string[]).includes(value)
}
