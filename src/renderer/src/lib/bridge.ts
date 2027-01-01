/**
 * Renderer-side replacement for the old Electron preload script.
 *
 * Exposes the same `window.elite` API, but every call goes through the Tauri
 * command `backend_invoke` to the Node sidecar, and backend events arrive via
 * the `backend-event` Tauri event.
 *
 * The module also handles OS file drag & drop. The window disables Tauri's
 * native drag-drop handler so WebView2 delivers DOM drop events (which also
 * makes HTML5 drag and drop work); dropped files are streamed to the shell's
 * staging folder and resolved through `pathForFile`. If the native handler is
 * ever enabled, its events are converted into synthetic DOM drag events
 * carrying placeholder `File` objects whose real paths are resolved directly.
 */
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { IPC, type AppView } from '@shared/constants'
import type { IpcResult, LauncherApi } from '@shared/ipc'
import type {
  BuildProgress,
  InstanceServerHotkey,
  LoaderInstallProgress,
} from '@shared/types/instance'
import type { GameExitInfo, GameLogLine, GameProgress } from '@shared/types/minecraft'
import type { ModInstallProgress } from '@shared/types/modrinth'
import type { AppSettings } from '@shared/types/settings'
import type { UpdateState } from '@shared/types/updater'

type Unsubscribe = () => void
type EventListener = (args: unknown[]) => void

const eventListeners = new Map<string, Set<EventListener>>()

function onChannel<T>(channel: string, listener: (payload: T) => void): Unsubscribe {
  const wrapped: EventListener = (args) => listener(args[0] as T)
  let listeners = eventListeners.get(channel)
  if (!listeners) {
    listeners = new Set()
    eventListeners.set(channel, listeners)
  }
  listeners.add(wrapped)
  return () => {
    listeners?.delete(wrapped)
  }
}

void listen<{ channel?: unknown; args?: unknown }>('backend-event', (event) => {
  const payload = event.payload
  if (!payload || typeof payload !== 'object') return
  const channel = typeof payload.channel === 'string' ? payload.channel : ''
  const args = Array.isArray(payload.args) ? payload.args : []
  const listeners = eventListeners.get(channel)
  if (!listeners) return
  for (const listener of [...listeners]) {
    try {
      listener(args)
    } catch (error) {
      console.error('[bridge] event listener failed:', channel, error)
    }
  }
}).catch((error: unknown) => {
  console.error('[bridge] failed to subscribe to backend events:', error)
})

async function invokeBackend<T>(channel: string, ...args: unknown[]): Promise<IpcResult<T>> {
  try {
    const result = await invoke<unknown>('backend_invoke', { channel, args })
    if (result && typeof result === 'object' && 'ok' in result) {
      return result as IpcResult<T>
    }
    return {
      ok: false,
      error: { code: 'UNKNOWN', message: 'Ядро приложения вернуло некорректный ответ.' },
    }
  } catch (error) {
    return {
      ok: false,
      error: {
        code: 'UNKNOWN',
        message: 'Не удалось связаться с ядром приложения.',
        details: error instanceof Error ? error.message : String(error),
      },
    }
  }
}

// ---------------------------------------------------------------------------
// File paths: real OS paths for native drops, staged copies for DOM files
// ---------------------------------------------------------------------------

const STAGE_CHUNK_SIZE = 2 * 1024 * 1024

const realPaths = new WeakMap<File, string>()
const placeholderPaths = new Map<string, string>()
const stagedByFile = new WeakMap<File, Promise<string>>()
const stagedBySignature = new Map<string, Promise<string>>()

function fileSignature(name: string, size: number, lastModified: number): string {
  return `${name}\u0000${size}\u0000${lastModified}`
}

function signatureOf(file: Pick<File, 'name' | 'size' | 'lastModified'>): string {
  return fileSignature(file.name, file.size, file.lastModified)
}

function newBatchId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const step = 0x8000
  for (let index = 0; index < bytes.length; index += step) {
    binary += String.fromCharCode(...bytes.subarray(index, index + step))
  }
  return btoa(binary)
}

async function stageFileContents(
  file: Blob,
  batchId: string,
  root: number,
  rel: string,
): Promise<string> {
  await invoke('stage_start', { batchId, root, rel })
  for (let offset = 0; offset < file.size; offset += STAGE_CHUNK_SIZE) {
    const slice = file.slice(offset, Math.min(file.size, offset + STAGE_CHUNK_SIZE))
    const data = bytesToBase64(new Uint8Array(await slice.arrayBuffer()))
    await invoke('stage_chunk', { batchId, root, rel, data })
  }
  return invoke<string>('stage_finish', { batchId, root, rel })
}

function registerStaged(file: File, task: Promise<string>): void {
  stagedByFile.set(file, task)
  stagedBySignature.set(signatureOf(file), task)
}

function stageSingleFile(file: File): Promise<string> {
  const existing = stagedByFile.get(file) ?? stagedBySignature.get(signatureOf(file))
  if (existing) return existing
  const task = (async () => {
    const batchId = newBatchId()
    await invoke('stage_begin', { batchId })
    const withPath = file as File & { webkitRelativePath?: string }
    const relative = withPath.webkitRelativePath || file.name || 'file'
    return stageFileContents(file, batchId, 0, relative)
  })()
  registerStaged(file, task)
  void task.catch(() => {
    if (stagedByFile.get(file) === task) stagedByFile.delete(file)
    if (stagedBySignature.get(signatureOf(file)) === task)
      stagedBySignature.delete(signatureOf(file))
  })
  return task
}

async function pathForFile(file: File): Promise<string> {
  const real = realPaths.get(file)
  if (real) return real
  const placeholder = placeholderPaths.get(signatureOf(file))
  if (placeholder) return placeholder
  return stageSingleFile(file)
}

async function pathForFiles(files: File[]): Promise<string[]> {
  return Promise.all(files.map((file) => pathForFile(file)))
}

// ---------------------------------------------------------------------------
// DOM drop fallback: files without a real path are staged via the shell
// ---------------------------------------------------------------------------

interface FsEntry {
  isFile: boolean
  isDirectory: boolean
  name: string
}

interface FsFileEntry extends FsEntry {
  file: (success: (file: File) => void, error: (error: unknown) => void) => void
}

interface FsDirectoryEntry extends FsEntry {
  createReader: () => {
    readEntries: (success: (entries: FsEntry[]) => void, error: (error: unknown) => void) => void
  }
}

function entryFromItem(item: DataTransferItem): FsEntry | null {
  const getter = (item as DataTransferItem & { webkitGetAsEntry?: () => FsEntry | null })
    .webkitGetAsEntry
  if (typeof getter !== 'function') return null
  try {
    return getter.call(item)
  } catch {
    return null
  }
}

async function stageEntry(
  entry: FsEntry,
  batchId: string,
  root: number,
  rel: string,
): Promise<string> {
  if (entry.isDirectory) {
    const directory = await invoke<string>('stage_mkdir', { batchId, root, rel })
    const reader = (entry as FsDirectoryEntry).createReader()
    for (;;) {
      const children = await new Promise<FsEntry[]>((resolve, reject) => {
        reader.readEntries(resolve, reject)
      })
      if (children.length === 0) break
      for (const child of children) {
        await stageEntry(child, batchId, root, `${rel}/${child.name}`)
      }
    }
    return directory
  }
  const file = await new Promise<File>((resolve, reject) => {
    ;(entry as FsFileEntry).file(resolve, reject)
  })
  return stageFileContents(file, batchId, root, rel)
}

function stageDomDrop(dataTransfer: DataTransfer): void {
  const files = Array.from(dataTransfer.files ?? [])
  const items = dataTransfer.items
    ? Array.from(dataTransfer.items).filter((item) => item.kind === 'file')
    : []
  const sources: Array<{ file: File | null; entry: FsEntry | null }> = []
  if (files.length > 0) {
    files.forEach((domFile, index) => {
      const item = items[index]
      const entry = item ? entryFromItem(item) : null
      let file: File | null = domFile
      try {
        file = item?.getAsFile() ?? domFile
      } catch {
        file = domFile
      }
      if (file && realPaths.has(file)) return
      sources.push({ file, entry })
    })
  } else {
    for (const item of items) {
      let file: File | null = null
      try {
        file = item.getAsFile()
      } catch {
        file = null
      }
      const entry = entryFromItem(item)
      if (!file && !entry) continue
      if (file && realPaths.has(file)) continue
      sources.push({ file, entry })
    }
  }
  if (sources.length === 0) return

  let batchPromise: Promise<string> | null = null
  const ensureBatch = (): Promise<string> => {
    if (!batchPromise) {
      const batchId = newBatchId()
      batchPromise = invoke('stage_begin', { batchId })
        .then(() => batchId)
        .catch((error: unknown) => {
          batchPromise = null
          throw error
        })
    }
    return batchPromise
  }

  sources.forEach((source, index) => {
    const domFile = files[index] ?? null
    const task = (async () => {
      const batchId = await ensureBatch()
      if (source.entry) return stageEntry(source.entry, batchId, index, source.entry.name)
      if (!source.file) throw new Error('Файл недоступен для чтения.')
      return stageFileContents(source.file, batchId, index, source.file.name)
    })()
    // Nobody may ask for this path (e.g. an unsupported drop target): avoid
    // unhandled rejection noise; real errors resurface through pathForFile.
    void task.catch(() => undefined)
    if (source.file) registerStaged(source.file, task)
    if (domFile) registerStaged(domFile, task)
  })
}

window.addEventListener(
  'drop',
  (event) => {
    // Synthetic drops dispatched by the native drag-drop bridge are trusted=false
    // and already carry real OS paths.
    if (!event.isTrusted) return
    if (event.dataTransfer) stageDomDrop(event.dataTransfer)
  },
  true,
)

// ---------------------------------------------------------------------------
// Native drag & drop -> DOM drag events (only when the native handler is enabled)
// ---------------------------------------------------------------------------

interface NativeDragSession {
  dataTransfer: DataTransfer
  lastTarget: Element | null
}

let nativeDrag: NativeDragSession | null = null

function basename(target: string): string {
  const parts = target.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? 'file'
}

function createPlaceholderDataTransfer(paths: string[]): DataTransfer {
  const dataTransfer = new DataTransfer()
  const stamp = Date.now()
  paths.forEach((target, index) => {
    const name = basename(target)
    const lastModified = stamp - index
    const signature = fileSignature(name, 0, lastModified)
    if (!placeholderPaths.has(signature)) placeholderPaths.set(signature, target)
    let placeholder: File
    try {
      placeholder = new File([], name, { lastModified })
    } catch {
      placeholder = new File([], name)
    }
    realPaths.set(placeholder, target)
    try {
      dataTransfer.items.add(placeholder)
    } catch {
      // Ignore: keep whatever the DataTransfer accepted.
    }
  })
  try {
    dataTransfer.effectAllowed = 'copy'
  } catch {
    // Not every environment allows changing effectAllowed.
  }
  return dataTransfer
}

function dragPoint(position: { x: number; y: number }): { x: number; y: number } {
  const ratio = window.devicePixelRatio || 1
  return { x: position.x / ratio, y: position.y / ratio }
}

function elementAt(point: { x: number; y: number }): Element {
  const element = document.elementFromPoint(point.x, point.y)
  return element ?? document.body ?? document.documentElement
}

function fireDrag(
  target: EventTarget,
  type: string,
  dataTransfer: DataTransfer,
  x: number,
  y: number,
  relatedTarget: EventTarget | null = null,
): void {
  const event = new DragEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: x,
    clientY: y,
    screenX: x,
    screenY: y,
    dataTransfer,
    relatedTarget,
  })
  target.dispatchEvent(event)
}

function ensureNativeSession(paths: string[]): NativeDragSession {
  if (nativeDrag && nativeDrag.dataTransfer.files.length === paths.length) return nativeDrag
  placeholderPaths.clear()
  nativeDrag = { dataTransfer: createPlaceholderDataTransfer(paths), lastTarget: null }
  return nativeDrag
}

function handleNativeDrag(payload: {
  type: 'enter' | 'over' | 'drop' | 'leave'
  paths?: string[]
  position?: { x: number; y: number }
}): void {
  if (payload.type === 'leave') {
    const previous = nativeDrag?.lastTarget
    if (nativeDrag && previous?.isConnected) {
      fireDrag(previous, 'dragleave', nativeDrag.dataTransfer, 0, 0, null)
    }
    nativeDrag = null
    return
  }

  if (payload.type === 'enter') {
    placeholderPaths.clear()
    const dataTransfer = createPlaceholderDataTransfer(payload.paths ?? [])
    const session: NativeDragSession = { dataTransfer, lastTarget: null }
    nativeDrag = session
    if (!payload.position) return
    const point = dragPoint(payload.position)
    const target = elementAt(point)
    fireDrag(target, 'dragenter', dataTransfer, point.x, point.y, null)
    fireDrag(target, 'dragover', dataTransfer, point.x, point.y, null)
    session.lastTarget = target
    return
  }

  if (payload.type === 'over') {
    const session = nativeDrag
    if (!session || !payload.position) return
    const point = dragPoint(payload.position)
    const target = elementAt(point)
    const previous = session.lastTarget
    if (target !== previous) {
      if (previous?.isConnected) {
        fireDrag(previous, 'dragleave', session.dataTransfer, point.x, point.y, target)
      }
      fireDrag(target, 'dragenter', session.dataTransfer, point.x, point.y, previous)
      session.lastTarget = target
    }
    fireDrag(target, 'dragover', session.dataTransfer, point.x, point.y, previous)
    return
  }

  // drop
  const paths = payload.paths ?? []
  const session = ensureNativeSession(paths)
  const position = payload.position ?? {
    x: window.innerWidth * (window.devicePixelRatio || 1) * 0.5,
    y: window.innerHeight * (window.devicePixelRatio || 1) * 0.5,
  }
  const point = dragPoint(position)
  const target = elementAt(point)
  const previous = session.lastTarget
  if (previous && previous !== target && previous.isConnected) {
    fireDrag(previous, 'dragleave', session.dataTransfer, point.x, point.y, target)
  }
  if (previous !== target) {
    fireDrag(target, 'dragenter', session.dataTransfer, point.x, point.y, previous)
  }
  fireDrag(target, 'dragover', session.dataTransfer, point.x, point.y, previous)
  fireDrag(target, 'drop', session.dataTransfer, point.x, point.y, previous)
  if (target.isConnected) {
    fireDrag(target, 'dragleave', session.dataTransfer, point.x, point.y, null)
  }
  nativeDrag = null
}

void getCurrentWebview()
  .onDragDropEvent((event) => {
    const payload = event.payload
    switch (payload.type) {
      case 'enter':
        handleNativeDrag({ type: 'enter', paths: payload.paths, position: payload.position })
        break
      case 'over':
        handleNativeDrag({ type: 'over', position: payload.position })
        break
      case 'drop':
        handleNativeDrag({ type: 'drop', paths: payload.paths, position: payload.position })
        break
      case 'leave':
        handleNativeDrag({ type: 'leave' })
        break
    }
  })
  .catch((error: unknown) => {
    console.error('[bridge] failed to subscribe to drag-drop events:', error)
  })

// ---------------------------------------------------------------------------
// Frameless window: drag by the custom title bar
// ---------------------------------------------------------------------------

const NON_DRAGGABLE_SELECTOR =
  'button, a, input, select, textarea, label, [role="button"], [role="menuitem"], [contenteditable="true"], .no-drag'

window.addEventListener(
  'mousedown',
  (event) => {
    if (event.button !== 0) return
    const target = event.target instanceof Element ? event.target : null
    if (!target) return
    if (!target.closest('.drag-region')) return
    if (target.closest(NON_DRAGGABLE_SELECTOR)) return
    if (event.detail >= 2) return
    event.preventDefault()
    void getCurrentWindow()
      .startDragging()
      .catch(() => undefined)
  },
  true,
)

window.addEventListener(
  'dblclick',
  (event) => {
    const target = event.target instanceof Element ? event.target : null
    if (!target) return
    if (!target.closest('.drag-region')) return
    if (target.closest(NON_DRAGGABLE_SELECTOR)) return
    event.preventDefault()
    event.stopPropagation()
    void invokeBackend(IPC.window.toggleMaximize)
  },
  true,
)

// ---------------------------------------------------------------------------
// window.elite API (same contract as the old preload bridge)
// ---------------------------------------------------------------------------

const api: LauncherApi = {
  app: {
    getInfo: () => invokeBackend(IPC.app.info),
    openExternal: (url) => invokeBackend(IPC.app.openExternal, url),
    openUserData: () => invokeBackend(IPC.app.openUserData),
    quit: () => invokeBackend(IPC.app.quit),
    uninstall: () => invokeBackend(IPC.app.uninstall),
  },
  updater: {
    check: () => invokeBackend(IPC.updater.check),
    download: () => invokeBackend(IPC.updater.download),
    install: () => invokeBackend(IPC.updater.install),
    state: () => invokeBackend(IPC.updater.state),
    onState: (listener) => onChannel<UpdateState>(IPC.updater.state, listener),
  },
  window: {
    minimize: () => invokeBackend(IPC.window.minimize),
    toggleMaximize: () => invokeBackend(IPC.window.toggleMaximize),
    close: () => invokeBackend(IPC.window.close),
    isMaximized: () => invokeBackend(IPC.window.isMaximized),
    onMaximizedChange: (listener) => onChannel<boolean>(IPC.window.maximizedChanged, listener),
  },
  settings: {
    get: () => invokeBackend(IPC.settings.get),
    update: (patch) => invokeBackend(IPC.settings.update, patch),
    reset: () => invokeBackend(IPC.settings.reset),
    chooseInstancesDirectory: () => invokeBackend(IPC.settings.chooseInstancesDirectory),
    chooseJavaPath: () => invokeBackend(IPC.settings.chooseJavaPath),
    openInstancesDirectory: () => invokeBackend(IPC.settings.openInstancesDirectory),
    onChanged: (listener) => onChannel<AppSettings>(IPC.settings.changed, listener),
  },
  instances: {
    list: () => invokeBackend(IPC.instances.list),
    scan: () => invokeBackend(IPC.instances.scan),
    create: (input) => invokeBackend(IPC.instances.create, input),
    update: (instanceId, patch) => invokeBackend(IPC.instances.update, instanceId, patch),
    delete: (instanceId) => invokeBackend(IPC.instances.delete, instanceId),
    copy: (instanceId, options) => invokeBackend(IPC.instances.copy, instanceId, options),
    setLoader: (instanceId, loader, loaderVersion) =>
      invokeBackend(IPC.instances.setLoader, instanceId, loader, loaderVersion),
    loaderVersions: (loader, mcVersion) =>
      invokeBackend(IPC.instances.loaderVersions, loader, mcVersion),
    loaderSupport: (mcVersion) => invokeBackend(IPC.instances.loaderSupport, mcVersion),
    minecraftVersions: () => invokeBackend(IPC.instances.minecraftVersions),
    onLoaderProgress: (listener) =>
      onChannel<LoaderInstallProgress>(IPC.instances.loaderProgress, listener),
    inspectDrops: async (instanceId, files) =>
      invokeBackend(IPC.instances.inspectDrops, instanceId, await pathForFiles(files)),
    importFiles: (instanceId, entries) =>
      invokeBackend(IPC.instances.importFiles, instanceId, entries),
    content: (instanceId) => invokeBackend(IPC.instances.content, instanceId),
    removeContent: (instanceId, kind, fileName) =>
      invokeBackend(IPC.instances.removeContent, instanceId, kind, fileName),
    openContentFolder: (instanceId, kind) =>
      invokeBackend(IPC.instances.openContentFolder, instanceId, kind),
    openFolder: (instanceId) => invokeBackend(IPC.instances.openFolder, instanceId),
    pickImportArchive: () => invokeBackend(IPC.instances.pickImportArchive),
    pathForFile,
    importArchive: (filePath) => invokeBackend(IPC.instances.importArchive, filePath),
    importArchiveFile: async (file) =>
      invokeBackend(IPC.instances.importArchive, await pathForFile(file)),
    exportArchive: (instanceId) => invokeBackend(IPC.instances.exportArchive, instanceId),
    createShortcut: (input) => invokeBackend(IPC.instances.createShortcut, input),
    chooseShortcutFolder: () => invokeBackend(IPC.instances.chooseShortcutFolder),
    onExportProgress: (listener) =>
      onChannel<{ instanceId: string; processed: number; total: number; done?: boolean }>(
        IPC.instances.exportProgress,
        listener,
      ),
    buildsList: (instanceId) => invokeBackend(IPC.instances.buildsList, instanceId),
    buildsSetEnabled: (instanceId, buildId, enabled) =>
      invokeBackend(IPC.instances.buildsSetEnabled, instanceId, buildId, enabled),
    buildsRemove: (instanceId, buildId) =>
      invokeBackend(IPC.instances.buildsRemove, instanceId, buildId),
    smartDropInspect: async (instanceId, files, taskId) =>
      invokeBackend(IPC.instances.smartDropInspect, instanceId, await pathForFiles(files), taskId),
    smartDropImport: async (instanceId, files, force, skip, taskId) =>
      invokeBackend(
        IPC.instances.smartDropImport,
        instanceId,
        await pathForFiles(files),
        force,
        skip ?? [],
        taskId,
      ),
    onBuildProgress: (listener) => onChannel<BuildProgress>(IPC.instances.buildProgress, listener),
    buildPause: (taskId) => invokeBackend(IPC.instances.buildPause, taskId),
    buildResume: (taskId) => invokeBackend(IPC.instances.buildResume, taskId),
    buildCancel: (taskId) => invokeBackend(IPC.instances.buildCancel, taskId),
    worlds: (instanceId) => invokeBackend(IPC.instances.worlds, instanceId),
    worldsRemove: (instanceId, folder) =>
      invokeBackend(IPC.instances.worldsRemove, instanceId, folder),
    worldsOpenFolder: (instanceId) => invokeBackend(IPC.instances.worldsOpenFolder, instanceId),
    worldsImport: (instanceId, paths) =>
      invokeBackend(IPC.instances.worldsImport, instanceId, paths),
    worldsClassify: (paths) => invokeBackend(IPC.instances.worldsClassify, paths),
    worldsPickArchives: () => invokeBackend(IPC.instances.worldsPickArchives),
    worldsPickFolders: () => invokeBackend(IPC.instances.worldsPickFolders),
    servers: (instanceId) => invokeBackend(IPC.instances.servers, instanceId),
    serversSave: (instanceId, servers) =>
      invokeBackend(IPC.instances.serversSave, instanceId, servers),
    serverHotkeys: () => invokeBackend(IPC.instances.serverHotkeys),
    onServerHotkeysChanged: (listener) =>
      onChannel<InstanceServerHotkey[]>(IPC.instances.serverHotkeysChanged, listener),
    screenshots: (instanceId) => invokeBackend(IPC.instances.screenshots, instanceId),
    screenshotsRemove: (instanceId, name) =>
      invokeBackend(IPC.instances.screenshotsRemove, instanceId, name),
    screenshotsCopy: (instanceId, name) =>
      invokeBackend(IPC.instances.screenshotsCopy, instanceId, name),
    screenshotsOpen: (instanceId, name) =>
      invokeBackend(IPC.instances.screenshotsOpen, instanceId, name),
    screenshotsOpenFolder: (instanceId) =>
      invokeBackend(IPC.instances.screenshotsOpenFolder, instanceId),
  },
  icons: {
    list: () => invokeBackend(IPC.icons.list),
    add: () => invokeBackend(IPC.icons.add),
    remove: (key) => invokeBackend(IPC.icons.remove, key),
  },
  game: {
    setRunning: (running) => invokeBackend(IPC.game.setRunning, running),
    launch: (instanceId, options) => invokeBackend(IPC.game.launch, instanceId, options),
    install: (instanceId) => invokeBackend(IPC.game.install, instanceId),
    stop: (instanceId) => invokeBackend(IPC.game.stop, instanceId),
    javaDetect: (mcVersion, force) => invokeBackend(IPC.game.javaDetect, mcVersion, force),
    onProgress: (listener) => onChannel<GameProgress>(IPC.game.progress, listener),
    onLog: (listener) => onChannel<GameLogLine>(IPC.game.log, listener),
    onExit: (listener) => onChannel<GameExitInfo>(IPC.game.exit, listener),
  },
  mods: {
    search: (request) => invokeBackend(IPC.mods.search, request),
    inspect: (instanceId, projectId) => invokeBackend(IPC.mods.inspect, instanceId, projectId),
    install: (instanceId, projectId, options) =>
      invokeBackend(IPC.mods.install, instanceId, projectId, options),
    onProgress: (listener) => onChannel<ModInstallProgress>(IPC.mods.progress, listener),
    library: () => invokeBackend(IPC.mods.library),
    toggleFavorite: (entry) => invokeBackend(IPC.mods.toggleFavorite, entry),
    togglePinned: (entry) => invokeBackend(IPC.mods.togglePinned, entry),
    renamePinned: (projectId, title) => invokeBackend(IPC.mods.renamePinned, projectId, title),
  },
  resources: {
    search: (request) => invokeBackend(IPC.resources.search, request),
    versions: (input) => invokeBackend(IPC.resources.versions, input),
    install: (instanceId, selections) =>
      invokeBackend(IPC.resources.install, instanceId, selections),
    ensureShaderLoader: (instanceId, loader) =>
      invokeBackend(IPC.resources.shaderLoader, instanceId, loader),
    shaderLoaderOptions: (instanceId) =>
      invokeBackend(IPC.resources.shaderLoaderOptions, instanceId),
    optifineAvailable: (instanceId) => invokeBackend(IPC.resources.optifineAvailable, instanceId),
    pending: () => invokeBackend(IPC.resources.pending),
    pause: (instanceId, projectId) => invokeBackend(IPC.resources.pause, instanceId, projectId),
    resume: (instanceId, projectId) => invokeBackend(IPC.resources.resume, instanceId, projectId),
    cancel: (instanceId, projectId) => invokeBackend(IPC.resources.cancel, instanceId, projectId),
    onProgress: (listener) => onChannel<ModInstallProgress>(IPC.mods.progress, listener),
  },
  accounts: {
    list: () => invokeBackend(IPC.accounts.list),
    addOffline: (name, options) => invokeBackend(IPC.accounts.addOffline, name, options),
    addEly: (input) => invokeBackend(IPC.accounts.addEly, input),
    unlinkEly: (accountId) => invokeBackend(IPC.accounts.unlinkEly, accountId),
    reorder: (accountIds) => invokeBackend(IPC.accounts.reorder, accountIds),
    setActive: (accountId) => invokeBackend(IPC.accounts.setActive, accountId),
    setElySkin: (accountId, enabled) => invokeBackend(IPC.accounts.setElySkin, accountId, enabled),
    remove: (accountId) => invokeBackend(IPC.accounts.remove, accountId),
    skins: (accountId) => invokeBackend(IPC.accounts.skins, accountId),
    skinPreview: (name, force = false) => invokeBackend(IPC.accounts.skinPreview, name, force),
    addSkins: async (accountId, files, scope = 'account') =>
      invokeBackend(IPC.accounts.addSkins, accountId, await pathForFiles(files), scope),
    renameSkin: (accountId, skinId, name) =>
      invokeBackend(IPC.accounts.renameSkin, accountId, skinId, name),
    applySkin: (accountId, skinId) => invokeBackend(IPC.accounts.applySkin, accountId, skinId),
    removeSkin: (accountId, skinId) => invokeBackend(IPC.accounts.removeSkin, accountId, skinId),
  },
  stats: {
    archive: () => invokeBackend(IPC.stats.archive),
  },
  ui: {
    onNavigate: (listener) => onChannel<AppView>(IPC.ui.navigate, listener),
    onLaunchSelected: (listener) => onChannel<undefined>(IPC.ui.launchSelected, listener),
  },
}

window.elite = api

// ---------------------------------------------------------------------------
// Window readiness
// ---------------------------------------------------------------------------

let readySignalled = false

/**
 * Tells the shell that the renderer has painted its first frame so the hidden
 * main window can be revealed (the Tauri counterpart of `ready-to-show`).
 */
export function signalFrontendReady(): void {
  if (readySignalled) return
  readySignalled = true
  void invoke('frontend_ready').catch((error: unknown) => {
    console.error('[bridge] failed to signal frontend readiness:', error)
  })
}
