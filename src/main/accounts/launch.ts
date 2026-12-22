import type { AccountSummary, LaunchAccount } from '@shared/types/account'
import { ensureElyAccountToken } from './elyAuth'
import { getAccount, getActiveAccount, offlineUuid } from './store'

/**
 * Главный процесс сам выбирает аккаунт: renderer больше не присылает ник,
 * поэтому подменить имя или UUID через IPC нельзя. accountId используется
 * только ярлыками, созданными самим лаунчером.
 */
export async function getLaunchAccount(accountId?: string): Promise<LaunchAccount> {
  const account = (accountId ? getAccount(accountId) : null) ?? getActiveAccount()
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
