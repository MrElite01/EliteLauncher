import { CUSTOM_ICON_PREFIX } from '@shared/types/icon'
import {
  DEFAULT_INSTANCE_ICON,
  isTextureIconKey,
  normalizeInstanceIcon,
} from '../../lib/iconCatalog'
import { TEXTURE_ASSETS } from '../../lib/textureAssets'
import { cn } from '../../lib/utils'
import { useCustomIconsStore } from '../../store/customIcons'
import { useSettingsStore } from '../../store/settings'

/**
 * Единая точка рендера значка версии: пользовательский файл или
 * оригинальная текстура обычного блока / головы моба.
 */
export function InstanceIcon({
  iconKey,
  size = 44,
  className,
}: {
  iconKey?: string
  size?: number
  className?: string
}) {
  const square = useSettingsStore((state) => state.settings.squareIcons)
  const normalizedKey = normalizeInstanceIcon(iconKey)
  // Пользовательский значок (custom:...) не является текстурой из каталога,
  // но его ключ обязан сохраняться, а не подменяться значением по умолчанию.
  const key =
    normalizedKey.startsWith(CUSTOM_ICON_PREFIX) || isTextureIconKey(normalizedKey)
      ? normalizedKey
      : DEFAULT_INSTANCE_ICON
  const customUrl = useCustomIconsStore((state) =>
    key.startsWith(CUSTOM_ICON_PREFIX)
      ? state.icons.find((icon) => icon.key === key)?.dataUrl
      : undefined,
  )

  if (key.startsWith(CUSTOM_ICON_PREFIX)) {
    if (!customUrl) {
      return <TextureIcon iconKey={DEFAULT_INSTANCE_ICON} size={size} className={className} />
    }
    return (
      <span
        className={cn(
          'inline-block shrink-0 overflow-hidden ring-1 ring-black/20',
          square ? 'rounded-none' : 'rounded-[22%]',
          className,
        )}
        style={{ width: size, height: size }}
      >
        <img
          src={customUrl}
          alt=""
          draggable={false}
          className="block h-full w-full object-contain"
        />
      </span>
    )
  }

  return <TextureIcon iconKey={key} size={size} className={className} />
}

function TextureIcon({
  iconKey,
  size,
  className,
}: {
  iconKey: string
  size: number
  className?: string
}) {
  const square = useSettingsStore((state) => state.settings.squareIcons)
  // Раньше рисованные значки занимали 3/4 квадрата; сохраняем тот же отступ,
  // чтобы текстура не выглядела крупнее остальных элементов интерфейса.
  const inset = Math.max(2, Math.round(size * 0.125))
  return (
    <span
      className={cn('inline-block shrink-0', className)}
      style={{ width: size, height: size, padding: inset }}
    >
      <img
        src={TEXTURE_ASSETS[iconKey] ?? TEXTURE_ASSETS[DEFAULT_INSTANCE_ICON]}
        alt=""
        draggable={false}
        className={cn(
          'block h-full w-full object-cover object-left-top ring-1 ring-black/25',
          square ? 'rounded-none' : 'rounded-[20%]',
        )}
        style={{ imageRendering: 'pixelated' }}
      />
    </span>
  )
}
