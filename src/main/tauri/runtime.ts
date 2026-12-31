/**
 * Electron-compatible runtime shim on top of the Tauri host bridge.
 *
 * The backend code was written for Electron's main process. This module
 * provides the subset of the `electron` API it uses (app, BrowserWindow,
 * ipcMain, dialog, shell, nativeTheme, Notification, Tray, Menu, screen) and
 * forwards every real action to the Rust host process.
 */
import { EventEmitter } from 'node:events'
import { IPC } from '@shared/constants'
import {
  emitToRenderer,
  hostCall,
  hostInfo,
  onHostEvent,
  setInvokeCallback,
  type Rect,
} from './host'

export interface PreventableEvent {
  defaultPrevented: boolean
  preventDefault(): void
}

function createPreventableEvent(): PreventableEvent {
  return {
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true
    },
  }
}

// ---------------------------------------------------------------------------
// Window state shared between the Rust host and the TS shim
// ---------------------------------------------------------------------------

interface WindowState {
  x: number
  y: number
  width: number
  height: number
  maximized: boolean
  minimized: boolean
  focused: boolean
  visible: boolean
}

interface HostWindowState {
  x: number
  y: number
  width: number
  height: number
  maximized: boolean
  minimized: boolean
  focused: boolean
  visible: boolean
}

const windowState: WindowState = {
  x: hostInfo.window.x,
  y: hostInfo.window.y,
  width: hostInfo.window.width,
  height: hostInfo.window.height,
  maximized: hostInfo.windowMaximized,
  minimized: false,
  focused: false,
  visible: false,
}

let rendererLoaded = false

export class WebContents extends EventEmitter {
  readonly id = 1

  send(channel: string, ...args: unknown[]): void {
    emitToRenderer(channel, args)
  }

  isDestroyed(): boolean {
    return mainWindowShim === null || mainWindowShim.isDestroyed()
  }

  isLoading(): boolean {
    return !rendererLoaded
  }

  getURL(): string {
    return hostInfo.rendererUrl
  }

  setWindowOpenHandler(_handler: (details: { url: string }) => { action: 'deny' | 'allow' }): void {
    // New windows are always denied: navigation is enforced by the Rust shell.
  }
}

export class BrowserWindow extends EventEmitter {
  readonly webContents = new WebContents()
  private destroyed = false

  constructor(_options?: unknown) {
    super()
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    mainWindowShim = this
  }

  static getAllWindows(): BrowserWindow[] {
    return mainWindowShim && !mainWindowShim.isDestroyed() ? [mainWindowShim] : []
  }

  static getFocusedWindow(): BrowserWindow | null {
    const win = mainWindowShim
    if (!win || win.isDestroyed()) return null
    return windowState.focused ? win : null
  }

  static fromWebContents(sender: unknown): BrowserWindow | null {
    const win = mainWindowShim
    if (!win || win.isDestroyed() || sender !== win.webContents) return null
    return win
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  isMaximized(): boolean {
    return windowState.maximized
  }

  isMinimized(): boolean {
    return windowState.minimized
  }

  isVisible(): boolean {
    return windowState.visible
  }

  isFocused(): boolean {
    return windowState.focused
  }

  getNormalBounds(): Rect {
    return {
      x: windowState.x,
      y: windowState.y,
      width: windowState.width,
      height: windowState.height,
    }
  }

  /** The native window already loads the renderer before the sidecar starts. */
  loadURL(_url: string): Promise<void> {
    return Promise.resolve()
  }

  loadFile(_file: string): Promise<void> {
    return Promise.resolve()
  }

  setMenu(_menu: unknown): void {
    // Frameless window without an application menu.
  }

  maximize(): void {
    if (this.destroyed) return
    this.applyMaximized(true)
    void hostCall('window.maximize').catch(() => undefined)
  }

  unmaximize(): void {
    if (this.destroyed) return
    this.applyMaximized(false)
    void hostCall('window.unmaximize').catch(() => undefined)
  }

  minimize(): void {
    if (this.destroyed) return
    windowState.minimized = true
    windowState.focused = false
    void hostCall('window.minimize').catch(() => undefined)
  }

  restore(): void {
    if (this.destroyed) return
    windowState.minimized = false
    windowState.visible = true
    windowState.focused = true
    void hostCall('window.restore').catch(() => undefined)
  }

  show(): void {
    if (this.destroyed) return
    windowState.visible = true
    windowState.minimized = false
    void hostCall('window.show').catch(() => undefined)
  }

  hide(): void {
    if (this.destroyed) return
    windowState.visible = false
    windowState.focused = false
    void hostCall('window.hide').catch(() => undefined)
  }

  focus(): void {
    if (this.destroyed) return
    windowState.focused = true
    void hostCall('window.focus').catch(() => undefined)
  }

  /** Fires the `close` event; listeners may prevent the default (closing). */
  close(): void {
    if (this.destroyed) return
    const event = createPreventableEvent()
    this.emit('close', event)
    if (event.defaultPrevented) return
    this.finishDestroy()
  }

  destroy(): void {
    if (this.destroyed) return
    this.finishDestroy()
  }

  private finishDestroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    windowState.visible = false
    windowState.focused = false
    void hostCall('window.destroy').catch(() => undefined)
    this.emit('closed')
    app.emit('window-all-closed')
  }

  private applyMaximized(next: boolean): void {
    if (windowState.maximized === next) return
    windowState.maximized = next
    if (this.destroyed) return
    this.emit(next ? 'maximize' : 'unmaximize')
    this.webContents.send(IPC.window.maximizedChanged, next)
  }

  /** @internal Called when the Rust host reports new window geometry/flags. */
  handleHostState(next: HostWindowState): void {
    const previous = { ...windowState }
    windowState.x = next.x
    windowState.y = next.y
    windowState.width = next.width
    windowState.height = next.height
    windowState.minimized = next.minimized
    windowState.focused = next.focused
    windowState.visible = next.visible
    this.applyMaximized(next.maximized)
    if (this.destroyed) return
    if (!next.maximized && !next.minimized && next.visible) {
      if (next.width !== previous.width || next.height !== previous.height) this.emit('resize')
      if (next.x !== previous.x || next.y !== previous.y) this.emit('move')
    }
  }

  /** @internal The renderer signalled that the first frame is painted. */
  handleReadyToShow(): void {
    if (rendererLoaded) return
    rendererLoaded = true
    if (this.destroyed) return
    this.webContents.emit('did-finish-load')
    this.emit('ready-to-show')
  }
}

let mainWindowShim: BrowserWindow | null = null

// ---------------------------------------------------------------------------
// ipcMain
// ---------------------------------------------------------------------------

export interface IpcMainInvokeEvent {
  sender: WebContents
  senderFrame: { url: string } | null
  frameId: number
  processId: number
}

type IpcHandler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

const invokeHandlers = new Map<string, IpcHandler>()

export const ipcMain = {
  handle(channel: string, listener: IpcHandler): void {
    invokeHandlers.set(channel, listener)
  },
  removeHandler(channel: string): void {
    invokeHandlers.delete(channel)
  },
  on(_channel: string, _listener: (...args: unknown[]) => void): void {
    // Renderer -> main one-way messages are not used by the launcher.
  },
}

setInvokeCallback(async (channel, args) => {
  const handler = invokeHandlers.get(channel)
  if (!handler) {
    return {
      ok: false,
      error: { code: 'UNKNOWN', message: 'Неизвестный канал IPC.', details: channel },
    }
  }
  const win = mainWindowShim
  const sender = win ? win.webContents : new WebContents()
  const event: IpcMainInvokeEvent = {
    sender,
    senderFrame: { url: hostInfo.rendererUrl },
    frameId: 1,
    processId: process.pid,
  }
  try {
    return await handler(event, ...args)
  } catch (error) {
    return {
      ok: false,
      error: {
        code: 'UNKNOWN',
        message: 'Не удалось выполнить операцию. Подробности записаны в лог.',
        details: error instanceof Error ? error.message : String(error),
      },
    }
  }
})

// ---------------------------------------------------------------------------
// app
// ---------------------------------------------------------------------------

class AppShim extends EventEmitter {
  readonly isPackaged = hostInfo.packaged
  private quitInProgress = false
  private readonly readyPromise: Promise<void>

  constructor() {
    super()
    this.readyPromise = new Promise((resolve) => {
      setImmediate(resolve)
    })
  }

  getVersion(): string {
    return hostInfo.appVersion
  }

  getName(): string {
    return hostInfo.appName
  }

  setName(_name: string): void {
    // The application name is fixed by the shell.
  }

  setPath(_name: string, _path: string): void {
    // Paths come from the native shell precomputed in ELITE_HOST_INFO.
  }

  setAppUserModelId(_id: string): void {
    // Set natively by the Windows shell/installer.
  }

  requestSingleInstanceLock(): boolean {
    // The single-instance plugin in Rust already guaranteed this is the only instance.
    return true
  }

  setLoginItemSettings(settings: { openAtLogin?: boolean; path?: string }): void {
    void hostCall('app.setLoginItem', {
      enabled: settings.openAtLogin === true,
      path: settings.path ?? hostInfo.exePath,
    }).catch((error: unknown) => {
      console.error('[runtime] app.setLoginItem failed:', error)
    })
  }

  getAppPath(): string {
    return hostInfo.appPath
  }

  getLocale(): string {
    return hostInfo.locale
  }

  getPreferredSystemLanguages(): string[] {
    return hostInfo.preferredLanguages
  }

  getPath(name: string): string {
    switch (name) {
      case 'userData':
        return hostInfo.userData
      case 'appData':
        return hostInfo.appData
      case 'exe':
        return hostInfo.exePath
      case 'desktop':
        return hostInfo.desktop
      case 'downloads':
        return hostInfo.downloads
      case 'documents':
        return hostInfo.documents
      case 'pictures':
        return hostInfo.pictures
      case 'temp':
        return hostInfo.tempDir
      case 'home':
        return hostInfo.home
      default:
        return hostInfo.userData
    }
  }

  whenReady(): Promise<void> {
    return this.readyPromise
  }

  quit(): void {
    if (this.quitInProgress) return
    this.quitInProgress = true

    const beforeQuit = createPreventableEvent()
    this.emit('before-quit', beforeQuit)
    if (beforeQuit.defaultPrevented) {
      this.quitInProgress = false
      return
    }

    const win = mainWindowShim
    if (win && !win.isDestroyed()) {
      win.close()
      // A close listener kept the window open: cancel the quit like Electron does.
      if (!win.isDestroyed()) {
        this.quitInProgress = false
        return
      }
    }

    const willQuit = createPreventableEvent()
    this.emit('will-quit', willQuit)
    if (willQuit.defaultPrevented) {
      this.quitInProgress = false
      return
    }

    this.emit('quit')
    void hostCall('app.quit').catch(() => undefined)
  }

  exit(_code = 0): void {
    this.quit()
  }
}

export const app = new AppShim()

// ---------------------------------------------------------------------------
// Host events -> runtime events
// ---------------------------------------------------------------------------

onHostEvent('second-instance', (payload) => {
  const record = (payload ?? {}) as { argv?: unknown }
  const argv = Array.isArray(record.argv)
    ? record.argv.filter((item): item is string => typeof item === 'string')
    : []
  app.emit('second-instance', {}, argv)
})

onHostEvent('window-ready-to-show', () => {
  mainWindowShim?.handleReadyToShow()
})

onHostEvent('window-close-requested', () => {
  mainWindowShim?.close()
})

onHostEvent('window-state', (payload) => {
  if (!payload || typeof payload !== 'object') return
  const record = payload as Partial<HostWindowState>
  const num = (value: unknown, fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback
  mainWindowShim?.handleHostState({
    x: num(record.x, windowState.x),
    y: num(record.y, windowState.y),
    width: num(record.width, windowState.width),
    height: num(record.height, windowState.height),
    maximized: record.maximized === true,
    minimized: record.minimized === true,
    focused: record.focused === true,
    visible: record.visible === true,
  })
})

onHostEvent('tray-menu', (payload) => {
  trayInstance?.handleMenuEvent(payload)
})

onHostEvent('tray-click', () => {
  trayInstance?.emit('click')
})

onHostEvent('tray-double-click', () => {
  trayInstance?.emit('double-click')
})

// ---------------------------------------------------------------------------
// dialog
// ---------------------------------------------------------------------------

export interface FileFilter {
  name: string
  extensions: string[]
}

export interface OpenDialogOptions {
  title?: string
  defaultPath?: string
  buttonLabel?: string
  filters?: FileFilter[]
  properties?: string[]
}

export interface SaveDialogOptions {
  title?: string
  defaultPath?: string
  buttonLabel?: string
  filters?: FileFilter[]
}

export interface OpenDialogResult {
  canceled: boolean
  filePaths: string[]
}

export interface SaveDialogResult {
  canceled: boolean
  filePath: string | null
}

function resolveDialogOptions(
  windowOrOptions: unknown,
  maybeOptions?: OpenDialogOptions,
): OpenDialogOptions {
  if (windowOrOptions instanceof BrowserWindow) return maybeOptions ?? {}
  if (windowOrOptions && typeof windowOrOptions === 'object') {
    return windowOrOptions as OpenDialogOptions
  }
  return {}
}

function dialogParams(options: OpenDialogOptions): Record<string, unknown> {
  return {
    title: options.title,
    defaultPath: options.defaultPath,
    filters: options.filters,
    properties: options.properties,
  }
}

async function showOpenDialog(options: OpenDialogOptions): Promise<OpenDialogResult>
async function showOpenDialog(
  parent: unknown,
  options: OpenDialogOptions,
): Promise<OpenDialogResult>
async function showOpenDialog(
  windowOrOptions: unknown,
  maybeOptions?: OpenDialogOptions,
): Promise<OpenDialogResult> {
  const options = resolveDialogOptions(windowOrOptions, maybeOptions)
  const result = await hostCall<{ canceled?: unknown; filePaths?: unknown }>(
    'dialog.open',
    dialogParams(options),
  )
  const filePaths = Array.isArray(result.filePaths)
    ? result.filePaths.filter((item): item is string => typeof item === 'string')
    : []
  return { canceled: result.canceled === true || filePaths.length === 0, filePaths }
}

async function showSaveDialog(options: SaveDialogOptions): Promise<SaveDialogResult>
async function showSaveDialog(
  parent: unknown,
  options: SaveDialogOptions,
): Promise<SaveDialogResult>
async function showSaveDialog(
  windowOrOptions: unknown,
  maybeOptions?: SaveDialogOptions,
): Promise<SaveDialogResult> {
  const options = resolveDialogOptions(windowOrOptions, maybeOptions as SaveDialogOptions)
  const result = await hostCall<{ canceled?: unknown; filePath?: unknown }>(
    'dialog.save',
    dialogParams(options),
  )
  const filePath = typeof result.filePath === 'string' ? result.filePath : null
  return { canceled: result.canceled === true || !filePath, filePath }
}

export const dialog = {
  showOpenDialog,
  showSaveDialog,

  showErrorBox(title: string, content: string): void {
    void hostCall('dialog.errorBox', { title, content }).catch(() => undefined)
  },
}

// ---------------------------------------------------------------------------
// shell
// ---------------------------------------------------------------------------

export const shell = {
  async openExternal(url: string): Promise<void> {
    await hostCall('shell.openExternal', { url })
  },
  async openPath(target: string): Promise<string> {
    try {
      await hostCall('shell.openPath', { path: target })
      return ''
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  },
}

// ---------------------------------------------------------------------------
// nativeTheme / screen
// ---------------------------------------------------------------------------

let themeSource = 'dark'

export const nativeTheme = {
  get themeSource(): string {
    return themeSource
  },
  set themeSource(value: string) {
    themeSource = value
    void hostCall('theme.set', { source: value }).catch(() => undefined)
  },
  shouldUseDarkColors: true,
}

export const screen = {
  getAllDisplays(): Array<{ workArea: Rect; bounds: Rect; scaleFactor: number }> {
    return hostInfo.displays.map((display) => ({
      workArea: display.workArea,
      bounds: display.bounds,
      scaleFactor: 1,
    }))
  },
}

// ---------------------------------------------------------------------------
// Notification
// ---------------------------------------------------------------------------

export class Notification extends EventEmitter {
  private readonly title: string
  private readonly body: string

  constructor(options: { title?: string; body?: string }) {
    super()
    this.title = options.title ?? hostInfo.appName
    this.body = options.body ?? ''
  }

  static isSupported(): boolean {
    return true
  }

  show(): void {
    void hostCall('notify', { title: this.title, body: this.body }).catch(() => undefined)
  }

  close(): void {
    // Native toast notifications close themselves.
  }
}

// ---------------------------------------------------------------------------
// Menu / Tray
// ---------------------------------------------------------------------------

export interface MenuItemTemplate {
  type?: 'normal' | 'separator'
  label?: string
  enabled?: boolean
  click?: () => void
}

type MenuEntry =
  | { type: 'separator' }
  | { type: 'normal'; id: string; label: string; enabled: boolean; click?: () => void }

export interface Menu {
  readonly items: MenuEntry[]
}

let menuItemCounter = 0

export const Menu = {
  buildFromTemplate(template: MenuItemTemplate[]): Menu {
    const items: MenuEntry[] = []
    for (const entry of template) {
      if (entry.type === 'separator') {
        items.push({ type: 'separator' })
        continue
      }
      menuItemCounter += 1
      items.push({
        type: 'normal',
        id: `item-${menuItemCounter}`,
        label: entry.label ?? '',
        enabled: entry.enabled !== false,
        click: entry.click,
      })
    }
    return { items }
  },
  setApplicationMenu(_menu: Menu | null): void {
    // No application menu in the frameless window.
  },
}

function serializeMenu(menu: Menu): Array<Record<string, unknown>> {
  return menu.items.map((item) =>
    item.type === 'separator'
      ? { type: 'separator' }
      : { type: 'normal', id: item.id, label: item.label, enabled: item.enabled },
  )
}

export class Tray extends EventEmitter {
  private destroyed = false
  private menu: Menu | null = null
  private tooltip: string

  constructor(iconPath: string, _guid?: string) {
    super()
    this.tooltip = hostInfo.appName
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    trayInstance = this
    void hostCall('tray.create', {
      iconPath,
      tooltip: this.tooltip,
      items: [],
    }).catch(() => {
      this.destroyed = true
      if (trayInstance === this) trayInstance = null
    })
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  setToolTip(tooltip: string): void {
    if (this.destroyed) return
    this.tooltip = tooltip
    void hostCall('tray.setTooltip', { tooltip }).catch(() => undefined)
  }

  setContextMenu(menu: Menu | null): void {
    if (this.destroyed) return
    this.menu = menu
    void hostCall('tray.setMenu', { items: menu ? serializeMenu(menu) : [] }).catch(() => undefined)
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    if (trayInstance === this) trayInstance = null
    void hostCall('tray.destroy').catch(() => undefined)
  }

  /** @internal */
  handleMenuEvent(payload: unknown): void {
    const id = (payload as { id?: unknown } | null)?.id
    if (typeof id !== 'string' || !this.menu) return
    for (const item of this.menu.items) {
      if (item.type === 'normal' && item.id === id) {
        if (item.enabled) item.click?.()
        return
      }
    }
  }
}

let trayInstance: Tray | null = null
