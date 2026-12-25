import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Slider as SliderPrimitive } from 'radix-ui'
import { ArrowLeft, ChevronDown, ImagePlus, PersonStanding, X } from 'lucide-react'

import { api } from '@/api'
import { Select, SliderField, Switch, ToggleGroup } from '@/components/ui/controls'
import { cn } from '@/lib/utils'
import { GOING_ON, familyOf, useStore } from '@/store'
import type { Guide, GuideMode, Options } from '@/types'
import { t } from '@/lib/i18n'
import { AddButton, BlockHead } from './PanelBlock'
import { PoseEditor } from './PoseEditor'

/* Guides: the request's ControlNet units, by their name on the page (handoff 12). A guide
 * follows one reference card closely in one way: its pose, its edges, its depth and so on. */

/** The kinds' names and lines on the page, by the server's type. */
export const KINDS: Record<string, { name: string; line: string }> = {
  pose: { name: t('Pose'), line: t('the body’s pose as a skeleton; clothes, face and style come from the prompt') },
  lines: { name: t('Lines'), line: t('the drawn lines of the picture') },
  edges: { name: t('Edges'), line: t('the hard edges found in the picture; the thresholds set how many') },
  softedge: { name: t('Soft edges'), line: t('the outlines without fine detail') },
  scribble: { name: t('Scribble'), line: t('rough strokes, as a sketch has them') },
  depth: { name: t('Depth'), line: t('what is near and what is far') },
  normal: { name: t('Surfaces'), line: t('which way each surface faces') },
  segmentation: { name: t('Areas'), line: t('which area is which thing: sky, wall, person') },
  tile: { name: t('Detail'), line: t('the picture itself, drawn again with more detail') },
  recolor: { name: t('Light and dark'), line: t('the light and dark of the picture, coloured anew') },
  inpaint: { name: t('Fill'), line: t('a spot filled so that it fits what is around it') },
  qr: { name: t('QR code'), line: t('a QR code or a black and white shape drawn into the scene; at a weight of 1.1 the code scans, lower draws more scene but may not, so try it with a phone') },
}

/** What a preprocessor makes of the picture, in the words of each kind; the names are ControlNet's own. */
const READS: Record<string, string> = {
  pose: t('Finds the people in the picture and draws their skeletons.'),
  lines: t('Finds the drawn lines of the picture.'),
  edges: t('Finds the hard edges of the picture.'),
  softedge: t('Finds the outlines and leaves out the fine detail.'),
  scribble: t('Turns the picture into rough strokes.'),
  depth: t('Works out what is near (white) and what is far (black).'),
  normal: t('Works out which way each surface faces.'),
  segmentation: t('Splits the picture into areas by what is in them.'),
  tile: t('Blurs the picture a little, so that the detail is drawn anew.'),
  recolor: t('Leaves only the light and dark of the picture.'),
  inpaint: t('Prepares the picture for filling the masked spot.'),
  qr: t('Turns the picture black and white.'),
}

const kindName = (type: string) => KINDS[type]?.name ?? type

const MODES: Record<GuideMode, { label: string; line: string }> = {
  balanced: { label: t('Balanced'), line: t('The prompt and ControlNet have equal weight.') },
  prompt: { label: t('Prompt'), line: t('The prompt matters more; ControlNet only guides.') },
  picture: { label: t('ControlNet'), line: t('ControlNet matters more than the prompt. On SDXL it needs a weight of about 1.5 to 2; at 1 it has less effect than Balanced.') },
}

const NONE = 'none'
const QUIET =
  'inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-md border border-input px-2 text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground'

/** A new guide on a card: the first kind the host offers, with its first reader and model and the server's defaults. */
export function newGuide(ref: string, controls: NonNullable<Options['controls']>): Guide | null {
  const type = Object.keys(controls.types)[0]
  if (!type) return null
  return guideOfKind({ ref, type, preprocessor: NONE, model: '', ...controls.defaults }, type, controls)
}

/** A guide turned to another kind: that kind's first reader and model, its mode and settings back to their defaults. */
function guideOfKind(guide: Guide, type: string, controls: NonNullable<Options['controls']>): Guide {
  const kind = controls.types[type]
  return {
    ...guide,
    type,
    preprocessor: kind.preprocessors[0] ?? NONE,
    model: kind.models[0] ?? '',
    mode: controls.defaults.mode,
    settings: undefined,
  }
}

/** The names of the model families that take no guides, as the page says them. */
const FAMILY_NAMES: Record<string, string> = { anima: t('Anima'), zimage: 'Z-Image', flux2klein: t('FLUX.2 Klein') }

/** The guide's line in the request panel: weight, steps, who leads (when there is a choice), masked. */
function lineOf(guide: Guide, modes: number, steps: number) {
  return [
    t('weight {0}', guide.weight.toFixed(2)),
    t('steps {0}–{1}', ...stepsOf(guide.start, guide.end, steps)),
    modes > 1 ? MODES[guide.mode].label : '',
    guide.mask ? t('mask') : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

/** The `Guides` block of the request panel: a compact row for each guide; a click opens one. */
export function GuidesBlock({ open, onOpen, onClose, onAdd }: { open: number | null; onOpen: (index: number) => void; onClose: () => void; onAdd: () => void }) {
  const guides = useStore((state) => state.request?.controls ?? [])
  const controls = useStore((state) => state.options?.controls)
  const cards = useStore((state) => state.refCards)
  const steps = useStore((state) => state.request?.steps ?? 1)
  const { removeGuide } = useStore.getState()
  const most = controls?.max ?? 4
  // A model of a family of its own (Anima, Z-Image, FLUX.2 Klein) takes no guides, whatever
  // ControlNet files the host has.
  const family = useStore((state) => familyOf(state))
  const goingOn = useStore((state) => !!state.request?.switch)
  const offered = Object.keys(controls?.types ?? {}).length > 0 && !family
  return (
    <div className="flex flex-col gap-1.5">
      <BlockHead label={t('ControlNet')} count={`${guides.length}/${most}`}>
        {offered ? (
          <AddButton label={t('Add a ControlNet')} disabled={guides.length >= most || goingOn} onClick={onAdd} />
        ) : (
          // One word in the row; the sentence only while a ControlNet chosen before is left out.
          <span className="truncate">{family ? t('not with {0}', FAMILY_NAMES[family] ?? family) : t('no models for it')}</span>
        )}
      </BlockHead>
      {guides.length > 0 && offered && goingOn && <p className="text-xs leading-snug text-muted-foreground">{GOING_ON}</p>}
      {guides.length > 0 && family && (
        <p className="text-xs leading-snug text-muted-foreground">
          {FAMILY_NAMES[family] ?? family} {' '}{t('models take no ControlNet')}{t(': the next generation goes without these.')}
        </p>
      )}
      {guides.map((guide, index) => {
        const card = cards.find((entry) => entry.id === guide.ref)
        const modes = controls?.types[guide.type]?.modes.length ?? 1
        return (
          <div
            key={index}
            className={cn(
              'flex items-center gap-2 rounded-lg border bg-background p-1.5',
              open === index ? 'border-foreground/60' : 'border-border',
            )}
          >
            <button
              type="button"
              onClick={() => onOpen(index)}
              aria-label={t('Open ControlNet {0}: {1}', index + 1, kindName(guide.type))}
              className="flex min-w-0 flex-1 items-center gap-2 rounded text-left outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
            >
              <img src={api.referenceUrl(guide.ref, 'thumb')} alt="" className="h-[46px] w-9 shrink-0 rounded object-cover" title={card?.name} />
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-semibold">{index + 1} · {kindName(guide.type)}</span>
                <span className="truncate text-xs tabular-nums text-muted-foreground">{lineOf(guide, modes, steps)}</span>
              </span>
            </button>
            <button
              type="button"
              aria-label={t('Remove ControlNet {0}', index + 1)}
              title={t('Remove this ControlNet')}
              onClick={() => removeGuide(index)}
              className="size-7 shrink-0 rounded text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
            >
              ×
            </button>
            <button
              type="button"
              aria-label={open === index ? t('Close ControlNet {0}', index + 1) : t('Open ControlNet {0}', index + 1)}
              aria-expanded={open === index}
              onClick={() => (open === index ? onClose() : onOpen(index))}
              className="flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
            >
              <ChevronDown className={cn('size-4 transition-transform', open === index && 'rotate-180')} aria-hidden />
            </button>
          </div>
        )
      })}
    </div>
  )
}

/** The size of an element, followed as it changes. */
function useBox<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [box, setBox] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => setBox({ width: entry.contentRect.width, height: entry.contentRect.height }))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return [ref, box] as const
}

/** The readers asked for at least once in this page load: the first time takes longer. */
const readBefore = new Set<string>()

type Preview = { url: string; state: 'asking' | 'done' | 'failed'; first: boolean }

/** What the model sees of a guide's card: asked for by `ask()` with the guide as the store
 * has it then, and only the answer to the last request is shown. */
function usePreview(index: number) {
  const [preview, setPreview] = useState<Preview>({ url: '', state: 'done', first: false })
  const latest = useRef(0)
  const control = useRef<AbortController | null>(null)
  const url = useRef('')
  const ask = useCallback(() => {
    const current = useStore.getState().request?.controls?.[index]
    if (!current || current.preprocessor === NONE) return
    const mine = ++latest.current
    control.current?.abort()
    control.current = new AbortController()
    const reader = `${current.type}:${current.preprocessor}`
    const first = !readBefore.has(reader)
    setPreview((before) => ({ ...before, state: 'asking', first }))
    api
      .guidePreview(current, control.current.signal)
      .then((blob) => {
        if (mine !== latest.current) return
        readBefore.add(reader)
        if (url.current) URL.revokeObjectURL(url.current)
        url.current = URL.createObjectURL(blob)
        setPreview({ url: url.current, state: 'done', first: false })
      })
      .catch((error: Error) => {
        if (mine !== latest.current || error.name === 'AbortError') return
        setPreview((before) => ({ ...before, state: 'failed', first: false }))
      })
  }, [index])
  useEffect(
    () => () => {
      control.current?.abort()
      if (url.current) URL.revokeObjectURL(url.current)
    },
    [],
  )
  return [preview, ask] as const
}

/** The first and the last step a share of them covers, counted from one. */
const stepsOf = (start: number, end: number, steps: number): [number, number] => {
  const last = Math.max(1, Math.round(end * steps))
  return [Math.min(last, Math.floor(start * steps) + 1), last]
}

/** `Starting and ending step`: one track, two thumbs, the end at least one step after the start. */
function StepsRange({ start, end, steps, onChange }: { start: number; end: number; steps: number; onChange: (start: number, end: number) => void }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-muted-foreground">{t('Starting and ending step')}</span>
        <span className="tabular-nums text-foreground/80" title={`${start.toFixed(2)} – ${end.toFixed(2)}`}>
          {t('steps {0}–{1} of {2}', ...stepsOf(start, end, steps), steps)}
        </span>
      </div>
      <SliderPrimitive.Root
        className="relative flex h-4 w-full touch-none items-center select-none"
        min={0}
        max={1}
        step={0.05}
        minStepsBetweenThumbs={1}
        value={[start, end]}
        onValueChange={([from, to]) => onChange(from, to)}
      >
        <SliderPrimitive.Track className="relative h-1.5 w-full grow overflow-hidden rounded-full bg-secondary">
          <SliderPrimitive.Range className="absolute h-full bg-chosen" />
        </SliderPrimitive.Track>
        {[t('Start'), t('End')].map((label) => (
          <SliderPrimitive.Thumb
            key={label}
            aria-label={t('{0} of the steps it acts in', label)}
            className="block size-3.5 rounded-full border-2 border-chosen bg-background shadow outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
          />
        ))}
      </SliderPrimitive.Root>
    </div>
  )
}

/** A guide open in the middle column: the card and what the model sees of it, side by side,
 * with the settings at the right. Every change applies at once; there is no Apply. */
export function GuideEditor({ index, onBack, onPick }: { index: number; onBack: () => void; onPick: (what: 'card' | 'mask') => void }) {
  const guides = useStore((state) => state.request?.controls ?? [])
  const controls = useStore((state) => state.options?.controls)
  const cards = useStore((state) => state.refCards)
  const steps = useStore((state) => state.request?.steps ?? 1)
  const { setGuide, addReference } = useStore.getState()
  const guide = guides[index]
  // The map drawn over the picture, to see whether they agree; the pose set by hand.
  const [laid, setLaid] = useState(false)
  const [posing, setPosing] = useState(false)
  const [over, setOver] = useState(false)
  const [preview, ask] = usePreview(index)
  const [area, box] = useBox<HTMLDivElement>()
  const keyTimer = useRef<number | null>(null)
  const dragging = useRef(false)

  // What the preview depends on: asked for again whenever it changes by a select or a number.
  const looksKey = guide ? JSON.stringify([guide.ref, guide.type, guide.preprocessor, guide.resolution]) : ''
  useEffect(() => {
    ask()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [looksKey])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return target.blur()
      onBack()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onBack])

  if (!guide || !controls) return null
  const kind = controls.types[guide.type]
  const card = cards.find((entry) => entry.id === guide.ref)
  const mask = guide.mask ? cards.find((entry) => entry.id === guide.mask) : undefined
  const specs = kind?.settings?.[guide.preprocessor] ?? []
  const ratio = card && card.width > 0 && card.height > 0 ? card.width / card.height : 3 / 4
  // Two pictures of the card's proportions, side by side, as large as the room allows.
  const width = Math.max(0, Math.min((box.width - 16) / 2, box.height * ratio))
  const height = width / ratio

  /** A slider's value set: the preview is asked for when the thumb is let go, or 300 ms after the last key. */
  const settled = () => {
    if (keyTimer.current !== null) window.clearTimeout(keyTimer.current)
    if (dragging.current) {
      dragging.current = false
      ask()
    } else keyTimer.current = window.setTimeout(ask, 300)
  }
  const setSetting = (name: string, value: number) => setGuide(index, { settings: { ...(guide.settings ?? {}), [name]: value } })
  const resolution = controls.limits.resolution

  const picture = (label: string, source: string, dim: boolean, overlay?: ReactNode, under?: string) => (
    <div className="relative shrink-0 overflow-hidden rounded-md bg-canvas" style={{ width, height }}>
      {under && <img src={under} alt="" className="absolute inset-0 h-full w-full object-contain" />}
      {source && <img src={source} alt="" className={cn('relative h-full w-full object-contain', under ? 'opacity-60' : dim && 'opacity-40')} />}
      <span className="absolute left-1.5 top-1.5 rounded bg-[hsl(var(--canvas)/0.85)] px-1.5 py-0.5 text-2xs">{label}</span>
      {overlay}
    </div>
  )
  const asking = preview.state === 'asking'
  const seen =
    guide.preprocessor === NONE
      ? picture(t('The picture as it is'), api.referenceUrl(guide.ref, 'full'), false)
      : picture(
          t('What the preprocessor found'),
          preview.state === 'failed' ? '' : preview.url,
          asking,
          asking ? (
            <span className="absolute inset-0 flex items-center justify-center px-4 text-center text-xs">
              {preview.first ? t('Reading… the first time takes a few seconds.') : t('Reading…')}
            </span>
          ) : preview.state === 'failed' ? (
            <span className="absolute inset-0 flex items-center justify-center px-4 text-center text-xs text-muted-foreground">
              {t('The picture could not be read. Another preprocessor or other settings may work.')}</span>
          ) : null,
          laid && preview.state === 'done' && preview.url ? api.referenceUrl(guide.ref, 'full') : undefined,
        )

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex h-[30px] shrink-0 items-center gap-3 px-4 pt-[10px]">
        <button type="button" onClick={onBack} className={QUIET}>
          <ArrowLeft className="size-3.5" aria-hidden />
          {t('Back to the styles')}</button>
        <span className="shrink-0 text-sm font-bold tabular-nums">{t('ControlNet {0} · {1}', index + 1, kindName(guide.type))}</span>
        <span className="min-w-0 truncate text-xs text-muted-foreground" title={card?.name}>
          {t('What is found in the picture is repeated in the generation. Every change applies at once.')}</span>
      </div>
      <div className="flex min-h-0 flex-1 gap-4 p-4">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
          <div
            ref={area}
            className={cn('flex min-h-0 flex-1 items-start gap-4 rounded-md', over && 'ring-2 ring-chosen')}
            onDragOver={(event) => {
              if (!Array.from(event.dataTransfer.items).some((item) => item.kind === 'file' && item.type.startsWith('image/'))) return
              event.preventDefault()
              event.stopPropagation()
              if (useStore.getState().dragging) useStore.setState({ dragging: false })
              setOver(true)
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false)
            }}
            onDrop={(event) => {
              setOver(false)
              const file = Array.from(event.dataTransfer.files).find((entry) => entry.type.startsWith('image/'))
              if (!file) return
              event.preventDefault()
              event.stopPropagation()
              void addReference(file).then((id) => id && setGuide(index, { ref: id }))
            }}
          >
            {picture(t('The picture'), api.referenceUrl(guide.ref, 'full'), false)}
            {seen}
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <button type="button" className={QUIET} onClick={() => onPick('card')} title={t('Or drop a file on the picture')}>
              <ImagePlus className="size-3.5" aria-hidden />
              {t('Replace the picture')}</button>
            {guide.type === 'pose' && (
              <button type="button" className={QUIET} onClick={() => setPosing(true)} title={t('Move its joints, mirror it, add a figure')}>
                <PersonStanding className="size-3.5" aria-hidden />
                {t('Edit the pose')}</button>
            )}
            {guide.preprocessor !== NONE && (
              <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
                {t('Overlay on the picture')}
                <Switch checked={laid} onCheckedChange={setLaid} aria-label={t('Overlay on the picture')} />
              </label>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2.5 text-xs">
            {mask && <img src={api.referenceUrl(mask.id, 'thumb')} alt="" className="size-9 shrink-0 rounded object-cover" />}
            <span className="shrink-0 font-medium">{t('Mask')}</span>
            <span className="min-w-0 truncate text-muted-foreground">{mask ? t('acts only where the mask is white') : t('none: acts on the whole picture')}</span>
            <button type="button" className={QUIET} onClick={() => onPick('mask')}>
              {mask ? t('Replace the mask') : t('Choose a mask')}
            </button>
            {mask && (
              <button type="button" className={QUIET} onClick={() => setGuide(index, { mask: undefined })}>
                <X className="size-3.5" aria-hidden />
                {t('Remove the mask')}</button>
            )}
          </div>
          {posing && (
            <PoseEditor
              cardId={guide.ref}
              name={card?.name ?? ''}
              onClose={() => setPosing(false)}
              // The pose kept is the skeleton itself: nothing is left for a preprocessor to find.
              onSaved={(id, cards) => {
                useStore.setState({ refCards: cards })
                setGuide(index, { ref: id, preprocessor: NONE, settings: undefined })
              }}
            />
          )}
        </div>
        <div className="scroll-thin flex w-[280px] shrink-0 flex-col gap-3 overflow-y-auto pr-1">
          <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
            {t('Control type')}<Select
              value={guide.type}
              options={Object.keys(controls.types)}
              renderOption={kindName}
              onValueChange={(type) => setGuide(index, guideOfKind(guide, type, controls))}
            />
            {KINDS[guide.type] && <span className="leading-snug">{t('Repeats {0}.', KINDS[guide.type].line)}</span>}
          </label>
          <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
            {t('Preprocessor')}<Select
              value={guide.preprocessor}
              options={[...(kind?.preprocessors ?? []), NONE]}
              renderOption={(name) => (name === NONE ? t('none · the picture is a finished map') : name)}
              onValueChange={(preprocessor) => setGuide(index, { preprocessor, settings: undefined })}
            />
            <span className="leading-snug">
              {guide.preprocessor === NONE ? t('The picture itself goes to the model: a skeleton, a line drawing or a depth map made before.') : `${READS[guide.type] ?? ''} ${t('Its model may be downloaded on first use.')}`}
            </span>
          </label>
          <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
            {t('Model')}<Select value={guide.model} options={kind?.models ?? []} onValueChange={(model) => setGuide(index, { model })} />
          </label>
          <SliderField
            label={t('Control weight')}
            value={guide.weight}
            min={controls.limits.weight[0]}
            max={controls.limits.weight[1]}
            step={0.05}
            format={(value) => value.toFixed(2)}
            onChange={(weight) => setGuide(index, { weight })}
          />
          <StepsRange start={guide.start} end={guide.end} steps={steps} onChange={(start, end) => setGuide(index, { start, end })} />
          {kind && kind.modes.length > 1 && (
            <div className="flex flex-col gap-1.5 text-xs text-muted-foreground">
              {t('Control mode')}<ToggleGroup
                value={guide.mode}
                onValueChange={(mode) => setGuide(index, { mode })}
                items={kind.modes.map((mode) => ({ value: mode, label: MODES[mode].label }))}
                className="self-start"
              />
              <span className="leading-snug">{MODES[guide.mode].line}</span>
            </div>
          )}
          {guide.preprocessor !== NONE && (
          <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
            {t('Preprocessor resolution')}<input
              type="number"
              className="h-8 w-full rounded-md border border-input bg-transparent px-2.5 text-sm tabular-nums text-foreground outline-none placeholder:text-faint focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
              min={resolution[0]}
              max={resolution[1]}
              placeholder={t('Own size')}
              value={guide.resolution || ''}
              onChange={(event) => {
                const parsed = event.target.value === '' ? 0 : Number(event.target.value)
                if (!Number.isNaN(parsed)) setGuide(index, { resolution: Math.round(Math.min(resolution[1], Math.max(resolution[0], parsed))) })
              }}
            />
            <span className="leading-snug">{t('Empty: the size of the picture. A larger one finds finer detail and takes longer.')}</span>
          </label>
          )}
          {specs.map((spec) => (
            <div key={spec.name} onPointerDown={() => (dragging.current = true)}>
              <SliderField
                label={spec.label}
                value={guide.settings?.[spec.name] ?? spec.default}
                min={spec.min}
                max={spec.max}
                step={spec.integer ? 1 : (spec.max - spec.min) / 100}
                format={(value) => (spec.integer ? String(Math.round(value)) : value.toFixed(2))}
                onChange={(value) => setSetting(spec.name, spec.integer ? Math.round(value) : value)}
                onCommit={settled}
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
