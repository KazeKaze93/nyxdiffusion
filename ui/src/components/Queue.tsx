import { useState, type ReactNode } from 'react'
import { ListOrdered, X } from 'lucide-react'
import { Popover } from 'radix-ui'

import { FIX_TOOLS } from '@/components/FixPalette'
import { STATIONS } from '@/components/Rail'
import { active, counted, jobLine, jobName } from '@/components/Shell'
import { Progress } from '@/components/ui/progress'
import { Button, FOCUS } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { percent, standing } from '@/lib/stage'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { StationId, ToolId } from '@/lib/layout'
import { placeIn } from '@/lib/toolJob'
import type { Job } from '@/types'

/* The queue: what is being made and what waits, of every station, in the top bar. */

const STATION_OF: Partial<Record<Job['kind'], StationId>> = {
  sheet: 'compose',
  like: 'compose',
  finish: 'compose',
  go_on: 'compose',
  card_pictures: 'compose',
  turbo: 'compose',
  turbo_install: 'compose',
  matrix: 'compare',
  merge_save: 'merge',
  lora_extract: 'merge',
  video: 'video',
  video_upscale: 'video',
  video_smooth: 'video',
  audio: 'audio',
  mesh: 'mesh',
}

const TOOL_OF: Partial<Record<Job['kind'], ToolId>> = {
  repaint: 'repaint',
  extend: 'extend',
  redraw: 'redraw',
  instruct: 'instruct',
  adjust: 'adjust',
  portrait: 'face',
}

/** Where a job was asked for, by the names of the rail and of the tools of Fix; '' when no one place asks for it. */
export function placeOf(job: Job): string {
  if ((job.kind === 'sheet' || job.kind === 'matrix') && job.tries) return STATIONS.merge.label
  if (job.kind === 'addon_tool') return STATIONS.fix.label
  if (TOOL_OF[job.kind]) return STATIONS.fix.label
  const station = STATION_OF[job.kind]
  return station ? STATIONS[station].label : ''
}

/** What a job is: a tool of Fix by its own name, so that it reads the same waiting and at work. */
export const nameOf = (job: Job) => {
  const tool = TOOL_OF[job.kind]
  return tool && !(job.kind === 'adjust' && job.label) ? FIX_TOOLS[tool].label : jobName(job)
}

/** The job Cancel stops at the station that asked for jobs of these kinds: the one being made, else
 * the one asked for last. What another station makes is never it. */
export function ownJob(jobs: Job[], own: (job: Job) => boolean): Job | undefined {
  const mine = active(jobs).filter(own)
  return mine.find((job) => job.state === 'running') ?? mine.at(-1)
}

/** What Generate asks for: batches, more like one, Hires fix and half-way pictures. A trial of a merge is Merge's. */
export const ofGenerate = (job: Job) => ['sheet', 'like', 'finish', 'go_on'].includes(job.kind) && !job.tries

export const waitingOf = (jobs: Job[]) => active(jobs).filter((job) => job.state === 'waiting')

function QueueRow({ job, jobs }: { job: Job; jobs: Job[] }) {
  const { cancel, dropWaiting } = useStore.getState()
  const waits = job.state === 'waiting'
  const name = nameOf(job)
  const place = placeOf(job)
  const now = standing(job)
  return (
    <li className="flex items-center gap-2 py-1.5">
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 truncate text-sm" title={name}>{name}</span>
          {place && place !== name && <span className="shrink-0 text-xs text-muted-foreground">{place}</span>}
          <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
            {waits ? (job.total > 1 ? counted(job.total) : '') : job.state === 'paused' ? '' : [t('{0} of {1}', placeIn(job), job.total), now.doing, percent(now.share)].filter(Boolean).join(' · ')}
          </span>
        </span>
        {job.words && <span className="truncate text-xs text-muted-foreground" title={job.words}>{job.words}</span>}
        {job.state === 'paused' && <span className="text-xs text-muted-foreground">{jobLine(job)}</span>}
        {job.state === 'running' && (
          <Progress label={name} share={now.share} />
        )}
      </span>
      {waits ? (
        <button
          type="button"
          aria-label={t('Remove from the queue: {0}', job.words || name)}
          title={t('Remove from the queue')}
          onClick={() => void dropWaiting([job.id])}
          className={cn('inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground', FOCUS)}
        >
          <X className="size-4" aria-hidden />
        </button>
      ) : (
        <Button variant="outline" size="sm" className="shrink-0" title={t('Stops: {0}', jobLine(job, jobs))} onClick={() => void cancel(job.id)}>
          {t('Stop')}
        </Button>
      )}
    </li>
  )
}

/** The list of the queue, opened by what it is put round. */
function QueueList({ children }: { children: ReactNode }) {
  const jobs = useStore((state) => state.jobs)
  const all = active(jobs)
  const waiting = waitingOf(jobs)
  const begun = all.filter((job) => job.state !== 'waiting')
  const [asked, setAsked] = useState(false)
  return (
    <Popover.Root onOpenChange={() => setAsked(false)}>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          data-keeps-panels
          aria-label={t('Queue')}
          align="end"
          sideOffset={6}
          className="scroll-thin z-50 flex max-h-[min(480px,var(--radix-popover-content-available-height))] w-[400px] flex-col overflow-y-auto rounded-panel border bg-popover p-3 text-popover-foreground shadow-elevation-3 outline-none"
        >
          {begun.length > 0 && (
            <ul aria-label={t('Being made')} className="flex flex-col">
              {begun.map((job) => <QueueRow key={job.id} job={job} jobs={jobs} />)}
            </ul>
          )}
          {waiting.length > 0 && (
            <>
              <div className="mt-1 flex h-8 shrink-0 items-center justify-between">
                <span className="text-xs text-muted-foreground">
                  {t('Waiting')} <span className="tabular-nums">{waiting.length}</span>
                </span>
                {waiting.length > 1 && !asked && (
                  <Button variant="ghost" size="sm" onClick={() => setAsked(true)}>
                    {t('Remove all waiting')}
                  </Button>
                )}
              </div>
              {waiting.length > 1 && asked && (
                <div role="group" aria-label={t('Remove all waiting')} className="mb-1 flex flex-col gap-2 rounded-md bg-muted p-2">
                  <p className="text-sm">{t('Remove the {0} {0|job|jobs} that {0|waits|wait}? What is being made goes on.', waiting.length)}</p>
                  <div className="flex justify-end gap-2">
                    <Button autoFocus variant="outline" size="sm" onClick={() => setAsked(false)}>{t('Keep them')}</Button>
                    <Button variant="destructive" size="sm" onClick={() => { setAsked(false); void useStore.getState().dropWaiting(waiting.map((job) => job.id)) }}>{t('Remove {0}', waiting.length)}</Button>
                  </div>
                </div>
              )}
              <ul aria-label={t('Waiting')} className="flex flex-col">
                {waiting.map((job) => <QueueRow key={job.id} job={job} jobs={jobs} />)}
              </ul>
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** The queue in the top bar of every station, while anything is made or waits: how far the one at
 * work is, and how many wait after it. */
export function QueuePill() {
  const jobs = useStore((state) => state.jobs)
  const all = active(jobs)
  if (!all.length) return null
  const waiting = waitingOf(jobs).length
  const now = all.find((job) => job.state === 'running')
  const share = now ? `${Math.round(now.progress * 100)}%` : ''
  const said = [now && [placeOf(now), jobLine(now, jobs), standing(now).doing, share].filter(Boolean).join(' · '), waiting ? t('{0} waiting', waiting) : ''].filter(Boolean).join(', ')
  return (
    <QueueList>
      <button
        type="button"
        aria-label={t('Queue: {0}', said || t('Paused'))}
        title={said || t('Queue')}
        className="flex h-7 items-center gap-1.5 rounded-full border bg-raised px-2.5 text-xs tabular-nums shadow-elevation-1 outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
      >
        <ListOrdered className="size-3.5" aria-hidden />
        {share || t('Queue')}
        {waiting > 0 && <span className="text-muted-foreground">+{waiting}</span>}
      </button>
    </QueueList>
  )
}
