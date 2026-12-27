/* The masks of Parts on the page: the brush map painted in a canvas of its own
 * at a quarter of the picture each way, sent as a grey PNG; and the planes of the gradient and
 * brightness masks worked out as the core does (adjust.mask_plane), only to be shown. */

import type { Mask, Point } from './stack'

/** The longest side of a brush map, as the core takes it. */
const MAP_SIDE = 1024

export const mapSize = (width: number, height: number) => {
  const scale = Math.min(0.25, MAP_SIDE / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

const smoothstep = (a: number, b: number, x: number) => {
  if (b <= a) return x >= b ? 1 : 0
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** A mask the core found (a grey PNG data URL, white on the thing) as a brush map of a picture of
 *  this size: base64 of a grey PNG at mapSize, as BrushMap.export gives it. */
export async function mapFrom(found: string, width: number, height: number): Promise<string> {
  const size = mapSize(width, height)
  const image = new Image()
  image.src = found
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const context = canvas.getContext('2d')!
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, 0, 0, size.width, size.height)
  return canvas.toDataURL('image/png').split(',', 2)[1]
}

/** The brush map of one part: coverage as the alpha of a canvas a quarter of the picture's size. */
export class BrushMap {
  canvas: HTMLCanvasElement
  private context: CanvasRenderingContext2D

  constructor(width: number, height: number) {
    this.canvas = document.createElement('canvas')
    this.canvas.width = width
    this.canvas.height = height
    this.context = this.canvas.getContext('2d', { willReadFrequently: true })!
  }

  private asked = 0

  /** Read a map the core gave back (a grey PNG as base64); nothing for ''. False when another
   * was asked for before this one could be read: that one is shown. */
  async load(map: string) {
    const mine = ++this.asked
    this.context.clearRect(0, 0, this.canvas.width, this.canvas.height)
    if (!map) return true
    const image = new Image()
    image.src = map.startsWith('data:') ? map : `data:image/png;base64,${map}`
    await image.decode()
    if (mine !== this.asked) return false
    this.context.drawImage(image, 0, 0, this.canvas.width, this.canvas.height)
    const data = this.context.getImageData(0, 0, this.canvas.width, this.canvas.height)
    const pixels = data.data
    for (let at = 0; at < pixels.length; at += 4) {
      const grey = pixels[at]
      pixels[at] = 255
      pixels[at + 1] = 0
      pixels[at + 2] = 0
      pixels[at + 3] = grey
    }
    this.context.putImageData(data, 0, 0)
    return true
  }

  clear() {
    this.context.clearRect(0, 0, this.canvas.width, this.canvas.height)
  }

  /** One dab of the brush at (x, y) in the map's pixels; erase takes coverage away. */
  dab(x: number, y: number, radius: number, soft: number, erase: boolean) {
    const context = this.context
    const inner = radius * (1 - soft / 100)
    const gradient = context.createRadialGradient(x, y, Math.max(0, inner), x, y, Math.max(radius, 0.5))
    gradient.addColorStop(0, 'rgba(255,0,0,1)')
    gradient.addColorStop(1, 'rgba(255,0,0,0)')
    context.globalCompositeOperation = erase ? 'destination-out' : 'source-over'
    context.fillStyle = gradient
    context.beginPath()
    context.arc(x, y, Math.max(radius, 0.5), 0, Math.PI * 2)
    context.fill()
    context.globalCompositeOperation = 'source-over'
  }

  /** Dabs along a line, close enough to read as one stroke. */
  line(from: Point, to: Point, radius: number, soft: number, erase: boolean) {
    const distance = Math.hypot(to[0] - from[0], to[1] - from[1])
    const spacing = Math.max(0.5, radius * 0.2)
    const steps = Math.max(1, Math.ceil(distance / spacing))
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps
      this.dab(from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, radius, soft, erase)
    }
  }

  /** The mean coverage, 0..1. */
  coverage() {
    const pixels = this.context.getImageData(0, 0, this.canvas.width, this.canvas.height).data
    let sum = 0
    for (let at = 3; at < pixels.length; at += 4) sum += pixels[at]
    return sum / 255 / (pixels.length / 4)
  }

  /** The map as the core takes it: a grey PNG as base64, '' when nothing is painted. */
  encode(): string {
    const { width, height } = this.canvas
    const pixels = this.context.getImageData(0, 0, width, height)
    const out = document.createElement('canvas')
    out.width = width
    out.height = height
    const context = out.getContext('2d')!
    const grey = context.createImageData(width, height)
    let any = false
    for (let at = 0; at < pixels.data.length; at += 4) {
      const value = pixels.data[at + 3]
      if (value) any = true
      grey.data[at] = value
      grey.data[at + 1] = value
      grey.data[at + 2] = value
      grey.data[at + 3] = 255
    }
    if (!any) return ''
    context.putImageData(grey, 0, 0)
    return out.toDataURL('image/png').split(',', 2)[1]
  }
}

/** The brightness of each pixel of an image, 0..100 (Rec. 709, as the core's luma). */
export function lumaOf(data: ImageData): Float32Array {
  const out = new Float32Array(data.width * data.height)
  const pixels = data.data
  for (let index = 0, at = 0; index < out.length; index += 1, at += 4) {
    out[index] = ((0.2126 * pixels[at] + 0.7152 * pixels[at + 1] + 0.0722 * pixels[at + 2]) / 255) * 100
  }
  return out
}

/** A gradient or brightness mask as 0..1 per pixel of a width × height grid; brush masks are
 * drawn from their own canvas. `luma` is the picture's brightness on that grid. */
export function plane(mask: Mask, width: number, height: number, luma: Float32Array | null): Float32Array {
  // A depth mask is read as a brightness one, on the depth (`luma` is then the depth, 0..100).
  const out = new Float32Array(width * height)
  if (mask.kind === 'gradient') {
    const x0 = mask.from[0] * width
    const y0 = mask.from[1] * height
    const dx = mask.to[0] * width - x0
    const dy = mask.to[1] * height - y0
    const length = Math.max(dx * dx + dy * dy, 1e-6)
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const t = ((y + 0.5 - y0) * dy + (x + 0.5 - x0) * dx) / length
        out[y * width + x] = 1 - smoothstep(0, 1, t)
      }
    }
  } else if ((mask.kind === 'luminance' || mask.kind === 'depth') && luma) {
    const { from, to, soft } = mask
    for (let index = 0; index < out.length; index += 1) {
      const value = luma[index]
      out[index] = soft === 0 ? (value >= from && value <= to ? 1 : 0) : smoothstep(from - soft, from, value) * (1 - smoothstep(to, to + soft, value))
    }
  }
  if (mask.invert) for (let index = 0; index < out.length; index += 1) out[index] = 1 - out[index]
  return out
}

/** A plane drawn into a canvas in the mask's colour, its alpha the coverage. */
export function paintPlane(canvas: HTMLCanvasElement, values: Float32Array, width: number, height: number, colour: [number, number, number]) {
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')!
  const data = context.createImageData(width, height)
  for (let index = 0, at = 0; index < values.length; index += 1, at += 4) {
    data.data[at] = colour[0]
    data.data[at + 1] = colour[1]
    data.data[at + 2] = colour[2]
    data.data[at + 3] = Math.round(Math.min(1, Math.max(0, values[index])) * 255)
  }
  context.putImageData(data, 0, 0)
}

export const meanOf = (values: Float32Array) => {
  let sum = 0
  for (let index = 0; index < values.length; index += 1) sum += values[index]
  return values.length ? sum / values.length : 0
}

/** The colour of the --mask token as RGB 0..255, read from the page. */
export function maskColour(): [number, number, number] {
  const probe = document.createElement('i')
  probe.style.color = 'hsl(var(--mask))'
  document.body.appendChild(probe)
  const found = getComputedStyle(probe).color.match(/\d+(\.\d+)?/g)?.map(Number) ?? [235, 71, 71]
  probe.remove()
  return [found[0], found[1], found[2]]
}
