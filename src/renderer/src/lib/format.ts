import type { Language } from '@shared/constants'

export function pluralizeRu(count: number, forms: [string, string, string]): string {
  const abs = Math.abs(count) % 100
  const last = abs % 10
  if (abs > 10 && abs < 20) return forms[2]
  if (last > 1 && last < 5) return forms[1]
  if (last === 1) return forms[0]
  return forms[2]
}

export function formatLaunchesCount(count: number, language: Language): string {
  const safe = Math.max(0, Math.round(count))
  if (language === 'ru') {
    return `${safe} ${pluralizeRu(safe, ['запуск', 'запуска', 'запусков'])}`
  }
  return `${safe} ${safe === 1 ? 'launch' : 'launches'}`
}

export function formatInstancesCount(count: number, language: Language): string {
  if (language === 'ru') {
    return `${count} ${pluralizeRu(count, ['версия', 'версии', 'версий'])}`
  }
  return `${count} ${count === 1 ? 'instance' : 'instances'}`
}

export function formatDownloads(count: number, language: Language): string {
  const safe = Math.max(0, count)
  if (safe >= 1_000_000_000) {
    return `${(safe / 1_000_000_000).toFixed(1).replace('.', language === 'ru' ? ',' : '.')} ${
      language === 'ru' ? 'млрд' : 'B'
    }`
  }
  if (safe >= 1_000_000) {
    return `${(safe / 1_000_000).toFixed(1).replace('.', language === 'ru' ? ',' : '.')} ${
      language === 'ru' ? 'млн' : 'M'
    }`
  }
  if (safe >= 1_000) {
    return `${(safe / 1_000).toFixed(1).replace('.', language === 'ru' ? ',' : '.')} ${
      language === 'ru' ? 'тыс.' : 'K'
    }`
  }
  return safe.toLocaleString(language === 'ru' ? 'ru-RU' : 'en-US')
}

export function formatPlaytime(seconds: number, language: Language): string {
  const safeSeconds = Math.max(0, Math.round(seconds))
  const totalMinutes = Math.floor(safeSeconds / 60)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60

  if (language === 'ru') {
    if (hours > 0) return `${hours}ч ${minutes}м`
    if (totalMinutes > 0) return `${minutes}м`
    return `${safeSeconds}с`
  }
  if (hours > 0) return `${hours}h ${minutes}m`
  if (totalMinutes > 0) return `${minutes}m`
  return `${safeSeconds}s`
}

export function formatLastLaunch(timestamp: number | undefined, language: Language): string {
  if (!timestamp) return language === 'ru' ? 'ещё не запускался' : 'never launched'
  return new Intl.DateTimeFormat(language === 'ru' ? 'ru-RU' : 'en-US', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(new Date(timestamp))
}

/** Дата без «никогда»: для даты установки версии. */
export function formatDate(timestamp: number | undefined, language: Language): string {
  if (!timestamp) return '—'
  return new Intl.DateTimeFormat(language === 'ru' ? 'ru-RU' : 'en-US', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(new Date(timestamp))
}

/** Размер файла или папки в удобных единицах. */
export function formatBytes(bytes: number, language: Language): string {
  const safe = Math.max(0, Number.isFinite(bytes) ? bytes : 0)
  const units = language === 'ru' ? ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'] : ['B', 'KB', 'MB', 'GB', 'TB']
  let value = safe
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1
  return `${value.toFixed(digits).replace('.', language === 'ru' ? ',' : '.')} ${units[unit]}`
}

/** Наигранное время в часах с одним знаком после запятой. */
export function formatHours(seconds: number, language: Language): string {
  const hours = Math.max(0, seconds) / 3600
  const value = hours >= 10 ? Math.round(hours).toString() : hours.toFixed(1).replace(/\.0$/, '')
  return language === 'ru' ? `${value} ч` : `${value} h`
}
