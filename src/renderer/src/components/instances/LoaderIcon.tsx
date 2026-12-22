import { Boxes, Flame, Hammer, Layers, Puzzle } from 'lucide-react'
import { LOADER_COLORS, type LoaderType } from '@shared/types/instance'
import { cn } from '../../lib/utils'

const ICONS: Record<LoaderType, typeof Boxes> = {
  vanilla: Boxes,
  fabric: Layers,
  forge: Hammer,
  quilt: Puzzle,
  neoforge: Flame,
}

export function LoaderIcon({
  loader,
  size = 28,
  className,
}: {
  loader: LoaderType
  size?: number
  className?: string
}) {
  const Icon = ICONS[loader]
  const color = LOADER_COLORS[loader]

  return (
    <span
      aria-hidden
      className={cn('grid shrink-0 place-items-center rounded border', className)}
      style={{
        width: size,
        height: size,
        color,
        backgroundColor: `${color}1f`,
        borderColor: `${color}40`,
      }}
    >
      <Icon size={Math.round(size * 0.62)} strokeWidth={2} />
    </span>
  )
}
