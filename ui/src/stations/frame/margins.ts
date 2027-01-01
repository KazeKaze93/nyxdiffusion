import { LEAST, straightenedSize, turnedSize, type Crop, type Frame, type Size } from './geometry'

/* Even margins round a thing in Crop: the box of the subject, found by the engine or moved by hand,
 * and the crop laid round it. */

/** [left, top, right, bottom] in shares of the straightened picture. */
export type Box = [number, number, number, number]
type Way = Pick<Frame, 'flip_x' | 'flip_y' | 'turns' | 'angle'>

/** The subject where it was set: its box in the picture as it was framed then. Kept so, and worked out
 * for the frame of now each time: a box carried from angle to angle would grow with each of them. */
export interface Subject {
  box: Box
  way: Way
  /** What found it; 'hand' once it was moved. */
  by: string
}

export interface Margins {
  on: boolean
  /** Per cent of the longer side of the subject, the same on all four sides. */
  margin: number
  past: 'stop' | 'fill'
  colour: string
}
export const MARGINS: Margins = { on: false, margin: 10, past: 'stop', colour: '#ffffff' }
export const MOST_MARGIN = 50

const KEPT = 'nyxdiffusion.cropMargins'
/** The margins last set: the next picture begins with them. */
export function keptMargins(): Margins {
  try {
    const kept = JSON.parse(localStorage.getItem(KEPT) ?? 'null') as Partial<Margins> | null
    return {
      on: kept?.on === true,
      margin: typeof kept?.margin === 'number' && kept.margin >= 0 && kept.margin <= MOST_MARGIN ? kept.margin : MARGINS.margin,
      past: kept?.past === 'fill' ? 'fill' : 'stop',
      colour: /^#[0-9a-f]{6}$/i.test(kept?.colour ?? '') ? kept!.colour! : MARGINS.colour,
    }
  } catch {
    return MARGINS
  }
}
export const keepMargins = (margins: Margins) => localStorage.setItem(KEPT, JSON.stringify(margins))

export const wayOf = ({ flip_x, flip_y, turns, angle }: Frame): Way => ({ flip_x, flip_y, turns, angle })

type Point = [number, number]
/** A point of the picture as it is, where it lands in the straightened one; both in shares. */
function landed(size: Size, way: Way, [px, py]: Point): Point {
  let x = (way.flip_x ? 1 - px : px) * size.width
  let y = (way.flip_y ? 1 - py : py) * size.height
  let now = size
  for (let turn = 0; turn < way.turns; turn += 1) {
    ;[x, y] = [now.height - y, x]
    now = { width: now.height, height: now.width }
  }
  const base = straightenedSize(now, way.angle)
  const turn = (way.angle * Math.PI) / 180
  const [dx, dy] = [x - now.width / 2, y - now.height / 2]
  return [(dx * Math.cos(turn) - dy * Math.sin(turn)) / base.width + 0.5, (dx * Math.sin(turn) + dy * Math.cos(turn)) / base.height + 0.5]
}
/** The way back. */
function lifted(size: Size, way: Way, [px, py]: Point): Point {
  let now = turnedSize(size, way.turns)
  const base = straightenedSize(now, way.angle)
  const turn = (-way.angle * Math.PI) / 180
  const [dx, dy] = [(px - 0.5) * base.width, (py - 0.5) * base.height]
  let x = dx * Math.cos(turn) - dy * Math.sin(turn) + now.width / 2
  let y = dx * Math.sin(turn) + dy * Math.cos(turn) + now.height / 2
  for (let back = 0; back < way.turns; back += 1) {
    ;[x, y] = [y, now.width - x]
    now = { width: now.height, height: now.width }
  }
  x /= size.width
  y /= size.height
  return [way.flip_x ? 1 - x : x, way.flip_y ? 1 - y : y]
}

const inside = (value: number) => Math.min(1, Math.max(0, value))

/** Where the subject stands in the picture framed as `frame`. */
export function boxNow(size: Size, subject: Subject, frame: Frame): Box {
  const [x0, y0, x1, y1] = subject.box
  const way = wayOf(frame)
  if (JSON.stringify(way) === JSON.stringify(subject.way)) return subject.box
  const points = ([[x0, y0], [x1, y0], [x0, y1], [x1, y1]] as Point[]).map((point) => landed(size, way, lifted(size, subject.way, point)))
  const across = points.map((point) => point[0])
  const down = points.map((point) => point[1])
  return [inside(Math.min(...across)), inside(Math.min(...down)), inside(Math.max(...across)), inside(Math.max(...down))]
}

/** The crop round the subject with the margin on every side, grown to the ratio (width / height) when
 * there is one. With a colour it lies just so, past the edge too; without, it stops there: in Free the
 * margin of that side is smaller, with a ratio the crop moves and then shrinks. */
export function withMargins(base: Size, box: Box, { margin, past }: Pick<Margins, 'margin' | 'past'>, ratio: number | null): Crop {
  const [x0, y0, x1, y1] = [box[0] * base.width, box[1] * base.height, box[2] * base.width, box[3] * base.height]
  const room = (Math.max(x1 - x0, y1 - y0) * margin) / 100
  let width = Math.max(x1 - x0 + 2 * room, Math.min(LEAST, base.width))
  let height = Math.max(y1 - y0 + 2 * room, Math.min(LEAST, base.height))
  const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2]
  const shares = (left: number, top: number): Crop => [left / base.width, top / base.height, width / base.width, height / base.height]
  if (ratio === null) {
    if (past === 'fill') return shares(cx - width / 2, cy - height / 2)
    const side = (middle: number, span: number, whole: number, least: number): [number, number] => {
      const from = Math.max(0, middle - span / 2)
      const to = Math.min(whole, middle + span / 2)
      if (to - from >= least) return [from, to - from]
      return [Math.min(from, whole - least), least]
    }
    const [left, wide] = side(cx, width, base.width, Math.min(LEAST, base.width))
    const [top, high] = side(cy, height, base.height, Math.min(LEAST, base.height))
    width = wide
    height = high
    return shares(left, top)
  }
  if (width / height > ratio) height = width / ratio
  else width = height * ratio
  if (past === 'fill') return shares(cx - width / 2, cy - height / 2)
  const shrink = Math.min(1, base.width / width, base.height / height)
  width *= shrink
  height *= shrink
  const kept = (at: number, span: number, whole: number) => Math.min(Math.max(at, 0), whole - span)
  // A subject taller than the crop keeps its top: heads.
  return shares(kept(cx - width / 2, width, base.width), kept(y1 - y0 > height ? y0 : cy - height / 2, height, base.height))
}

/** The least share of the picture the box of a subject keeps. */
const THIN = 0.01
/** The box with one of its sides or corners dragged by (dx, dy) in shares, or moved whole. */
export function pulled(box: Box, handle: string, dx: number, dy: number): Box {
  let [x0, y0, x1, y1] = box
  if (handle === 'move') {
    const [mx, my] = [Math.min(Math.max(dx, -x0), 1 - x1), Math.min(Math.max(dy, -y0), 1 - y1)]
    return [x0 + mx, y0 + my, x1 + mx, y1 + my]
  }
  if (handle.includes('w')) x0 = Math.min(Math.max(x0 + dx, 0), x1 - THIN)
  if (handle.includes('e')) x1 = Math.max(Math.min(x1 + dx, 1), x0 + THIN)
  if (handle.includes('n')) y0 = Math.min(Math.max(y0 + dy, 0), y1 - THIN)
  if (handle.includes('s')) y1 = Math.max(Math.min(y1 + dy, 1), y0 + THIN)
  return [x0, y0, x1, y1]
}
