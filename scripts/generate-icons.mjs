import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outputDirectory = path.join(root, 'resources')

const CRC_TABLE = new Uint32Array(256)
for (let n = 0; n < 256; n += 1) {
  let c = n
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  CRC_TABLE[n] = c >>> 0
}

function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0)
  return Buffer.concat([length, typeBuffer, data, crc])
}

function encodePng(width, height, rgba) {
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }

  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 6
  header[10] = 0
  header[11] = 0
  header[12] = 0

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

function mix(a, b, t) {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ]
}

const goldLight = [251, 191, 36]
const goldDark = [217, 119, 6]
const background = [10, 10, 10]
const border = [74, 52, 12]

/** Геометрическая буква E: четыре прямоугольника в долях от размера иконки. */
const E_BARS = [
  [0.33, 0.24, 0.69, 0.345],
  [0.33, 0.24, 0.445, 0.76],
  [0.33, 0.4475, 0.62, 0.5525],
  [0.33, 0.655, 0.69, 0.76],
]

function inLetterE(nx, ny) {
  return E_BARS.some(([x1, y1, x2, y2]) => nx >= x1 && nx <= x2 && ny >= y1 && ny <= y2)
}

function inRoundedSquare(nx, ny, half, radius) {
  const dx = Math.max(Math.abs(nx - 0.5) - (half - radius), 0)
  const dy = Math.max(Math.abs(ny - 0.5) - (half - radius), 0)
  return Math.hypot(dx, dy) <= radius
}

function renderIcon(size) {
  const supersample = 4
  const dimension = size * supersample
  const buffer = Buffer.alloc(dimension * dimension * 4)

  for (let y = 0; y < dimension; y += 1) {
    for (let x = 0; x < dimension; x += 1) {
      const nx = (x + 0.5) / dimension
      const ny = (y + 0.5) / dimension

      if (!inRoundedSquare(nx, ny, 0.5, 0.23)) continue

      let color = background
      if (!inRoundedSquare(nx, ny, 0.468, 0.205)) {
        color = border
      } else if (inLetterE(nx, ny)) {
        const t = Math.min(1, Math.max(0, (ny - 0.24) / 0.52))
        color = mix(goldLight, goldDark, t)
      } else {
        const sheen = Math.max(0, 1 - Math.hypot(nx - 0.27, ny - 0.2) / 0.85)
        color = mix(background, [32, 32, 32], sheen * 0.7)
      }

      const offset = (y * dimension + x) * 4
      buffer[offset] = color[0]
      buffer[offset + 1] = color[1]
      buffer[offset + 2] = color[2]
      buffer[offset + 3] = 255
    }
  }

  // Усреднение с учётом альфы — сглаживает края скруглённого квадрата.
  const output = Buffer.alloc(size * size * 4)
  const sampleCount = supersample * supersample

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      for (let sy = 0; sy < supersample; sy += 1) {
        for (let sx = 0; sx < supersample; sx += 1) {
          const offset = ((y * supersample + sy) * dimension + (x * supersample + sx)) * 4
          const alpha = buffer[offset + 3] / 255
          r += buffer[offset] * alpha
          g += buffer[offset + 1] * alpha
          b += buffer[offset + 2] * alpha
          a += alpha
        }
      }
      const offset = (y * size + x) * 4
      if (a > 0) {
        output[offset] = Math.round(r / a)
        output[offset + 1] = Math.round(g / a)
        output[offset + 2] = Math.round(b / a)
      }
      output[offset + 3] = Math.round((a / sampleCount) * 255)
    }
  }

  return encodePng(size, size, output)
}

fs.mkdirSync(outputDirectory, { recursive: true })

const icons = [
  { file: 'icon.png', size: 512 },
  { file: 'tray.png', size: 32 },
]

for (const icon of icons) {
  const filePath = path.join(outputDirectory, icon.file)
  fs.writeFileSync(filePath, renderIcon(icon.size))
  console.log(`generated ${path.relative(root, filePath)} (${icon.size}x${icon.size})`)
}
