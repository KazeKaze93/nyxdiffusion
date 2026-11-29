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
}

export interface Options {
  host: string
  model: string
  samplers: string[]
  schedulers: string[]
  defaults: SheetRequest
  /** The request of the last sheet. */
  settings: SheetRequest
  limits: Record<string, [number, number]>
}

export type Station = 'pick' | 'fix' | 'letter' | 'done'

export interface Picture {
  id: string
  sheet: string
  created: number
  width: number
  height: number
  params: Partial<SheetRequest> & { model?: string }
  picked: boolean
  rejected: boolean
  station: Station
}

export interface Sheet {
  id: string
  created: number
  pictures: Picture[]
}

export interface Job {
  id: string
  kind: string
  state: 'waiting' | 'running' | 'done' | 'failed' | 'cancelled'
  total: number
  done: number
  /** 0 to 1, the picture being made included. */
  progress: number
  error: string
  pictures: string[]
  sheet: string
}
