import { useEffect, useRef, useState, type ReactNode } from 'react'
import { cn } from '../../lib/utils'

export interface DropdownItem {
  id: string
  label: string
  icon?: ReactNode
  checked?: boolean
  danger?: boolean
  separatorBefore?: boolean
  onSelect: () => void
}

export function DropdownMenu({
  trigger,
  items,
  className,
  width = 'w-48',
  ariaLabel,
}: {
  trigger: ReactNode
  items: DropdownItem[]
  className?: string
  width?: string
  ariaLabel?: string
}) {
  const [open, setOpen] = useState(false)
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

  return (
    <div ref={rootRef} className={cn('relative', className)}>
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="focus-ring flex h-8 items-center gap-1.5 rounded border border-border bg-card px-2.5 text-[11px] text-fg hover:bg-elevated"
      >
        {trigger}
      </button>

      {open && (
        <div
          role="menu"
          className={cn(
            'absolute right-0 top-full z-50 mt-1 rounded-md border border-border bg-elevated p-1 shadow-xl',
            width,
          )}
        >
          {items.map((item) => (
            <div key={item.id}>
              {item.separatorBefore && <div className="my-1 h-px bg-border" />}
              <button
                type="button"
                role="menuitemradio"
                aria-checked={item.checked}
                onClick={() => {
                  item.onSelect()
                  setOpen(false)
                }}
                className={cn(
                  'focus-ring flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[11px] transition-colors',
                  item.danger ? 'text-danger hover:bg-danger/10' : 'text-fg hover:bg-fg/[0.07]',
                )}
              >
                <span className="grid w-4 shrink-0 place-items-center text-muted">
                  {item.checked ? '✓' : item.icon}
                </span>
                {item.label}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
