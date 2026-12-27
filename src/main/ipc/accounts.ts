import { IPC } from '@shared/constants'
import {
  addAccountSkins,
  addOfflineAccount,
  applyAccountSkin,
  getAccountSkins,
  getAccountsSnapshot,
  removeAccount,
  removeAccountSkin,
  renameAccountSkin,
  reorderAccounts,
  setAccountElySkin,
  setActiveAccount,
  unlinkElyAccount,
} from '../accounts/store'
import { loginElyAccount } from '../accounts/elyAuth'
import { fetchElySkinPreview } from '../accounts/skinPreview'
import { AppException, registerHandler } from '../utils/ipc'

export function registerAccountsHandlers(): void {
  registerHandler(IPC.accounts.list, () => getAccountsSnapshot(), 'ACCOUNTS_FAILED')

  registerHandler(
    IPC.accounts.addOffline,
    (_event, ...args) => {
      const raw = args[1]
      let useElySkin: boolean | undefined
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const options = raw as { useElySkin?: unknown; withElySkin?: unknown }
        if (typeof options.useElySkin === 'boolean') useElySkin = options.useElySkin
        else if (typeof options.withElySkin === 'boolean') useElySkin = options.withElySkin
      }
      return addOfflineAccount(
        stringArg(args[0], 'ник'),
        useElySkin === undefined ? {} : { useElySkin },
      )
    },
    'ACCOUNTS_FAILED',
  )

  registerHandler(
    IPC.accounts.addEly,
    async (_event, ...args) => {
      const raw = args[0]
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new AppException('VALIDATION_FAILED', 'Некорректные данные входа Ely.by.')
      }
      const input = raw as Record<string, unknown>
      return loginElyAccount(
        stringArg(input.username, 'логин Ely.by'),
        passwordArg(input.password, 'пароль Ely.by'),
        typeof input.otp === 'string' && input.otp.trim() ? input.otp.trim() : undefined,
      )
    },
    'ACCOUNTS_FAILED',
  )

  registerHandler(
    IPC.accounts.unlinkEly,
    (_event, ...args) => unlinkElyAccount(stringArg(args[0], 'идентификатор аккаунта')),
    'ACCOUNTS_FAILED',
  )

  registerHandler(
    IPC.accounts.reorder,
    (_event, ...args) => reorderAccounts(args[0]),
    'ACCOUNTS_FAILED',
  )

  registerHandler(
    IPC.accounts.skinPreview,
    (_event, ...args) => fetchElySkinPreview(stringArg(args[0], 'ник'), args[1] === true),
    'ACCOUNTS_FAILED',
  )

  registerHandler(
    IPC.accounts.setActive,
    (_event, ...args) => setActiveAccount(stringArg(args[0], 'идентификатор аккаунта')),
    'ACCOUNTS_FAILED',
  )

  registerHandler(
    IPC.accounts.setElySkin,
    (_event, ...args) =>
      setAccountElySkin(stringArg(args[0], 'идентификатор аккаунта'), args[1] === true),
    'ACCOUNTS_FAILED',
  )

  registerHandler(
    IPC.accounts.remove,
    (_event, ...args) => removeAccount(stringArg(args[0], 'идентификатор аккаунта')),
    'ACCOUNTS_FAILED',
  )

  registerHandler(
    IPC.accounts.skins,
    (_event, ...args) => getAccountSkins(stringArg(args[0], 'идентификатор аккаунта')),
    'ACCOUNTS_FAILED',
  )

  registerHandler(
    IPC.accounts.addSkins,
    (_event, ...args) => {
      const accountId = stringArg(args[0], 'идентификатор аккаунта')
      const paths = Array.isArray(args[1])
        ? args[1].filter((path): path is string => typeof path === 'string')
        : []
      const scope = args[2] === 'all' ? 'all' : 'account'
      return addAccountSkins(accountId, paths, scope)
    },
    'ACCOUNTS_FAILED',
  )

  registerHandler(
    IPC.accounts.renameSkin,
    (_event, ...args) =>
      renameAccountSkin(
        stringArg(args[0], 'идентификатор аккаунта'),
        stringArg(args[1], 'идентификатор скина'),
        stringArg(args[2], 'название скина'),
      ),
    'ACCOUNTS_FAILED',
  )

  registerHandler(
    IPC.accounts.applySkin,
    (_event, ...args) =>
      applyAccountSkin(
        stringArg(args[0], 'идентификатор аккаунта'),
        stringArg(args[1], 'идентификатор скина'),
      ),
    'ACCOUNTS_FAILED',
  )

  registerHandler(
    IPC.accounts.removeSkin,
    (_event, ...args) =>
      removeAccountSkin(
        stringArg(args[0], 'идентификатор аккаунта'),
        stringArg(args[1], 'идентификатор скина'),
      ),
    'ACCOUNTS_FAILED',
  )
}

function stringArg(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppException('VALIDATION_FAILED', `Некорректный ${label}.`)
  }
  return value.trim()
}

/** Пароль не обрезаем: пробелы по краям могут быть его частью. */
function passwordArg(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AppException('VALIDATION_FAILED', `Некорректный ${label}.`)
  }
  return value
}
