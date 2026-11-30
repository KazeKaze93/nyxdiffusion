/** What a sheet of pictures is asked with. */
export interface SheetRequest {
  prompt: string
  negative: string
  width: number
  height: number
  steps: number
  cfg: number
  sampler: string
  scheduler: string
  /** -1: a new one each time. */
  seed: number
  count: number
  /** '': the checkpoint the host has loaded. */
  model: string
}

/** How a picked picture is finished: enlarged, then gone over by the model. */
export interface FinishHow {
  scale: number
  denoise: number
  upscaler: string
}

export interface Options {
  host: string
  /** The checkpoint the host has loaded. */
  model: string
  models: string[]
  loras: string[]
  samplers: string[]
  schedulers: string[]
  upscalers: string[]
  defaults: SheetRequest
  /** The request of the last sheet. */
  settings: SheetRequest
  finish: FinishHow
  limits: Record<string, [number, number]>
  variation: { min: number; max: number; default: number }
  /** Repainting a spot: the strength and the number of variants it starts with, and their limits. */
  repaint: { strength: number; count: number; limits: { strength: [number, number]; count: [number, number] } }
}

export type Station = 'pick' | 'fix' | 'letter' | 'done'

export interface Picture {
  id: string
  sheet: string
  created: number
  width: number
  height: number
  params: Partial<SheetRequest> & { subseed?: number; variation?: number; imported?: string }
  picked: boolean
  rejected: boolean
  station: Station
  kind: 'draft' | 'final' | 'variant'
  /** The picture this one was made from, or ''. */
  parent: string
  /** In the tray: the picture finished from this one last, or ''. */
  final?: string
  /** In the tray: the newest version with no lettering on it, the picture itself when there is none. */
  clean?: string
}

export interface Sheet {
  id: string
  created: number
  pictures: Picture[]
}

export interface Job {
  id: string
  kind: 'sheet' | 'like' | 'finish' | 'repaint'
  state: 'waiting' | 'running' | 'done' | 'failed' | 'cancelled'
  total: number
  done: number
  /** 0 to 1, the picture being made included. */
  progress: number
  error: string
  pictures: string[]
  sheet: string
}

/** The big view: the pictures it steps through, where it is, and the one held beside it. */
export interface Viewing {
  ids: string[]
  index: number
  /** A picture kept on the left to compare with, or null. */
  beside: string | null
}

/** One stroke of the brush over a picture, in its pixels. */
export interface Stroke {
  points: [number, number][]
  width: number
}
