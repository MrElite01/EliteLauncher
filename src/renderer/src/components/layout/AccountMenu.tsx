import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronDown, Crown, Users } from 'lucide-react'
import { useI18n } from '../../i18n'
import { describeError } from '../../lib/errors'
import { cn } from '../../lib/utils'
import { useAccountStore } from '../../store/account'
import { notify } from '../../store/notifications'
import { AccountSettingsModal } from '../instances/AccountSettingsModal'
import { SkinHead } from '../ui/SkinHead'

/** В меню профиля одновременно видно ровно 4 аккаунта, остальные — скроллом. */
const VISIBLE_ACCOUNTS_IN_MENU = 4
const ACCOUNT_ROW_HEIGHT = 30
const ACCOUNTS_LIST_MAX_HEIGHT = VISIBLE_ACCOUNTS_IN_MENU * ACCOUNT_ROW_HEIGHT

export function AccountMenu() {
  const { t } = useI18n()
  const accounts = useAccountStore((state) => state.accounts)
  const activeId = useAccountStore((state) => state.activeId)
  const current = useAccountStore((state) => state.current)
  const setActive = useAccountStore((state) => state.setActive)
  const [open, setOpen] = useState(false)
  const [accountsOpen, setAccountsOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const displayName = current?.name ?? 'Player'
  const displayType = current?.type ?? 'offline'

  const switchAccount = (accountId: string): void => {
    setOpen(false)
    if (accountId === activeId) return
    void setActive(accountId).catch((error: unknown) => {
      notify.error(t('common.error'), describeError(error, t))
    })
  }

  const openAccounts = (): void => {
    setOpen(false)
    setAccountsOpen(true)
  }

  return (
    <div ref={rootRef} className="no-drag relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="focus-ring flex h-7 items-center gap-2 rounded px-1.5 text-xs text-fg transition-colors hover:bg-fg/[0.07]"
        aria-haspopup="menu"
        aria-expanded={open}
        title={t('account.manage')}
      >
        <SkinHead account={current} size={22} />
        {current?.type === 'ely' && (
          <Crown size={11} className="shrink-0 text-warning" aria-hidden />
        )}
        <span className="whitespace-nowrap font-medium">{displayName}</span>
        <ChevronDown size={13} className="text-muted" />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full z-50 mt-1 w-64 rounded-md border border-border bg-elevated p-1 shadow-xl"
        >
          <div className="border-b border-border px-2.5 py-2">
            <p className="break-all text-xs font-medium text-fg">{displayName}</p>
            <p className="mt-0.5 text-[10px] text-muted">
              {displayType === 'ely' ? t('accounts.typeEly') : t('accounts.typeOffline')}
            </p>
          </div>

          <p className="px-2.5 pb-1 pt-2 text-[9px] font-semibold uppercase tracking-wide text-subtle">
            {accounts.length > 0 ? t('account.switch') : t('account.empty')}
          </p>
          {accounts.length > 0 && (
            <div
              className="max-h-[120px] overflow-y-auto overscroll-contain"
              style={{ maxHeight: ACCOUNTS_LIST_MAX_HEIGHT }}
            >
              {accounts.map((account) => {
                const active = account.id === activeId
                return (
                  <button
                    key={account.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    onClick={() => switchAccount(account.id)}
                    className={cn(
                      'focus-ring flex min-h-[30px] w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs transition-colors',
                      active ? 'bg-control/[0.08] text-fg' : 'text-fg hover:bg-fg/[0.07]',
                    )}
                  >
                    <SkinHead account={account} size={18} />
                    {account.type === 'ely' && (
                      <Crown size={10} className="shrink-0 text-warning" aria-hidden />
                    )}
                    <span className="min-w-0 flex-1 break-all leading-snug">{account.name}</span>
                    <span className="shrink-0 text-[9px] text-subtle">
                      {account.type === 'ely' ? t('accounts.typeEly') : t('accounts.typeOffline')}
                    </span>
                    {active && <Check size={12} className="shrink-0 text-accent-soft" />}
                  </button>
                )
              })}
            </div>
          )}

          <div className="my-1 h-px bg-border" />
          <MenuItem icon={<Users size={14} />} label={t('account.manage')} onClick={openAccounts} />
        </div>
      )}

      <AccountSettingsModal open={accountsOpen} onClose={() => setAccountsOpen(false)} />
    </div>
  )
}

function MenuItem({
  icon,
  label,
  onClick,
}: {
  icon: ReactNode
  label: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className="focus-ring flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-fg transition-colors hover:bg-fg/[0.07]"
    >
      <span className="text-muted">{icon}</span>
      {label}
    </button>
  )
}
