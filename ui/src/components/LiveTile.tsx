import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { SkipForward } from 'lucide-react'

import { api } from '@/api'
import { t } from '@/lib/i18n'
import { frameAt, wanted, type LiveWork } from '@/lib/liveFrames'
import { pathOf, storedLive, storedPath, useLive } from '@/lib/livePicture'
import { detailerName } from '@/lib/loras'
import { duration } from '@/lib/motion'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Job } from '@/types'

/** With no motion the frames are stills: none follows another sooner than this. */
const STILL_MS = 800

/** The newest frame, each coming softly over the one before it. */
function Frames({ src }: { src: string }) {
  const [shown, setShown] = useState({ under: '', src })
  const since = useRef(0)
  useEffect(() => {
    if (src === shown.src) return
    const next = () => {
      since.current = performance.now()
      setShown((was) => ({ under: was.src, src }))
    }
    const left = duration('slow') ? 0 : STILL_MS - (performance.now() - since.current)
    if (left <= 0) return next()
    const timer = window.setTimeout(next, left)
    return () => window.clearTimeout(timer)
  }, [src, shown.src])
  return (
    <>
      {shown.under && <img src={shown.under} alt="" className="absolute inset-0 h-full w-full object-cover" />}
      <img
        key={shown.src}
        src={shown.src}
        alt=""
        data-live-frame
        ref={(element) => {
          const ms = duration('slow')
          if (element && ms && !element.dataset.come) element.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: 'linear' })
          if (element) element.dataset.come = '1'
        }}
        className="absolute inset-0 h-full w-full object-cover"
      />
    </>
  )
}

/** Leaves out the one picture: the rest of its job goes on. */
function Skip({ work, place, className }: { work: LiveWork; place: number; className?: string }) {
  const [asked, setAsked] = useState('')
  const which = `${work.unit}:${place}`
  const skip = async () => {
    setAsked(which)
    try {
      const { skipped } = await api.liveSkip(work.unit, place)
      if (!skipped) useStore.setState({ notice: t('Too late to skip it: this picture is already made.'), noticeUndo: null })
    } catch (error) {
      setAsked('')
      useStore.setState({ error: (error as Error).message })
    }
  }
  return (
    <button
      type="button"
      disabled={asked === which}
      aria-label={t('Skip this one')}
      title={t('Skip this picture. The rest of the batch goes on.')}
      onClick={() => void skip()}
      className={cn(
        'flex h-7 min-w-7 items-center justify-center gap-1.5 rounded-md bg-overlay/70 px-1.5 text-xs font-medium text-on-overlay backdrop-blur-sm outline-none hover:bg-overlay/90 focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-default disabled:opacity-60',
        className,
      )}
    >
      <SkipForward className="size-3.5" aria-hidden />
      <span className="glass-label whitespace-nowrap">{t('Skip this one')}</span>
    </button>
  )
}

/** The place of a picture still to come. While it is being made it shows the model's guess of it,
 * with `said` (how far it is) along its foot; before the first frame, and where none are shown,
 * a dashed tile with `said` or its number in the middle. `place`: which of those to come. */
export function LiveTile({ job, place, number, shape, said, className }: { job?: Job; place: number; number?: ReactNode; shape: string; said?: ReactNode; className?: string }) {
  const sheet = useStore((state) => state.sheets.find((entry) => entry.id === job?.sheet))
  const [on] = useState(storedLive)
  // Its number in the job: after the job's pictures that stand in the sheet already.
  const there = job && sheet ? job.pictures.filter((id) => sheet.pictures.some((picture) => picture.id === id)).length : 0
  const mine = there + place
  const frame = useLive((live) => (on && job && live.job === job.id ? live.frames[mine] : undefined))
  const work = useLive((live) => (job && live.work?.job === job.id && !live.work.source ? live.work : null))
  const at = work ? wanted(work)[mine - work.at] : undefined
  const words = place === 0 ? said : null
  return (
    <div
      data-live-tile={frame ? '' : undefined}
      className={cn('tile-box relative flex flex-col items-center justify-center gap-2 overflow-hidden rounded-panel text-center text-xs tabular-nums text-muted-foreground', frame ? 'bg-canvas' : 'border border-dashed border-input p-3', className)}
      style={{ aspectRatio: shape }}
    >
      {frame ? (
        <>
          <Frames src={frame} />
          {words && <div className="absolute inset-x-0 bottom-0 flex flex-col items-center gap-1.5 bg-overlay/70 px-2 py-1.5 text-on-overlay [&_*]:text-on-overlay">{words}</div>}
        </>
      ) : (
        (words ?? number)
      )}
      {/* The only picture of a job has Cancel. */}
      {work && at !== undefined && job && job.total > 1 && <Skip work={work} place={at} className="absolute right-1.5 top-1.5" />}
    </div>
  )
}

/** What a finish is doing to a picture that stands on a tile: said in its corner, with brackets
 * round the spot the model is on (a detailer's place, a tile of Hires fix). */
export function LiveFinish({ id }: { id: string }) {
  const work = useLive((live) => (live.work?.source === id ? live.work : null))
  const many = useStore((state) => state.jobs.some((job) => job.id === work?.job && job.total > 1))
  if (!work) return null
  const what = work.stage === 'detail' ? `ADetailer: ${detailerName(work.name)}` : t('Hires fix')
  const [left, top, width, height] = work.box ?? [0, 0, 0, 0]
  const corner = 'absolute size-[min(14px,40%)] border-on-overlay drop-shadow-[0_0_1px_hsl(var(--overlay))]'
  return (
    <>
      {work.box && (
        <span
          data-live-box
          aria-hidden
          className="pointer-events-none absolute transition-all duration-quick"
          style={{ left: `${left * 100}%`, top: `${top * 100}%`, width: `${width * 100}%`, height: `${height * 100}%` }}
        >
          <span className={cn(corner, 'left-0 top-0 rounded-tl border-l-2 border-t-2')} />
          <span className={cn(corner, 'right-0 top-0 rounded-tr border-r-2 border-t-2')} />
          <span className={cn(corner, 'bottom-0 left-0 rounded-bl border-b-2 border-l-2')} />
          <span className={cn(corner, 'bottom-0 right-0 rounded-br border-b-2 border-r-2')} />
        </span>
      )}
      <span className="pointer-events-none absolute bottom-2 left-2 max-w-[calc(100%-1rem)] truncate rounded-full bg-overlay/70 px-2 py-1 text-2xs font-medium leading-none tabular-nums text-on-overlay backdrop-blur-sm group-focus-within:opacity-0 group-hover:opacity-0">
        {[what, work.steps ? t('step {0} of {1}', work.step, work.steps) : ''].filter(Boolean).join(' · ')}
      </span>
      {many && <Skip work={work} place={0} className="absolute right-1.5 top-1.5" />}
    </>
  )
}

/** How long the pointer rests on a tile before it runs its steps: passing over does nothing. */
const REST_MS = 250

/** The steps a picture went through, run by the pointer: from the first at the left edge of the
 * tile to the picture itself at the right. Gives what to put over the picture and the handlers. */
export function useRewind(id: string, off: boolean) {
  const [path, setPath] = useState<{ count: number; strip: string } | null>(null)
  const [frame, setFrame] = useState<number | null>(null)
  const since = useRef(0)
  const over = useRef(false)
  const leave = () => {
    since.current = 0
    over.current = false
    setFrame(null)
  }
  const move = (event: PointerEvent<HTMLElement>) => {
    if (off || event.pointerType !== 'mouse') return
    // On its buttons the picture is itself.
    if ((event.target as HTMLElement).closest('[data-acts]')) return setFrame(null)
    over.current = true
    if (!since.current) {
      if (!storedPath()) return
      since.current = performance.now()
      if (!path)
        void pathOf(id).then(
          (found) => over.current && setPath(found),
          () => undefined,
        )
    }
    if (!path?.count || performance.now() - since.current < REST_MS) return
    const box = event.currentTarget.getBoundingClientRect()
    setFrame(frameAt((event.clientX - box.left) / box.width, path.count))
  }
  const shown =
    frame !== null && path && !off ? (
      <span
        data-rewind={frame + 1}
        aria-hidden
        className="pointer-events-none absolute inset-0 rounded-panel"
        style={{ backgroundImage: `url("${path.strip}")`, backgroundSize: `${path.count * 100}% 100%`, backgroundPosition: `${path.count > 1 ? (frame / (path.count - 1)) * 100 : 0}% 0` }}
      >
        <span className="absolute right-2 top-2 rounded-full bg-overlay/70 px-1.5 py-1 text-2xs font-medium leading-none tabular-nums text-on-overlay">
          {frame + 1} / {path.count}
        </span>
      </span>
    ) : null
  return { shown, move, leave }
}
