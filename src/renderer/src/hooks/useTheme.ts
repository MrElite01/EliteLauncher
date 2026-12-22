import { useLayoutEffect } from 'react'
import type { ThemeMode } from '@shared/constants'
import { useSettingsStore } from '../store/settings'

let themeTimer: number | undefined

/**
 * Применяет тему к DOM сразу, без ожидания React/IPC.
 * На 60 мс отключает transition, чтобы сотни цветовых переходов не тормозили.
 */
export function applyTheme(theme: ThemeMode): void {
  const root = document.documentElement
  if (document.body.dataset.theme) delete document.body.dataset.theme
  if (root.dataset.theme === theme) return

  root.classList.add('theme-switching')
  root.dataset.theme = theme
  root.style.colorScheme = 'dark'

  if (themeTimer !== undefined) window.clearTimeout(themeTimer)
  themeTimer = window.setTimeout(() => {
    themeTimer = undefined
    root.classList.remove('theme-switching')
  }, 60)
}

/** Синхронизирует CSS-переменные, lang и color-scheme с настройками. */
export function useThemeSync(): void {
  const settings = useSettingsStore((state) => state.settings)

  useLayoutEffect(() => {
    applyTheme(settings.theme)
    document.documentElement.lang = settings.language
  }, [settings.theme, settings.language])
}
