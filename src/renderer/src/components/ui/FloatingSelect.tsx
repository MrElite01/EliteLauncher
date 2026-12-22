import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'
import { cn } from '../../lib/utils'
import { inputClass } from './TextInput'

export interface FloatingSelectOption {
  value: string
  label: string
}

interface PanelPosition {
  left: number
  width: number
  top?: number
  bottom?: number
  maxHeight: number
}

const MAX_PANEL_HEIGHT = 200

/**
 * Select с порталом: не обрезается модалкой, открывается вверх,
 * если внизу недостаточно места, и ограничен высотой 200px со скроллом.
 */
export function FloatingSelect({
  value,
  options,
  onChange,
  placeholder,
  disabled = false,
  ariaLabel,
  className,
}: {
  value: string
  options: FloatingSelectOption[]
  onChange: (value: string) => void
  placeholder: string
  disabled?: boolean
  ariaLabel?: string
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<PanelPosition | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  const selected = options.find((option) => option.value === value)

  const updatePosition = (): void => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const desiredHeight = Math.min(MAX_PANEL_HEIGHT, Math.max(80, options.length * 30))
    const spaceBelow = window.innerHeight - rect.bottom - 8
    const spaceAbove = rect.top - 8
    const openUp = spaceBelow < desiredHeight && spaceAbove > spaceBelow
    const space = openUp ? spaceAbove : spaceBelow
    const maxHeight = Math.max(80, Math.min(MAX_PANEL_HEIGHT, space))

    setPosition({
      left: rect.left,
      width: Math.max(rect.width, 180),
      maxHeight,
      ...(openUp ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
    })
  }

  useLayoutEffect(() => {
    if (open) updatePosition()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, options.length])

  useEffect(() => {
    if (!open) return
    const index = options.findIndex((option) => option.value === value)
    setActiveIndex(index >= 0 ? index : 0)

    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    const onScroll = (event: Event): void => {
      const target = event.target as Node | null
      if (panelRef.current?.contains(target)) return
      setOpen(false)
    }
    const close = (): void => setOpen(false)

    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open, options, value])

  useEffect(() => {
    if (!open) return
    const panel = panelRef.current
    const option = panel?.querySelector<HTMLElement>(`[data-option-index="${activeIndex}"]`)
    option?.scrollIntoView({ block: 'nearest' })
  }, [open, activeIndex])

  const select = (next: string): void => {
    onChange(next)
    setOpen(false)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (disabled) return
    if (!open) {
      if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
        event.preventDefault()
        setOpen(true)
      }
      return
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex((index) => Math.min(options.length - 1, index + 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((index) => Math.max(0, index - 1))
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      const option = options[activeIndex]
      if (option) select(option.value)
    }
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={handleKeyDown}
        className={cn(
          inputClass,
          'flex items-center justify-between gap-2 text-left disabled:cursor-not-allowed disabled:opacity-50',
          className,
        )}
      >
        <span className={cn('min-w-0 truncate', selected ? 'text-fg' : 'text-subtle')}>
          {selected?.label ?? placeholder}
        </span>
        <ChevronDown
          size={13}
          className={cn('shrink-0 text-subtle transition-transform', open && 'rotate-180')}
        />
      </button>

      {open &&
        position &&
        createPortal(
          <div
            ref={panelRef}
            role="listbox"
            aria-label={ariaLabel}
            style={{
              position: 'fixed',
              left: position.left,
              width: position.width,
              maxHeight: position.maxHeight,
              top: position.top,
              bottom: position.bottom,
            }}
            className="z-[400] overflow-y-auto rounded border border-border bg-elevated p-1 shadow-2xl"
          >
            {options.length === 0 ? (
              <p className="px-2 py-2 text-[10px] text-subtle">{placeholder}</p>
            ) : (
              options.map((option, index) => {
                const isSelected = option.value === value
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    data-option-index={index}
                    onClick={() => select(option.value)}
                    onMouseEnter={() => setActiveIndex(index)}
                    className={cn(
                      'focus-ring flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[11px] transition-colors',
                      index === activeIndex ? 'bg-fg/[0.07] text-fg' : 'text-muted',
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">{option.label}</span>
                    {isSelected && <Check size={12} className="shrink-0 text-accent-soft" />}
                  </button>
                )
              })
            )}
          </div>,
          document.body,
        )}
    </>
  )
}
