import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, Box, ChevronDown, ChevronRight, Download, Eraser, FileOutput, Folder, ImagePlus, LayoutPanelTop, Loader2, MessageSquare, Redo2, Settings2, Shapes, Undo2, X } from 'lucide-react'
import { DropdownMenu, Popover } from 'radix-ui'

import { api } from '@/api'
import { modelItems } from '@/components/ModelPart'
import { Button, FOCUS, ICON_GHOST, QUIET_LINK, SMALL_OUTLINE } from '@/components/ui/button'
import { FolderField } from '@/components/ui/folder'
import { NumberStepper } from '@/components/ui/number'
import { openExport } from '@/components/ExportDialog'
import { useDroppedPictures } from '@/components/PicturePicker'
import { choosePictures } from '@/lib/openPictures'
import { newestOf, savePictures } from '@/lib/saving'
import { Select, Switch } from '@/components/ui/controls'
import { HintScope, HintNote, Hinted, ListDetail } from '@/components/Hint'
import { useClosing } from '@/lib/closing'
import { useHeaderPlace } from '@/lib/headerPlace'
import { useMessagePlace } from '@/lib/messagePlace'
import { canUndo, leave, undo, useMessages, type Said } from '@/lib/messages'
import { arrive } from '@/lib/motion'
import { detailerName, detailsOn, finishingSentence, plainWay } from '@/lib/loras'
import { pageable, PICTURE_DRAG } from '@/lib/pages'
import { useRestored } from '@/lib/restored'
import { RoomMessage, useRoom } from '@/components/RoomMessage'
import { addedNames } from '@/lib/recipeParts'
import { modelFile } from '@/lib/captions'
import { againFrom, versionNames } from '@/lib/versions'
import { cn } from '@/lib/utils'
import { FIX_TOOLS } from '@/components/FixPalette'
import { QuickFindButton } from '@/components/QuickFind'
import { reportProblem } from '@/lib/desktop'
import { STATIONS } from '@/components/Rail'
import { TourHint } from '@/components/Tour'
import { WatchedSign } from '@/components/Watched'
import { openWatching } from '@/lib/watching'
import { RestoredMessage } from '@/components/RestoredMessage'
import { nameOf, QueuePill } from '@/components/Queue'
import { DownloadsPill } from '@/stations/civitai/LeftParts'
import { AddonStationMenu, useStationRow } from '@/stations/addonstation/AddonStationView'
import type { ToolId } from '@/lib/layout'
import { fail, modelOf, toFinish, unfinished, useStore } from '@/store'
import { useStore as useLetter } from '@/stations/letter/store'
import type { DetailStep, Job, Picture, Version } from '@/types'
import { menuOf } from '@/components/PictureMenu'
import { t } from '@/lib/i18n'
import { placeIn } from '@/lib/toolJob'

/** The height of the tray with something in work, and with nothing. What is sized by the room
 * on the page (the whole sheet of Compare) counts with the full one, whatever the tray is at
 * the moment, so that picking the first picture moves nothing. */
export const TRAY_FULL = 66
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
  if (seconds < 90) return t('{0} s', Math.max(1, Math.round(seconds)))
  const minutes = Math.round(seconds / 60)
  if (minutes < 90) return t('{0} min', minutes)
  return t('{0} h {1} min', Math.floor(minutes / 60), minutes % 60)
}

/** A category as a word in a line: `STYLE` → `Style`. */
const cardCategoryWord = (category: string) => category.charAt(0).toUpperCase() + category.slice(1).toLowerCase()

/** A count with a thin space in the thousands: `1 504`. */
export const counted = (n: number) => n.toLocaleString('en-US').replace(/,/g, ' ')

const JOB_WORDS: Record<Job['kind'], string> = {
  sheet: t('Picture'),
  like: t('Picture'),
  finish: t('Hires fix'),
  repaint: t('Inpainting'),
  extend: t('Outpainting'),
  redraw: t('img2img running'),
  instruct: t('Changing'),
  matrix: t('Picture'),
  adjust: t('Adjusting'),
  card_pictures: t('Style preview'),
  go_on: t('Carrying on'),
  prepare: t('Getting Hires fix ready'),
  turbo: t('Building a TensorRT engine'),
  turbo_install: t('Installing TensorRT'),
  gguf_install: t('Installing the GGUF loader'),
  merge_save: t('Saving the merge'),
  lora_extract: t('Extracting a LoRA'),
  video: t('Video'),
  video_upscale: t('Enlarged video'),
  video_smooth: t('Smoother video'),
  portrait: t('Moving face'),
  audio: t('Sound'),
  mesh: t('3D model'),
  addon_tool: t('Tool of an add-on'),
}

/** A comparison is made as a plot is, and is Merge's. */
const wordOf = (job: Job) => (job.kind === 'matrix' && job.tries ? t('Compare') : (JOB_WORDS[job.kind] ?? t('Picture')))

/** What the engine calls a job, in the language of the page. A name given by a person in it stays as it is. */
function labelOf(job: Job): string {
  const label = job.label ?? ''
  if (label === 'Finishing a film') return t('Full steps of a video')
  if (label === 'Enlarging a film') return t('Enlarging a video')
  if (label === 'Putting frames between frames') return t('Making a video smoother')
  // Said by the kind of the job.
  if (['Video', 'Sound', '3D model'].includes(label)) return wordOf(job)
  const named = (begins: string) => (label.startsWith(begins) ? label.slice(begins.length) : '')
  if (job.kind === 'merge_save' && named('Saving ')) return t('Saving {0}', named('Saving '))
  if (job.kind === 'lora_extract' && named('Extracting ')) return t('Extracting {0}', named('Extracting '))
  if (job.kind === 'card_pictures' && label.startsWith('Card pictures')) return [t('Style previews'), named('Card pictures · ')].filter(Boolean).join(' · ')
  const preset = job.kind === 'adjust' ? /^Putting the preset (.+) on (\d+) pictures?( of a folder)?$/s.exec(label) : null
  if (preset) return preset[3] ? t('Putting the preset {0} on {1} {1|picture|pictures} of a folder', preset[1], preset[2]) : t('Putting the preset {0} on {1} {1|picture|pictures}', preset[1], preset[2])
  return label
}

/** What a job is, in a few words. One that says in words of its own what it does is named by them. */
export const jobName = (job: Job) =>
  (['card_pictures', 'adjust', 'addon_tool', 'merge_save', 'lora_extract'].includes(job.kind) && labelOf(job)) || wordOf(job)

/** How far a job has got, in a few words: "Picture 5 of 8". With `jobs`, a sheet made while a
 * run of card pictures waits for it says so. */
export function jobLine(job: Job, jobs?: Job[]) {
  if (job.state === 'waiting') return t('Waiting')
  const label = labelOf(job)
  // A job that says what it does in words (Adjust's look on every picture) is named by them.
  // A run of card pictures says which card it is on, and how long is left once 3 are made.
  if (job.kind === 'card_pictures') {
    if (job.state === 'paused') return t('{0}: paused at {1} of {2} · goes on after the generation', label || t('Style previews'), job.done, job.total)
    if (job.current) {
      const card = [job.currentCategory && cardCategoryWord(job.currentCategory), job.current].filter(Boolean).join(' · ')
      const left = job.done >= 3 && job.each ? t(' · about {0} left', roughly(job.each * (job.total - job.done))) : ''
      return t('{0}: {1} of {2} · {3}{4}', label || t('Style previews'), placeIn(job), job.total, card, left)
    }
  }
  if (job.kind === 'go_on' && job.state === 'paused') return t('Half-way pictures: paused at {0} of {1} · go on after the rest', job.done, job.total)
  const waits = jobs?.some((entry) => entry.kind === 'card_pictures' && entry.state === 'paused') ? t(' · style previews paused') : ''
  if (waits) return `${label || wordOf(job)}${label ? ':' : ''} ${t('{0} of {1}', placeIn(job), job.total)}${waits}`
  if (label) return t('{0}: {1} of {2}', label, placeIn(job), job.total)
  return `${wordOf(job)} ${t('{0} of {1}', placeIn(job), job.total)}${job.tiles ? t(' · in tiles') : ''}`
}

/** The disabled look of a main button: never a dimmed orange one. */
/** Disabled, the same for a button made by hand as for Button: the reason goes in its title. */
export const DISABLED = 'disabled:cursor-not-allowed disabled:bg-disabled disabled:text-disabled-foreground disabled:opacity-100 disabled:shadow-none'

/** The model a station of its own kind makes with, and its state in words; null where it is the checkpoint. */
function useOwnModel(station: string): { name: string; hint: string } | null {
  const options = useStore((state) => state.options)
  const chosen = useStore((state) => state.stationModels[station])
  const making = useStore((state) => state.jobs.some((job) => job.state === 'running' && (job.kind === station || job.kind.startsWith(`${station}_`))))
  if (station !== 'video' && station !== 'audio' && station !== 'mesh') return null
  const name = chosen ?? options?.[station]?.models[0]?.name ?? ''
  return { name, hint: !name ? t('This station needs a model of its own') : making ? t('Working now') : t('The model this station uses. It is loaded when the generation starts.') }
}

/** The model the next generation takes, in the top bar: pressed, it is a plain list of the
 * models, as the list of checkpoints of WebUI. The dot says that it is loaded already. */
function ModelPill({ other }: { other: { name: string; hint: string } | null }) {
  const options = useStore((state) => state.options)
  const model = useStore(modelOf)
  const choice = useStore((state) => (state.stationChoice?.station === state.station ? state.stationChoice : null))
  if (!options) return null
  const names = other ? (choice?.names ?? []) : options.models
  const name = other ? other.name : model
  const loaded = !other && !!model && model === options.model
  return (
    <Select
      label={t('Model')}
      title={other ? other.hint : loaded ? t('The model is loaded') : model ? t('Loaded when the generation starts') : undefined}
      className="h-7 w-auto max-w-72 justify-start gap-1.5 rounded-full border-border bg-raised px-2.5 text-xs font-medium shadow-elevation-1"
      value={names.includes(name) ? name : ''}
      placeholder={other ? t('no model here') : t('no model loaded')}
      disabled={!names.length}
      onValueChange={(picked) => (other ? choice?.pick(picked) : useStore.getState().pickModel(picked))}
      items={other ? [...(names.includes(name) ? [] : [{ value: '', label: name || t('no model here'), disabled: true }]), ...names.map((one) => ({ value: one, label: one }))] : modelItems(options, model)}
      before={<Box className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
      after={
        <>
          {options.processor && (
            <span className="shrink-0 rounded-sm border border-warning/50 bg-warning/10 px-1 text-2xs font-semibold" title={t('Everything is made on the processor, without a graphics card. A picture takes minutes.')}>CPU</span>
          )}
          {loaded && <span aria-hidden data-loaded className="size-1.5 shrink-0 rounded-full bg-success" />}
        </>
      }
    />
  )
}

const ICON = cn(ICON_GHOST, 'size-[30px]')
/** The bar above the work area: the station's name and what it does, and at the right its own
 * controls. In a tool: the picture's line, undo and redo, Keep, and Close last; elsewhere the
 * model loaded. The stations themselves are in the rail (Rail.tsx). */
export function TopBar() {
  const options = useStore((state) => state.options)
  const station = useStore((state) => state.station)
  const fixTool = useStore((state) => state.fixTool)
  const bar = useStore((state) => state.toolBar)
  const inTool = station === 'fix' || station === 'letter'
  const added = options?.fixAddons?.find((entry) => entry.tool === fixTool)
  // A tool of an add-on is named as the add-on names it, its line its description.
  const tool = station !== 'fix' ? undefined : added ? { label: added.label, hint: added.description || t('From the add-on “{0}”.', added.addon) } : FIX_TOOLS[fixTool as ToolId]
  const addonStation = useStationRow()
  const fromAddon = station.startsWith('station:')
  // A station of an add-on is named as its add-on names it; gone, by the word "Add-on".
  const own = fromAddon ? { label: addonStation?.label ?? t('Add-on'), hint: addonStation?.description ?? '' } : STATIONS[station as Exclude<typeof station, `station:${string}`>]
  const place = useHeaderPlace((state) => state.place)
  // Video, Audio and 3D make with a model of their own, not with the checkpoint.
  const other = useOwnModel(station)
  return (
    <header className="relative flex h-[var(--bar-height)] shrink-0 items-center gap-2 border-b bg-card px-4">
      <h1 className="shrink-0 text-lg font-semibold" title={own.hint}>{own.label}</h1>
      {tool && (
        <>
          <ChevronRight aria-hidden className="size-3.5 shrink-0 text-faint" />
          <span className="shrink-0 text-lg font-semibold" title={tool.hint}>{tool.label}</span>
        </>
      )}
      {/* Where one is, not what the station is for: that is the tooltip of its name. */}
      <span className="ml-1 min-w-0 truncate text-sm text-muted-foreground" title={place || undefined}>
        {place}
      </span>
      {fromAddon ? (
        <>
          <AddonStationMenu />
          <QueuePill />
          <WatchedSign />
          <DownloadsPill />
        </>
      ) : options && (
        <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-3">
          <QueuePill />
          <WatchedSign />
          <DownloadsPill />
          <QuickFindButton />
          {inTool ? (
            bar && (
              // What every tool has, in the same place: the seed and size, undo and redo, Keep, and Close last.
              <>
                {(bar.seed || bar.size) && (
                  <span className="mr-1 shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground">
                    {[bar.seed && t('seed {0}', bar.seed), bar.size].filter(Boolean).join(' · ')}
                  </span>
                )}
                {/* Always in their places, greyed while there is nothing to take back. */}
                <button type="button" aria-label={t('Undo')} title={bar.undoHint ?? t('Undo (Ctrl+Z)')} disabled={!bar.undo || !bar.canUndo} onClick={bar.undo} className={ICON}>
                  <Undo2 className="size-4" aria-hidden />
                </button>
                <button type="button" aria-label={t('Redo')} title={bar.redoHint ?? t('Redo (Ctrl+Y)')} disabled={!bar.redo || !bar.canRedo} onClick={bar.redo} className={ICON}>
                  <Redo2 className="size-4" aria-hidden />
                </button>
                <Button className={cn('h-[30px] shrink-0', DISABLED)} disabled={!bar.canKeep} onClick={bar.keep} title={bar.keepHint ?? t('Keep the result: it takes the place of this picture in the tray')}>
                  {bar.keepLabel ?? t('Keep')}</Button>
                <Button variant="outline" className="h-[30px] shrink-0" onClick={bar.close} title={t('Back to the results (Esc)')}>
                  {t('Close')}</Button>
              </>
            )
          ) : (
            <>
              <span data-tour="ready" className="inline-flex rounded-full"><ModelPill other={other} /></span>
              {(station === 'compose' || station === 'civitai') && <TourHint steps={['ready']} />}
            </>
          )}
        </span>
      )}
    </header>
  )
}

const NOTICE_MS = 5000

const MESSAGE = 'pointer-events-auto flex max-w-full items-start gap-3 rounded-md border bg-card py-2 pl-3 pr-2 text-sm leading-snug shadow-lg'

/** What a job that failed was, by its own words when it has some, and why; `more`: how many others failed for the same reason. */
const failure = (job: Job, more: number) => {
  const words = (job.words ?? '').replace(/\s+/g, ' ')
  const what = words ? `${nameOf(job)} “${words.length > 60 ? `${words.slice(0, 60).trim()}…` : words}”` : nameOf(job)
  return more ? t('Not made: {0} and {1} more. {2}', what, more, job.error) : t('Not made: {0}. {1}', what, job.error)
}

/** The errors and the notices, floating over the bottom of the work area: they move nothing.
 * They lie over the large view too, so that a notice of something done there can be undone
 * there. The newest stands lowest; an error lies under them all. The bar of a selection stays free
 * under them: an error stays until it is closed. Jobs that failed are told after it, one reason at
 * a time, the newest first: what covers one is not the end of it. */
export function Message() {
  const error = useStore((state) => state.error)
  const said = useMessages((state) => state.said)
  // One that failed among others is told too: those after it would hide it.
  const jobs = useStore((state) => state.jobs)
  const report = reportProblem()
  const [closed, setClosed] = useState<string[]>([]) // the failed jobs whose message was closed
  const failed = jobs.filter((job) => job.state === 'failed' && !job.passed && !closed.includes(job.id))
  const newest = failed.at(-1)
  // What was read once the message is closed. A station may say a job's error as its own.
  const reason = error || newest?.error
  const read = failed.filter((job) => job.error === reason)
  const wrong = error || (newest ? failure(newest, read.length - 1) : '')
  // None leaves while one is pointed at or has the focus: they would move under the pointer.
  const [held, setHeld] = useState(false)
  // One that went from under the pointer or the focus holds the rest no longer.
  const restored = useRestored(({ told }) => !!told && told.day !== null && !told.seen)
  const crowded = useRoom(({ drafts }) => drafts > 0)
  const count = said.length + (wrong ? 1 : 0) + (restored ? 1 : 0) + (crowded ? 1 : 0)
  const counted = useRef(count)
  useEffect(() => {
    if (count < counted.current) setHeld(false)
    counted.current = count
  }, [count])
  const place = useRef<HTMLDivElement>(null)
  useMessagePlace(place, held, count)
  if (!count) return null
  const close = () => {
    setClosed([...closed, ...read.map((job) => job.id)])
    useStore.setState({ error: '' })
  }
  // The first sentence of an error says what went wrong; the rest explains.
  const cut = wrong.search(/[.!?](\s|$)/)
  const first = cut < 0 ? wrong : wrong.slice(0, cut + 1)
  return (
    <div
      ref={place}
      onPointerOver={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
      className="pointer-events-none absolute bottom-2 left-1/2 z-40 flex [body:has([data-selection-bar])_&]:bottom-[84px] w-max max-w-[min(720px,calc(100%-32px))] -translate-x-1/2 flex-col items-center gap-1.5"
    >
      <RestoredMessage className={MESSAGE} />
      <RoomMessage className={MESSAGE} />
      {said.map((entry) => (
        <Notice key={entry.id} entry={entry} undoable={canUndo(said, entry)} held={held} />
      ))}
      {wrong && (
        // An error is there at once, to be read, and stays until it is closed.
        <div role="alert" className={cn(MESSAGE, 'border-destructive')}>
          <p className="min-w-0">
            <span className="font-semibold text-destructive">{first}</span>
            {wrong.slice(first.length)}
          </p>
          {!error && report && (
            <button type="button" onClick={() => void report().catch(fail)} className={cn('-my-0.5 min-h-6 shrink-0 rounded text-muted-foreground underline underline-offset-2 hover:text-foreground', FOCUS)}>
              {t('Report a problem…')}</button>
          )}
          <CloseMessage onClick={close} />
        </div>
      )}
    </div>
  )
}

function CloseMessage({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" aria-label={t('Close the message')} onClick={onClick} className={cn(ICON_GHOST, '-my-0.5 size-6 rounded')}>
      <X className="size-3.5" aria-hidden />
    </button>
  )
}

function Notice({ entry, undoable, held }: { entry: Said; undoable: boolean; held: boolean }) {
  useEffect(() => {
    if (held || entry.undo?.stays) return
    const timer = window.setTimeout(() => leave(entry.id), NOTICE_MS)
    return () => window.clearTimeout(timer)
  }, [entry, held])
  return (
    <div role="status" className={cn(MESSAGE, 'nx-show border-input')}>
      <p className="min-w-0">{entry.text}</p>
      {undoable && (
        <button type="button" onClick={() => undo(entry.id)} className={cn(SMALL_OUTLINE, '-my-0.5')}>
          {entry.undo?.label ?? t('Undo')}
        </button>
      )}
      <CloseMessage onClick={() => leave(entry.id)} />
    </div>
  )
}

const FIELD = 'w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

/** The size a picture is enlarged to: as the hosts work it out, to whole eights. */
const enlarged = (side: number, scale: number) => Math.max(64, Math.round((side * scale) / 8) * 8)

/** What stands under a switch; the whole of it is in the hint at the foot of the panel. */
const ENLARGE_ONLY_SHORT = t('No model pass: it takes seconds.')
const IN_TILES_SHORT = t('For a graphics card short of memory at 2× or more.')
const ENLARGE_ONLY = t('Only the upscaler runs, without a model pass: it takes seconds and preserves the picture. Details still run.')
const IDLE_LINE = t('Denoising strength, tiles and Keep the pose do nothing with Enlarge only.')
const IN_TILES =
  t('The model works in 1024 px tiles. Use this if your graphics card runs out of memory at 2× or more. It adds no detail, and mismatched tiles can cut off a figure.')

/** How the picked pictures are finished, as one sentence that opens the settings, and the button that does it.
 * `bare`: the settings alone, asked for from elsewhere while nothing is picked. */
function Finishing({ waiting, bare }: { waiting: number; bare?: boolean }) {
  const upscalers = useStore((state) => state.options?.upscalers ?? [])
  const detail = useStore((state) => state.options?.detail ?? [])
  const base = useStore((state) => state.options?.finishBase)
  const defaults = useStore((state) => state.options?.modelDefaults)
  // `Keep the pose` only where the host can follow a pose at all.
  const posable = useStore((state) => !!state.options?.controls?.types.pose)
  const finish = useStore((state) => state.finish)
  const models = useStore((state) => state.options?.models)
  const loaded = useStore((state) => state.options?.model)
  const tray = useStore((state) => state.tray)
  const jobs = useStore((state) => state.jobs)
  const finishAsked = useStore((state) => state.finishAsked)
  // Opened for one picture from its menu, whatever was made of it already.
  const one = useStore((state) => (state.finishFor ? (state.tray.find((entry) => entry.id === state.finishFor) ?? state.find(state.finishFor)) : undefined))
  const again = !!one && !unfinished(one)
  // Made again it starts from an earlier version: that one is shown, with its size and what is left out.
  const [past, setPast] = useState<{ of: string; versions: Version[] } | null>(null)
  useEffect(() => {
    if (!one || !again) return
    let here = true
    void api.versions(one.id).then(({ versions }) => here && setPast({ of: one.id, versions }), () => undefined)
    return () => void (here = false)
  }, [one, again])
  // Two plain values: a selector that makes an object anew each time would never settle.
  const asked = { width: useStore((state) => state.request?.width ?? 0), height: useStore((state) => state.request?.height ?? 0) }
  const said = useStore((state) => state.options?.descriptions)
  const { finishAgain, setFinish, finishPicked, setOpenPanel } = useStore.getState()
  const open = useStore((state) => state.openPanel === 'finish')
  const setOpen = (next: boolean) => setOpenPanel('finish', next)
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
    <span className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
      {label}
      <NumberStepper label={label} disabled={idle} min={min} max={max} step={step} value={finish[key]} onChange={(to) => setFinish({ [key]: to })} className="text-foreground" />
    </span>
    </Hinted>
  )
  // The size they come out at: of the picked pictures when they are of one size, of the next
  // generation while nothing waits; pictures of several sizes have no one answer.
  const going = one ? [one] : toFinish({ tray, jobs, finishAsked })
  const start = again && past?.of === one.id ? againFrom(past.versions) : null
  const sizes = again ? [start ? `${start.source.width}x${start.source.height}` : '0x0'] : [...new Set(going.map((picture) => `${picture.width}x${picture.height}`))]
  const [width, height] = sizes.length === 1 ? sizes[0].split('x').map(Number) : sizes.length ? [0, 0] : [asked.width, asked.height]
  const becomes = width > 0 && height > 0 ? `${enlarged(width, finish.scale)} × ${enlarged(height, finish.scale)}` : ''
  // In tiles: a finished picture of 1024 or less on both sides is one piece; the picked pictures
  // that cannot go in tiles are finished the plain way (the server judges; this reads ahead).
  const onePiece = width > 0 && height > 0 && enlarged(width, finish.scale) <= 1024 && enlarged(height, finish.scale) <= 1024
  const plain = going.map((picture) => plainWay(picture.params, posable && !!finish.pose)).filter(Boolean)
  const reasons = [...new Set(plain)]
  const plainLine = !plain.length
    ? ''
    : reasons.length === 1
      ? t('{0} of the {1} picked {0|has|have} {2}: Hires fix goes without tiles there.', plain.length, going.length, reasons[0])
      : t('Hires fix runs without tiles for {0} of the {1} picked: {2}.', plain.length, going.length, reasons.join(', '))
  const lost = finish.tiles && !only ? going.filter((picture) => (picture.params.refs ?? []).some((pick) => pick.kind === 'character' || pick.kind === 'face')).length : 0
  const untried = going.filter((picture) => defaults?.[picture.params.model ?? '']?.family === 'other').length
  const details = detailsOn(finish, detail)
  // Said before the press: what of the picture does not go into it, and another checkpoint in place of its own.
  const left: string[] = []
  if (one && start) {
    const names = versionNames(past!.versions)
    if (start.later.length) left.push(t('Made later, so not in the result: {0}.', start.later.map((version) => names[version.id]).join(', ')))
    const posed = !!finish.pose && ((one.params.refs ?? []).some((pick) => pick.kind === 'pose') || (one.params.controls ?? []).some((unit) => unit.type === 'pose'))
    const lies = [one.params.regions?.prompts?.length ? addedNames(['regions']) : '', posed ? t('Pose') : ''].filter(Boolean)
    if (!only && start.moved && lies.length) left.push(t('It was cropped or extended, so left out: {0}.', lies.join(', ')))
  }
  const own = one && !only ? modelFile(one.params.model ?? '') : ''
  const wanted = own.toLowerCase()
  if (own && models?.length && !models.some((name) => modelFile(name).toLowerCase() === wanted))
    left.push('modelHash' in one!.params
      ? t('No checkpoint here is called {0}. Unless the same file is here under another name, {1} is used.', own, modelFile(loaded ?? ''))
      : t('The checkpoint {0} is not here: {1} is used.', own, modelFile(loaded ?? '')))
  const sentence = finishingSentence({
    upscaler: finish.upscaler,
    scale: finish.scale,
    denoise: finish.denoise,
    steps: finish.hires_steps,
    enlargeOnly: only,
    tiles: !!finish.tiles,
    details,
    poseKept: posable && !!finish.pose,
  })
  return (
    <div ref={inside} className="flex min-w-0 shrink items-center gap-2">
      {!bare && <button
        type="button"
        data-tray-action
        aria-expanded={open}
        aria-label={t('Hires fix: {0}', sentence)}
        title={`${sentence}\n${t('Hires fix of the picked pictures: upscaler, denoising strength and detailers. Press to change it.')}`}
        onClick={() => setOpen(!open)}
        className={cn(
          'flex h-[38px] min-w-0 items-center gap-2 rounded-md border border-input px-2.5 text-left text-xs tabular-nums text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
          open && 'bg-accent text-foreground',
        )}
      >
        <Settings2 className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 leading-tight">
          <span className="block truncate font-medium text-foreground">{t('Hires fix settings')}</span>
          <span className="block truncate text-2xs">{[`×${finish.scale}`, becomes, only ? t('enlarge only') : ''].filter(Boolean).join(' · ')}</span>
        </span>
      </button>}
      {!bare && <Button
        variant="outline"
        data-tray-action
        className="h-[38px] shrink-0"
        disabled={!waiting}
        onClick={() => void finishPicked()}
        title={t('Enlarge the picked pictures and go over them with the model')}
      >
        {t('Hires fix')}{' '}{waiting || ''}
      </Button>}
      {open && (
        <HintScope>
        <div
          role="dialog"
          aria-label={t('Hires fix')}
          className="absolute bottom-full right-4 z-30 mb-[9px] flex max-h-[calc(100vh-100px)] w-[400px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-lg border bg-card shadow-lg"
        >
          <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-sm font-semibold">{again ? t('Hires fix again') : t('Hires fix')}</h2>
            <span className="text-right text-xs text-muted-foreground">{t('Changes are saved automatically')}</span>
          </div>
          {upscalers.length > 0 && (
            <Hinted
              hint={{
                name: t('Upscaler'),
                value: finish.upscaler || t('The engine\'s own'),
                entry: said?.upscalers[finish.upscaler] ?? fields?.upscaler,
              }}
            >
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                {t('Upscaler')}<Select
                  label={t('Upscaler')}
                  className="h-8 bg-background px-2 text-sm text-foreground"
                  value={finish.upscaler}
                  placeholder={t('The engine\'s own')}
                  options={upscalers}
                  onValueChange={(upscaler) => setFinish({ upscaler })}
                  detail={(name) => <ListDetail entry={said?.upscalers[name]} />}
                />
              </label>
            </Hinted>
          )}
          <div className="flex items-end gap-3">
            {number('scale', t('Upscale by'), 1, 4, 0.25)}
            {number('denoise', t('Denoising strength'), 0.05, 1, 0.05, only)}
          </div>
          <Hinted className={cn('min-w-0', only && 'opacity-45')} hint={{ name: t('Hires steps'), value: String(finish.hires_steps || t('by the strength')), entry: fields?.hires_steps }}>
            <span className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
              {t('Hires steps (empty: by the strength)')}
              <NumberStepper label={t('Hires steps (empty: by the strength)')} disabled={only} min={0} max={150} step={1} start={20} value={finish.hires_steps || undefined} placeholder={t('by the strength')}
                onClear={() => setFinish({ hires_steps: 0 })} onChange={(to) => setFinish({ hires_steps: Math.round(to) })} className="text-foreground" />
            </span>
          </Hinted>
          {width > 0 && height > 0 && (
            <p className="flex items-baseline gap-2 tabular-nums" aria-label={t('{0} becomes {1}', `${width} × ${height}`, becomes)}>
              <span className="text-xs text-muted-foreground">{width} × {height} →</span>
              <span className="text-lg font-semibold">{becomes}</span>
            </p>
          )}
          {!becomes && going.length > 1 && <p className="text-xs text-muted-foreground">{t('The picked pictures are of several sizes: each is enlarged by this much.')}</p>}
          <Hinted hint={{ name: t('Enlarge only'), value: only ? t('on') : t('off'), entry: { summary: ENLARGE_ONLY, source: 'named' } }}>
            <div className="flex items-start justify-between gap-3">
              <label htmlFor="finish-enlarge-only" className="min-w-0 text-sm">
                <span className="font-medium">{t('Enlarge only')}</span>
                <span className="block text-2xs leading-snug text-muted-foreground">{ENLARGE_ONLY_SHORT}</span>
              </label>
              <Switch id="finish-enlarge-only" className="mt-0.5" checked={only} onCheckedChange={(checked) => setFinish({ enlarge_only: checked })} />
            </div>
          </Hinted>
          <Hinted hint={{ name: t('Tiled Hires fix'), value: finish.tiles ? t('on') : t('off'), entry: { summary: IN_TILES, source: 'named' } }}>
            <div className={cn('flex items-start justify-between gap-3', only && 'opacity-45')}>
              <label htmlFor="finish-tiles" className="min-w-0 text-sm">
                <span className="font-medium">{t('Tiled Hires fix')}</span>
                <span className="block text-2xs leading-snug text-muted-foreground">{IN_TILES_SHORT}</span>
              </label>
              <Switch id="finish-tiles" className="mt-0.5" disabled={only} checked={!!finish.tiles} onCheckedChange={(checked) => setFinish({ tiles: checked })} />
            </div>
          </Hinted>
          {only ? (
            <>
              <p className="-mt-1 text-2xs text-muted-foreground">{IDLE_LINE}</p>
              {/* Not a plain enlargement then: said where it is chosen. */}
              {Array.isArray(details) && (
                <p className="-mt-1 text-2xs leading-snug text-warning">{t('Details still run: they may change {0}.', details.map(detailerName).join(', '))}</p>
              )}
            </>
          ) : (
            <>
              {onePiece && <p className="-mt-1 text-2xs text-muted-foreground">{t('The finished picture is one piece: nothing changes.')}</p>}
              {lost > 0 && <p className="-mt-1 text-2xs leading-snug text-warning">{t('{0} of the {1} picked {0|follows|follow} a character reference, which tiles cannot do. ADetailer still follows it in the face.', lost, going.length)}</p>}
              {finish.tiles && plainLine && <p className="-mt-1 text-2xs leading-snug text-warning">{plainLine}</p>}
            </>
          )}
          {detail.length > 0 && (
            <>
              <hr className="border-border" />
              <Hinted className="flex items-center justify-between gap-3" hint={{ name: t('Details'), value: finish.detail ? t('on') : t('off'), entry: fields?.details }}>
                <label htmlFor="finish-details" className="min-w-0 text-sm">
                  <span className="font-medium">{t('Details')}</span>
                  <span className="ml-2 text-xs text-muted-foreground">{t('repair parts, face and hands after enlarging')}</span>
                </label>
                <Switch id="finish-details" checked={finish.detail} onCheckedChange={(checked) => setFinish({ detail: checked })} />
              </Hinted>
              {finish.detail && untried > 0 && <p className="-mt-1 text-2xs leading-snug text-warning">{t('{0} {0|picture is|pictures are} from a model not tried here: details are left out there.', untried)}</p>}
              <div className="grid grid-cols-[1fr_5rem_5rem] items-center gap-x-2 gap-y-1.5 text-sm">
                <span className="text-xs text-muted-foreground">{t('Step')}</span>
                <Hinted className="text-xs text-muted-foreground" hint={{ name: t('Confidence'), entry: fields?.confidence }}>
                  {t('Confidence')}</Hinted>
                <Hinted className="text-xs text-muted-foreground" hint={{ name: t('Denoising strength'), entry: fields?.detail_strength }}>
                  {t('Denoising strength')}</Hinted>
                {detail.map((step) => {
                  const now = stepOf(step.name)
                  const field = (key: 'confidence' | 'strength') => (
                    <NumberStepper
                      small
                      label={`${detailerName(step.name)}: ${key === 'confidence' ? t('Confidence') : t('Denoising strength')}`}
                      min={step.limits[key][0]}
                      max={step.limits[key][1]}
                      step={0.05}
                      disabled={!now.on || !finish.detail}
                      value={now[key]}
                      onChange={(to) => setStep(step.name, { [key]: to })}
                    />
                  )
                  return [
                    <Hinted key={`${step.name}-on`} className="min-w-0" hint={{ name: detailerName(step.name), value: step.model, entry: said?.detectors[step.model] }}>
                      <label className="flex min-w-0 items-center gap-2">
                        <input type="checkbox" checked={now.on} disabled={!finish.detail} onChange={(event) => setStep(step.name, { on: event.target.checked })} />
                        <span className="truncate">{detailerName(step.name)}</span>
                      </label>
                    </Hinted>,
                    <span key={`${step.name}-confidence`}>{field('confidence')}</span>,
                    <span key={`${step.name}-strength`}>{field('strength')}</span>,
                  ]
                })}
              </div>
              <span className="text-xs text-muted-foreground">
                {t('Done in this order, after enlarging.')}
                {detail.some((step) => step.most) && ` ${t('The most in one picture, the surest first: {0}.', detail.filter((step) => step.most).map((step) => `${detailerName(step.name)} ${step.most}`).join(', '))}`}
              </span>
            </>
          )}
          {posable && (
            <>
              <hr className="border-border" />
              <div className={cn('flex items-start justify-between gap-3', only && 'opacity-45')}>
                <label htmlFor="finish-pose" className="min-w-0 text-sm">
                  <span className="font-medium">{t('Keep the pose')}</span>
                  <span className="block text-xs leading-snug text-muted-foreground">
                    {t('Hires fix follows the pose reference or pose ControlNet the picture was made with. Slower.')}</span>
                </label>
                <Switch id="finish-pose" className="mt-0.5" disabled={only} checked={!!finish.pose} onCheckedChange={(checked) => setFinish({ pose: checked })} />
              </div>
            </>
          )}
          <div className="flex items-center justify-between gap-2">
            <span />
            <Button
              variant="outline"
              size="sm"
              disabled={!(finish.own?.length || finish.hires_steps || Object.keys(finish.steps ?? {}).length)}
              onClick={() => setFinish({ upscaler: base?.upscaler ?? finish.upscaler, scale: base?.scale ?? finish.scale, denoise: base?.denoise ?? finish.denoise, hires_steps: 0, steps: {}, own: [] })}
            >
              {t('Reset')}</Button>
          </div>
          {!one && <FolderFinish />}
          </div>
          {one && (
            <div className="flex shrink-0 flex-col gap-2 border-t px-4 py-3">
            {left.length > 0 && (
              <div className="scroll-thin flex max-h-28 flex-col gap-1 overflow-y-auto text-xs leading-snug text-warning [overflow-wrap:anywhere]">
                {left.map((line) => <p key={line}>{line}</p>)}
              </div>
            )}
            <div className="flex items-center gap-3">
              {again && !start
                ? <span className="h-12 w-10 shrink-0 rounded-[4px] bg-secondary" />
                : <img data-goes-in={start?.source.id ?? one.id} src={api.imageUrl(start?.source.id ?? (one.final || one.id), 'thumb')} alt={start ? t('What goes in: {0}', versionNames(past!.versions)[start.source.id]) : ''} title={start ? t('What goes in: {0}', versionNames(past!.versions)[start.source.id]) : undefined} className="h-12 w-10 shrink-0 rounded-[4px] bg-secondary object-cover" />}
              <p className="min-w-0 flex-1 text-xs leading-snug text-muted-foreground">{again && t('It starts from the version on the left. What there is already stays among the versions.')}</p>
              <Button autoFocus className="h-9 shrink-0" onClick={() => void finishAgain(one.id)}>{t('Hires fix')}</Button>
            </div>
            </div>
          )}
          <HintNote />
        </div>
        </HintScope>
      )}
    </div>
  )
}

const LAST_FOLDER = 'nyxdiffusion.finishFolder'

/** `Finish a folder…`: every picture of a folder on the host's machine, finished with the
 * panel's settings as one new sheet. */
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
  const [taken, setTaken] = useState<[number, number] | null>(null)
  // Closed while it is taken: no further part is asked for, and what went wrong is said on the page.
  const there = useRef(false)
  useEffect(() => {
    there.current = open
    return () => {
      there.current = false
    }
  }, [open])
  const go = async () => {
    const path = folder.trim()
    if (!path || sending) return
    setSending(true)
    setRefused('')
    try {
      window.localStorage.setItem(LAST_FOLDER, path)
    } catch {
      // no storage: the folder is chosen again next time
    }
    const said = await finishFolder(path, words, (done, all) => setTaken([done, all]), () => there.current)
    setSending(false)
    setTaken(null)
    if (said && !there.current) fail(said)
    else if (said) setRefused(said)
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
            className={cn(QUIET_LINK, 'flex items-center gap-1.5')}
          >
            <Folder className="size-3" aria-hidden />
            {t('Hires fix for a folder…')}</button>
        </Popover.Trigger>
        {/* Not in a portal: the finishing panel stays open while this is used. */}
        <Popover.Content
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          aria-label={t('Hires fix for a folder')}
          // Esc closes this alone, not the finishing panel under it.
          onEscapeKeyDown={(event) => event.stopPropagation()}
          className="z-40 flex w-[400px] max-w-[calc(100vw-32px)] flex-col gap-2.5 rounded-lg border bg-card p-3.5 shadow-lg outline-none"
        >
          <div>
            <h3 className="text-sm font-bold">{t('Hires fix for a folder')}</h3>
            <p className="mt-0.5 text-2xs leading-snug text-muted-foreground">
              {t('Processes every picture in a folder on the engine\'s computer with the settings above, 64 to a batch. Each keeps the prompt stored in its file.')}</p>
          </div>
          <FolderField label={t('Folder')} value={folder} onChange={setFolder} />
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            {t('Prompt for pictures with no prompt')}<input className={cn(FIELD, 'h-8 text-foreground')} placeholder={t('optional')} value={words} onChange={(event) => setWords(event.target.value)} />
          </label>
          <div className="flex justify-end gap-2">
            <Popover.Close asChild>
              <Button variant="ghost" size="sm">
                {t('Cancel')}</Button>
            </Popover.Close>
            <Button variant="outline" size="sm" disabled={!folder.trim() || sending} onClick={() => void go()}>
              {taken ? t('Taking {0} of {1}', ...taken) : sending ? t('Reading…') : t('Hires fix the folder')}</Button>
          </div>
          {refused && <p className="text-xs text-destructive">{refused}</p>}
          <button
            type="button"
            className={cn(QUIET_LINK, 'self-start border-t border-divider pt-2.5 text-left')}
            title={t('New pictures in the folder go through Hires fix as they arrive.')}
            onClick={() => {
              setOpen(false)
              useStore.getState().setOpenPanel('finish', false)
              openWatching({ kind: 'finish', folder: folder.trim() || undefined, prompt: words })
            }}
          >
            {t('Watch the folder for new pictures…')}</button>
        </Popover.Content>
      </Popover.Root>
    </div>
  )
}

/** How far along the path a picture in work has come, in the order of the path. Lettering is
 * beside the path: a lettered picture stays with what was done to it before its lettering. */
const STATES = ['draft', 'finished', 'fixed'] as const
type TrayState = (typeof STATES)[number]
const STATE_WORDS: Record<TrayState, string> = { draft: t('draft'), finished: t('hires fix'), fixed: t('fixed') }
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
  const { mark, view, openFix, openLetter, openVideo, openMesh, setVideoFirst, setVideoLast, setMeshFrom } = useStore.getState()
  const station = useStore((state) => state.station)
  const video = useStore((state) => state.options?.video)
  const videoModel = useStore((state) => state.stationModels.video)
  const onPage = useLetter((state) => state.source === 'page')
  const [all, setAll] = useState(false)
  const films = useStore((state) => (state.options?.video?.models.length ?? 0) > 0)
  const shapes = useStore((state) => (state.options?.mesh?.models.length ?? 0) > 0)
  // The one open: in the tool on the page, or large.
  const active = useStore((state) => ((state.station === 'fix' || state.station === 'letter') && state.fixing === picture.id) || state.viewing?.ids[state.viewing.index] === (picture.final || picture.id))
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
    if (!next) setAll(false)
    setOpen(next ? picture.id : null)
  }
  const act = (what: () => void) => () => {
    now(false)
    what()
  }
  const button = (label: string, title: string, run: () => void) => (
    <button key={label} type="button" onClick={act(run)} title={title} className={PANEL_BUTTON}>
      {label}</button>
  )
  // What the station on the page can do with the picture comes first; the rest is behind More.
  const family = video?.families[video.models.find((one) => one.name === videoModel)?.family ?? video.models[0]?.family ?? '']
  const usual: Record<string, React.ReactNode | false> = {
    fix: button(t('Fix'), t('Send to Fix'), () => openFix(picture.id)),
    letter: button(t('Letter'), t('Send to Letter'), () => openLetter(picture.id)),
    video: films && button(t('Animate'), t('Start video on this picture'), () => openVideo(shown)),
    mesh: shapes && button(t('Make 3D'), t('Make a 3D model of this picture'), () => openMesh(shown)),
  }
  const here: React.ReactNode[] = saved ? []
    : station === 'video' && family?.firstFrame ? [button(t('Use as first frame'), t('The video starts on this picture'), () => setVideoFirst(shown)),
      family.lastFrame && button(t('Use as last frame'), t('The video ends on this picture'), () => setVideoLast(shown))]
    : station === 'mesh' ? [button(t('Make 3D'), t('Make a 3D model of this picture'), () => setMeshFrom(shown))]
    : station === 'letter' && onPage && pageable(picture) ? [button(t('Put in a panel'), t('Into the picked panel, or the first empty one'), () => void useLetter.getState().putPicture(picture.clean || picture.id))]
    : station === 'fix' || station === 'letter' ? [usual[station]]
    : []
  const taken = station === 'mesh' ? 'mesh' : station === 'fix' || (station === 'letter' && !onPage) ? station : ''
  const others = Object.entries(usual).filter(([name, one]) => one && name !== taken).map(([, one]) => one)
  return (
    <Popover.Root open={open} onOpenChange={(next) => !next && now(false)}>
      <Popover.Anchor asChild>
        <button
          type="button"
          aria-label={t('Seed {0}, {1}{2}', seed, STATE_WORDS[state], lettered ? t(', lettered') : '')}
          aria-haspopup="dialog"
          aria-expanded={open}
          // Onto a panel of a comic page (Letter).
          draggable={pageable(picture)}
          onContextMenu={(event) => {
            now(false)
            menuOf(picture.id, { tray: true })(event)
          }}
          onDragStart={(event) => {
            now(false)
            event.dataTransfer.setData(PICTURE_DRAG, picture.clean || picture.id)
            event.dataTransfer.effectAllowed = 'copy'
          }}
          // A finished picture opens beside the version it was made from, found once its
          // versions are known.
          onClick={() => view({ ids: [shown], index: 0, beside: null, before: picture.final ? '' : null })}
          onPointerEnter={() => soon(true)}
          onPointerLeave={() => soon(false)}
          onFocus={(event) => event.currentTarget.matches(':focus-visible') && now(true)}
          onBlur={(event) => {
            // Tab into the panel keeps it open; anywhere else closes it.
            if (!(event.relatedTarget as HTMLElement | null)?.closest('[data-tray-panel]')) now(false)
          }}
          className={cn(
            'relative block shrink-0 overflow-hidden rounded-md outline-none transition-transform duration-instant hover:-translate-y-0.5 focus-visible:ring-2 focus-visible:ring-foreground',
            small ? 'h-9 w-7' : 'h-[50px] w-10',
            active && 'ring-2 ring-chosen',
          )}
        >
          <img
            src={api.imageUrl(shown, 'thumb', shown === picture.id && picture.early)}
            alt=""
            draggable={false}
            onLoad={(event) => arrive(event.currentTarget, `tray:${shown}`)}
            className="h-full w-full object-cover"
          />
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
            t('{0} · comic page', picture.params.imported || t('comic page'))
          ) : (
            <>
              {t('seed')}{' '}{seed} · {picture.relettering ? t('{0} · lettering to put back', picture.adjusted ? t('adjusted') : STATE_WORDS[state]) : STATE_WORDS[state]}
              {lettered && !picture.relettering ? t(' · lettered') : ''}
            </>
          )}
        </p>
        <div className="flex gap-1.5">
          {saved ? saved.number !== null && (
            // A comic page kept from Letter opens again as a page: its panels, crops and text.
            <button
              type="button"
              onClick={act(() => {
                useLetter.getState().requestPage({ kind: 'saved', project: saved.project, number: saved.number ?? 1 })
                openLetter(picture.id)
              })}
              title={t('Open this page in Letter, panels and text')}
              className={PANEL_BUTTON}
            >
              {t('Open the page')}</button>
          ) : (
            <>
              {here}
              {!here.length || all ? others : (
                <button type="button" aria-expanded={false} onClick={() => setAll(true)} title={t('Send it to another station')} className={PANEL_BUTTON}>
                  {t('More')}</button>
              )}
            </>
          )}
          {(picture.final || !picture.early) && button(t('Download'), t('PNG with its settings'), () => void savePictures([picture]))}
          <button type="button" onClick={act(() => void mark(picture.id, { picked: false }))} className={PANEL_BUTTON}>
            {t('Remove from tray')}</button>
        </div>
      </Popover.Content>
    </Popover.Root>
  )
}

/** What can be made of the pictures in work, as one menu: a comic page, a collage, a draft for
 * Civitai. Finish stays the one main button beside it. */
function WithThese() {
  const tray = useStore((state) => state.tray)
  const [open, setOpen] = useState(false)
  const item = (icon: React.ReactNode, label: string, run: () => void, why?: string, hint?: string) => (
    <button
      type="button"
      role="menuitem"
      disabled={!!why}
      title={why ?? hint}
      onClick={() => {
        setOpen(false)
        run()
      }}
      className="flex h-8 items-center gap-2 rounded-md px-2 text-left text-sm outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:text-disabled-foreground"
    >
      {icon}
      {label}
    </button>
  )
  const { setComicOpen, setCollageOpen, setDraftOpen } = useStore.getState()
  const whole = tray.filter((picture) => picture.final || !picture.early)
  const NONE = t('The pictures are not finished yet')
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          data-tray-action
          aria-haspopup="menu"
          className={cn(
            'flex h-[38px] shrink-0 items-center gap-1.5 rounded-md border border-input px-2.5 text-xs font-medium outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
            open && 'bg-accent',
          )}
        >
          <LayoutPanelTop className="size-3.5" aria-hidden />
          {t('With these')}
          <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          role="menu"
          aria-label={t('With these')}
          side="top"
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className="z-50 flex w-60 flex-col rounded-panel border bg-popover p-1 shadow-elevation-3 outline-none"
        >
          {item(<Download className="size-4 text-muted-foreground" aria-hidden />, t('Download all ({0})', whole.length), () => void savePictures(whole), whole.length ? undefined : NONE, t('PNG with its settings, the newest version of each'))}
          {item(<FileOutput className="size-4 text-muted-foreground" aria-hidden />, t('Export all…'), () => openExport(whole.map(newestOf)), whole.length ? undefined : NONE)}
          <span role="separator" className="mx-1 my-1 h-px shrink-0 bg-border" />
          {item(<LayoutPanelTop className="size-4 text-muted-foreground" aria-hidden />, t('Make a comic page…'), () => setComicOpen(true), tray.some(pageable) ? undefined : t('No tray pictures to place on a page'))}
          {item(<Shapes className="size-4 text-muted-foreground" aria-hidden />, t('Make a collage…'), () => setCollageOpen(true), tray.length ? undefined : t('No tray pictures to place on a canvas'), t('Tray pictures laid on a canvas, then redrawn as one'))}
          {item(<ArrowUp className="size-4 text-muted-foreground" aria-hidden />, t('Post a draft to Civitai…'), () => setDraftOpen(true))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

const PANEL_BUTTON =
  SMALL_OUTLINE

/** The pictures taken into work: always in view, whatever the station. With nothing in work
 * it is one line. They stand in groups by how far along the path they have come, in its
 * order; a lettered picture carries a mark. How pictures are finished is not shown inside the tools of Fix and Letter, and the
 * tray is lower there. */
/** How many pictures of each group stand in a row this wide; the rest of a group is behind its
 * `+N`, which takes a picture's place. Round by round, one more picture to each group while it
 * fits, so no group is left with only its `+N` while another shows all of its pictures. */
export function trayFit(counts: number[], labels: number[], width: number | null, thumb: number, gap: number): number[] {
  if (width === null) return counts
  const between = 6
  let room = width - 8 - labels.reduce((sum, label) => sum + label, 0) - counts.length * gap - Math.max(0, counts.length - 1) * (1 + 2 * gap)
  const cost = (shown: number, count: number) => {
    const items = shown + (shown < count ? 1 : 0)
    return items ? items * thumb + (items - 1) * between : 0
  }
  const shown = counts.map(() => 0)
  room -= counts.reduce((sum, count) => sum + cost(0, count), 0)
  for (let grew = true; grew; ) {
    grew = false
    counts.forEach((count, index) => {
      if (shown[index] >= count) return
      const more = cost(shown[index] + 1, count) - cost(shown[index], count)
      if (more <= room) {
        room -= more
        shown[index] += 1
        grew = true
      }
    })
  }
  return shown
}

/** Whether the groups have no room even as their names and one `+N` each. */
export function trayTight(labels: number[], width: number | null, thumb: number, gap: number): boolean {
  const least = 8 + labels.reduce((sum, label) => sum + label, 0) + labels.length * (gap + thumb) + Math.max(0, labels.length - 1) * (1 + 2 * gap)
  return width !== null && labels.length > 1 && least > width
}

/** The rest of a group, behind its `+N`: all its pictures in one panel above the tray. */
function TrayMore({ label, pictures, hidden, small, open, setOpen }: { label: string; pictures: Picture[]; hidden: number; small: boolean; open: string | null; setOpen: (id: string | null) => void }) {
  const [shown, setShown] = useState(false)
  return (
    <Popover.Root open={shown} onOpenChange={setShown}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={t('All {0} pictures of {1}', pictures.length, label)}
          className={cn(
            'flex shrink-0 items-center justify-center rounded-md border border-input bg-raised text-xs tabular-nums text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-foreground',
            small ? 'h-9 w-7' : 'h-[50px] w-10',
            shown && 'bg-accent text-foreground',
          )}
        >
          +{hidden}</button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          data-tray-panel
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={8}
          aria-label={label}
          className="z-40 flex max-h-[min(360px,var(--radix-popover-content-available-height))] w-[min(420px,calc(100vw-16px))] flex-col gap-2 overflow-y-auto rounded-lg border bg-card p-2.5 shadow-lg outline-none"
        >
          <p className="text-xs text-muted-foreground">
            {label}<span className="ml-1 tabular-nums text-foreground">{pictures.length}</span>
          </p>
          <div className="flex flex-wrap gap-1.5">
            {pictures.map((picture) => (
              <TrayItem key={picture.id} picture={picture} small={small} open={open === picture.id} setOpen={setOpen} />
            ))}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

const MENU_ROW = 'flex cursor-default select-none flex-col rounded-md px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-accent'

/** Taking pictures off the tray: its drafts, what is past them, or all of them. */
function TrayClear({ tray }: { tray: Picture[] }) {
  const drafts = tray.filter((picture) => stateOf(picture) === 'draft')
  const further = tray.filter((picture) => stateOf(picture) !== 'draft')
  const keep = useStore((state) => state.keep)
  const { clearTray } = useStore.getState()
  const row = (label: string, pictures: Picture[]) => (
    <DropdownMenu.Item className={MENU_ROW} onSelect={() => void clearTray(pictures.map((picture) => picture.id))}>
      <span className="flex gap-3">
        <span className="flex-1">{label}</span>
        <span className="tabular-nums text-muted-foreground">{pictures.length}</span>
      </span>
    </DropdownMenu.Item>
  )
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger aria-label={t('Clear the tray')} title={t('Clear the tray')} className={ICON_GHOST}>
        <Eraser aria-hidden />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content side="top" align="start" sideOffset={6} collisionPadding={8} className="z-50 flex w-72 flex-col rounded-panel border bg-popover p-1 shadow-elevation-3 outline-none">
          {drafts.length > 0 && further.length > 0 && row(t('Remove drafts from tray'), drafts)}
          {drafts.length > 0 && further.length > 0 && row(t('Remove all but drafts from tray'), further)}
          {row(drafts.length === tray.length ? t('Remove drafts from tray') : t('Remove all from tray'), tray)}
          {/* What becomes of the files, by the rule of Settings, Storage. */}
          {keep > 0 && drafts.length > 0 && (
            <p className="px-2 pb-1.5 pt-1 text-xs leading-snug text-muted-foreground">
              {t('No files are deleted now. The next batch deletes unpicked drafts older than the {0} newest batches.', keep)}</p>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

/** A picture from the disk into the tray. */
function OpenPicture({ words }: { words: string }) {
  const opening = useStore((state) => state.opening)
  return (
    <button type="button" aria-label={t('Open a picture…')} title={t('Open a picture from the disk (Ctrl+O). One copied is pasted with Ctrl+V.')} disabled={opening} onClick={() => choosePictures()} className={cn('flex h-6 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50', FOCUS)}>
      {opening ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <ImagePlus className="size-3.5" aria-hidden />}
      <span className={words}>{t('Open a picture…')}</span>
    </button>
  )
}

export function Tray() {
  const [over, drop] = useDroppedPictures({ onFiles: (files) => void useStore.getState().openPictures(files, true) })
  const tray = useStore((state) => state.tray)
  const inTool = useStore((state) => state.station === 'fix' || state.station === 'letter')
  // Enlarging and detail belong where pictures are made and chosen; a video, a sound or a 3D model has its own.
  const pictures = useStore((state) => !['video', 'audio', 'mesh'].includes(state.station))
  const finishing = useStore((state) => state.openPanel === 'finish')
  const single = useStore((state) => !!state.finishFor)
  const [open, setOpen] = useState<string | null>(null)
  const room = useRef<HTMLDivElement>(null)
  const labels = useRef<(HTMLSpanElement | null)[]>([])
  const [width, setWidth] = useState<number | null>(null)
  const [labelWidths, setLabelWidths] = useState<number[]>([])
  const waiting = useStore((state) => toFinish(state).length)
  const stages = STATES.map((state) => ({ name: STATE_WORDS[state], pictures: tray.filter((picture) => stateOf(picture) === state) })).filter((group) => group.pictures.length)
  // The room of the groups and the width of their names, measured once per change: what fits is
  // worked out from them, never by laying out a long row to see where it is cut.
  useLayoutEffect(() => {
    const element = room.current
    if (!element) return
    const read = () => setWidth((was) => (was === element.clientWidth ? was : element.clientWidth))
    read()
    const watch = new ResizeObserver(read)
    watch.observe(element)
    return () => watch.disconnect()
  }, [tray.length > 0])
  useLayoutEffect(() => {
    const next = stages.map((_, index) => labels.current[index]?.offsetWidth ?? 0)
    setLabelWidths((was) => (was.length === next.length && was.every((value, index) => value === next[index]) ? was : next))
  })
  const gap = inTool ? 10 : 14
  const thumb = inTool ? 28 : 40
  const measured = labelWidths.length === stages.length
  // A narrow window: one row of all of them, its name the tray's own, rather than a group cut off.
  const tight = measured && trayTight(labelWidths, width, thumb, gap)
  const groups = tight ? [{ name: '', pictures: tray }] : stages
  const fit = trayFit(
    groups.map((group) => group.pictures.length),
    tight ? [0] : groups.map((_, index) => labelWidths[index] ?? 0),
    measured ? width : null,
    thumb,
    gap,
  )
  const nameOf = (group: { name: string; pictures: Picture[] }, index: number) => (
    <span key={group.name} ref={(element) => void (labels.current[index] = element)} className="shrink-0 text-xs text-muted-foreground">
      {group.name}
      <span className="ml-1 tabular-nums text-foreground">{group.pictures.length}</span>
    </span>
  )
  return (
    <footer
      {...drop}
      className={cn('relative flex shrink-0 items-center gap-3 border-t bg-card px-4', over && 'outline-dashed outline-2 -outline-offset-2 outline-chosen')}
      style={{ height: tray.length ? (inTool ? TRAY_TOOL : TRAY_FULL) : TRAY_EMPTY }}
    >
      <span className="shrink-0 text-xs text-muted-foreground">
        {t('Tray')}<span className="ml-1 tabular-nums text-foreground">{tray.length}</span>
      </span>
      {tray.length > 0 && <TrayClear tray={tray} />}
      {/* In a narrow window the sign alone, so that the pictures keep their room. */}
      <OpenPicture words={tray.length ? 'hidden min-[1400px]:inline' : ''} />
      {tray.length === 0 ? (
        <>
          <span className="truncate text-xs text-muted-foreground">{t('Pick pictures in the results: they stay here, also after a restart.')}</span>
          {((!inTool && pictures) || single) && finishing && <Finishing waiting={0} bare />}
        </>
      ) : (
        <>
          <div ref={room} className="relative min-w-[120px] flex-1 self-stretch overflow-hidden">
            {/* Still measured, to know when the groups fit again. */}
            {tight && <div aria-hidden className="invisible absolute flex">{stages.map(nameOf)}</div>}
            <div className={cn('flex h-full items-center px-1', inTool ? 'gap-2.5' : 'gap-3.5')}>
              {groups.map((group, index) => [
                index > 0 && <span key={`${group.name}-line`} aria-hidden className={cn('w-px shrink-0 bg-border', inTool ? 'h-[22px]' : 'h-7')} />,
                <div key={group.name} role="group" aria-label={group.name || t('Tray')} className={cn('flex shrink-0 items-center', inTool ? 'gap-2.5' : 'gap-3.5')}>
                  {!tight && nameOf(group, index)}
                  {/* The newest of the group stand in the row (the one just taken in is seen); the
                      older ones are behind +N, at its head. */}
                  <div className="flex shrink-0 gap-1.5">
                    {fit[index] < group.pictures.length && (
                      <TrayMore label={group.name || t('Tray')} pictures={group.pictures} hidden={group.pictures.length - fit[index]} small={inTool} open={open} setOpen={setOpen} />
                    )}
                    {group.pictures.slice(group.pictures.length - fit[index]).map((picture) => (
                      <TrayItem key={picture.id} picture={picture} small={inTool} open={open === picture.id} setOpen={setOpen} />
                    ))}
                  </div>
                </div>,
              ])}
            </div>
          </div>
          {!inTool && pictures && <WithThese />}
          {!inTool && pictures ? <Finishing waiting={waiting} /> : single && finishing && <Finishing waiting={0} bare />}
        </>
      )}
    </footer>
  )
}
