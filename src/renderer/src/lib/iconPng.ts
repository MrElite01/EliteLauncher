import { isTextureIconKey, normalizeInstanceIcon } from './iconCatalog'

const OUTPUT_SIZE = 256

/**
 * Рисует выбранный значок версии в PNG 256×256 для иконки ярлыка.
 * `element` — уже отрисованный DOM-узел значка (`svg` или `img`) нужного размера.
 * Возвращает data URL или undefined, если значок нарисовать не удалось.
 */
export async function renderIconPng(
  iconKey: string,
  element: Element | null,
): Promise<string | undefined> {
  if (!element) return undefined

  try {
    const canvas = document.createElement('canvas')
    canvas.width = OUTPUT_SIZE
    canvas.height = OUTPUT_SIZE
    const context = canvas.getContext('2d')
    if (!context) return undefined

    const key = normalizeInstanceIcon(iconKey)

    if (element instanceof SVGSVGElement) {
      const markup = new XMLSerializer().serializeToString(element)
      const image = await loadImage(
        `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`,
      )
      context.drawImage(image, 0, 0, OUTPUT_SIZE, OUTPUT_SIZE)
    } else if (element instanceof HTMLImageElement) {
      await imageReady(element)
      if (!element.naturalWidth || !element.naturalHeight) return undefined

      if (isTextureIconKey(key)) {
        // Как в InstanceIcon: текстура занимает 3/4 квадрата и остаётся пиксельной.
        // У анимированных текстур (вертикальная лента кадров) берём верхний
        // квадратный кадр, как и CSS object-position: left top.
        const inset = OUTPUT_SIZE * 0.125
        const side = OUTPUT_SIZE - inset * 2
        const cropSide = Math.min(element.naturalWidth, element.naturalHeight)
        context.imageSmoothingEnabled = false
        context.save()
        context.beginPath()
        context.moveTo(inset + side * 0.2, inset)
        context.arcTo(inset + side, inset, inset + side, inset + side, side * 0.2)
        context.arcTo(inset + side, inset + side, inset, inset + side, side * 0.2)
        context.arcTo(inset, inset + side, inset, inset, side * 0.2)
        context.arcTo(inset, inset, inset + side, inset, side * 0.2)
        context.closePath()
        context.clip()
        context.drawImage(element, 0, 0, cropSide, cropSide, inset, inset, side, side)
        context.restore()
      } else {
        const scale = Math.min(
          OUTPUT_SIZE / element.naturalWidth,
          OUTPUT_SIZE / element.naturalHeight,
        )
        const width = element.naturalWidth * scale
        const height = element.naturalHeight * scale
        context.imageSmoothingEnabled = true
        drawRounded(
          context,
          element,
          (OUTPUT_SIZE - width) / 2,
          (OUTPUT_SIZE - height) / 2,
          width,
          height,
          OUTPUT_SIZE * 0.22,
        )
      }
    } else {
      return undefined
    }

    return canvas.toDataURL('image/png')
  } catch {
    return undefined
  }
}

function drawRounded(
  context: CanvasRenderingContext2D,
  image: CanvasImageSource,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const safeRadius = Math.min(radius, width / 2, height / 2)
  context.save()
  context.beginPath()
  context.moveTo(x + safeRadius, y)
  context.arcTo(x + width, y, x + width, y + height, safeRadius)
  context.arcTo(x + width, y + height, x, y + height, safeRadius)
  context.arcTo(x, y + height, x, y, safeRadius)
  context.arcTo(x, y, x + width, y, safeRadius)
  context.closePath()
  context.clip()
  context.drawImage(image, x, y, width, height)
  context.restore()
}

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('Не удалось загрузить значок.'))
    image.src = source
  })
}

function imageReady(image: HTMLImageElement): Promise<void> {
  if (image.complete && image.naturalWidth > 0) return Promise.resolve()

  return new Promise((resolve) => {
    const finish = (): void => {
      window.clearTimeout(timer)
      image.removeEventListener('load', finish)
      image.removeEventListener('error', finish)
      resolve()
    }
    const timer = window.setTimeout(finish, 3000)
    image.addEventListener('load', finish)
    image.addEventListener('error', finish)
  })
}
