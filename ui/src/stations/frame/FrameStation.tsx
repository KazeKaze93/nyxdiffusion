import { FlipHorizontal2, FlipVertical2, RotateCcw, RotateCw, ScanSearch } from 'lucide-react'
import { SizeChip } from '@/components/ui/size-chip'
import { crisp, fitScale } from '@/lib/fit'
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'

import { api } from '@/api'
import { SliderField } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { sizeOf, useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Picture } from '@/types'

import { baseSize, centred, changesNothing, dragged, framedSize, NEUTRAL, refitted, WHOLE, type Crop, type Frame, type Handle } from './geometry'

/* Frame, a tool of Fix (ROADMAP 6c, iteration 26): flip, turn, straighten and crop, no model.
 * The page draws the frame itself; Keep makes it at full size on the server (frame.rs) as a
 * new version. "Fit the subject" asks the server for a crop of the ratio on the subject. */

const QUIET =
  'inline-flex h-8 items-center gap-1.5 rounded-md border border-input px-2.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground'
const COMIC_PAGE = t('A comic page is framed panel by panel: frame its pictures, then open the page again.')

/** The ratios offered: null is free; 'original' is the picture's own. */
const RATIOS: { id: string; label: string; ratio: [number, number] | 'original' | null }[] = [
  { id: 'free', label: t('Free'), ratio: null },
  { id: 'original', label: t('Original'), ratio: 'original' },
  { id: '1:1', label: '1:1', ratio: [1, 1] },
  { id: '4:5', label: '4:5', ratio: [4, 5] },
  { id: '3:4', label: '3:4', ratio: [3, 4] },
  { id: '2:3', label: '2:3', ratio: [2, 3] },
  { id: '9:16', label: '9:16', ratio: [9, 16] },
  { id: '16:9', label: '16:9', ratio: [16, 9] },
  { id: '3:2', label: '3:2', ratio: [3, 2] },
  { id: '4:3', label: '4:3', ratio: [4, 3] },
]
const BY: Record<string, string> = {
  body: t('Framed on the figure the body detector found.'),
  figure: t('Framed on the figure the background removal model found.'),
  face: t('Framed on the face found, with the shoulders under it.'),
  saliency: t('No detector found a figure: framed on what stands out.'),
}

const said = (error: unknown) => (error instanceof Error ? error.message : String(error))
const same = (a: Frame, b: Frame) => JSON.stringify(a) === JSON.stringify(b)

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

type Drag = { handle: Handle; start: Crop; x: number; y: number; before: Frame; moved: boolean }

function Framing({ picture }: { picture: Picture }) {
  const source = picture.final || picture.id
  const lettered = picture.last === 'lettered'
  const [image, setImage] = useState<HTMLImageElement | null>(null)
  const [frame, setFrame] = useState<Frame>(NEUTRAL)
  const [past, setPast] = useState<Frame[]>([])
  const [future, setFuture] = useState<Frame[]>([])
  const [ratioId, setRatioId] = useState('free')
  const [upright, setUpright] = useState(false) // the ratio turned: 4:5 as 5:4
  const [fitting, setFitting] = useState(false)
  const [found, setFound] = useState('')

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
    if (chosen.ratio === null || !size) return null
    if (chosen.ratio === 'original') {
      const turned = baseSize(size, { ...forFrame, angle: 0 })
      return turned.width / turned.height
    }
    const [a, b] = chosen.ratio
    return upright ? b / a : a / b
  }
  const ratio = ratioOf(frame)

  /** A change kept for Undo. */
  const change = (next: Frame) => {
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
    change({ ...whole, crop: refitted(frame.crop, baseSize(size, whole), ratioOf(whole)) })
  }
  const undo = () => {
    const last = past[past.length - 1]
    if (!last) return
    setPast(past.slice(0, -1))
    setFuture([frame, ...future])
    setFrame(last)
    setFound('')
  }
  const redo = () => {
    const next = future[0]
    if (!next) return
    setFuture(future.slice(1))
    setPast([...past, frame])
    setFrame(next)
    setFound('')
  }

  const chooseRatio = (id: string, turned = upright) => {
    setRatioId(id)
    setUpright(turned)
    const entry = RATIOS.find((one) => one.id === id)
    if (!entry || entry.ratio === null || !size || !base) return
    const value = entry.ratio === 'original' ? baseSize(size, { ...frame, angle: 0 }).width / baseSize(size, { ...frame, angle: 0 }).height : turned ? entry.ratio[1] / entry.ratio[0] : entry.ratio[0] / entry.ratio[1]
    change({ ...frame, crop: centred(base, value) })
  }

  const fit = async () => {
    if (!base) return
    const value = ratio ?? base.width / base.height
    setFitting(true)
    try {
      const answer = await api.frameFit(source, { ...frame, crop: WHOLE }, [value, 1])
      change({ ...frame, crop: answer.crop })
      setFound(answer.by)
    } catch (error) {
      useStore.setState({ error: said(error) })
    } finally {
      setFitting(false)
    }
  }

  // ---- the room and the picture drawn
  const area = useRef<HTMLDivElement | null>(null)
  const [room, setRoom] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const element = area.current
    if (!element) return
    const observer = new ResizeObserver(() => setRoom({ width: element.clientWidth - 32, height: element.clientHeight - 32 }))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const scale = base ? fitScale(room.width, room.height, base.width, base.height) : 0
  const shown = base ? { width: Math.max(1, Math.round(base.width * scale)), height: Math.max(1, Math.round(base.height * scale)) } : { width: 0, height: 0 }

  const canvas = useRef<HTMLCanvasElement | null>(null)
  useEffect(() => {
    const element = canvas.current
    if (!element || !image || !size || !shown.width) return
    const ratioDevice = window.devicePixelRatio || 1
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
  const drag = useRef<Drag | null>(null)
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
    setFrame((now) => ({ ...now, crop: dragged(held.start, held.handle, dx, dy, base, ratio) }))
    setFound('')
  }
  const up = () => {
    drag.current = null
  }

  // ---- keep
  const result = size ? framedSize(size, frame) : null
  const canKeep = !!size && !changesNothing(frame)
  const keep = async () => {
    if (!canKeep) return
    try {
      const { tray } = await api.frameKeep(picture.id, source, frame)
      useStore.setState({ tray, error: '', unkept: '', kept: useStore.getState().kept + 1, notice: t('Kept.') })
    } catch (error) {
      useStore.setState({ error: said(error) })
    }
  }
  useUnkept(t('Frame has changes you have not kept'), canKeep ? JSON.stringify(frame) : '')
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
  const handles: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
  const at: Record<string, [number, number]> = { nw: [0, 0], n: [0.5, 0], ne: [1, 0], e: [1, 0.5], se: [1, 1], s: [0.5, 1], sw: [0, 1], w: [0, 0.5] }
  const cursor: Record<string, string> = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' }

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div ref={area} className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center bg-canvas p-4">
        {base && shown.width > 0 ? (
          <div
            className="relative shrink-0 touch-none select-none"
            style={{ width: shown.width, height: shown.height }}
            data-frame-shown={`${base.width}x${base.height}`}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
          >
            <canvas ref={canvas} aria-label={t('The picture as framed')} className="absolute inset-0 h-full w-full" />
            {/* Outside the crop darkened. */}
            <svg className="pointer-events-none absolute inset-0" width={shown.width} height={shown.height}>
              <path
                fillRule="evenodd"
                fill="hsl(var(--canvas) / 0.62)"
                d={`M0 0H${shown.width}V${shown.height}H0Z M${x * shown.width} ${y * shown.height}h${w * shown.width}v${h * shown.height}h${-w * shown.width}Z`}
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
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t('Opening the picture…')}</p>
        )}
        {base && <SizeChip width={base.width} height={base.height} scale={scale} className="absolute bottom-3 right-3" />}
      </div>
      <aside className="scroll-thin flex w-[320px] shrink-0 flex-col gap-4 overflow-y-auto border-l bg-card px-3.5 py-3">
        {lettered && (
          <p className="rounded-md bg-secondary px-2.5 py-2 text-[11px] leading-snug text-muted-foreground">
            {t('The lettering is framed with the picture: Letter cannot move it afterwards.')}</p>
        )}
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold">{t('Turn and flip')}</h3>
          <div className="flex flex-wrap gap-1.5">
            <button type="button" className={QUIET} onClick={() => reshaped({ ...frame, turns: ((frame.turns + 3) % 4) as Frame['turns'] })}>
              <RotateCcw className="size-3.5" aria-hidden />
              {t('Turn left')}</button>
            <button type="button" className={QUIET} onClick={() => reshaped({ ...frame, turns: ((frame.turns + 1) % 4) as Frame['turns'] })}>
              <RotateCw className="size-3.5" aria-hidden />
              {t('Turn right')}</button>
            <button type="button" aria-pressed={frame.flip_x} className={cn(QUIET, frame.flip_x && 'bg-accent font-semibold')} onClick={() => change({ ...frame, flip_x: !frame.flip_x })}>
              <FlipHorizontal2 className="size-3.5" aria-hidden />
              {t('Mirror')}</button>
            <button type="button" aria-pressed={frame.flip_y} className={cn(QUIET, frame.flip_y && 'bg-accent font-semibold')} onClick={() => change({ ...frame, flip_y: !frame.flip_y })}>
              <FlipVertical2 className="size-3.5" aria-hidden />
              {t('Upside down')}</button>
          </div>
          <p className="text-[11px] leading-snug text-muted-foreground">{t('A mirrored face can look odd to those who know it, and text in the picture reads backwards.')}</p>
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
              setFrame({ ...next, crop: refitted(frame.crop, baseSize(size, whole), ratioOf(whole)) })
              setFound('')
            }}
          />
          {frame.angle !== 0 && (
            <button type="button" className="self-start text-[11px] text-muted-foreground underline-offset-2 hover:underline" onClick={() => reshaped({ ...frame, angle: 0 })}>
              {t('Back to level')}</button>
          )}
        </section>
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold">{t('Crop')}</h3>
          <div role="radiogroup" aria-label={t('Shape of the crop')} className="flex flex-wrap gap-1">
            {RATIOS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                role="radio"
                aria-checked={ratioId === entry.id}
                onClick={() => chooseRatio(entry.id)}
                className={cn(
                  'h-7 rounded-md border px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
                  ratioId === entry.id ? 'border-primary bg-accent font-semibold' : 'border-input text-muted-foreground hover:text-foreground',
                )}
              >
                {entry.label}</button>
            ))}
          </div>
          {Array.isArray(chosen.ratio) && chosen.ratio[0] !== chosen.ratio[1] && (
            <button type="button" className="self-start text-[11px] text-muted-foreground underline-offset-2 hover:underline" onClick={() => chooseRatio(ratioId, !upright)}>
              {t('Turn the shape: {0}', upright ? `${chosen.ratio[1]}:${chosen.ratio[0]}` : `${chosen.ratio[0]}:${chosen.ratio[1]}`)}</button>
          )}
          <div className="flex items-center gap-2">
            <button type="button" className={QUIET} disabled={fitting || !base} onClick={() => void fit()}>
              <ScanSearch className="size-3.5" aria-hidden />
              {fitting ? t('Finding the subject…') : t('Fit the subject')}</button>
            {!changesNothing({ ...NEUTRAL, crop: frame.crop }) && (
              <button type="button" className="text-[11px] text-muted-foreground underline-offset-2 hover:underline" onClick={() => change({ ...frame, crop: WHOLE })}>
                {t('Whole picture')}</button>
            )}
          </div>
          {found && <p role="status" className="text-[11px] leading-snug text-muted-foreground">{BY[found] ?? ''}</p>}
          {result && (
            <p className="text-[11px] text-muted-foreground" data-frame-size>
              {t('{0} × {1} px', result.width, result.height)}</p>
          )}
        </section>
      </aside>
    </div>
  )
}
