import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { ToolPanel } from '@/components/ToolPanel'
import { crisp } from '@/lib/fit'
import { Minus, Plus } from 'lucide-react'

import { api } from '@/api'
import { Labeled } from '@/components/Sheet'
import { DISABLED } from '@/components/Shell'
import { Button } from '@/components/ui/button'
import { SliderField, Switch, SwitchField } from '@/components/ui/controls'
import { useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { cn } from '@/lib/utils'
import { WordsField } from '@/components/WordsField'
import { useVariants, VariantsField } from '@/components/Variants'
import { useStore, type Sides } from '@/store'
import { t } from '@/lib/i18n'
import { CanvasFrame, Compared } from '@/components/CanvasFrame'
import { VariantStrip } from '@/components/VariantStrip'
import { useCanvasView } from '@/lib/canvasView'
import { useCompare } from '@/lib/compare'
import { useHistory } from '@/lib/history'
import { modelName } from '@/lib/modelName'

/* Extend (handoff 14): the picture on a larger canvas, its new margins drawn by the model.
 * The frame is the picture with its four margins; an edge is dragged, a side typed, or a
 * shape picked. The server draws one side at a time (/fix/extend). */

type Side = keyof Sides
const SIDES: Side[] = ['left', 'right', 'top', 'bottom']
const SIDE_NAMES: Record<Side, string> = { left: t('Left'), right: t('Right'), top: t('Top'), bottom: t('Bottom') }
const EDGE_NAMES: Record<Side, string> = { left: t('The left side'), right: t('The right side'), top: t('The top side'), bottom: t('The bottom side') }
const OPPOSITE: Record<Side, Side> = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' }
/** Where each side's field stands round the small frame. */
const PLACES: Record<Side, string> = { left: 'col-start-1 row-start-2', right: 'col-start-3 row-start-2', top: 'col-start-2 row-start-1', bottom: 'col-start-2 row-start-3' }
const NONE: Sides = { left: 0, right: 0, top: 0, bottom: 0 }
const LARGEST = 4096
const STEP = 8
const SHAPES: [string, number, number][] = [
  ['1:1', 1, 1],
  ['4:3', 4, 3],
  ['3:2', 3, 2],
  ['16:9', 16, 9],
  ['21:9', 21, 9],
  ['3:4', 3, 4],
  ['2:3', 2, 3],
  ['9:16', 9, 16],
]
/** How much longer a frame grown on several sides takes, by how many sides it grows on. */
const SLOWER = [
  '',
  '',
  t('The model draws one side at a time, so two sides take about twice as long as one.'),
  t('The model draws one side at a time, so three sides take about three times as long as one.'),
  t('The model draws one side at a time, so four sides take about four times as long as one.'),
]

/** Strength, variants and the switch, kept across reloads; the sides are not. */
const KEPT = 'nyxdiffusion.extend'
type Kept = { strength: number; inpaint: boolean; both: boolean }
function storedKept(): Partial<Kept> {
  try {
    const value = JSON.parse(window.localStorage.getItem(KEPT) ?? 'null') as Partial<Kept> | null
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-faint focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
const QUIET =
  'h-8 rounded-md border border-input text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:text-muted-foreground disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground'

const down8 = (value: number) => Math.max(0, Math.floor(value / STEP) * STEP)
const near8 = (value: number) => Math.max(0, Math.round(value / STEP) * STEP)

function typing(target: EventTarget | null) {
  const element = target as HTMLElement | null
  return !!element && (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.tagName === 'SELECT')
}

/** A side's number field: − and + by 8; typing is rounded to 8 and clamped on Enter or on leaving. */
function SideField({
  label,
  value,
  most,
  disabled,
  onChange,
  onFocus,
  onBlur,
}: {
  label: string
  value: number
  most: number
  disabled: boolean
  onChange: (value: number) => void
  onFocus: () => void
  onBlur: () => void
}) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const commit = () => {
    const parsed = Number(text)
    const next = Number.isNaN(parsed) ? value : Math.min(most, near8(parsed))
    setText(String(next))
    onChange(next)
  }
  const button = 'flex h-8 w-6 shrink-0 items-center justify-center rounded-md border border-input outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground'
  return (
    <label className="flex min-w-0 flex-col items-center gap-1 text-xs text-muted-foreground">
      {label}
      <span className="flex w-full items-center gap-0.5">
        <button type="button" aria-label={t('{0}: 8 less', label)} className={button} disabled={disabled || value <= 0} onClick={() => onChange(Math.max(0, value - STEP))}>
          <Minus className="size-3.5" aria-hidden />
        </button>
        <input
          type="number"
          aria-label={label}
          className="h-8 w-full min-w-0 rounded-md border border-input bg-background px-0.5 text-center text-xs tabular-nums text-foreground outline-none [appearance:textfield] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground [&::-webkit-inner-spin-button]:appearance-none"
          value={text}
          min={0}
          max={most}
          step={STEP}
          disabled={disabled}
          onFocus={onFocus}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit()
          }}
          onBlur={() => {
            commit()
            onBlur()
          }}
        />
        <button type="button" aria-label={t('{0}: 8 more', label)} className={button} disabled={disabled || value >= most} onClick={() => onChange(Math.min(most, value + STEP))}>
          <Plus className="size-3.5" aria-hidden />
        </button>
      </span>
    </label>
  )
}

/** The Extend tool of the Fix station. Its name, the seed, Keep and Close are in the top bar. */
export function ExtendStation() {
  const fixing = useStore((state) => state.fixing)
  const picture = useStore((state) => state.tray.find((entry) => entry.id === state.fixing))
  const limits = useStore((state) => state.options?.extend)
  const fitModel = useStore((state) => state.options?.repaint.inpaintModel ?? '')
  const jobs = useStore((state) => state.jobs)
  const source = picture ? picture.final || picture.id : null

  const kept = useState(storedKept)[0]
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [sides, setSides] = useState<Sides>(NONE)
  // The sides the variants on the strip were made with: where the picture lies on them.
  const [made, setMade] = useState<Sides>(NONE)
  const [prompt, setPrompt] = useState('')
  const [strength, setStrength] = useState(kept.strength ?? limits?.strength ?? 1)
  const [count, setCount] = useVariants('extend')
  const [inpaint, setInpaint] = useState(kept.inpaint ?? false)
  // Both opposite sides grow alike: the picture stays in the middle.
  const [both, setBoth] = useState(kept.both ?? false)
  const [focused, setFocused] = useState<Side | null>(null)
  const [jobId, setJobId] = useState<string | null>(null)
  const [asked, setAsked] = useState(0)
  const [shown, setShown] = useState<string | null>(null)
  const drag = useRef<{ side: Side; x: number; y: number; from: number; scale: number } | null>(null)

  const job = jobs.find((entry) => entry.id === jobId)
  const running = job?.state === 'waiting' || job?.state === 'running'
  const variants = job?.pictures ?? []

  useEffect(() => {
    try {
      window.localStorage.setItem(KEPT, JSON.stringify({ strength, inpaint, both }))
    } catch {
      // Without storage the settings last until the page is loaded anew.
    }
  }, [strength, inpaint, both])

  // Another picture, or the kept variant became the picture: its size, and all sides at 0.
  useEffect(() => {
    setSize(null)
    setSides(NONE)
    setShown(null)
    setJobId(null)
    setAsked(0)
    if (!source) return
    const image = new Image()
    image.onload = () => setSize({ width: image.naturalWidth, height: image.naturalHeight })
    image.src = api.imageUrl(source, 'full')
    return () => {
      image.onload = null
    }
  }, [source])

  useEffect(() => {
    if (variants.length && shown === null) setShown(variants[0])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [variants.length])

  const W = size?.width ?? 0
  const H = size?.height ?? 0
  const most = limits?.most ?? 1024
  const side = Math.min(most, down8(Math.min(W, H) / 2))
  const wideFull = W >= LARGEST
  const tallFull = H >= LARGEST
  /** The most a side may be now: its own limit, and what the other side leaves of 4096. */
  const maxOf = (which: Side, now: Sides = sides) => {
    if (both) {
      // Shared out: half of what is left of 4096 on each.
      const full = which === 'left' || which === 'right' ? W : H
      return full >= LARGEST ? 0 : Math.min(side, down8((LARGEST - full) / 2))
    }
    if (which === 'left' || which === 'right') {
      if (wideFull) return 0
      return Math.min(side, down8(LARGEST - W - (which === 'left' ? now.right : now.left)))
    }
    if (tallFull) return 0
    return Math.min(side, down8(LARGEST - H - (which === 'top' ? now.bottom : now.top)))
  }
  const setSide = (which: Side, value: number) => {
    // A field left as it was says its value again: that is no change.
    if (value === sides[which]) return
    setSides((now) => {
      const next = Math.max(0, Math.min(maxOf(which, now), value))
      return { ...now, [which]: next, ...(both ? { [OPPOSITE[which]]: next } : {}) }
    })
    setShown(null)
  }
  const setAll = (next: Sides) => {
    setSides(next)
    setShown(null)
  }
  const pair = (on: boolean) => {
    setBoth(on)
    if (!on) return
    // The larger of each two is taken for both, as far as there is room for it twice.
    const alike = (one: Side, full: number) => Math.min(Math.max(sides[one], sides[OPPOSITE[one]]), side, full >= LARGEST ? 0 : down8((LARGEST - full) / 2))
    const [across, down] = [alike('left', W), alike('top', H)]
    const next = { left: across, right: across, top: down, bottom: down }
    if (SIDES.some((which) => next[which] !== sides[which])) setAll(next)
  }
  const grown = SIDES.filter((which) => sides[which] > 0).length
  const width = W + sides.left + sides.right
  const height = H + sides.top + sides.bottom

  // The shapes: what each would set, whether it fits, and why not.
  const shapes = SHAPES.map(([label, a, b]) => {
    const wide = a / b > W / H
    // The picture stays in the middle: the two sides that grow get the same, in steps of 8.
    const each = W && H ? Math.max(0, Math.round((wide ? (H * a) / b - W : (W * b) / a - H) / 2 / STEP) * STEP) : 0
    const set: Sides = wide ? { left: each, right: each, top: 0, bottom: 0 } : { left: 0, right: 0, top: each, bottom: each }
    const over = wide ? W + 2 * each : H + 2 * each
    const why =
      each > side
        ? t('{0} needs {1} px on each side; one pass takes {2} at most. Extend once, then again.', label, each, side)
        : over > LARGEST
          ? wide
            ? t('{0} would be {1} px wide; {2} is the most.', label, over, LARGEST)
            : t('{0} would be {1} px tall; {2} is the most.', label, over, LARGEST)
          : ''
    return { label, set, each, why, chosen: SIDES.every((which) => sides[which] === set[which]) }
  }).filter((shape) => shape.each > 0)

  const run = async () => {
    if (!size || !grown) return
    setShown(null)
    setAsked(count)
    setMade(sides)
    const started = await useStore.getState().extend(sides, prompt.trim(), strength, count, inpaint && !!fitModel)
    setJobId(started)
    if (started === null) setAsked(0)
  }
  const keep = async () => {
    if (shown) await useStore.getState().promote(shown, 'extended')
  }

  // A side changed is seen on the picture, not behind a variant.
  const history = useHistory(sides, (next) => {
    setSides(next)
    setShown(null)
  }, { of: source })
  useUnkept(t('Outpaint has unsaved sides or variants'), grown || shown ? `${SIDES.map((which) => sides[which]).join(',')}:${shown ?? ''}` : '')
  useToolBar({
    seed: String(picture?.params.seed ?? ''),
    size: useVersionSize(picture, picture?.final),
    undo: history.undo,
    redo: history.redo,
    canUndo: history.canUndo && !running,
    canRedo: history.canRedo && !running,
    keep: () => void keep(),
    canKeep: !!shown && !running,
    keepHint: t('Keep the displayed variant. It replaces the current picture in the tray.'),
    close: () => useStore.getState().closeFix(),
  })

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (typing(event.target)) (event.target as HTMLElement).blur()
        else useStore.getState().closeFix()
      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        void run()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sides, prompt, strength, count, inpaint, size])

  const compare = useCompare(!!shown)
  const madeSize = { width: W + made.left + made.right, height: H + made.top + made.bottom }
  // Room for the handles around the frame.
  const view = useCanvasView(size ? (shown ? madeSize : { width, height }) : null, { pad: 40, columns: compare.columns, grab: !!shown })
  if (!fixing || !source) {
    return <p className="m-auto text-sm text-muted-foreground">{t('Pick a picture and send it here from the tray.')}</p>
  }

  const { scale } = view
  const frameW = width * scale
  const frameH = height * scale

  const startDrag = (which: Side) => (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || running) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { side: which, x: event.clientX, y: event.clientY, from: sides[which], scale }
  }
  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    const now = drag.current
    if (!now) return
    const dx = (event.clientX - now.x) / now.scale
    const dy = (event.clientY - now.y) / now.scale
    const moved = now.side === 'left' ? -dx : now.side === 'right' ? dx : now.side === 'top' ? -dy : dy
    setSide(now.side, near8(now.from + moved))
  }
  const endDrag = () => {
    drag.current = null
  }

  /** The strip along an edge that takes a drag (8 px each way), with the handle in its middle. */
  const edge = (which: Side) => {
    const across = which === 'left' || which === 'right'
    const at = which === 'left' ? 0 : which === 'right' ? frameW : which === 'top' ? 0 : frameH
    const style = across
      ? { left: at - 8, top: 0, width: 16, height: frameH, cursor: 'ew-resize' }
      : { left: 0, top: at - 8, width: frameW, height: 16, cursor: 'ns-resize' }
    const disabled = across ? wideFull : tallFull
    return (
      <div
        key={which}
        role="slider"
        aria-label={EDGE_NAMES[which]}
        aria-valuenow={sides[which]}
        aria-valuemin={0}
        aria-valuemax={maxOf(which)}
        className="group absolute flex items-center justify-center"
        style={{ ...style, pointerEvents: disabled ? 'none' : undefined }}
        onPointerDown={startDrag(which)}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <span
          className={cn(
            'rounded-[3px] bg-foreground ring-2 ring-[hsl(var(--canvas))] transition-opacity group-hover:opacity-100',
            across ? 'h-14 w-2.5' : 'h-2.5 w-14',
            sides[which] === 0 && 'opacity-50',
            disabled && 'hidden',
          )}
        />
      </div>
    )
  }
  /** The size of a grown side, in the middle of its margin. */
  const label = (which: Side) => {
    if (!sides[which]) return null
    const position =
      which === 'left'
        ? { left: 0, top: 0, width: sides.left * scale, height: frameH }
        : which === 'right'
          ? { left: frameW - sides.right * scale, top: 0, width: sides.right * scale, height: frameH }
          : which === 'top'
            ? { left: 0, top: 0, width: frameW, height: sides.top * scale }
            : { left: 0, top: frameH - sides.bottom * scale, width: frameW, height: sides.bottom * scale }
    return (
      <div key={`label-${which}`} className="pointer-events-none absolute flex items-center justify-center" style={position}>
        <span className="whitespace-nowrap rounded bg-[hsl(var(--canvas)/0.85)] px-1.5 py-0.5 text-xs tabular-nums">
          +{sides[which]} {' '}{t('px')}{sides[which] >= maxOf(which) ? t(' · most') : ''}
        </span>
      </div>
    )
  }

  const limit = focused ? maxOf(focused) : side

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <CanvasFrame view={view} size={shown ? madeSize : { width, height }} compare={compare} className={shown ? 'cursor-grab' : undefined}
        strip={<VariantStrip source={source} job={job} asked={asked} shown={shown} onShow={setShown} hint={t('The picture with its new margins')} />}>
        {!size ? (
          <p className="text-sm text-muted-foreground">{t('Opening the picture…')}</p>
        ) : shown ? (
          <Compared view={view} compare={compare} before={api.imageUrl(source, 'full')} after={api.imageUrl(shown, 'full')} beforeBox={{ left: made.left, top: made.top, width: W, height: H }} />
        ) : (
          <div
            className="relative shrink-0"
            style={{
              ...view.style,
              backgroundImage: 'repeating-conic-gradient(hsl(var(--secondary)) 0% 25%, hsl(var(--card)) 0% 50%)',
              backgroundSize: '32px 32px',
              outline: '1px dashed hsl(var(--foreground) / 0.5)',
            }}
          >
            <img
              src={api.imageUrl(source, 'full')}
              alt=""
              draggable={false}
              className="absolute max-w-none select-none"
              style={{ left: sides.left * scale, top: sides.top * scale, width: W * scale, height: H * scale, imageRendering: crisp(scale) }}
            />
            {SIDES.map(label)}
            {SIDES.map(edge)}
          </div>
        )}
      </CanvasFrame>
      <ToolPanel className="gap-3 overflow-y-auto p-3">
        <div className="flex flex-col gap-1">
          <Labeled label={t('What the whole frame should show')} hint={t('Describe the expanded scene: each margin is drawn together with the picture\'s edge.')}>
            {(id) => (
              <WordsField
                id={id}
                rows={3}
                className={AREA}
                value={prompt}
                spellCheck={false}
                placeholder={t('Empty: the picture’s own prompt')}
                onChange={(text) => setPrompt(text)}
              />
            )}
          </Labeled>
        </div>
        {size && (
          <p data-outpaint-size className="flex flex-wrap items-baseline gap-x-2 rounded-md bg-secondary px-2.5 py-2 text-sm tabular-nums">
            <span className={cn(grown > 0 && 'text-muted-foreground')}>{W} × {H}</span>
            {grown > 0 && <><span aria-hidden className="text-muted-foreground">→</span><b className="font-semibold">{width} × {height}</b></>}
          </p>
        )}
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">{t('Shape')}</span>
          <div className="flex flex-wrap gap-1.5">
            {shapes.map((shape) => (
              <button
                key={shape.label}
                type="button"
                aria-pressed={shape.chosen}
                disabled={!!shape.why}
                title={shape.why || `${shape.set.left + shape.set.right + W} × ${shape.set.top + shape.set.bottom + H}`}
                onClick={() => setAll(shape.set)}
                className={cn(
                  'h-7 rounded-md border px-2.5 text-xs tabular-nums outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
                  shape.why
                    ? 'border-input bg-secondary text-muted-foreground'
                    : shape.chosen
                      ? 'border-foreground/60 bg-secondary font-semibold text-foreground'
                      : 'border-input hover:bg-accent',
                )}
              >
                {shape.label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <div className="grid grid-cols-3 items-center gap-2">
            {/* The picture in its new frame, small. */}
            <div aria-hidden className="col-start-2 row-start-2 flex h-16 items-center justify-center">
              {size && (
                <span className="relative block border border-dashed border-foreground/50" style={{ width: (width * 64) / Math.max(width, height), height: (height * 64) / Math.max(width, height) }}>
                  <span className="absolute bg-foreground/25" style={{ left: `${(sides.left / width) * 100}%`, top: `${(sides.top / height) * 100}%`, width: `${(W / width) * 100}%`, height: `${(H / height) * 100}%` }} />
                </span>
              )}
            </div>
            {SIDES.map((which) => (
              <div key={which} className={PLACES[which]}>
              <SideField
                label={SIDE_NAMES[which]}
                value={sides[which]}
                most={maxOf(which)}
                disabled={!size || ((which === 'left' || which === 'right') ? wideFull : tallFull)}
                onChange={(value) => setSide(which, value)}
                onFocus={() => setFocused(which)}
                onBlur={() => setFocused(null)}
              />
              </div>
            ))}
          </div>
          <SwitchField label={t('Symmetric')} hint={t('Opposite sides grow alike: the picture stays in the middle')} checked={both} onChange={pair} />
          <span className="text-xs leading-snug text-muted-foreground">{t('Or drag an edge of the frame: up to {0} px a side, in steps of 8.', limit)}</span>
          {wideFull && <span className="text-xs text-muted-foreground">{t('The picture is {0} px wide already: the most there can be.', W)}</span>}
          {tallFull && <span className="text-xs text-muted-foreground">{t('The picture is {0} px tall already: the most there can be.', H)}</span>}
        </div>
        <SliderField
          label={t('Strength')}
          value={strength}
          min={limits?.limits.strength[0] ?? 0.5}
          max={limits?.limits.strength[1] ?? 1}
          step={0.05}
          format={(value) => value.toFixed(2)}
          onChange={setStrength}
        />
        {fitModel && (
          <label className="flex cursor-pointer items-start justify-between gap-3">
            <span className="flex min-w-0 flex-col">
              <span className="text-sm">{t('Fit what is around')}</span>
              <span className="break-words text-xs leading-snug text-muted-foreground" title={fitModel}>{t('{0}: the new margins extend the picture at its edges.', modelName(fitModel))}</span>
            </span>
            <Switch className="mt-0.5" checked={inpaint} onCheckedChange={setInpaint} />
          </label>
        )}
        <button type="button" disabled={!grown} onClick={() => setAll(NONE)} className={cn(QUIET, 'shrink-0')}>
          {t('Reset the sides')}</button>
        {grown >= 2 && (
          <p className="text-xs leading-snug text-muted-foreground">
            {SLOWER[grown]}</p>
        )}
        <div className="sticky -bottom-3 -mx-3 -mb-3 mt-auto flex flex-col gap-1.5 border-t bg-card p-3">
          {running && job && (
            <div className="flex h-9 shrink-0 items-center justify-between gap-2 rounded-[6px] border border-input pl-3 pr-1.5 text-sm tabular-nums">
              <span className="min-w-0 truncate">{job.state === 'waiting' ? t('Waiting') : t('Variant {0} of {1}', Math.min(job.done + 1, job.total), job.total)}</span>
              <button
                type="button"
                onClick={() => void useStore.getState().cancel(job.id)}
                className="h-[26px] shrink-0 rounded-md bg-secondary px-2.5 text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
              >
                {t('Cancel')}</button>
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <VariantsField className="justify-between" value={count} onChange={setCount} />
            <Button
              variant={grown && !variants.length ? 'default' : 'secondary'}
              className={cn('h-9 w-full', DISABLED)}
              onClick={() => void run()}
              disabled={!size || !grown}
              title="Ctrl+Enter"
            >
              {grown ? t('Outpaint to {0} × {1}', width, height) : t('Outpaint')} · {t('{0} {0|variant|variants}', count)}
            </Button>
          </div>
          {!grown && <span className="text-2xs text-muted-foreground">{t('Extend a side first: drag an edge or pick a shape.')}</span>}
        </div>
      </ToolPanel>
    </div>
  )
}
