import { useStore } from '@/store'
import type { Job } from '@/types'

import { useWork } from './work'

/** It ended and made nothing: failed, or was taken out of the queue. */
export const cameToNothing = (job: Job | undefined) => !!job && /^(done|failed|cancelled)$/.test(job.state) && !job.pictures.length

/** As many presses as are remembered. */
const MOST = 20
const NONE: { ids: string[]; asked: number } = { ids: [], asked: 0 }

/** The job whose variants a tool of Fix shows. The server deletes the variants of before only when the new
 * job has made its first (`_keep_variant` in web.py): one that came to nothing leaves them, and they are
 * shown again.
 *
 * `asked`: how many variants the last press asked for, 0 before the first one. The strip stands from that
 * press on, so the picture is fitted anew only once. `press` is told of the press, then `begun` of the job's
 * id, null when it could not be asked for. `former`: variants of before are there while the new job has none. */
export function useToolJob(tool: string, source: string | null) {
  const jobs = useStore((state) => state.jobs)
  const [made, setMade] = useWork(`${tool}.job`, source, NONE)
  const found = (id: string) => jobs.find((one) => one.id === id)
  const holds = (id: string) => !!found(id)?.pictures.length
  const last = made.ids.at(-1) ?? null
  const before = made.ids.slice(0, -1).findLast((id) => !cameToNothing(found(id))) ?? null
  const jobId = last && before && cameToNothing(found(last)) ? before : last
  const job = jobId ? found(jobId) : undefined
  return {
    job,
    jobId,
    asked: made.asked,
    running: job?.state === 'waiting' || job?.state === 'running',
    variants: job?.pictures ?? [],
    former: jobId === last && !!before && holds(before) && !job?.pictures.length,
    press: (count: number) => setMade((was) => ({ ...was, asked: count })),
    begun: (id: string | null) => setMade((was) => (id ? { ...was, ids: [...was.ids, id].slice(-MOST) } : { ...was, asked: was.ids.some(holds) ? was.asked : 0 })),
    clear: () => setMade(NONE),
  }
}
