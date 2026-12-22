import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Search } from 'lucide-react'
import { cn } from '../../lib/utils'
import { TextInput, inputClass } from '../ui/TextInput'

export interface MultiSelectOption {
  value: string
  label: string
}

export function MultiSelect({
  label,
  options,
  selected,
  onChange,
  allLabel,
  doneLabel,
  searchPlaceholder,
  emptyLabel,
  searchable = false,
}: {
  label: string
  options: MultiSelectOption[]
  selected: Set<string>
  onChange: (next: Set<string>) => void
  allLabel: string
  doneLabel: string
  searchPlaceholder: string
  emptyLabel: string
  searchable?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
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

  useEffect(() => {
    if (!open) setQuery('')
  }, [open])

  const normalized = query.trim().toLowerCase()
  const filtered = normalized
    ? options.filter((option) => option.label.toLowerCase().includes(normalized))
    : options

  const selectedLabels = options
    .filter((option) => selected.has(option.value))
    .map((option) => option.label)
  const summary =
    selectedLabels.length === 0
      ? allLabel
      : selectedLabels.length <= 2
        ? selectedLabels.join(', ')
        : `${selectedLabels[0]} +${selectedLabels.length - 1}`

  const toggle = (value: string): void => {
    const next = new Set(selected)
    if (next.has(value)) next.delete(value)
    else next.add(value)
    onChange(next)
  }

  return (
    <div ref={rootRef} className="relative space-y-1">
      <span className="block text-[9px] font-semibold uppercase tracking-wide text-subtle">
        {label}
      </span>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          inputClass,
          'flex h-8 items-center justify-between gap-2 text-left text-[10px]',
        )}
      >
        <span className={cn('min-w-0 truncate', selected.size > 0 ? 'text-fg' : 'text-subtle')}>
          {summary}
        </span>
        <ChevronDown
          size={12}
          className={cn('shrink-0 text-subtle transition-transform', open && 'rotate-180')}
        />
      </button>

      {open && (
        <div className="absolute inset-x-0 top-full z-[260] mt-1 overflow-hidden rounded border border-border bg-elevated shadow-2xl">
          {searchable && (
            <div className="relative border-b border-border p-1.5">
              <Search
                size={11}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-subtle"
              />
              <TextInput
                autoFocus
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={searchPlaceholder}
                className="!h-7 !pl-7 text-[10px]"
              />
            </div>
          )}

          <div className="max-h-56 overflow-y-auto p-1">
            {filtered.length === 0 ? (
              <p className="px-2 py-2 text-[10px] text-subtle">{emptyLabel}</p>
            ) : (
              filtered.map((option) => {
                const checked = selected.has(option.value)
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    onClick={() => toggle(option.value)}
                    className={cn(
                      'focus-ring flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[10px] transition-colors hover:bg-fg/[0.06]',
                      checked ? 'text-fg' : 'text-muted',
                    )}
                  >
                    <span
                      className={cn(
                        'grid h-3.5 w-3.5 shrink-0 place-items-center rounded-[3px] border transition-colors',
                        checked ? 'border-control bg-control text-white' : 'border-border bg-bg/60',
                      )}
                    >
                      {checked && <Check size={9} strokeWidth={3} />}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  </button>
                )
              })
            )}
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-border p-1.5">
            <button
              type="button"
              onClick={() => onChange(new Set())}
              className="focus-ring rounded px-1.5 py-1 text-[10px] text-muted transition-colors hover:bg-fg/[0.06] hover:text-fg"
            >
              {allLabel}
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="focus-ring rounded bg-control/15 px-2 py-1 text-[10px] font-medium text-fg transition-colors hover:bg-control/25"
            >
              {doneLabel}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
