/** Which frame of the live picture stands where: what lib/livePicture.ts works out, apart from the
 * page so that it can be tested alone. */

/** What the engine is at now (GET /live, nyxdiffusion/live.py). */
export interface LiveWork {
  seq: number
  /** '' when nothing is being made. */
  job: string
  /** The piece of work: the pictures of one pass, or one picture's finish. */
  unit: number
  /** The number in the job, from 0, of the first of its pictures. */
  at: number
  count: number
  /** The picture being finished, '' for new ones. */
  source: string
  stage: '' | 'hires' | 'detail'
  /** The detailer's name. */
  name: string
  /** The spot the model is on: left, top, width and height as shares of the picture. */
  box: [number, number, number, number] | null
  step: number
  steps: number
  /** The places of it that were skipped. */
  dropped: number[]
  /** The guess of each of its pictures at the newest step, as data URLs. */
  frames: string[]
}

export interface Live {
  /** What the engine is at, or null when nothing that can be shown. */
  work: LiveWork | null
  /** The job the frames are of. */
  job: string
  /** The newest frame of each picture of that job, by its number in the job from 0. A made
   * picture's stays until the next job: it stands in until the file is there. */
  frames: Record<number, string>
}

/** The places of a piece of work still wanted, in order: what was skipped takes none. */
export const wanted = (work: LiveWork) => Array.from({ length: work.count }, (_, place) => place).filter((place) => !work.dropped.includes(place))

/** What is known after the engine's new word. */
export function after(was: Live, told: LiveWork): Live {
  if (!told.job) return { ...was, work: null }
  const kept = was.job === told.job ? was.frames : {}
  // Another piece of work, or one more skipped: what stood at these places is not of them.
  const same = was.work?.unit === told.unit && was.work.dropped.length === told.dropped.length
  const frames: Record<number, string> = {}
  for (const [number, frame] of Object.entries(kept)) if (Number(number) < told.at || same) frames[Number(number)] = frame
  wanted(told).forEach((place, rank) => {
    if (told.frames[place]) frames[told.at + rank] = told.frames[place]
  })
  return { work: told, job: told.job, frames }
}

/** Which frame of `count` the pointer is on, `share` of the way across the tile; null: the
 * picture itself, which the last part of the way shows. */
export function frameAt(share: number, count: number): number | null {
  const frame = Math.floor((Math.max(0, share) / 0.85) * count)
  return count > 0 && frame < count ? frame : null
}
