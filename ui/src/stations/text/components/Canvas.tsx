import { useEffect, useRef, useState } from 'react'
import { CanvasFrame, Compared } from '@/components/CanvasFrame'
import { useCanvasView } from '@/lib/canvasView'
import { useCompare } from '@/lib/compare'
import { ImageUp, LoaderCircle } from 'lucide-react'

import { api } from '@/stations/text/api'
import { useStore } from '@/stations/text/store'
import type { Item, Point, Shape, Stroke } from '@/stations/text/types'
import { Tooltip } from '@/components/ui/controls'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'

const DRAG = 4 // pixels the pointer may move and still make a click
const HANDLE = 6 // radius of a handle, in screen pixels

interface View {
  scale: number
  x: number
  y: number
}

/** The place for the new text as the handles set it. */
interface Draft {
  corners: Point[]
  bend: number
}

type Grip = 0 | 1 | 2 | 3 | 'bend' | 'move'

type Gesture =
  | { kind: 'pan'; x: number; y: number; view: View; moved: boolean; button: number }
  | { kind: 'handle'; key: string; grip: Grip; start: Point; draft: Draft }
  | { kind: 'brush'; key: string; points: Point[] }
  | { kind: 'path'; key: string; points: Point[] }
  | { kind: 'warp'; key: string; row: number; col: number; start: Point; moves: Point[][] }

const WARP_ROWS = 3
const WARP_COLS = 4

function noMoves(): Point[][] {
  return Array.from({ length: WARP_ROWS }, () => Array.from({ length: WARP_COLS }, () => [0, 0] as Point))
}

/** The hand warp of a line: where its grid points stand now, and the lines between them. */
function WarpGrid({
  grid,
  moves,
  scale,
  onGrab,
}: {
  grid: Point[][]
  moves: Point[][]
  scale: number
  onGrab: (row: number, col: number, event: React.PointerEvent) => void
}) {
  const at = grid.map((row, r) => row.map(([x, y], c) => [x + moves[r][c][0], y + moves[r][c][1]] as Point))
  const stroke = 1.2 / scale
  const radius = HANDLE / scale
  const columns = at[0].map((_, c) => at.map((row) => row[c]))
  return (
    <g>
      {[...at, ...columns].map((line, i) => (
        <polyline key={i} points={points(line)} fill="none" stroke="white" strokeWidth={stroke} opacity={0.8} />
      ))}
      {at.map((row, r) =>
        row.map(([x, y], c) => (
          <circle
            key={`${r}-${c}`}
            cx={x}
            cy={y}
            r={radius}
            fill="hsl(var(--chosen))"
            stroke="white"
            strokeWidth={stroke * 1.5}
            className="cursor-move"
            onPointerDown={(event) => onGrab(r, c, event)}
          >
            <title>{t('Drag to bend the letters here')}</title>
          </circle>
        )),
      )}
    </g>
  )
}

const VIEW = 'flex h-7 shrink-0 items-center rounded-md px-2 text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:text-disabled-foreground'

function points(outline: Point[]) {
  return outline.map(([x, y]) => `${x},${y}`).join(' ')
}

function inside([x, y]: Point, polygon: Point[]) {
  let hit = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i]
    const [xj, yj] = polygon[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit
  }
  return hit
}

function center(shape: Shape): Point {
  const sum = shape.quad.reduce((acc, [x, y]) => [acc[0] + x, acc[1] + y], [0, 0])
  return [sum[0] / shape.quad.length, sum[1] / shape.quad.length]
}

/** A found line that a selection already covers (picked as it is, or grown out of it). */
function covered(shape: Shape, chosen: Shape[]) {
  const middle = center(shape)
  return chosen.some((other) => inside(middle, other.outline))
}

/** The unit vector across the line, pointing from its top to its bottom. */
function downOf(corners: Point[]): Point {
  const ax = corners[1][0] - corners[0][0]
  const ay = corners[1][1] - corners[0][1]
  const length = Math.hypot(ax, ay) || 1
  return [-ay / length, ax / length]
}

/** The outline the server will draw for these handles: straight edges lifted in the middle by the bend. */
function outlineOf({ corners, bend }: Draft, steps = 24): Point[] {
  const [c0, c1, c2, c3] = corners
  const down = downOf(corners)
  const edge = (from: Point, to: Point, t: number): Point => {
    const lift = 4 * bend * t * (1 - t)
    return [from[0] + (to[0] - from[0]) * t - down[0] * lift, from[1] + (to[1] - from[1]) * t - down[1] * lift]
  }
  const upper: Point[] = []
  const lower: Point[] = []
  for (let i = 0; i <= steps; i++) {
    upper.push(edge(c0, c1, i / steps))
    lower.push(edge(c3, c2, i / steps))
  }
  return [...upper, ...lower.reverse()]
}

function bendGrip({ corners, bend }: Draft): Point {
  const down = downOf(corners)
  return [(corners[0][0] + corners[1][0]) / 2 - down[0] * bend, (corners[0][1] + corners[1][1]) / 2 - down[1] * bend]
}

function middleOf(corners: Point[]): Point {
  return [corners.reduce((sum, c) => sum + c[0], 0) / 4, corners.reduce((sum, c) => sum + c[1], 0) / 4]
}

function moved(draft: Draft, grip: Grip, start: Point, now: Point): Draft {
  const dx = now[0] - start[0]
  const dy = now[1] - start[1]
  if (grip === 'move') return { ...draft, corners: draft.corners.map(([x, y]) => [x + dx, y + dy] as Point) }
  if (grip === 'bend') {
    const down = downOf(draft.corners)
    const [c0, c1] = draft.corners
    const middle: Point = [(c0[0] + c1[0]) / 2, (c0[1] + c1[1]) / 2]
    return { ...draft, bend: -((now[0] - middle[0]) * down[0] + (now[1] - middle[1]) * down[1]) }
  }
  return { ...draft, corners: draft.corners.map((corner, i) => (i === grip ? now : corner)) }
}

/** The handles of the active line: four corners, the bend, and the middle to move it all. */
function Handles({
  draft,
  scale,
  onGrab,
}: {
  draft: Draft
  scale: number
  onGrab: (grip: Grip, event: React.PointerEvent) => void
}) {
  const radius = HANDLE / scale
  const stroke = 1.5 / scale
  const bend = bendGrip(draft)
  const middle = middleOf(draft.corners)
  const [c0, c1] = draft.corners
  const top: Point = [(c0[0] + c1[0]) / 2, (c0[1] + c1[1]) / 2]
  const grab = (grip: Grip) => (event: React.PointerEvent) => onGrab(grip, event)
  return (
    <g>
      <line x1={top[0]} y1={top[1]} x2={bend[0]} y2={bend[1]} stroke="white" strokeWidth={stroke} strokeDasharray={`${3 / scale}`} />
      {draft.corners.map(([x, y], i) => (
        <rect
          key={i}
          x={x - radius}
          y={y - radius}
          width={radius * 2}
          height={radius * 2}
          rx={radius * 0.3}
          fill="white"
          stroke="hsl(var(--chosen))"
          strokeWidth={stroke * 1.5}
          className="cursor-move"
          onPointerDown={grab(i as Grip)}
        >
          <title>{t('Drag the corner')}</title>
        </rect>
      ))}
      <circle
        cx={bend[0]}
        cy={bend[1]}
        r={radius}
        fill="hsl(var(--chosen))"
        stroke="white"
        strokeWidth={stroke * 1.5}
        className="cursor-ns-resize"
        onPointerDown={grab('bend')}
      >
        <title>{t('Drag to bend the line')}</title>
      </circle>
      <circle
        cx={middle[0]}
        cy={middle[1]}
        r={radius * 1.1}
        fill="rgba(0,0,0,0.45)"
        stroke="white"
        strokeWidth={stroke * 1.5}
        className="cursor-grab"
        onPointerDown={grab('move')}
      >
        <title>{t('Drag to move the text')}</title>
      </circle>
    </g>
  )
}

function StrokeLine({ stroke, opacity = 0.45 }: { stroke: Stroke; opacity?: number }) {
  const [first] = stroke.points
  if (stroke.points.length === 1)
    return <circle cx={first[0]} cy={first[1]} r={stroke.radius} fill="hsl(var(--destructive))" opacity={opacity} />
  return (
    <polyline
      points={points(stroke.points)}
      fill="none"
      stroke="hsl(var(--destructive))"
      strokeWidth={stroke.radius * 2}
      strokeLinecap="round"
      strokeLinejoin="round"
      opacity={opacity}
    />
  )
}

const CLOSEUP_W = 176
const CLOSEUP_H = 72

/** The box around all the selected text, with a margin: what a variant's thumbnail shows. */
function textArea(outlines: Point[][]): [number, number, number, number] | null {
  const all = outlines.flat()
  if (!all.length) return null
  const xs = all.map((p) => p[0])
  const ys = all.map((p) => p[1])
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  const pad = Math.max(8, 0.15 * Math.max(x1 - x0, y1 - y0))
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad]
}

/** A variant shown close up on its text, so the letters can be told apart. */
function Closeup({
  src,
  alt,
  width,
  height,
  area,
}: {
  src: string
  alt: string
  width: number
  height: number
  area: [number, number, number, number] | null
}) {
  const [x0, y0, x1, y1] = area ?? [0, 0, width, height]
  const scale = Math.min(CLOSEUP_W / (x1 - x0), CLOSEUP_H / (y1 - y0))
  const left = CLOSEUP_W / 2 - ((x0 + x1) / 2) * scale
  const top = CLOSEUP_H / 2 - ((y0 + y1) / 2) * scale
  return (
    <div className="relative overflow-hidden bg-black" style={{ width: CLOSEUP_W, height: CLOSEUP_H }}>
      <img
        src={src}
        alt={alt}
        draggable={false}
        className="absolute max-w-none"
        style={{ left, top, width: width * scale, height: height * scale }}
      />
    </div>
  )
}

/** The image to click on, with what was found and what is selected drawn over it. */
export function Canvas({ onOpenFile }: { onOpenFile: () => void }) {
  const session = useStore((state) => state.session)
  const items = useStore((state) => state.items)
  const active = useStore((state) => state.active)
  const mode = useStore((state) => state.mode)
  const brush = useStore((state) => state.brush)
  const showFound = useStore((state) => state.showFound)
  const dismissed = useStore((state) => state.dismissed)
  const view = useStore((state) => state.view)
  const setView = useStore((state) => state.setView)
  const resultVersion = useStore((state) => state.resultVersion)
  const variants = useStore((state) => state.variants)
  const choose = useStore((state) => state.choose)
  const loading = useStore((state) => state.loading)
  const picking = useStore((state) => state.picking)
  const blending = useStore((state) => state.blending)
  const pick = useStore((state) => state.pick)
  const setActive = useStore((state) => state.setActive)
  const setShape = useStore((state) => state.setShape)
  const addStroke = useStore((state) => state.addStroke)
  const setPath = useStore((state) => state.setPath)
  const setWarp = useStore((state) => state.setWarp)
  const setStatus = useStore((state) => state.setStatus)

  const box = useRef<HTMLDivElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const [draft, setDraft] = useState<{ key: string; draft: Draft } | null>(null)
  const [painting, setPainting] = useState<Stroke | null>(null)
  const [drawing, setDrawing] = useState<Point[] | null>(null)
  const [warping, setWarping] = useState<{ key: string; moves: Point[][] } | null>(null)
  const [pointer, setPointer] = useState<Point | null>(null)
  const [hover, setHover] = useState<number | null>(null)

  const compare = useCompare(resultVersion !== null, {
    base: {
      label: t('Lines'),
      hint: t('The image as it is, with the outlines to click (O)'),
      on: view === 'image',
      choose: () => setView('image'),
      leave: () => setView('result'),
    },
  })
  // While the two are compared nothing is picked or bent: the outlines are away, and a press moves the picture.
  const comparing = compare.mode !== 'result' || compare.held
  // The variants of the model are judged clean; everything else is worked on, with its outlines.
  const [marked, setMarked] = useState(true)
  useEffect(() => setMarked(variants === null), [variants === null])
  const canvas = useCanvasView(session, { pad: 24, columns: compare.columns, grab: comparing })
  const current: View = { scale: canvas.scale || 1, x: canvas.x, y: canvas.y }

  const imagePoint = (event: React.PointerEvent | React.WheelEvent): Point => {
    const rect = box.current!.getBoundingClientRect()
    return [(event.clientX - rect.left - current.x) / current.scale, (event.clientY - rect.top - current.y) / current.scale]
  }

  const activeItem: Item | undefined = items.find((item) => item.key === active)

  const grabHandle = (grip: Grip, event: React.PointerEvent) => {
    if (!activeItem || event.button !== 0) return
    event.stopPropagation()
    box.current?.setPointerCapture(event.pointerId)
    const start: Draft = { corners: activeItem.shape.corners, bend: activeItem.shape.bend }
    gesture.current = { kind: 'handle', key: activeItem.key, grip, start: imagePoint(event), draft: start }
    setDraft({ key: activeItem.key, draft: start })
  }

  const grabWarp = (row: number, col: number, event: React.PointerEvent) => {
    if (!activeItem || event.button !== 0) return
    event.stopPropagation()
    box.current?.setPointerCapture(event.pointerId)
    const moves = activeItem.recipe.warp ?? noMoves()
    gesture.current = { kind: 'warp', key: activeItem.key, row, col, start: imagePoint(event), moves }
    setWarping({ key: activeItem.key, moves })
  }

  const warpedBy = (now: Extract<Gesture, { kind: 'warp' }>, point: Point): Point[][] =>
    now.moves.map((row, r) =>
      row.map((move, c) =>
        r === now.row && c === now.col ? ([move[0] + point[0] - now.start[0], move[1] + point[1] - now.start[1]] as Point) : move,
      ),
    )

  const onPointerDown = (event: React.PointerEvent) => {
    if (!session) return
    box.current?.setPointerCapture(event.pointerId)
    if (mode === 'path' && event.button === 0) {
      if (!activeItem) {
        setStatus(t('Pick a line first: the path is where its new text goes.'), 'warning')
        return
      }
      const first = imagePoint(event)
      gesture.current = { kind: 'path', key: activeItem.key, points: [first] }
      setDrawing([first])
      return
    }
    if (mode === 'brush' && event.button === 0) {
      if (!activeItem) {
        setStatus(t('Pick a line first: the brush adds to what is erased with it.'), 'warning')
        return
      }
      const first = imagePoint(event)
      gesture.current = { kind: 'brush', key: activeItem.key, points: [first] }
      setPainting({ points: [first], radius: brush / current.scale })
      return
    }
    if (event.button !== 0 && event.button !== 1) return
    gesture.current = { kind: 'pan', x: event.clientX, y: event.clientY, view: current, moved: event.button === 1, button: event.button }
  }

  const onPointerMove = (event: React.PointerEvent) => {
    if (session) setPointer(imagePoint(event))
    const now = gesture.current
    if (!now) return
    if (now.kind === 'handle') {
      setDraft({ key: now.key, draft: moved(now.draft, now.grip, now.start, imagePoint(event)) })
      return
    }
    if (now.kind === 'brush') {
      const point = imagePoint(event)
      const last = now.points[now.points.length - 1]
      if (Math.hypot(point[0] - last[0], point[1] - last[1]) * current.scale < 2) return
      now.points.push(point)
      setPainting({ points: [...now.points], radius: brush / current.scale })
      return
    }
    if (now.kind === 'path') {
      const point = imagePoint(event)
      const last = now.points[now.points.length - 1]
      if (Math.hypot(point[0] - last[0], point[1] - last[1]) * current.scale < 4) return
      now.points.push(point)
      setDrawing([...now.points])
      return
    }
    if (now.kind === 'warp') {
      setWarping({ key: now.key, moves: warpedBy(now, imagePoint(event)) })
      return
    }
    const dx = event.clientX - now.x
    const dy = event.clientY - now.y
    if (!now.moved && Math.hypot(dx, dy) < DRAG) return
    now.moved = true
    canvas.place(now.view.x + dx, now.view.y + dy)
  }

  const onPointerUp = (event: React.PointerEvent) => {
    const done = gesture.current
    gesture.current = null
    if (!done || !session) return
    if (done.kind === 'handle') {
      const final = moved(done.draft, done.grip, done.start, imagePoint(event))
      const unchanged = final.bend === done.draft.bend && final.corners.every((c, i) => c === done.draft.corners[i])
      if (unchanged) {
        setDraft(null)
        return
      }
      void setShape(done.key, final.corners, final.bend).finally(() => setDraft(null))
      return
    }
    if (done.kind === 'brush') {
      const stroke: Stroke = {
        points: done.points.map(([x, y]) => [Math.round(x), Math.round(y)] as Point),
        radius: Math.round((brush / current.scale) * 10) / 10,
      }
      void addStroke(done.key, stroke).finally(() => setPainting(null))
      return
    }
    if (done.kind === 'path') {
      if (done.points.length < 2) {
        setDrawing(null)
        setStatus(t('Drag along where the new text should go, from where it starts to where it ends.'), 'info')
        return
      }
      void setPath(done.key, done.points).finally(() => setDrawing(null))
      return
    }
    if (done.kind === 'warp') {
      const moves = warpedBy(done, imagePoint(event))
      void setWarp(done.key, moves).finally(() => setWarping(null))
      return
    }
    if (done.moved || done.button !== 0) return
    const [x, y] = imagePoint(event)
    if (x < 0 || y < 0 || x >= session.width || y >= session.height) return
    // A click inside a selected line makes it the active one; elsewhere it picks text.
    if (mode !== 'extend') {
      const hit = items.find((item) => inside([x, y], item.shape.outline))
      if (hit) {
        setActive(hit.key)
        return
      }
    }
    void pick(Math.round(x), Math.round(y))
  }

  if (!session) {
    return (
      <div ref={box} className="flex flex-1 items-center justify-center bg-canvas p-8">
        {loading ? (
          <LoaderCircle className="size-8 animate-spin text-muted-foreground" />
        ) : (
          <button
            type="button"
            onClick={onOpenFile}
            className="flex max-w-md flex-col items-center gap-3 rounded-xl border-2 border-dashed border-input px-12 py-10 text-center text-muted-foreground transition-colors hover:border-chosen hover:text-foreground"
          >
            <ImageUp className="size-10" />
            <span className="text-base font-medium text-foreground">{t('Drop an image here')}</span>
            <span>{t('or paste it, or click to open a file.')}</span>
          </button>
        )}
      </div>
    )
  }

  const showResult = view === 'result' && resultVersion !== null
  const imageUrl = api.imageUrl(session.session, 'image', session.version)
  const resultUrl = showResult ? api.imageUrl(session.session, 'result', resultVersion) : null
  const stroke = 2 / current.scale
  const label = 14 / current.scale
  const brushing = mode === 'brush'
  const drawingPath = mode === 'path'
  const bending = mode === 'warp'
  const warpMoves = activeItem
    ? warping && warping.key === activeItem.key
      ? warping.moves
      : (activeItem.recipe.warp ?? noMoves())
    : null

  return (
    <CanvasFrame
      view={canvas}
      size={session}
      compare={compare}
      views={
        <>
        <button
          type="button"
          aria-pressed={showFound}
          disabled={comparing || !marked}
          title={t('Outline the areas the search takes for text')}
          onClick={() => useStore.getState().setShowFound(!showFound)}
          className={cn(VIEW, showFound && marked ? 'bg-chosen-soft' : 'text-muted-foreground')}
        >
          {t('Found areas')}
        </button>
        <button
          type="button"
          aria-pressed={marked}
          disabled={comparing}
          title={t('Show the outlines of the lines over the picture')}
          onClick={() => setMarked(!marked)}
          className={cn(VIEW, marked ? 'bg-chosen-soft' : 'text-muted-foreground')}
        >
          {t('Outlines')}
        </button>
        </>
      }
    >
      <div
        ref={box}
        className={cn(
          'absolute inset-0 flex touch-none items-center justify-center overflow-hidden',
          comparing ? 'cursor-grab' : picking ? 'cursor-progress' : brushing ? 'cursor-none' : drawingPath ? 'cursor-cell' : 'cursor-crosshair',
        )}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => setPointer(null)}
        onAuxClick={(event) => event.preventDefault()}
      >
        <Compared view={canvas} compare={compare} before={imageUrl} after={resultUrl}>
          {marked && !comparing && (
          <svg
            className="absolute inset-0 size-full overflow-visible"
            viewBox={`0 0 ${session.width} ${session.height}`}
            onPointerLeave={() => setHover(null)}
          >
            {showFound &&
              !showResult &&
              session.found.map((shape, index) =>
                dismissed.includes(index) || session.held?.includes(index) || covered(
                  shape,
                  items.map((item) => item.shape),
                ) ? null : (
                  <polygon
                    key={index}
                    points={points(shape.outline)}
                    fill={hover === index ? 'hsl(var(--found) / 0.18)' : 'transparent'}
                    stroke="hsl(var(--found))"
                    strokeWidth={stroke}
                    strokeDasharray={`${6 / current.scale} ${4 / current.scale}`}
                    onPointerEnter={() => setHover(index)}
                  />
                ),
              )}
            {/* The area pointed at can be put aside: hair or an eye taken for text. */}
            {showFound && !showResult && !brushing && !drawingPath && hover !== null && session.found[hover] && !dismissed.includes(hover) && !session.held?.includes(hover) &&
              !covered(session.found[hover], items.map((item) => item.shape)) && (
                <g
                  role="button"
                  aria-label={t('Not text: exclude this area')}
                  className="cursor-pointer"
                  transform={`translate(${Math.max(...session.found[hover].outline.map(([x]) => x))} ${Math.min(...session.found[hover].outline.map(([, y]) => y))}) scale(${1 / current.scale})`}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={() => {
                    useStore.getState().dismiss(hover)
                    setHover(null)
                  }}
                >
                  <title>{t('Not text: exclude this area')}</title>
                  <circle r={10} fill="hsl(var(--background))" stroke="hsl(var(--found))" strokeWidth={1.5} />
                  <path d="M-3.5 -3.5L3.5 3.5M3.5 -3.5L-3.5 3.5" stroke="hsl(var(--foreground))" strokeWidth={1.8} strokeLinecap="round" />
                </g>
              )}
            {items.map((item, index) => {
              const isActive = item.key === active
              const outline = draft && draft.key === item.key ? outlineOf(draft.draft) : item.shape.outline
              const [lx, ly] = item.shape.corners[0] ?? item.shape.quad[0]
              return (
                <g key={item.key} opacity={showResult && !isActive ? 0.35 : 1}>
                  {(isActive || !showResult) &&
                    (item.recipe.paint ?? []).map((line, i) => <StrokeLine key={i} stroke={line} opacity={0.3} />)}
                  <polygon
                    points={points(outline)}
                    fill={isActive && !showResult ? 'hsl(var(--chosen) / 0.08)' : 'transparent'}
                    stroke={item.erase ? 'hsl(var(--destructive))' : 'hsl(var(--chosen))'}
                    strokeWidth={stroke * (isActive ? 1.4 : 1)}
                  />
                  <polygon
                    className="tf-march"
                    points={points(outline)}
                    fill="transparent"
                    stroke="rgba(0,0,0,0.6)"
                    strokeWidth={stroke}
                    strokeDasharray={`${8 / current.scale} ${16 / current.scale}`}
                  />
                  <g transform={`translate(${lx} ${ly - label * 0.6})`}>
                    <circle r={label * 0.75} fill={item.erase ? 'hsl(var(--destructive))' : 'hsl(var(--chosen))'} />
                    <text textAnchor="middle" dominantBaseline="central" fontSize={label} fontWeight={700} fill="#06281a">
                      {index + 1}
                    </text>
                  </g>
                </g>
              )
            })}
            {painting && <StrokeLine stroke={painting} opacity={0.55} />}
            {activeItem?.recipe.path && !drawing && (
              <polyline
                points={points(activeItem.recipe.path)}
                fill="none"
                stroke="hsl(var(--chosen))"
                strokeWidth={stroke}
                strokeDasharray={`${4 / current.scale} ${4 / current.scale}`}
                pointerEvents="none"
              />
            )}
            {drawing && (
              <polyline
                points={points(drawing)}
                fill="none"
                stroke="hsl(var(--chosen))"
                strokeWidth={stroke * 1.5}
                strokeLinecap="round"
                strokeLinejoin="round"
                pointerEvents="none"
              />
            )}
            {activeItem && bending && activeItem.shape.grid && warpMoves && (
              <WarpGrid grid={activeItem.shape.grid} moves={warpMoves} scale={current.scale} onGrab={grabWarp} />
            )}
            {activeItem && !brushing && !drawingPath && !bending && !activeItem.shape.path && (
              <Handles
                draft={draft && draft.key === activeItem.key ? draft.draft : { corners: activeItem.shape.corners, bend: activeItem.shape.bend }}
                scale={current.scale}
                onGrab={grabHandle}
              />
            )}
            {brushing && pointer && (
              <circle
                cx={pointer[0]}
                cy={pointer[1]}
                r={brush / current.scale}
                fill="hsl(var(--destructive) / 0.15)"
                stroke="hsl(var(--destructive))"
                strokeWidth={1.5 / current.scale}
                pointerEvents="none"
              />
            )}
          </svg>
          )}
        </Compared>
        {(loading || blending) && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/25">
            <div className="flex items-center gap-2 rounded-full bg-popover px-4 py-2 text-sm shadow-lg">
              <LoaderCircle className="size-4 animate-spin" />
              {blending ? t('Blending the letters in…') : t('Looking for text…')}
            </div>
          </div>
        )}
      </div>

      {variants && (
        <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-md bg-popover/90 p-1.5 shadow backdrop-blur">
          {Array.from({ length: variants.count }, (_, index) => (
            <Tooltip key={index} content={`Variant ${index + 1}, seed ${variants.seeds[index] ?? '?'}`} side="top">
              <button
                type="button"
                onClick={() => void choose(index)}
                className={cn(
                  'relative overflow-hidden rounded border-2 transition-colors',
                  index === variants.chosen ? 'border-chosen' : 'border-transparent opacity-70 hover:opacity-100',
                )}
              >
                <Closeup
                  src={api.imageUrl(session.session, `variant-${index}`, variants.version)}
                  alt={t('Variant {0}', index + 1)}
                  width={session.width}
                  height={session.height}
                  area={textArea(items.map((item) => item.shape.outline))}
                />
                <span className="absolute top-0.5 left-0.5 rounded bg-overlay/60 px-1 text-2xs font-bold text-on-overlay">
                  {index + 1}
                </span>
              </button>
            </Tooltip>
          ))}
        </div>
      )}

    </CanvasFrame>
  )
}
