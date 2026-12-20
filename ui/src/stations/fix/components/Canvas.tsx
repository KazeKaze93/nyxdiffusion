import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { FIT_UP, crisp } from '@/lib/fit'
import { api } from '@/stations/fix/api'
import {
  addFan,
  beginEdit,
  edit,
  editLive,
  endEdit,
  newId,
  useStore,
  type Marks,
} from '@/stations/fix/store'
import { eyeFrom, lids, radiusHandle } from '@/stations/fix/eyes'
import { POSES } from '@/stations/fix/store'
import type { DonorItem, EyeItem, Line, MouthItem, Point } from '@/stations/fix/types'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

interface View {
  scale: number
  x: number
  y: number
}

/** What a dragged handle stands for: an item, which of its point lists, which point. */
interface Grip {
  id: string
  list: 'points' | 'from' | 'to' | 'source' | 'inner' | 'outer' | 'iris' | 'radius' | 'left' | 'right' | 'upper' | 'lower' | 'line'
  index: number
}

type Gesture =
  | { kind: 'pan'; x: number; y: number; view: View }
  | { kind: 'paint'; points: Point[] }
  | { kind: 'line'; points: Point[] }
  | { kind: 'handle'; grip: Grip; start: Point; origin: Point }

const MIN_ZOOM = 0.05
const MAX_ZOOM = 16
const ZOOM = 'flex h-6 min-w-6 items-center justify-center rounded px-1.5 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60'

/** Keep getting the pointer's moves while it is outside the canvas. A pointer the browser
 * no longer knows (lifted already, or made up by a script) cannot be captured: the drag
 * still works while it stays over the canvas. */
function capture(element: HTMLElement | null, pointerId: number) {
  try {
    element?.setPointerCapture(pointerId)
  } catch {
    // see above
  }
}

const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1])
const round = (p: Point): Point => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10]

/** A dragged path cut down to the points that carry its shape: its ends, and a bend
 * point where it leaves the straight line by more than `tolerance`. */
export function simplify(points: Point[], tolerance: number): Point[] {
  if (points.length <= 2) return points.map(round)
  const [a, b] = [points[0], points[points.length - 1]]
  const length = Math.max(dist(a, b), 1e-6)
  let far = 0
  let at = -1
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i]
    const d = Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / length
    if (d > far) {
      far = d
      at = i
    }
  }
  if (far <= tolerance || at < 0) return [round(a), round(b)]
  const left = simplify(points.slice(0, at + 1), tolerance)
  const right = simplify(points.slice(at), tolerance)
  return [...left.slice(0, -1), ...right]
}

/** A stroke cut to three points: its ends and the joint between them, where it bends most,
 * or its middle when it runs straight. */
export function withJoint(points: Point[]): Point[] {
  const [a, b] = [points[0], points[points.length - 1]]
  const length = Math.max(dist(a, b), 1e-6)
  let far = -1
  let at = -1
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i]
    const d = Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / length
    if (d > far) {
      far = d
      at = i
    }
  }
  const joint: Point = at > 0 && far > length * 0.05 ? points[at] : [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
  return [round(a), round(joint), round(b)]
}

/** The donor that is still being set up, if any: its outline, then its two lines. */
export function pendingDonor(marks: Marks): DonorItem | undefined {
  const last = marks.donors[marks.donors.length - 1]
  return last && (!last.from || !last.to) ? last : undefined
}

/** Where a handle starts from. */
/** A new mouth from a drag between its corners: the lips a little above and below the middle. */
function mouthFrom(left: Point, right: Point, id: string): MouthItem {
  const length = Math.hypot(right[0] - left[0], right[1] - left[1])
  let down: Point = [-(right[1] - left[1]) / length, (right[0] - left[0]) / length]
  if (down[1] < 0) down = [-down[0], -down[1]]
  const mid: Point = [(left[0] + right[0]) / 2, (left[1] + right[1]) / 2]
  const at = (k: number): Point => [Math.round((mid[0] + down[0] * length * k) * 10) / 10, Math.round((mid[1] + down[1] * length * k) * 10) / 10]
  return { id, left, right, upper: at(-0.06), lower: at(0.16), top: 0.45, bottom: 0, gaps: 0 }
}

/** The inner edges of a mouth's lips, as anatomy_fix/teeth.py draws them. */
function lipCurves(m: MouthItem): [Point[], Point[]] {
  const dx = m.right[0] - m.left[0]
  const dy = m.right[1] - m.left[1]
  const length = Math.max(Math.hypot(dx, dy), 1e-6)
  const along: Point = [dx / length, dy / length]
  let down: Point = [-along[1], along[0]]
  if (down[1] < 0) down = [-down[0], -down[1]]
  const curve = (through: Point) => {
    const rel: Point = [through[0] - m.left[0], through[1] - m.left[1]]
    const tu = rel[0] * along[0] + rel[1] * along[1]
    const tv = rel[0] * down[0] + rel[1] * down[1]
    const t0 = Math.min(Math.max(tu / length, 0.05), 0.95)
    const cu = (tu - t0 * t0 * length) / (2 * (1 - t0) * t0)
    const cv = tv / (2 * (1 - t0) * t0)
    const pts: Point[] = []
    for (let i = 0; i < 24; i++) {
      const t = i / 23
      const u = 2 * (1 - t) * t * cu + t * t * length
      const v = 2 * (1 - t) * t * cv
      pts.push([m.left[0] + along[0] * u + down[0] * v, m.left[1] + along[1] * u + down[1] * v])
    }
    return pts
  }
  return [curve(m.upper), curve(m.lower)]
}

function gripPoint(marks: Marks, grip: Grip): Point | null {
  const model = marks.models.find((e) => e.id === grip.id)
  if (model) return grip.list === 'line' ? model.line[grip.index] : null
  const mouth = marks.mouths.find((e) => e.id === grip.id)
  if (mouth) {
    return grip.list === 'left' || grip.list === 'right' || grip.list === 'upper' || grip.list === 'lower' ? mouth[grip.list] : null
  }
  const eye = marks.eyes.find((e) => e.id === grip.id)
  if (eye) {
    if (grip.list === 'radius') return radiusHandle(eye)
    if (grip.list === 'inner' || grip.list === 'outer' || grip.list === 'iris') return eye[grip.list]
    return null
  }
  const item =
    marks.bones.find((b) => b.id === grip.id) ??
    marks.creases.find((c) => c.id === grip.id) ??
    marks.donors.find((d) => d.id === grip.id)
  if (!item) return null
  const list = (item as unknown as Record<string, Point[] | null>)[grip.list]
  return list ? list[grip.index] : null
}

function moveEye(eye: EyeItem, grip: Grip, to: Point): EyeItem {
  if (grip.list === 'radius') {
    const radius = Math.max(1, Math.round(Math.hypot(to[0] - eye.iris[0], to[1] - eye.iris[1]) * 10) / 10)
    return { ...eye, radius }
  }
  if (grip.list === 'iris') return { ...eye, iris: to }
  if (grip.list === 'inner' || grip.list === 'outer') {
    const moved = { ...eye, [grip.list]: to }
    return Math.hypot(moved.outer[0] - moved.inner[0], moved.outer[1] - moved.inner[1]) < 2 ? eye : moved
  }
  return eye
}

function movePoint(marks: Marks, grip: Grip, to: Point): Marks {
  const put = (list: Point[]) => list.map((p, i) => (i === grip.index ? to : p))
  return {
    ...marks,
    eyes: marks.eyes.map((e) => (e.id === grip.id ? moveEye(e, grip, to) : e)),
    models: marks.models.map((e) =>
      e.id === grip.id && grip.list === 'line'
        ? { ...e, line: e.line.map((p, i) => (i === grip.index ? to : p)) as Line }
        : e,
    ),
    mouths: marks.mouths.map((e) =>
      e.id === grip.id && (grip.list === 'left' || grip.list === 'right' || grip.list === 'upper' || grip.list === 'lower')
        ? { ...e, [grip.list]: to }
        : e,
    ),
    bones: marks.bones.map((b) => (b.id === grip.id ? { ...b, points: put(b.points) } : b)),
    creases: marks.creases.map((c) => (c.id === grip.id ? { ...c, points: put(c.points) } : c)),
    donors: marks.donors.map((d) => {
      if (d.id !== grip.id) return d
      if (grip.list === 'source') return { ...d, source: put(d.source) }
      if (grip.list === 'from' && d.from) return { ...d, from: put(d.from) as Line }
      if (grip.list === 'to' && d.to) return { ...d, to: put(d.to) as Line }
      return d
    }),
  }
}

function hint(tool: string, marks: Marks, canRun: boolean): string {
  if (tool === 'mask') return t('Paint over the bad area. Alt or the eraser takes paint away.')
  if (tool === 'bones') return t('Drag from the base of each finger to its tip, one stroke per finger; a limb from shoulder (hip) through elbow (knee) to wrist (ankle).')
  if (tool === 'fan') return t('Drag from the wrist to the tip of the middle finger (heel to second toe for a foot).')
  if (tool === 'split') return t('Drag along where two fused fingers should part, from the web towards the tips.')
  if (tool === 'model') return t('Drag from the wrist to the tip of the middle finger (heel to second toe); pose it in the panel, see it in the Draft view.')
  if (tool === 'teeth') return t('Drag from one corner of the open mouth to the other, then set the lips with Move.')
  if (tool === 'eye') {
    return marks.eyes.length
      ? t('Drag from the inner corner (by the nose) to the outer one. Move adjusts the iris; the panel says which eye is the healthy one.')
      : t('Drag from the inner corner of the eye (by the nose) to its outer corner.')
  }
  if (tool === 'donor') {
    const d = pendingDonor(marks)
    if (!d) return t('Outline a good fragment to copy (a finger, a button, an earring).')
    if (!d.from) return t('Now drag along the good fragment, base to tip.')
    return t('Now drag where the copy goes, base to tip.')
  }
  return canRun ? t('Drag handles to adjust; click a mark to select it, Delete removes it.') : ''
}

export function Canvas() {
  const session = useStore((s) => s.session)
  const marks = useStore((s) => s.marks)
  const tool = useStore((s) => s.tool)
  const tools = useStore((s) => s.tools)
  const selected = useStore((s) => s.selected)
  const showing = useStore((s) => s.showing)
  const draft = useStore((s) => s.draft)
  const seed = useStore((s) => s.seed)

  const box = useRef<HTMLDivElement>(null)
  const [frame, setFrame] = useState({ width: 0, height: 0 })
  const [zoom, setZoom] = useState<View | null>(null)
  const gesture = useRef<Gesture | null>(null)
  const [live, setLive] = useState<Point[] | null>(null)
  const [pointer, setPointer] = useState<Point | null>(null)
  const [space, setSpace] = useState(false)
  const [hideMarks, setHideMarks] = useState(false)

  useLayoutEffect(() => {
    const element = box.current
    if (!element) return
    const observer = new ResizeObserver(() => setFrame({ width: element.clientWidth, height: element.clientHeight }))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => setZoom(null), [session?.session, session?.version])

  // Space pans while held; H hides the marks to see the picture under them.
  useEffect(() => {
    const typing = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      return !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
    }
    const down = (event: KeyboardEvent) => {
      if (typing(event)) return
      if (event.code === 'Space') {
        setSpace(true)
        event.preventDefault()
      }
      if (event.code === 'KeyH') setHideMarks(true)
    }
    const up = (event: KeyboardEvent) => {
      if (event.code === 'Space') setSpace(false)
      if (event.code === 'KeyH') setHideMarks(false)
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [])

  const fit = useCallback((): View => {
    if (!session || !frame.width || !frame.height) return { scale: 1, x: 0, y: 0 }
    const pad = 24
    // A small picture is made larger to fill the canvas, up to FIT_UP times.
    const scale = Math.min((frame.width - pad * 2) / session.width, (frame.height - pad * 2) / session.height, FIT_UP)
    return { scale, x: (frame.width - session.width * scale) / 2, y: (frame.height - session.height * scale) / 2 }
  }, [session, frame])

  const view = zoom ?? fit()

  const zoomAt = (factor: number, cx: number, cy: number) => {
    const scale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.scale * factor))
    const ratio = scale / view.scale
    setZoom({ scale, x: cx - (cx - view.x) * ratio, y: cy - (cy - view.y) * ratio })
  }

  const imagePoint = (event: { clientX: number; clientY: number }): Point => {
    const rect = box.current!.getBoundingClientRect()
    return [(event.clientX - rect.left - view.x) / view.scale, (event.clientY - rect.top - view.y) / view.scale]
  }

  const onWheel = (event: React.WheelEvent) => {
    if (!session) return
    const rect = box.current!.getBoundingClientRect()
    zoomAt(Math.exp(-event.deltaY * 0.0015), event.clientX - rect.left, event.clientY - rect.top)
  }

  const grab = (grip: Grip, event: React.PointerEvent) => {
    if (event.button !== 0 || tool !== 'move') return
    event.stopPropagation()
    capture(box.current, event.pointerId)
    const origin = gripPoint(marks, grip)
    if (!origin) return
    beginEdit()
    useStore.setState({ selected: grip.id })
    gesture.current = { kind: 'handle', grip, start: imagePoint(event), origin }
  }

  const select = (id: string, event: React.PointerEvent) => {
    if (tool !== 'move' || event.button !== 0) return
    event.stopPropagation()
    useStore.setState({ selected: id })
  }

  const onPointerDown = (event: React.PointerEvent) => {
    if (!session) return
    capture(box.current, event.pointerId)
    const panning = event.button === 1 || (event.button === 0 && (space || tool === 'move'))
    if (panning) {
      if (tool === 'move' && event.button === 0) useStore.setState({ selected: null })
      gesture.current = { kind: 'pan', x: event.clientX, y: event.clientY, view }
      return
    }
    if (event.button !== 0) return
    const first = imagePoint(event)
    gesture.current = tool === 'mask' ? { kind: 'paint', points: [first] } : { kind: 'line', points: [first] }
    setLive([first])
  }

  const onPointerMove = (event: React.PointerEvent) => {
    if (session) setPointer(imagePoint(event))
    const now = gesture.current
    if (!now) return
    if (now.kind === 'pan') {
      setZoom({ ...now.view, x: now.view.x + event.clientX - now.x, y: now.view.y + event.clientY - now.y })
      return
    }
    if (now.kind === 'handle') {
      const p = imagePoint(event)
      const to = round([now.origin[0] + p[0] - now.start[0], now.origin[1] + p[1] - now.start[1]])
      editLive((m) => movePoint(m, now.grip, to))
      return
    }
    const point = imagePoint(event)
    const last = now.points[now.points.length - 1]
    if (dist(point, last) * view.scale < 2) return
    now.points.push(point)
    setLive([...now.points])
  }

  const onPointerUp = (event: React.PointerEvent) => {
    const done = gesture.current
    gesture.current = null
    setLive(null)
    if (!done || !session) return
    if (done.kind === 'pan') return
    if (done.kind === 'handle') {
      endEdit()
      return
    }
    const points = done.points
    if (done.kind === 'paint') {
      const erase = tools.erase || event.altKey
      edit((m) => ({ ...m, mask: [...m.mask, { points: simplify(points, 0.75), width: tools.brush, erase }] }))
      return
    }
    // A line: too short a drag is a click, and makes nothing.
    if (points.length < 2 || dist(points[0], points[points.length - 1]) * view.scale < 6) return
    const ends: Line = [round(points[0]), round(points[points.length - 1])]
    if (tool === 'bones') {
      // A limb keeps its joint: the point the stroke bends at, or its middle when it runs straight.
      const shape = tools.preset === 'limb' ? withJoint(points) : simplify(points, tools.width / 2)
      const bone = { id: newId(), points: shape, width: tools.width, preset: tools.preset }
      edit((m) => ({ ...m, bones: [...m.bones, bone] }))
      useStore.setState({ selected: bone.id })
    } else if (tool === 'fan') {
      void addFan(ends)
    } else if (tool === 'model') {
      const kind = tools.fanKind
      const pose = kind === 'hand' ? 'open' : 'flat'
      const [curl, spread] = POSES[kind][pose]
      const model = { id: newId(), kind, line: ends, thumb: tools.thumb, pose, curl: [...curl], spread, yaw: 0, pitch: 0 }
      edit((m) => ({ ...m, models: [...m.models, model] }))
      useStore.setState({ selected: model.id })
    } else if (tool === 'teeth') {
      const mouth = mouthFrom(ends[0], ends[1], newId())
      edit((m) => ({ ...m, mouths: [...m.mouths, mouth] }))
      useStore.setState({ selected: mouth.id })
    } else if (tool === 'eye') {
      // The first eye placed is the one to redraw; the next is taken for the healthy one.
      const redraw = !useStore.getState().marks.eyes.some((e) => e.redraw)
      const eye = eyeFrom(ends[0], ends[1], newId(), redraw)
      edit((m) => ({ ...m, eyes: [...m.eyes, eye] }))
      useStore.setState({ selected: eye.id })
    } else if (tool === 'split') {
      const crease = { id: newId(), points: simplify(points, tools.width / 3), width: tools.width }
      edit((m) => ({ ...m, creases: [...m.creases, crease] }))
    } else if (tool === 'donor') {
      const pending = pendingDonor(useStore.getState().marks)
      if (!pending) {
        if (points.length < 3) return
        const donor: DonorItem = { id: newId(), source: simplify(points, 1.5), from: null, to: null, mirror: tools.mirror }
        edit((m) => ({ ...m, donors: [...m.donors, donor] }))
        useStore.setState({ selected: donor.id })
      } else {
        const key = pending.from ? 'to' : 'from'
        edit((m) => ({ ...m, donors: m.donors.map((d) => (d.id === pending.id ? { ...d, [key]: ends } : d)) }))
      }
    }
  }

  if (!session) {
    return <div ref={box} className="relative flex-1 bg-canvas" />
  }

  const which =
    showing === 'variant' && seed !== null
      ? (`variant-${seed}` as const)
      : showing === 'draft' && draft
        ? 'draft'
        : showing === 'levels' && draft
          ? 'levels'
          : showing === 'guide' && draft?.guide
            ? 'guide'
            : 'image'
  const version = which === 'draft' || which === 'levels' || which === 'guide' ? (draft?.version ?? 0) : session.version
  const src = api.imageUrl(session.session, which, version)
  const handle = 7 / view.scale
  const thin = 1.5 / view.scale
  const cursor = space || gesture.current?.kind === 'pan' ? 'grab' : tool === 'move' ? 'default' : 'crosshair'
  const showMarks = !hideMarks && which !== 'levels' && which !== 'guide'

  return (
    <div
      ref={box}
      className="relative flex-1 select-none overflow-hidden bg-canvas"
      style={{ cursor: tool === 'mask' && !space ? 'none' : cursor, touchAction: 'none' }}
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={() => setPointer(null)}
      onContextMenu={(event) => event.preventDefault()}
    >
      <img
        src={src}
        alt=""
        draggable={false}
        className="pointer-events-none absolute max-w-none"
        style={{ left: view.x, top: view.y, width: session.width * view.scale, height: session.height * view.scale, imageRendering: crisp(view.scale) }}
      />
      <svg
        className="absolute overflow-visible"
        style={{ left: view.x, top: view.y, width: session.width * view.scale, height: session.height * view.scale }}
        viewBox={`0 0 ${session.width} ${session.height}`}
      >
        {showMarks && (
          <>
            <defs>
              <mask id="af-mask" maskUnits="userSpaceOnUse" x={0} y={0} width={session.width} height={session.height}>
                {marks.mask.map((s, i) => (
                  <polyline
                    key={i}
                    points={s.points.map((p) => p.join(',')).join(' ')}
                    fill="none"
                    stroke={s.erase ? 'black' : 'white'}
                    strokeWidth={s.width}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ))}
                {live && gesture.current?.kind === 'paint' && (
                  <polyline
                    points={live.map((p) => p.join(',')).join(' ')}
                    fill="none"
                    stroke={tools.erase ? 'black' : 'white'}
                    strokeWidth={tools.brush}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}
              </mask>
            </defs>
            <rect width={session.width} height={session.height} fill="hsl(var(--primary))" opacity={0.35} mask="url(#af-mask)" />

            {marks.bones.map((b) => {
              const on = b.id === selected
              const pts = b.points.map((p) => p.join(',')).join(' ')
              return (
                <g key={b.id} onPointerDown={(e) => select(b.id, e)} style={{ cursor: tool === 'move' ? 'pointer' : undefined }}>
                  <polyline points={pts} fill="none" stroke="hsl(var(--chosen))" strokeOpacity={on ? 0.35 : 0.2} strokeWidth={b.width} strokeLinecap="round" strokeLinejoin="round" />
                  <polyline points={pts} fill="none" stroke="hsl(var(--chosen))" strokeWidth={thin * (on ? 2 : 1.2)} />
                  <circle cx={b.points[b.points.length - 1][0]} cy={b.points[b.points.length - 1][1]} r={thin * 2.5} fill="hsl(var(--chosen))" />
                </g>
              )
            })}
            {marks.creases.map((c) => (
              <polyline
                key={c.id}
                points={c.points.map((p) => p.join(',')).join(' ')}
                fill="none"
                stroke="hsl(var(--warning))"
                strokeWidth={thin * (c.id === selected ? 2.5 : 1.6)}
                strokeDasharray={`${thin * 4} ${thin * 3}`}
                onPointerDown={(e) => select(c.id, e)}
              />
            ))}
            {marks.donors.map((d) => (
              <g key={d.id} onPointerDown={(e) => select(d.id, e)}>
                <polygon points={d.source.map((p) => p.join(',')).join(' ')} fill="hsl(var(--found) / 0.12)" stroke="hsl(var(--found))" strokeWidth={thin * (d.id === selected ? 2 : 1.2)} />
                {d.from && <Arrow line={d.from} color="hsl(195 90% 55%)" thin={thin} />}
                {d.to && <Arrow line={d.to} color="hsl(300 80% 65%)" thin={thin} />}
              </g>
            ))}

            {marks.eyes.map((e) => {
              const [upper, lower] = lids(e)
              const path = [...upper, ...lower.slice().reverse()].map((p) => p.join(',')).join(' ')
              const color = e.redraw ? 'hsl(var(--chosen))' : 'hsl(195 90% 55%)'
              const on = e.id === selected
              return (
                <g key={e.id} onPointerDown={(ev) => select(e.id, ev)}>
                  <polygon points={path} fill={e.redraw ? 'hsl(var(--chosen) / 0.12)' : 'none'} stroke={color} strokeWidth={thin * (on ? 2 : 1.2)} />
                  <circle cx={e.iris[0]} cy={e.iris[1]} r={e.radius} fill="none" stroke={color} strokeWidth={thin * (on ? 1.8 : 1)} strokeDasharray={e.redraw ? undefined : `${thin * 3} ${thin * 2}`} />
                  <circle cx={e.inner[0]} cy={e.inner[1]} r={thin * 2.5} fill={color} />
                </g>
              )
            })}

            {marks.models.map((m) => (
              <g key={m.id} onPointerDown={(ev) => select(m.id, ev)}>
                <line x1={m.line[0][0]} y1={m.line[0][1]} x2={m.line[1][0]} y2={m.line[1][1]} stroke="hsl(var(--chosen))" strokeWidth={thin * (m.id === selected ? 2.5 : 1.5)} strokeDasharray={`${thin * 6} ${thin * 3}`} />
                <circle cx={m.line[0][0]} cy={m.line[0][1]} r={thin * 4} fill="none" stroke="hsl(var(--chosen))" strokeWidth={thin * 1.5} />
                <circle cx={m.line[1][0]} cy={m.line[1][1]} r={thin * 2.5} fill="hsl(var(--chosen))" />
              </g>
            ))}
            {marks.mouths.map((m) => {
              const [upper, lower] = lipCurves(m)
              const path = [...upper, ...lower.slice().reverse()].map((p) => p.join(',')).join(' ')
              return (
                <polygon
                  key={m.id}
                  points={path}
                  fill="hsl(var(--chosen) / 0.12)"
                  stroke="hsl(var(--chosen))"
                  strokeWidth={thin * (m.id === selected ? 2 : 1.2)}
                  onPointerDown={(ev) => select(m.id, ev)}
                />
              )
            })}

            {live && gesture.current?.kind === 'line' && (
              <polyline
                points={live.map((p) => p.join(',')).join(' ')}
                fill="none"
                stroke="hsl(var(--foreground))"
                strokeWidth={tool === 'bones' ? tools.width : thin * 1.5}
                strokeOpacity={tool === 'bones' ? 0.3 : 0.9}
                strokeLinecap="round"
              />
            )}

            {tool === 'move' && (
              <>
                {marks.bones.map((b) => b.points.map((p, i) => <Handle key={`${b.id}${i}`} at={p} r={handle} onDown={(e) => grab({ id: b.id, list: 'points', index: i }, e)} />))}
                {marks.creases.map((c) => c.points.map((p, i) => <Handle key={`${c.id}${i}`} at={p} r={handle} onDown={(e) => grab({ id: c.id, list: 'points', index: i }, e)} />))}
                {marks.models.map((m) =>
                  [0, 1].map((i) => <Handle key={`${m.id}l${i}`} at={m.line[i]} r={handle} onDown={(ev) => grab({ id: m.id, list: 'line', index: i }, ev)} />),
                )}
                {marks.mouths.map((m) =>
                  (['left', 'right', 'upper', 'lower'] as const).map((list) => (
                    <Handle key={`${m.id}${list}`} at={m[list]} r={handle} onDown={(ev) => grab({ id: m.id, list, index: 0 }, ev)} />
                  )),
                )}
                {marks.eyes.map((e) =>
                  (['inner', 'outer', 'iris', 'radius'] as const).map((list) => (
                    <Handle
                      key={`${e.id}${list}`}
                      at={list === 'radius' ? radiusHandle(e) : e[list]}
                      r={list === 'radius' ? handle * 0.75 : handle}
                      onDown={(ev) => grab({ id: e.id, list, index: 0 }, ev)}
                    />
                  )),
                )}
                {marks.donors.map((d) =>
                  (['from', 'to'] as const).map((list) =>
                    (d[list] ?? []).map((p, i) => <Handle key={`${d.id}${list}${i}`} at={p} r={handle} onDown={(e) => grab({ id: d.id, list, index: i }, e)} />),
                  ),
                )}
              </>
            )}

            {tool === 'mask' && pointer && !space && (
              <circle cx={pointer[0]} cy={pointer[1]} r={tools.brush / 2} fill="none" stroke="white" strokeWidth={thin} style={{ mixBlendMode: 'difference' }} />
            )}
          </>
        )}
      </svg>

      <div className="pointer-events-none absolute bottom-2 left-3 rounded bg-background/80 px-2 py-1 text-xs text-muted-foreground">
        {hint(tool, marks, true)}
      </div>
      {/* Its presses are its own: they start no stroke on the canvas under it. */}
      <div role="group" aria-label={t('Zoom')} onPointerDown={(event) => event.stopPropagation()} className="absolute bottom-2 right-3 flex h-7 items-center gap-0.5 rounded-md border bg-popover px-0.5 text-xs shadow-elevation-2">
        <button type="button" aria-label={t('Smaller')} className={ZOOM} onClick={() => zoomAt(1 / 1.25, frame.width / 2, frame.height / 2)}>
          −
        </button>
        <button
          type="button"
          title={zoom ? t('Back to the whole picture') : t('The picture fits the canvas')}
          className={cn(ZOOM, 'gap-1.5 tabular-nums')}
          onClick={() => setZoom(null)}
        >
          <span className="text-muted-foreground">{t('{0} × {1}', session.width, session.height)}</span>
          <span aria-hidden className="text-faint">·</span>
          <span>{Math.round(view.scale * 100)}%</span>
        </button>
        <button type="button" aria-label={t('Larger')} className={ZOOM} onClick={() => zoomAt(1.25, frame.width / 2, frame.height / 2)}>
          +
        </button>
      </div>
    </div>
  )
}

function Handle({ at, r, onDown }: { at: Point; r: number; onDown: (event: React.PointerEvent) => void }) {
  return (
    <circle
      cx={at[0]}
      cy={at[1]}
      r={r}
      fill="hsl(var(--background))"
      stroke="hsl(var(--primary))"
      strokeWidth={r / 3}
      style={{ cursor: 'move' }}
      onPointerDown={onDown}
    />
  )
}

function Arrow({ line, color, thin }: { line: Line; color: string; thin: number }) {
  const [a, b] = line
  const angle = Math.atan2(b[1] - a[1], b[0] - a[0])
  const size = thin * 7
  const left: Point = [b[0] - size * Math.cos(angle - 0.45), b[1] - size * Math.sin(angle - 0.45)]
  const right: Point = [b[0] - size * Math.cos(angle + 0.45), b[1] - size * Math.sin(angle + 0.45)]
  return (
    <g stroke={color} strokeWidth={thin * 1.8} fill="none" strokeLinecap="round">
      <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />
      <polyline points={`${left.join(',')} ${b.join(',')} ${right.join(',')}`} />
    </g>
  )
}
