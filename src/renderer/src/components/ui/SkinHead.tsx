import { useEffect } from 'react'
import type { AccountSummary } from '@shared/types/account'
import { cn } from '../../lib/utils'
import { skinKey, useSkinStore } from '../../store/skins'
import { PixelAvatar } from './PixelAvatar'

/**
 * Голова скина Ely.by, вырезанная из сырой текстуры 64×64.
 * Для оффлайн-аккаунтов без скина Ely.by показывается обычный PixelAvatar.
 */
export function SkinHead({
  account,
  size = 36,
  className,
}: {
  account: AccountSummary | null | undefined
  size?: number
  className?: string
}) {
  const useElySkin = account?.type === 'ely' || account?.useElySkin === true
  const name = account?.name ?? ''
  const entry = useSkinStore((state) => (useElySkin ? state.entries[skinKey(name)] : undefined))
  const load = useSkinStore((state) => state.load)

  useEffect(() => {
    if (!useElySkin) return
    void load(name)
  }, [useElySkin, name, load])

  if (!useElySkin) return <PixelAvatar size={size} className={className} />

  const dataUrl = entry?.dataUrl ?? null

  return (
    <span
      className={cn('relative inline-flex shrink-0', className)}
      style={{ width: size, height: size }}
    >
      {dataUrl ? (
        <span className="relative block h-full w-full overflow-hidden rounded-none bg-card ring-1 ring-fg/10">
          <span
            aria-hidden
            className="absolute inset-0 [image-rendering:pixelated]"
            style={{
              backgroundImage: `url("${dataUrl}")`,
              backgroundSize: '800% 800%',
              backgroundPosition: `-${size}px -${size}px`,
              backgroundRepeat: 'no-repeat',
            }}
          />
          <span
            aria-hidden
            className="absolute inset-0 [image-rendering:pixelated]"
            style={{
              backgroundImage: `url("${dataUrl}")`,
              backgroundSize: '800% 800%',
              backgroundPosition: `-${size * 5}px -${size}px`,
              backgroundRepeat: 'no-repeat',
            }}
          />
        </span>
      ) : (
        <PixelAvatar size={size} />
      )}
    </span>
  )
}
