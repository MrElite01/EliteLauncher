import { useSettingsStore } from '../../store/settings'
import { cn } from '../../lib/utils'

/** Знак EliteLauncher: буква E, цвет которой зависит от темы. */
export function Logo({ size = 28, className }: { size?: number; className?: string }) {
  const theme = useSettingsStore((state) => state.settings.theme)
  const minecraft = theme === 'minecraft'

  return (
    <div
      aria-hidden
      className={cn(
        'grid shrink-0 place-items-center bg-logo-bg ring-1 ring-inset ring-logo/30',
        className,
      )}
      style={{
        width: size,
        height: size,
        borderRadius: Math.max(4, Math.round(size * 0.22)),
      }}
    >
      <span
        className={cn('font-extrabold', minecraft ? 'text-[#22c55e]' : 'text-logo')}
        style={{
          fontSize: Math.max(10, Math.round(size * 0.64)),
          lineHeight: 1,
          transform: 'translateY(-0.02em)',
        }}
      >
        E
      </span>
    </div>
  )
}
