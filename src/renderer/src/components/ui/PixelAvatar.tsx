import { cn } from '../../lib/utils'

const rows = [
  'HHHHHHHH',
  'HHSSSSHH',
  'HSSSSSSH',
  'SSSSSSSS',
  'SWBSSWBS',
  'SDSSSSDS',
  'SSMMMMSS',
  'SSSSSSSS',
]

const palette: Record<string, string> = {
  H: '#3a2a1e',
  S: '#c78b58',
  D: '#a96f43',
  W: '#f4f1e8',
  B: '#4f7fb5',
  M: '#6b3f2a',
}

export function PixelAvatar({ size = 36, className }: { size?: number; className?: string }) {
  return (
    <div
      className={cn(
        'shrink-0 overflow-hidden rounded-none bg-[#c78b58] ring-1 ring-fg/10',
        className,
      )}
      style={{ width: size, height: size }}
    >
      <svg width="100%" height="100%" viewBox="0 0 8 8" shapeRendering="crispEdges" aria-hidden>
        {rows.flatMap((row, y) =>
          row
            .split('')
            .map((char, x) => (
              <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill={palette[char]} />
            )),
        )}
      </svg>
    </div>
  )
}
