import type { Language } from '@shared/constants'
import { isCustomIconKey } from '@shared/types/icon'
import type { Translate } from '../i18n'
import { BLOCK_TEXTURE_NAMES, HEAD_TEXTURE_NAMES, TEXTURE_ASSETS } from './textureAssets'
import {
  BLOCK_TEXTURE_LABELS,
  HEAD_TEXTURE_LABELS,
  LEGACY_TEXTURE_ALIASES,
} from './textureLabels.generated'

export type TextureIconKey = string

export const DEFAULT_INSTANCE_ICON: TextureIconKey = 'tex.block.grass_block_side'

export interface IconOption {
  key: string
  /** Готовая локализованная подпись текстуры или головы. */
  names?: readonly [ru: string, en: string]
  /** Категория значка. */
  kind: 'block' | 'head'
}

const BLOCK_OPTIONS: IconOption[] = BLOCK_TEXTURE_NAMES.map((name) => ({
  key: `tex.block.${name}`,
  names: BLOCK_TEXTURE_LABELS[name] ?? [name, name],
  kind: 'block',
}))

const HEAD_OPTIONS: IconOption[] = HEAD_TEXTURE_NAMES.map((name) => ({
  key: `tex.head.${name}`,
  names: HEAD_TEXTURE_LABELS[name] ?? [name, name],
  kind: 'head',
}))

/** Все доступные встроенные значки: обычные блоки и головы мобов. */
export const TEXTURE_ICON_OPTIONS: IconOption[] = [...BLOCK_OPTIONS, ...HEAD_OPTIONS]

export const BLOCK_ICON_OPTIONS: IconOption[] = BLOCK_OPTIONS
export const HEAD_ICON_OPTIONS: IconOption[] = HEAD_OPTIONS

export function iconOptionLabel(option: IconOption, language: Language, t: Translate): string {
  if (option.names) return language === 'ru' ? option.names[0] : option.names[1]
  return t('icon.grass')
}

const TEXTURE_SET = new Set<string>(Object.keys(TEXTURE_ASSETS))

export function isTextureIconKey(value: string): value is TextureIconKey {
  return TEXTURE_SET.has(value)
}

export function isBuiltinIconKey(value: string): value is TextureIconKey {
  return isTextureIconKey(value)
}

/** Старые ключи лаунчера и старых текстур → ключи обычных блоков/голов. */
const LEGACY_ICON_ALIASES: Record<string, string> = {
  grass: DEFAULT_INSTANCE_ICON,
  dirt: 'tex.block.dirt',
  stone: 'tex.block.stone',
  cobblestone: 'tex.block.cobblestone',
  oak: 'tex.block.oak_planks',
  brick: 'tex.block.bricks',
  sand: 'tex.block.sand',
  diamond: 'tex.block.diamond_block',
  gold: 'tex.block.gold_block',
  emerald: 'tex.block.emerald_block',
  redstone: 'tex.block.redstone_block',
  tnt: 'tex.block.tnt_side',
  creeper: 'tex.head.creeper',
  chest: 'tex.block.oak_planks',
  crafting: 'tex.block.crafting_table_top',
  furnace: 'tex.block.furnace_front',
  obsidian: 'tex.block.obsidian',
  netherrack: 'tex.block.netherrack',
  ...LEGACY_TEXTURE_ALIASES,
}

/**
 * Приводит значение из instance.cfg к поддерживаемому ключу.
 * Пользовательские значки (`custom:...`) сохраняются как есть.
 * Старые значки лаунчера и старые ключи `tex.*` переводятся на обычные блоки.
 */
export function normalizeInstanceIcon(value?: string): string {
  const trimmed = value?.trim() ?? ''
  if (!trimmed) return DEFAULT_INSTANCE_ICON
  if (isCustomIconKey(trimmed)) return trimmed
  if (isTextureIconKey(trimmed)) return trimmed
  const alias = LEGACY_ICON_ALIASES[trimmed]
  if (alias && isTextureIconKey(alias)) return alias
  return DEFAULT_INSTANCE_ICON
}
