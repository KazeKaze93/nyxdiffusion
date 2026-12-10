import { useRef, type MouseEvent, type PointerEvent } from 'react'

import { CHANNEL_STROKES as STROKES } from './Slider'
import { curveOf, withStep, type Channel, type Point, type Stack } from './stack'
import { useAdjust } from './store'
import { t } from '@/lib/i18n'

/* The tone curve of one channel (handoff 18 §4.4): a click adds a point (16 at most), a drag
 * moves it, a double-click removes it (never the two ends). Drawn as the core works it out: a
 * monotone cubic through the points (scipy's PCHIP). */

const WIDTH = 312
const HEIGHT = 150
const MAX_POINTS = 16
const NEAR = 8 // px: a pointer this close to a point takes it

export function withCurve(stack: Stack, channel: Channel, points: Point[]): Stack {
  const channels = { ...((stack.steps.find((step) => step.op === 'curve')?.channels as Record<string, Point[]> | undefined) ?? {}), [channel]: points }
  return withStep(stack, 'curve', { channels })
}

/** The slopes of a PCHIP through the points, as scipy works them out. */
function slopes(xs: number[], ys: number[]) {
  const count = xs.length
  const h = xs.slice(1).map((x, index) => x - xs[index])
  const delta = h.map((width, index) => (ys[index + 1] - ys[index]) / width)
  if (count === 2) return [delta[0], delta[0]]
  const d = new Array<number>(count).fill(0)
  for (let k = 1; k < count - 1; k += 1) {
    if (delta[k - 1] * delta[k] <= 0) continue
    const w1 = 2 * h[k] + h[k - 1]
    const w2 = h[k] + 2 * h[k - 1]
    d[k] = (w1 + w2) / (w1 / delta[k - 1] + w2 / delta[k])
  }
  const end = (h0: number, h1: number, m0: number, m1: number) => {
    let slope = ((2 * h0 + h1) * m0 - h0 * m1) / (h0 + h1)
    if (Math.sign(slope) !== Math.sign(m0)) slope = 0
    else if (Math.sign(m0) !== Math.sign(m1) && Math.abs(slope) > Math.abs(3 * m0)) slope = 3 * m0
    return slope
  }
  d[0] = end(h[0], h[1], delta[0], delta[1])
  d[count - 1] = end(h[count - 2], h[count - 3], delta[count - 2], delta[count - 3])
  return d
}

/** The curve as an SVG path over the box. */
function drawn(points: Point[]) {
  const xs = points.map((point) => point[0])
  const ys = points.map((point) => point[1])
  const d = slopes(xs, ys)
  const at = (x: number) => {
    if (x <= xs[0]) return ys[0]
    if (x >= xs[xs.length - 1]) return ys[ys.length - 1]
    let k = 0
    while (x > xs[k + 1]) k += 1
    const width = xs[k + 1] - xs[k]
    const t = (x - xs[k]) / width
    const t2 = t * t
    const t3 = t2 * t
    return (2 * t3 - 3 * t2 + 1) * ys[k] + (t3 - 2 * t2 + t) * width * d[k] + (-2 * t3 + 3 * t2) * ys[k + 1] + (t3 - t2) * width * d[k + 1]
  }
  const parts: string[] = []
  for (let px = 0; px <= WIDTH; px += 2) {
    const y = Math.min(255, Math.max(0, at((px / WIDTH) * 255)))
    parts.push(`${px === 0 ? 'M' : 'L'}${px} ${(HEIGHT - (y / 255) * HEIGHT).toFixed(1)}`)
  }
  return parts.join('')
}


export function Curve() {
  const channel = useAdjust((state) => state.channel)
  const points = useAdjust((state) => curveOf(state.stack, state.channel))
  const box = useRef<SVGSVGElement | null>(null)
  const held = useRef<number | null>(null)

  const where = (event: PointerEvent): Point => {
    const rect = box.current!.getBoundingClientRect()
    const x = Math.min(255, Math.max(0, ((event.clientX - rect.left) / rect.width) * 255))
    const y = Math.min(255, Math.max(0, (1 - (event.clientY - rect.top) / rect.height) * 255))
    return [Math.round(x * 100) / 100, Math.round(y * 100) / 100]
  }
  const nearest = (event: PointerEvent) => {
    const rect = box.current!.getBoundingClientRect()
    let found = -1
    let best = NEAR
    points.forEach(([x, y], index) => {
      const dx = (x / 255) * rect.width - (event.clientX - rect.left)
      const dy = (1 - y / 255) * rect.height - (event.clientY - rect.top)
      const distance = Math.hypot(dx, dy)
      if (distance <= best) {
        best = distance
        found = index
      }
    })
    return found
  }

  const down = (event: PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 || event.detail > 1) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const state = useAdjust.getState()
    let index = nearest(event)
    state.begin()
    if (index < 0) {
      if (points.length >= MAX_POINTS) return
      const [x, y] = where(event)
      if (points.some((point) => Math.abs(point[0] - x) < 1)) return
      const next = [...points, [x, y] as Point].sort((a, b) => a[0] - b[0])
      index = next.findIndex((point) => point[0] === x)
      state.live(withCurve(state.stack, channel, next))
    }
    held.current = index
  }
  const move = (event: PointerEvent<SVGSVGElement>) => {
    const index = held.current
    if (index === null) return
    const state = useAdjust.getState()
    const now = curveOf(state.stack, channel)
    const [x, y] = where(event)
    const low = index === 0 ? 0 : now[index - 1][0] + 1
    const high = index === now.length - 1 ? 255 : now[index + 1][0] - 1
    const next = now.map((point, at) => (at === index ? ([Math.min(high, Math.max(low, x)), y] as Point) : point))
    state.live(withCurve(state.stack, channel, next))
  }
  const up = () => {
    if (held.current === null) {
      useAdjust.getState().end()
      return
    }
    held.current = null
    useAdjust.getState().end()
  }
  const doubled = (event: MouseEvent<SVGSVGElement>) => {
    const index = nearest(event as unknown as PointerEvent)
    if (index <= 0 || index >= points.length - 1) return
    const state = useAdjust.getState()
    state.apply(withCurve(state.stack, channel, points.filter((_, at) => at !== index)))
  }

  return (
    <div className="flex flex-col gap-1">
      <svg
        ref={box}
        width={WIDTH}
        height={HEIGHT}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="block max-w-full cursor-crosshair touch-none rounded bg-background"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onDoubleClick={doubled}
        aria-label={t('Tone curve')}
      >
        <g stroke="hsl(var(--border))" strokeWidth="1">
          {[1, 2, 3].map((quarter) => (
            <path key={quarter} d={`M${(WIDTH * quarter) / 4} 0V${HEIGHT}M0 ${(HEIGHT * quarter) / 4}H${WIDTH}`} />
          ))}
        </g>
        <path d={`M0 ${HEIGHT}L${WIDTH} 0`} stroke="hsl(var(--muted-foreground))" strokeOpacity=".6" strokeDasharray="4 4" fill="none" />
        <path d={drawn(points)} stroke={STROKES[channel]} strokeWidth="1.75" fill="none" />
        {points.map(([x, y], index) => (
          <circle key={index} cx={(x / 255) * WIDTH} cy={HEIGHT - (y / 255) * HEIGHT} r="4" fill="hsl(var(--card))" stroke={STROKES[channel]} strokeWidth="1.5" />
        ))}
      </svg>
      <p className="text-[11px] text-muted-foreground">{t('Click to add a point, drag it, double-click to remove')}</p>
    </div>
  )
}
