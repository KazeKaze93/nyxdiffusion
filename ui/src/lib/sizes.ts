/** The size of a picture: its shape, the sides changed together, and the sizes a model is made for. */

export interface Size {
  width: number
  height: number
}
/** The shape held while a side is changed, and the size it was last put to: a size that came from
 * elsewhere since (another model, a recipe) has a shape of its own, which is then the one held. */
export interface Held extends Size {
  ratio: number
}
type Limits = { width?: number[]; height?: number[] }

/** Sides go in steps of this. */
const STEP = 8
export const RATIOS = ['1:1', '4:5', '3:4', '2:3', '9:16', '5:4', '4:3', '3:2', '16:9', '2:1'] as const

export const ratioOf = (name: string) => {
  const [width, height] = name.split(':').map(Number)
  return width / height
}

const within = (value: number, limits: number[] | undefined, step = STEP) => {
  const rounded = Math.round(value / step) * step
  return limits ? Math.min(limits[1], Math.max(limits[0], rounded)) : Math.max(step, rounded)
}

/** The name of a size's shape, or '' when it is none of the usual ones (a side rounded to a step is). */
export function ratioName({ width, height }: Size): string {
  const own = width / height
  return RATIOS.find((name) => Math.abs(own / ratioOf(name) - 1) < 0.015) ?? ''
}

/** A shape at about as many pixels as the size has. */
export function inRatio(size: Size, ratio: number, limits: Limits = {}): Size {
  const area = size.width * size.height
  return { width: within(Math.sqrt(area * ratio), limits.width), height: within(Math.sqrt(area / ratio), limits.height) }
}

export const hold = ({ width, height }: Size): Held => ({ width, height, ratio: width / height })

/** One side changed with the shape held: the other side goes with it. */
export function alongside(held: Held, now: Size, side: 'width' | 'height', value: number, limits: Limits = {}): Held {
  const ratio = held.width === now.width && held.height === now.height ? held.ratio : now.width / now.height
  return side === 'width'
    ? { width: value, height: within(value / ratio, limits.height), ratio }
    : { width: within(value * ratio, limits.width), height: value, ratio }
}

/** SDXL was trained on these (the wide and high ones of its paper's list that are used most). */
const SDXL: [number, number][] = [
  [1024, 1024], [896, 1152], [832, 1216], [768, 1344], [1152, 896], [1216, 832], [1344, 768],
]
const SD15: [number, number][] = [[512, 512], [512, 640], [512, 768], [640, 512], [768, 512]]

/** The sizes a model is made for, its own first: `own` what its family or its owner gives it,
 * `base` the kind of checkpoint as the index names it. Empty when nothing is known of it. */
export function recommended(base: string, own: Size | null, limits: Limits = {}): Size[] {
  const sizes: Size[] = own ? [own] : []
  const list = base === 'SDXL' ? SDXL : base === 'SD 1.5' ? SD15 : null
  if (list) sizes.push(...list.map(([width, height]) => ({ width, height })))
  else if (own) {
    // A family has one size of its own: other shapes of as many pixels, in steps of 64.
    const area = own.width * own.height
    for (const name of ['1:1', '3:4', '2:3', '9:16', '4:3', '3:2', '16:9']) {
      sizes.push({ width: within(Math.sqrt(area * ratioOf(name)), limits.width, 64), height: within(Math.sqrt(area / ratioOf(name)), limits.height, 64) })
    }
  }
  return sizes.filter((size, index) => sizes.findIndex((one) => one.width === size.width && one.height === size.height) === index)
}
