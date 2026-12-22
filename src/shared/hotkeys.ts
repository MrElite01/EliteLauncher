/**
 * Горячие клавиши лаунчера.
 * Чистые функции без DOM/Node-зависимостей: используются и в main, и в renderer.
 */

export const HOTKEY_ACTIONS = [
  'refresh',
  'createInstance',
  'openSettings',
  'playSelected',
  'editInstance',
  'renameInstance',
  'changeIcon',
  'showDetails',
  'createShortcut',
  'openLibrary',
  'openFolder',
  'exportInstance',
  'copyInstance',
  'deleteInstance',
] as const

export type HotkeyAction = (typeof HOTKEY_ACTIONS)[number]

/**
 * Комбинация в каноническом виде: модификаторы в фиксированном порядке,
 * затем остальные клавиши в порядке нажатия. Примеры: `F5`, `Ctrl+N`,
 * `A+B`, `Ctrl+Shift+N`.
 */
export type HotkeyBindings = Record<HotkeyAction, string>

export const DEFAULT_HOTKEYS: HotkeyBindings = {
  refresh: 'F5',
  createInstance: 'Ctrl+N',
  openSettings: 'Ctrl+,',
  playSelected: 'Ctrl+Enter',
  editInstance: 'Ctrl+E',
  renameInstance: 'Ctrl+R',
  changeIcon: 'Ctrl+I',
  showDetails: 'Ctrl+D',
  createShortcut: 'Ctrl+L',
  openLibrary: 'Ctrl+M',
  openFolder: 'Ctrl+O',
  exportInstance: 'Ctrl+S',
  copyInstance: 'Ctrl+Alt+C',
  deleteInstance: 'Ctrl+Delete',
}

const MODIFIERS = ['Ctrl', 'Alt', 'Shift', 'Meta'] as const
const MODIFIER_SET = new Set<string>(MODIFIERS)

const NAMED_KEYS: Record<string, string> = {
  ' ': 'Space',
  space: 'Space',
  spacebar: 'Space',
  esc: 'Escape',
  escape: 'Escape',
  enter: 'Enter',
  return: 'Enter',
  tab: 'Tab',
  backspace: 'Backspace',
  del: 'Delete',
  delete: 'Delete',
  ins: 'Insert',
  insert: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pgup: 'PageUp',
  pagedown: 'PageDown',
  pgdn: 'PageDown',
  up: 'Up',
  arrowup: 'Up',
  down: 'Down',
  arrowdown: 'Down',
  left: 'Left',
  arrowleft: 'Left',
  right: 'Right',
  arrowright: 'Right',
  plus: 'Plus',
  add: 'Plus',
}

/** Имена клавиш-модификаторов: сами по себе они не являются комбинацией. */
const MODIFIER_KEY_NAMES: Record<string, (typeof MODIFIERS)[number]> = {
  ctrl: 'Ctrl',
  control: 'Ctrl',
  alt: 'Alt',
  altgraph: 'Alt',
  shift: 'Shift',
  meta: 'Meta',
  os: 'Meta',
  super: 'Meta',
  win: 'Meta',
  windows: 'Meta',
  command: 'Meta',
  cmd: 'Meta',
}

function modifierFromToken(token: string): (typeof MODIFIERS)[number] | null {
  return MODIFIER_KEY_NAMES[token.trim().toLowerCase()] ?? null
}

/** Превращает одну клавишу (не модификатор) в каноническое имя. */
function canonicalKey(raw: string): string | null {
  const value = raw.trim()
  if (!value) return null
  const lower = value.toLowerCase()
  if (modifierFromToken(lower)) return null

  const named = NAMED_KEYS[lower]
  if (named) return named

  const fn = /^f([1-9]|1[0-9]|2[0-4])$/.exec(lower)
  if (fn) return `F${fn[1]}`

  const codeLetter = /^key([a-z])$/.exec(lower)
  if (codeLetter) return codeLetter[1]!.toUpperCase()

  const codeDigit = /^digit([0-9])$/.exec(lower)
  if (codeDigit) return codeDigit[1]!

  if (value === '+') return 'Plus'

  if (value.length === 1) {
    return /[a-z]/i.test(value) ? value.toUpperCase() : value
  }

  if (/^[a-z][a-z0-9]*$/i.test(value) && value.length <= 12) {
    return value[0]!.toUpperCase() + value.slice(1)
  }

  return null
}

/**
 * Приводит сохранённую комбинацию к единому виду.
 * Пустая строка — не задана или некорректна (например, только модификаторы).
 */
export function normalizeHotkey(value: unknown): string {
  if (typeof value !== 'string') return ''
  let trimmed = value.trim()
  if (!trimmed) return ''

  // Старый формат с клавишей «+» в конце: `Ctrl++`.
  if (trimmed.endsWith('++')) trimmed = `${trimmed.slice(0, -2)}+Plus`
  if (trimmed === '+') trimmed = 'Plus'

  const modifiers = new Set<string>()
  const keys: string[] = []

  for (const part of trimmed.split('+')) {
    const token = part.trim()
    if (!token) return ''
    const modifier = modifierFromToken(token)
    if (modifier) {
      modifiers.add(modifier)
      continue
    }
    const key = canonicalKey(token)
    if (!key) return ''
    if (!keys.some((item) => item.toLowerCase() === key.toLowerCase())) keys.push(key)
  }

  if (keys.length === 0) return ''
  return [...MODIFIERS.filter((modifier) => modifiers.has(modifier)), ...keys].join('+')
}

/** Проверяет, что строка — корректная комбинация. */
export function isValidHotkey(value: unknown): value is string {
  return typeof value === 'string' && normalizeHotkey(value) !== ''
}

/** Нормализует все действия, сохраняя пустые значения как «не задано». */
export function normalizeHotkeyBindings(value: unknown): HotkeyBindings {
  const source =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {}
  const result = { ...DEFAULT_HOTKEYS }

  for (const action of HOTKEY_ACTIONS) {
    if (!(action in source)) continue
    const raw = source[action]
    result[action] = typeof raw === 'string' ? normalizeHotkey(raw) : ''
  }

  return result
}

export interface HotkeyEventLike {
  code?: string
  key: string
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
}

function keyFromCode(code: string): string | null {
  const letter = /^Key([A-Z])$/.exec(code)
  if (letter) return letter[1]!

  const digit = /^Digit([0-9])$/.exec(code)
  if (digit) return digit[1]!

  const numpad = /^Numpad([0-9])$/.exec(code)
  if (numpad) return `Numpad${numpad[1]}`

  const fn = /^F([1-9]|1[0-9]|2[0-4])$/.exec(code)
  if (fn) return `F${fn[1]}`

  const named: Record<string, string> = {
    Space: 'Space',
    Enter: 'Enter',
    NumpadEnter: 'Enter',
    Tab: 'Tab',
    Escape: 'Escape',
    Backspace: 'Backspace',
    Delete: 'Delete',
    Insert: 'Insert',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    Comma: ',',
    Period: '.',
    Slash: '/',
    Backslash: '\\',
    Semicolon: ';',
    Quote: "'",
    BracketLeft: '[',
    BracketRight: ']',
    Minus: '-',
    Equal: '=',
    Backquote: '`',
    NumpadAdd: 'Plus',
    NumpadSubtract: '-',
    NumpadMultiply: '*',
    NumpadDivide: '/',
  }

  return named[code] ?? null
}

/**
 * Каноническое имя одной нажатой клавиши (включая модификаторы).
 * Для комбинаций из нескольких клавиш вызывайте на каждом keydown
 * и накапливайте набор нажатых клавиш.
 */
export function hotkeyTokenFromEvent(event: HotkeyEventLike): string {
  const code = event.code ?? ''
  if (/^Control/.test(code)) return 'Ctrl'
  if (/^Shift/.test(code)) return 'Shift'
  if (/^Alt/.test(code)) return 'Alt'
  if (/^(Meta|OS)/.test(code)) return 'Meta'

  const fromCode = code ? keyFromCode(code) : null
  if (fromCode) return fromCode

  const modifier = modifierFromToken(event.key)
  if (modifier) return modifier
  return canonicalKey(event.key) ?? ''
}

/** Совпадает ли набор зажатых клавиш с сохранённой комбинацией. */
export function hotkeyMatchesPressed(hotkey: string, pressedTokens: Iterable<string>): boolean {
  const normalized = normalizeHotkey(hotkey)
  if (!normalized) return false
  const required = normalized.split('+')
  const pressed = new Set(pressedTokens)
  if (pressed.size !== required.length) return false
  return required.every((token) => pressed.has(token))
}

/** Собирает комбинацию из одного нажатия (модификаторы + клавиша). */
export function hotkeyFromEvent(event: HotkeyEventLike): string {
  const token = hotkeyTokenFromEvent(event)
  if (!token || MODIFIER_SET.has(token)) return ''

  const parts: string[] = []
  if (event.ctrlKey) parts.push('Ctrl')
  if (event.altKey) parts.push('Alt')
  if (event.shiftKey) parts.push('Shift')
  if (event.metaKey) parts.push('Meta')
  parts.push(token)

  return normalizeHotkey(parts.join('+'))
}

/** Совместимость: совпадает ли одно нажатие с сохранённой комбинацией. */
export function matchesHotkey(event: HotkeyEventLike, hotkey: string): boolean {
  const normalized = normalizeHotkey(hotkey)
  if (!normalized) return false
  return hotkeyFromEvent(event) === normalized
}
