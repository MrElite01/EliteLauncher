import { useEffect, useState, type ReactNode } from 'react'
import { Copy, Minus, Square, X } from 'lucide-react'
import { useI18n } from '../../i18n'
import { ipc } from '../../lib/ipc'

export function WindowControls() {
  const { t } = useI18n()
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    let active = true
    ipc.window
      .isMaximized()
      .then((value) => {
        if (active) setMaximized(value)
      })
      .catch(() => undefined)

    const unsubscribe = ipc.window.onMaximizedChange((value) => setMaximized(value))
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  const toggleMaximize = (): void => {
    void ipc.window
      .toggleMaximize()
      .then(setMaximized)
      .catch(() => undefined)
  }

  return (
    <div className="flex h-full items-center">
      <WindowButton
        label={t('toolbar.minimize')}
        onClick={() => void ipc.window.minimize().catch(() => undefined)}
      >
        <Minus size={14} />
      </WindowButton>
      <WindowButton
        label={maximized ? t('toolbar.restore') : t('toolbar.maximize')}
        onClick={toggleMaximize}
      >
        {maximized ? <Copy size={12} /> : <Square size={11} />}
      </WindowButton>
      <WindowButton
        label={t('toolbar.close')}
        danger
        onClick={() => void ipc.window.close().catch(() => undefined)}
      >
        <X size={15} />
      </WindowButton>
    </div>
  )
}

function WindowButton({
  label,
  onClick,
  danger = false,
  children,
}: {
  label: string
  onClick: () => void
  danger?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={
        danger
          ? 'no-drag grid h-full w-[46px] place-items-center text-muted transition-colors hover:bg-[#e81123] hover:text-white'
          : 'no-drag grid h-full w-[46px] place-items-center text-muted transition-colors hover:bg-fg/[0.08] hover:text-fg'
      }
    >
      {children}
    </button>
  )
}
