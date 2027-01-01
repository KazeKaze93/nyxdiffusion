import { FlipHorizontal2, FlipVertical2, Link2, Link2Off, Move, RotateCcw, RotateCw, ScanSearch, ArrowLeftRight } from 'lucide-react'
import { SMALL_OUTLINE } from '@/components/ui/button'
import { ToolPanel } from '@/components/ToolPanel'
import { CanvasFrame } from '@/components/CanvasFrame'
import { useCanvasView } from '@/lib/canvasView'
import { crisp } from '@/lib/fit'
import { useEffect, useRef, useState, type PointerEvent } from 'react'

import { api } from '@/api'
import { NumberField, SliderField, ToggleGroup } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { sizeOf, useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { useWork } from '@/lib/work'
import { cn } from '@/lib/utils'
import { keptAs, useStore } from '@/store'
import type { Picture } from '@/types'

import { baseSize, centred, changesNothing, cropBox, dragged, framedSize, LEAST, NEUTRAL, refitted, typed, WHOLE, type Crop, type Frame, type Handle } from './geometry'
import { boxNow, keepMargins, keptMargins, MARGINS, MOST_MARGIN, pulled, wayOf, withMargins, type Margins, type Subject } from './margins'

/* Frame, a tool of Fix: flip, turn, straighten and crop, no model.
 * The page draws the frame itself; Keep makes it at full size on the server (frame.rs) as a
 * new version. "Fit the subject" asks the server for a crop of the ratio on the subject, or for its box,
 * round which the page lays even margins (margins.ts). */

/** The most pixels a side of the framed picture is drawn with. */
const MOST_DRAWN = 4096

const COMIC_PAGE = t('A comic page is framed panel by panel: frame its pictures, then open the page again.')

/** The ratios offered: null is free; 'original' is the picture's own. A shape and the same shape
 * on its side are two entries, `turned` naming the other. */
type Ratio = { id: string; label: string; ratio: [number, number] | 'original' | null; turned?: string }
const across = (a: number, b: number): Ratio => ({ id: `${a}:${b}`, label: `${a}:${b}`, ratio: [a, b], turned: `${b}:${a}` })
const SHAPES: { label: string; ratios: Ratio[] }[] = [
  { label: t('Common'), ratios: [{ id: 'free', label: t('Free'), ratio: null }, { id: 'original', label: t('Original'), ratio: 'original' }, { id: '1:1', label: '1:1', ratio: [1, 1] }] },
  { label: t('Portrait'), ratios: [across(4, 5), across(3, 4), across(2, 3), across(9, 16)] },
  { label: t('Landscape'), ratios: [across(5, 4), across(4, 3), across(3, 2), across(16, 9)] },
]
const RATIOS = SHAPES.flatMap((shape) => shape.ratios)
const BY: Record<string, string> = {
  body: t('Framed on the figure the body detector found.'),
  figure: t('Framed on the figure the background removal model found.'),
  face: t('Framed on the face found, with the shoulders under it.'),
  saliency: t('No detector found a figure: framed on what stands out.'),
}

/** The same for the box itself, which margins are laid round. */
const FOUND: Record<string, string> = {
  body: t('The body detector found the subject.'),
  figure: t('The background removal model found the subject.'),
  face: t('Only a face was found: the box takes in the shoulders under it.'),
  saliency: t('No detector found a subject: the box is round what stands out.'),
  hand: t('The box of the subject was set by hand.'),
}

/** What is being made, and the subject it was made round: one step of Undo brings both back. */
type Held = Frame & { subject?: Subject }

const said = (error: unknown) => (error instanceof Error ? error.message : String(error))
const same = (a: Held, b: Held) => JSON.stringify(a) === JSON.stringify(b)

function Refusal({ picture, words }: { picture: Picture | undefined; words: string }) {
  useToolBar({ seed: String(picture?.params.seed ?? ''), size: useVersionSize(picture, picture?.final), keep: () => undefined, canKeep: false, close: () => useStore.getState().closeFix() })
  return <p className="m-auto max-w-md text-center text-sm text-muted-foreground">{words}</p>
}

export function FrameStation() {
  const fixing = useStore((state) => state.fixing)
  const picture = useStore((state) => state.tray.find((entry) => entry.id === state.fixing))
  if (!fixing || !picture) return <Refusal picture={picture} words={t('Pick a picture and send it here from the tray.')} />
  if (picture.params.page) return <Refusal picture={picture} words={COMIC_PAGE} />
  return <Framing key={`${picture.id}|${picture.final || picture.id}`} picture={picture} />
}

type Drag = { handle: Handle; start: Crop; x: number; y: number; before: Held; moved: boolean; subject?: Subject }

function Framing({ picture }: { picture: Picture }) {
  const source = picture.final || picture.id
  const lettered = picture.last === 'lettered'
  const [image, setImage] = useState<HTMLImageElement | null>(null)
  const [frame, setFrame] = useWork<Held>('frame.frame', source, NEUTRAL)
  const [past, setPast] = useWork<Held[]>('frame.past', source, [])
  const [future, setFuture] = useWork<Held[]>('frame.future', source, [])
  const [ratioId, setRatioId] = useWork('frame.ratio', source, 'free')
  const [locked, setLocked] = useWork<number | null>('frame.locked', source, null) // Free with its sides locked: their ratio
  const [fitting, setFitting] = useState(false)
  const [found, setFound] = useState('')
  const [margins, setMargins] = useState(keptMargins)

  useEffect(() => {
    const loading = new Image()
    loading.onload = () => setImage(loading)
    loading.src = api.imageUrl(source, 'full')
    return () => {
      loading.onload = null
    }
  }, [source])

  const size = image ? { width: image.naturalWidth, height: image.naturalHeight } : null
  const base = size ? baseSize(size, frame) : null
  const chosen = RATIOS.find((entry) => entry.id === ratioId) ?? RATIOS[0]
  const ratioOf = (forFrame: Frame): number | null => {
    if (!size) return null
    if (chosen.ratio === null) return locked
    if (chosen.ratio === 'original') {
      const turned = baseSize(size, { ...forFrame, angle: 0 })
      return turned.width / turned.height
    }
    const [a, b] = chosen.ratio
    return a / b
  }
  const ratio = ratioOf(frame)

  /** The frame with its crop laid round the subject, as the margins and the shape are. */
  const laid = (next: Held, by: Margins, shape: number | null): Held => {
    if (!size || !next.subject) return next
    const { fill: _, ...rest } = next
    const crop = withMargins(baseSize(size, next), boxNow(size, next.subject, next), by, shape)
    return { ...rest, crop, ...(by.past === 'fill' ? { fill: by.colour } : {}) }
  }
  /** A change kept for Undo. */
  const change = (next: Held) => {
    if (same(next, frame)) return
    setPast((was) => [...was.slice(-99), frame])
    setFuture([])
    setFrame(next)
    setFound('')
  }
  /** The picture under the crop changed: the crop refitted to the ratio. */
  const reshaped = (next: Omit<Frame, 'crop'>) => {
    if (!size) return
    const whole = { ...next, crop: WHOLE } as Frame
    if (frame.subject) return change(laid(next as Held, margins, ratioOf(whole)))
    change({ ...whole, crop: refitted(frame.crop, baseSize(size, whole), ratioOf(whole)) })
  }
  /** A step brought back; one made round a subject shows its margins again. */
  const restore = (step: Held) => {
    setFrame(step)
    setFound('')
    if (step.subject && !margins.on) setMargins({ ...margins, on: true })
  }
  const undo = () => {
    const last = past[past.length - 1]
    if (!last) return
    setPast(past.slice(0, -1))
    setFuture([frame, ...future])
    restore(last)
  }
  const redo = () => {
    const next = future[0]
    if (!next) return
    setFuture(future.slice(1))
    setPast([...past, frame])
    restore(next)
  }

  const chooseRatio = (id: string) => {
    setRatioId(id)
    setLocked(null)
    const entry = RATIOS.find((one) => one.id === id)
    if (!entry || !size || !base) return
    const level = baseSize(size, { ...frame, angle: 0 })
    const shape = entry.ratio === null ? null : entry.ratio === 'original' ? level.width / level.height : entry.ratio[0] / entry.ratio[1]
    if (frame.subject) change(laid(frame, margins, shape))
    else if (shape !== null) change({ ...frame, crop: centred(base, shape) })
  }
  const pixels = base ? cropBox(base, frame.crop) : null
  const typeIn = (part: Parameters<typeof typed>[2]) => base && change({ ...frame, crop: typed(frame.crop, base, part, ratio, !!frame.fill) })
  /** The sides kept to each other: the shape chosen, or in Free the crop as it is now. */
  const lock = () => {
    if (ratio !== null) {
      setRatioId('free')
      setLocked(null)
    } else if (pixels) setLocked(pixels.width / pixels.height)
  }

  const latest = useRef(frame)
  latest.current = frame
  const marginsNow = useRef(margins)
  marginsNow.current = margins

  /** Whether the colour is being picked: every colour passed over is one step of Undo. */
  const colouring = useRef(false)
  /** The margins set anew; round a subject the crop follows at once. `step`: a step of Undo of its own. */
  const setMargin = (part: Partial<Margins>, step = true) => {
    const next = { ...margins, ...part }
    setMargins(next)
    keepMargins(next)
    if (!frame.subject) return
    if (next.on) {
      const then = laid(frame, next, ratio)
      if (step) change(then)
      else setFrame(then)
      return
    }
    // As large as it fits again: no subject, no colour, and the crop inside the picture.
    const [x, y, w, h] = frame.crop
    const [left, top] = [Math.max(0, x), Math.max(0, y)]
    const { subject: _, fill: __, ...rest } = frame
    change({ ...rest, crop: [left, top, Math.min(1, x + w) - left, Math.min(1, y + h) - top] })
  }
  const fit = async () => {
    if (!base) return
    const value = ratio ?? base.width / base.height
    setFitting(true)
    try {
      if (margins.on) {
        const { box, by } = await api.frameSubject(source)
        if (latest.current !== frame) return
        const whole = { flip_x: false, flip_y: false, turns: 0, angle: 0 } as const
        return change(laid({ ...frame, subject: { box, way: whole, by } }, marginsNow.current, ratio))
      }
      const answer = await api.frameFit(source, { ...frame, crop: WHOLE }, [value, 1])
      if (latest.current !== frame) return // changed by hand while it was looked for: that stands
      change({ ...frame, crop: answer.crop })
      setFound(answer.by)
    } catch (error) {
      useStore.setState({ error: said(error) })
    } finally {
      setFitting(false)
    }
  }

  // ---- the room and the picture drawn
  // Where the crop reaches past the picture the canvas takes that in; it holds still under a drag.
  const reached = (): Crop => {
    if (!frame.fill) return WHOLE
    const [x, y, w, h] = frame.crop
    const [left, top] = [Math.min(0, x), Math.min(0, y)]
    return [left, top, Math.max(1, x + w) - left, Math.max(1, y + h) - top]
  }
  const drag = useRef<Drag | null>(null)
  const still = useRef<Crop>(WHOLE)
  if (!drag.current) still.current = reached()
  const [outX, outY, outW, outH] = still.current
  const view = useCanvasView(base && { width: base.width * outW, height: base.height * outH })
  const { scale } = view
  /** The picture on the screen, and where it lies in what the canvas shows. */
  const shown = { width: view.shown.width / outW, height: view.shown.height / outH }

  const canvas = useRef<HTMLCanvasElement | null>(null)
  useEffect(() => {
    const element = canvas.current
    if (!element || !image || !size || !shown.width) return
    // Zoomed in, the canvas is drawn no larger than this and stretched by the page.
    const ratioDevice = Math.min(window.devicePixelRatio || 1, MOST_DRAWN / Math.max(shown.width, shown.height))
    element.width = Math.round(shown.width * ratioDevice)
    element.height = Math.round(shown.height * ratioDevice)
    const context = element.getContext('2d')!
    const drawScale = (shown.width * ratioDevice) / base!.width
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.clearRect(0, 0, element.width, element.height)
    context.imageSmoothingQuality = 'high'
    // A small picture made larger keeps its pixels square.
    context.imageSmoothingEnabled = crisp(scale) === 'auto'
    context.translate(element.width / 2, element.height / 2)
    // Applied to the picture in the server's order: flips, turns, then the angle.
    context.rotate((frame.angle * Math.PI) / 180)
    context.rotate((frame.turns * Math.PI) / 2)
    context.scale(frame.flip_x ? -1 : 1, frame.flip_y ? -1 : 1)
    context.drawImage(image, (-size.width / 2) * drawScale, (-size.height / 2) * drawScale, size.width * drawScale, size.height * drawScale)
  }, [image, size?.width, size?.height, shown.width, shown.height, frame.angle, frame.turns, frame.flip_x, frame.flip_y, base?.width, scale])

  // ---- dragging the crop
  const box = useRef<HTMLDivElement | null>(null)
  const [, settled] = useState(0)
  const [straightening, setStraightening] = useState(false)
  /** Whether the slider is held by the pointer, and whether this hold has made its Undo step:
   * a drag is one step however far it goes, each key press a step of its own. */
  const sliding = useRef({ held: false, stepped: false })
  useEffect(() => {
    const release = () => {
      sliding.current = { held: false, stepped: false }
      setStraightening(false)
    }
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
    return () => {
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
    }
  }, [])
  const down = (handle: Handle) => (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { handle, start: frame.crop, x: event.clientX, y: event.clientY, before: frame, moved: false }
  }
  const downSubject = (handle: string) => (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || !size || !frame.subject) return
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    const subject = { box: boxNow(size, frame.subject, frame), way: wayOf(frame), by: frame.subject.by }
    drag.current = { handle: handle as Handle, start: frame.crop, x: event.clientX, y: event.clientY, before: frame, moved: false, subject }
  }
  const move = (event: PointerEvent<HTMLElement>) => {
    const held = drag.current
    if (!held || !base || !shown.width) return
    const dx = (event.clientX - held.x) / shown.width
    const dy = (event.clientY - held.y) / shown.height
    // Kept for Undo once it really moves: a click on the crop is no step.
    if (!held.moved) {
      held.moved = true
      setPast((was) => [...was.slice(-99), held.before])
      setFuture([])
    }
    if (held.subject) {
      const subject = { ...held.subject, box: pulled(held.subject.box, held.handle, dx, dy), by: 'hand' }
      setFrame((now) => laid({ ...now, subject }, margins, ratio))
    } else setFrame((now) => ({ ...now, crop: dragged(held.start, held.handle, dx, dy, base, ratio, !!now.fill) }))
    setFound('')
  }
  const up = () => {
    if (!drag.current) return
    drag.current = null
    settled((was) => was + 1) // the canvas takes in what the crop reaches now
  }

  // ---- keep
  const result = size ? framedSize(size, frame) : null
  const canKeep = !!size && !changesNothing(frame)
  const keep = async () => {
    if (!canKeep) return
    try {
      const { subject: _, ...made } = frame
      const { tray } = await api.frameKeep(picture.id, source, made)
      useStore.setState(keptAs(picture, tray))
    } catch (error) {
      useStore.setState({ error: said(error) })
    }
  }
  useUnkept(t('Crop has unsaved changes'), canKeep ? JSON.stringify({ ...frame, subject: undefined }) : '')
  useToolBar({
    seed: String(picture.params.seed ?? ''),
    size: result ? `${result.width} × ${result.height}` : sizeOf(picture),
    undo,
    redo,
    canUndo: past.length > 0,
    canRedo: future.length > 0,
    undoHint: t('Undo (Ctrl+Z)'),
    redoHint: t('Redo (Ctrl+Shift+Z)'),
    keep: () => void keep(),
    canKeep,
    keepHint: t('Keep this: it takes the place of this picture in the tray'),
    close: () => useStore.getState().closeFix(),
  })

  const [x, y, w, h] = frame.crop
  const spot = size && frame.subject && margins.on ? boxNow(size, frame.subject, frame) : null
  const handles: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
  const at: Record<string, [number, number]> = { nw: [0, 0], n: [0.5, 0], ne: [1, 0], e: [1, 0.5], se: [1, 1], s: [0.5, 1], sw: [0, 1], w: [0, 0.5] }
  const cursor: Record<string, string> = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' }

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <CanvasFrame view={view} size={base}>
        {base && shown.width > 0 ? (
          <div
            className="relative shrink-0 touch-none select-none"
            style={view.style}
            data-frame-shown={`${base.width}x${base.height}`}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
          >
            <div className="absolute" style={{ left: -outX * shown.width, top: -outY * shown.height, width: shown.width, height: shown.height }}>
            {/* The margins past the picture, in their colour. */}
            {frame.fill && <div data-fill className="pointer-events-none absolute" style={{ background: frame.fill, left: x * shown.width, top: y * shown.height, width: w * shown.width, height: h * shown.height }} />}
            <canvas ref={canvas} aria-label={t('The picture as framed')} className="absolute inset-0 h-full w-full" />
            {/* Outside the crop darkened. */}
            <svg className="pointer-events-none absolute inset-0 overflow-visible" width={shown.width} height={shown.height}>
              <path
                fillRule="evenodd"
                fill="hsl(var(--canvas) / 0.62)"
                d={`M${Math.min(0, x) * shown.width} ${Math.min(0, y) * shown.height}H${Math.max(1, x + w) * shown.width}V${Math.max(1, y + h) * shown.height}H${Math.min(0, x) * shown.width}Z M${x * shown.width} ${y * shown.height}h${w * shown.width}v${h * shown.height}h${-w * shown.width}Z`}
              />
            </svg>
            <div
              ref={box}
              role="group"
              aria-label={t('The crop')}
              className="absolute cursor-move outline outline-[1.5px] outline-foreground"
              style={{ left: x * shown.width, top: y * shown.height, width: w * shown.width, height: h * shown.height }}
              onPointerDown={down('move')}
            >
              {/* Thirds, and a finer grid while straightening. */}
              <svg className="pointer-events-none absolute inset-0 h-full w-full" preserveAspectRatio="none" viewBox="0 0 90 90">
                {(straightening ? [10, 20, 30, 40, 50, 60, 70, 80] : [30, 60]).map((line) => (
                  <g key={line} stroke="hsl(var(--foreground))" strokeOpacity={straightening ? 0.35 : 0.5} strokeWidth="1" vectorEffect="non-scaling-stroke">
                    <line x1={line} y1="0" x2={line} y2="90" vectorEffect="non-scaling-stroke" />
                    <line x1="0" y1={line} x2="90" y2={line} vectorEffect="non-scaling-stroke" />
                  </g>
                ))}
              </svg>
              {handles.map((handle) => (
                <span
                  key={handle}
                  aria-hidden="true"
                  data-handle={handle}
                  onPointerDown={down(handle)}
                  className="absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-[2px] border-[1.5px] border-foreground bg-card"
                  style={{ left: `${at[handle][0] * 100}%`, top: `${at[handle][1] * 100}%`, cursor: cursor[handle] }}
                />
              ))}
            </div>
            {spot && (
              <div data-subject className="pointer-events-none absolute outline-dashed outline-[1.5px] outline-chosen" style={{ left: spot[0] * shown.width, top: spot[1] * shown.height, width: (spot[2] - spot[0]) * shown.width, height: (spot[3] - spot[1]) * shown.height }}>
                {/* The name is what the whole box is moved by: a press inside it goes to the crop. */}
                <span data-subject-move onPointerDown={downSubject('move')} title={t('Drag to move the box of the subject')}
                  className="pointer-events-auto absolute left-1/2 top-1 flex h-5 -translate-x-1/2 cursor-move items-center gap-1 whitespace-nowrap rounded-[4px] bg-chosen px-1.5 text-2xs text-chosen-foreground">
                  <Move className="size-3" aria-hidden />
                  {t('Subject')}</span>
                {handles.map((handle) => (
                  <span key={handle} aria-hidden="true" data-subject-handle={handle} onPointerDown={downSubject(handle)}
                    className="pointer-events-auto absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-[1.5px] border-chosen bg-card"
                    style={{ left: `${at[handle][0] * 100}%`, top: `${at[handle][1] * 100}%`, cursor: cursor[handle] }} />
                ))}
              </div>
            )}
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t('Opening the picture…')}</p>
        )}
      </CanvasFrame>
      <ToolPanel className="gap-4 overflow-y-auto px-3.5 py-3">
        {lettered && (
          <p className="rounded-md bg-secondary px-2.5 py-2 text-2xs leading-snug text-muted-foreground">
            {t('The lettering is framed with the picture: Letter cannot move it afterwards.')}</p>
        )}
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold">{t('Rotate and flip')}</h3>
          <div className="grid grid-cols-2 gap-1.5 [&>button]:gap-1 [&>button]:px-1 [&>button]:tracking-tight">
            <button type="button" className={SMALL_OUTLINE} disabled={!size} onClick={() => reshaped({ ...frame, turns: ((frame.turns + 3) % 4) as Frame['turns'] })}>
              <RotateCcw className="size-3.5" aria-hidden />
              {t('Rotate left')}</button>
            <button type="button" className={SMALL_OUTLINE} disabled={!size} onClick={() => reshaped({ ...frame, turns: ((frame.turns + 1) % 4) as Frame['turns'] })}>
              <RotateCw className="size-3.5" aria-hidden />
              {t('Rotate right')}</button>
            <button type="button" aria-pressed={frame.flip_x} className={cn(SMALL_OUTLINE, frame.flip_x && 'border-chosen bg-chosen-soft')} title={t('A mirrored face can look odd to those who know it, and text in the picture reads backwards.')} onClick={() => change(laid({ ...frame, flip_x: !frame.flip_x }, margins, ratio))}>
              <FlipHorizontal2 className="size-3.5" aria-hidden />
              {t('Flip horizontally')}</button>
            <button type="button" aria-pressed={frame.flip_y} className={cn(SMALL_OUTLINE, frame.flip_y && 'border-chosen bg-chosen-soft')} onClick={() => change(laid({ ...frame, flip_y: !frame.flip_y }, margins, ratio))}>
              <FlipVertical2 className="size-3.5" aria-hidden />
              {t('Flip vertically')}</button>
          </div>
        </section>
        <section className="flex flex-col gap-2" onPointerDown={() => {
            sliding.current = { held: true, stepped: false }
            setStraightening(true)
          }}>
          <SliderField
            label={t('Straighten')}
            hint={t('Turns the picture a little and keeps the largest part of it that has no empty corners.')}
            value={frame.angle}
            min={-45}
            max={45}
            step={0.1}
            format={(value) => `${value > 0 ? '+' : ''}${value.toFixed(1)}°`}
            onChange={(angle) => {
              if (!size) return
              if (!sliding.current.held || !sliding.current.stepped) {
                sliding.current.stepped = sliding.current.held
                setPast((was) => [...was.slice(-99), frame])
                setFuture([])
              }
              const next = { ...frame, angle: Math.round(angle * 10) / 10 }
              const whole = { ...next, crop: WHOLE }
              setFrame(frame.subject ? laid(next, margins, ratioOf(whole)) : { ...next, crop: refitted(frame.crop, baseSize(size, whole), ratioOf(whole)) })
              setFound('')
            }}
          />
          {frame.angle !== 0 && (
            <button type="button" className="self-start text-2xs text-muted-foreground underline-offset-2 hover:underline" onClick={() => reshaped({ ...frame, angle: 0 })}>
              {t('Back to level')}</button>
          )}
        </section>
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold">{t('Crop')}</h3>
          <div role="radiogroup" aria-label={t('Shape of the crop')} className="flex flex-col gap-1.5">
            {SHAPES.map((shape) => (
              <div key={shape.label} className="grid grid-cols-[52px_1fr] items-center gap-1.5">
                <span data-row-name className="text-xs text-muted-foreground">{shape.label}</span>
                <span className="flex gap-1">
                  {shape.ratios.map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      role="radio"
                      aria-checked={ratioId === entry.id}
                      onClick={() => chooseRatio(entry.id)}
                      className={cn(
                        'h-7 min-w-0 flex-auto rounded-md border px-0.5 text-xs outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
                        ratioId === entry.id ? 'border-chosen bg-chosen-soft text-foreground' : 'border-input text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {entry.label}</button>
                  ))}
                </span>
              </div>
            ))}
          </div>
          <button type="button" className={cn(SMALL_OUTLINE, 'self-start')} disabled={!chosen.turned} title={t('The same shape on its side')} onClick={() => chosen.turned && chooseRatio(chosen.turned)}>
            <ArrowLeftRight className="size-3.5" aria-hidden />
            {t('Swap width and height')}</button>
          {pixels && base && (
            <div role="group" aria-label={t('The crop in pixels')} data-frame-size={result ? `${result.width} × ${result.height}` : undefined} className="flex flex-col gap-1.5">
              <div className="flex items-center gap-1.5">
                <NumberField label={t('W')} hint={t('Width of the crop, px')} value={pixels.width} min={Math.min(LEAST, base.width)} max={base.width * (frame.fill ? 3 : 1)} onChange={(width) => typeIn({ width })} />
                <button type="button" aria-label={t('Keep the ratio')} aria-pressed={ratio !== null} title={t('Keep the ratio')} onClick={lock}
                  className={cn('flex size-8 shrink-0 items-center justify-center rounded-md outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring', ratio !== null ? 'bg-chosen-soft text-chosen-text' : 'text-muted-foreground')}>
                  {ratio !== null ? <Link2 className="size-3.5" aria-hidden /> : <Link2Off className="size-3.5" aria-hidden />}
                </button>
                <NumberField label={t('H')} hint={t('Height of the crop, px')} value={pixels.height} min={Math.min(LEAST, base.height)} max={base.height * (frame.fill ? 3 : 1)} onChange={(height) => typeIn({ height })} />
              </div>
              <div className="flex items-center gap-1.5">
                <NumberField label="X" hint={t('From the left edge, px')} value={pixels.left} min={frame.fill ? -pixels.width : 0} max={frame.fill ? base.width : base.width - pixels.width} onChange={(left) => typeIn({ left })} />
                <span aria-hidden className="w-8 shrink-0" />
                <NumberField label="Y" hint={t('From the top edge, px')} value={pixels.top} min={frame.fill ? -pixels.height : 0} max={frame.fill ? base.height : base.height - pixels.height} onChange={(top) => typeIn({ top })} />
              </div>
            </div>
          )}
          <ToggleGroup
            small
            columns={2}
            label={t('The crop on the subject')}
            value={margins.on ? 'margins' : 'large'}
            onValueChange={(way) => setMargin({ on: way === 'margins' })}
            items={[
              { value: 'large', label: t('As large as fits'), hint: t('The largest crop of the shape chosen, put on the subject') },
              { value: 'margins', label: t('With margins'), hint: t('The crop ends at the same distance from the subject on all four sides') },
            ]}
          />
          {margins.on && (
            <div role="group" aria-label={t('Margins round the subject')} className="flex flex-col gap-2">
              <div onPointerDown={() => (sliding.current = { held: true, stepped: false })}>
                <SliderField
                  label={t('Margin round it')}
                  hint={t('The distance from the subject to the edge, in per cent of the longer side of the subject. With a shape chosen, two of the sides get more.')}
                  value={margins.margin}
                  usual={MARGINS.margin}
                  min={0}
                  max={MOST_MARGIN}
                  step={1}
                  format={(value) => `${value}%`}
                  onChange={(margin) => {
                    const step = !sliding.current.held || !sliding.current.stepped
                    sliding.current.stepped = sliding.current.held
                    setMargin({ margin }, step)
                  }}
                />
              </div>
              <div className="flex items-center gap-1.5">
                <span data-row-name className="min-w-0 flex-1 text-xs text-muted-foreground">{t('Past the picture')}</span>
                {margins.past === 'fill' && (
                  <input type="color" aria-label={t('The colour of the margins')} value={margins.colour}
                    onChange={(event) => {
                      setMargin({ colour: event.target.value }, !colouring.current)
                      colouring.current = true
                    }}
                    onBlur={() => (colouring.current = false)}
                    className="h-7 w-9 shrink-0 cursor-pointer rounded-md border border-input bg-background p-0.5" />
                )}
                <ToggleGroup
                  small
                  label={t('Past the picture')}
                  value={margins.past}
                  onValueChange={(past) => setMargin({ past })}
                  items={[
                    { value: 'stop', label: t('To the edge'), hint: t('The crop stops at the edge of the picture: the margin there is smaller') },
                    { value: 'fill', label: t('Plain colour'), hint: t('The margin goes on past the edge in a plain colour') },
                  ]}
                />
              </div>
            </div>
          )}
          <div className="flex items-center gap-2">
            <button type="button" className={SMALL_OUTLINE} disabled={fitting || !base} onClick={() => void fit()}>
              <ScanSearch className="size-3.5" aria-hidden />
              {fitting ? t('Finding the subject…') : t('Fit the subject')}</button>
            {(frame.subject || !changesNothing({ ...NEUTRAL, crop: frame.crop })) && (
              <button type="button" className="text-2xs text-muted-foreground underline-offset-2 hover:underline" onClick={() => change({ ...wayOf(frame), crop: WHOLE })}>
                {t('Whole picture')}</button>
            )}
          </div>
          {spot && frame.subject && <p role="status" className="text-2xs leading-snug text-muted-foreground">{FOUND[frame.subject.by] ?? ''} {frame.subject.by !== 'hand' && t('Drag the blue box if it is not right.')}</p>}
          {found && <p role="status" className="text-2xs leading-snug text-muted-foreground">{BY[found] ?? ''}</p>}
        </section>
      </ToolPanel>
    </div>
  )
}
