import fs from 'node:fs/promises'
import path from 'node:path'
import type { CrashKind, GameCrashInfo } from '@shared/types/minecraft'

interface CrashPattern {
  kind: CrashKind
  patterns: RegExp[]
}

const PATTERNS: CrashPattern[] = [
  {
    kind: 'launch',
    patterns: [
      /LaunchWrapper\]:\s*Unable to launch/i,
      /A fatal error has been detected by the Java Runtime Environment/i,
    ],
  },
  {
    kind: 'out-of-memory',
    patterns: [
      /java\.lang\.OutOfMemoryError/i,
      /Java heap space/i,
      /GC overhead limit exceeded/i,
      /insufficient memory/i,
      /Could not reserve enough space for object heap/i,
    ],
  },
  {
    kind: 'java-version',
    patterns: [
      /UnsupportedClassVersionError/i,
      /class file version \d+/i,
      /requires Java(?:SE)? \d+/i,
      /has been compiled by a more recent version/i,
    ],
  },
  {
    kind: 'java-arguments',
    patterns: [
      /Unrecognized VM option/i,
      /Invalid maximum heap size/i,
      /Invalid initial heap size/i,
      /Too small maximum heap/i,
      /Error: Could not create the Java Virtual Machine/i,
    ],
  },
  {
    kind: 'java-missing',
    patterns: [
      /Error occurred during initialization of VM/i,
      /no \w+ in java\.library\.path/i,
      /Unable to load native library/i,
    ],
  },
  {
    kind: 'graphics',
    patterns: [
      /GLFW error/i,
      /Failed to create window/i,
      /Pixel format not accelerated/i,
      /OpenGL.*(?:error|failed)/i,
      /WGL.*(?:error|failed)/i,
      /The driver does not appear to support OpenGL/i,
    ],
  },
  {
    kind: 'mods',
    patterns: [
      /Missing or unsupported mandatory dependencies/i,
      /Incompatible mod set/i,
      /Mod resolution encountered an error/i,
      /A potential solution has been determined/i,
      /fabric-loader.*(?:error|exception)/i,
    ],
  },
]

const MAX_SOURCE_TAIL_BYTES = 512 * 1024
const MAX_SOURCE_HEAD_BYTES = 64 * 1024

/**
 * Читает ограниченный кусок файла: начало (маркеры старта) и хвост
 * (свежая ошибка/стек). Гигантские latest.log больше не грузятся целиком.
 */
async function readBoundedSource(target: string): Promise<string> {
  let handle: fs.FileHandle | null = null
  try {
    handle = await fs.open(target, 'r')
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size === 0) return ''
    if (stat.size <= MAX_SOURCE_HEAD_BYTES + MAX_SOURCE_TAIL_BYTES) {
      return await handle.readFile({ encoding: 'utf8' })
    }
    const head = Buffer.alloc(MAX_SOURCE_HEAD_BYTES)
    const headRead = await handle.read(head, 0, head.length, 0)
    const tail = Buffer.alloc(MAX_SOURCE_TAIL_BYTES)
    const tailRead = await handle.read(tail, 0, tail.length, stat.size - MAX_SOURCE_TAIL_BYTES)
    return `${head.subarray(0, headRead.bytesRead).toString('utf8')}\n[……]\n${tail
      .subarray(0, tailRead.bytesRead)
      .toString('utf8')}`
  } catch {
    return ''
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

/**
 * Ищет понятную причину падения в логе текущего запуска, latest.log
 * и свежем crash-report. Старые логи не используются.
 */
export async function analyzeGameCrash(
  minecraftDirectory: string,
  exitCode: number | null,
  options: { logPath?: string; startedAt?: number } = {},
): Promise<GameCrashInfo | undefined> {
  const startedAt = options.startedAt ?? 0
  const latestLog = path.join(minecraftDirectory, 'logs', 'latest.log')
  const crashReport = await newestCrashReport(minecraftDirectory, startedAt)
  const sources: string[] = []

  if (crashReport) sources.push(crashReport)
  if (options.logPath) sources.push(options.logPath)
  if (await isFresh(latestLog, startedAt)) sources.push(latestLog)

  const hasCrashReport = Boolean(crashReport)
  let text = ''
  let logPath: string | undefined
  for (const source of sources) {
    const content = await readBoundedSource(source)
    if (content) {
      text += `\n${content}`
      logPath ??= source
    }
  }

  // Некоторые старые загрузчики перехватывают исключение и завершаются
  // с кодом 0. Такой запуск всё равно считается падением, если в логе
  // осталась запись LaunchWrapper «Unable to launch».
  const fatalLaunch = /LaunchWrapper\]:\s*Unable to launch/i.test(text)
  if (exitCode === 0 && !hasCrashReport && !fatalLaunch) {
    return undefined
  }

  for (const pattern of PATTERNS) {
    if (pattern.patterns.some((regex) => regex.test(text))) {
      return {
        kind: pattern.kind,
        details: extractDetails(text, pattern.patterns),
        logPath,
      }
    }
  }

  if (fatalLaunch) {
    return {
      kind: 'launch',
      details: extractDetails(text, []),
      logPath,
    }
  }

  if (exitCode !== 0 && exitCode !== null) {
    return {
      kind: 'unknown',
      details: extractDetails(text, []),
      logPath,
    }
  }

  if (/---- Minecraft Crash Report ----/i.test(text)) {
    return {
      kind: 'unknown',
      details: extractDetails(text, []),
      logPath,
    }
  }

  return undefined
}

async function isFresh(target: string, startedAt: number): Promise<boolean> {
  if (!startedAt) return true
  const stat = await fs.stat(target).catch(() => null)
  return Boolean(stat && stat.mtimeMs >= startedAt - 5000)
}

async function newestCrashReport(
  minecraftDirectory: string,
  startedAt: number,
): Promise<string | null> {
  const directory = path.join(minecraftDirectory, 'crash-reports')
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => [])
  const files = await Promise.all(
    entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.txt'))
      .map(async (entry) => {
        const target = path.join(directory, entry.name)
        const stat = await fs.stat(target).catch(() => null)
        return { target, mtime: stat?.mtimeMs ?? 0 }
      }),
  )
  files.sort((a, b) => b.mtime - a.mtime)

  const newest = files[0]
  if (!newest) return null
  if (startedAt > 0 && newest.mtime < startedAt - 5000) return null
  if (startedAt === 0 && Date.now() - newest.mtime > 24 * 60 * 60 * 1000) return null
  return newest.target
}

function extractDetails(text: string, patterns: RegExp[]): string | undefined {
  if (!text) return undefined
  const lines = text.split(/\r?\n/)
  const selected: string[] = []

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]?.trim() ?? ''
    if (!line) continue
    const matches =
      patterns.some((regex) => regex.test(line)) ||
      /^Caused by:|^Exception|^Error|OutOfMemory|UnsupportedClassVersion|GLFW|OpenGL|Incompatible mod set|ConcurrentModificationException|NoClassDefFoundError|NoSuchMethodError|UnsatisfiedLinkError/i.test(
        line,
      )
    if (!matches) continue
    selected.push(line.slice(0, 400))
    const nextRaw = lines[index + 1] ?? ''
    if (/^\s+at\s/.test(nextRaw)) {
      selected.push(nextRaw.trim().slice(0, 300))
    }
    if (selected.length >= 8) break
  }

  return selected.length > 0 ? selected.join('\n') : undefined
}
