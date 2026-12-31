import { app } from '../tauri/runtime'
import { safeStorage } from '../tauri/oscrypt'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  MAX_OFFLINE_ACCOUNTS,
  type AccountSummary,
  type AccountsSnapshot,
  type OfflineAccountOptions,
  type OfflineAccountResult,
  type SkinImportScope,
  type SkinSummary,
  type SkinsSnapshot,
} from '@shared/types/account'
import { AppException } from '../utils/ipc'
import { logger } from '../utils/logger'
import { getSettings } from '../store/settings'
import { deleteCachedSkin } from './skinPreview'

export interface ElyTokens {
  accessToken: string
  clientToken: string
}

interface StoredSkin {
  id: string
  name: string
  fileName: string
  createdAt: number
  /** true — файл лежит в общей папке skins/shared и доступен всем аккаунтам. */
  shared?: boolean
}

interface StoredAccount {
  id: string
  type: 'offline' | 'ely'
  name: string
  uuid: string
  createdAt: number
  /** Зашифрованный safeStorage-блок с ElyTokens. Открытый токен в JSON не попадает. */
  ely?: string
  skins?: StoredSkin[]
  activeSkinId?: string
  /** false — не искать скин Ely.by по нику (аккаунт без скина). */
  useElySkin?: boolean
}

interface AccountsFile {
  version: 1
  activeId: string | null
  accounts: StoredAccount[]
  /** Скины «для всех аккаунтов»: один файл, общий для всех профилей. */
  sharedSkins?: StoredSkin[]
}

const ACCOUNTS_FILE = 'accounts.json'
const SKINS_DIRECTORY = 'skins'
const SHARED_SKINS_DIRECTORY = 'shared'
const OFFLINE_NAME = /^[A-Za-z0-9_]{1,16}$/
const SKIN_NAME = /^.{1,40}$/s
const SAFE_ACCOUNT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const MAX_SKIN_BYTES = 4 * 1024 * 1024

let cache: AccountsFile | null = null

function accountsPath(): string {
  return path.join(app.getPath('userData'), ACCOUNTS_FILE)
}

/** Допустимый id аккаунта — безопасное имя папки (UUID и старые id из букв/цифр). */
function isValidAccountId(value: string): boolean {
  return value !== SHARED_SKINS_DIRECTORY && SAFE_ACCOUNT_ID.test(value)
}

/** Возвращает путь к прямому дочернему элементу directory или null при выходе за её пределы. */
function safeChildPath(directory: string, child: string): string | null {
  if (!child || child === '.' || child === '..') return null
  if (child.includes('/') || child.includes('\\') || child.includes('\0')) return null
  const resolvedDirectory = path.resolve(directory)
  const resolved = path.resolve(resolvedDirectory, child)
  const relative = path.relative(resolvedDirectory, resolved)
  if (
    !relative ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    return null
  }
  return relative === child ? resolved : null
}

function defaultAccount(): StoredAccount {
  return {
    id: randomUUID(),
    type: 'offline',
    name: 'Player',
    uuid: offlineUuid('Player'),
    createdAt: Date.now(),
  }
}

function createDefaultFile(): AccountsFile {
  const account = defaultAccount()
  return { version: 1, activeId: account.id, accounts: [account], sharedSkins: [] }
}

function readFile(): AccountsFile {
  if (cache) return cache

  const target = accountsPath()
  if (!fs.existsSync(target)) {
    cache = createDefaultFile()
    try {
      writeFile(cache)
    } catch (error) {
      logger.warn('Не удалось сохранить начальный accounts.json', error)
    }
    return cache
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(target, 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('accounts.json имеет некорректную структуру')
    }
  } catch (error) {
    logger.error('Не удалось прочитать accounts.json, файл сохранён как резервная копия', error)
    const backup = `${target}.corrupt-${Date.now()}`
    try {
      fs.copyFileSync(target, backup)
    } catch (backupError) {
      logger.warn('Не удалось сохранить копию повреждённого accounts.json', backupError)
    }
    // Восстанавливаем рабочий файл со стандартным профилем, чтобы не остаться
    // с пустым списком аккаунтов и не упасть при запуске.
    const fallback = createDefaultFile()
    cache = fallback
    try {
      writeFile(fallback)
    } catch (writeError) {
      logger.error('Не удалось восстановить accounts.json', writeError)
    }
    return cache
  }

  const raw = parsed as Partial<AccountsFile>
  const sharedSkins = normalizeSkins(raw.sharedSkins).map((skin) => ({ ...skin, shared: true }))
  let accounts = normalizeAccounts(raw.accounts, sharedSkins)
  let needsWrite = false
  if (accounts.length === 0) {
    accounts = [defaultAccount()]
    needsWrite = true
  }
  const activeId =
    typeof raw.activeId === 'string' && accounts.some((account) => account.id === raw.activeId)
      ? raw.activeId
      : (accounts[0]?.id ?? null)
  cache = { version: 1, activeId, accounts, sharedSkins }
  if (needsWrite || activeId !== raw.activeId) {
    try {
      writeFile(cache)
    } catch (error) {
      logger.warn('Не удалось сохранить нормализованный accounts.json', error)
    }
  }

  return cache
}

function normalizeAccounts(value: unknown, sharedSkins: StoredSkin[] = []): StoredAccount[] {
  if (!Array.isArray(value)) return []

  const accounts: StoredAccount[] = []
  const ids = new Set<string>()

  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const raw = item as Record<string, unknown>
    const rawId = typeof raw.id === 'string' ? raw.id.trim() : ''
    const id = isValidAccountId(rawId) ? rawId : ''
    const ely = typeof raw.ely === 'string' && raw.ely ? raw.ely : undefined
    const type: 'offline' | 'ely' = raw.type === 'ely' && ely ? 'ely' : 'offline'
    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 16) : ''
    if (!id || !name || ids.has(id)) continue

    const uuid =
      typeof raw.uuid === 'string' && /^[0-9a-f-]{32,36}$/i.test(raw.uuid.trim())
        ? raw.uuid.trim().toLowerCase()
        : offlineUuid(name)
    const createdAt =
      typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt)
        ? Math.max(0, Math.round(raw.createdAt))
        : Date.now()
    const skins = normalizeSkins(raw.skins)
    const allSkinIds = new Set([
      ...skins.map((skin) => skin.id),
      ...sharedSkins.map((skin) => skin.id),
    ])
    const activeSkinId =
      typeof raw.activeSkinId === 'string' && allSkinIds.has(raw.activeSkinId)
        ? raw.activeSkinId
        : (skins[0]?.id ?? sharedSkins[0]?.id)

    ids.add(id)
    accounts.push({
      id,
      type,
      name,
      uuid,
      createdAt,
      // Для оффлайн-аккаунтов поиск скина по умолчанию выключен; для
      // онлайн-аккаунтов Ely.by скин работает всегда, если не отключён явно.
      useElySkin: type === 'ely' ? raw.useElySkin !== false : raw.useElySkin === true,
      ...(ely ? { ely } : {}),
      ...(skins.length > 0 ? { skins, activeSkinId } : {}),
    })
  }

  return accounts
}

function normalizeSkins(value: unknown): StoredSkin[] {
  if (!Array.isArray(value)) return []

  const skins: StoredSkin[] = []
  const ids = new Set<string>()
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const raw = item as Record<string, unknown>
    const id = typeof raw.id === 'string' ? raw.id.trim().slice(0, 128) : ''
    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 40) : ''
    const rawFileName = typeof raw.fileName === 'string' ? raw.fileName.trim().slice(0, 160) : ''
    const fileName =
      rawFileName &&
      rawFileName !== '.' &&
      rawFileName !== '..' &&
      !/[\\/\0]/.test(rawFileName) &&
      path.basename(rawFileName) === rawFileName
        ? rawFileName
        : ''
    if (!id || !name || !fileName || ids.has(id)) continue

    ids.add(id)
    skins.push({
      id,
      name,
      fileName,
      createdAt:
        typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt)
          ? Math.max(0, Math.round(raw.createdAt))
          : Date.now(),
      ...(raw.shared === true ? { shared: true } : {}),
    })
  }
  return skins
}

function writeFile(data: AccountsFile): void {
  const target = accountsPath()
  const temporary = `${target}.${process.pid}.tmp`
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(temporary, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
    try {
      fs.renameSync(temporary, target)
      return
    } catch (error) {
      logger.warn('Не удалось атомарно заменить accounts.json, пробуем копирование', error)
    }

    // Копирование поверх не удаляет цель: при ошибке старый accounts.json
    // остаётся на месте.
    fs.copyFileSync(temporary, target)
    fs.rmSync(temporary, { force: true })
  } catch (error) {
    try {
      fs.rmSync(temporary, { force: true })
    } catch {
      // Временный файл мог не успеть создаться.
    }
    logger.error('Не удалось записать accounts.json', error)
    throw error
  }
}

/** Сначала атомарно пишем на диск, и только потом обновляем кэш в памяти. */
function save(data: AccountsFile): AccountsFile {
  writeFile(data)
  cache = data
  return data
}

function toSummary(account: StoredAccount): AccountSummary {
  return {
    id: account.id,
    name: account.name,
    type: account.type,
    uuid: account.uuid,
    createdAt: account.createdAt,
    useElySkin: account.type === 'ely' ? account.useElySkin !== false : account.useElySkin === true,
  }
}

function toSnapshot(data: AccountsFile): AccountsSnapshot {
  return {
    accounts: data.accounts.map(toSummary),
    activeId: data.activeId,
  }
}

export function getAccountsSnapshot(): AccountsSnapshot {
  return toSnapshot(readFile())
}

export async function addOfflineAccount(
  rawName: string,
  options: OfflineAccountOptions = {},
): Promise<OfflineAccountResult> {
  const name = rawName.trim()
  if (!OFFLINE_NAME.test(name)) {
    throw new AppException(
      'VALIDATION_FAILED',
      'Ник должен содержать 1–16 символов: латинские буквы, цифры и подчёркивание.',
    )
  }

  const data = readFile()
  const offlineCount = data.accounts.filter((account) => account.type === 'offline').length
  if (offlineCount >= MAX_OFFLINE_ACCOUNTS) {
    throw new AppException(
      'ACCOUNTS_FAILED',
      `Достигнут лимит аккаунтов (${MAX_OFFLINE_ACCOUNTS}). Удалите ненужные, чтобы создать новый.`,
    )
  }

  const duplicated = data.accounts.some(
    (account) => account.type === 'offline' && account.name.toLowerCase() === name.toLowerCase(),
  )
  if (duplicated) {
    throw new AppException('ACCOUNTS_FAILED', 'Оффлайн-аккаунт с таким ником уже существует.')
  }

  // Оффлайн-аккаунт всегда создаётся без файла скина. Флаг useElySkin
  // только разрешает authlib искать скин по нику при запуске игры; его
  // значение берётся из глобальной настройки лаунчера.
  const useElySkin =
    typeof options.useElySkin === 'boolean'
      ? options.useElySkin
      : typeof options.withElySkin === 'boolean'
        ? options.withElySkin
        : getSettings().alwaysCreateOfflineWithElySkin
  const accountId = randomUUID()
  const account: StoredAccount = {
    id: accountId,
    type: 'offline',
    name,
    uuid: offlineUuid(name),
    createdAt: Date.now(),
    useElySkin,
  }

  const next = save({
    ...data,
    accounts: [account, ...data.accounts],
    activeId: data.activeId ?? account.id,
  })
  return {
    snapshot: toSnapshot(next),
    account: toSummary(account),
    skinFound: false,
  }
}

/** Включает или выключает поиск скина Ely.by по нику для аккаунта. */
export function setAccountElySkin(accountId: string, enabled: boolean): AccountsSnapshot {
  const data = readFile()
  const account = data.accounts.find((item) => item.id === accountId)
  if (!account) throw new AppException('ACCOUNTS_FAILED', 'Аккаунт не найден.')

  const updated: StoredAccount = { ...account, useElySkin: enabled === true }
  return toSnapshot(
    save({
      ...data,
      accounts: data.accounts.map((item) => (item.id === account.id ? updated : item)),
    }),
  )
}

/** Сохраняет порядок аккаунтов из списка Drag & Drop. */
export function reorderAccounts(rawIds: unknown): AccountsSnapshot {
  const data = readFile()
  const ids = Array.isArray(rawIds)
    ? rawIds.filter((item): item is string => typeof item === 'string')
    : []
  const remaining = new Map(data.accounts.map((account) => [account.id, account]))
  const accounts: StoredAccount[] = []

  for (const id of ids) {
    const account = remaining.get(id)
    if (!account) continue
    accounts.push(account)
    remaining.delete(id)
  }
  for (const account of data.accounts) {
    if (remaining.has(account.id)) accounts.push(account)
  }

  return toSnapshot(save({ ...data, accounts }))
}

export function setActiveAccount(accountId: string): AccountsSnapshot {
  const data = readFile()
  if (!data.accounts.some((account) => account.id === accountId)) {
    throw new AppException('ACCOUNTS_FAILED', 'Аккаунт не найден.')
  }
  return toSnapshot(save({ ...data, activeId: accountId }))
}

export function removeAccount(accountId: string): AccountsSnapshot {
  const data = readFile()
  const removed = data.accounts.find((account) => account.id === accountId)
  const accounts = data.accounts.filter((account) => account.id !== accountId)
  if (accounts.length === data.accounts.length) {
    throw new AppException('ACCOUNTS_FAILED', 'Аккаунт не найден.')
  }

  const activeId =
    data.activeId === accountId
      ? (accounts[0]?.id ?? null)
      : (data.activeId ?? accounts[0]?.id ?? null)
  const snapshot = toSnapshot(save({ ...data, accounts, activeId }))
  if (removed) deleteCachedSkin(removed.name)
  if (removed && isValidAccountId(removed.id)) {
    try {
      fs.rmSync(skinsDirectory(removed.id), { recursive: true, force: true })
    } catch (error) {
      logger.warn('Не удалось удалить папку скинов аккаунта', error)
    }
  }
  return snapshot
}

/** Создаёт или обновляет онлайн-аккаунт Ely.by по UUID профиля. */
export function addElyAccount(
  profile: { id: string; name: string },
  tokens: ElyTokens,
): { snapshot: AccountsSnapshot; account: AccountSummary } {
  const data = readFile()
  const uuid = normalizeUuid(profile.id)
  const encrypted = encryptElyTokens(tokens)
  const existing = data.accounts.find(
    (account) => account.type === 'ely' && normalizeUuid(account.uuid) === uuid,
  )

  let account: StoredAccount
  let accounts: StoredAccount[]
  if (existing) {
    account = { ...existing, name: profile.name, uuid, ely: encrypted }
    accounts = data.accounts.map((item) => (item.id === existing.id ? account : item))
  } else {
    account = {
      id: randomUUID(),
      type: 'ely',
      name: profile.name,
      uuid,
      createdAt: Date.now(),
      ely: encrypted,
    }
    accounts = [account, ...data.accounts]
  }

  const next = save({ ...data, accounts, activeId: account.id })
  return { snapshot: toSnapshot(next), account: toSummary(account) }
}

/** Отвязывает Ely-токен, оставляя аккаунт как обычный оффлайн-профиль. */
export function unlinkElyAccount(accountId: string): AccountsSnapshot {
  const data = readFile()
  const account = data.accounts.find((item) => item.id === accountId)
  if (!account) throw new AppException('ACCOUNTS_FAILED', 'Аккаунт не найден.')

  const updated: StoredAccount = { ...account, type: 'offline' }
  delete updated.ely
  return toSnapshot(
    save({
      ...data,
      accounts: data.accounts.map((item) => (item.id === account.id ? updated : item)),
    }),
  )
}

export function getElyTokens(accountId: string): ElyTokens | null {
  const account = readFile().accounts.find((item) => item.id === accountId)
  if (!account?.ely) return null

  try {
    const json = safeStorage.decryptString(Buffer.from(account.ely, 'base64'))
    const tokens = JSON.parse(json) as Partial<ElyTokens>
    if (typeof tokens.accessToken !== 'string' || typeof tokens.clientToken !== 'string') {
      return null
    }
    return { accessToken: tokens.accessToken, clientToken: tokens.clientToken }
  } catch (error) {
    logger.error('Не удалось расшифровать Ely-токены аккаунта', error)
    return null
  }
}

export function saveElyTokens(accountId: string, tokens: ElyTokens): AccountSummary {
  const data = readFile()
  const account = data.accounts.find((item) => item.id === accountId)
  if (!account || account.type !== 'ely') {
    throw new AppException('ACCOUNTS_FAILED', 'Онлайн-аккаунт Ely.by не найден.')
  }

  const updated: StoredAccount = { ...account, ely: encryptElyTokens(tokens) }
  save({
    ...data,
    accounts: data.accounts.map((item) => (item.id === account.id ? updated : item)),
  })
  return toSummary(updated)
}

export function getAccount(accountId: string): AccountSummary | null {
  const account = readFile().accounts.find((item) => item.id === accountId)
  return account ? toSummary(account) : null
}

export function getActiveAccount(): AccountSummary | null {
  const data = readFile()
  const account = data.accounts.find((item) => item.id === data.activeId)
  return account ? toSummary(account) : null
}

export function getAccountSkins(accountId: string): SkinsSnapshot {
  const data = readFile()
  const account = findAccount(accountId)
  return toSkinsSnapshot(account, data)
}

/**
 * scope = 'all' сохраняет один PNG в skins/shared и делает его доступным всем
 * аккаунтам. Это не создаёт копий файла на каждый профиль.
 */
export function addAccountSkins(
  accountId: string,
  paths: string[],
  scope: SkinImportScope = 'account',
): SkinsSnapshot {
  const data = readFile()
  const account = findAccount(accountId)
  if (paths.length === 0) {
    throw new AppException('VALIDATION_FAILED', 'Выберите хотя бы один PNG-файл.')
  }

  const shared = scope === 'all'
  const directory = shared ? sharedSkinsDirectory() : skinsDirectory(accountId)
  fs.mkdirSync(directory, { recursive: true })
  const added: StoredSkin[] = []

  for (const rawPath of paths) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) continue
    const source = path.resolve(rawPath.trim())
    if (path.extname(source).toLowerCase() !== '.png') continue

    try {
      const stat = fs.statSync(source)
      if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_SKIN_BYTES) continue
      const content = fs.readFileSync(source)
      if (!content.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) continue

      const id = randomUUID()
      const fileName = `${id}.png`
      fs.writeFileSync(path.join(directory, fileName), content)
      const baseName = path.basename(source, path.extname(source)).trim().slice(0, 40)
      added.push({
        id,
        name: baseName || `Skin ${allSkins(account, data).length + added.length + 1}`,
        fileName,
        createdAt: Date.now(),
        ...(shared ? { shared: true } : {}),
      })
    } catch (error) {
      logger.warn('Не удалось добавить скин', source, error)
    }
  }

  if (added.length === 0) {
    throw new AppException(
      'VALIDATION_FAILED',
      'Не удалось прочитать PNG. Максимальный размер скина — 4 МБ.',
    )
  }

  if (shared) {
    const next: AccountsFile = {
      ...data,
      sharedSkins: [...(data.sharedSkins ?? []), ...added],
      accounts: data.accounts.map((item) =>
        item.id === account.id
          ? { ...item, activeSkinId: added[0]?.id ?? item.activeSkinId }
          : item,
      ),
    }
    save(next)
    return toSkinsSnapshot(findAccount(accountId), next)
  }

  const skins = [...(account.skins ?? []), ...added]
  const updated: StoredAccount = {
    ...account,
    skins,
    activeSkinId: added[0]?.id ?? account.activeSkinId,
  }
  const next = save({
    ...data,
    accounts: data.accounts.map((item) => (item.id === account.id ? updated : item)),
  })
  return toSkinsSnapshot(updated, next)
}

export function renameAccountSkin(
  accountId: string,
  skinId: string,
  rawName: string,
): SkinsSnapshot {
  const name = rawName.trim()
  if (!SKIN_NAME.test(name)) {
    throw new AppException('VALIDATION_FAILED', 'Название скина должно быть от 1 до 40 символов.')
  }

  const data = readFile()
  const account = findAccount(accountId)
  const shared = (data.sharedSkins ?? []).some((skin) => skin.id === skinId)
  if (shared) {
    const next = save({
      ...data,
      sharedSkins: (data.sharedSkins ?? []).map((skin) =>
        skin.id === skinId ? { ...skin, name } : skin,
      ),
    })
    return toSkinsSnapshot(findAccount(accountId), next)
  }

  const skins = account.skins ?? []
  if (!skins.some((skin) => skin.id === skinId)) {
    throw new AppException('ACCOUNTS_FAILED', 'Скин не найден.')
  }

  const updated: StoredAccount = {
    ...account,
    skins: skins.map((skin) => (skin.id === skinId ? { ...skin, name } : skin)),
  }
  const next = save({
    ...data,
    accounts: data.accounts.map((item) => (item.id === account.id ? updated : item)),
  })
  return toSkinsSnapshot(updated, next)
}

export function applyAccountSkin(accountId: string, skinId: string): SkinsSnapshot {
  const data = readFile()
  const account = findAccount(accountId)
  if (!allSkins(account, data).some((skin) => skin.id === skinId)) {
    throw new AppException('ACCOUNTS_FAILED', 'Скин не найден.')
  }

  const updated: StoredAccount = { ...account, activeSkinId: skinId }
  const next = save({
    ...data,
    accounts: data.accounts.map((item) => (item.id === account.id ? updated : item)),
  })
  return toSkinsSnapshot(updated, next)
}

export function removeAccountSkin(accountId: string, skinId: string): SkinsSnapshot {
  const data = readFile()
  const account = findAccount(accountId)

  const sharedSkin = (data.sharedSkins ?? []).find((skin) => skin.id === skinId)
  if (sharedSkin) {
    const remaining = (data.sharedSkins ?? []).filter((skin) => skin.id !== skinId)
    const next = save({
      ...data,
      sharedSkins: remaining,
      accounts: data.accounts.map((item) => {
        if (item.activeSkinId !== skinId) return item
        const localFallback = (item.skins ?? [])[0]?.id
        return { ...item, activeSkinId: localFallback ?? remaining[0]?.id }
      }),
    })
    removeSkinFile(
      sharedSkinsDirectory(),
      sharedSkin.fileName,
      'Не удалось удалить общий файл скина',
    )
    return toSkinsSnapshot(findAccount(accountId), next)
  }

  const skins = account.skins ?? []
  const skin = skins.find((item) => item.id === skinId)
  if (!skin) throw new AppException('ACCOUNTS_FAILED', 'Скин не найден.')

  const remaining = skins.filter((item) => item.id !== skinId)
  const updated: StoredAccount = {
    ...account,
    skins: remaining,
    activeSkinId:
      account.activeSkinId === skinId
        ? (remaining[0]?.id ?? data.sharedSkins?.[0]?.id)
        : account.activeSkinId,
  }
  const next = save({
    ...data,
    accounts: data.accounts.map((item) => (item.id === account.id ? updated : item)),
  })

  removeSkinFile(skinsDirectory(accountId), skin.fileName, 'Не удалось удалить файл скина')

  return toSkinsSnapshot(updated, next)
}

function findAccount(accountId: string): StoredAccount {
  if (!isValidAccountId(accountId)) {
    throw new AppException('ACCOUNTS_FAILED', 'Аккаунт не найден.')
  }
  const account = readFile().accounts.find((item) => item.id === accountId)
  if (!account) throw new AppException('ACCOUNTS_FAILED', 'Аккаунт не найден.')
  return account
}

function skinsRoot(): string {
  return path.join(app.getPath('userData'), SKINS_DIRECTORY)
}

function skinsDirectory(accountId: string): string {
  if (!isValidAccountId(accountId)) {
    throw new AppException('ACCOUNTS_FAILED', 'Некорректный идентификатор аккаунта.')
  }
  const directory = safeChildPath(skinsRoot(), accountId)
  if (!directory) {
    throw new AppException('ACCOUNTS_FAILED', 'Некорректный идентификатор аккаунта.')
  }
  return directory
}

function sharedSkinsDirectory(): string {
  return path.join(skinsRoot(), SHARED_SKINS_DIRECTORY)
}

function removeSkinFile(directory: string, fileName: string, warning: string): void {
  const target = safeChildPath(directory, fileName)
  if (!target) return
  try {
    fs.rmSync(target, { force: true })
  } catch (error) {
    logger.warn(warning, error)
  }
}

/** Личные скины аккаунта + общие скины «для всех». */
function allSkins(account: StoredAccount, data: AccountsFile): StoredSkin[] {
  return [...(account.skins ?? []), ...(data.sharedSkins ?? [])]
}

function toSkinsSnapshot(account: StoredAccount, data: AccountsFile = readFile()): SkinsSnapshot {
  const skins = allSkins(account, data).map((skin): SkinSummary => {
    let dataUrl = ''
    try {
      const directory = skin.shared ? sharedSkinsDirectory() : skinsDirectory(account.id)
      const file = safeChildPath(directory, skin.fileName)
      if (file) dataUrl = `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`
    } catch {
      // Файл мог быть удалён вручную: карточка останется, превью будет пустым.
    }
    return {
      id: skin.id,
      name: skin.name,
      createdAt: skin.createdAt,
      dataUrl,
    }
  })

  const activeSkinId =
    account.activeSkinId && skins.some((skin) => skin.id === account.activeSkinId)
      ? account.activeSkinId
      : (skins[0]?.id ?? null)

  return { accountId: account.id, activeSkinId, skins }
}

function encryptElyTokens(tokens: ElyTokens): string {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new AppException(
      'ACCOUNTS_FAILED',
      'Windows не предоставил защищённое хранилище. Вход Ely.by временно недоступен.',
    )
  }
  return safeStorage.encryptString(JSON.stringify(tokens)).toString('base64')
}

function normalizeUuid(value: string): string {
  const clean = value.replace(/[^0-9a-f]/gi, '').toLowerCase()
  if (clean.length !== 32) return value.toLowerCase()
  return `${clean.slice(0, 8)}-${clean.slice(8, 12)}-${clean.slice(12, 16)}-${clean.slice(16, 20)}-${clean.slice(20)}`
}

export function offlineUuid(playerName: string): string {
  const hash = createHash('md5').update(`OfflinePlayer:${playerName}`, 'utf8').digest()
  hash[6] = ((hash[6] ?? 0) & 0x0f) | 0x30
  hash[8] = ((hash[8] ?? 0) & 0x3f) | 0x80
  const hex = hash.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
