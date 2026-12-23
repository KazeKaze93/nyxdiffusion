import { useEffect, useRef, useState } from 'react'

/** A stroke painted on the picture, as the server takes it (strokes.rs): its points in shares of
 * the picture's width and height, its brush's radius in shares of the long side. */
export interface PaintedLine {
  points: [number, number][]
  size: number
}
/** The most strokes and points the server takes (strokes.rs MOST_STROKES, MOST_POINTS). */
export const MOST_STROKES = 200
export const MOST_POINTS = 8000

type Size = { width: number; height: number }
const share = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 10000) / 10000

function Line({ line, size, paint, opacity }: { line: PaintedLine; size: Size; paint: string; opacity: number }) {
  const width = 2 * line.size * Math.max(size.width, size.height)
  const points = line.points.map(([x, y]) => [x * size.width, y * size.height])
  return points.length === 1 ? (
    <circle cx={points[0][0]} cy={points[0][1]} r={width / 2} fill={paint} fillOpacity={opacity} />
  ) : (
    <polyline points={points.map((point) => point.join(',')).join(' ')} fill="none" stroke={paint} strokeOpacity={opacity} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />
  )
}

/** Which of the strokes lies under a point of the picture, the last painted first; -1: none. */
export function strokeAt(lines: PaintedLine[], [x, y]: [number, number], size: Size, reach = 0): number {
  const long = Math.max(size.width, size.height)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const { points, size: radius } = lines[index]
    for (let at = 0; at < points.length; at += 1) {
      const [ax, ay] = points[Math.max(0, at - 1)].map((value, axis) => value * (axis ? size.height : size.width))
      const [bx, by] = points[at].map((value, axis) => value * (axis ? size.height : size.width))
      const [dx, dy, px, py] = [bx - ax, by - ay, x * size.width, y * size.height]
      const along = dx || dy ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))) : 0
      if (Math.hypot(ax + along * dx - px, ay + along * dy - py) <= (radius + reach) * long) return index
    }
  }
  return -1
}

/** The layer over a picture that strokes are painted on: the strokes there are, the one being
 * painted and the brush at the pointer. It goes over the picture inside its box (Compared). */
export function StrokeLayer({ size, lines, paint, brush, erase = false, full = false, label, onStroke, onErase }: {
  size: Size
  /** The strokes to show, each in its colour. */
  lines: { line: PaintedLine; paint: string }[]
  /** The colour of the stroke being painted. */
  paint: string
  /** The brush's radius in shares of the long side. */
  brush: number
  /** The pointer takes strokes away instead of painting. */
  erase?: boolean
  /** No more strokes may be painted. */
  full?: boolean
  label: string
  onStroke: (line: PaintedLine) => void
  onErase?: (index: number) => void
}) {
  const layer = useRef<SVGSVGElement>(null)
  const [drawing, setDrawing] = useState<PaintedLine | null>(null)
  const [pointer, setPointer] = useState<[number, number] | null>(null)
  // The strokes at the moment of a press: an eraser dragged takes away what it meets.
  const held = useRef(false)
  useEffect(() => setDrawing(null), [erase])
  const long = Math.max(size.width, size.height)
  const at = (event: React.PointerEvent): [number, number] => {
    const box = layer.current!.getBoundingClientRect()
    return [share((event.clientX - box.left) / box.width), share((event.clientY - box.top) / box.height)]
  }
  const take = (point: [number, number]) => {
    const found = strokeAt(lines.map((one) => one.line), point, size, 0.004)
    if (found >= 0) onErase?.(found)
  }
  const down = (event: React.PointerEvent) => {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    held.current = true
    if (erase) take(at(event))
    else if (!full) setDrawing({ points: [at(event)], size: brush })
  }
  const move = (event: React.PointerEvent) => {
    const next = at(event)
    setPointer(next)
    if (!held.current) return
    if (erase) take(next)
    else if (drawing) {
      const [x, y] = drawing.points[drawing.points.length - 1]
      // A point every so often: the server takes 8000 in all.
      if (Math.hypot((next[0] - x) * size.width, (next[1] - y) * size.height) < Math.max(0.003, brush * 0.25) * long) return
      setDrawing({ ...drawing, points: [...drawing.points, next] })
    }
  }
  const up = () => {
    held.current = false
    if (drawing) onStroke(drawing)
    setDrawing(null)
  }
  return (
    <svg
      ref={layer}
      role="application"
      aria-label={label}
      viewBox={`0 0 ${size.width} ${size.height}`}
      className="absolute inset-0 h-full w-full"
      style={{ cursor: 'none', touchAction: 'none' }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onPointerLeave={() => setPointer(null)}
    >
      <g pointerEvents="none">
        {lines.map((one, index) => <g key={index} data-stroke><Line line={one.line} size={size} paint={one.paint} opacity={0.9} /></g>)}
        {drawing && <Line line={drawing} size={size} paint={paint} opacity={0.6} />}
        {pointer && (
          <>
            <circle cx={pointer[0] * size.width} cy={pointer[1] * size.height} r={erase ? long * 0.004 : brush * long} fill={erase ? 'none' : paint} fillOpacity={0.25} stroke="black" strokeWidth={3} vectorEffect="non-scaling-stroke" />
            <circle cx={pointer[0] * size.width} cy={pointer[1] * size.height} r={erase ? long * 0.004 : brush * long} fill="none" stroke="white" strokeWidth={1.5} strokeDasharray={erase ? '5 4' : undefined} vectorEffect="non-scaling-stroke" />
          </>
        )}
      </g>
    </svg>
  )
}
