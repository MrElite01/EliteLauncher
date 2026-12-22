import { cn } from '../../lib/utils'

export function ProgressBar({
  value,
  className,
  barClassName,
}: {
  value: number
  className?: string
  barClassName?: string
}) {
  const clamped = Math.min(100, Math.max(0, value))
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped)}
      className={cn('h-1.5 w-full overflow-hidden rounded-full bg-black/25', className)}
    >
      <div
        className={cn('h-full rounded-full bg-control', barClassName)}
        style={{ width: `${clamped}%` }}
      />
    </div>
  )
}
