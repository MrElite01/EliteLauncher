import { memo, useCallback } from 'react'
import type { ThemeMode } from '@shared/constants'
import { applyTheme } from '../../hooks/useTheme'
import { useI18n } from '../../i18n'
import { THEME_PRESETS } from '../../lib/themePresets'
import { cn } from '../../lib/utils'

function ThemePickerView({
  value,
  onChange,
}: {
  value: ThemeMode
  onChange: (theme: ThemeMode) => void
}) {
  const { t } = useI18n()

  const select = useCallback(
    (theme: ThemeMode): void => {
      // Сначала мгновенно меняем CSS-переменные, затем сохраняем в настройках.
      applyTheme(theme)
      onChange(theme)
    },
    [onChange],
  )

  return (
    <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
      {THEME_PRESETS.map((theme) => {
        const active = theme.id === value
        return (
          <button
            key={theme.id}
            type="button"
            aria-pressed={active}
            onClick={() => select(theme.id)}
            className={cn(
              'focus-ring flex items-center gap-2 rounded border p-1.5 text-left transition-colors',
              active
                ? 'border-accent-soft bg-accent/10'
                : 'border-border bg-bg/40 hover:border-muted/60 hover:bg-bg/60',
            )}
          >
            <span
              className="relative h-9 w-12 shrink-0 overflow-hidden rounded border"
              style={{ backgroundColor: theme.colors.bg, borderColor: theme.colors.border }}
            >
              <span
                className="absolute inset-x-1 top-1 h-1.5 rounded-[2px]"
                style={{ backgroundColor: theme.colors.panel }}
              />
              <span
                className="absolute left-1 top-3.5 h-3.5 w-4 rounded-[2px] border"
                style={{
                  backgroundColor: theme.colors.card,
                  borderColor: theme.colors.border,
                }}
              />
              <span
                className="absolute bottom-1 right-1 h-1.5 w-4 rounded-[2px] border border-black/10"
                style={{ backgroundColor: theme.colors.accent }}
              />
              <span
                className="absolute bottom-1 left-1 h-1 w-2.5 rounded-full opacity-80"
                style={{ backgroundColor: theme.colors.text }}
              />
            </span>

            <span className="min-w-0 flex-1">
              <span className="block truncate text-[11px] font-medium text-fg">
                {t(theme.label)}
              </span>
              <span className="block font-mono text-[9px] text-subtle">{theme.colors.accent}</span>
            </span>

            {active && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-soft" />}
          </button>
        )
      })}
    </div>
  )
}

export const ThemePicker = memo(ThemePickerView)
