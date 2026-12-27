import type { AccountSummary, LaunchAccount } from '@shared/types/account'
import { AppException } from '../utils/ipc'
import { ensureElyAccountToken } from './elyAuth'
import { getAccount, getActiveAccount, offlineUuid } from './store'

/**
 * Главный процесс сам выбирает аккаунт: renderer больше не присылает ник,
 * поэтому подменить имя или UUID через IPC нельзя. accountId используется
 * только ярлыками, созданными самим лаунчером.
 */
export async function getLaunchAccount(accountId?: string): Promise<LaunchAccount> {
  let account: AccountSummary | null
  if (accountId !== undefined) {
    // Явно переданный (например, из ярлыка) аккаунт не подменяем активным:
    // если он не найден или id некорректен — сообщаем об ошибке.
    const normalizedId = typeof accountId === 'string' ? accountId.trim() : ''
    account = normalizedId ? getAccount(normalizedId) : null
    if (!account) {
      throw new AppException(
        'ACCOUNTS_FAILED',
        'Аккаунт, указанный для запуска, не найден. Выберите аккаунт в лаунчере или пересоздайте ярлык.',
      )
    }
  } else {
    account = getActiveAccount()
  }

  if (!account) {
    const name = 'Player'
    return {
      name,
      uuid: offlineUuid(name),
      accessToken: '0',
      userType: 'legacy',
      useElySkin: true,
    }
  }

  if (account.type === 'ely') {
    const tokens = await ensureElyAccountToken(account.id)
    return {
      name: account.name,
      uuid: account.uuid ?? offlineUuid(account.name),
      accessToken: tokens.accessToken,
      userType: 'legacy',
      // Для онлайн-аккаунта Ely.by скин включён по умолчанию.
      useElySkin: account.useElySkin !== false,
    }
  }

  return offlineAccount(account)
}

function offlineAccount(account: AccountSummary): LaunchAccount {
  return {
    name: account.name,
    uuid: account.uuid ?? offlineUuid(account.name),
    accessToken: '0',
    userType: 'legacy',
    // Для оффлайн-аккаунта поиск скина по умолчанию выключен.
    useElySkin: account.useElySkin === true,
  }
}
