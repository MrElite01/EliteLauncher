import playerHeadUrl from '../../assets/textures/heads/player.png?inline'
import { cn } from '../../lib/utils'

/**
 * Голова Стива по умолчанию: оригинальная текстура игрока 16×16.
 * Используется как запасная иконка, когда у аккаунта нет скина.
 */
export function PixelAvatar({ size = 36, className }: { size?: number; className?: string }) {
  return (
    <div
      className={cn(
        'shrink-0 overflow-hidden rounded-none bg-[#c78b58] ring-1 ring-fg/10',
        className,
      )}
      style={{ width: size, height: size }}
    >
      <img
        src={playerHeadUrl}
        alt=""
        aria-hidden
        draggable={false}
        className="h-full w-full select-none [image-rendering:pixelated]"
      />
    </div>
  )
}
