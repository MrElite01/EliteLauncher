import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { cn } from '../../lib/utils'

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'outline' | 'danger'
type ButtonSize = 'sm' | 'md' | 'lg' | 'icon'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  children?: ReactNode
}

const variants: Record<ButtonVariant, string> = {
  primary:
    'border border-accent-border bg-accent text-accent-fg hover:bg-accent/90 disabled:bg-accent/50',
  secondary: 'border border-border bg-card text-fg hover:border-muted/60 hover:bg-elevated',
  ghost: 'text-muted hover:bg-fg/[0.06] hover:text-fg',
  outline:
    'border border-border bg-transparent text-fg hover:border-control/60 hover:text-accent-soft',
  danger: 'border border-danger/40 bg-danger/10 text-danger hover:bg-danger/20',
}

const sizes: Record<ButtonSize, string> = {
  sm: 'h-7 gap-1.5 rounded px-2.5 text-[11px]',
  md: 'h-8 gap-1.5 rounded px-3 text-xs',
  lg: 'h-9 gap-2 rounded px-4 text-[13px]',
  icon: 'h-8 w-8 rounded p-0',
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'secondary', size = 'md', type = 'button', children, ...props }, ref) => (
    <button
      ref={ref}
      type={type}
      className={cn(
        'focus-ring inline-flex select-none items-center justify-center font-medium transition-colors duration-100 disabled:pointer-events-none disabled:opacity-45',
        variants[variant],
        sizes[size],
        className,
      )}
      {...props}
    >
      {children}
    </button>
  ),
)

Button.displayName = 'Button'

export function IconButton({
  className,
  label,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn(
        'focus-ring inline-flex h-8 w-8 items-center justify-center rounded text-muted transition-colors hover:bg-fg/[0.07] hover:text-fg disabled:pointer-events-none disabled:opacity-45',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  )
}
