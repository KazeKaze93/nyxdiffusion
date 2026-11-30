import { useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, Redo2, Undo2, X } from 'lucide-react'
import { AlertDialog } from 'radix-ui'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/controls'
import { useClosing } from '@/lib/closing'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { DetailStep, Job, Picture } from '@/types'

type Station = 'compose' | 'pick' | 'fix' | 'letter' | 'compare'

/** The stations a picture goes through, in their usual order, and the one beside the path. */
const PATH: { id: Station; label: string; hint: string }[] = [
  { id: 'compose', label: 'Compose', hint: 'What to make: the request put together from cards' },
  { id: 'pick', label: 'Pick', hint: 'Make a sheet and keep the best' },
  { id: 'fix', label: 'Fix', hint: 'Anatomy, the text in the picture, any spot' },
  { id: 'letter', label: 'Letter', hint: 'Bubbles, captions, sound effects' },
]
const BESIDE = { id: 'compare' as Station, label: 'Compare', hint: 'A sheet with named axes: one seed, one thing changed at a time' }

/** The height of the tray with something in work, and with nothing. What is sized by the room
 * on the page (the whole sheet of Compare) counts with the full one, whatever the tray is at
 * the moment, so that picking the first picture moves nothing. */
export const TRAY_FULL = 76
export const TRAY_EMPTY = 28

export const active = (jobs: Job[]) => jobs.filter((job) => job.state === 'waiting' || job.state === 'running')

const JOB_WORDS: Record<Job['kind'], string> = {
  sheet: 'Picture',
  like: 'Picture',
  finish: 'Finishing',
  repaint: 'Repainting',
  matrix: 'Picture',
}

/** How far a job has got, in a few words: "Picture 5 of 8". */
export function jobLine(job: Job) {
  if (job.state === 'waiting') return 'Waiting'
  return `${JOB_WORDS[job.kind] ?? 'Picture'} ${Math.min(job.done + 1, job.total)} of ${job.total}`
}

/** The disabled look of a main button: never a dimmed orange one. */
export const DISABLED = 'disabled:bg-secondary disabled:text-muted-foreground disabled:opacity-100'

/** The share of the jobs' work that is done, as a thin line along an edge. */
export function ProgressLine({ className }: { className?: string }) {
  const job = useStore((state) => active(state.jobs)[0])
  if (!job) return null
  const share = Math.round(job.progress * 100)
  return (
    <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={share} className={cn('pointer-events-none absolute inset-x-0 h-0.5', className)}>
      <div className="h-full bg-primary transition-[width] duration-300" style={{ width: `${share}%` }} />
    </div>
  )
}

/** Close the tab NyxxWorks is in. A tab the script did not open cannot be closed by it: then
 * the host's own page is opened in it instead, when the host has one. */
async function leave() {
  window.close()
  await new Promise((done) => window.setTimeout(done, 250))
  if (window.closed) return
  try {
    // The host's page is the root of the address NyxxWorks is served from. A host started
    // without a page of its own (the A1111 family with --nowebui) has nothing there.
    const answer = await fetch('/', { method: 'HEAD' })
    if (answer.ok) {
      window.location.href = '/'
      return
    }
  } catch {
    // No answer at all: said below.
  }
  useStore.setState({ error: '', notice: 'This host has no page of its own to go back to. Close the tab to leave NyxxWorks.' })
}

/** Leave NyxxWorks. It asks first while a job runs, and while a tool holds work that was not kept. */
function LeaveButton() {
  const host = useStore((state) => state.options?.host ?? '')
  const [asking, setAsking] = useState<{ title: string; body: string; go: string } | null>(null)
  const press = () => {
    const { jobs, unkept } = useStore.getState()
    const job = active(jobs)[0]
    if (job) {
      const doing =
        job.state === 'waiting'
          ? 'A job is waiting its turn.'
          : `${jobLine(job)} is being ${job.kind === 'finish' ? 'finished' : job.kind === 'repaint' ? 'repainted' : 'made'}.`.replace(
              /^(Finishing|Repainting)/,
              'Picture',
            )
      setAsking({
        title: 'A job is still running',
        body: `${doing} It goes on without this page: the host makes the pictures and keeps them, and they are here when NyxxWorks is opened again.`,
        go: 'Leave',
      })
    } else if (unkept) {
      setAsking({ title: unkept, body: 'Leaving now drops them. Keep puts the result into In work.', go: 'Leave without keeping' })
    } else void leave()
  }
  return (
    <>
      <button
        type="button"
        aria-label={`Leave NyxxWorks, back to the ${host || 'host'} page`}
        title="Leave NyxxWorks"
        onClick={press}
        className="flex h-7 shrink-0 items-center gap-1 rounded-md border border-input px-2 text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
      >
        <ArrowLeft className="size-3.5" aria-hidden />
        {host}
      </button>
      <AlertDialog.Root open={asking !== null} onOpenChange={(open) => !open && setAsking(null)}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className="fixed inset-0 z-50 bg-background/70" />
          <AlertDialog.Content className="fixed left-1/2 top-1/2 z-50 w-[420px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 rounded-lg border bg-card p-4 shadow-lg outline-none">
            <AlertDialog.Title className="text-sm font-semibold">{asking?.title}</AlertDialog.Title>
            <AlertDialog.Description className="mt-2 text-[13px] leading-snug text-muted-foreground">{asking?.body}</AlertDialog.Description>
            <div className="mt-4 flex justify-end gap-2">
              <AlertDialog.Action asChild>
                <Button variant="outline" onClick={() => void leave()}>
                  {asking?.go}
                </Button>
              </AlertDialog.Action>
              {/* Stay has the focus when the question opens, so Enter and Esc both stay. */}
              <AlertDialog.Cancel asChild>
                <Button variant="secondary" autoFocus>
                  Stay
                </Button>
              </AlertDialog.Cancel>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </>
  )
}

const ICON =
  'flex size-[30px] shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-40'
const TAB = 'relative flex h-11 shrink-0 items-center px-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60'
/** The station on the page: its name in full weight, and a line under it. No accent color. */
const HERE = "font-semibold text-foreground after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:bg-foreground after:content-['']"

/** The one bar above the work area: the way out, the stations, what is kept of the way of working. */
export function TopBar() {
  const options = useStore((state) => state.options)
  const station = useStore((state) => state.station)
  const picked = useStore((state) => state.tray.length)
  const fixTool = useStore((state) => state.fixTool)
  const bar = useStore((state) => state.toolBar)
  const { goTo, setFixTool } = useStore.getState()
  const inTool = station === 'fix' || station === 'letter'
  const tab = (entry: { id: Station; label: string; hint: string }) => {
    // Fix and Letter work on a picked picture: with none picked there is nothing to open.
    const open = (entry.id !== 'fix' && entry.id !== 'letter') || picked > 0
    return (
      <button
        key={entry.id}
        type="button"
        disabled={!open}
        aria-current={entry.id === station ? 'page' : undefined}
        title={open ? entry.hint : `${entry.hint}. Pick a picture first.`}
        onClick={() => goTo(entry.id)}
        className={cn(TAB, entry.id === station ? HERE : 'text-muted-foreground', open && entry.id !== station && 'hover:text-foreground', !open && 'cursor-not-allowed opacity-45')}
      >
        {entry.label}
      </button>
    )
  }
  const side = (id: 'recipes' | 'stats', label: string, hint: string) => (
    <button
      type="button"
      aria-current={station === id ? 'page' : undefined}
      title={hint}
      onClick={() => goTo(station === id ? 'pick' : id)}
      className={cn(TAB, 'text-[13px]', station === id ? HERE : 'text-muted-foreground hover:text-foreground')}
    >
      {label}
    </button>
  )
  const tools: { id: 'anatomy' | 'text' | 'repaint'; label: string; hint: string }[] = [
    { id: 'anatomy', label: 'Anatomy', hint: 'Fingers, limbs, eyes, teeth: mark the spot and pick the tool' },
    { id: 'text', label: 'Text', hint: 'Replace the gibberish text on clothes, signs and equipment' },
    { id: 'repaint', label: 'Repaint', hint: 'Any spot: paint over it and say what should be there' },
  ]
  return (
    <header className="flex h-11 shrink-0 items-center border-b bg-card px-3">
      {options && <LeaveButton />}
      <span className="ml-3 mr-2 shrink-0 text-sm font-semibold tracking-tight">NyxxWorks</span>
      {options && (
        <nav aria-label="Stations" className="flex shrink-0 items-center">
          {PATH.map((entry, index) => [
            index > 0 && <ChevronRight key={`${entry.id}-then`} aria-hidden className="size-3.5 shrink-0 text-input" />,
            tab(entry),
            // The tools of Fix stand right after it, as a part of it.
            entry.id === 'fix' && station === 'fix' && (
              <div
                key="tools"
                role="group"
                aria-label="Tool of the Fix station"
                className="mx-1 flex h-7 shrink-0 overflow-hidden rounded-[6px] border border-input text-xs"
              >
                {tools.map((tool) => (
                  <button
                    key={tool.id}
                    type="button"
                    aria-pressed={fixTool === tool.id}
                    title={tool.hint}
                    onClick={() => setFixTool(tool.id)}
                    className={cn(
                      'px-2.5 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60',
                      fixTool === tool.id ? 'bg-secondary font-semibold text-foreground' : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {tool.label}
                  </button>
                ))}
              </div>
            ),
          ])}
          <span aria-hidden className="mx-2 h-5 w-px shrink-0 bg-border" />
          {tab(BESIDE)}
        </nav>
      )}
      {options && (
        <span className="ml-auto flex min-w-0 items-center pl-3">
          {side('recipes', 'Recipes', 'The way of working kept as files: use again, hand to others')}
          {side('stats', 'Statistics', 'Which cards and settings get picked, and which never do')}
          {inTool ? (
            bar && (
              // What every tool has, in the same place: the seed, undo and redo, Keep, and Close last.
              <span className="ml-2 flex min-w-0 items-center gap-1.5">
                {bar.seed && <span className="min-w-0 truncate text-xs tabular-nums text-muted-foreground">seed {bar.seed}</span>}
                {bar.undo && (
                  <button type="button" aria-label="Undo" title={bar.undoHint ?? 'Undo (Ctrl+Z)'} disabled={!bar.canUndo} onClick={bar.undo} className={ICON}>
                    <Undo2 className="size-4" aria-hidden />
                  </button>
                )}
                {bar.redo && (
                  <button type="button" aria-label="Redo" title={bar.redoHint ?? 'Redo'} disabled={!bar.canRedo} onClick={bar.redo} className={ICON}>
                    <Redo2 className="size-4" aria-hidden />
                  </button>
                )}
                <Button className={cn('h-[30px] shrink-0', DISABLED)} disabled={!bar.canKeep} onClick={bar.keep} title={bar.keepHint ?? 'Keep the result: it takes the place of this picture in the tray'}>
                  Keep
                </Button>
                <Button variant="outline" className="h-[30px] shrink-0" onClick={bar.close} title="Back to Pick (Esc)">
                  Close
                </Button>
              </span>
            )
          ) : (
            <span className="ml-2 min-w-0 truncate text-xs text-muted-foreground" title="The checkpoint the host has loaded">
              {options.model || 'no model loaded'}
            </span>
          )}
        </span>
      )}
    </header>
  )
}

/** An error or a notice, floating over the bottom of the work area: it moves nothing. */
export function Message() {
  const error = useStore((state) => state.error)
  const notice = useStore((state) => state.notice)
  const failed = useStore((state) => {
    const last = state.jobs[state.jobs.length - 1]
    return last?.state === 'failed' ? last : undefined
  })
  const dismiss = useStore((state) => state.dismiss)
  const [closed, setClosed] = useState('') // the failed job whose message was closed
  const wrong = error || (failed && failed.id !== closed ? `The last job failed. ${failed.error}` : '')
  if (!wrong && !notice) return null
  const close = () => {
    if (failed) setClosed(failed.id)
    dismiss()
  }
  // The first sentence of an error says what went wrong; the rest explains.
  const cut = wrong.search(/[.!?](\s|$)/)
  const first = cut < 0 ? wrong : wrong.slice(0, cut + 1)
  return (
    <div
      role={wrong ? 'alert' : 'status'}
      className={cn(
        'absolute bottom-2 left-1/2 z-30 flex max-w-[min(720px,calc(100%-32px))] -translate-x-1/2 items-start gap-3 rounded-md border bg-card py-2 pl-3 pr-2 text-[13px] leading-snug shadow-lg',
        wrong ? 'border-destructive' : 'border-input',
      )}
    >
      <p className="min-w-0">
        {wrong ? (
          <>
            <span className="font-semibold text-destructive">{first}</span>
            {wrong.slice(first.length)}
          </>
        ) : (
          notice
        )}
      </p>
      <button
        type="button"
        aria-label="Close the message"
        onClick={close}
        className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
      >
        <X className="size-3.5" aria-hidden />
      </button>
    </div>
  )
}

const FIELD = 'w-full rounded-md border border-input bg-background px-2 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60'

/** The size a picture is enlarged to: as the hosts work it out, to whole eights. */
const enlarged = (side: number, scale: number) => Math.max(64, Math.round((side * scale) / 8) * 8)

/** How the picked pictures are finished, as one sentence that opens the settings, and the button that does it. */
function Finishing({ waiting }: { waiting: number }) {
  const upscalers = useStore((state) => state.options?.upscalers ?? [])
  const detail = useStore((state) => state.options?.detail ?? [])
  const finish = useStore((state) => state.finish)
  // Two plain values: a selector that makes an object anew each time would never settle.
  const width = useStore((state) => state.request?.width ?? 0)
  const height = useStore((state) => state.request?.height ?? 0)
  const { setFinish, finishPicked } = useStore.getState()
  const [open, setOpen] = useState(false)
  const inside = useRef<HTMLDivElement>(null)
  useClosing(open, () => setOpen(false), inside)
  if (!finish) return null
  /** A step as it is set now: what was set by hand, else what the host starts it with. */
  const stepOf = (name: string): DetailStep => {
    const start = detail.find((step) => step.name === name)
    const mine: Partial<DetailStep> = finish.steps?.[name] ?? {}
    return { on: mine.on ?? true, confidence: mine.confidence ?? start?.confidence ?? 0.5, strength: mine.strength ?? start?.strength ?? 0.3 }
  }
  const setStep = (name: string, change: Partial<DetailStep>) => setFinish({ steps: { ...finish.steps, [name]: { ...stepOf(name), ...change } } })
  const number = (key: 'scale' | 'denoise', label: string, hint: string, min: number, max: number, step: number) => (
    <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted-foreground" title={hint}>
      {label}
      <input
        type="number"
        className={cn(FIELD, 'h-8 tabular-nums text-foreground')}
        min={min}
        max={max}
        step={step}
        value={finish[key]}
        onChange={(event) => {
          const parsed = Number(event.target.value)
          if (event.target.value !== '' && !Number.isNaN(parsed)) setFinish({ [key]: Math.min(max, Math.max(min, parsed)) })
        }}
      />
    </label>
  )
  const on = detail.filter((step) => stepOf(step.name).on).map((step) => step.name)
  const sentence = [
    `${finish.upscaler || 'the host’s own'} × ${finish.scale}`,
    `strength ${finish.denoise}`,
    detail.length ? (finish.detail && on.length ? `details: ${on.join(', ')}` : 'details off') : '',
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <div ref={inside} className="flex min-w-0 shrink items-center gap-2">
      <button
        type="button"
        aria-expanded={open}
        aria-label={`How pictures are finished: ${sentence}`}
        title="How the picked pictures are finished. Press to change it."
        onClick={() => setOpen(!open)}
        className={cn(
          'h-8 min-w-0 truncate rounded-md border border-input px-2.5 text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60',
          open && 'bg-accent text-foreground',
        )}
      >
        {sentence}
      </button>
      <Button
        className={cn('shrink-0', DISABLED)}
        disabled={!waiting}
        onClick={() => void finishPicked()}
        title="Enlarge the picked pictures and go over them with the model"
      >
        Finish {waiting || ''}
      </Button>
      {open && (
        <div
          role="dialog"
          aria-label="Finishing"
          className="scroll-thin absolute bottom-full right-4 z-30 mb-[9px] flex max-h-[calc(100vh-100px)] w-[400px] max-w-[calc(100vw-32px)] flex-col gap-3 overflow-y-auto rounded-lg border bg-card p-4 shadow-lg"
        >
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-sm font-semibold">Finishing</h2>
            <span className="text-right text-xs text-muted-foreground">Applies by itself. Used for every picture you finish.</span>
          </div>
          {upscalers.length > 0 && (
            <label className="flex flex-col gap-1 text-xs text-muted-foreground" title="What enlarges the picture before the model goes over it">
              Enlarge with
              <select className={cn(FIELD, 'h-8 text-foreground')} value={finish.upscaler} onChange={(event) => setFinish({ upscaler: event.target.value })}>
                {upscalers.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="flex gap-3">
            {number('scale', 'How much larger', 'How many times larger the picture gets', 1, 4, 0.25)}
            {number('denoise', 'Strength', 'How strongly the model goes over the enlarged picture', 0.05, 1, 0.05)}
          </div>
          {width > 0 && height > 0 && (
            <p className="text-xs tabular-nums text-muted-foreground">
              {width} × {height} becomes {enlarged(width, finish.scale)} × {enlarged(height, finish.scale)}.
            </p>
          )}
          {detail.length > 0 && (
            <>
              <hr className="border-border" />
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="finish-details" className="min-w-0 text-[13px]">
                  <span className="font-medium">Details</span>
                  <span className="ml-2 text-xs text-muted-foreground">repair parts, face and hands after enlarging</span>
                </label>
                <Switch id="finish-details" checked={finish.detail} onCheckedChange={(checked) => setFinish({ detail: checked })} />
              </div>
              <div className="grid grid-cols-[1fr_5rem_5rem] items-center gap-x-2 gap-y-1.5 text-[13px]">
                <span className="text-xs text-muted-foreground">Step</span>
                <span className="text-xs text-muted-foreground" title="How sure the detector must be that it has found the thing, 0 to 1">
                  How sure
                </span>
                <span className="text-xs text-muted-foreground" title="How strongly a found place is repainted, 0 to 1">
                  Strength
                </span>
                {detail.map((step) => {
                  const now = stepOf(step.name)
                  const field = (key: 'confidence' | 'strength') => (
                    <input
                      type="number"
                      aria-label={`${step.name}: ${key === 'confidence' ? 'how sure' : 'strength'}`}
                      className={cn(FIELD, 'h-[30px] tabular-nums disabled:opacity-50')}
                      min={step.limits[key][0]}
                      max={step.limits[key][1]}
                      step={0.05}
                      disabled={!now.on || !finish.detail}
                      value={now[key]}
                      onChange={(event) => {
                        const parsed = Number(event.target.value)
                        if (event.target.value !== '' && !Number.isNaN(parsed)) {
                          setStep(step.name, { [key]: Math.min(step.limits[key][1], Math.max(step.limits[key][0], parsed)) })
                        }
                      }}
                    />
                  )
                  return [
                    <label key={`${step.name}-on`} className="flex min-w-0 items-center gap-2" title={step.model}>
                      <input type="checkbox" checked={now.on} disabled={!finish.detail} onChange={(event) => setStep(step.name, { on: event.target.checked })} />
                      <span className="truncate">{step.name}</span>
                    </label>,
                    <span key={`${step.name}-confidence`}>{field('confidence')}</span>,
                    <span key={`${step.name}-strength`}>{field('strength')}</span>,
                  ]
                })}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">Done in this order, after enlarging.</span>
                <Button variant="outline" size="sm" onClick={() => setFinish({ steps: {} })}>
                  As at first
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}

function TrayItem({ picture }: { picture: Picture }) {
  const { mark, view, openFix, openLetter } = useStore.getState()
  const inFix = useStore((state) => (state.station === 'fix' || state.station === 'letter') && state.fixing === picture.id)
  const shown = picture.final || picture.id
  // What was done to the picture last: finished, fixed or lettered.
  const done = picture.last || 'finished'
  return (
    <div className={cn('group relative shrink-0 rounded', inFix && 'ring-2 ring-primary ring-offset-2 ring-offset-card')}>
      <button
        type="button"
        aria-label={`Seed ${String(picture.params.seed ?? '')}: fix`}
        title="Send to Fix"
        onClick={() => openFix(picture.id)}
        className="absolute -left-1 -top-1 z-10 hidden h-4 items-center justify-center rounded-full bg-background px-1 text-[10px] leading-none text-foreground ring-1 ring-border group-focus-within:flex group-hover:flex"
      >
        Fix
      </button>
      <button
        type="button"
        aria-label={`Seed ${String(picture.params.seed ?? '')}: letter`}
        title="Send to Letter"
        onClick={() => openLetter(picture.id)}
        className="absolute -left-1 top-4 z-10 hidden h-4 items-center justify-center rounded-full bg-background px-1 text-[10px] leading-none text-foreground ring-1 ring-border group-focus-within:flex group-hover:flex"
      >
        Letter
      </button>
      <button
        type="button"
        aria-label={`Seed ${String(picture.params.seed ?? '')}: ${picture.final ? `${done}, compare with the draft` : 'view large'}`}
        title={picture.final ? `${done[0].toUpperCase()}${done.slice(1)}. Open to compare with the draft.` : 'Picked. Nothing done to it yet.'}
        // A finished picture opens beside the draft it came from.
        onClick={() => view({ ids: [shown], index: 0, beside: picture.final ? picture.id : null })}
        className="block rounded outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
      >
        <img
          src={api.imageUrl(shown, 'thumb')}
          alt=""
          className={cn('h-14 w-11 rounded border object-cover', picture.final ? 'border-primary' : 'border-chosen/70')}
        />
      </button>
      {picture.final && (
        <span className="pointer-events-none absolute bottom-0 left-0 right-0 rounded-b bg-primary/90 text-center text-[9px] leading-[12px] text-primary-foreground">
          {done}
        </span>
      )}
      <button
        type="button"
        aria-label="Take out of work"
        title="Take out of work"
        onClick={() => void mark(picture.id, { picked: false })}
        className="absolute -right-1 -top-1 hidden size-4 items-center justify-center rounded-full bg-background text-[10px] leading-none text-foreground ring-1 ring-border group-focus-within:flex group-hover:flex"
      >
        ×
      </button>
    </div>
  )
}

/** The pictures taken into work: always in view, whatever the station. With nothing in work
 * it is one line. How pictures are finished is not shown inside the tools of Fix and Letter. */
export function Tray() {
  const tray = useStore((state) => state.tray)
  const inTool = useStore((state) => state.station === 'fix' || state.station === 'letter')
  const waiting = tray.filter((picture) => !picture.final).length
  return (
    <footer className="relative flex shrink-0 items-center gap-3 border-t bg-card px-4" style={{ height: tray.length ? TRAY_FULL : TRAY_EMPTY }}>
      <span className="shrink-0 text-xs text-muted-foreground">
        In work
        <span className="ml-1 tabular-nums text-foreground">{tray.length}</span>
      </span>
      {tray.length === 0 ? (
        <span className="truncate text-xs text-muted-foreground">Pick pictures on a sheet: they stay here, also after a restart.</span>
      ) : (
        <>
          <div className="scroll-thin flex min-w-[120px] flex-1 gap-2 overflow-x-auto py-1">
            {tray.map((picture) => (
              <TrayItem key={picture.id} picture={picture} />
            ))}
          </div>
          {!inTool && <Finishing waiting={waiting} />}
        </>
      )}
    </footer>
  )
}
