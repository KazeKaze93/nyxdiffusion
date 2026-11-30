import { useEffect, useRef, useState, type PointerEvent } from 'react'

import { api } from '@/api'
import { Labeled } from '@/components/Sheet'
import { Button } from '@/components/ui/button'
import { useUnkept } from '@/lib/unkept'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Stroke } from '@/types'

const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/60'

function typing(target: EventTarget | null) {
  const element = target as HTMLElement | null
  return !!element && (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.tagName === 'SELECT')
}

function Range({
  label,
  hint,
  value,
  min,
  max,
  step,
  show,
  onChange,
}: {
  label: string
  hint: string
  value: number
  min: number
  max: number
  step: number
  show: string
  onChange: (value: number) => void
}) {
  return (
    <Labeled label={label} hint={hint}>
      {(id) => (
        <div className="flex items-center gap-2">
          <input
            id={id}
            type="range"
            className="h-4 min-w-0 flex-1 accent-[hsl(var(--primary))]"
            min={min}
            max={max}
            step={step}
            value={value}
            onChange={(event) => onChange(Number(event.target.value))}
          />
          <span className="w-12 text-right text-xs tabular-nums text-muted-foreground">{show}</span>
        </div>
      )}
    </Labeled>
  )
}

/** The Repaint tool of the Fix station: paint over a spot, say what should be there, and the
 * model makes a few variants of the picture with only that spot repainted. The one kept
 * takes the place of the picture in the tray.
 *
 * The picture and the strokes are in one SVG whose units are the picture's pixels, so a
 * stroke is the same on any screen and the server draws the mask from the very same numbers. */
export function RepaintStation() {
  const fixing = useStore((state) => state.fixing)
  const picture = useStore((state) => state.tray.find((entry) => entry.id === state.fixing))
  const limits = useStore((state) => state.options?.repaint)
  const jobs = useStore((state) => state.jobs)
  // The newest version of the picture: what was finished or fixed last, or the draft.
  const source = picture ? picture.final || picture.id : null

  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [strokes, setStrokes] = useState<Stroke[]>([])
  const [brush, setBrush] = useState(0.06) // of the picture's shorter side
  const [prompt, setPrompt] = useState('')
  const [strength, setStrength] = useState(limits?.strength ?? 0.75)
  const [count, setCount] = useState(limits?.count ?? 4)
  const [jobId, setJobId] = useState<string | null>(null)
  const [shown, setShown] = useState<string | null>(null) // a variant on show, or null for the picture
  const [original, setOriginal] = useState(false) // held: the picture instead of the variant
  const drawing = useRef(false)
  const svg = useRef<SVGSVGElement>(null)

  const job = jobs.find((entry) => entry.id === jobId)
  const running = job?.state === 'waiting' || job?.state === 'running'
  const variants = job?.pictures ?? []

  // Another picture sent here: its own size, and nothing left of the last one. What was kept
  // from this one changes the source too, and the next spot is painted on that.
  useEffect(() => {
    setSize(null)
    setStrokes([])
    setShown(null)
    setJobId(null)
    if (!source) return
    const image = new Image()
    image.onload = () => setSize({ width: image.naturalWidth, height: image.naturalHeight })
    image.src = api.imageUrl(source, 'full')
    return () => {
      image.onload = null
    }
  }, [source])

  // The first variant made is put on show.
  useEffect(() => {
    if (variants.length && shown === null) setShown(variants[0])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [variants.length])

  const width = size ? Math.max(2, Math.round(brush * Math.min(size.width, size.height))) : 0
  const ready = !!size && strokes.length > 0 && prompt.trim().length > 0 && !running

  const run = async () => {
    if (!ready) return
    setShown(null)
    setJobId(await useStore.getState().repaint(strokes, prompt, strength, count))
  }

  const keep = async () => {
    if (shown && (await useStore.getState().promote(shown))) {
      // The kept one becomes the picture; the source changes and the effect above starts anew.
      setStrokes([])
    }
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (typing(event.target)) (event.target as HTMLElement).blur()
        else useStore.getState().closeFix()
      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        void run()
      } else if ((event.ctrlKey || event.metaKey) && event.code === 'KeyZ' && !typing(event.target)) {
        event.preventDefault()
        setStrokes((list) => list.slice(0, -1))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // `run` reads the state of this render: the listener is set anew when that changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, strokes, prompt, strength, count])

  /** Where the pointer is, in the pixels of the picture. */
  const at = (event: PointerEvent): [number, number] | null => {
    const matrix = svg.current?.getScreenCTM()
    if (!svg.current || !matrix) return null
    const point = svg.current.createSVGPoint()
    point.x = event.clientX
    point.y = event.clientY
    const inside = point.matrixTransform(matrix.inverse())
    return [Math.round(inside.x * 10) / 10, Math.round(inside.y * 10) / 10]
  }
  const onDown = (event: PointerEvent<SVGSVGElement>) => {
    const point = at(event)
    if (!point || shown || running || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drawing.current = true
    setStrokes((list) => [...list, { points: [point], width }])
  }
  const onMove = (event: PointerEvent) => {
    const point = at(event)
    if (!drawing.current || !point) return
    setStrokes((list) => {
      const last = list[list.length - 1]
      return last ? [...list.slice(0, -1), { ...last, points: [...last.points, point] }] : list
    })
  }
  const onUp = () => {
    drawing.current = false
  }

  if (!fixing || !source) {
    return <p className="m-auto text-sm text-muted-foreground">Pick a picture and send it here from the tray.</p>
  }
  const onShow = shown && !original ? shown : source
  // Strokes painted or variants made, and none kept yet: leaving the page asks first.
  useUnkept('Repaint has strokes you have not kept', strokes.length || shown ? `${strokes.length}:${shown ?? ''}` : '')

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b bg-card px-3">
          <span className="text-sm font-semibold">Repaint</span>
          <span className="truncate text-xs text-muted-foreground">seed {String(picture?.params.seed ?? '')}</span>
          <span className="ml-auto flex items-center gap-2">
            <Button variant="ghost" size="sm" disabled={!strokes.length || running} onClick={() => setStrokes((list) => list.slice(0, -1))} title="Ctrl+Z">
              Undo stroke
            </Button>
            <Button variant="ghost" size="sm" disabled={!strokes.length || running} onClick={() => setStrokes([])}>
              Clear
            </Button>
            <Button size="sm" disabled={!shown || running} onClick={() => void keep()} title="Keep the variant on show: it takes the place of this picture in the tray">
              Keep
            </Button>
            <Button variant="ghost" size="sm" onClick={() => useStore.getState().closeFix()} title="Back to Pick (Esc)">
              Close
            </Button>
          </span>
        </header>
        <div className="relative flex min-h-0 flex-1 items-center justify-center bg-canvas p-3">
          {size ? (
            <svg
              ref={svg}
              viewBox={`0 0 ${size.width} ${size.height}`}
              preserveAspectRatio="xMidYMid meet"
              className="h-full w-full"
              style={{ cursor: shown || running ? 'default' : 'crosshair', touchAction: 'none' }}
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
            >
              <image href={api.imageUrl(onShow, 'full')} width={size.width} height={size.height} />
              {/* The strokes are shown over the picture they were painted on, not over a variant. */}
              {(!shown || original) &&
                strokes.map((stroke, index) =>
                  stroke.points.length > 1 ? (
                    <polyline
                      key={index}
                      points={stroke.points.map(([x, y]) => `${x},${y}`).join(' ')}
                      fill="none"
                      stroke="hsl(var(--primary))"
                      strokeOpacity={0.5}
                      strokeWidth={stroke.width}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  ) : (
                    <circle key={index} cx={stroke.points[0][0]} cy={stroke.points[0][1]} r={stroke.width / 2} fill="hsl(var(--primary))" fillOpacity={0.5} />
                  ),
                )}
            </svg>
          ) : (
            <p className="text-sm text-muted-foreground">Opening the picture…</p>
          )}
        </div>
        {(variants.length > 0 || running) && (
          <div className="flex h-32 shrink-0 items-stretch gap-2 overflow-x-auto border-t bg-card p-2">
            <button
              type="button"
              onClick={() => setShown(null)}
              className={cn('relative h-full shrink-0 overflow-hidden rounded-md border-2 border-transparent', shown === null && 'border-primary')}
              title="The picture with the painted spot"
            >
              <img src={api.imageUrl(source, 'thumb')} alt="" className="h-full w-auto" />
              <span className="absolute left-1 top-1 rounded bg-background/85 px-1.5 text-[11px]">Picture</span>
            </button>
            {variants.map((id, index) => (
              <button
                key={id}
                type="button"
                onClick={() => setShown(id)}
                className={cn('relative h-full shrink-0 overflow-hidden rounded-md border-2 border-transparent', shown === id && 'border-primary')}
              >
                <img src={api.imageUrl(id, 'thumb')} alt="" className="h-full w-auto" />
                <span className="absolute left-1 top-1 rounded bg-background/85 px-1.5 text-[11px] tabular-nums">{index + 1}</span>
              </button>
            ))}
            {running && (
              <div className="flex aspect-[3/4] h-full shrink-0 animate-pulse items-center justify-center rounded-md border border-dashed text-xs text-muted-foreground">
                {job ? `${Math.min(job.done + 1, job.total)} of ${job.total}` : 'working…'}
              </div>
            )}
            {shown && (
              <div className="flex shrink-0 flex-col justify-center gap-2 pl-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onPointerDown={() => setOriginal(true)}
                  onPointerUp={() => setOriginal(false)}
                  onPointerLeave={() => setOriginal(false)}
                >
                  Hold to see the picture
                </Button>
                {running && job && (
                  <Button variant="ghost" size="sm" onClick={() => void useStore.getState().cancel(job.id)}>
                    Stop
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
      <aside className="scroll-thin flex w-80 shrink-0 flex-col gap-3 overflow-y-auto border-l bg-card p-3">
        <Labeled label="What should be here" hint="A description of the painted spot alone, not of the whole picture">
          {(id) => (
            <textarea
              id={id}
              rows={4}
              className={AREA}
              value={prompt}
              spellCheck={false}
              placeholder="an open hand, five fingers"
              onChange={(event) => setPrompt(event.target.value)}
            />
          )}
        </Labeled>
        <Range
          label="Brush"
          hint="The width of the brush, as a share of the picture's shorter side"
          value={brush}
          min={0.01}
          max={0.3}
          step={0.005}
          show={`${width} px`}
          onChange={setBrush}
        />
        <Range
          label="Strength"
          hint="How strongly the model goes over the spot: low keeps what is there, 1 leaves nothing of it"
          value={strength}
          min={limits?.limits.strength[0] ?? 0.2}
          max={limits?.limits.strength[1] ?? 1}
          step={0.05}
          show={strength.toFixed(2)}
          onChange={setStrength}
        />
        <Range
          label="Variants"
          hint="How many tries to choose from"
          value={count}
          min={limits?.limits.count[0] ?? 1}
          max={limits?.limits.count[1] ?? 8}
          step={1}
          show={String(count)}
          onChange={setCount}
        />
        <Button onClick={() => void run()} disabled={!ready} title="Ctrl+Enter">
          {running ? 'Working…' : `Repaint, ${count} ${count === 1 ? 'variant' : 'variants'}`}
        </Button>
        <p className="text-[11px] leading-snug text-muted-foreground">
          {strokes.length === 0
            ? 'Paint over the spot on the picture. The model repaints only what is painted, with a little around it to blend in.'
            : !prompt.trim()
              ? 'Say what should be in the painted spot.'
              : 'Describe only what is in the spot, not the whole picture. The negative prompt and the settings are those of the picture.'}
        </p>
      </aside>
    </div>
  )
}
