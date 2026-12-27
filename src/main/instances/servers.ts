import fs from 'node:fs/promises'
import path from 'node:path'
import { normalizeHotkey } from '@shared/hotkeys'
import type { InstanceServer, InstanceServerHotkey } from '@shared/types/instance'
import {
  buildNbtDocument,
  compoundBody,
  parseNbt,
  tagByte,
  tagCompoundList,
  tagString,
  type NbtValue,
} from '../utils/nbt'
import { AppException } from '../utils/ipc'
import { listInstances, readInstanceById } from './instanceScanner'
import { minecraftDirectory } from './worlds'
import { modifiedUtf8ByteLength, writeFileAtomic } from './fsSafe'

const FILE_NAME = 'servers.dat'
const HOTKEYS_FILE = 'elite-server-hotkeys.json'
const MAX_SERVERS = 100
const MAX_ICON_LENGTH = 400_000
/** NBT-строка хранит длину в 16 битах (modified UTF-8), иначе файл не записать. */
const MAX_NBT_STRING_BYTES = 65_535
const MAX_HOTKEY_LENGTH = 64

function isRecord(value: NbtValue | undefined): value is Record<string, NbtValue> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function toServer(value: NbtValue): InstanceServer | null {
  if (!isRecord(value)) return null
  const name = typeof value.name === 'string' ? value.name.trim() : ''
  const ip = typeof value.ip === 'string' ? value.ip.trim() : ''
  if (!ip) return null
  return {
    name: name || ip,
    ip,
    icon: typeof value.icon === 'string' && value.icon ? value.icon : undefined,
    hidden: value.hidden === true || value.hidden === 1 ? 1 : 0,
    acceptTextures: normalizeAcceptTextures(value.acceptTextures),
  }
}

function normalizeAcceptTextures(value: NbtValue | undefined): 0 | 1 | 2 {
  if (value === true) return 1
  if (typeof value !== 'number') return 0
  return value === 2 ? 2 : value === 1 ? 1 : 0
}

/** Побочный файл лаунчера: IP → горячая клавиша. Игра его не трогает. */
async function readHotkeyMap(directory: string): Promise<Record<string, string>> {
  const text = await fs.readFile(path.join(directory, HOTKEYS_FILE), 'utf8').catch(() => null)
  if (!text) return {}

  try {
    const data = JSON.parse(text) as unknown
    if (!data || typeof data !== 'object' || Array.isArray(data)) return {}
    const result: Record<string, string> = {}
    for (const [ip, value] of Object.entries(data)) {
      const hotkey = normalizeHotkey(value)
      if (ip.trim() && hotkey) result[ip.trim()] = hotkey
    }
    return result
  } catch {
    return {}
  }
}

async function writeHotkeyMap(directory: string, hotkeys: Record<string, string>): Promise<void> {
  await fs.mkdir(directory, { recursive: true })
  const file = path.join(directory, HOTKEYS_FILE)
  await writeFileAtomic(file, `${JSON.stringify(hotkeys, null, 2)}\n`)
}

/** Список серверов из .minecraft/servers.dat. */
export async function listServers(instanceId: string): Promise<InstanceServer[]> {
  const directory = minecraftDirectory(instanceId)
  const [buffer, hotkeys] = await Promise.all([
    fs.readFile(path.join(directory, FILE_NAME)).catch(() => null),
    readHotkeyMap(directory),
  ])
  if (!buffer) return []

  try {
    const document = parseNbt(buffer)
    const list = document.root.servers
    if (!Array.isArray(list)) return []
    return list
      .map((item) => toServer(item))
      .filter((item): item is InstanceServer => item !== null)
      .map((server) => ({ ...server, hotkey: hotkeys[server.ip] }))
  } catch {
    return []
  }
}

function validateServer(raw: unknown): InstanceServer {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppException('VALIDATION_FAILED', 'Некорректная запись сервера.')
  }
  const data = raw as Record<string, unknown>
  const ip = typeof data.ip === 'string' ? data.ip.trim() : ''
  const hasControlChars = Array.from(ip).some((char) => char.charCodeAt(0) < 0x20)
  if (!ip || ip.length > 255 || hasControlChars) {
    throw new AppException('VALIDATION_FAILED', 'Укажите корректный адрес сервера.')
  }
  const rawName = typeof data.name === 'string' ? data.name.trim() : ''
  const name = (rawName || ip).slice(0, 64)
  // Иконка — base64 PNG в NBT-строке. Длиннее 65535 байт modified UTF-8 её
  // нельзя записать в servers.dat, поэтому такие значения отбрасываем.
  const rawIcon = typeof data.icon === 'string' ? data.icon : ''
  const icon =
    rawIcon &&
    rawIcon.length <= MAX_ICON_LENGTH &&
    modifiedUtf8ByteLength(rawIcon) <= MAX_NBT_STRING_BYTES
      ? rawIcon
      : undefined
  const hotkey = normalizeHotkey(data.hotkey).slice(0, MAX_HOTKEY_LENGTH)

  return {
    name,
    ip,
    icon: icon || undefined,
    hidden: data.hidden === true || data.hidden === 1 ? 1 : 0,
    acceptTextures: normalizeAcceptTextures(data.acceptTextures as NbtValue | undefined),
    hotkey: hotkey || undefined,
  }
}

function buildServersFile(servers: InstanceServer[]): Buffer {
  const items = servers.map((server) =>
    compoundBody([
      tagString('name', server.name),
      tagString('ip', server.ip),
      ...(server.icon ? [tagString('icon', server.icon)] : []),
      tagByte('hidden', server.hidden === true || server.hidden === 1 ? 1 : 0),
      tagByte(
        'acceptTextures',
        server.acceptTextures === true
          ? 1
          : server.acceptTextures === 2
            ? 2
            : server.acceptTextures === 1
              ? 1
              : 0,
      ),
    ]),
  )
  return buildNbtDocument([tagCompoundList('servers', items)])
}

/** Полностью перезаписывает servers.dat (добавление, удаление, порядок). */
export async function saveServers(
  instanceId: string,
  rawServers: unknown,
): Promise<InstanceServer[]> {
  if (!Array.isArray(rawServers)) {
    throw new AppException('VALIDATION_FAILED', 'Некорректный список серверов.')
  }
  if (rawServers.length > MAX_SERVERS) {
    throw new AppException('VALIDATION_FAILED', 'Слишком много серверов.')
  }

  const servers = rawServers.map((item) => validateServer(item))
  const instance = await readInstanceById(instanceId)
  if (!instance) throw new AppException('VALIDATION_FAILED', 'Версия не найдена.')

  // Одна и та же клавиша не должна запускать разные серверы.
  const seen = new Map<string, string>()
  for (const server of servers) {
    if (!server.hotkey) continue
    const previous = seen.get(server.hotkey)
    if (previous !== undefined) {
      throw new AppException(
        'VALIDATION_FAILED',
        `Клавиша ${server.hotkey} уже назначена серверу «${previous}».`,
      )
    }
    seen.set(server.hotkey, server.name)
  }

  if (seen.size > 0) {
    const others = await listInstances()
    for (const other of others) {
      if (other.id === instanceId) continue
      const map = await readHotkeyMap(minecraftDirectory(other.id))
      for (const [ip, hotkey] of Object.entries(map)) {
        if (!seen.has(hotkey)) continue
        throw new AppException(
          'VALIDATION_FAILED',
          `Клавиша ${hotkey} уже назначена в версии «${other.name}» (сервер ${ip}).`,
        )
      }
    }
  }

  const directory = minecraftDirectory(instanceId)
  await fs.mkdir(directory, { recursive: true })
  const file = path.join(directory, FILE_NAME)
  await writeFileAtomic(file, buildServersFile(servers))

  const hotkeys: Record<string, string> = {}
  for (const server of servers) {
    if (server.hotkey) hotkeys[server.ip] = server.hotkey
  }
  await writeHotkeyMap(directory, hotkeys)
  return servers
}

/**
 * Все серверы с горячими клавишами во всех версиях.
 * Используется обработчиком клавиатуры в окне лаунчера.
 */
export async function listServerHotkeys(): Promise<InstanceServerHotkey[]> {
  const instances = await listInstances()
  const result: InstanceServerHotkey[] = []
  for (const instance of instances) {
    const servers = await listServers(instance.id)
    for (const server of servers) {
      if (!server.hotkey) continue
      result.push({
        instanceId: instance.id,
        instanceName: instance.name,
        name: server.name,
        ip: server.ip,
        hotkey: server.hotkey,
      })
    }
  }
  return result
}
