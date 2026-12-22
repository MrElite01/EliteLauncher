import type { ReactNode } from 'react'
import { cn } from '../../lib/utils'

export interface SegmentOption<T extends string> {
  value: T
  label: string
  icon?: ReactNode
  disabled?: boolean
  title?: string
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  className,
  ariaLabel,
}: {
  value: T
  options: SegmentOption<T>[]
  onChange: (value: T) => void
  className?: string
  ariaLabel?: string
}) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={cn(
        'inline-flex items-center gap-0.5 rounded border border-border bg-bg/40 p-0.5',
        className,
      )}
    >
      {options.map((option) => {
        const active = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-disabled={option.disabled}
            disabled={option.disabled}
            title={option.title}
            onClick={() => onChange(option.value)}
            className={cn(
              'focus-ring inline-flex h-7 items-center gap-1.5 rounded border border-transparent px-2.5 text-[11px] font-medium transition-colors',
              active
                ? 'border-accent-border bg-accent text-accent-fg'
                : 'text-muted hover:bg-fg/[0.06] hover:text-fg',
              option.disabled &&
                'cursor-not-allowed border-transparent bg-transparent text-subtle opacity-50 hover:bg-transparent hover:text-subtle',
            )}
          >
            {option.icon}
            {option.label}
          </button>
        )
      })}
    </div>
  )
}
