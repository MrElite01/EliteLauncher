import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import { IPC, type AppView } from '@shared/constants'
import type { IpcResult, LauncherApi } from '@shared/ipc'
import type {
  BuildProgress,
  LoaderInstallProgress,
  InstanceServerHotkey,
} from '@shared/types/instance'
import type { GameExitInfo, GameLogLine, GameProgress } from '@shared/types/minecraft'
import type { ModInstallProgress } from '@shared/types/modrinth'
import type { AppSettings } from '@shared/types/settings'
import type { UpdateState } from '@shared/types/updater'

function invoke<T>(channel: string, ...args: unknown[]): Promise<IpcResult<T>> {
  return ipcRenderer.invoke(channel, ...args) as Promise<IpcResult<T>>
}

const api: LauncherApi = {
  app: {
    getInfo: () => invoke(IPC.app.info),
    openExternal: (url) => invoke(IPC.app.openExternal, url),
    openUserData: () => invoke(IPC.app.openUserData),
    quit: () => invoke(IPC.app.quit),
    uninstall: () => invoke(IPC.app.uninstall),
  },
  updater: {
    check: () => invoke(IPC.updater.check),
    download: () => invoke(IPC.updater.download),
    install: () => invoke(IPC.updater.install),
    state: () => invoke(IPC.updater.state),
    onState: (listener) => {
      const handler = (_event: IpcRendererEvent, state: UpdateState): void => listener(state)
      ipcRenderer.on(IPC.updater.state, handler)
      return () => ipcRenderer.removeListener(IPC.updater.state, handler)
    },
  },
  window: {
    minimize: () => invoke(IPC.window.minimize),
    toggleMaximize: () => invoke(IPC.window.toggleMaximize),
    close: () => invoke(IPC.window.close),
    isMaximized: () => invoke(IPC.window.isMaximized),
    onMaximizedChange: (listener) => {
      const handler = (_event: IpcRendererEvent, maximized: boolean): void => listener(maximized)
      ipcRenderer.on(IPC.window.maximizedChanged, handler)
      return () => ipcRenderer.removeListener(IPC.window.maximizedChanged, handler)
    },
  },
  settings: {
    get: () => invoke(IPC.settings.get),
    update: (patch) => invoke(IPC.settings.update, patch),
    reset: () => invoke(IPC.settings.reset),
    chooseInstancesDirectory: () => invoke(IPC.settings.chooseInstancesDirectory),
    chooseJavaPath: () => invoke(IPC.settings.chooseJavaPath),
    openInstancesDirectory: () => invoke(IPC.settings.openInstancesDirectory),
    onChanged: (listener) => {
      const handler = (_event: IpcRendererEvent, settings: AppSettings): void => listener(settings)
      ipcRenderer.on(IPC.settings.changed, handler)
      return () => ipcRenderer.removeListener(IPC.settings.changed, handler)
    },
  },
  instances: {
    list: () => invoke(IPC.instances.list),
    scan: () => invoke(IPC.instances.scan),
    create: (input) => invoke(IPC.instances.create, input),
    update: (instanceId, patch) => invoke(IPC.instances.update, instanceId, patch),
    delete: (instanceId) => invoke(IPC.instances.delete, instanceId),
    copy: (instanceId, options) => invoke(IPC.instances.copy, instanceId, options),
    setLoader: (instanceId, loader, loaderVersion) =>
      invoke(IPC.instances.setLoader, instanceId, loader, loaderVersion),
    loaderVersions: (loader, mcVersion) => invoke(IPC.instances.loaderVersions, loader, mcVersion),
    loaderSupport: (mcVersion) => invoke(IPC.instances.loaderSupport, mcVersion),
    minecraftVersions: () => invoke(IPC.instances.minecraftVersions),
    onLoaderProgress: (listener) => {
      const handler = (_event: IpcRendererEvent, progress: LoaderInstallProgress): void =>
        listener(progress)
      ipcRenderer.on(IPC.instances.loaderProgress, handler)
      return () => ipcRenderer.removeListener(IPC.instances.loaderProgress, handler)
    },
    inspectDrops: (instanceId, files) =>
      invoke(
        IPC.instances.inspectDrops,
        instanceId,
        files.map((file) => webUtils.getPathForFile(file)),
      ),
    importFiles: (instanceId, entries) => invoke(IPC.instances.importFiles, instanceId, entries),
    content: (instanceId) => invoke(IPC.instances.content, instanceId),
    removeContent: (instanceId, kind, fileName) =>
      invoke(IPC.instances.removeContent, instanceId, kind, fileName),
    openContentFolder: (instanceId, kind) =>
      invoke(IPC.instances.openContentFolder, instanceId, kind),
    openFolder: (instanceId) => invoke(IPC.instances.openFolder, instanceId),
    pickImportArchive: () => invoke(IPC.instances.pickImportArchive),
    pathForFile: (file) => webUtils.getPathForFile(file),
    importArchive: (filePath) => invoke(IPC.instances.importArchive, filePath),
    importArchiveFile: (file) => invoke(IPC.instances.importArchive, webUtils.getPathForFile(file)),
    exportArchive: (instanceId) => invoke(IPC.instances.exportArchive, instanceId),
    createShortcut: (input) => invoke(IPC.instances.createShortcut, input),
    chooseShortcutFolder: () => invoke(IPC.instances.chooseShortcutFolder),
    onExportProgress: (listener) => {
      const handler = (
        _event: IpcRendererEvent,
        progress: { instanceId: string; processed: number; total: number; done?: boolean },
      ): void => listener(progress)
      ipcRenderer.on(IPC.instances.exportProgress, handler)
      return () => ipcRenderer.removeListener(IPC.instances.exportProgress, handler)
    },
    buildsList: (instanceId) => invoke(IPC.instances.buildsList, instanceId),
    buildsSetEnabled: (instanceId, buildId, enabled) =>
      invoke(IPC.instances.buildsSetEnabled, instanceId, buildId, enabled),
    buildsRemove: (instanceId, buildId) => invoke(IPC.instances.buildsRemove, instanceId, buildId),
    smartDropInspect: (instanceId, files, taskId) =>
      invoke(
        IPC.instances.smartDropInspect,
        instanceId,
        files.map((file) => webUtils.getPathForFile(file)),
        taskId,
      ),
    smartDropImport: (instanceId, files, force, skip, taskId) =>
      invoke(
        IPC.instances.smartDropImport,
        instanceId,
        files.map((file) => webUtils.getPathForFile(file)),
        force,
        skip ?? [],
        taskId,
      ),
    onBuildProgress: (listener) => {
      const handler = (_event: IpcRendererEvent, progress: BuildProgress): void =>
        listener(progress)
      ipcRenderer.on(IPC.instances.buildProgress, handler)
      return () => ipcRenderer.removeListener(IPC.instances.buildProgress, handler)
    },
    buildPause: (taskId) => invoke(IPC.instances.buildPause, taskId),
    buildResume: (taskId) => invoke(IPC.instances.buildResume, taskId),
    buildCancel: (taskId) => invoke(IPC.instances.buildCancel, taskId),
    worlds: (instanceId) => invoke(IPC.instances.worlds, instanceId),
    worldsRemove: (instanceId, folder) => invoke(IPC.instances.worldsRemove, instanceId, folder),
    worldsOpenFolder: (instanceId) => invoke(IPC.instances.worldsOpenFolder, instanceId),
    worldsImport: (instanceId, paths) => invoke(IPC.instances.worldsImport, instanceId, paths),
    worldsClassify: (paths) => invoke(IPC.instances.worldsClassify, paths),
    worldsPickArchives: () => invoke(IPC.instances.worldsPickArchives),
    worldsPickFolders: () => invoke(IPC.instances.worldsPickFolders),
    servers: (instanceId) => invoke(IPC.instances.servers, instanceId),
    serversSave: (instanceId, servers) => invoke(IPC.instances.serversSave, instanceId, servers),
    serverHotkeys: () => invoke(IPC.instances.serverHotkeys),
    onServerHotkeysChanged: (listener) => {
      const handler = (_event: IpcRendererEvent, hotkeys: InstanceServerHotkey[]): void =>
        listener(hotkeys)
      ipcRenderer.on(IPC.instances.serverHotkeysChanged, handler)
      return () => ipcRenderer.removeListener(IPC.instances.serverHotkeysChanged, handler)
    },
    screenshots: (instanceId) => invoke(IPC.instances.screenshots, instanceId),
    screenshotsRemove: (instanceId, name) =>
      invoke(IPC.instances.screenshotsRemove, instanceId, name),
    screenshotsCopy: (instanceId, name) => invoke(IPC.instances.screenshotsCopy, instanceId, name),
    screenshotsOpen: (instanceId, name) => invoke(IPC.instances.screenshotsOpen, instanceId, name),
    screenshotsOpenFolder: (instanceId) => invoke(IPC.instances.screenshotsOpenFolder, instanceId),
  },
  icons: {
    list: () => invoke(IPC.icons.list),
    add: () => invoke(IPC.icons.add),
    remove: (key) => invoke(IPC.icons.remove, key),
  },
  game: {
    setRunning: (running) => invoke(IPC.game.setRunning, running),
    launch: (instanceId, options) => invoke(IPC.game.launch, instanceId, options),
    install: (instanceId) => invoke(IPC.game.install, instanceId),
    stop: (instanceId) => invoke(IPC.game.stop, instanceId),
    javaDetect: (mcVersion, force) => invoke(IPC.game.javaDetect, mcVersion, force),
    onProgress: (listener) => {
      const handler = (_event: IpcRendererEvent, progress: GameProgress): void => listener(progress)
      ipcRenderer.on(IPC.game.progress, handler)
      return () => ipcRenderer.removeListener(IPC.game.progress, handler)
    },
    onLog: (listener) => {
      const handler = (_event: IpcRendererEvent, line: GameLogLine): void => listener(line)
      ipcRenderer.on(IPC.game.log, handler)
      return () => ipcRenderer.removeListener(IPC.game.log, handler)
    },
    onExit: (listener) => {
      const handler = (_event: IpcRendererEvent, info: GameExitInfo): void => listener(info)
      ipcRenderer.on(IPC.game.exit, handler)
      return () => ipcRenderer.removeListener(IPC.game.exit, handler)
    },
  },
  mods: {
    search: (request) => invoke(IPC.mods.search, request),
    inspect: (instanceId, projectId) => invoke(IPC.mods.inspect, instanceId, projectId),
    install: (instanceId, projectId, options) =>
      invoke(IPC.mods.install, instanceId, projectId, options),
    onProgress: (listener) => {
      const handler = (_event: IpcRendererEvent, progress: ModInstallProgress): void =>
        listener(progress)
      ipcRenderer.on(IPC.mods.progress, handler)
      return () => ipcRenderer.removeListener(IPC.mods.progress, handler)
    },
    library: () => invoke(IPC.mods.library),
    toggleFavorite: (entry) => invoke(IPC.mods.toggleFavorite, entry),
    togglePinned: (entry) => invoke(IPC.mods.togglePinned, entry),
    renamePinned: (projectId, title) => invoke(IPC.mods.renamePinned, projectId, title),
  },
  resources: {
    search: (request) => invoke(IPC.resources.search, request),
    versions: (input) => invoke(IPC.resources.versions, input),
    install: (instanceId, selections) => invoke(IPC.resources.install, instanceId, selections),
    ensureShaderLoader: (instanceId, loader) =>
      invoke(IPC.resources.shaderLoader, instanceId, loader),
    shaderLoaderOptions: (instanceId) => invoke(IPC.resources.shaderLoaderOptions, instanceId),
    optifineAvailable: (instanceId) => invoke(IPC.resources.optifineAvailable, instanceId),
    pending: () => invoke(IPC.resources.pending),
    pause: (instanceId, projectId) => invoke(IPC.resources.pause, instanceId, projectId),
    resume: (instanceId, projectId) => invoke(IPC.resources.resume, instanceId, projectId),
    cancel: (instanceId, projectId) => invoke(IPC.resources.cancel, instanceId, projectId),
    onProgress: (listener) => {
      const handler = (_event: IpcRendererEvent, progress: ModInstallProgress): void =>
        listener(progress)
      ipcRenderer.on(IPC.mods.progress, handler)
      return () => ipcRenderer.removeListener(IPC.mods.progress, handler)
    },
  },
  accounts: {
    list: () => invoke(IPC.accounts.list),
    addOffline: (name, options) => invoke(IPC.accounts.addOffline, name, options),
    addEly: (input) => invoke(IPC.accounts.addEly, input),
    unlinkEly: (accountId) => invoke(IPC.accounts.unlinkEly, accountId),
    reorder: (accountIds) => invoke(IPC.accounts.reorder, accountIds),
    setActive: (accountId) => invoke(IPC.accounts.setActive, accountId),
    setElySkin: (accountId, enabled) => invoke(IPC.accounts.setElySkin, accountId, enabled),
    remove: (accountId) => invoke(IPC.accounts.remove, accountId),
    skins: (accountId) => invoke(IPC.accounts.skins, accountId),
    skinPreview: (name, force = false) => invoke(IPC.accounts.skinPreview, name, force),
    addSkins: (accountId, files, scope = 'account') =>
      invoke(
        IPC.accounts.addSkins,
        accountId,
        files.map((file) => webUtils.getPathForFile(file)),
        scope,
      ),
    renameSkin: (accountId, skinId, name) =>
      invoke(IPC.accounts.renameSkin, accountId, skinId, name),
    applySkin: (accountId, skinId) => invoke(IPC.accounts.applySkin, accountId, skinId),
    removeSkin: (accountId, skinId) => invoke(IPC.accounts.removeSkin, accountId, skinId),
  },
  stats: {
    archive: () => invoke(IPC.stats.archive),
  },
  ui: {
    onNavigate: (listener) => {
      const handler = (_event: IpcRendererEvent, view: AppView): void => listener(view)
      ipcRenderer.on(IPC.ui.navigate, handler)
      return () => ipcRenderer.removeListener(IPC.ui.navigate, handler)
    },
    onLaunchSelected: (listener) => {
      const handler = (): void => listener()
      ipcRenderer.on(IPC.ui.launchSelected, handler)
      return () => ipcRenderer.removeListener(IPC.ui.launchSelected, handler)
    },
  },
}

contextBridge.exposeInMainWorld('elite', api)
