import { useEffect, useState, type FormEvent } from 'react'
import { Crown, Loader2, LogIn, UserPlus } from 'lucide-react'
import type { AccountSummary } from '@shared/types/account'
import { useI18n } from '../../i18n'
import { describeError } from '../../lib/errors'
import { ipc } from '../../lib/ipc'
import { useAccountStore } from '../../store/account'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'
import { TextInput } from '../ui/TextInput'

type Step = 'choice' | 'login'

/** Добавление онлайн-аккаунта Ely.by: регистрация на сайте или вход по логину. */
export function ElyAccountModal({
  open,
  onClose,
  onAdded,
}: {
  open: boolean
  onClose: () => void
  onAdded: (account: AccountSummary) => void
}) {
  const { t } = useI18n()
  const addEly = useAccountStore((state) => state.addEly)
  const [step, setStep] = useState<Step>('choice')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [otp, setOtp] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setStep('choice')
    setUsername('')
    setPassword('')
    setOtp('')
    setBusy(false)
    setError(null)
  }, [open])

  if (!open) return null

  const register = (): void => {
    void ipc.app.openExternal('https://account.ely.by/register').catch((cause: unknown) => {
      setError(describeError(cause, t))
    })
  }

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!username.trim() || !password) {
      setError(t('accounts.elyLoginDesc'))
      return
    }

    setBusy(true)
    setError(null)
    try {
      const snapshot = await addEly({
        username: username.trim(),
        password,
        ...(otp.trim() ? { otp: otp.trim() } : {}),
      })
      const account = snapshot.accounts.find((item) => item.id === snapshot.activeId)
      if (!account) throw new Error(t('accounts.loadError'))
      onAdded(account)
    } catch (cause) {
      setError(describeError(cause, t))
    } finally {
      setBusy(false)
    }
  }

  const footer =
    step === 'choice' ? (
      <Button variant="ghost" onClick={onClose}>
        {t('common.close')}
      </Button>
    ) : (
      <>
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          {t('common.cancel')}
        </Button>
        <Button variant="primary" type="submit" form="ely-account-form" disabled={busy}>
          {busy ? <Loader2 size={13} className="animate-spin" /> : <LogIn size={13} />}
          {busy ? t('accounts.elyLoggingIn') : t('accounts.elySubmit')}
        </Button>
      </>
    )

  return (
    <Modal
      open
      title={t('accounts.elyAddTitle')}
      description={t('accounts.elyOnlineDesc')}
      onClose={onClose}
      width="max-w-md"
      footer={footer}
    >
      <div className="space-y-3">
        {step === 'choice' ? (
          <div className="grid gap-2">
            <Button variant="secondary" onClick={register}>
              <UserPlus size={13} />
              {t('accounts.elyRegister')}
            </Button>
            <Button variant="primary" onClick={() => setStep('login')}>
              <LogIn size={13} />
              {t('accounts.elySubmit')}
            </Button>
            <p className="rounded border border-border bg-bg/40 px-3 py-2 text-[10px] leading-relaxed text-subtle">
              {t('accounts.elyAddNote')}
            </p>
          </div>
        ) : (
          <>
            <p className="flex items-center gap-1.5 rounded border border-control/30 bg-control/[0.05] px-3 py-2 text-[11px] text-accent-soft">
              <Crown size={13} />
              {t('accounts.elyLoginDesc')}
            </p>
            <form
              id="ely-account-form"
              onSubmit={(event) => void submit(event)}
              className="space-y-2"
            >
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-muted">
                  {t('accounts.elyUsername')}
                </span>
                <TextInput
                  autoFocus
                  value={username}
                  autoComplete="username"
                  spellCheck={false}
                  onChange={(event) => {
                    setUsername(event.target.value)
                    setError(null)
                  }}
                  placeholder={t('accounts.elyUsernamePlaceholder')}
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-muted">
                  {t('accounts.elyPassword')}
                </span>
                <TextInput
                  type="password"
                  value={password}
                  autoComplete="current-password"
                  onChange={(event) => {
                    setPassword(event.target.value)
                    setError(null)
                  }}
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-muted">{t('accounts.elyOtp')}</span>
                <TextInput
                  value={otp}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  onChange={(event) => setOtp(event.target.value)}
                  placeholder="000000"
                />
                <span className="block text-[9px] text-subtle">{t('accounts.elyOtpHint')}</span>
              </label>
            </form>
            <p className="rounded border border-border bg-bg/40 px-2.5 py-2 text-[10px] leading-relaxed text-subtle">
              {t('accounts.elyNote')}
            </p>
          </>
        )}

        {error && (
          <p className="rounded border border-danger/30 bg-danger/10 px-2.5 py-2 text-[11px] text-danger">
            {error}
          </p>
        )}
      </div>
    </Modal>
  )
}
