import { cn } from '../../lib/utils'

/**
 * Стандартный Switch: дорожка 36×20, кружок 16×16.
 * Кружок всегда внутри дорожки: 2px padding + 1px border.
 */
export function Switch({
  checked,
  onCheckedChange,
  disabled = false,
  label,
}: {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  disabled?: boolean
  label?: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        'focus-ring relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border p-[1px] transition-colors duration-200',
        checked ? 'border-control bg-control' : 'border-border bg-fg/10 hover:bg-fg/[0.14]',
        disabled && 'pointer-events-none opacity-50',
      )}
    >
      <span
        className={cn(
          'h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-200 ease-out',
          checked ? 'translate-x-4' : 'translate-x-0',
        )}
      />
    </button>
  )
}
