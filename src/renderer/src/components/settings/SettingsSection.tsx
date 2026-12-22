import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '../../lib/utils'
import { Card } from '../ui/Card'

export function SettingsSection({
  icon: Icon,
  title,
  description,
  children,
  footer,
  center = false,
}: {
  icon: LucideIcon
  title: string
  description?: string
  children: ReactNode
  footer?: ReactNode
  /** Центрировать заголовок и описание (например, для удаления лаунчера). */
  center?: boolean
}) {
  return (
    <Card className="overflow-hidden">
      <div
        className={cn(
          'flex items-start gap-2.5 border-b border-border bg-surface/50 px-3.5 py-2.5',
          center && 'flex-col items-center justify-center text-center',
        )}
      >
        <div className="grid h-7 w-7 shrink-0 place-items-center rounded bg-accent/10 text-accent-soft">
          <Icon size={14} />
        </div>
        <div className={cn('min-w-0', center && 'text-center')}>
          <h2 className="text-xs font-semibold text-fg">{title}</h2>
          {description && (
            <p className="mt-0.5 text-[11px] leading-relaxed text-muted">{description}</p>
          )}
        </div>
      </div>
      <div className="divide-y divide-border/70">{children}</div>
      {footer && (
        <div className="border-t border-border px-3.5 py-2 text-[10px] text-subtle">{footer}</div>
      )}
    </Card>
  )
}

export function SettingRow({
  title,
  description,
  control,
  children,
  className,
}: {
  title: string
  description?: string
  control?: ReactNode
  children?: ReactNode
  className?: string
}) {
  return (
    <div
      className={cn('flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5', className)}
    >
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium text-fg">{title}</p>
        {description && (
          <p className="mt-0.5 max-w-xl text-[11px] leading-relaxed text-muted">{description}</p>
        )}
      </div>
      <div className="shrink-0">{control ?? children}</div>
    </div>
  )
}
