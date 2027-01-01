import type { Seed } from '@/lib/seeds'

/** Image pixels, x then y. */
export type Point = [number, number]
export type Line = [Point, Point]

export interface MaskStroke {
  points: Point[]
  width: number
  erase: boolean
  /** The place of a hand as the program found it, a box: under a 3D hand the hand alone goes, what is beside it stays. */
  found?: true
}

export type Preset = 'finger' | 'toe' | 'limb'

export interface BoneItem {
  id: string
  /** From the base (where it grows out of the hand) to the tip. */
  points: Point[]
  width: number
  preset: Preset
}

export interface CreaseItem {
  id: string
  /** From the web between the fingers to where they part. */
  points: Point[]
  width: number
}

export interface DonorItem {
  id: string
  /** The good fragment, outlined. */
  source: Point[]
  /** Along the good fragment, base to tip. */
  from: Line | null
  /** Where the copy goes, base to tip. */
  to: Line | null
  mirror: boolean
}

export interface EyeItem {
  id: string
  /** The corner by the nose. */
  inner: Point
  outer: Point
  /** The middle of the iris. */
  iris: Point
  radius: number
  /** How much of the iris the upper and the lower lid hide, in radii. */
  cover: number
  lower: number
  /** Drawn from the Template; false: the healthy eye the colors are taken from. */
  redraw: boolean
}

export interface MouthItem {
  id: string
  /** The corners of the mouth. */
  left: Point
  right: Point
  /** Points on the inner edge of the upper and the lower lip, near the middle. */
  upper: Point
  lower: Point
  /** How much of the opening the upper and the lower row of teeth fill. */
  top: number
  bottom: number
  /** 0: one white band; otherwise how many teeth show in the upper row. */
  gaps: number
}

export interface ModelItem {
  id: string
  kind: 'hand' | 'foot'
  /** Wrist to the middle fingertip (heel to the second toe). */
  line: Line
  thumb: 'left' | 'right'
  pose: string
  /** Thumb (big toe) first, 0 straight to 1 bent. */
  curl: number[]
  spread: number
  yaw: number
  pitch: number
}

export type GuideKind = 'depth' | 'skeleton' | 'outline'

export interface GuideSettings {
  /** 'none': no ControlNet. */
  kind: GuideKind | 'none'
  weight: number
  /** Until which share of the steps the guide is followed. */
  end: number
  /** The host's ControlNet model; empty: picked by its name for the kind. */
  model: string
}

export interface Look {
  outline: number
  shading: number
  surface: number
  depth: number
  lash: number
  /** The drawn fingers' (or limb's) color; null samples it next to the bones. */
  color: [number, number, number] | null
}

export interface Levels {
  drawn: number
  erased: number
  behind: number
  mended: number
  split: number
  copy: number
  edge: number
  eye: number
  teeth: number
}

export interface Model {
  steps: number
  cfg: number
  sampler: string
  resolution: number
  padding: number
  blur: number
  count: number
  seed: Seed
  /** Soft edges: each pixel repainted as strongly as the strength map says. */
  soft: boolean
}

export interface Prompts {
  prompt: string
  background: string
  negative: string
}

/** What the mask does where nothing is drawn or copied into it: mend what is there with the prompt,
 * or take it away and paint the background. */
export type Paint = 'mend' | 'erase'

/** What the server builds the draft from. */
export interface Job {
  mask: MaskStroke[]
  paint: Paint
  bones: Omit<BoneItem, 'id'>[]
  creases: Omit<CreaseItem, 'id'>[]
  donors: { source: Point[]; from: Line; to: Line; mirror: boolean }[]
  eyes: Omit<EyeItem, 'id'>[]
  gaze: [number, number]
  mouths: Omit<MouthItem, 'id'>[]
  models: Omit<ModelItem, 'id'>[]
  guide: { kind: GuideKind; weight: number; end: number; model: string } | null
  look: Look
  levels: Levels
}

export interface Settings {
  look: Look
  levels: Levels
  model: Model & { background?: string }
}

export interface Options {
  samplers: string[]
  canInpaint: boolean
  /** The host can repaint by the strength map (soft inpainting). */
  canSoften?: boolean
  host: string
  controlnets: string[]
  settings: Settings
  defaults: { model: Model; look: Look; levels: Levels }
  limits: Record<string, [number, number]>
}

export interface SessionInfo {
  session: string
  width: number
  height: number
  name: string
  prompt: string
  negative: string
  history: number
  version: number
}

export interface PlannedPass {
  role: 'background' | 'whole' | 'mend' | 'subject'
  strength: number
  pixels: number
}

export interface DraftInfo {
  version: number
  plan: PlannedPass[]
  expected: number | null
  /** How the variants will be ranked: by tip count, by the symmetry of two eyes, or not. */
  judge: 'tips' | 'symmetry' | 'likeness' | null
  /** The kinds of guide the marks can give, and the one in this draft. */
  guides: GuideKind[]
  guide: GuideKind | null
}

export interface VariantRow {
  seed: Seed
  tips: number | null
  score: number
  /** How unlike the two eyes are: 0 for twins. */
  asymmetry: number | null
}

export interface RunState {
  run: string | null
  done?: boolean
  stopped?: boolean
  error?: string | null
  count?: number
  made?: number
  expected?: number | null
  variants?: VariantRow[]
}

export type ToolId = 'mask' | 'bones' | 'fan' | 'split' | 'donor' | 'eye' | 'teeth' | 'model' | 'move'

export interface ToolSettings {
  brush: number
  erase: boolean
  width: number
  preset: Preset
  fanKind: 'hand' | 'foot'
  thumb: 'left' | 'right'
  spread: number
  mirror: boolean
}

/** What the canvas shows under the marks. */
export type Showing = 'image' | 'draft' | 'levels' | 'guide' | 'variant'
