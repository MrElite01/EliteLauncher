import { cn } from '../../lib/utils'

/**
 * Значки паузы и продолжения нарисованы вручную: две вертикальные полосы
 * и треугольник читаются однозначно даже в маленьком размере.
 */
export function PauseGlyph({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 12 12"
      width={12}
      height={12}
      aria-hidden="true"
      className={cn('fill-current', className)}
    >
      <rect x="2.4" y="1.4" width="2.7" height="9.2" rx="0.9" />
      <rect x="6.9" y="1.4" width="2.7" height="9.2" rx="0.9" />
    </svg>
  )
}

export function PlayGlyph({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 12 12"
      width={12}
      height={12}
      aria-hidden="true"
      className={cn('fill-current', className)}
    >
      <path d="M3.1 1.5 10.4 6 3.1 10.5z" />
    </svg>
  )
}
