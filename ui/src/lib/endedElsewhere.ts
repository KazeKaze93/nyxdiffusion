import { t } from '@/lib/i18n'
import { useStore } from '@/store'
import type { Job } from '@/types'

/** Where what a job makes is seen; what says its own end (style previews, a saved merge) is not here. */
const SEEN_AT = {
  sheet: 'compose',
  like: 'compose',
  finish: 'hires',
  matrix: 'compare',
  video: 'video',
  video_upscale: 'video',
  video_smooth: 'video',
  audio: 'audio',
  mesh: 'mesh',
} as const
type Place = 'compose' | 'hires' | 'compare' | 'merge' | 'video' | 'audio' | 'mesh'

const placeOf = (job: Job): Place | undefined => (job.tries ? 'merge' : (SEEN_AT as Partial<Record<Job['kind'], Place>>)[job.kind])
/** The station where it is seen: Hires fix is told of by itself, and seen among the same results. */
const stationOf = (place: Place) => (place === 'hires' ? 'compose' : place)
const over = (job: Job) => job.state === 'done' || job.state === 'failed' || job.state === 'cancelled'

const WORDS: Record<Place, (count: number) => string> = {
  compose: (count) => t('{0} {0|picture is|pictures are} ready in Results.', count),
  hires: (count) => t('Hires fix is ready: {0} {0|picture|pictures} in Results.', count),
  compare: () => t('The X/Y/Z plot is ready.'),
  merge: () => t('The pictures of Merge are ready.'),
  video: (count) => t('{0} {0|video is|videos are} ready.', count),
  audio: (count) => t('{0} {0|sound is|sounds are} ready.', count),
  mesh: (count) => t('{0} {0|3D model is|3D models are} ready.', count),
}

let following = false
/** To the batch of the pictures Hires fix made; those whose batch is not on the page are opened large. */
function showFinished(pictures: string[]) {
  const { sheets, clearedSheets, showResults, view } = useStore.getState()
  const sheet = sheets.find((one) => !clearedSheets.includes(one.id) && one.pictures.some((picture) => picture.final && pictures.includes(picture.final)))
  showResults()
  if (sheet) useStore.setState({ toSheet: sheet.id })
  else if (pictures.length) view({ ids: pictures, index: 0, beside: null })
}

/** One quiet notice when all that was asked for at a station is made while another one is open,
 * with a button that leads there. Several jobs in the queue are told of once, after the last. */
export function followEnded() {
  if (following) return
  following = true
  const states = new Map<string, Job['state']>()
  const made = new Map<Place, { count: number; sheet: string; pictures: string[] }>()
  let jobs: Job[] | null = null
  let station = ''
  const look = () => {
    const state = useStore.getState()
    if (state.jobs === jobs && state.station === station) return
    jobs = state.jobs
    station = state.station
    for (const job of state.jobs) {
      const before = states.get(job.id)
      states.set(job.id, job.state)
      const place = placeOf(job)
      // One first seen was over when the page opened; one with something to say of its end says it itself.
      if (!place || before === undefined || before === job.state || !job.done || job.notes?.plain) continue
      // Of one that failed half-way what is there is told too; the failure is said by itself (Shell's Message).
      if (job.state !== 'done' && job.state !== 'failed') continue
      const was = made.get(place)
      made.set(place, { count: (was?.count ?? 0) + job.done, sheet: job.sheet, pictures: [...(was?.pictures ?? []), ...(job.pictures ?? [])] })
    }
    // Seen already: nothing to tell.
    for (const place of made.keys()) if (stationOf(place) === state.station) made.delete(place)
    for (const [place, { count, sheet, pictures }] of made) {
      if (state.jobs.some((job) => !over(job) && placeOf(job) === place)) continue
      made.delete(place)
      const notice = WORDS[place](count)
      const run = () => {
        if (place === 'hires') return showFinished(pictures)
        if (place !== 'compose') return useStore.getState().goTo(place)
        useStore.getState().showResults()
        useStore.setState({ toSheet: sheet })
      }
      // After this change of the store is told to everybody, not in the middle of it.
      queueMicrotask(() => useStore.setState({ notice, noticeUndo: { notice, label: stationOf(place) === 'compose' ? t('Show results') : t('Show'), run, aside: true } }))
    }
  }
  look()
  useStore.subscribe(look)
}
