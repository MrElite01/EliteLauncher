import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { BrowserWindow, app, dialog } from '../tauri/runtime'
import { hostInfo } from '../tauri/host'
import { IPC } from '@shared/constants'
import type { CreateShortcutInput } from '@shared/types/instance'
import { AppException } from '../utils/ipc'
import { logger } from '../utils/logger'
import { launchGame, type GameEventSink } from '../minecraft/launcher'
import { readInstanceById } from './instanceScanner'
import { isWindowsReservedName } from './fsSafe'

const execFileAsync = promisify(execFile)
const INVALID_FILE_CHARS = /[\\/:*?"<>|]/g
const MAX_ICON_DATA_URL_LENGTH = 8_000_000
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export interface ShortcutLaunchOptions {
  instanceId: string
  accountId?: string
  server?: string
  /** Позиционные аргументы: страховка для ярлыков старого формата. */
  positionals?: string[]
}

const INSTANCE_FLAG = '--shortcut-instance'
const ACCOUNT_FLAG = '--shortcut-account'
const SERVER_FLAG = '--shortcut-server'

/**
 * Windows при повторном запуске ярлыка переставляет аргументы: служебные
 * ключи Chromium оказываются между `--shortcut-instance` и его значением.
 * Поэтому новый формат пишет значение сразу после `=`, а старый разбираем
 * по позиционным аргументам (значения всегда идут в конце, по порядку).
 */
export function parseShortcutLaunchArgs(argv: string[]): ShortcutLaunchOptions | null {
  const inlineInstance = readInlineArg(argv, INSTANCE_FLAG)
  const legacy = parseLegacyShortcutArgs(argv)
  if (!inlineInstance && !legacy) return null

  return {
    instanceId: inlineInstance ?? legacy?.instanceId ?? '',
    accountId: readInlineArg(argv, ACCOUNT_FLAG) ?? legacy?.accountId,
    server: readInlineArg(argv, SERVER_FLAG) ?? legacy?.server,
    positionals: argv.filter((value) => value && !value.startsWith('-')),
  }
}

function readInlineArg(argv: string[], flag: string): string | undefined {
  const prefix = `${flag}=`
  for (const value of argv) {
    if (!value.startsWith(prefix)) continue
    const inline = value.slice(prefix.length).trim()
    if (inline) return inline
  }
  return undefined
}

/** Разбор ярлыков, созданных до перехода на формат `--flag=value`. */
function parseLegacyShortcutArgs(
  argv: string[],
): Pick<ShortcutLaunchOptions, 'instanceId' | 'accountId' | 'server'> | null {
  if (!argv.includes(INSTANCE_FLAG)) return null

  const flags = [INSTANCE_FLAG, ACCOUNT_FLAG, SERVER_FLAG].filter((flag) => argv.includes(flag))
  const positionals = argv.filter((value) => value && !value.startsWith('-'))
  // Последние N позиционных значений — это значения флагов в исходном порядке.
  const values = positionals.slice(-flags.length)
  if (values.length < flags.length) return null

  const instanceId = values[0]?.trim()
  if (!instanceId) return null
  return {
    instanceId,
    accountId: flags.includes(ACCOUNT_FLAG) ? values[1]?.trim() : undefined,
    server: flags.includes(SERVER_FLAG) ? values[flags.indexOf(SERVER_FLAG)]?.trim() : undefined,
  }
}

/** Создаёт .lnk-ярлык, который запускает лаунчер и сразу открывает версию. */
export async function createInstanceShortcut(input: CreateShortcutInput): Promise<string> {
  const name = sanitizeName(input.name)
  if (!name) {
    throw new AppException('VALIDATION_FAILED', 'Введите имя ярлыка.')
  }

  const directory = input.directory?.trim() || app.getPath('desktop')
  await fs.mkdir(directory, { recursive: true })
  const target = await uniqueShortcutPath(directory, name)
  const exePath = hostInfo.exePath
  const iconLocation = await resolveShortcutIcon(input.iconDataUrl, exePath)
  const argumentsLine = buildShortcutArguments(input)
  const script = [
    '$ws = New-Object -ComObject WScript.Shell',
    `$sc = $ws.CreateShortcut(${psString(target)})`,
    `$sc.TargetPath = ${psString(exePath)}`,
    `$sc.Arguments = ${psString(argumentsLine)}`,
    `$sc.WorkingDirectory = ${psString(path.dirname(exePath))}`,
    `$sc.IconLocation = ${psString(iconLocation)}`,
    `$sc.Description = ${psString(`EliteLauncher · ${name}`)}`,
    '$sc.Save()',
  ].join('\r\n')

  try {
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: 15_000 },
    )
  } catch (error) {
    throw new AppException(
      'INSTANCES_FAILED',
      'Не удалось создать ярлык. Проверьте права на папку.',
      error instanceof Error ? error.message : String(error),
    )
  }

  return target
}

async function resolveShortcutIcon(dataUrl: string | undefined, exePath: string): Promise<string> {
  const png = decodePngDataUrl(dataUrl)
  if (!png) return `${exePath},0`

  try {
    const directory = path.join(app.getPath('userData'), 'shortcut-icons')
    await fs.mkdir(directory, { recursive: true })
    const hash = createHash('sha1').update(png).digest('hex')
    const file = path.join(directory, `${hash}.ico`)
    const icon = pngToIco(png)
    const existing = await fs.readFile(file).catch(() => null)
    if (!existing || !existing.equals(icon)) {
      await fs.writeFile(file, icon)
    }
    return `${file},0`
  } catch (error) {
    logger.warn('Не удалось подготовить иконку ярлыка', error)
    return `${exePath},0`
  }
}

function decodePngDataUrl(value?: string): Buffer | null {
  if (!value || value.length > MAX_ICON_DATA_URL_LENGTH) return null
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(value)
  if (!match) return null
  const png = Buffer.from(match[1] ?? '', 'base64')
  if (png.length <= PNG_SIGNATURE.length) return null
  if (!png.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return null
  return png
}

/** ICO-контейнер с одним PNG-изображением (поддерживается Windows Vista+). */
function pngToIco(png: Buffer): Buffer {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(1, 4)

  const entry = Buffer.alloc(16)
  // 0 в поле размера означает 256 пикселей.
  entry.writeUInt8(0, 0)
  entry.writeUInt8(0, 1)
  entry.writeUInt8(0, 2)
  entry.writeUInt8(0, 3)
  entry.writeUInt16LE(1, 4)
  entry.writeUInt16LE(32, 6)
  entry.writeUInt32LE(png.length, 8)
  entry.writeUInt32LE(header.length + entry.length, 12)

  return Buffer.concat([header, entry, png])
}

function buildShortcutArguments(input: CreateShortcutInput): string {
  // Значение пишем сразу после `=`: тогда служебные ключи Chromium, которые
  // Windows подмешивает при повторном запуске, не разрывают пару «флаг-значение».
  const parts = [quote(`${INSTANCE_FLAG}=${input.instanceId}`)]
  if (input.accountId?.trim()) parts.push(quote(`${ACCOUNT_FLAG}=${input.accountId.trim()}`))
  if (input.server?.trim()) parts.push(quote(`${SERVER_FLAG}=${input.server.trim()}`))
  return parts.join(' ')
}

function quote(value: string): string {
  return `"${value.replaceAll('"', '').replaceAll('\r', ' ').replaceAll('\n', ' ')}"`
}

function psString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

function sanitizeName(raw: string): string {
  const clean = raw
    .split('')
    .filter((char) => {
      const code = char.charCodeAt(0)
      return code >= 32 && code !== 0x7f
    })
    .join('')
    .replace(INVALID_FILE_CHARS, '_')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, 80)
    .replace(/[. ]+$/g, '')
  if (!clean || clean === '.' || clean === '..') return ''
  // Windows не позволяет создать «CON.lnk», «NUL.lnk» и другие имена устройств.
  if (isWindowsReservedName(clean)) return `_${clean}`
  return clean
}

async function uniqueShortcutPath(directory: string, name: string): Promise<string> {
  let candidate = path.join(directory, `${name}.lnk`)
  let index = 2
  while (await fs.stat(candidate).catch(() => null)) {
    candidate = path.join(directory, `${name} (${index}).lnk`)
    index += 1
  }
  return candidate
}

/** Запускает игру по параметрам, сохранённым в ярлыке. */
export async function launchFromShortcut(options: ShortcutLaunchOptions): Promise<void> {
  try {
    await launchGame(
      await resolveShortcutInstanceId(options),
      { accountId: options.accountId, server: options.server },
      createShortcutSink(),
    )
  } catch (error) {
    logger.error('Не удалось запустить игру из ярлыка', error)
    // Без окна лаунчера ошибка иначе остаётся только в логе.
    dialog.showErrorBox(
      'Не удалось запустить игру',
      error instanceof AppException
        ? error.message
        : 'Проверьте, что версия и её файлы не повреждены, и попробуйте снова.',
    )
  }
}

/**
 * Страховка для ярлыков, созданных старыми версиями лаунчера: если основной
 * идентификатор не находится, ищем среди позиционных аргументов.
 */
async function resolveShortcutInstanceId(options: ShortcutLaunchOptions): Promise<string> {
  const candidates = [options.instanceId, ...(options.positionals ?? [])]
  for (const id of candidates) {
    if (!id || id.startsWith('-')) continue
    try {
      if (await readInstanceById(id)) return id
    } catch {
      // Некорректный идентификатор — просто пробуем следующий.
    }
  }
  return options.instanceId
}

function createShortcutSink(): GameEventSink {
  return {
    onProgress: (progress) => broadcast(IPC.game.progress, progress),
    onLog: (line) => broadcast(IPC.game.log, line),
    onExit: (info) => broadcast(IPC.game.exit, info),
  }
}

function broadcast(channel: string, payload: unknown): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(channel, payload)
  }
}
