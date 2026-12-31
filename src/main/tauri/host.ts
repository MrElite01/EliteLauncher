/**
 * Node-side bridge to the Tauri (Rust) host process.
 *
 * The TypeScript backend runs as a Node sidecar spawned by the Rust shell.
 * They talk over stdin/stdout with one JSON object per line:
 *
 *   Node -> Rust: {"type":"ready"} / {"type":"call",...} / {"type":"invoke_result",...} / {"type":"emit",...}
 *   Rust -> Node: {"type":"call_result",...} / {"type":"invoke",...} / {"type":"host_event",...}
 *
 * Host info (paths, locale, displays, ...) is passed once via ELITE_HOST_INFO.
 */
import readline from 'node:readline'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface DisplayRect {
  workArea: Rect
  bounds: Rect
}

export interface HostInfo {
  appName: string
  appVersion: string
  packaged: boolean
  dev: boolean
  exePath: string
  appPath: string
  resourcesPath: string
  userData: string
  appData: string
  tempDir: string
  home: string
  desktop: string
  downloads: string
  documents: string
  pictures: string
  locale: string
  preferredLanguages: string[]
  webviewVersion: string | null
  tauriVersion: string
  oscryptKey: string
  displays: DisplayRect[]
  window: Rect
  windowMaximized: boolean
  argv: string[]
  rendererUrl: string
}

function parseHostInfo(): HostInfo {
  const raw = process.env.ELITE_HOST_INFO
  if (!raw) throw new Error('ELITE_HOST_INFO не передан: backend запущен вне оболочки Tauri')
  return JSON.parse(raw) as HostInfo
}

export const hostInfo: HostInfo = parseHostInfo()

type HostEventCallback = (payload: unknown) => void
type InvokeCallback = (channel: string, args: unknown[]) => Promise<unknown>

const hostEventListeners = new Map<string, HostEventCallback[]>()
const pendingCalls = new Map<
  number,
  { resolve: (value: unknown) => void; reject: (error: Error) => void }
>()
let invokeCallback: InvokeCallback | null = null
let nextCallId = 1
let bridgeStarted = false
const bufferedLines: string[] = []

function writeMessage(message: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function safeWriteMessage(message: Record<string, unknown>): boolean {
  try {
    writeMessage(message)
    return true
  } catch {
    return false
  }
}

/** Registers a listener for host events (window-*, second-instance, tray-*, ...). */
export function onHostEvent(name: string, callback: HostEventCallback): void {
  const list = hostEventListeners.get(name)
  if (list) list.push(callback)
  else hostEventListeners.set(name, [callback])
}

export function setInvokeCallback(callback: InvokeCallback): void {
  invokeCallback = callback
}

/** Sends a request to the Rust host and resolves with its result. */
export function hostCall<T = null>(
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = nextCallId++
    pendingCalls.set(id, {
      resolve: (value) => resolve(value as T),
      reject,
    })
    const sent = safeWriteMessage({ type: 'call', id, method, params })
    if (!sent) {
      pendingCalls.delete(id)
      reject(new Error('Канал связи с оболочкой приложения закрыт'))
    }
  })
}

/** Sends an event to the renderer through the Rust shell. */
export function emitToRenderer(channel: string, args: unknown[]): void {
  safeWriteMessage({ type: 'emit', channel, args })
}

export function sendCalledFromRust(channel: string, args: unknown[]): void {
  process.stdout.write(`${JSON.stringify({ type: 'emit', channel, args })}\n`)
}

function handleHostEvent(name: string, payload: unknown): void {
  const listeners = hostEventListeners.get(name)
  if (!listeners) return
  for (const listener of [...listeners]) {
    try {
      listener(payload)
    } catch (error) {
      process.stderr.write(
        `[host] listener for ${name} failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
      )
    }
  }
}

function handleInvoke(id: unknown, channel: unknown, args: unknown): void {
  const requestId = typeof id === 'number' ? id : 0
  const channelName = typeof channel === 'string' ? channel : ''
  const callArgs = Array.isArray(args) ? args : []

  const run = async (): Promise<unknown> => {
    if (!invokeCallback) {
      return {
        ok: false,
        error: { code: 'UNKNOWN', message: 'Ядро приложения ещё не готово.' },
      }
    }
    return invokeCallback(channelName, callArgs)
  }

  void run()
    .catch((error: unknown): unknown => ({
      ok: false,
      error: {
        code: 'UNKNOWN',
        message: 'Не удалось выполнить операцию.',
        details: error instanceof Error ? error.message : String(error),
      },
    }))
    .then((result) => {
      safeWriteMessage({ type: 'invoke_result', id: requestId, result })
    })
}

function processLine(line: string): void {
  const trimmed = line.trim()
  if (!trimmed) return
  let message: Record<string, unknown>
  try {
    message = JSON.parse(trimmed) as Record<string, unknown>
  } catch {
    return
  }
  switch (message.type) {
    case 'call_result': {
      const id = typeof message.id === 'number' ? message.id : 0
      const pending = pendingCalls.get(id)
      if (!pending) return
      pendingCalls.delete(id)
      if (message.ok === true) pending.resolve(message.result ?? null)
      else
        pending.reject(
          new Error(typeof message.error === 'string' ? message.error : 'Ошибка оболочки'),
        )
      break
    }
    case 'invoke':
      handleInvoke(message.id, message.channel, message.args)
      break
    case 'host_event': {
      const name = typeof message.name === 'string' ? message.name : ''
      if (name) handleHostEvent(name, message.payload)
      break
    }
    default:
      break
  }
}

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
input.on('line', (line) => {
  if (bridgeStarted) processLine(line)
  else bufferedLines.push(line)
})
input.on('close', () => {
  // The shell closed stdin: the launcher is exiting. Nothing else to wait for.
  process.exit(0)
})

/**
 * Flushes host events that arrived during startup and tells the shell the
 * backend is ready to receive renderer calls.
 */
export function startHostBridge(): void {
  if (bridgeStarted) return
  bridgeStarted = true
  for (const line of bufferedLines.splice(0)) processLine(line)
  safeWriteMessage({ type: 'ready' })
}
