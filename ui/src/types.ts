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
  kind: 'draft' | 'final'
  /** The picture this one was made from, or ''. */
  parent: string
  /** In the tray: the picture finished from this one last, or ''. */
  final?: string
}

export interface Sheet {
  id: string
  created: number
  pictures: Picture[]
}

export interface Job {
  id: string
  kind: 'sheet' | 'like' | 'finish'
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
