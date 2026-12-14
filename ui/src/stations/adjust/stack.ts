/* Adjust's stack as the page holds it (handoff 18 §2): the same JSON the core takes, with an id
 * on each part that only the page knows. Steps are written in the canonical order and hold only
 * what differs from neutral; a step that is all neutral is left out. */

export type Channel = 'all' | 'r' | 'g' | 'b'
export const CHANNELS: Channel[] = ['all', 'r', 'g', 'b']

export interface Level {
  black: number
  gamma: number
  white: number
  out_black: number
  out_white: number
}
export type Point = [number, number]
export type HslRange = 'red' | 'orange' | 'yellow' | 'green' | 'aqua' | 'blue' | 'purple' | 'magenta'
export const RANGES: HslRange[] = ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta']
export const RANGE_CENTRES: Record<HslRange, number> = { red: 0, orange: 30, yellow: 60, green: 120, aqua: 180, blue: 220, purple: 270, magenta: 310 }
export type HslField = 'hue' | 'saturation' | 'lightness'

/** A step of the stack: its op, whether it is on, and its settings. */
export type Step = { op: string; on?: boolean } & Record<string, unknown>

export type MaskKind = 'brush' | 'gradient' | 'luminance' | 'depth'
export interface BrushMask {
  kind: 'brush'
  invert?: boolean
  /** A PNG, a quarter of the picture each way, as base64; '' for nothing painted. */
  map: string
}
export interface GradientMask {
  kind: 'gradient'
  invert?: boolean
  from: Point
  to: Point
}
export interface LuminanceMask {
  kind: 'luminance'
  invert?: boolean
  from: number
  to: number
  soft: number
}
/** By the picture's depth (0 far, 100 near), as the brightness mask is by its brightness. */
export interface DepthMask {
  kind: 'depth'
  invert?: boolean
  from: number
  to: number
  soft: number
}
export type Mask = BrushMask | GradientMask | LuminanceMask | DepthMask

export const PART_SLIDERS = ['brightness', 'contrast', 'temperature', 'tint', 'saturation', 'clarity', 'sharpen', 'fine_detail'] as const
export type PartSlider = (typeof PART_SLIDERS)[number]

export interface Part {
  /** The page's own name for the part, never sent. */
  id: string
  name: string
  on: boolean
  mask: Mask
  adjust: Partial<Record<PartSlider, number>>
}

export interface Stack {
  v: 1
  steps: Step[]
  parts: Part[]
}

export const MAX_PARTS = 8

export const empty = (): Stack => ({ v: 1, steps: [], parts: [] })

/** The canonical order of the steps (§2.3): a later iteration adds its op in its slot. */
export const SLOTS: Record<string, number> = {
  denoise: 10,
  jpeg: 11,
  white_balance: 20,
  levels: 30,
  haze: 31,
  curve: 32,
  hsl: 40,
  saturation: 41,
  split_toning: 42,
  lut: 43,
  colour_match: 44,
  gradient_map: 45,
  clarity: 50,
  sharpen: 51,
  fine_detail: 52,
  depth_of_field: 61,
  bloom: 70,
  glow: 71,
  vignette: 72,
  line_art: 74,
  halftone: 75,
  aberration: 80,
  grain: 81,
}

export const LEVEL_NEUTRAL: Level = { black: 0, gamma: 1, white: 255, out_black: 0, out_white: 255 }
export const CURVE_NEUTRAL: Point[] = [
  [0, 0],
  [255, 255],
]

/** The neutral value of each plain number setting, by op; what is not here is a nested one. */
export const NEUTRAL: Record<string, Record<string, number>> = {
  denoise: { luminance: 0, colour: 0 },
  jpeg: { amount: 0 },
  white_balance: { temperature: 0, tint: 0 },
  haze: { amount: 0 },
  saturation: { saturation: 0, vibrance: 0 },
  split_toning: { balance: 0 },
  lut: { strength: 100 },
  colour_match: { amount: 100, tone: 0 },
  gradient_map: { amount: 0 },
  clarity: { amount: 0 },
  sharpen: { amount: 0, radius: 1, edges: 0 },
  fine_detail: { amount: 0 },
  depth_of_field: { amount: 0, zone: 20 },
  bloom: { amount: 0, threshold: 80, spread: 40 },
  glow: { strength: 0, reach: 50, hue: 36, colour: 60, x: 0.5, y: 0.25 },
  vignette: { amount: 0, midpoint: 50, roundness: 0, feather: 50 },
  line_art: { amount: 0, detail: 50, width: 1, clean: 10, tones: 0, size: 6 },
  halftone: { amount: 0, size: 8, angle: 45 },
  aberration: { amount: 0 },
  grain: { amount: 0, size: 1, colour: 0 },
}
/** The starting value of each setting that is not a plain number, by op. */
export const START: Record<string, Record<string, unknown>> = {
  depth_of_field: { source: 'depth', near: false, focus: [0.5, 0.5], from: [0.5, 1], to: [0.5, 0] },
  gradient_map: {
    stops: [
      [0, '#000000'],
      [100, '#ffffff'],
    ],
  },
  halftone: { mode: 'mono', shape: 'dot' },
}
/** The setting whose 0 makes the whole step change nothing, by op (the others shape it only). */
const MAIN: Record<string, string> = { depth_of_field: 'amount', gradient_map: 'amount', line_art: 'amount', halftone: 'amount', jpeg: 'amount', haze: 'amount', sharpen: 'amount', bloom: 'amount', glow: 'strength', vignette: 'amount', aberration: 'amount', grain: 'amount' }

export const stepOf = (stack: Stack, op: string): Step | undefined => stack.steps.find((step) => step.op === op)

/** A number setting of a step, its neutral value when the step does not hold it. */
export function numberOf(stack: Stack, op: string, key: string): number {
  const value = stepOf(stack, op)?.[key]
  return typeof value === 'number' ? value : (NEUTRAL[op]?.[key] ?? 0)
}

/** A setting of a step that is not a plain number, its starting value when the step does not hold it. */
export const settingOf = <T,>(stack: Stack, op: string, key: string): T => (stepOf(stack, op)?.[key] ?? START[op]?.[key]) as T

/** Whether the stack needs the picture's depth: depth of field by depth, or a part by depth. */
export function needsDepth(stack: Stack): boolean {
  const step = stepOf(stack, 'depth_of_field')
  if (step && step.on !== false && stepChanges(step) && settingOf<string>(stack, 'depth_of_field', 'source') !== 'gradient') return true
  return stack.parts.some((part) => part.on && part.mask.kind === 'depth' && partChanges(part))
}

export const levelOf = (stack: Stack, channel: Channel): Level => ({
  ...LEVEL_NEUTRAL,
  ...(((stepOf(stack, 'levels')?.channels as Record<string, Partial<Level>> | undefined) ?? {})[channel] ?? {}),
})

export const curveOf = (stack: Stack, channel: Channel): Point[] =>
  ((stepOf(stack, 'curve')?.channels as Record<string, Point[]> | undefined) ?? {})[channel] ?? CURVE_NEUTRAL

export const hslOf = (stack: Stack, range: HslRange, field: HslField): number => {
  const ranges = (stepOf(stack, 'hsl')?.ranges as Record<string, Partial<Record<HslField, number>>> | undefined) ?? {}
  return ranges[range]?.[field] ?? 0
}

export const toneOf = (stack: Stack, which: 'shadows' | 'highlights'): { hue: number; amount: number } => {
  const tone = (stepOf(stack, 'split_toning')?.[which] as { hue?: number; amount?: number } | undefined) ?? {}
  return { hue: tone.hue ?? (which === 'shadows' ? 215 : 40), amount: tone.amount ?? 0 }
}

const straight = (points: Point[]) => points.every(([x, y]) => Math.abs(x - y) < 1e-6)
const sameLevel = (level: Partial<Level>) => (Object.keys(LEVEL_NEUTRAL) as (keyof Level)[]).every((key) => (level[key] ?? LEVEL_NEUTRAL[key]) === LEVEL_NEUTRAL[key])

/** A step as written: only what differs; null when nothing does. Its `on` is kept as it was. */
function compact(step: Step): Step | null {
  const { op, on } = step
  const kept: Record<string, unknown> = {}
  if (op === 'levels') {
    const channels: Record<string, Partial<Level>> = {}
    for (const [name, level] of Object.entries((step.channels as Record<string, Partial<Level>>) ?? {})) {
      if (!sameLevel(level)) channels[name] = { ...LEVEL_NEUTRAL, ...level }
    }
    if (Object.keys(channels).length) kept.channels = channels
  } else if (op === 'curve') {
    const channels: Record<string, Point[]> = {}
    for (const [name, points] of Object.entries((step.channels as Record<string, Point[]>) ?? {})) {
      if (!straight(points)) channels[name] = points
    }
    if (Object.keys(channels).length) kept.channels = channels
  } else if (op === 'hsl') {
    const ranges: Record<string, Partial<Record<HslField, number>>> = {}
    for (const [name, values] of Object.entries((step.ranges as Record<string, Partial<Record<HslField, number>>>) ?? {})) {
      const differs = Object.fromEntries(Object.entries(values).filter(([, value]) => value))
      if (Object.keys(differs).length) ranges[name] = differs
    }
    if (Object.keys(ranges).length) kept.ranges = ranges
  } else if (op === 'split_toning') {
    for (const which of ['shadows', 'highlights'] as const) {
      const tone = step[which] as { hue?: number; amount?: number } | undefined
      const start = which === 'shadows' ? 215 : 40
      if (tone && (tone.amount || (tone.hue ?? start) !== start)) kept[which] = { hue: tone.hue ?? start, amount: tone.amount ?? 0 }
    }
    if (step.balance) kept.balance = step.balance
  } else {
    const neutral = NEUTRAL[op] ?? {}
    for (const [key, value] of Object.entries(step)) {
      if (key === 'op' || key === 'on') continue
      if (value !== neutral[key] && JSON.stringify(value) !== JSON.stringify(START[op]?.[key])) kept[key] = value
    }
  }
  if (!Object.keys(kept).length) return null
  return on === false ? { op, on, ...kept } : { op, ...kept }
}

/** The stack with one step changed: put in its slot, its settings merged, left out when neutral. */
export function withStep(stack: Stack, op: string, changes: Record<string, unknown>): Stack {
  const current = stepOf(stack, op) ?? { op }
  const next = compact({ ...current, ...changes, op })
  const steps = stack.steps.filter((step) => step.op !== op)
  if (next) {
    const at = steps.findIndex((step) => (SLOTS[step.op] ?? 99) > (SLOTS[op] ?? 99))
    steps.splice(at < 0 ? steps.length : at, 0, next)
  }
  return { ...stack, steps }
}

export const withoutSteps = (stack: Stack, ops: string[]): Stack => ({ ...stack, steps: stack.steps.filter((step) => !ops.includes(step.op)) })

export const withSteps = (stack: Stack, ops: string[], on: boolean): Stack => ({
  ...stack,
  steps: stack.steps.map((step) => (ops.includes(step.op) ? (on ? { ...withoutOn(step) } : { ...step, on: false }) : step)),
})

const withoutOn = (step: Step): Step => {
  const { on: _on, ...rest } = step
  return rest as Step
}

/** Whether a part changes anything. */
export const partChanges = (part: Part) => PART_SLIDERS.some((key) => part.adjust[key])

/** The stack as the core takes it: no page ids on the parts. */
export function wire(stack: Stack): unknown {
  return {
    v: 1,
    steps: stack.steps,
    parts: stack.parts.map((part) => ({
      name: part.name,
      on: part.on,
      mask: part.mask,
      adjust: Object.fromEntries(Object.entries(part.adjust).filter(([, value]) => value)),
    })),
  }
}

let counter = 0
export const partId = () => `part-${Date.now().toString(36)}-${(counter += 1)}`

/** A stack the core gave back (a look, a kept grade), with ids on its parts. */
export function fromWire(given: unknown): Stack {
  const stack = (given ?? {}) as { steps?: Step[]; parts?: Omit<Part, 'id'>[] }
  // The core writes every setting; a split tone of amount 0 is left to start from its own hue.
  const quiet = (step: Step): Step => {
    if (step.op !== 'split_toning') return step
    const out = { ...step }
    for (const which of ['shadows', 'highlights']) if (!(out[which] as { amount?: number } | undefined)?.amount) delete out[which]
    return out
  }
  const steps = (stack.steps ?? []).map((step) => compact(quiet(step))).filter((step): step is Step => step !== null)
  return { v: 1, steps, parts: (stack.parts ?? []).map((part) => ({ ...part, on: part.on !== false, adjust: { ...part.adjust }, id: partId() })) }
}

/** Two stacks the same, page ids aside. */
export const same = (a: Stack, b: Stack) => JSON.stringify(wire(a)) === JSON.stringify(wire(b))

/** Whether a step, as written, changes the picture: a vignette of amount 0 with its midpoint
 * moved, or split toning with no amount, does not. */
export function stepChanges(step: Step) {
  const main = MAIN[step.op]
  if (main) return !!step[main]
  if (step.op === 'lut') return !!step.lut && ((step.strength as number | undefined) ?? 100) > 0
  if (step.op === 'colour_match') return ((step.amount as number | undefined) ?? 100) > 0 || !!step.tone
  if (step.op === 'denoise') return ['luminance', 'colour'].some((key) => !!step[key])
  if (step.op === 'split_toning') return ['shadows', 'highlights'].some((which) => !!(step[which] as { amount?: number } | undefined)?.amount)
  return true
}

/** Whether the stack changes anything at all. */
export const changes = (stack: Stack) => stack.steps.some((step) => step.on !== false && stepChanges(step)) || stack.parts.some((part) => part.on && partChanges(part))

/** A step's settings with every one filled, as the core's would be: for reading a slider. */
export const filled = (stack: Stack, op: string) => ({ ...(NEUTRAL[op] ?? {}), ...(stepOf(stack, op) ?? {}) })
