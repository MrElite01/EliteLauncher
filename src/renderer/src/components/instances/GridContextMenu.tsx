import { useEffect, useRef, type ReactNode } from 'react'
import { FolderPlus, Plus, RefreshCw } from 'lucide-react'
import { useI18n } from '../../i18n'
import { cn } from '../../lib/utils'

export interface GridMenuState {
  x: number
  y: number
}

export function GridContextMenu({
  state,
  refreshing,
  onClose,
  onCreate,
  onCreateGroup,
  onRefresh,
}: {
  state: GridMenuState | null
  refreshing: boolean
  onClose: () => void
  onCreate: () => void
  onCreateGroup: () => void
  onRefresh: () => void
}) {
  const { t } = useI18n()
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!state) return

    const onPointerDown = (event: PointerEvent): void => {
      if (!menuRef.current?.contains(event.target as Node)) onClose()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }

    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', onClose, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', onClose, true)
    }
  }, [state, onClose])

  if (!state) return null

  const width = 190
  const height = 94
  const left = Math.min(state.x, window.innerWidth - width - 8)
  const top = Math.min(state.y, window.innerHeight - height - 8)

  return (
    <div
      ref={menuRef}
      role="menu"
      style={{ left, top, width }}
      className="fixed z-[240] rounded border border-border bg-elevated p-1 shadow-2xl"
    >
      <MenuItem
        icon={<Plus size={13} />}
        label={t('instances.create')}
        onClick={() => {
          onCreate()
          onClose()
        }}
      />
      <MenuItem
        icon={<FolderPlus size={13} />}
        label={t('groups.create')}
        onClick={() => {
          onCreateGroup()
          onClose()
        }}
      />
      <div className="my-1 h-px bg-border" />
      <MenuItem
        icon={<RefreshCw size={13} className={refreshing ? 'animate-spin' : undefined} />}
        label={t('toolbar.refresh')}
        disabled={refreshing}
        onClick={() => {
          onRefresh()
          onClose()
        }}
      />
    </div>
  )
}

function MenuItem({
  icon,
  label,
  onClick,
  disabled = false,
}: {
  icon: ReactNode
  label: string
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'focus-ring flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[11px] text-fg transition-colors hover:bg-fg/[0.07] disabled:pointer-events-none disabled:opacity-50',
      )}
    >
      <span className="grid w-4 shrink-0 place-items-center text-muted">{icon}</span>
      {label}
    </button>
  )
}
