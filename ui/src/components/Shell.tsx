import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowUp, ChevronDown, ChevronRight, Folder, LayoutPanelTop, MessageSquare, Redo2, Settings, Shapes, Undo2, X } from 'lucide-react'
import { AlertDialog, Popover } from 'radix-ui'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Select, Switch } from '@/components/ui/controls'
import { HintScope, HintStrip, Hinted, ListDetail } from '@/components/Hint'
import { LanguageMenu } from '@/components/LanguageMenu'
import { ThemeMenu } from '@/components/ThemeMenu'
import { useClosing } from '@/lib/closing'
import { detailsOn, finishingSentence, plainWay } from '@/lib/loras'
import { hideLayer, inLayer } from '@/lib/layer'
import { pageable } from '@/lib/pages'
import { cn } from '@/lib/utils'
import { shown } from '@/lib/layout'
import { useStore, type FixTool } from '@/store'
import { useStore as useLetter } from '@/stations/letter/store'
import type { DetailStep, Job, Picture } from '@/types'
import { t } from '@/lib/i18n'

type Station = 'compose' | 'pick' | 'fix' | 'letter' | 'compare' | 'video' | 'audio' | 'mesh'

/** The stations a picture goes through, in their usual order, and those beside the path:
 * lettering is not a step every picture takes. Which are shown, and in what order, is the
 * setup's (lib/layout.ts). */
const PATH: { id: Station; label: string; hint: string }[] = [
  { id: 'compose', label: t('Compose'), hint: t('What to make: the request put together from cards') },
  { id: 'pick', label: t('Pick'), hint: t('Make a sheet and keep the best') },
  { id: 'fix', label: t('Fix'), hint: t('Anatomy, the text in the picture, any spot') },
]
const BESIDE: { id: Station; label: string; hint: string }[] = [
  { id: 'compare', label: t('Compare'), hint: t('A sheet with named axes: one seed, one thing changed at a time') },
  { id: 'letter', label: t('Letter'), hint: t('Bubbles, captions, sound effects') },
  { id: 'video', label: t('Video'), hint: t('Short films from words or from a picture, with their sound') },
  { id: 'audio', label: t('Audio'), hint: t('Sounds, ambience and songs from words') },
  { id: 'mesh', label: t('3D'), hint: t('3D models of objects from a picture') },
]

/** The height of the tray with something in work, and with nothing. What is sized by the room
 * on the page (the whole sheet of Compare) counts with the full one, whatever the tray is at
 * the moment, so that picking the first picture moves nothing. */
export const TRAY_FULL = 60
export const TRAY_EMPTY = 28
/** The tray under the tools of Fix and Letter, where the picture needs the height more. */
const TRAY_TOOL = 44

/** The jobs not finished, the one being made first: a run of card pictures that lets a sheet go
 * first is paused behind it. */
export const active = (jobs: Job[]) => {
  // Getting the finish ready ahead is quiet: it gives way to anything asked for, and leaving loses nothing.
  const open = jobs.filter((job) => job.kind !== 'prepare' && (job.state === 'waiting' || job.state === 'running' || job.state === 'paused'))
  return [...open.filter((job) => job.state === 'running'), ...open.filter((job) => job.state !== 'running')]
}

/** A time in seconds, said roughly: `40 s`, `12 min`, `1 h 43 min`. */
export const roughly = (seconds: number) => {
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 90) return t('{0} min', minutes)
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

/** A category as a word in a line: `STYLE` → `Style`. */
const cardCategoryWord = (category: string) => category.charAt(0).toUpperCase() + category.slice(1).toLowerCase()

/** A count with a thin space in the thousands: `1 504`. */
export const counted = (n: number) => n.toLocaleString('en-US').replace(/,/g, ' ')

const JOB_WORDS: Record<Job['kind'], string> = {
  sheet: t('Picture'),
  like: t('Picture'),
  finish: t('Finishing'),
  repaint: t('Repainting'),
  extend: t('Extending'),
  redraw: t('Redrawing'),
  matrix: t('Picture'),
  adjust: t('Adjusting'),
  card_pictures: t('Card picture'),
  go_on: t('Carrying on'),
  prepare: t('Getting finishing ready'),
  turbo: t('Building turbo for this set'),
  turbo_install: t('Installing turbo'),
  gguf_install: t('Installing the GGUF loader'),
  merge_save: t('Saving the merge'),
  lora_extract: t('Taking a LoRA out'),
  video: t('Film'),
  audio: t('Sound'),
  mesh: t('3D model'),
}

/** How far a job has got, in a few words: "Picture 5 of 8". With `jobs`, a sheet made while a
 * run of card pictures waits for it says so. */
export function jobLine(job: Job, jobs?: Job[]) {
  if (job.state === 'waiting') return t('Waiting')
  // A job that says what it does in words (Adjust's look on every picture) is named by them.
  // A run of card pictures says which card it is on, and how long is left once 3 are made.
  if (job.kind === 'card_pictures') {
    if (job.state === 'paused') return t('{0}: paused at {1} of {2} · goes on after the sheet', job.label || 'Card pictures', job.done, job.total)
    if (job.current) {
      const card = [job.currentCategory && cardCategoryWord(job.currentCategory), job.current].filter(Boolean).join(' · ')
      const left = job.done >= 3 && job.each ? t(' · about {0} left', roughly(job.each * (job.total - job.done))) : ''
      return t('{0}: {1} of {2} · {3}{4}', job.label || 'Card pictures', Math.min(job.done + 1, job.total), job.total, card, left)
    }
  }
  if (job.kind === 'go_on' && job.state === 'paused') return t('Half-way pictures: paused at {0} of {1} · go on after the rest', job.done, job.total)
  const waits = jobs?.some((entry) => entry.kind === 'card_pictures' && entry.state === 'paused') ? t(' · the card pictures wait') : ''
  if (waits) return `${job.label || JOB_WORDS[job.kind] || t('Picture')}${job.label ? ':' : ''} ${t('{0} of {1}', Math.min(job.done + 1, job.total), job.total)}${waits}`
  if (job.label) return t('{0}: {1} of {2}', job.label, Math.min(job.done + 1, job.total), job.total)
  return `${JOB_WORDS[job.kind] ?? t('Picture')} ${t('{0} of {1}', Math.min(job.done + 1, job.total), job.total)}${job.tiles ? t(' · in tiles') : ''}`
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

/** Close the tab NyxDiffusion is in. A tab the script did not open cannot be closed by it: then
 * the host's own page is opened in it instead, when the host has one. */
async function leave() {
  // In the layer the tab is the host's: it is never closed, and nothing is loaded into it.
  if (inLayer) return hideLayer()
  window.close()
  await new Promise((done) => window.setTimeout(done, 250))
  if (window.closed) return
  try {
    // The host's page is the root of the address NyxDiffusion is served from. A host started
    // without a page of its own (the A1111 family with --nowebui) has nothing there.
    const answer = await fetch('/', { method: 'HEAD' })
    if (answer.ok) {
      window.location.href = '/'
      return
    }
  } catch {
    // No answer at all: said below.
  }
  useStore.setState({ error: '', notice: t('This host has no page of its own to go back to. Close the tab to leave NyxDiffusion.') })
}

/** Leave NyxDiffusion. As a page of its own it asks first while a job runs, and while a tool holds
 * work that was not kept. As a layer over the host page it only hides: that loses nothing. */
function LeaveButton() {
  const host = useStore((state) => state.options?.host ?? '')
  const [asking, setAsking] = useState<{ title: string; body: string; go: string } | null>(null)
  const press = () => {
    if (inLayer) return hideLayer()
    const { jobs, unkept } = useStore.getState()
    const job = active(jobs)[0]
    if (job) {
      const doing =
        job.state === 'waiting'
          ? t('A job is waiting its turn.')
          : t('{0}: it is running.', jobLine(job))
      setAsking({
        title: t('A job is still running'),
        body: t('{0} It goes on without this page: the host makes the pictures and keeps them, and they are here when NyxDiffusion is opened again.', doing),
        go: t('Leave'),
      })
    } else if (unkept) {
      setAsking({ title: unkept, body: t('Leaving now drops them. Keep puts the result into In work.'), go: t('Leave without keeping') })
    } else void leave()
  }
  return (
    <>
      <button
        type="button"
        aria-label={t('Leave NyxDiffusion, back to the {0} page', host || 'host')}
        title={inLayer ? t('Hide NyxDiffusion') : t('Leave NyxDiffusion')}
        data-keeps-panels={inLayer || undefined}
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
                  {t('Stay')}</Button>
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
  const setup = useStore((state) => state.options?.setup)
  const stations = shown('stations', setup)
  const inOrder = <T extends { id: string }>(entries: T[]) =>
    stations.filter((id) => entries.some((entry) => entry.id === id)).map((id) => entries.find((entry) => entry.id === id) as T)
  const tab = (entry: { id: Station; label: string; hint: string }) => {
    // Fix and Letter work on a picked picture: with none picked there is nothing to open.
    const open = (entry.id !== 'fix' && entry.id !== 'letter') || picked > 0
    return (
      <button
        key={entry.id}
        type="button"
        disabled={!open}
        aria-current={entry.id === station ? 'page' : undefined}
        title={open ? entry.hint : t('{0}. Pick a picture first.', entry.hint)}
        onClick={() => goTo(entry.id)}
        className={cn(TAB, entry.id === station ? HERE : 'text-muted-foreground', open && entry.id !== station && 'hover:text-foreground', !open && 'cursor-not-allowed opacity-45')}
      >
        {entry.label}
      </button>
    )
  }
  const downloading = useStore((state) => state.downloads.some((job) => job.state === 'waiting' || job.state === 'running'))
  const side = (id: 'library' | 'recipes' | 'stats' | 'civitai' | 'addons' | 'merge', label: string, hint: string) => (
    <button
      type="button"
      aria-current={station === id ? 'page' : undefined}
      title={hint}
      onClick={() => goTo(station === id ? 'pick' : id)}
      className={cn(TAB, 'text-[13px]', station === id ? HERE : 'text-muted-foreground hover:text-foreground')}
    >
      {label}
      {/* A download waiting or running: a dot after the word, whatever the station. */}
      {id === 'civitai' && downloading && <span aria-label="downloading" className="ml-1.5 size-1.5 rounded-full bg-foreground" />}
    </button>
  )
  const [more, setMore] = useState(false)
  const canMerge = useStore((state) => !!state.options?.merge?.can)
  const hasFilms = useStore((state) => (state.options?.video?.models.length ?? 0) > 0)
  const hasSounds = useStore((state) => (state.options?.audio?.models.length ?? 0) > 0)
  const hasShapes = useStore((state) => (state.options?.mesh?.models.length ?? 0) > 0)
  const SIDES: ['library' | 'recipes' | 'stats' | 'civitai' | 'addons' | 'merge', string, string][] = inOrder([
    { id: 'library', label: t('Library'), hint: t('Every picture kept, found by its words, cards, checkpoint, LoRAs, date and marks') },
    { id: 'recipes', label: t('Recipes'), hint: t('The way of working kept as files: use again, hand to others') },
    { id: 'stats', label: t('Statistics'), hint: t('Which cards and settings get picked, and which never do') },
    { id: 'civitai', label: t('Civitai'), hint: t('Find models on Civitai, download them, post drafts') },
    ...(canMerge ? [{ id: 'merge', label: t('Merge'), hint: t('Checkpoints mixed into one, LoRAs baked in, a LoRA taken out of two checkpoints') }] : []),
    { id: 'addons', label: t('Add-ons'), hint: t('Packs of cards, LUTs, fonts, looks, recipes, sampling options, themes and translations made by others') },
  ]).map((entry) => [entry.id, entry.label, entry.hint] as ['library' | 'recipes' | 'stats' | 'civitai' | 'addons' | 'merge', string, string])
  const toolOrder = shown('fixTools', setup)
  const allTools: { id: FixTool; label: string; hint: string }[] = [
    { id: 'anatomy', label: t('Anatomy'), hint: t('Fingers, limbs, eyes, teeth: mark the spot and pick the tool') },
    { id: 'text', label: t('Text'), hint: t('Replace the gibberish text on clothes, signs and equipment') },
    { id: 'repaint', label: t('Repaint'), hint: t('Any spot: paint over it and say what should be there') },
    { id: 'extend', label: t('Extend'), hint: t('Grow the picture on any side: the model draws the new margins') },
    { id: 'redraw', label: t('Redraw'), hint: t('The whole picture again, with new words: new light and colours, or a new scene') },
    { id: 'adjust', label: t('Adjust'), hint: t('Tone, colour and sharpness, the way a photo editor does it: no model') },
  ]
  const tools = toolOrder.map((id) => allTools.find((tool) => tool.id === id)).filter((tool) => tool !== undefined)
  const settings = (
    <button
      type="button"
      aria-label={t('Settings')}
      aria-current={station === 'settings' ? 'page' : undefined}
      title={t('Settings: which stations and tools are shown, and in what order; setups to keep and hand to others')}
      onClick={() => goTo(station === 'settings' ? 'pick' : 'settings')}
      className={cn(ICON, 'ml-0.5', station === 'settings' && 'bg-secondary text-foreground')}
    >
      <Settings className="size-4" aria-hidden />
    </button>
  )
  return (
    <header className="flex h-11 shrink-0 items-center border-b bg-card px-3">
      {options && !options.standalone && <LeaveButton />}
      <span className="ml-3 mr-2 shrink-0 text-sm font-semibold tracking-tight">{t('NyxDiffusion')}</span>
      {options && (
        <nav aria-label={t('Stations')} className="flex shrink-0 items-center">
          {inOrder(PATH).map((entry, index) => [
            index > 0 && <ChevronRight key={`${entry.id}-then`} aria-hidden className="size-3.5 shrink-0 text-input" />,
            tab(entry),
            // The tools of Fix stand right after it, as a part of it.
            entry.id === 'fix' && station === 'fix' && (
              <div
                key="tools"
                role="group"
                aria-label={t('Tool of the Fix station')}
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
          {inOrder(BESIDE).filter((entry) => (entry.id !== 'video' || hasFilms) && (entry.id !== 'audio' || hasSounds) && (entry.id !== 'mesh' || hasShapes)).map(tab)}
        </nav>
      )}
      {options && (
        <span className="ml-auto flex min-w-0 items-center pl-3">
          {inTool ? (
            // In a tool the bar holds the picture's line, Keep and Close: what is kept of the way
            // of working folds into one menu, so that nothing in the bar is cut at 1280.
            <Popover.Root open={more} onOpenChange={setMore}>
              <Popover.Trigger asChild>
                <button type="button" title={SIDES.map(([, label]) => label).concat(t('Settings')).join(', ')} className={cn(TAB, 'gap-1 text-[13px] text-muted-foreground hover:text-foreground', more && 'text-foreground')}>
                  {t('More')}<ChevronDown className="size-3.5" aria-hidden />
                  {downloading && <span aria-label="downloading" className="ml-0.5 size-1.5 rounded-full bg-foreground" />}
                </button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content align="end" sideOffset={4} collisionPadding={8} className="z-50 flex w-44 flex-col rounded-lg border bg-card p-1 shadow-lg outline-none">
                  {SIDES.map(([id, label, hint]) => (
                    <button
                      key={id}
                      type="button"
                      title={hint}
                      onClick={() => {
                        setMore(false)
                        goTo(id)
                      }}
                      className="flex h-8 items-center rounded-md px-2 text-left text-[13px] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
                    >
                      {label}
                      {id === 'civitai' && downloading && <span aria-label="downloading" className="ml-1.5 size-1.5 rounded-full bg-foreground" />}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      setMore(false)
                      goTo('settings')
                    }}
                    className="flex h-8 items-center rounded-md px-2 text-left text-[13px] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
                  >
                    {t('Settings')}
                  </button>
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
          ) : (
            SIDES.map(([id, label, hint]) => <span key={id} className="contents">{side(id, label, hint)}</span>)
          )}
          {inTool ? (
            bar && (
              // What every tool has, in the same place: the seed and size, undo and redo, Keep, and Close last.
              <span className="ml-2 flex min-w-0 items-center gap-1.5">
                {(bar.seed || bar.size) && (
                  <span className="mr-1 shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground">
                    {[bar.seed && t('seed {0}', bar.seed), bar.size].filter(Boolean).join(' · ')}
                  </span>
                )}
                {bar.undo && (
                  <button type="button" aria-label={t('Undo')} title={bar.undoHint ?? t('Undo (Ctrl+Z)')} disabled={!bar.canUndo} onClick={bar.undo} className={ICON}>
                    <Undo2 className="size-4" aria-hidden />
                  </button>
                )}
                {bar.redo && (
                  <button type="button" aria-label={t('Redo')} title={bar.redoHint ?? t('Redo')} disabled={!bar.canRedo} onClick={bar.redo} className={ICON}>
                    <Redo2 className="size-4" aria-hidden />
                  </button>
                )}
                <Button className={cn('h-[30px] shrink-0', DISABLED)} disabled={!bar.canKeep} onClick={bar.keep} title={bar.keepHint ?? t('Keep the result: it takes the place of this picture in the tray')}>
                  {t('Keep')}</Button>
                <Button variant="outline" className="h-[30px] shrink-0" onClick={bar.close} title={t('Back to Pick (Esc)')}>
                  {t('Close')}</Button>
              </span>
            )
          ) : (
            <span className="ml-2 min-w-0 truncate text-xs text-muted-foreground" title={t('The checkpoint the host has loaded')}>
              {options.model || t('no model loaded')}
            </span>
          )}
          {/* In a tool the bar is full at 1280: the language and the theme are chosen outside it. */}
          {!inTool && (
            <>
              <LanguageMenu />
              <ThemeMenu />
              {settings}
            </>
          )}
        </span>
      )}
    </header>
  )
}

/** An error or a notice, floating over the bottom of the work area: it moves nothing. It lies
 * over the large view too, so that a notice of something done there can be undone there. */
export function Message() {
  const error = useStore((state) => state.error)
  const notice = useStore((state) => state.notice)
  const failed = useStore((state) => {
    const last = state.jobs[state.jobs.length - 1]
    return last?.state === 'failed' ? last : undefined
  })
  const dismiss = useStore((state) => state.dismiss)
  const undo = useStore((state) => state.noticeUndo)
  const [closed, setClosed] = useState('') // the failed job whose message was closed
  const wrong = error || (failed && failed.id !== closed ? t('The last job failed. {0}', failed.error) : '')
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
        'absolute bottom-2 left-1/2 z-40 flex max-w-[min(720px,calc(100%-32px))] -translate-x-1/2 items-start gap-3 rounded-md border bg-card py-2 pl-3 pr-2 text-[13px] leading-snug shadow-lg',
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
      {!wrong && undo && undo.notice === notice && (
        <button
          type="button"
          onClick={undo.run}
          className="-my-0.5 h-6 shrink-0 rounded border border-input px-2 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          {undo.label ?? t('Undo')}
        </button>
      )}
      <button
        type="button"
        aria-label={t('Close the message')}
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

const ENLARGE_ONLY = t('The upscaler alone, no pass of the model: seconds, and nothing of the picture changes. Details still run.')
const IDLE_LINE = t('Strength, tiles and Keep the pose do nothing with Enlarge only.')
const IN_TILES =
  t('The model goes over the picture one 1024 px piece at a time. For a card that runs out of memory at 2× and more. It makes nothing better, and where two pieces disagree a figure can come out half seen.')

/** How the picked pictures are finished, as one sentence that opens the settings, and the button that does it. */
function Finishing({ waiting }: { waiting: number }) {
  const upscalers = useStore((state) => state.options?.upscalers ?? [])
  const detail = useStore((state) => state.options?.detail ?? [])
  const base = useStore((state) => state.options?.finishBase)
  // `Keep the pose` only where the host can follow a pose at all.
  const posable = useStore((state) => !!state.options?.controls?.types.pose)
  const finish = useStore((state) => state.finish)
  const tray = useStore((state) => state.tray)
  // Two plain values: a selector that makes an object anew each time would never settle.
  const width = useStore((state) => state.request?.width ?? 0)
  const height = useStore((state) => state.request?.height ?? 0)
  const said = useStore((state) => state.options?.descriptions)
  const { setFinish, finishPicked } = useStore.getState()
  const [open, setOpen] = useState(false)
  const inside = useRef<HTMLDivElement>(null)
  useClosing(open, () => setOpen(false), inside)
  if (!finish) return null
  const fields = said?.fields
  /** A step as it is set now: what was set by hand, else what the host starts it with. */
  const stepOf = (name: string): DetailStep => {
    const start = detail.find((step) => step.name === name)
    const mine = finish.steps?.[name] ?? {}
    return { on: mine.on ?? true, confidence: mine.confidence ?? start?.confidence ?? 0.5, strength: mine.strength ?? start?.strength ?? 0.3 }
  }
  const setStep = (name: string, change: Partial<DetailStep>) => setFinish({ steps: { ...finish.steps, [name]: { ...stepOf(name), ...change } } })
  // Enlarging only: the model makes no pass, so what sets that pass does nothing. Its values are
  // kept, and still sent; the server leaves them aside.
  const only = !!finish.enlarge_only
  const number = (key: 'scale' | 'denoise', label: string, min: number, max: number, step: number, idle = false) => (
    <Hinted className={cn('min-w-0 flex-1', idle && 'opacity-45')} hint={{ name: label, value: String(finish[key]), entry: fields?.[key] }}>
    <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
      {label}
      <input
        type="number"
        className={cn(FIELD, 'h-8 tabular-nums text-foreground')}
        disabled={idle}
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
    </Hinted>
  )
  // In tiles: a finished picture of 1024 or less on both sides is one piece; the picked pictures
  // that cannot go in tiles are finished the plain way (the server judges; this reads ahead).
  const onePiece = width > 0 && height > 0 && enlarged(width, finish.scale) <= 1024 && enlarged(height, finish.scale) <= 1024
  const going = tray.filter((picture) => !picture.final)
  const plain = going.map((picture) => plainWay(picture.params, posable && !!finish.pose)).filter(Boolean)
  const reasons = [...new Set(plain)]
  const plainLine = !plain.length
    ? ''
    : reasons.length === 1
      ? t('{0} of the {1} picked {0|has|have} {2}: {0|it is|they are} finished the plain way.', plain.length, going.length, reasons[0])
      : t('{0} of the {1} picked are finished the plain way: {2}.', plain.length, going.length, reasons.join(', '))
  const sentence = finishingSentence({
    upscaler: finish.upscaler,
    scale: finish.scale,
    denoise: finish.denoise,
    enlargeOnly: only,
    tiles: !!finish.tiles,
    details: detailsOn(finish, detail),
    poseKept: posable && !!finish.pose,
  })
  return (
    <div ref={inside} className="flex min-w-0 shrink items-center gap-2">
      <button
        type="button"
        aria-expanded={open}
        aria-label={t('How pictures are finished: {0}', sentence)}
        title={t('How the picked pictures are finished. Press to change it.')}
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
        title={t('Enlarge the picked pictures and go over them with the model')}
      >
        {t('Finish')}{' '}{waiting || ''}
      </Button>
      {open && (
        <HintScope>
        <div
          role="dialog"
          aria-label={t('Finishing')}
          className="absolute bottom-full right-4 z-30 mb-[9px] flex max-h-[calc(100vh-100px)] w-[400px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-lg border bg-card shadow-lg"
        >
          <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-sm font-semibold">{t('Finishing')}</h2>
            <span className="text-right text-xs text-muted-foreground">{t('Applies by itself. Used for every picture you finish.')}</span>
          </div>
          {upscalers.length > 0 && (
            <Hinted
              hint={{
                name: t('Enlarge with'),
                value: finish.upscaler || 'the host’s own',
                entry: said?.upscalers[finish.upscaler] ?? fields?.upscaler,
              }}
            >
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                {t('Enlarge with')}<Select
                  label={t('Enlarge with')}
                  className="h-8 bg-background px-2 text-[13px] text-foreground"
                  value={finish.upscaler}
                  placeholder={t('The host’s own')}
                  options={upscalers}
                  onValueChange={(upscaler) => setFinish({ upscaler })}
                  detail={(name) => <ListDetail entry={said?.upscalers[name]} />}
                />
              </label>
            </Hinted>
          )}
          <div className="flex gap-3">
            {number('scale', t('How much larger'), 1, 4, 0.25)}
            {number('denoise', t('Strength'), 0.05, 1, 0.05, only)}
          </div>
          {width > 0 && height > 0 && (
            <p className="text-xs tabular-nums text-muted-foreground">
              {width} × {height} {' '}{t('becomes')}{' '}{enlarged(width, finish.scale)} × {enlarged(height, finish.scale)}.
            </p>
          )}
          <Hinted hint={{ name: t('Enlarge only'), value: only ? 'on' : 'off', entry: { summary: ENLARGE_ONLY, source: 'named' } }}>
            <div className="flex items-start justify-between gap-3">
              <label htmlFor="finish-enlarge-only" className="min-w-0 text-[13px]">
                <span className="font-medium">{t('Enlarge only')}</span>
                <span className="block text-[11px] leading-snug text-muted-foreground">{ENLARGE_ONLY}</span>
              </label>
              <Switch id="finish-enlarge-only" className="mt-0.5" checked={only} onCheckedChange={(checked) => setFinish({ enlarge_only: checked })} />
            </div>
          </Hinted>
          <Hinted hint={{ name: t('Go over it in tiles'), value: finish.tiles ? 'on' : 'off', entry: { summary: IN_TILES, source: 'named' } }}>
            <div className={cn('flex items-start justify-between gap-3', only && 'opacity-45')}>
              <label htmlFor="finish-tiles" className="min-w-0 text-[13px]">
                <span className="font-medium">{t('Go over it in tiles')}</span>
                <span className="block text-[11px] leading-snug text-muted-foreground">{IN_TILES}</span>
              </label>
              <Switch id="finish-tiles" className="mt-0.5" disabled={only} checked={!!finish.tiles} onCheckedChange={(checked) => setFinish({ tiles: checked })} />
            </div>
          </Hinted>
          {only ? (
            <p className="-mt-1 text-[11px] text-muted-foreground">{IDLE_LINE}</p>
          ) : (
            <>
              {onePiece && <p className="-mt-1 text-[11px] text-muted-foreground">{t('The finished picture is one piece: nothing changes.')}</p>}
              {finish.tiles && plainLine && <p className="-mt-1 text-[11px] leading-snug text-warning">{plainLine}</p>}
            </>
          )}
          {detail.length > 0 && (
            <>
              <hr className="border-border" />
              <Hinted className="flex items-center justify-between gap-3" hint={{ name: t('Details'), value: finish.detail ? 'on' : 'off', entry: fields?.details }}>
                <label htmlFor="finish-details" className="min-w-0 text-[13px]">
                  <span className="font-medium">{t('Details')}</span>
                  <span className="ml-2 text-xs text-muted-foreground">{t('repair parts, face and hands after enlarging')}</span>
                </label>
                <Switch id="finish-details" checked={finish.detail} onCheckedChange={(checked) => setFinish({ detail: checked })} />
              </Hinted>
              <div className="grid grid-cols-[1fr_5rem_5rem] items-center gap-x-2 gap-y-1.5 text-[13px]">
                <span className="text-xs text-muted-foreground">{t('Step')}</span>
                <Hinted className="text-xs text-muted-foreground" hint={{ name: t('How sure'), entry: fields?.confidence }}>
                  {t('How sure')}</Hinted>
                <Hinted className="text-xs text-muted-foreground" hint={{ name: t('Strength'), entry: fields?.detail_strength }}>
                  {t('Strength')}</Hinted>
                {detail.map((step) => {
                  const now = stepOf(step.name)
                  const field = (key: 'confidence' | 'strength') => (
                    <input
                      type="number"
                      aria-label={`${step.name}: ${key === 'confidence' ? t('how sure') : 'strength'}`}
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
                    <Hinted key={`${step.name}-on`} className="min-w-0" hint={{ name: step.name, value: step.model, entry: said?.detectors[step.model] }}>
                      <label className="flex min-w-0 items-center gap-2">
                        <input type="checkbox" checked={now.on} disabled={!finish.detail} onChange={(event) => setStep(step.name, { on: event.target.checked })} />
                        <span className="truncate">{step.name}</span>
                      </label>
                    </Hinted>,
                    <span key={`${step.name}-confidence`}>{field('confidence')}</span>,
                    <span key={`${step.name}-strength`}>{field('strength')}</span>,
                  ]
                })}
              </div>
              <span className="text-xs text-muted-foreground">{t('Done in this order, after enlarging.')}</span>
            </>
          )}
          {posable && (
            <>
              <hr className="border-border" />
              <div className={cn('flex items-start justify-between gap-3', only && 'opacity-45')}>
                <label htmlFor="finish-pose" className="min-w-0 text-[13px]">
                  <span className="font-medium">{t('Keep the pose')}</span>
                  <span className="block text-xs leading-snug text-muted-foreground">
                    {t('A picture made with a Pose reference or a pose guide is gone over with that pose followed again. Slower.')}</span>
                </label>
                <Switch id="finish-pose" className="mt-0.5" disabled={only} checked={!!finish.pose} onCheckedChange={(checked) => setFinish({ pose: checked })} />
              </div>
            </>
          )}
          {/* What was not set by hand follows the host's own settings (its hires fix and ADetailer tabs). */}
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              {Object.keys(base?.pass ?? {}).length > 0 ? t('What is not changed here is taken from the host’s own settings.') : ''}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={!(finish.own?.length || Object.keys(finish.steps ?? {}).length)}
              onClick={() => setFinish({ upscaler: base?.upscaler ?? finish.upscaler, scale: base?.scale ?? finish.scale, denoise: base?.denoise ?? finish.denoise, steps: {}, own: [] })}
            >
              {t('As at first')}</Button>
          </div>
          <FolderFinish />
          </div>
          <HintStrip className="mx-4 mb-3" />
        </div>
        </HintScope>
      )}
    </div>
  )
}

const LAST_FOLDER = 'nyxdiffusion.finishFolder'

/** `Finish a folder…`: every picture of a folder on the host's machine, finished with the
 * panel's settings as one new sheet. The path is typed: a browser cannot hand a folder over. */
function FolderFinish() {
  const { finishFolder } = useStore.getState()
  const [open, setOpen] = useState(false)
  const [folder, setFolder] = useState(() => {
    try {
      return window.localStorage.getItem(LAST_FOLDER) ?? ''
    } catch {
      return ''
    }
  })
  const [words, setWords] = useState('')
  const [sending, setSending] = useState(false)
  const [refused, setRefused] = useState('')
  const go = async () => {
    const path = folder.trim()
    if (!path || sending) return
    setSending(true)
    setRefused('')
    try {
      window.localStorage.setItem(LAST_FOLDER, path)
    } catch {
      // no storage: the folder is typed again next time
    }
    const said = await finishFolder(path, words)
    setSending(false)
    if (said) setRefused(said)
    else setOpen(false)
  }
  return (
    <div className="-mx-4 -mb-4 border-t px-4 py-2.5">
      <Popover.Root
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (next) setRefused('')
        }}
      >
        <Popover.Trigger asChild>
          <button
            type="button"
            className="flex items-center gap-1.5 text-xs text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            <Folder className="size-3" aria-hidden />
            {t('Finish a folder…')}</button>
        </Popover.Trigger>
        {/* Not in a portal: the finishing panel stays open while this is used. */}
        <Popover.Content
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          aria-label={t('Finish a folder')}
          // Esc closes this alone, not the finishing panel under it.
          onEscapeKeyDown={(event) => event.stopPropagation()}
          className="z-40 flex w-[400px] max-w-[calc(100vw-32px)] flex-col gap-2.5 rounded-lg border bg-card p-3.5 shadow-lg outline-none"
        >
          <div>
            <h3 className="text-[13px] font-bold">{t('Finish a folder')}</h3>
            <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
              {t('Every picture of a folder on the host’s machine, with the settings above. Each keeps the words its file says it was made with.')}</p>
          </div>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            {t('Folder on the host’s machine')}<input
              className={cn(FIELD, 'h-8 text-foreground')}
              placeholder="D:\SD\Output\2026-12-07"
              value={folder}
              onChange={(event) => setFolder(event.target.value)}
              onKeyDown={(event) => event.key === 'Enter' && void go()}
            />
            <span className="text-[11px]">{t('Type or paste its path: a browser cannot hand it over.')}</span>
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            {t('Words for pictures that say none')}<input className={cn(FIELD, 'h-8 text-foreground')} placeholder="optional" value={words} onChange={(event) => setWords(event.target.value)} />
          </label>
          <div className="flex justify-end gap-2">
            <Popover.Close asChild>
              <Button variant="ghost" size="sm">
                {t('Cancel')}</Button>
            </Popover.Close>
            <Button variant="outline" size="sm" disabled={!folder.trim() || sending} onClick={() => void go()}>
              {t('Finish the folder')}</Button>
          </div>
          {refused && <p className="text-xs text-destructive">{refused}</p>}
        </Popover.Content>
      </Popover.Root>
    </div>
  )
}

/** How far along the path a picture in work has come, in the order of the path. Lettering is
 * beside the path: a lettered picture stays with what was done to it before its lettering. */
const STATES = ['draft', 'finished', 'fixed'] as const
type TrayState = (typeof STATES)[number]
const STATE_WORDS: Record<TrayState, string> = { draft: t('draft'), finished: t('finished'), fixed: t('fixed') }
const stateOf = (picture: Picture): TrayState => {
  if (!picture.final) return 'draft'
  if (picture.last === 'lettered') return picture.reached ?? 'finished'
  return picture.last || 'finished'
}
/** Whether what stands in the tray for a picture has lettering on it: its last version, or a
 * comic page, which is lettered from the start. */
const letteredOf = (picture: Picture) => (picture.final ? picture.last === 'lettered' : picture.params.fixed === 'letter')

/** A picture in work: a small button that opens it large, as before. What else can be done
 * with it stands in a small panel above it, which opens when the pointer rests on it or the
 * keyboard reaches it, so the picture itself is never covered. */
function TrayItem({ picture, small, open, setOpen }: { picture: Picture; small: boolean; open: boolean; setOpen: (id: string | null) => void }) {
  const { mark, view, openFix, openLetter, openVideo, openMesh } = useStore.getState()
  const films = useStore((state) => (state.options?.video?.models.length ?? 0) > 0)
  const shapes = useStore((state) => (state.options?.mesh?.models.length ?? 0) > 0)
  const inFix = useStore((state) => (state.station === 'fix' || state.station === 'letter') && state.fixing === picture.id)
  const timer = useRef<number | null>(null)
  const shown = picture.final || picture.id
  const state = stateOf(picture)
  const lettered = letteredOf(picture)
  const seed = String(picture.params.seed ?? '')
  const saved = picture.params.page
  /** Open or close a moment later: moving from the picture into the panel must not close it. */
  const soon = (next: boolean) => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setOpen(next ? picture.id : null), 150)
  }
  const now = (next: boolean) => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    setOpen(next ? picture.id : null)
  }
  const act = (what: () => void) => () => {
    now(false)
    what()
  }
  return (
    <Popover.Root open={open} onOpenChange={(next) => !next && now(false)}>
      <Popover.Anchor asChild>
        <button
          type="button"
          aria-label={t('Seed {0}, {1}{2}', seed, state, lettered ? ', lettered' : '')}
          aria-haspopup="dialog"
          aria-expanded={open}
          // A finished picture opens beside the version it was made from, found once its
          // versions are known (handoff 25).
          onClick={() => view({ ids: [shown], index: 0, beside: null, before: picture.final ? '' : null })}
          onPointerEnter={() => soon(true)}
          onPointerLeave={() => soon(false)}
          onFocus={(event) => event.currentTarget.matches(':focus-visible') && now(true)}
          onBlur={(event) => {
            // Tab into the panel keeps it open; anywhere else closes it.
            if (!(event.relatedTarget as HTMLElement | null)?.closest('[data-tray-panel]')) now(false)
          }}
          className={cn(
            'relative block shrink-0 overflow-hidden rounded outline-none focus-visible:ring-2 focus-visible:ring-foreground',
            small ? 'h-9 w-7' : 'h-[46px] w-9',
            // The picture the tool on the page is open for.
            inFix && 'ring-2 ring-foreground',
          )}
        >
          <img src={api.imageUrl(shown, 'thumb', shown === picture.id && picture.early)} alt="" className="h-full w-full object-cover" />
          {lettered && (
            <span
              title={t('Lettered')}
              aria-label={t('Lettered')}
              className="absolute bottom-0.5 right-0.5 flex size-3.5 items-center justify-center rounded-[3px] bg-[hsl(var(--canvas)/0.85)] text-foreground"
            >
              <MessageSquare className="size-2.5" aria-hidden />
            </span>
          )}
        </button>
      </Popover.Anchor>
      {/* Right after the picture in the page, so that Tab goes from the picture into it. */}
      <Popover.Content
        data-tray-panel
        side="top"
        sideOffset={8}
        align="center"
        collisionPadding={8}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        // The keyboard stands on the picture while the panel is open: that is not a reason to close it.
        onFocusOutside={(event) => event.preventDefault()}
        onPointerEnter={() => soon(true)}
        onPointerLeave={() => soon(false)}
        onBlur={(event) => {
          const next = event.relatedTarget as HTMLElement | null
          if (!next || (!event.currentTarget.contains(next) && !next.closest('[data-tray-panel]'))) now(false)
        }}
        className="z-40 flex flex-col gap-2 rounded-lg border bg-card p-2.5 shadow-lg outline-none"
      >
        <p className="text-xs tabular-nums text-muted-foreground">
          {saved ? (
            // A kept comic page has no seed: its name, and what it is.
            t('{0} · comic page', picture.params.imported || 'comic page')
          ) : (
            <>
              {t('seed')}{' '}{seed} · {picture.relettering ? t('{0} · lettering to put back', picture.adjusted ? 'adjusted' : state) : state}
              {lettered && !picture.relettering ? t(' · lettered') : ''}
            </>
          )}
        </p>
        <div className="flex gap-1.5">
          {saved ? (
            // A comic page kept from Letter opens again as a page: its panels, crops and text.
            <button
              type="button"
              onClick={act(() => {
                useLetter.getState().requestPage({ kind: 'saved', project: saved.project, number: saved.number })
                openLetter(picture.id)
              })}
              title={t('Open this page in Letter, panels and text')}
              className={PANEL_BUTTON}
            >
              {t('Open the page')}</button>
          ) : (
            <>
              <button type="button" onClick={act(() => openFix(picture.id))} title={t('Send to Fix')} className={PANEL_BUTTON}>
                {t('Fix')}</button>
              <button type="button" onClick={act(() => openLetter(picture.id))} title={t('Send to Letter')} className={PANEL_BUTTON}>
                {t('Letter')}</button>
              {films && (
                <button type="button" onClick={act(() => openVideo(picture.id))} title={t('Start a film on this picture')} className={PANEL_BUTTON}>
                  {t('Animate')}</button>
              )}
              {shapes && (
                <button type="button" onClick={act(() => openMesh(picture.id))} title={t('Make a 3D model of this picture')} className={PANEL_BUTTON}>
                  {t('Make 3D')}</button>
              )}
            </>
          )}
          <button type="button" onClick={act(() => void mark(picture.id, { picked: false }))} className={PANEL_BUTTON}>
            {t('Take out of work')}</button>
        </div>
      </Popover.Content>
    </Popover.Root>
  )
}

const PANEL_BUTTON =
  'h-7 shrink-0 rounded-md border border-input px-2.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60'

/** The pictures taken into work: always in view, whatever the station. With nothing in work
 * it is one line. They stand in groups by how far along the path they have come, in its
 * order; a lettered picture carries a mark. How pictures are finished is not shown inside the tools of Fix and Letter, and the
 * tray is lower there. */
export function Tray() {
  const tray = useStore((state) => state.tray)
  const inTool = useStore((state) => state.station === 'fix' || state.station === 'letter')
  const [open, setOpen] = useState<string | null>(null)
  const [cut, setCut] = useState({ left: false, right: false })
  const row = useRef<HTMLDivElement>(null)
  const waiting = tray.filter((picture) => !picture.final).length
  // Where the groups are cut by the edge of their room, the edge fades: there is more that way.
  const measure = () => {
    const element = row.current
    if (!element) return
    const next = { left: element.scrollLeft > 1, right: element.scrollLeft + element.clientWidth < element.scrollWidth - 1 }
    setCut((was) => (was.left === next.left && was.right === next.right ? was : next))
  }
  useLayoutEffect(() => {
    measure()
    const element = row.current
    if (!element) return
    const watch = new ResizeObserver(measure)
    watch.observe(element)
    return () => watch.disconnect()
  })
  const groups = STATES.map((state) => ({ state, pictures: tray.filter((picture) => stateOf(picture) === state) })).filter((group) => group.pictures.length)
  return (
    <footer
      className="relative flex shrink-0 items-center gap-3 border-t bg-card px-4"
      style={{ height: tray.length ? (inTool ? TRAY_TOOL : TRAY_FULL) : TRAY_EMPTY }}
    >
      <span className="shrink-0 text-xs text-muted-foreground">
        {t('In work')}<span className="ml-1 tabular-nums text-foreground">{tray.length}</span>
      </span>
      {tray.length === 0 ? (
        <span className="truncate text-xs text-muted-foreground">{t('Pick pictures on a sheet: they stay here, also after a restart.')}</span>
      ) : (
        <>
          <div className="relative min-w-[120px] flex-1 self-stretch">
            <div
              ref={row}
              onScroll={measure}
              // The wheel moves the groups sideways: the tray has no room for a scrollbar. A
              // panel that is open closes, since its picture moves away from under the pointer.
              // (Not on every scroll: the keyboard reaching a picture scrolls it into view.)
              onWheel={(event) => {
                if (!row.current || !event.deltaY) return
                row.current.scrollLeft += event.deltaY
                setOpen(null)
              }}
              className={cn('flex h-full items-center overflow-x-auto px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden', inTool ? 'gap-2.5' : 'gap-3.5')}
            >
              {groups.map((group, index) => [
                index > 0 && <span key={`${group.state}-line`} aria-hidden className={cn('w-px shrink-0 bg-border', inTool ? 'h-[22px]' : 'h-7')} />,
                <div key={group.state} role="group" aria-label={STATE_WORDS[group.state]} className={cn('flex shrink-0 items-center', inTool ? 'gap-2.5' : 'gap-3.5')}>
                  <span className="shrink-0 text-xs text-muted-foreground">{STATE_WORDS[group.state]}</span>
                  <div className="flex shrink-0 gap-1.5">
                    {group.pictures.map((picture) => (
                      <TrayItem key={picture.id} picture={picture} small={inTool} open={open === picture.id} setOpen={setOpen} />
                    ))}
                  </div>
                </div>,
              ])}
            </div>
            {cut.left && <span aria-hidden className="pointer-events-none absolute inset-y-0 left-0 w-6 bg-gradient-to-r from-card to-transparent" />}
            {cut.right && <span aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-6 bg-gradient-to-l from-card to-transparent" />}
          </div>
          {!inTool && (
            <button
              type="button"
              disabled={!tray.some(pageable)}
              title={tray.some(pageable) ? undefined : t('Nothing in work to put on a page')}
              onClick={() => useStore.getState().setComicOpen(true)}
              className={cn(
                'flex h-[30px] shrink-0 items-center gap-1.5 rounded-md border border-input px-2.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60',
                DISABLED,
              )}
            >
              <LayoutPanelTop className="size-3" aria-hidden />
              {t('Make a comic page…')}</button>
          )}
          {!inTool && (
            <button
              type="button"
              disabled={!tray.length}
              title={tray.length ? t('Pictures in work laid on a canvas, then redrawn as one') : t('Nothing in work to lay on a canvas')}
              onClick={() => useStore.getState().setCollageOpen(true)}
              className={cn(
                'flex h-[30px] shrink-0 items-center gap-1.5 rounded-md border border-input px-2.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60',
                DISABLED,
              )}
            >
              <Shapes className="size-3" aria-hidden />
              {t('Make a collage…')}</button>
          )}
          {!inTool && (
            <button
              type="button"
              onClick={() => useStore.getState().setDraftOpen(true)}
              className="flex h-[30px] shrink-0 items-center gap-1.5 rounded-md border border-input px-2.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              <ArrowUp className="size-3" aria-hidden />
              {t('Post a draft to Civitai…')}</button>
          )}
          {!inTool && <Finishing waiting={waiting} />}
        </>
      )}
    </footer>
  )
}
