import type { TextureIconKey } from './iconCatalog'
import { BLOCK_TEXTURE_LABELS, HEAD_TEXTURE_LABELS } from './textureLabels.generated'

const BLOCK_TEXTURE_MODULES = import.meta.glob('../assets/textures/blocks/*.png', {
  eager: true,
  query: '?inline',
  import: 'default',
}) as Record<string, string>

const HEAD_TEXTURE_MODULES = import.meta.glob('../assets/textures/heads/*.png', {
  eager: true,
  query: '?inline',
  import: 'default',
}) as Record<string, string>

function moduleAssets(modules: Record<string, string>, prefix: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [filePath, dataUrl] of Object.entries(modules)) {
    const name = filePath
      .split('/')
      .pop()
      ?.replace(/\.png$/i, '')
    if (name) result[`${prefix}.${name}`] = dataUrl
  }
  return result
}

const BLOCK_TEXTURE_ASSETS = moduleAssets(BLOCK_TEXTURE_MODULES, 'tex.block')
const HEAD_TEXTURE_ASSETS = moduleAssets(HEAD_TEXTURE_MODULES, 'tex.head')

export const BLOCK_TEXTURE_NAMES = Object.keys(BLOCK_TEXTURE_LABELS).filter(
  (name) => `tex.block.${name}` in BLOCK_TEXTURE_ASSETS,
)
export const HEAD_TEXTURE_NAMES = Object.keys(HEAD_TEXTURE_LABELS).filter(
  (name) => `tex.head.${name}` in HEAD_TEXTURE_ASSETS,
)

/** Все доступные значки-текстуры: обычные блоки и головы мобов. */
export const TEXTURE_ASSETS: Record<TextureIconKey, string> = {
  ...BLOCK_TEXTURE_ASSETS,
  ...HEAD_TEXTURE_ASSETS,
}
