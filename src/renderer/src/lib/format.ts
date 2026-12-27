import { LANGUAGE_LOCALES, type Language } from '@shared/constants'

type PluralCategory = ReturnType<Intl.PluralRules['select']>
type PluralForms = Partial<Record<PluralCategory, string>> & { other: string }

/** Выбирает форму слова по правилам множественного числа выбранного языка. */
export function pluralize(language: Language, count: number, forms: PluralForms): string {
  const category = new Intl.PluralRules(LANGUAGE_LOCALES[language]).select(count)
  return forms[category] ?? forms.other
}

export function pluralizeRu(count: number, forms: [string, string, string]): string {
  return pluralize('ru', count, {
    one: forms[0],
    few: forms[1],
    many: forms[2],
    other: forms[1],
  })
}

const LAUNCH_FORMS: Record<Language, PluralForms> = {
  ru: { one: 'запуск', few: 'запуска', many: 'запусков', other: 'запуска' },
  en: { one: 'launch', other: 'launches' },
  de: { one: 'Start', other: 'Starts' },
  fr: { one: 'lancement', other: 'lancements' },
  es: { one: 'lanzamiento', other: 'lanzamientos' },
  it: { one: 'avvio', other: 'avvii' },
  pt: { one: 'inicialização', other: 'inicializações' },
  pl: { one: 'uruchomienie', few: 'uruchomienia', many: 'uruchomień', other: 'uruchomienia' },
  tr: { one: 'başlatma', other: 'başlatma' },
  zh: { other: '次启动' },
}

const INSTANCE_FORMS: Record<Language, PluralForms> = {
  ru: { one: 'версия', few: 'версии', many: 'версий', other: 'версии' },
  en: { one: 'instance', other: 'instances' },
  de: { one: 'Instanz', other: 'Instanzen' },
  fr: { one: 'instance', other: 'instances' },
  es: { one: 'instancia', other: 'instancias' },
  it: { one: 'istanza', other: 'istanze' },
  pt: { one: 'instância', other: 'instâncias' },
  pl: { one: 'instancja', few: 'instancje', many: 'instancji', other: 'instancji' },
  tr: { one: 'örnek', other: 'örnek' },
  zh: { other: '个实例' },
}

export function formatLaunchesCount(count: number, language: Language): string {
  const safe = Math.max(0, Math.round(Number.isFinite(count) ? count : 0))
  return `${safe} ${pluralize(language, safe, LAUNCH_FORMS[language])}`
}

export function formatInstancesCount(count: number, language: Language): string {
  const safe = Math.max(0, Math.round(Number.isFinite(count) ? count : 0))
  return `${safe} ${pluralize(language, safe, INSTANCE_FORMS[language])}`
}

const compactFormatters = new Map<Language, Intl.NumberFormat>()

function compactNumberFormat(language: Language): Intl.NumberFormat {
  let formatter = compactFormatters.get(language)
  if (!formatter) {
    formatter = new Intl.NumberFormat(LANGUAGE_LOCALES[language], {
      notation: 'compact',
      maximumFractionDigits: 1,
    })
    compactFormatters.set(language, formatter)
  }
  return formatter
}

export function formatDownloads(count: number, language: Language): string {
  const safe = Math.max(0, Number.isFinite(count) ? count : 0)
  return compactNumberFormat(language).format(safe)
}

const PLAYTIME_UNITS: Record<Language, { h: string; m: string; s: string }> = {
  ru: { h: 'ч', m: 'м', s: 'с' },
  en: { h: 'h', m: 'm', s: 's' },
  de: { h: ' Std.', m: ' Min.', s: ' Sek.' },
  fr: { h: ' h', m: ' min', s: ' s' },
  es: { h: ' h', m: ' min', s: ' s' },
  it: { h: ' h', m: ' min', s: ' s' },
  pt: { h: ' h', m: ' min', s: ' s' },
  pl: { h: ' godz.', m: ' min', s: ' s' },
  tr: { h: ' sa', m: ' dk', s: ' sn' },
  zh: { h: '小时', m: '分钟', s: '秒' },
}

export function formatPlaytime(seconds: number, language: Language): string {
  const safeSeconds = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0))
  const totalMinutes = Math.floor(safeSeconds / 60)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  const units = PLAYTIME_UNITS[language]
  const separator = language === 'zh' ? '' : ' '

  if (hours > 0) return `${hours}${units.h}${separator}${minutes}${units.m}`
  if (totalMinutes > 0) return `${totalMinutes}${units.m}`
  return `${safeSeconds}${units.s}`
}

const NEVER_LAUNCHED: Record<Language, string> = {
  ru: 'ещё не запускался',
  en: 'never launched',
  de: 'noch nie gestartet',
  fr: 'jamais lancé',
  es: 'nunca iniciado',
  it: 'mai avviato',
  pt: 'nunca iniciado',
  pl: 'jeszcze nie uruchamiano',
  tr: 'henüz başlatılmadı',
  zh: '尚未启动',
}

const dateFormatters = new Map<Language, Intl.DateTimeFormat>()

function dateFormat(language: Language): Intl.DateTimeFormat {
  let formatter = dateFormatters.get(language)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(LANGUAGE_LOCALES[language], {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    })
    dateFormatters.set(language, formatter)
  }
  return formatter
}

export function formatLastLaunch(timestamp: number | undefined, language: Language): string {
  if (!timestamp) return NEVER_LAUNCHED[language]
  return dateFormat(language).format(new Date(timestamp))
}

/** Дата без «никогда»: для даты установки версии. */
export function formatDate(timestamp: number | undefined, language: Language): string {
  if (!timestamp) return '—'
  return dateFormat(language).format(new Date(timestamp))
}

const BYTE_UNITS: Record<Language, readonly [string, string, string, string, string]> = {
  ru: ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'],
  en: ['B', 'KB', 'MB', 'GB', 'TB'],
  de: ['B', 'KB', 'MB', 'GB', 'TB'],
  fr: ['o', 'Ko', 'Mo', 'Go', 'To'],
  es: ['B', 'KB', 'MB', 'GB', 'TB'],
  it: ['B', 'KB', 'MB', 'GB', 'TB'],
  pt: ['B', 'KB', 'MB', 'GB', 'TB'],
  pl: ['B', 'KB', 'MB', 'GB', 'TB'],
  tr: ['B', 'KB', 'MB', 'GB', 'TB'],
  zh: ['B', 'KB', 'MB', 'GB', 'TB'],
}

const decimalFormatters = new Map<string, Intl.NumberFormat>()

function decimalFormat(language: Language, digits: number): Intl.NumberFormat {
  const key = `${language}:${digits}`
  let formatter = decimalFormatters.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat(LANGUAGE_LOCALES[language], {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    })
    decimalFormatters.set(key, formatter)
  }
  return formatter
}

/** Размер файла или папки в удобных единицах. */
export function formatBytes(bytes: number, language: Language): string {
  const safe = Math.max(0, Number.isFinite(bytes) ? bytes : 0)
  const units = BYTE_UNITS[language]
  let value = safe
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1
  return `${decimalFormat(language, digits).format(value)} ${units[unit]}`
}

const HOUR_UNITS: Record<Language, string> = {
  ru: 'ч',
  en: 'h',
  de: 'Std.',
  fr: 'h',
  es: 'h',
  it: 'h',
  pt: 'h',
  pl: 'godz.',
  tr: 'sa',
  zh: '小时',
}

const hourFormatters = new Map<Language, Intl.NumberFormat>()

/** Наигранное время в часах с одним знаком после запятой. */
export function formatHours(seconds: number, language: Language): string {
  const safeSeconds = Math.max(0, Number.isFinite(seconds) ? seconds : 0)
  const hours = safeSeconds / 3600
  const value = hours >= 10 ? Math.round(hours) : Number(hours.toFixed(1))
  let formatter = hourFormatters.get(language)
  if (!formatter) {
    formatter = new Intl.NumberFormat(LANGUAGE_LOCALES[language], { maximumFractionDigits: 1 })
    hourFormatters.set(language, formatter)
  }
  return `${formatter.format(value)} ${HOUR_UNITS[language]}`
}

export type DropKindWord = 'file' | 'mod' | 'shader' | 'resourcepack'

const DROP_KIND_FORMS: Record<Language, Record<DropKindWord, PluralForms>> = {
  ru: {
    file: { one: 'файл', few: 'файла', many: 'файлов', other: 'файла' },
    mod: { one: 'мод', few: 'мода', many: 'модов', other: 'мода' },
    shader: { one: 'шейдер', few: 'шейдера', many: 'шейдеров', other: 'шейдера' },
    resourcepack: {
      one: 'ресурспак',
      few: 'ресурспака',
      many: 'ресурспаков',
      other: 'ресурспака',
    },
  },
  en: {
    file: { one: 'file', other: 'files' },
    mod: { one: 'mod', other: 'mods' },
    shader: { one: 'shader', other: 'shaders' },
    resourcepack: { one: 'resource pack', other: 'resource packs' },
  },
  de: {
    file: { one: 'Datei', other: 'Dateien' },
    mod: { one: 'Mod', other: 'Mods' },
    shader: { one: 'Shader', other: 'Shader' },
    resourcepack: { one: 'Ressourcenpaket', other: 'Ressourcenpakete' },
  },
  fr: {
    file: { one: 'fichier', other: 'fichiers' },
    mod: { one: 'mod', other: 'mods' },
    shader: { one: 'shader', other: 'shaders' },
    resourcepack: { one: 'pack de ressources', other: 'packs de ressources' },
  },
  es: {
    file: { one: 'archivo', other: 'archivos' },
    mod: { one: 'mod', other: 'mods' },
    shader: { one: 'shader', other: 'shaders' },
    resourcepack: { one: 'paquete de recursos', other: 'paquetes de recursos' },
  },
  it: {
    file: { one: 'file', other: 'file' },
    mod: { one: 'mod', other: 'mod' },
    shader: { one: 'shader', other: 'shader' },
    resourcepack: { one: 'pacchetto di risorse', other: 'pacchetti di risorse' },
  },
  pt: {
    file: { one: 'arquivo', other: 'arquivos' },
    mod: { one: 'mod', other: 'mods' },
    shader: { one: 'shader', other: 'shaders' },
    resourcepack: { one: 'pacote de recursos', other: 'pacotes de recursos' },
  },
  pl: {
    file: { one: 'plik', few: 'pliki', many: 'plików', other: 'pliku' },
    mod: { one: 'mod', few: 'mody', many: 'modów', other: 'moda' },
    shader: { one: 'shader', few: 'shadery', many: 'shaderów', other: 'shadera' },
    resourcepack: {
      one: 'paczka zasobów',
      few: 'paczki zasobów',
      many: 'paczek zasobów',
      other: 'paczki zasobów',
    },
  },
  tr: {
    file: { one: 'dosya', other: 'dosya' },
    mod: { one: 'mod', other: 'mod' },
    shader: { one: 'shader', other: 'shader' },
    resourcepack: { one: 'kaynak paketi', other: 'kaynak paketi' },
  },
  zh: {
    file: { other: '个文件' },
    mod: { other: '个模组' },
    shader: { other: '个光影' },
    resourcepack: { other: '个资源包' },
  },
}

/** Название типа перетаскиваемых файлов в нужной форме числа. */
export function formatDropKindWord(kind: DropKindWord, count: number, language: Language): string {
  return pluralize(language, count, DROP_KIND_FORMS[language][kind])
}
