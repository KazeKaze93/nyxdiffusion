import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { crisp, fitScale } from '@/lib/fit'
import { Minus, Plus } from 'lucide-react'

import { api } from '@/api'
import { Labeled } from '@/components/Sheet'
import { DISABLED } from '@/components/Shell'
import { Button } from '@/components/ui/button'
import { SliderField, Switch } from '@/components/ui/controls'
import { useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { cn } from '@/lib/utils'
import { useStore, type Sides } from '@/store'
import { t } from '@/lib/i18n'
import { useHoldKey } from '@/lib/holdKey'

/* Extend (handoff 14): the picture on a larger canvas, its new margins drawn by the model.
 * The frame is the picture with its four margins; an edge is dragged, a side typed, or a
 * shape picked. The server draws one side at a time (/fix/extend). */

type Side = keyof Sides
const SIDES: Side[] = ['left', 'right', 'top', 'bottom']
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
type Kept = { strength: number; count: number; inpaint: boolean }
function storedKept(): Partial<Kept> {
  try {
    const value = JSON.parse(window.localStorage.getItem(KEPT) ?? 'null') as Partial<Kept> | null
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/60'
const QUIET =
  'h-8 rounded-md border border-input text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:text-muted-foreground disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground'
const THUMB = 'relative h-20 w-[62px] shrink-0 overflow-hidden rounded-[5px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60'
const LABEL = 'absolute left-1 top-1 rounded bg-[hsl(var(--canvas)/0.85)] px-1 text-xs tabular-nums'

const down8 = (value: number) => Math.max(0, Math.floor(value / STEP) * STEP)
const near8 = (value: number) => Math.max(0, Math.round(value / STEP) * STEP)

function typing(target: EventTarget | null) {
  const element = target as HTMLElement | null
  return !!element && (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.tagName === 'SELECT')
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
  const button = 'flex size-8 shrink-0 items-center justify-center rounded-md border border-input outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground'
  return (
    <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
      {label}
      <span className="flex items-center gap-1">
        <button type="button" aria-label={t('{0}: 8 less', label)} className={button} disabled={disabled || value <= 0} onClick={() => onChange(Math.max(0, value - STEP))}>
          <Minus className="size-3.5" aria-hidden />
        </button>
        <input
          type="number"
          aria-label={label}
          className="h-8 w-full min-w-0 rounded-md border border-input bg-background px-1.5 text-center text-sm tabular-nums text-foreground outline-none [appearance:textfield] focus-visible:ring-2 focus-visible:ring-ring/60 disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground [&::-webkit-inner-spin-button]:appearance-none"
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
  const [prompt, setPrompt] = useState('')
  const [strength, setStrength] = useState(kept.strength ?? limits?.strength ?? 1)
  const [count, setCount] = useState(kept.count ?? limits?.count ?? 4)
  const [inpaint, setInpaint] = useState(kept.inpaint ?? false)
  const [focused, setFocused] = useState<Side | null>(null)
  const [jobId, setJobId] = useState<string | null>(null)
  const [asked, setAsked] = useState(0)
  const [shown, setShown] = useState<string | null>(null)
  const [original, setOriginal] = useState(false)
  const [area, box] = useBox<HTMLDivElement>()
  const drag = useRef<{ side: Side; x: number; y: number; from: number; scale: number } | null>(null)

  const job = jobs.find((entry) => entry.id === jobId)
  const running = job?.state === 'waiting' || job?.state === 'running'
  const variants = job?.pictures ?? []

  useEffect(() => {
    try {
      window.localStorage.setItem(KEPT, JSON.stringify({ strength, count, inpaint }))
    } catch {
      // Without storage the settings last until the page is loaded anew.
    }
  }, [strength, count, inpaint])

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
    if (which === 'left' || which === 'right') {
      if (wideFull) return 0
      return Math.min(side, down8(LARGEST - W - (which === 'left' ? now.right : now.left)))
    }
    if (tallFull) return 0
    return Math.min(side, down8(LARGEST - H - (which === 'top' ? now.bottom : now.top)))
  }
  const setSide = (which: Side, value: number) => setSides((now) => ({ ...now, [which]: Math.max(0, Math.min(maxOf(which, now), value)) }))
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
          ? t('{0} would be {1} px {2}; {3} is the most.', label, over, wide ? 'wide' : 'tall', LARGEST)
          : ''
    return { label, set, each, why, chosen: SIDES.every((which) => sides[which] === set[which]) }
  }).filter((shape) => shape.each > 0)
  const blocked = shapes.find((shape) => shape.why)

  const run = async () => {
    if (!size || !grown) return
    setShown(null)
    setAsked(count)
    const started = await useStore.getState().extend(sides, prompt.trim(), strength, count, inpaint && !!fitModel)
    setJobId(started)
    if (started === null) setAsked(0)
  }
  const keep = async () => {
    if (shown) await useStore.getState().promote(shown, 'extended')
  }

  useUnkept(t('Extend has sides or variants you have not kept'), grown || shown ? `${SIDES.map((which) => sides[which]).join(',')}:${shown ?? ''}` : '')
  useToolBar({
    seed: String(picture?.params.seed ?? ''),
    size: useVersionSize(picture, picture?.final),
    keep: () => void keep(),
    canKeep: !!shown && !running,
    keepHint: t('Keep the variant on show: it takes the place of this picture in the tray'),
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

  // `\` held shows the picture, as the button under it does.
  useHoldKey(setOriginal, !!shown)
  if (!fixing || !source) {
    return <p className="m-auto text-sm text-muted-foreground">{t('Pick a picture and send it here from the tray.')}</p>
  }

  // The frame, fitted into the canvas with room for the handles around it.
  const room = 28
  const scale = width && height ? Math.max(0.01, fitScale(box.width - room * 2, box.height - room * 2, width, height)) : 0
  const frameW = width * scale
  const frameH = height * scale
  const showVariant = shown && !original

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
        aria-label={t('The {0} side', which)}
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

  const coming = running ? Math.max(0, (job?.total ?? asked) - variants.length) : 0
  const limit = focused ? maxOf(focused) : side

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center bg-canvas p-3">
          <div ref={area} className="relative flex min-h-0 w-full flex-1 items-center justify-center">
            {!size ? (
              <p className="text-sm text-muted-foreground">{t('Opening the picture…')}</p>
            ) : showVariant ? (
              <img src={api.imageUrl(shown, 'full')} alt="" className="max-w-none" style={{ width: frameW, height: frameH, imageRendering: crisp(scale) }} />
            ) : (
              <div
                className="relative"
                style={{
                  width: frameW,
                  height: frameH,
                  backgroundImage: 'repeating-conic-gradient(hsl(var(--secondary)) 0% 25%, hsl(var(--card)) 0% 50%)',
                  backgroundSize: '32px 32px',
                  outline: '1px dashed hsl(var(--foreground) / 0.5)',
                }}
              >
                <img
                  src={api.imageUrl(source, 'full')}
                  alt=""
                  draggable={false}
                  className="absolute select-none"
                  style={{ left: sides.left * scale, top: sides.top * scale, width: W * scale, height: H * scale, imageRendering: crisp(scale) }}
                />
                {SIDES.map(label)}
                {!shown && SIDES.map(edge)}
              </div>
            )}
          </div>
          {size && (
            <p className="shrink-0 pt-2 text-xs tabular-nums text-muted-foreground">
              {grown ? t('{0} × {1} · was {2} × {3}', width, height, W, H) : `${W} × ${H}`}
            </p>
          )}
        </div>
        {asked > 0 && (
          <div className="flex h-[100px] shrink-0 items-center gap-2 overflow-x-auto border-t bg-background px-3">
            <button type="button" onClick={() => setShown(null)} className={cn(THUMB, shown === null && 'ring-2 ring-foreground')} title={t('The picture with its new margins')}>
              <img src={api.imageUrl(source, 'thumb')} alt="" className="h-full w-full object-cover" />
              <span className={LABEL}>{t('Picture')}</span>
            </button>
            {variants.map((id, index) => (
              <button key={id} type="button" onClick={() => setShown(id)} className={cn(THUMB, shown === id && 'ring-2 ring-foreground')}>
                <img src={api.imageUrl(id, 'thumb')} alt="" className="h-full w-full object-cover" />
                <span className={LABEL}>{index + 1}</span>
              </button>
            ))}
            {Array.from({ length: coming }, (_, place) => (
              <div
                key={`coming-${place}`}
                className="flex h-20 w-[62px] shrink-0 items-center justify-center rounded-[5px] border border-dashed border-input text-xs tabular-nums text-muted-foreground"
              >
                {variants.length + place + 1}
              </div>
            ))}
            <button
              type="button"
              disabled={!shown}
              title={t('Or hold the \\ key')}
              onPointerDown={() => setOriginal(true)}
              onPointerUp={() => setOriginal(false)}
              onPointerLeave={() => setOriginal(false)}
              className={cn(QUIET, 'ml-2 shrink-0 px-3')}
            >
              {t('Hold to see the picture')}</button>
          </div>
        )}
      </div>
      <aside className="scroll-thin flex w-80 shrink-0 flex-col gap-3 overflow-y-auto border-l bg-card p-3">
        <div className="flex flex-col gap-1">
          <Labeled label={t('What the whole frame should show')}>
            {(id) => (
              <textarea
                id={id}
                rows={3}
                className={AREA}
                value={prompt}
                spellCheck={false}
                placeholder={t('Empty: the picture’s own words')}
                onChange={(event) => setPrompt(event.target.value)}
              />
            )}
          </Labeled>
          <span className="text-xs leading-snug text-muted-foreground">
            {t('Describe the whole scene, wider. Each margin is drawn together with the edge of the picture. Empty: the picture’s own words.')}</span>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">{t('Shape')}</span>
          <div className="flex flex-wrap gap-1.5">
            {shapes.map((shape) => (
              <button
                key={shape.label}
                type="button"
                aria-pressed={shape.chosen}
                disabled={!!shape.why}
                onClick={() => setSides(shape.set)}
                className={cn(
                  'h-7 rounded-md border px-2.5 text-xs tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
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
          {blocked && <span className="text-xs leading-snug text-muted-foreground">{blocked.why}</span>}
        </div>
        <div className="flex flex-col gap-1.5">
          <div className="grid grid-cols-2 gap-2">
            {SIDES.map((which) => (
              <SideField
                key={which}
                label={which[0].toUpperCase() + which.slice(1)}
                value={sides[which]}
                most={maxOf(which)}
                disabled={!size || ((which === 'left' || which === 'right') ? wideFull : tallFull)}
                onChange={(value) => setSide(which, value)}
                onFocus={() => setFocused(which)}
                onBlur={() => setFocused(null)}
              />
            ))}
          </div>
          <span className="text-xs leading-snug text-muted-foreground">{t('Or drag an edge of the frame. Each side up to')}{' '}{limit} {' '}{t('px here, steps of 8.')}</span>
          {wideFull && <span className="text-xs text-muted-foreground">{t('The picture is')}{' '}{LARGEST} {' '}{t('wide, the most there is.')}</span>}
          {tallFull && <span className="text-xs text-muted-foreground">{t('The picture is')}{' '}{LARGEST} {' '}{t('tall, the most there is.')}</span>}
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
        <SliderField
          label={t('Variants')}
          value={count}
          min={limits?.limits.count[0] ?? 1}
          max={limits?.limits.count[1] ?? 8}
          step={1}
          onChange={(value) => setCount(Math.round(value))}
        />
        {fitModel && (
          <label className="flex cursor-pointer items-start justify-between gap-3">
            <span className="flex min-w-0 flex-col">
              <span className="text-[13px]">{t('Fit what is around')}</span>
              <span className="break-words text-xs leading-snug text-muted-foreground">{t('Uses')}{' '}{fitModel}{t('. The margins carry on what is at the edge.')}</span>
            </span>
            <Switch className="mt-0.5" checked={inpaint} onCheckedChange={setInpaint} />
          </label>
        )}
        <button type="button" disabled={!grown} onClick={() => setSides(NONE)} className={cn(QUIET, 'shrink-0')}>
          {t('Reset the sides')}</button>
        {grown >= 2 && (
          <p className="text-xs leading-snug text-muted-foreground">
            {SLOWER[grown]}</p>
        )}
        <div className="sticky -bottom-3 -mx-3 -mb-3 mt-auto flex flex-col gap-1.5 border-t bg-card p-3">
          {running && job && (
            <div className="flex h-9 shrink-0 items-center justify-between gap-2 rounded-[6px] border border-input pl-3 pr-1.5 text-[13px] tabular-nums">
              <span className="min-w-0 truncate">{job.state === 'waiting' ? t('Waiting') : t('Variant {0} of {1}', Math.min(job.done + 1, job.total), job.total)}</span>
              <button
                type="button"
                onClick={() => void useStore.getState().cancel(job.id)}
                className="h-[26px] shrink-0 rounded-md bg-secondary px-2.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
              >
                {t('Cancel')}</button>
            </div>
          )}
          <Button
            variant={grown && !variants.length ? 'default' : 'secondary'}
            className={cn('h-9 w-full shrink-0', DISABLED)}
            onClick={() => void run()}
            disabled={!size || !grown}
            title="Ctrl+Enter"
          >
            {grown ? t('Extend to {0} × {1}', width, height) : t('Extend')} · {t('{0} {0|variant|variants}', count)}
          </Button>
          {!grown && <span className="text-[11px] text-muted-foreground">{t('Grow a side first: drag an edge or pick a shape.')}</span>}
        </div>
      </aside>
    </div>
  )
}
