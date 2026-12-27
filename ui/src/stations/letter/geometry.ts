import { painted } from './regionKinds'
import type { BubbleShape, BubbleTail, BubbleTemplate, Pin, Region, Shape } from './types'

/** Areas that carry no text: they are told apart by their kind alone. */
export const textless = (region: Region) => region.kind === 'keepout' || painted(region.kind)

export type Box = [number, number, number, number]

/** The box around what shapes paint, in image pixels: [x0, y0, x1, y1]; null if they paint nothing. */
export function boxOf(shapes: Shape[]): Box | null {
  let box: Box | null = null
  for (const shape of shapes) {
    if (shape.type === 'erase') continue
    const pad = shape.type === 'stroke' ? shape.width / 2 : 0
    for (const [x, y] of shape.points) {
      box = box
        ? [Math.min(box[0], x - pad), Math.min(box[1], y - pad), Math.max(box[2], x + pad), Math.max(box[3], y + pad)]
        : [x - pad, y - pad, x + pad, y + pad]
    }
  }
  return box
}

const TAIL_ANGLES: Record<Exclude<BubbleTail, 'none'>, number> = {
  right: 0,
  'down-right': 45,
  down: 90,
  'down-left': 135,
  left: 180,
  'up-left': 225,
  up: 270,
  'up-right': 315,
}

/** How far the outline of a shape stands from the middle, at an angle, as a share of the oval. */
function radius(shape: BubbleShape, angle: number, step: number) {
  if (shape === 'cloud' || shape === 'thought') return 0.9 + 0.1 * Math.abs(Math.sin(4.5 * angle))
  if (shape === 'burst') return step % 2 === 0 ? 1 : 0.74
  if (shape === 'wavy') return 1 + 0.05 * Math.sin(16 * angle)
  // A shout drawn fast: spikes of uneven length, the same every time the shape is drawn.
  if (shape === 'jagged') return step % 2 === 0 ? 1 + 0.25 * noise(step) : 0.88
  return 1
}

/** A number from 0 to 1 that is the same for the same index every time: shapes drawn "at random" must not change under the hand. */
function noise(index: number) {
  return Math.abs((Math.sin(index * 12.9898) * 43758.5453) % 1)
}

/** How many drips hang from a dripping bubble. */
const DRIPS = 8

/** How many points a bubble template's outline is drawn with. */
const OUTLINE_STEPS: Partial<Record<BubbleShape, number>> = { burst: 28, jagged: 44, wavy: 160 }

/** The outline of a bubble template in its box: the body, and its tail as shapes of their own
 * (the server joins everything an area is made of into one outline). */
export function bubbleShapes(template: BubbleTemplate): Shape[] {
  const [x0, y0, x1, y1] = template.box
  const cx = (x0 + x1) / 2
  const cy = (y0 + y1) / 2
  // A tail to a point is worked out unturned, toward the point turned back: turned with the rest, it ends on the point.
  const tip = template.tip ? turned([template.tip], cx, cy, -(template.angle ?? 0), 1)[0] : null
  const rx = Math.max(4, (x1 - x0) / 2)
  const ry = Math.max(4, (y1 - y0) / 2)
  const point = (x: number, y: number): [number, number] => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]
  let body: [number, number][]
  if (template.shape === 'torn') {
    // A box torn along its edges: every other point pushed out by a spike of uneven length, the same every time.
    body = []
    const size = Math.min(rx, ry)
    const corners: [number, number][] = [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ]
    let counter = 0
    for (let side = 0; side < 4; side += 1) {
      const [ax, ay] = corners[side]
      const [bx, by] = corners[(side + 1) % 4]
      const length = Math.hypot(bx - ax, by - ay)
      const nx = (by - ay) / length
      const ny = -(bx - ax) / length
      const count = Math.max(2, Math.round(length / (0.22 * size + 6)))
      for (let index = 0; index < count; index += 1) {
        const push = index % 2 === 0 ? size * (0.03 + 0.14 * noise(counter)) : -size * 0.03 * noise(counter + 50)
        counter += 1
        const t = index / count
        body.push(point(ax + (bx - ax) * t + nx * push, ay + (by - ay) * t + ny * push))
      }
    }
  } else if (template.shape === 'box' || template.shape === 'message' || template.shape === 'label') {
    // A box with rounded corners; a phone message's are rounder, a label's nearly square.
    const r = (template.shape === 'message' ? 0.8 : template.shape === 'label' ? 0.06 : 0.22) * Math.min(rx, ry)
    body = []
    const corners: [number, number, number][] = [
      [x1 - r, y0 + r, -90],
      [x1 - r, y1 - r, 0],
      [x0 + r, y1 - r, 90],
      [x0 + r, y0 + r, 180],
    ]
    for (const [px, py, from] of corners) {
      for (let step = 0; step <= 6; step += 1) {
        const angle = ((from + (90 * step) / 6) * Math.PI) / 180
        body.push(point(px + r * Math.cos(angle), py + r * Math.sin(angle)))
      }
    }
  } else {
    const steps = OUTLINE_STEPS[template.shape] ?? 72
    body = []
    for (let step = 0; step < steps; step += 1) {
      const angle = (2 * Math.PI * step) / steps
      const far = radius(template.shape, angle, step)
      body.push(point(cx + rx * far * Math.cos(angle), cy + ry * far * Math.sin(angle)))
    }
  }
  const shapes: Shape[] = [{ type: 'polygon', points: body }]
  if (template.shape === 'drip') {
    // Drips hang from the underside, each a neck with a round end; the same every time the shape is drawn.
    for (let index = 0; index < DRIPS; index += 1) {
      const turn = ((25 + (130 * index) / (DRIPS - 1)) * Math.PI) / 180
      const x = cx + 0.92 * rx * Math.cos(turn)
      const y = cy + 0.92 * ry * Math.sin(turn)
      const length = ry * (0.2 + 0.5 * noise(index))
      const wide = Math.max(3, 0.12 * Math.min(rx, ry))
      const dripPoints: [number, number][] = [point(x - wide * 0.4, y - wide), point(x + wide * 0.4, y - wide), point(x + wide * 0.4, y + length)]
      for (let step = 0; step <= 8; step += 1) {
        const angle = (Math.PI * step) / 8
        dripPoints.push(point(x + wide * 0.7 * Math.cos(angle), y + length + wide * 0.9 * Math.sin(angle)))
      }
      dripPoints.push(point(x - wide * 0.4, y + length))
      shapes.push({ type: 'polygon', points: dripPoints })
    }
  }
  if (template.shape === 'message' && template.tail !== 'none') {
    // A phone message has a hook at its lower corner, on the side the tail points to.
    const side = template.tail.endsWith('left') || template.tail === 'left' ? -1 : 1
    const r = 0.8 * Math.min(rx, ry)
    shapes.push({
      type: 'polygon',
      points: [point(cx + side * (rx - 0.9 * r), y1 - 0.6 * r), point(cx + side * (rx + 0.45 * r), y1 + 0.3 * r), point(cx + side * (rx - 2 * r), y1)],
    })
  } else if (template.shape === 'label' && template.tail !== 'none') {
    // A label points with an arrow: a shaft and a head in one piece, leaving the box's edge.
    const turn = tip ? Math.atan2(tip[1] - cy, tip[0] - cx) : (TAIL_ANGLES[template.tail] * Math.PI) / 180
    const dx = Math.cos(turn)
    const dy = Math.sin(turn)
    const size = Math.min(rx, ry)
    const reach = Math.min(Math.abs(dx) > 1e-6 ? rx / Math.abs(dx) : 1e9, Math.abs(dy) > 1e-6 ? ry / Math.abs(dy) : 1e9)
    const shaft = 0.2 * size
    const head = 0.7 * size
    const headLength = 0.6 * size
    const along = (far: number, side: number): [number, number] => point(cx + dx * far - dy * side, cy + dy * far + dx * side)
    const end = tip ? Math.max(reach + headLength, Math.hypot(tip[0] - cx, tip[1] - cy)) : reach + 1.8 * size
    const neck = end - headLength
    shapes.push({
      type: 'polygon',
      points: [
        along(reach - 0.1 * size, shaft / 2),
        along(neck, shaft / 2),
        along(neck, head / 2),
        along(end, 0),
        along(neck, -head / 2),
        along(neck, -shaft / 2),
        along(reach - 0.1 * size, -shaft / 2),
      ],
    })
  } else if (template.tail !== 'none' && template.shape !== 'soft' && tip) {
    // To a point: the base on the body, on the side that faces the point, and the end on it.
    const angle = Math.atan2((tip[1] - cy) / ry, (tip[0] - cx) / rx)
    const at = (far: number, turn: number) => point(cx + rx * far * Math.cos(angle + turn), cy + ry * far * Math.sin(angle + turn))
    if (template.shape === 'thought') {
      // Small bubbles along the way, smaller toward the point.
      const [ex, ey] = at(1, 0)
      for (const [share, size] of [
        [0.35, 0.16],
        [0.7, 0.1],
      ]) {
        const px = ex + (tip[0] - ex) * share
        const py = ey + (tip[1] - ey) * share
        const r = size * Math.min(rx, ry)
        const dots: [number, number][] = []
        for (let step = 0; step < 16; step += 1) {
          dots.push(point(px + r * Math.cos((Math.PI * step) / 8), py + r * Math.sin((Math.PI * step) / 8)))
        }
        shapes.push({ type: 'polygon', points: dots })
      }
    } else {
      shapes.push({ type: 'polygon', points: [at(0.8, -0.24), point(tip[0], tip[1]), at(0.8, 0.24)] })
    }
  } else if (template.tail !== 'none' && template.shape !== 'soft') {
    const angle = (TAIL_ANGLES[template.tail] * Math.PI) / 180
    const at = (far: number, turn: number) => point(cx + rx * far * Math.cos(angle + turn), cy + ry * far * Math.sin(angle + turn))
    if (template.shape === 'thought') {
      // A thought trails off in small bubbles instead of pointing.
      for (const [far, size] of [
        [1.22, 0.16],
        [1.5, 0.1],
      ]) {
        const [px, py] = at(far, 0)
        const r = size * Math.min(rx, ry)
        const dots: [number, number][] = []
        for (let step = 0; step < 16; step += 1) {
          dots.push(point(px + r * Math.cos((Math.PI * step) / 8), py + r * Math.sin((Math.PI * step) / 8)))
        }
        shapes.push({ type: 'polygon', points: dots })
      }
    } else {
      shapes.push({ type: 'polygon', points: [at(0.8, -0.24), at(1.5, 0.08), at(0.8, 0.24)] })
    }
  }
  const angle = template.angle ?? 0
  return angle ? shapes.map((shape) => ({ ...shape, points: turned(shape.points, cx, cy, angle, 1) })) : shapes
}

/** Where a template's tail ends, in image pixels, for the handle that drags it; null for a bubble with no tail to drag. */
export function tailEnd(template: BubbleTemplate): [number, number] | null {
  if (template.tail === 'none' || template.shape === 'soft' || template.shape === 'message') return null
  if (template.tip) return template.tip
  const [x0, y0, x1, y1] = template.box
  const cx = (x0 + x1) / 2
  const cy = (y0 + y1) / 2
  const rx = Math.max(4, (x1 - x0) / 2)
  const ry = Math.max(4, (y1 - y0) / 2)
  const angle = (TAIL_ANGLES[template.tail] * Math.PI) / 180
  const far = template.shape === 'label' ? 1 + (1.8 * Math.min(rx, ry)) / Math.max(rx, ry) : 1.5
  const end: [number, number] = [cx + rx * far * Math.cos(angle), cy + ry * far * Math.sin(angle)]
  return turned([end], cx, cy, template.angle ?? 0, 1)[0]
}

/** The body an area is moved, resized and turned by: a template bubble's own box and tilt,
 * without its tail; the box around everything else. */
export function bodyOf(region: Region): { box: Box; angle: number } | null {
  if (region.template) return { box: region.template.box, angle: region.template.angle ?? 0 }
  const box = boxOf(region.shapes)
  return box && { box, angle: 0 }
}

/** What was painted on a bubble made from a template beyond its own outline: strokes, and rubbing out. */
export function extraShapes(region: Region): Shape[] {
  return region.template ? region.shapes.slice(bubbleShapes(region.template).length) : []
}

export type Side = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

/** The least a side of a body can be dragged down to, in image pixels. */
const LEAST = 16

/** A body with one of its sides or corners dragged by (dx, dy): the opposite one stays where it
 * is, whichever way the body is turned. `even`: its proportions stay. */
export function draggedBox(box: Box, angle: number, side: Side, dx: number, dy: number, even: boolean): Box {
  const turn = (-angle * Math.PI) / 180
  const along = dx * Math.cos(turn) - dy * Math.sin(turn)
  const across = dx * Math.sin(turn) + dy * Math.cos(turn)
  const wide = box[2] - box[0]
  const tall = box[3] - box[1]
  const east = side.includes('e') ? 1 : side.includes('w') ? -1 : 0
  const south = side.includes('s') ? 1 : side.includes('n') ? -1 : 0
  let width = east ? Math.max(LEAST, wide + east * along) : wide
  let height = south ? Math.max(LEAST, tall + south * across) : tall
  if (even) {
    const factor = east && south ? Math.max(width / wide, height / tall) : east ? width / wide : height / tall
    width = wide * factor
    height = tall * factor
  }
  // The middle goes half of what was added, toward the side dragged, in the body's own directions.
  const cx = (box[0] + box[2]) / 2
  const cy = (box[1] + box[3]) / 2
  const [mx, my] = turned([[cx + (east * (width - wide)) / 2, cy + (south * (height - tall)) / 2]], cx, cy, angle, 1)[0]
  return [mx - width / 2, my - height / 2, mx + width / 2, my + height / 2]
}

/** An area brought from the body it has into another box: what is painted on it goes along. */
export function fitted(region: Region, box: Box): Partial<Region> {
  const from = bodyOf(region)
  if (!from) return {}
  const [x0, y0, x1, y1] = from.box
  const sx = (box[2] - box[0]) / Math.max(1, x1 - x0)
  const sy = (box[3] - box[1]) / Math.max(1, y1 - y0)
  const round = (value: number) => Math.round(value * 10) / 10
  const brought = (shape: Shape): Shape => {
    const points = shape.points.map(([x, y]) => [round(box[0] + (x - x0) * sx), round(box[1] + (y - y0) * sy)] as [number, number])
    return shape.type === 'polygon' ? { ...shape, points } : { ...shape, points, width: Math.max(2, shape.width * Math.sqrt(sx * sy)) }
  }
  if (!region.template) return { shapes: region.shapes.map(brought) }
  const template = { ...region.template, box }
  return { template, shapes: [...bubbleShapes(template), ...extraShapes(region).map(brought)] }
}

/** A bubble's template with its tail led to a point, or with none when the point is in the bubble. */
export function tailTo(template: BubbleTemplate, tip: [number, number] | null): BubbleTemplate {
  const [x0, y0, x1, y1] = template.box
  const cx = (x0 + x1) / 2
  const cy = (y0 + y1) / 2
  const { tip: _, ...rest } = template
  if (!tip) return { ...rest, tail: 'none' }
  const [x, y] = turned([tip], cx, cy, -(template.angle ?? 0), 1)[0]
  if (Math.hypot((x - cx) / Math.max(4, (x1 - x0) / 2), (y - cy) / Math.max(4, (y1 - y0) / 2)) <= 1) return { ...rest, tail: 'none' }
  // The side it leaves by, for the shapes whose tail knows only sides.
  const angle = ((Math.atan2(y - cy, x - cx) * 180) / Math.PI + 360) % 360
  const sides = Object.entries(TAIL_ANGLES) as [Exclude<BubbleTail, 'none'>, number][]
  const away = (side: number) => Math.min(Math.abs(side - angle), 360 - Math.abs(side - angle))
  const tail = sides.reduce((best, side) => (away(side[1]) < away(best[1]) ? side : best))[0]
  return { ...rest, tail, tip }
}

/** Where the handle that pulls a tail out of a bubble stands: just under its body, left of the middle. */
export function tailStart(template: BubbleTemplate): [number, number] | null {
  if (template.tail !== 'none' || template.shape === 'soft' || template.shape === 'message') return null
  const [x0, y0, x1, y1] = template.box
  return turned([[x0 + (x1 - x0) * 0.3, y1]], (x0 + x1) / 2, (y0 + y1) / 2, template.angle ?? 0, 1)[0]
}

/** Points turned clockwise by an angle in degrees about a middle, and moved away from it by a factor. */
export function turned(points: [number, number][], cx: number, cy: number, angle: number, factor: number): [number, number][] {
  const cos = Math.cos((angle * Math.PI) / 180) * factor
  const sin = Math.sin((angle * Math.PI) / 180) * factor
  return points.map(([x, y]) => [
    Math.round((cx + (x - cx) * cos - (y - cy) * sin) * 10) / 10,
    Math.round((cy + (x - cx) * sin + (y - cy) * cos) * 10) / 10,
  ])
}

export type KnobSide = 'top' | 'bottom' | 'right' | 'left'

/** Where a frame's turn knob goes, so that it can always be reached; null for a frame without one.
 *
 * Why: a knob at a fixed place fails in two ways. A frame near an edge of the canvas pushes it
 * out of sight (over the top bar), and a frame under another one puts it on the neighbour, where
 * a press takes hold of the wrong thing. Turning is worked out from the frame's middle, so the
 * knob does the same job from any side: it only needs one where it is seen and stands on nothing else.
 *
 * Everything is in screen pixels relative to the picture. `angle` is the frame's rotation as
 * CSS draws it (degrees, clockwise). `knobReach` is how far the knob's middle stands from the
 * frame's edge; 0 or less means the frame has no knob. `viewport` is the part of the canvas
 * that can be seen; `obstacles` are the boxes of the other frames and of the bubbles found. */
export function placeKnob(args: {
  center: [number, number]
  size: [number, number]
  angle: number
  knobReach: number
  viewport: { left: number; top: number; right: number; bottom: number }
  obstacles: Array<[number, number, number, number]>
  margin: number
}): KnobSide | null {
  const { center, size, angle, knobReach, viewport, obstacles, margin } = args
  const halfWide = size[0] / 2
  const halfTall = size[1] / 2
  // A place given in the frame's own directions, as it lands on the picture once the frame is turned.
  const at = (x: number, y: number) => turned([[center[0] + x, center[1] + y]], center[0], center[1], angle, 1)[0]
  const inside = (box: Box) => box[0] >= viewport.left && box[1] >= viewport.top && box[2] <= viewport.right && box[3] <= viewport.bottom
  const clear = (box: Box) =>
    !obstacles.some((other) => box[0] < other[2] + margin && other[0] - margin < box[2] && box[1] < other[3] + margin && other[1] - margin < box[3])
  if (knobReach <= 0) return null
  // The knob with its stem: from the frame's edge out to the knob, which is 20 pixels across.
  const reach = (edge: [number, number], middle: [number, number]): Box => [
    Math.min(edge[0], middle[0]) - 10,
    Math.min(edge[1], middle[1]) - 10,
    Math.max(edge[0], middle[0]) + 10,
    Math.max(edge[1], middle[1]) + 10,
  ]
  const sides: [KnobSide, Box][] = [
    ['top', reach(at(0, -halfTall), at(0, -halfTall - knobReach))],
    ['bottom', reach(at(0, halfTall), at(0, halfTall + knobReach))],
    ['right', reach(at(halfWide, 0), at(halfWide + knobReach, 0))],
    ['left', reach(at(-halfWide, 0), at(-halfWide - knobReach, 0))],
  ]
  return (sides.find(([, box]) => inside(box) && clear(box)) ?? sides.find(([, box]) => inside(box)))?.[0] ?? 'top'
}

export const BUBBLE_SHAPES: BubbleShape[] = ['oval', 'box', 'label', 'torn', 'message', 'soft', 'cloud', 'burst', 'thought', 'wavy', 'jagged', 'drip']

/** What is placed by hand on a picture. */
export interface Placed {
  pins: Record<string, Pin>
  regions: Region[]
}

/** Where a thing goes: its points, and how many times larger it gets. */
export interface Move {
  point: (at: [number, number]) => [number, number]
  by: number
}

/** What was placed on a picture, each thing moved by itself: `where` is asked with the box a thing
 * takes up, or a point for one that has a middle alone; null for one placed by the server, of which
 * only the size was set. */
export function movedTo(places: Placed, where: (box: Box | null) => Move): Placed {
  const round = ([x, y]: [number, number]): [number, number] => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]
  return {
    pins: Object.fromEntries(
      Object.entries(places.pins).map(([key, pin]) => {
        const { cx, cy, size } = pin
        const move = where(cx === undefined || cy === undefined ? null : [cx, cy, cx, cy])
        const [x, y] = move.point([cx ?? 0, cy ?? 0])
        return [key, { ...pin, ...(cx === undefined ? {} : { cx: x }), ...(cy === undefined ? {} : { cy: y }), ...(size === undefined ? {} : { size: Math.round(size * move.by) }) }]
      }),
    ),
    regions: places.regions.map((region) => {
      const { template } = region
      const { point: to, by } = where(template?.box ?? boxOf(region.shapes))
      const point = (at: [number, number]) => round(to(at))
      const shape = (one: Shape): Shape => ({ ...one, points: one.points.map(point), ...(one.type === 'polygon' ? {} : { width: one.width * by }) }) as Shape
      const box = template && ([...point([template.box[0], template.box[1]]), ...point([template.box[2], template.box[3]])] as [number, number, number, number])
      return {
        ...region,
        shapes: region.shapes.map(shape),
        ...(template && box ? { template: { ...template, box, ...(template.tip ? { tip: point(template.tip) } : {}) } } : {}),
      }
    }),
  }
}

/** What was placed on a picture, for the same picture larger or smaller (hires fix): each place where it stood in it. */
export function scaledTo(places: Placed, fx: number, fy: number): Placed {
  const move: Move = { point: ([x, y]) => [x * fx, y * fy], by: Math.sqrt(fx * fy) }
  return movedTo(places, () => move)
}
