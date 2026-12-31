import './bridge'
import type { AppError, IpcResult } from '@shared/ipc'

export class LauncherError extends Error {
  readonly code: AppError['code']
  readonly details?: string

  constructor(error: AppError) {
    super(error.message)
    this.name = 'LauncherError'
    this.code = error.code
    this.details = error.details
  }
}

async function unwrap<T>(operation: () => Promise<IpcResult<T>>): Promise<T> {
  try {
    const result = await operation()
    if (!result.ok) throw new LauncherError(result.error)
    return result.data
  } catch (error) {
    if (error instanceof LauncherError) throw error
    throw new LauncherError({
      code: 'UNKNOWN',
      message: 'Не удалось связаться с main-процессом.',
      details: error instanceof Error ? error.message : String(error),
    })
  }
}

const bridge = window.elite

export const ipc = {
  app: {
    getInfo: () => unwrap(() => bridge.app.getInfo()),
    openExternal: (url: string) => unwrap(() => bridge.app.openExternal(url)),
    openUserData: () => unwrap(() => bridge.app.openUserData()),
    quit: () => unwrap(() => bridge.app.quit()),
    uninstall: () => unwrap(() => bridge.app.uninstall()),
  },
  updater: {
    check: () => unwrap(() => bridge.updater.check()),
    download: () => unwrap(() => bridge.updater.download()),
    install: () => unwrap(() => bridge.updater.install()),
    state: () => unwrap(() => bridge.updater.state()),
    onState: bridge.updater.onState,
  },
  window: {
    minimize: () => unwrap(() => bridge.window.minimize()),
    toggleMaximize: () => unwrap(() => bridge.window.toggleMaximize()),
    close: () => unwrap(() => bridge.window.close()),
    isMaximized: () => unwrap(() => bridge.window.isMaximized()),
    onMaximizedChange: bridge.window.onMaximizedChange,
  },
  settings: {
    get: () => unwrap(() => bridge.settings.get()),
    update: (patch: Parameters<typeof bridge.settings.update>[0]) =>
      unwrap(() => bridge.settings.update(patch)),
    reset: () => unwrap(() => bridge.settings.reset()),
    chooseInstancesDirectory: () => unwrap(() => bridge.settings.chooseInstancesDirectory()),
    chooseJavaPath: () => unwrap(() => bridge.settings.chooseJavaPath()),
    openInstancesDirectory: () => unwrap(() => bridge.settings.openInstancesDirectory()),
    onChanged: bridge.settings.onChanged,
  },
  instances: {
    list: () => unwrap(() => bridge.instances.list()),
    scan: () => unwrap(() => bridge.instances.scan()),
    create: (input: Parameters<typeof bridge.instances.create>[0]) =>
      unwrap(() => bridge.instances.create(input)),
    update: (instanceId: string, patch: Parameters<typeof bridge.instances.update>[1]) =>
      unwrap(() => bridge.instances.update(instanceId, patch)),
    remove: (instanceId: string) => unwrap(() => bridge.instances.delete(instanceId)),
    copy: (instanceId: string, options: Parameters<typeof bridge.instances.copy>[1]) =>
      unwrap(() => bridge.instances.copy(instanceId, options)),
    setLoader: (
      instanceId: string,
      loader: Parameters<typeof bridge.instances.setLoader>[1],
      loaderVersion?: string,
    ) => unwrap(() => bridge.instances.setLoader(instanceId, loader, loaderVersion)),
    loaderVersions: (
      loader: Parameters<typeof bridge.instances.loaderVersions>[0],
      mcVersion: string,
    ) => unwrap(() => bridge.instances.loaderVersions(loader, mcVersion)),
    loaderSupport: (mcVersion: string) => unwrap(() => bridge.instances.loaderSupport(mcVersion)),
    minecraftVersions: () => unwrap(() => bridge.instances.minecraftVersions()),
    onLoaderProgress: bridge.instances.onLoaderProgress,
    inspectDrops: (instanceId: string, files: File[]) =>
      unwrap(() => bridge.instances.inspectDrops(instanceId, files)),
    importFiles: (
      instanceId: string,
      entries: Parameters<typeof bridge.instances.importFiles>[1],
    ) => unwrap(() => bridge.instances.importFiles(instanceId, entries)),
    content: (instanceId: string) => unwrap(() => bridge.instances.content(instanceId)),
    removeContent: (
      instanceId: string,
      kind: Parameters<typeof bridge.instances.removeContent>[1],
      fileName: string,
    ) => unwrap(() => bridge.instances.removeContent(instanceId, kind, fileName)),
    openContentFolder: (
      instanceId: string,
      kind: Parameters<typeof bridge.instances.openContentFolder>[1],
    ) => unwrap(() => bridge.instances.openContentFolder(instanceId, kind)),
    openFolder: (instanceId?: string) => unwrap(() => bridge.instances.openFolder(instanceId)),
    pickImportArchive: () => unwrap(() => bridge.instances.pickImportArchive()),
    pathForFile: (file: File) => bridge.instances.pathForFile(file),
    importArchive: (filePath: string) => unwrap(() => bridge.instances.importArchive(filePath)),
    importArchiveFile: (file: File) => unwrap(() => bridge.instances.importArchiveFile(file)),
    exportArchive: (instanceId: string) => unwrap(() => bridge.instances.exportArchive(instanceId)),
    createShortcut: (input: Parameters<typeof bridge.instances.createShortcut>[0]) =>
      unwrap(() => bridge.instances.createShortcut(input)),
    chooseShortcutFolder: () => unwrap(() => bridge.instances.chooseShortcutFolder()),
    onExportProgress: bridge.instances.onExportProgress,
    buildsList: (instanceId: string) => unwrap(() => bridge.instances.buildsList(instanceId)),
    buildsSetEnabled: (instanceId: string, buildId: string, enabled: boolean) =>
      unwrap(() => bridge.instances.buildsSetEnabled(instanceId, buildId, enabled)),
    buildsRemove: (instanceId: string, buildId: string) =>
      unwrap(() => bridge.instances.buildsRemove(instanceId, buildId)),
    smartDropInspect: (instanceId: string, files: File[], taskId?: string) =>
      unwrap(() => bridge.instances.smartDropInspect(instanceId, files, taskId)),
    smartDropImport: (
      instanceId: string,
      files: File[],
      force: boolean,
      skip?: string[],
      taskId?: string,
    ) => unwrap(() => bridge.instances.smartDropImport(instanceId, files, force, skip, taskId)),
    onBuildProgress: bridge.instances.onBuildProgress,
    buildPause: (taskId: string) => unwrap(() => bridge.instances.buildPause(taskId)),
    buildResume: (taskId: string) => unwrap(() => bridge.instances.buildResume(taskId)),
    buildCancel: (taskId: string) => unwrap(() => bridge.instances.buildCancel(taskId)),
    worlds: (instanceId: string) => unwrap(() => bridge.instances.worlds(instanceId)),
    worldsRemove: (instanceId: string, folder: string) =>
      unwrap(() => bridge.instances.worldsRemove(instanceId, folder)),
    worldsOpenFolder: (instanceId: string) =>
      unwrap(() => bridge.instances.worldsOpenFolder(instanceId)),
    worldsImport: (
      instanceId: string,
      paths: Parameters<typeof bridge.instances.worldsImport>[1],
    ) => unwrap(() => bridge.instances.worldsImport(instanceId, paths)),
    worldsClassify: (paths: Parameters<typeof bridge.instances.worldsClassify>[0]) =>
      unwrap(() => bridge.instances.worldsClassify(paths)),
    worldsPickArchives: () => unwrap(() => bridge.instances.worldsPickArchives()),
    worldsPickFolders: () => unwrap(() => bridge.instances.worldsPickFolders()),
    servers: (instanceId: string) => unwrap(() => bridge.instances.servers(instanceId)),
    serversSave: (
      instanceId: string,
      servers: Parameters<typeof bridge.instances.serversSave>[1],
    ) => unwrap(() => bridge.instances.serversSave(instanceId, servers)),
    serverHotkeys: () => unwrap(() => bridge.instances.serverHotkeys()),
    onServerHotkeysChanged: (
      listener: Parameters<typeof bridge.instances.onServerHotkeysChanged>[0],
    ) => bridge.instances.onServerHotkeysChanged(listener),
    screenshots: (instanceId: string) => unwrap(() => bridge.instances.screenshots(instanceId)),
    screenshotsRemove: (instanceId: string, name: string) =>
      unwrap(() => bridge.instances.screenshotsRemove(instanceId, name)),
    screenshotsCopy: (instanceId: string, name: string) =>
      unwrap(() => bridge.instances.screenshotsCopy(instanceId, name)),
    screenshotsOpen: (instanceId: string, name: string) =>
      unwrap(() => bridge.instances.screenshotsOpen(instanceId, name)),
    screenshotsOpenFolder: (instanceId: string) =>
      unwrap(() => bridge.instances.screenshotsOpenFolder(instanceId)),
  },
  icons: {
    list: () => unwrap(() => bridge.icons.list()),
    add: () => unwrap(() => bridge.icons.add()),
    remove: (key: string) => unwrap(() => bridge.icons.remove(key)),
  },
  game: {
    setRunning: (running: boolean) => unwrap(() => bridge.game.setRunning(running)),
    launch: (instanceId: string, options?: Parameters<typeof bridge.game.launch>[1]) =>
      unwrap(() => bridge.game.launch(instanceId, options)),
    install: (instanceId: string) => unwrap(() => bridge.game.install(instanceId)),
    stop: (instanceId: string) => unwrap(() => bridge.game.stop(instanceId)),
    javaDetect: (mcVersion?: string, force?: boolean) =>
      unwrap(() => bridge.game.javaDetect(mcVersion, force)),
    onProgress: bridge.game.onProgress,
    onLog: bridge.game.onLog,
    onExit: bridge.game.onExit,
  },
  mods: {
    search: (request: Parameters<typeof bridge.mods.search>[0]) =>
      unwrap(() => bridge.mods.search(request)),
    inspect: (instanceId: string, projectId: string) =>
      unwrap(() => bridge.mods.inspect(instanceId, projectId)),
    install: (
      instanceId: string,
      projectId: string,
      options?: Parameters<typeof bridge.mods.install>[2],
    ) => unwrap(() => bridge.mods.install(instanceId, projectId, options)),
    onProgress: bridge.mods.onProgress,
    library: () => unwrap(() => bridge.mods.library()),
    toggleFavorite: (entry: Parameters<typeof bridge.mods.toggleFavorite>[0]) =>
      unwrap(() => bridge.mods.toggleFavorite(entry)),
    togglePinned: (entry: Parameters<typeof bridge.mods.togglePinned>[0]) =>
      unwrap(() => bridge.mods.togglePinned(entry)),
    renamePinned: (projectId: string, title: string) =>
      unwrap(() => bridge.mods.renamePinned(projectId, title)),
  },
  resources: {
    search: (request: Parameters<typeof bridge.resources.search>[0]) =>
      unwrap(() => bridge.resources.search(request)),
    versions: (input: Parameters<typeof bridge.resources.versions>[0]) =>
      unwrap(() => bridge.resources.versions(input)),
    install: (instanceId: string, selections: Parameters<typeof bridge.resources.install>[1]) =>
      unwrap(() => bridge.resources.install(instanceId, selections)),
    ensureShaderLoader: (
      instanceId: string,
      loader?: Parameters<typeof bridge.resources.ensureShaderLoader>[1],
    ) => unwrap(() => bridge.resources.ensureShaderLoader(instanceId, loader)),
    shaderLoaderOptions: (instanceId: string) =>
      unwrap(() => bridge.resources.shaderLoaderOptions(instanceId)),
    optifineAvailable: (instanceId: string) =>
      unwrap(() => bridge.resources.optifineAvailable(instanceId)),
    pending: () => unwrap(() => bridge.resources.pending()),
    pause: (instanceId: string, projectId: string) =>
      unwrap(() => bridge.resources.pause(instanceId, projectId)),
    resume: (instanceId: string, projectId: string) =>
      unwrap(() => bridge.resources.resume(instanceId, projectId)),
    cancel: (instanceId: string, projectId: string) =>
      unwrap(() => bridge.resources.cancel(instanceId, projectId)),
    onProgress: bridge.resources.onProgress,
  },
  accounts: {
    list: () => unwrap(() => bridge.accounts.list()),
    addOffline: (name: string, options?: Parameters<typeof bridge.accounts.addOffline>[1]) =>
      unwrap(() => bridge.accounts.addOffline(name, options)),
    addEly: (input: Parameters<typeof bridge.accounts.addEly>[0]) =>
      unwrap(() => bridge.accounts.addEly(input)),
    unlinkEly: (accountId: string) => unwrap(() => bridge.accounts.unlinkEly(accountId)),
    reorder: (accountIds: string[]) => unwrap(() => bridge.accounts.reorder(accountIds)),
    setActive: (accountId: string) => unwrap(() => bridge.accounts.setActive(accountId)),
    setElySkin: (accountId: string, enabled: boolean) =>
      unwrap(() => bridge.accounts.setElySkin(accountId, enabled)),
    remove: (accountId: string) => unwrap(() => bridge.accounts.remove(accountId)),
    skins: (accountId: string) => unwrap(() => bridge.accounts.skins(accountId)),
    skinPreview: (name: string, force = false) =>
      unwrap(() => bridge.accounts.skinPreview(name, force)),
    addSkins: (
      accountId: string,
      files: File[],
      scope?: Parameters<typeof bridge.accounts.addSkins>[2],
    ) => unwrap(() => bridge.accounts.addSkins(accountId, files, scope)),
    renameSkin: (accountId: string, skinId: string, name: string) =>
      unwrap(() => bridge.accounts.renameSkin(accountId, skinId, name)),
    applySkin: (accountId: string, skinId: string) =>
      unwrap(() => bridge.accounts.applySkin(accountId, skinId)),
    removeSkin: (accountId: string, skinId: string) =>
      unwrap(() => bridge.accounts.removeSkin(accountId, skinId)),
  },
  stats: {
    archive: () => unwrap(() => bridge.stats.archive()),
  },
  ui: {
    onNavigate: bridge.ui.onNavigate,
    onLaunchSelected: bridge.ui.onLaunchSelected,
  },
}
