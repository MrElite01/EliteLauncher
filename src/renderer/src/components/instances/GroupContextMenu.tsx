import { useEffect, useRef, type ReactNode } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import { useI18n } from '../../i18n'
import { cn } from '../../lib/utils'

export interface GroupMenuState {
  key: string
  name: string
  ungrouped: boolean
  x: number
  y: number
}

export function GroupContextMenu({
  state,
  onClose,
  onRename,
  onDelete,
}: {
  state: GroupMenuState | null
  onClose: () => void
  onRename: (state: GroupMenuState) => void
  onDelete: (state: GroupMenuState) => void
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

  const width = 196
  const height = state.ungrouped ? 46 : 74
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
        icon={<Pencil size={13} />}
        label={t('groups.rename')}
        onClick={() => {
          onRename(state)
          onClose()
        }}
      />
      {!state.ungrouped && (
        <MenuItem
          icon={<Trash2 size={13} />}
          label={t('groups.delete')}
          danger
          onClick={() => {
            onDelete(state)
            onClose()
          }}
        />
      )}
    </div>
  )
}

function MenuItem({
  icon,
  label,
  onClick,
  danger = false,
}: {
  icon: ReactNode
  label: string
  onClick: () => void
  danger?: boolean
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={cn(
        'focus-ring flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[11px] transition-colors',
        danger ? 'text-danger hover:bg-danger/10' : 'text-fg hover:bg-fg/[0.07]',
      )}
    >
      <span className="grid w-4 shrink-0 place-items-center text-muted">{icon}</span>
      {label}
    </button>
  )
}
