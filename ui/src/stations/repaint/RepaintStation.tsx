import { useEffect, useRef, useState, type PointerEvent } from 'react'

import { api } from '@/api'
import { Labeled } from '@/components/Sheet'
import { DISABLED } from '@/components/Shell'
import { Button } from '@/components/ui/button'
import { useToolBar } from '@/lib/toolbar'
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

const THUMB = 'relative h-20 w-[62px] shrink-0 overflow-hidden rounded-[5px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60'
const LABEL = 'absolute left-1 top-1 rounded bg-[hsl(var(--canvas)/0.85)] px-1 text-xs tabular-nums'
const QUIET =
  'h-8 rounded-md border border-input text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:text-muted-foreground disabled:opacity-60'

/** The Repaint tool of the Fix station: paint over any spot, say what should be there, and the
 * model makes a few variants of the picture with only that spot repainted. The one kept
 * takes the place of the picture in the tray.
 *
 * The picture and the strokes are in one SVG whose units are the picture's pixels, so a
 * stroke is the same on any screen and the server draws the mask from the very same numbers.
 *
 * Its name, the seed, Keep and Close are in the top bar of the page. */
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
  // How many variants were asked for with the last press of Repaint; 0 before the first one.
  // The strip of variants stands from that press on, so the picture is fitted anew only once.
  const [asked, setAsked] = useState(0)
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
    setAsked(0)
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
    setAsked(count)
    const started = await useStore.getState().repaint(strokes, prompt, strength, count)
    setJobId(started)
    if (started === null) setAsked(0) // it could not be asked for: the page says why
  }

  const keep = async () => {
    if (shown && (await useStore.getState().promote(shown))) {
      // The kept one becomes the picture; the source changes and the effect above starts anew.
      setStrokes([])
    }
  }

  // Strokes painted or variants made, and none kept yet: leaving the page asks first.
  useUnkept('Repaint has strokes you have not kept', strokes.length || shown ? `${strokes.length}:${shown ?? ''}` : '')
  useToolBar({
    seed: String(picture?.params.seed ?? ''),
    keep: () => void keep(),
    canKeep: !!shown && !running,
    keepHint: 'Keep the variant on show: it takes the place of this picture in the tray',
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
  // The places of the variants still to come, while the job runs.
  const coming = running ? Math.max(0, (job?.total ?? asked) - variants.length) : 0

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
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
        {/* The strip stands from the press of Repaint on, with a dashed place for every variant
            still to come: the picture above is fitted anew once, and stays when they arrive. */}
        {asked > 0 && (
          <div className="flex h-[100px] shrink-0 items-center gap-2 overflow-x-auto border-t bg-background px-3">
            <button
              type="button"
              onClick={() => setShown(null)}
              className={cn(THUMB, shown === null && 'ring-2 ring-foreground')}
              title="The picture with the painted spot"
            >
              <img src={api.imageUrl(source, 'thumb')} alt="" className="h-full w-full object-cover" />
              <span className={LABEL}>Picture</span>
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
              onPointerDown={() => setOriginal(true)}
              onPointerUp={() => setOriginal(false)}
              onPointerLeave={() => setOriginal(false)}
              className={cn(QUIET, 'ml-2 shrink-0 px-3')}
            >
              Hold to see the picture
            </button>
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
        {/* One main button at a time: this one until there are variants, Keep in the top bar after. */}
        <Button variant={variants.length ? 'secondary' : 'default'} className={cn('h-9 shrink-0', DISABLED)} onClick={() => void run()} disabled={!ready} title="Ctrl+Enter">
          Repaint, {count} {count === 1 ? 'variant' : 'variants'}
        </Button>
        <div className="flex shrink-0 gap-2">
          <button type="button" disabled={!strokes.length || running} onClick={() => setStrokes((list) => list.slice(0, -1))} title="Ctrl+Z" className={cn(QUIET, 'flex-1')}>
            Undo stroke
          </button>
          <button type="button" disabled={!strokes.length || running} onClick={() => setStrokes([])} className={cn(QUIET, 'flex-1')}>
            Clear
          </button>
        </div>
        {running && job && (
          <div className="flex h-9 shrink-0 items-center justify-between gap-2 rounded-[6px] border border-input pl-3 pr-1.5 text-[13px] tabular-nums">
            <span className="min-w-0 truncate">{job.state === 'waiting' ? 'Waiting' : `Variant ${Math.min(job.done + 1, job.total)} of ${job.total}`}</span>
            <button
              type="button"
              onClick={() => void useStore.getState().cancel(job.id)}
              className="h-[26px] shrink-0 rounded-md bg-secondary px-2.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              Cancel
            </button>
          </div>
        )}
        <p className="text-xs leading-snug text-muted-foreground">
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
