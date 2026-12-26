import { ArrowRight } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { ToolPanel } from '@/components/ToolPanel'
import { CanvasFrame, Compared } from '@/components/CanvasFrame'
import { useCanvasView } from '@/lib/canvasView'
import { useCompare } from '@/lib/compare'
import { crisp } from '@/lib/fit'
import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { PlayerBar } from '@/components/Player'
import { SliderField, Steps, ToggleGroup } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { useWork } from '@/lib/work'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Picture } from '@/types'

import { filmSize } from '../motion/MotionStation'

/* Warp, a tool of Fix: a puppet warp with no model. The part that moves is painted or
 * lassoed (the rest stays as it is), pins are put on it and dragged; the server bends the part as
 * rigidly as it can and fills what it uncovers from around it (warp.rs). Bones join two pins: the
 * part along a bone keeps its length, and dragging one end turns it round the other. Keep makes a
 * new version; two or more poses kept as keyframes make a looping film, kept as a film of its own. */

type Point = [number, number]
export type Shape = { how: 'brush' | 'lasso' | 'erase'; width?: number; points: Point[] }
type Warp = { cut: Shape[]; pins: Point[]; bones: [number, number][]; to: Point[]; poses: Point[][] }
type Step = 'part' | 'pins' | 'pose'
type Film = { seconds: number; fps: 24 | 30; size: 0 | 720 | 1080 }

const EMPTY: Warp = { cut: [], pins: [], bones: [], to: [], poses: [] }
const MOST_SHAPES = 64
const MOST_POINTS = 400
const MOST_PINS = 64
const MOST_POSES = 8
const BRUSH_KEY = 'nyxdiffusion.warp.brush'
const FILM_KEY = 'nyxdiffusion.warp.film'

const said = (error: unknown) => (error instanceof Error ? error.message : String(error))
const same = (a: Point[], b: Point[]) => a.length === b.length && a.every((point, i) => point[0] === b[i][0] && point[1] === b[i][1])

function stored<T>(key: string, check: (value: Partial<T>) => T, fallback: T): T {
  try {
    const kept = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<T> | null
    return kept && typeof kept === 'object' ? check(kept) : fallback
  } catch {
    return fallback
  }
}

const storedBrush = () =>
  stored<{ width: number }>(BRUSH_KEY, (kept) => ({ width: typeof kept.width === 'number' && kept.width >= 1 && kept.width <= 30 ? Math.round(kept.width) : 6 }), { width: 6 })
const storedFilm = () =>
  stored<Film>(
    FILM_KEY,
    (kept) => ({
      seconds: typeof kept.seconds === 'number' && kept.seconds >= 2 && kept.seconds <= 12 ? Math.round(kept.seconds) : 4,
      fps: kept.fps === 30 ? 30 : 24,
      size: kept.size === 0 || kept.size === 720 ? kept.size : 1080,
    }),
    { seconds: 4, fps: 24, size: 1080 },
  )

/** The pins at `to` with the bones of the dragged pin `held` set back to their length at rest:
 * the dragged end turns round the other, as a limb turns round its joint. */
export function boned(pins: Point[], bones: [number, number][], to: Point[], held: number): Point[] {
  const next = to.map((point) => [...point] as Point)
  for (const [a, b] of bones) {
    if (a !== held && b !== held) continue
    const other = a === held ? b : a
    const length = Math.hypot(pins[held][0] - pins[other][0], pins[held][1] - pins[other][1])
    const dx = next[held][0] - next[other][0]
    const dy = next[held][1] - next[other][1]
    const now = Math.hypot(dx, dy)
    if (now < 1e-9) continue
    const clamp = (value: number) => Math.min(1, Math.max(0, value))
    next[held] = [clamp(next[other][0] + (dx / now) * length), clamp(next[other][1] + (dy / now) * length)]
  }
  return next
}

function Refusal({ picture, words }: { picture: Picture | undefined; words: string }) {
  useToolBar({ seed: String(picture?.params.seed ?? ''), size: useVersionSize(picture, picture?.final), keep: () => undefined, canKeep: false, close: () => useStore.getState().closeFix() })
  return <p className="m-auto max-w-md text-center text-sm text-muted-foreground">{words}</p>
}

export function WarpStation() {
  const fixing = useStore((state) => state.fixing)
  const picture = useStore((state) => state.tray.find((entry) => entry.id === state.fixing))
  if (!fixing || !picture) return <Refusal picture={picture} words={t('Pick a picture and send it here from the tray.')} />
  if (picture.params.page) return <Refusal picture={picture} words={t('A whole comic page cannot be warped. Warp its pictures one at a time.')} />
  return <Warping key={`${picture.id}|${picture.final || picture.id}`} picture={picture} />
}

/** The cut-out drawn in SVG: what is painted or lassoed, less what is erased, as a tinted layer. */
function CutLayer({ cut, size }: { cut: Shape[]; size: { width: number; height: number } }) {
  const long = Math.max(size.width, size.height)
  const line = (points: Point[]) => points.map(([x, y]) => `${x * size.width},${y * size.height}`).join(' ')
  return (
    <>
      <defs>
        <mask id="warp-cut" maskUnits="userSpaceOnUse" x={0} y={0} width={size.width} height={size.height}>
          {cut.map((shape, index) =>
            shape.how === 'lasso' ? (
              <polygon key={index} points={line(shape.points)} fill="white" fillRule="evenodd" />
            ) : (
              <polyline key={index} points={line(shape.points.length === 1 ? [shape.points[0], shape.points[0]] : shape.points)} fill="none"
                stroke={shape.how === 'erase' ? 'black' : 'white'} strokeWidth={((shape.width ?? 6) / 100) * long} strokeLinecap="round" strokeLinejoin="round" />
            ),
          )}
        </mask>
      </defs>
      <rect data-cut x={0} y={0} width={size.width} height={size.height} fill="hsl(var(--primary))" fillOpacity={0.35} mask="url(#warp-cut)" />
    </>
  )
}

/** Whether the point (shares) lies on the cut-out, drawn as the server draws it near enough. */
function onCut(cut: Shape[], point: Point, size: { width: number; height: number }) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(size.width))
  canvas.height = Math.max(1, Math.round(size.height))
  const context = canvas.getContext('2d')
  if (!context) return true
  const long = Math.max(canvas.width, canvas.height)
  for (const shape of cut) {
    context.globalCompositeOperation = shape.how === 'erase' ? 'destination-out' : 'source-over'
    context.fillStyle = context.strokeStyle = 'black'
    context.beginPath()
    shape.points.forEach(([x, y], i) => (i ? context.lineTo(x * canvas.width, y * canvas.height) : context.moveTo(x * canvas.width, y * canvas.height)))
    if (shape.how === 'lasso') {
      context.closePath()
      context.fill('evenodd')
    } else {
      if (shape.points.length === 1) context.lineTo(shape.points[0][0] * canvas.width + 0.01, shape.points[0][1] * canvas.height)
      context.lineWidth = ((shape.width ?? 6) / 100) * long
      context.lineCap = context.lineJoin = 'round'
      context.stroke()
    }
  }
  const x = Math.min(canvas.width - 1, Math.floor(point[0] * canvas.width))
  const y = Math.min(canvas.height - 1, Math.floor(point[1] * canvas.height))
  return context.getImageData(x, y, 1, 1).data[3] > 0
}

function Warping({ picture }: { picture: Picture }) {
  const source = picture.final || picture.id
  const [warp, setWarp] = useWork<Warp>('warp.warp', source, EMPTY)
  const [past, setPast] = useWork<Warp[]>('warp.past', source, [])
  const [future, setFuture] = useWork<Warp[]>('warp.future', source, [])
  const [step, setStep] = useWork<Step>('warp.step', source, 'part')
  const [paint, setPaint] = useState<Shape['how']>('brush')
  const [pinTool, setPinTool] = useState<'pin' | 'bone'>('pin')
  const [brush, setBrushState] = useState(storedBrush)
  const [film, setFilmState] = useState(storedFilm)
  const [selected, setSelected] = useState<number | null>(null)
  const [preview, setPreview] = useState('')
  const [movie, setMovie] = useState('')
  const [busy, setBusy] = useState('')
  const [video, setVideo] = useState<HTMLVideoElement | null>(null)
  const [error, setError] = useState('')
  const setBrush = (width: number) => {
    setBrushState({ width })
    localStorage.setItem(BRUSH_KEY, JSON.stringify({ width }))
  }
  const setFilm = (changes: Partial<Film>) =>
    setFilmState((was) => {
      const next = { ...was, ...changes }
      localStorage.setItem(FILM_KEY, JSON.stringify(next))
      return next
    })

  /** A change kept for Undo. */
  const change = (next: Warp) => {
    setPast((was) => [...was.slice(-99), warp])
    setFuture([])
    setWarp(next)
  }
  const undo = () => {
    const last = past[past.length - 1]
    if (!last) return
    setPast(past.slice(0, -1))
    setFuture([warp, ...future])
    setWarp(last)
    setSelected(null)
  }
  const redo = () => {
    const next = future[0]
    if (!next) return
    setFuture(future.slice(1))
    setPast([...past, warp])
    setWarp(next)
    setSelected(null)
  }

  // ---- the room and the picture shown in it
  const width = Number(picture.width ?? 0)
  const height = Number(picture.height ?? 0)
  // The pose is compared with the picture as it was.
  const compare = useCompare(step === 'pose' && !!preview && !movie)
  const view = useCanvasView({ width, height }, { columns: compare.columns })
  const { scale } = view
  const shown = scale ? view.shown : null

  // ---- the preview of the pose: made again a moment after the pins move, the last asked shown
  const moved = warp.pins.length > 0 && !same(warp.pins, warp.to)
  const asking = { cut: warp.cut, pins: warp.pins, bones: warp.bones, to: warp.to }
  const asked = JSON.stringify(asking)
  useEffect(() => {
    if (step !== 'pose' || !moved) {
      setPreview((was) => (was && URL.revokeObjectURL(was), ''))
      return
    }
    const control = new AbortController()
    const timer = window.setTimeout(() => {
      api.warpPreview(picture.id, source, asking, control.signal).then(
        (url) => {
          if (control.signal.aborted) return URL.revokeObjectURL(url)
          setPreview((was) => (was && URL.revokeObjectURL(was), url))
          setError('')
        },
        (failed) => {
          if (!control.signal.aborted) setError(said(failed))
        },
      )
    }, 120)
    return () => {
      window.clearTimeout(timer)
      control.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, step, source])
  useEffect(() => () => {
    setPreview((was) => (was && URL.revokeObjectURL(was), ''))
    setMovie((was) => (was && URL.revokeObjectURL(was), ''))
  }, [])
  // A film shown stops being right once anything changes.
  const filmed = JSON.stringify({ ...asking, to: undefined, poses: warp.poses, film })
  useEffect(() => setMovie((was) => (was && URL.revokeObjectURL(was), '')), [filmed])

  // ---- drawing on the picture
  const [stroke, setStroke] = useState<Point[] | null>(null)
  const drag = useRef<{ pin: number; before: Warp; moved: boolean } | null>(null)
  const at = (event: React.MouseEvent<Element>): Point => {
    const box = (event.currentTarget as Element).closest('svg')!.getBoundingClientRect()
    const share = (value: number) => Math.min(1, Math.max(0, value))
    return [share((event.clientX - box.left) / box.width), share((event.clientY - box.top) / box.height)]
  }
  const dots = step === 'pose' ? warp.to : warp.pins
  const removePin = (index: number) => {
    const keep = (i: number) => i !== index
    change({
      ...warp,
      pins: warp.pins.filter((_, i) => keep(i)),
      to: warp.to.filter((_, i) => keep(i)),
      bones: warp.bones.filter(([a, b]) => a !== index && b !== index).map(([a, b]) => [a > index ? a - 1 : a, b > index ? b - 1 : b]),
      poses: [],
    })
    setSelected(null)
  }
  const down = (event: React.PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 || !shown) return
    const point = at(event)
    if (step === 'part') {
      if (warp.cut.length >= MOST_SHAPES) return setError(t('Paint at most 64 strokes and lassos.'))
      event.currentTarget.setPointerCapture(event.pointerId)
      setStroke([point])
      return
    }
    // A pin under the pointer (within 9 pixels)?
    const near = dots.findIndex(([x, y]) => Math.hypot((x - point[0]) * shown.width, (y - point[1]) * shown.height) <= 9)
    if (near >= 0) {
      if (step === 'pins' && pinTool === 'bone') {
        if (selected === null || selected === near) return setSelected(near === selected ? null : near)
        const pair: [number, number] = [Math.min(selected, near), Math.max(selected, near)]
        const has = warp.bones.some(([a, b]) => a === pair[0] && b === pair[1])
        change({ ...warp, bones: has ? warp.bones.filter(([a, b]) => a !== pair[0] || b !== pair[1]) : [...warp.bones, pair] })
        setSelected(null)
        return
      }
      setSelected(near)
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { pin: near, before: warp, moved: false }
      return
    }
    if (step === 'pins' && pinTool === 'pin') {
      if (warp.pins.length >= MOST_PINS) return setError(t('Place 1 to 64 pins on the part that moves.'))
      if (!onCut(warp.cut, point, shown)) return setError(t('Put every pin on the part that moves.'))
      setError('')
      // A new pin: the poses kept before do not know it, so they go.
      change({ ...warp, pins: [...warp.pins, point], to: [...warp.to, point], poses: [] })
      setSelected(warp.pins.length)
    }
  }
  const move = (event: React.PointerEvent<SVGSVGElement>) => {
    const point = at(event)
    if (stroke) {
      if (stroke.length >= MOST_POINTS || !shown) return
      const last = stroke[stroke.length - 1]
      if (Math.hypot((point[0] - last[0]) * shown.width, (point[1] - last[1]) * shown.height) >= 3) setStroke([...stroke, point])
      return
    }
    const held = drag.current
    if (!held) return
    if (!held.moved) {
      held.moved = true
      setPast((was) => [...was.slice(-99), held.before])
      setFuture([])
    }
    setWarp((now) => {
      if (step === 'pins') {
        // The pin moved on the part where it rests: where it is dragged to moves with it.
        const [dx, dy] = [point[0] - now.pins[held.pin][0], point[1] - now.pins[held.pin][1]]
        const clamp = (value: number) => Math.min(1, Math.max(0, value))
        return {
          ...now,
          pins: now.pins.map((pin, i) => (i === held.pin ? point : pin)),
          to: now.to.map((to, i) => (i === held.pin ? [clamp(to[0] + dx), clamp(to[1] + dy)] : to)),
        }
      }
      const to = now.to.map((one, i) => (i === held.pin ? point : one))
      return { ...now, to: boned(now.pins, now.bones, to, held.pin) }
    })
  }
  const up = () => {
    if (stroke) {
      const enough = paint === 'lasso' ? stroke.length >= 3 : stroke.length >= 1
      if (enough) {
        change({ ...warp, cut: [...warp.cut, paint === 'lasso' ? { how: 'lasso', points: stroke } : { how: paint, width: brush.width, points: stroke }] })
        setError('')
      }
      setStroke(null)
    }
    const held = drag.current
    drag.current = null
    if (held?.moved && step === 'pins' && !onCut(warp.cut, warp.pins[held.pin], shown!)) {
      setError(t('Put every pin on the part that moves.'))
      setWarp(held.before)
      setPast((was) => was.slice(0, -1))
    }
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
      const ctrl = event.ctrlKey || event.metaKey
      if (ctrl && event.code === 'KeyZ') {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
      } else if (ctrl && event.code === 'KeyY') {
        event.preventDefault()
        redo()
      } else if ((event.key === 'Delete' || event.key === 'Backspace') && selected !== null && step === 'pins') {
        removePin(selected)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // ---- keeping
  const keep = async () => {
    if (!moved || busy) return
    setBusy(t('Warping the picture at its size…'))
    try {
      const { tray } = await api.warpKeep(picture.id, source, asking)
      useStore.setState({ tray, error: '', unkept: '', kept: useStore.getState().kept + 1, notice: t('Kept.') })
    } catch (failed) {
      useStore.setState({ error: said(failed) })
    } finally {
      setBusy('')
    }
  }
  const filmBody = () => ({ ...asking, poses: warp.poses, ...film })
  const playFilm = async () => {
    setBusy(t('Making the preview…'))
    try {
      const url = await api.warpFilm(picture.id, source, filmBody())
      setMovie((was) => (was && URL.revokeObjectURL(was), url))
      setError('')
    } catch (failed) {
      setError(said(failed))
    } finally {
      setBusy('')
    }
  }
  const keepFilm = async () => {
    setBusy(t('Making the full-size video…'))
    try {
      await api.warpFilmKeep(picture.id, source, filmBody())
      useStore.setState({ error: '', notice: t('Kept as a video in Video.') })
    } catch (failed) {
      useStore.setState({ error: said(failed) })
    } finally {
      setBusy('')
    }
  }
  useUnkept(t('Puppet warp has unsaved changes'), moved || warp.cut.length ? asked : '')
  const size = width && height ? filmSize(width, height, film.size) : null
  useToolBar({
    seed: String(picture.params.seed ?? ''),
    size: useVersionSize(picture, picture?.final),
    undo,
    redo,
    canUndo: past.length > 0,
    canRedo: future.length > 0,
    undoHint: t('Undo (Ctrl+Z)'),
    redoHint: t('Redo (Ctrl+Y)'),
    keep: () => void keep(),
    canKeep: moved && !busy,
    keepHint: t('Keep this pose: it takes the place of this picture in the tray'),
    close: () => useStore.getState().closeFix(),
  })

  const hasCut = warp.cut.some((shape) => shape.how !== 'erase')
  const long = shown ? Math.max(shown.width, shown.height) : 1
  const line = (points: Point[]) => (shown ? points.map(([x, y]) => `${x * shown.width},${y * shown.height}`).join(' ') : '')
  const hint =
    step === 'part'
      ? hasCut ? t('The part is marked. Paint more of it, or press “Next: pins”.') : t('Paint over the part that moves, or lasso round it. Everything else stays as it is.')
      : step === 'pins'
        ? warp.pins.length ? t('Click for more pins, drag one to move it, double-click one to take it away. Then press “Next: pose”.') : t('Click on the part to put pins on it: at the joints and at the ends.')
        : moved ? t('Keep makes a picture of this pose. Two poses or more make a looping video.') : t('Drag the pins to where they go.')
  const go = (next: Step) => {
    if (next !== 'part' && !hasCut) return setError(t('Paint or lasso the part that moves first.'))
    if (next === 'pose' && warp.pins.length === 0) return setError(t('Place 1 to 64 pins on the part that moves.'))
    setError('')
    setSelected(null)
    setStep(next)
  }
  // A brush is a share of the picture's long side; said in its pixels, as in every other tool.
  const pixels = (share: number) => t('{0} px', Math.max(1, Math.round((share / 100) * Math.max(width, height))))
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <CanvasFrame view={view} size={{ width, height }} compare={compare} hint={movie ? '' : hint} strip={movie ? <PlayerBar video={video} /> : undefined}>
        {shown && movie && (
          <div className="relative shrink-0" style={view.style}>
            <video key={movie} ref={setVideo} src={movie} aria-label={t('Pose video')} autoPlay loop muted playsInline className="h-full w-full rounded-sm object-contain" style={{ imageRendering: crisp(scale) }} />
          </div>
        )}
        {shown && !movie && (
          <Compared view={view} compare={compare} before={api.imageUrl(source, 'full')} after={step === 'pose' && preview ? preview : null}
            alt={{ before: t('The picture'), after: t('The picture warped') }}>
            {!compare.held && (
              <svg
                role="application"
                aria-label={step === 'part' ? t('Paint the part that moves') : step === 'pins' ? t('Put pins on the part') : t('Drag the pins')}
                width={shown.width}
                height={shown.height}
                viewBox={`0 0 ${shown.width} ${shown.height}`}
                className={cn('absolute inset-0 touch-none', step === 'pose' ? 'cursor-grab' : 'cursor-crosshair')}
                onPointerDown={down}
                onPointerMove={move}
                onPointerUp={up}
                onPointerCancel={up}
                onDoubleClick={(event) => {
                  if (step !== 'pins' || pinTool !== 'pin') return
                  const point = at(event)
                  const near = warp.pins.findIndex(([x, y]) => Math.hypot((x - point[0]) * shown.width, (y - point[1]) * shown.height) <= 9)
                  if (near >= 0) removePin(near)
                }}
              >
                {step !== 'pose' && <CutLayer cut={stroke ? [...warp.cut, paint === 'lasso' ? { how: 'lasso', points: stroke } : { how: paint, width: brush.width, points: stroke }] : warp.cut} size={shown} />}
                {stroke && paint === 'lasso' && <polyline points={line(stroke)} fill="none" stroke="hsl(var(--foreground))" strokeWidth={1.5} strokeDasharray="4 3" />}
                {step !== 'part' && warp.bones.map(([a, b]) => (
                  <line key={`${a}-${b}`} data-bone x1={dots[a][0] * shown.width} y1={dots[a][1] * shown.height} x2={dots[b][0] * shown.width} y2={dots[b][1] * shown.height}
                    stroke="hsl(var(--primary))" strokeWidth={Math.max(3, long / 160)} strokeLinecap="round" strokeOpacity={0.8} />
                ))}
                {step === 'pose' && warp.pins.map((pin, i) => (
                  <line key={i} x1={pin[0] * shown.width} y1={pin[1] * shown.height} x2={warp.to[i][0] * shown.width} y2={warp.to[i][1] * shown.height}
                    stroke="hsl(var(--foreground))" strokeWidth={1} strokeDasharray="3 3" strokeOpacity={0.6} />
                ))}
                {step !== 'part' && dots.map(([x, y], i) => (
                  <circle key={i} data-pin={i} cx={x * shown.width} cy={y * shown.height} r={6} fill={selected === i ? 'hsl(var(--primary))' : 'hsl(var(--card))'}
                    stroke="hsl(var(--primary))" strokeWidth={2.5} />
                ))}
              </svg>
            )}
          </Compared>
        )}
        {busy && (
          <p role="status" className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-md bg-card/90 px-3 py-1.5 text-xs text-muted-foreground">{busy}</p>
        )}
      </CanvasFrame>
      <ToolPanel className="gap-4 overflow-y-auto px-3.5 py-3">
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold">{t('Step')}</h3>
          <Steps label={t('Step')} value={step} onValueChange={go}
            items={[{ value: 'part', label: t('Part'), hint: t('Paint or lasso the part that moves'), done: hasCut },
              { value: 'pins', label: t('Pins'), hint: t('Put pins on the part, and join them with bones'), done: warp.pins.length > 0 },
              { value: 'pose', label: t('Pose'), hint: t('Drag the pins: the part bends with them'), done: moved }]} />
        </section>
        {step === 'part' && (
          <section aria-label={t('Part')} className="flex flex-col gap-2">
            <ToggleGroup columns={3} value={paint} onValueChange={setPaint}
              items={[{ value: 'brush', label: t('Brush'), hint: t('Paint over the part') }, { value: 'lasso', label: t('Lasso'), hint: t('Draw round the part') },
                { value: 'erase', label: t('Eraser'), hint: t('Take some of the part away') }]} />
            {paint !== 'lasso' && (
              <SliderField label={t('Brush')} value={brush.width} min={1} max={30} step={1} format={pixels} onChange={setBrush} />
            )}
            <div className="flex gap-1.5">
              <Button size="sm" variant="outline" disabled={warp.cut.length === 0} onClick={() => change({ ...warp, cut: warp.cut.slice(0, -1) })}>
                {t('Undo the last stroke')}</Button>
              <Button size="sm" variant="outline" disabled={warp.cut.length === 0} onClick={() => change({ ...EMPTY })}>{t('Clear')}</Button>
            </div>
            <p className="text-2xs leading-snug text-muted-foreground">
              {t('Cover the whole part that moves, a little past its edge: an arm, a head, a tail. What it uncovers is filled from around it.')}</p>
            <Button disabled={!hasCut} title={hasCut ? undefined : t('Paint or lasso the part that moves first.')} onClick={() => go('pins')}>
              {t('Next: pins')}
              <ArrowRight className="size-3.5" aria-hidden /></Button>
          </section>
        )}
        {step === 'pins' && (
          <section aria-label={t('Pins')} className="flex flex-col gap-2">
            <ToggleGroup columns={2} value={pinTool} onValueChange={(tool) => {
              setPinTool(tool)
              setSelected(null)
            }}
              items={[{ value: 'pin', label: t('Pins'), hint: t('Click on the part to put a pin; drag one to move it; double-click one to take it away') },
                { value: 'bone', label: t('Bones'), hint: t('Click two pins to join them with a bone, or to take the bone away') }]} />
            <p className="text-2xs leading-snug text-muted-foreground">
              {pinTool === 'pin'
                ? t('A pin fixes the part where it is placed. One moves the whole part; two rotate it; more bend it between them. Double-click a pin to remove it.')
                : t('A bone keeps the part between two pins straight and as long as it is: drag one end and it turns round the other, like a limb round its joint.')}</p>
            <p className="text-xs tabular-nums text-muted-foreground">{t('{0} pins, {1} bones', String(warp.pins.length), String(warp.bones.length))}</p>
            <Button size="sm" variant="outline" disabled={warp.pins.length === 0} onClick={() => change({ ...warp, pins: [], to: [], bones: [], poses: [] })}>
              {t('Remove all the pins')}</Button>
            <Button disabled={warp.pins.length === 0} title={warp.pins.length ? undefined : t('Place 1 to 64 pins on the part that moves.')} onClick={() => go('pose')}>
              {t('Next: pose')}
              <ArrowRight className="size-3.5" aria-hidden /></Button>
          </section>
        )}
        {step === 'pose' && (
          <>
            <section aria-label={t('Pose')} className="flex flex-col gap-2">
              <Button size="sm" variant="outline" disabled={!moved} onClick={() => change({ ...warp, to: warp.pins })}>{t('Back to where the pins were')}</Button>
              <p className="text-2xs leading-snug text-muted-foreground">
                {t('The preview is small; Keep warps the full-size picture and saves it as a new version.')}</p>
            </section>
            <section aria-label={t('Poses for video')} className="flex flex-col gap-2">
              <h3 className="text-xs font-semibold">{t('Poses for video')}</h3>
              <p className="text-2xs leading-snug text-muted-foreground">
                {t('Keep two or more poses. The video moves through them and back, slowing smoothly at each, and loops.')}</p>
              <div className="flex flex-wrap gap-1.5">
                {warp.poses.map((pose, index) => (
                  <span key={index} className={cn('flex items-center overflow-hidden rounded-md border text-xs', same(pose, warp.to) && 'border-chosen')}>
                    <button type="button" className="px-2 py-1 hover:bg-accent" title={t('Set the pins to this pose')} onClick={() => change({ ...warp, to: pose })}>
                      {t('Pose {0}', String(index + 1))}</button>
                    <button type="button" aria-label={t('Remove pose {0}', String(index + 1))} className="border-l px-1.5 py-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                      onClick={() => change({ ...warp, poses: warp.poses.filter((_, i) => i !== index) })}>×</button>
                  </span>
                ))}
              </div>
              <Button size="sm" variant="outline" disabled={warp.poses.length >= MOST_POSES} onClick={() => change({ ...warp, poses: [...warp.poses, warp.to] })}>
                {t('Add this pose')}</Button>
              {warp.poses.length >= 2 && (
                <>
                  <SliderField label={t('Length')} value={film.seconds} min={2} max={12} step={1} format={(value) => t('{0} s', String(value))}
                    onChange={(seconds) => setFilm({ seconds })} />
                  <ToggleGroup columns={2} value={String(film.fps) as '24' | '30'} onValueChange={(fps) => setFilm({ fps: fps === '30' ? 30 : 24 })}
                    items={[{ value: '24', label: t('{0} a second', '24') }, { value: '30', label: t('{0} a second', '30') }]} />
                  <ToggleGroup columns={3} value={String(film.size) as '720' | '1080' | '0'} onValueChange={(value) => setFilm({ size: value === '0' ? 0 : value === '720' ? 720 : 1080 })}
                    items={[{ value: '720', label: '720' }, { value: '1080', label: '1080' }, { value: '0', label: t('Full'), hint: t('The picture\'s own size, up to 1920 on the long side') }]} />
                  {size && <p className="text-xs tabular-nums text-muted-foreground">{t('Video: {0}', `${size.width} × ${size.height}`)}</p>}
                  <div className="flex gap-1.5">
                    {movie ? (
                      <Button size="sm" variant="outline" onClick={() => setMovie((was) => (was && URL.revokeObjectURL(was), ''))}>{t('Back to the pins')}</Button>
                    ) : (
                      <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void playFilm()}>{t('Play video')}</Button>
                    )}
                    <Button size="sm" disabled={!!busy} onClick={() => void keepFilm()}
                      title={t('Keep this video. It appears in Video; the picture stays as it is.')}>{t('Keep video')}</Button>
                  </div>
                </>
              )}
            </section>
          </>
        )}
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      </ToolPanel>
    </div>
  )
}
