import type { ThemeMode } from '@shared/constants'
import type { TranslationKey } from '../i18n'

export interface ThemePreset {
  id: ThemeMode
  label: TranslationKey
  colors: {
    bg: string
    panel: string
    card: string
    border: string
    accent: string
    text: string
  }
}

/**
 * Список тем — статический модульный кэш. Он создаётся один раз при старте
 * приложения, поэтому открытие настроек и переключение темы не пересобирают
 * палитру и не вызывают фризов. Порядок: зелёная, серая, оранжевая,
 * фиолетовая, коричневая.
 */
export const THEME_PRESETS: readonly ThemePreset[] = Object.freeze([
  {
    id: 'minecraft',
    label: 'settings.themeMinecraft',
    colors: {
      bg: '#1e1e1e',
      panel: '#232323',
      card: '#262626',
      border: '#3a3a3a',
      accent: '#2e7d32',
      text: '#f2f2f2',
    },
  },
  {
    id: 'prism-dark',
    label: 'settings.themeDark',
    colors: {
      bg: '#1e1e1e',
      panel: '#252526',
      card: '#2d2d30',
      border: '#3f3f46',
      accent: '#333333',
      text: '#e4e4e7',
    },
  },
  {
    id: 'elite',
    label: 'settings.themeElite',
    colors: {
      bg: '#1a1a1a',
      panel: '#202020',
      card: '#282828',
      border: '#3a3a3a',
      accent: '#b45309',
      text: '#e5e5e5',
    },
  },
  {
    id: 'amethyst',
    label: 'settings.themeAmethyst',
    colors: {
      bg: '#1e1e1e',
      panel: '#252526',
      card: '#2d2d30',
      border: '#3f3f46',
      accent: '#8b5cf6',
      text: '#e4e4e7',
    },
  },
  {
    id: 'coffee',
    label: 'settings.themeCoffee',
    colors: {
      bg: '#1e1e1e',
      panel: '#252526',
      card: '#2d2d30',
      border: '#3f3f46',
      accent: '#5c3a21',
      text: '#e4e4e7',
    },
  },
])
