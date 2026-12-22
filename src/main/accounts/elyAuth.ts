import type { AccountsSnapshot } from '@shared/types/account'
import { AppException } from '../utils/ipc'
import { logger } from '../utils/logger'
import { addElyAccount, getAccount, getElyTokens, saveElyTokens, type ElyTokens } from './store'

const AUTH_SERVER = 'https://authserver.ely.by'

interface AuthResponse {
  accessToken?: unknown
  clientToken?: unknown
  selectedProfile?: { id?: unknown; name?: unknown }
  errorMessage?: unknown
}

/**
 * Вход в Ely.by через официальный authserver. Возвращает снапшот с новым
 * онлайн-аккаунтом (ник и UUID берутся из профиля Ely.by).
 */
export async function loginElyAccount(
  rawUsername: string,
  password: string,
  otp?: string,
): Promise<AccountsSnapshot> {
  const username = rawUsername.trim()
  if (!username || !password) {
    throw new AppException('ACCOUNTS_FAILED', 'Введите ник или e-mail и пароль Ely.by.')
  }

  const response = await fetch(`${AUTH_SERVER}/auth/authenticate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      username,
      password: otp?.trim() ? `${password}:${otp.trim()}` : password,
      requestUser: true,
    }),
    signal: AbortSignal.timeout(20_000),
  })

  const data = (await response.json().catch(() => ({}))) as AuthResponse
  if (!response.ok) {
    const message =
      typeof data.errorMessage === 'string'
        ? data.errorMessage
        : 'Ely.by отклонил вход. Проверьте логин и пароль.'
    if (/two factor/i.test(message) && !otp?.trim()) {
      throw new AppException(
        'ACCOUNTS_FAILED',
        'Аккаунт защищён двухфакторной аутентификацией. Введите код 2FA.',
      )
    }
    throw new AppException('ACCOUNTS_FAILED', message)
  }

  const accessToken = typeof data.accessToken === 'string' ? data.accessToken : ''
  const clientToken = typeof data.clientToken === 'string' ? data.clientToken : ''
  const profile = data.selectedProfile
  const profileId = typeof profile?.id === 'string' ? profile.id : ''
  const profileName = typeof profile?.name === 'string' ? profile.name : ''
  if (!accessToken || !clientToken || !profileId || !profileName) {
    throw new AppException('ACCOUNTS_FAILED', 'Ely.by не вернул профиль Minecraft.')
  }

  const result = addElyAccount({ id: profileId, name: profileName }, { accessToken, clientToken })
  logger.info('Добавлен онлайн-аккаунт Ely.by', { name: profileName })
  return result.snapshot
}

/**
 * Проверяет и при необходимости обновляет токен Ely.by перед запуском игры.
 * При неудаче выбрасывает понятную ошибку, чтобы не запускать игру с битым токеном.
 */
export async function ensureElyAccountToken(accountId: string): Promise<ElyTokens> {
  const account = getAccount(accountId)
  if (!account || account.type !== 'ely') {
    throw new AppException('ACCOUNTS_FAILED', 'Онлайн-аккаунт Ely.by не найден.')
  }

  const tokens = getElyTokens(accountId)
  if (!tokens) {
    throw new AppException('ACCOUNTS_FAILED', 'Сессия Ely.by не найдена. Войдите в аккаунт заново.')
  }

  const validation = await validate(tokens.accessToken)
  if (validation === true) return tokens
  if (validation === null) {
    // Сеть недоступна — не блокируем запуск, пробуем с текущим токеном.
    return tokens
  }

  const refreshed = await refresh(accountId, tokens)
  if (!refreshed) {
    throw new AppException('ACCOUNTS_FAILED', 'Сессия Ely.by истекла. Войдите в аккаунт заново.')
  }
  return refreshed
}

async function validate(accessToken: string): Promise<boolean | null> {
  try {
    const response = await fetch(`${AUTH_SERVER}/auth/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken }),
      signal: AbortSignal.timeout(8_000),
    })
    if (response.ok) return true
    if (response.status === 400 || response.status === 401 || response.status === 403) {
      return false
    }
    return null
  } catch {
    return null
  }
}

async function refresh(accountId: string, tokens: ElyTokens): Promise<ElyTokens | null> {
  try {
    const response = await fetch(`${AUTH_SERVER}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        accessToken: tokens.accessToken,
        clientToken: tokens.clientToken,
        requestUser: true,
      }),
      signal: AbortSignal.timeout(12_000),
    })
    if (!response.ok) return null
    const data = (await response.json().catch(() => ({}))) as AuthResponse
    const accessToken = typeof data.accessToken === 'string' ? data.accessToken : ''
    const clientToken = typeof data.clientToken === 'string' ? data.clientToken : ''
    if (!accessToken || !clientToken) return null
    const next = { accessToken, clientToken }
    saveElyTokens(accountId, next)
    return next
  } catch (error) {
    logger.warn('Не удалось обновить Ely-токен', error)
    return null
  }
}
