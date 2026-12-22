import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react'
import { SizeChip } from '@/components/ui/size-chip'
import { crisp, fitScale } from '@/lib/fit'
import { Pipette } from 'lucide-react'

import { api } from '@/api'
import { Labeled } from '@/components/Sheet'
import { KitOffer } from '@/components/KitInstall'
import { DISABLED } from '@/components/Shell'
import { Button } from '@/components/ui/button'
import { Slider, Switch, ToggleGroup } from '@/components/ui/controls'
import { useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { cn } from '@/lib/utils'
import { WordsField } from '@/components/WordsField'
import { useVariants, VariantsField } from '@/components/Variants'
import { useStore } from '@/store'
import type { Finds, ReferenceCard, Stroke } from '@/types'
import { t } from '@/lib/i18n'
import { useHoldKey } from '@/lib/holdKey'

/** The buttons of Find, and what each makes a mask of. */
const FIND_NAMES: Record<Finds, string> = { face: t('Faces'), hand: t('Hands'), body: t('Bodies'), figure: t('Figure'), background: t('Background') }
const FIND_HINTS: Record<Finds, string> = {
  face: t('A mask of every face the engine\'s detectors find'),
  hand: t('A mask of every hand the engine\'s detectors find'),
  body: t('A mask of every body the engine\'s detectors find'),
  figure: t('A mask of the figure, everything but the background, by the background removal model'),
  background: t('A mask of the background, everything but the figure, by the background removal model'),
}

const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60'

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
          <Slider
            id={id}
            label={label}
            className="min-w-0 flex-1"
            min={min}
            max={max}
            step={step}
            value={[value]}
            onValueChange={([next]) => onChange(next)}
          />
          <span className="w-12 text-right text-xs tabular-nums text-muted-foreground">{show}</span>
        </div>
      )}
    </Labeled>
  )
}

/** Kept across reloads: the last colours used (newest first, six at most) and the two switches. */
const COLOURS_KEY = 'nyxdiffusion.repaint.colours'
const SWITCHES_KEY = 'nyxdiffusion.repaint.switches'
const MOST_COLOURS = 6
function stored<T>(key: string, fallback: T, valid: (value: unknown) => value is T): T {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(key) ?? 'null')
    return valid(value) ? value : fallback
  } catch {
    return fallback
  }
}
function store(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Without storage the choice lasts until the page is loaded anew.
  }
}
const HEX = /^#[0-9a-f]{6}$/
const isColours = (value: unknown): value is string[] => Array.isArray(value) && value.every((entry) => typeof entry === 'string' && HEX.test(entry))
const isSwitches = (value: unknown): value is { soft: boolean; inpaint: boolean } =>
  !!value &&
  typeof value === 'object' &&
  typeof (value as { soft?: unknown }).soft === 'boolean' &&
  typeof (value as { inpaint?: unknown }).inpaint === 'boolean'

/** The colour of the picture shown at a pixel, read from the picture itself, not from the screen. */
async function colourAt(url: string, x: number, y: number): Promise<string | null> {
  const image = new Image()
  image.src = url
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = 1
  canvas.height = 1
  const context = canvas.getContext('2d')
  if (!context) return null
  context.drawImage(image, Math.floor(x), Math.floor(y), 1, 1, 0, 0, 1, 1)
  const [red, green, blue] = context.getImageData(0, 0, 1, 1).data
  return `#${[red, green, blue].map((part) => part.toString(16).padStart(2, '0')).join('')}`
}

const THUMB = 'relative h-20 w-[62px] shrink-0 overflow-hidden rounded-[5px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60'
const LABEL = 'absolute left-1 top-1 rounded bg-[hsl(var(--canvas)/0.85)] px-1 text-xs tabular-nums'
const QUIET =
  'h-8 rounded-md border border-input text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:text-muted-foreground disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground'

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
  // What is done with the spot: repainted by words, or the thing in it taken away.
  const [mode, setMode] = useState<'repaint' | 'take' | 'face'>('repaint')
  const take = mode === 'take'
  // A face put on from another picture: a reference card, its face followed inside the spot.
  const faceLimits = limits?.face
  const faceMode = mode === 'face'
  const [faceStrength, setFaceStrength] = useState(faceLimits?.strength ?? 0.8)
  const [cards, setCards] = useState<ReferenceCard[]>([])
  const [donor, setDonor] = useState<string | null>(null)
  const upload = useRef<HTMLInputElement>(null)
  const takeLimits = limits?.take
  const [takeStrength, setTakeStrength] = useState(takeLimits?.strength ?? 0.3)
  const lama = takeLimits?.lama ?? ''
  const [count, setCount] = useVariants('repaint')
  const [jobId, setJobId] = useState<string | null>(null)
  // How many variants were asked for with the last press of Repaint; 0 before the first one.
  // The strip of variants stands from that press on, so the picture is fitted anew only once.
  const [asked, setAsked] = useState(0)
  const [shown, setShown] = useState<string | null>(null) // a variant on show, or null for the picture
  const [original, setOriginal] = useState(false) // held: the picture instead of the variant
  // The brush in hand: the spot brush of before, or the one that paints a colour (a hint).
  const [hand, setHand] = useState<'spot' | 'colour' | 'click'>('spot')
  // A mask without a brush: points clicked on a thing (SAM), or what the detectors found.
  const [points, setPoints] = useState<{ x: number; y: number; on: boolean }[]>([])
  const [mask, setMask] = useState<string | null>(null)
  const [masking, setMasking] = useState(false)
  const sam = limits?.mask?.sam ?? ''
  const finds = limits?.mask?.finds ?? []
  const [colours, setColours] = useState<string[]>(() => stored(COLOURS_KEY, [], isColours))
  const [colour, setColour] = useState<string | null>(colours[0] ?? null)
  const [switches, setSwitches] = useState(() => stored(SWITCHES_KEY, { soft: false, inpaint: false }, isSwitches))
  const [dropper, setDropper] = useState(false) // the next click takes a colour from the picture
  const [pointer, setPointer] = useState<[number, number] | null>(null) // where the brush is, in the picture's pixels
  const other = useRef<HTMLInputElement>(null)
  const inpaintModel = useStore((state) => state.options?.repaint.inpaintModel ?? '')
  const drawing = useRef(false)
  const svg = useRef<SVGSVGElement>(null)
  // The room the picture is fitted to, measured once the canvas is there.
  const [box, setBox] = useState({ width: 0, height: 0 })
  const watching = useRef<ResizeObserver | null>(null)
  const room = useCallback((element: HTMLDivElement | null) => {
    watching.current?.disconnect()
    watching.current = null
    if (!element) return
    watching.current = new ResizeObserver(([entry]) => setBox({ width: entry.contentRect.width, height: entry.contentRect.height }))
    watching.current.observe(element)
  }, [])

  /** A colour chosen in any way: it is in hand, and first among the recent ones. */
  const choose = (chosen: string) => {
    const hex = chosen.toLowerCase()
    setColour(hex)
    setHand('colour')
    setColours((now) => {
      const next = [hex, ...now.filter((entry) => entry !== hex)].slice(0, MOST_COLOURS)
      store(COLOURS_KEY, next)
      return next
    })
  }
  const setSwitch = (key: 'soft' | 'inpaint', value: boolean) =>
    setSwitches((now) => {
      const next = { ...now, [key]: value }
      store(SWITCHES_KEY, next)
      return next
    })

  const job = jobs.find((entry) => entry.id === jobId)
  const running = job?.state === 'waiting' || job?.state === 'running'
  const variants = job?.pictures ?? []

  // Another picture sent here: its own size, and nothing left of the last one. What was kept
  // from this one changes the source too, and the next spot is painted on that.
  useEffect(() => {
    setSize(null)
    setStrokes([])
    setPoints([])
    setMask(null)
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
  // Taking away: colour strokes have no part in it; the words are not needed.
  const spot = take ? strokes.filter((stroke) => !stroke.colour) : strokes
  const runs = take && takeStrength === 0 ? 1 : count
  const ready =
    !!size && (spot.length > 0 || !!mask) && (take || (faceMode ? !!donor : prompt.trim().length > 0)) && !running && !masking

  // The reference cards to take a face from, read when that mode is first chosen.
  useEffect(() => {
    if (!faceMode) return
    api
      .references()
      .then((made) => {
        setCards(made.cards)
        setDonor((chosen) => (chosen && made.cards.some((card) => card.id === chosen) ? chosen : (made.cards[0]?.id ?? null)))
      })
      .catch(() => setCards([]))
  }, [faceMode])
  const addDonor = async (file: File) => {
    try {
      const made = await api.addReference(file, file.name.replace(/\.[^.]+$/, ''))
      setCards(made.cards)
      setDonor(made.card.id)
    } catch (error) {
      useStore.setState({ error: error instanceof Error ? error.message : String(error) })
    }
  }

  /** The mask asked for anew: from these points, or from what a detector finds. */
  const askMask = async (body: { points?: typeof points; find?: Finds }) => {
    if (!fixing) return
    if (body.points && !body.points.some((point) => point.on)) {
      setMask(null)
      return
    }
    setMasking(true)
    try {
      const made = await api.mask({ id: fixing, ...body })
      setMask(made.mask || null)
      if (body.find && !made.found) useStore.setState({ notice: t('No {0} found on the picture.', FIND_NAMES[body.find].toLowerCase()), noticeUndo: null })
    } catch (error) {
      useStore.setState({ error: error instanceof Error ? error.message : String(error) })
    } finally {
      setMasking(false)
    }
  }
  const click = (point: { x: number; y: number; on: boolean }) => {
    const next = [...points, point]
    setPoints(next)
    void askMask({ points: next })
  }
  const undo = () => {
    if (hand === 'click' && points.length) {
      const next = points.slice(0, -1)
      setPoints(next)
      void askMask({ points: next })
    } else {
      setStrokes((list) => list.slice(0, -1))
    }
  }
  const clear = () => {
    setStrokes([])
    setPoints([])
    setMask(null)
  }

  const run = async () => {
    if (!ready) return
    setShown(null)
    setAsked(runs)
    const started = await useStore.getState().repaint(spot, prompt, take ? takeStrength : faceMode ? faceStrength : strength, runs, {
      soft: switches.soft,
      inpaint: switches.inpaint && !!inpaintModel,
      take,
      ...(faceMode && donor ? { face: donor } : {}),
      ...(mask ? { mask } : {}),
    })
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
  useUnkept(t('Repaint has unsaved strokes'), strokes.length || mask || shown ? `${strokes.length}:${mask ? points.length + 1 : 0}:${shown ?? ''}` : '')
  useToolBar({
    seed: String(picture?.params.seed ?? ''),
    size: useVersionSize(picture, picture?.final),
    keep: () => void keep(),
    canKeep: !!shown && !running,
    keepHint: t('Keep the displayed variant. It replaces the current picture in the tray.'),
    close: () => useStore.getState().closeFix(),
  })

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && dropper) {
        setDropper(false) // Esc only puts the eyedropper away
      } else if (event.key === 'Escape') {
        if (typing(event.target)) (event.target as HTMLElement).blur()
        else useStore.getState().closeFix()
      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        void run()
      } else if ((event.ctrlKey || event.metaKey) && event.code === 'KeyZ' && !typing(event.target)) {
        event.preventDefault()
        undo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // `run` reads the state of this render: the listener is set anew when that changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, strokes, prompt, strength, count, switches, dropper, mode, takeStrength, faceStrength, donor, points, hand, mask])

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
    if (point && hand === 'click' && !dropper && !shown && !running && (event.button === 0 || event.button === 2)) {
      // A click on the thing; Alt or the right button: on what is not the thing.
      click({ x: point[0], y: point[1], on: event.button === 0 && !event.altKey })
      return
    }
    if (!point || event.button !== 0) return
    if (dropper) {
      // The colour under the click, from the picture shown (a variant when one is on show).
      setDropper(false)
      void colourAt(api.imageUrl(onShow, 'full'), point[0], point[1]).then((found) => found && choose(found))
      return
    }
    if (shown || running) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drawing.current = true
    setStrokes((list) => [...list, hand === 'colour' && colour ? { points: [point], width, colour } : { points: [point], width }])
  }
  const onMove = (event: PointerEvent) => {
    const point = at(event)
    setPointer(point)
    if (!drawing.current || !point) return
    setStrokes((list) => {
      const last = list[list.length - 1]
      return last ? [...list.slice(0, -1), { ...last, points: [...last.points, point] }] : list
    })
  }
  const onUp = () => {
    drawing.current = false
  }

  // `\` held shows the picture, as the button under it does.
  useHoldKey(setOriginal, !!shown)
  if (!fixing || !source) {
    return <p className="m-auto text-sm text-muted-foreground">{t('Pick a picture and send it here from the tray.')}</p>
  }
  const onShow = shown && !original ? shown : source
  const scale = size ? fitScale(box.width, box.height, size.width, size.height) : 0
  // The places of the variants still to come, while the job runs.
  const coming = running ? Math.max(0, (job?.total ?? asked) - variants.length) : 0

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <div ref={room} className="relative flex min-h-0 flex-1 items-center justify-center bg-canvas p-3">
          {size && <SizeChip width={size.width} height={size.height} scale={scale} className="absolute bottom-3 right-3 z-10" />}
          {size ? (
            <svg
              ref={svg}
              viewBox={`0 0 ${size.width} ${size.height}`}
              preserveAspectRatio="xMidYMid meet"
              // Fitted to the room, a small picture up to four times its size.
              className={scale ? 'shrink-0' : 'h-full w-full'}
              width={scale ? size.width * scale : undefined}
              height={scale ? size.height * scale : undefined}
              style={{ cursor: dropper || hand === 'click' ? 'crosshair' : shown || running ? 'default' : 'none', touchAction: 'none' }}
              onContextMenu={(event) => hand === 'click' && event.preventDefault()}
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
              onPointerLeave={() => setPointer(null)}
            >
              <image href={api.imageUrl(onShow, 'full')} width={size.width} height={size.height} style={{ imageRendering: crisp(scale) }} />
              {/* The strokes are shown over the picture they were painted on, not over a variant:
                  a spot stroke as the translucent orange mark, a colour stroke in its colour, solid. */}
              {(!shown || original) &&
                strokes.map((stroke, index) => {
                  const paint = stroke.colour ?? 'hsl(var(--primary))'
                  const opacity = stroke.colour ? 1 : 0.5
                  return stroke.points.length > 1 ? (
                    <polyline
                      key={index}
                      points={stroke.points.map(([x, y]) => `${x},${y}`).join(' ')}
                      fill="none"
                      stroke={paint}
                      strokeOpacity={opacity}
                      strokeWidth={stroke.width}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  ) : (
                    <circle key={index} cx={stroke.points[0][0]} cy={stroke.points[0][1]} r={stroke.width / 2} fill={paint} fillOpacity={opacity} />
                  )
                })}
              {/* The mask made by clicks or by the detectors, as the spot's orange; the points clicked. */}
              {mask && (!shown || original) && (
                <g pointerEvents="none">
                  <defs>
                    <mask id="repaint-found">
                      <image href={mask} width={size.width} height={size.height} />
                    </mask>
                  </defs>
                  <rect width={size.width} height={size.height} fill="hsl(var(--primary))" fillOpacity={0.5} mask="url(#repaint-found)" />
                </g>
              )}
              {(!shown || original) &&
                points.map((point, index) => (
                  <circle
                    key={`point-${index}`}
                    cx={point.x}
                    cy={point.y}
                    r={Math.max(4, Math.min(size.width, size.height) / 120)}
                    fill={point.on ? 'hsl(var(--primary))' : 'black'}
                    stroke="white"
                    strokeWidth={2}
                    vectorEffect="non-scaling-stroke"
                    pointerEvents="none"
                  />
                ))}
              {/* The brush in hand, where the pointer is. */}
              {pointer && !dropper && !shown && !running && hand !== 'click' && (
                <g pointerEvents="none">
                  {hand === 'colour' && colour ? (
                    <>
                      <circle cx={pointer[0]} cy={pointer[1]} r={width / 2} fill="none" stroke={colour} strokeWidth={3} vectorEffect="non-scaling-stroke" />
                      <circle
                        cx={pointer[0]}
                        cy={pointer[1]}
                        r={width / 2}
                        fill="none"
                        stroke="white"
                        strokeWidth={1}
                        strokeDasharray="4 3"
                        vectorEffect="non-scaling-stroke"
                      />
                    </>
                  ) : (
                    <circle
                      cx={pointer[0]}
                      cy={pointer[1]}
                      r={width / 2}
                      fill="hsl(var(--primary))"
                      fillOpacity={0.15}
                      stroke="white"
                      strokeWidth={1.5}
                      vectorEffect="non-scaling-stroke"
                    />
                  )}
                </g>
              )}
            </svg>
          ) : (
            <p className="text-sm text-muted-foreground">{t('Opening the picture…')}</p>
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
              title={t('The picture with the painted spot')}
            >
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
              {t('Hold to see original')}</button>
          </div>
        )}
      </div>
      <aside className="scroll-thin flex w-80 shrink-0 flex-col gap-3 overflow-y-auto border-l bg-card p-3">
        <ToggleGroup
          value={mode}
          onValueChange={(next) => {
            setMode(next)
            if (next !== 'repaint' && hand === 'colour') setHand('spot')
          }}
          className="w-full [&>*]:h-8 [&>*]:flex-1 [&>*]:justify-center [&>[data-state=on]]:font-semibold"
          items={[
            { value: 'repaint', label: t('Repaint it') },
            { value: 'take', label: t('Remove it') },
            ...(faceLimits?.can ? [{ value: 'face' as const, label: t('Another face') }] : []),
          ]}
        />
        {faceMode && (
          <div className="flex flex-col gap-1.5">
            <span className="text-xs text-muted-foreground">{t('The face of')}</span>
            <div className="grid grid-cols-4 gap-1.5">
              {cards.map((card) => (
                <button
                  key={card.id}
                  type="button"
                  title={card.name}
                  aria-label={card.name}
                  aria-pressed={donor === card.id}
                  onClick={() => setDonor(card.id)}
                  className={cn(
                    'aspect-square overflow-hidden rounded-[5px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
                    donor === card.id && 'ring-2 ring-foreground ring-offset-2 ring-offset-card',
                  )}
                >
                  <img src={api.referenceUrl(card.id, 'thumb')} alt="" className="size-full object-cover" />
                </button>
              ))}
              <button type="button" onClick={() => upload.current?.click()} className={cn(QUIET, 'aspect-square px-1 text-2xs')}>
                {t('Add…')}</button>
            </div>
            <input
              ref={upload}
              type="file"
              accept="image/*"
              tabIndex={-1}
              aria-hidden
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) void addDonor(file)
              }}
            />
            <p className="text-xs leading-snug text-muted-foreground">
              {t('Reference images: choose “Use as a reference” on a library picture. The face detector finds the face.')}</p>
          </div>
        )}
        <Labeled
          label={take ? t('What is behind it') : faceMode ? t('How the face looks') : t('What should be here')}
          hint={
            take
              ? t('Optional: what the spot shows once the thing is gone, such as a wooden floor')
              : faceMode
                ? t('Optional: an expression or a look, such as smiling. Leave out what the picture already has')
                : t('A description of the painted spot alone, not of the whole picture')
          }
        >
          {(id) => (
            <WordsField
              id={id}
              rows={take || faceMode ? 2 : 4}
              className={AREA}
              value={prompt}
              spellCheck={false}
              placeholder={take ? t('optional: a wooden floor') : faceMode ? t('optional: smiling') : t('e.g. {0}', t('an open hand, five fingers'))}
              onChange={(text) => setPrompt(text)}
            />
          )}
        </Labeled>
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">{t('Tool')}</span>
          <ToggleGroup
            value={hand}
            onValueChange={(next) => {
              // Paint colour with no colour yet: the browser's own picker opens to choose one.
              if (next === 'colour' && !colour) return other.current?.click()
              setHand(next)
            }}
            className="w-full [&>*]:h-8 [&>*]:flex-1 [&>*]:justify-center [&>[data-state=on]]:font-semibold"
            items={[
              { value: 'spot', label: t('Brush') },
              ...(sam ? [{ value: 'click' as const, label: t('Click a thing') }] : []),
              ...(take || faceMode
                ? []
                : [
                    {
                      value: 'colour' as const,
                      label: (
                        <>
                          {colour && <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: colour }} />}
                          {t('Colour')}</>
                      ),
                    },
                  ]),
            ]}
          />
          {hand === 'click' && (
            <p className="text-xs leading-snug text-muted-foreground">
              {t('Click the object, then click again to add more of it. Alt+click or right-click marks what to exclude.')}{' '}{sam}.
            </p>
          )}
          {finds.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-muted-foreground">{t('Auto-find')}</span>
              {finds.map((what) => (
                <button
                  key={what}
                  type="button"
                  disabled={!size || running || masking}
                  onClick={() => {
                    setPoints([])
                    void askMask({ find: what })
                  }}
                  title={FIND_HINTS[what]}
                  className={cn(QUIET, 'h-[26px] flex-1 px-2')}
                >
                  {FIND_NAMES[what]}
                </button>
              ))}
            </div>
          )}
          {!sam && <KitOffer id="masks" />}
          {!limits?.mask?.cutout && <KitOffer id="cutout" />}
          {take && !lama && <KitOffer id="erase" />}
          {!take && !faceMode && !inpaintModel && <KitOffer id="control" />}
        </div>
        {!take && !faceMode && hand !== 'click' && (
          <>
            <div className="flex flex-wrap items-center gap-1.5">
              {colours.map((entry) => (
                <button
                  key={entry}
                  type="button"
                  aria-label={entry}
                  title={entry}
                  onClick={() => choose(entry)}
                  className={cn(
                    'size-[26px] shrink-0 rounded-[5px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
                    hand === 'colour' && entry === colour && 'ring-2 ring-foreground ring-offset-2 ring-offset-card',
                  )}
                  style={{ background: entry }}
                />
              ))}
              <button
                type="button"
                aria-label={t('Pick a colour from the picture')}
                title={t('Pick a colour from the picture')}
                aria-pressed={dropper}
                disabled={!size}
                onClick={() => setDropper(!dropper)}
                className={cn(QUIET, 'flex size-[26px] items-center justify-center', dropper && 'bg-secondary text-foreground')}
              >
                <Pipette className="size-3.5" aria-hidden />
              </button>
              <button type="button" onClick={() => other.current?.click()} className={cn(QUIET, 'h-[26px] px-2')}>
                {t('Other…')}</button>
              <input
                ref={other}
                type="color"
                tabIndex={-1}
                aria-hidden
                className="pointer-events-none absolute size-0 opacity-0"
                value={colour ?? '#000000'}
                onChange={(event) => choose(event.target.value)}
              />
            </div>
          </>
        )}
        {hand !== 'click' && (
          <Range
            label={t('Brush width')}
            hint={t('The width of both brushes, as a share of the picture\'s shorter side')}
            value={brush}
            min={0.01}
            max={0.3}
            step={0.005}
            show={`${width} px`}
            onChange={setBrush}
          />
        )}
        {take ? (
          <Range
            label={t('Strength')}
            hint={t('How strongly the model redraws the filled spot to hide seams. 0 uses only the fill, without the model')}
            value={takeStrength}
            min={takeLimits?.limits.strength[0] ?? 0}
            max={takeLimits?.limits.strength[1] ?? 0.8}
            step={0.05}
            show={takeStrength === 0 ? t('fill only') : takeStrength.toFixed(2)}
            onChange={setTakeStrength}
          />
        ) : faceMode ? (
          <Range
            label={t('Strength')}
            hint={t('How much of the face is replaced: low keeps its shape and appearance, high draws more of the new face')}
            value={faceStrength}
            min={limits?.limits.strength[0] ?? 0.2}
            max={limits?.limits.strength[1] ?? 1}
            step={0.05}
            show={faceStrength.toFixed(2)}
            onChange={setFaceStrength}
          />
        ) : (
          <Range
            label={t('Strength')}
            hint={t('How strongly the model redraws the spot. Low keeps its contents; 1 replaces them entirely')}
            value={strength}
            min={limits?.limits.strength[0] ?? 0.2}
            max={limits?.limits.strength[1] ?? 1}
            step={0.05}
            show={strength.toFixed(2)}
            onChange={setStrength}
          />
        )}
        <label className="flex cursor-pointer items-start justify-between gap-3">
          <span className="flex min-w-0 flex-col">
            <span className="text-sm">{t('Soft edges')}</span>
            <span className="text-xs leading-snug text-muted-foreground">{t('The spot fades into the picture over a wide edge. For skin and sky.')}</span>
          </span>
          <Switch className="mt-0.5" checked={switches.soft} onCheckedChange={(value) => setSwitch('soft', value)} />
        </label>
        {inpaintModel && (
          <label className="flex cursor-pointer items-start justify-between gap-3">
            <span className="flex min-w-0 flex-col">
              <span className="text-sm">{t('Fit what is around')}</span>
              <span className="break-words text-xs leading-snug text-muted-foreground">
                {t('Uses')}{' '}{inpaintModel}{t('. A new thing is drawn whole and sits on the surface.')}</span>
            </span>
            <Switch className="mt-0.5" checked={switches.inpaint} onCheckedChange={(value) => setSwitch('inpaint', value)} />
          </label>
        )}
        <div className="flex shrink-0 gap-2">
          <button
            type="button"
            disabled={(hand === 'click' ? !points.length : !strokes.length) || running}
            onClick={undo}
            title="Ctrl+Z"
            className={cn(QUIET, 'flex-1')}
          >
            {hand === 'click' ? t('Undo click') : t('Undo stroke')}
          </button>
          <button type="button" disabled={(!strokes.length && !mask && !points.length) || running} onClick={clear} className={cn(QUIET, 'flex-1')}>
            {t('Clear')}</button>
        </div>
        <div className="sticky -bottom-3 -mx-3 -mb-3 mt-auto flex flex-col gap-1.5 border-t bg-card p-3">
          {running && job && (
            <div className="flex h-9 shrink-0 items-center justify-between gap-2 rounded-[6px] border border-input pl-3 pr-1.5 text-sm tabular-nums">
              <span className="min-w-0 truncate">{job.state === 'waiting' ? t('Waiting') : t('Variant {0} of {1}', Math.min(job.done + 1, job.total), job.total)}</span>
              <button
                type="button"
                onClick={() => void useStore.getState().cancel(job.id)}
                className="h-[26px] shrink-0 rounded-md bg-secondary px-2.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
              >
                {t('Cancel')}</button>
            </div>
          )}
          {/* One main button at a time: this one until there are variants, Keep in the top bar after. */}
          <div className="flex flex-col gap-1.5">
            <VariantsField className="justify-between" value={runs} onChange={setCount} disabled={take && takeStrength === 0} />
            <Button
              variant={variants.length ? 'secondary' : 'default'}
              className={cn('h-9 w-full', DISABLED)}
              onClick={() => void run()}
              disabled={!ready}
              title="Ctrl+Enter"
            >
              {take ? t('Remove it') : faceMode ? t('Put the face on') : t('Repaint')} · {t('{0} {0|variant|variants}', runs)}
            </Button>
          </div>
          <p className="text-2xs leading-snug text-muted-foreground">
            {take
              ? spot.length === 0 && !mask
                ? t('Paint over the thing to take away, a little beyond its edge.')
                : t('The spot is filled from what is around it ({0}), then the model goes over it lightly. The prompt is optional.', lama ? `LaMa, ${lama}` : 'OpenCV')
              : faceMode
                ? !donor
                  ? t('Choose a picture to take the face from, or add one.')
                  : strokes.length === 0 && !mask
                    ? t('Mark the face to change: Auto-find › Faces, click the face or use the brush.')
                    : t('The face of the chosen picture is drawn in the marked spot, in this picture’s style and light. SD 1.5 and SDXL checkpoints.')
              : strokes.length === 0 && !mask
                ? t('Paint over the spot on the picture. The model repaints only what is painted, with a little around it to blend in.')
                : !prompt.trim()
                  ? t('Say what should be in the painted spot.')
                  : strokes.some((stroke) => stroke.colour)
                    ? t('Describe only what is in the spot. Colour strokes turn into things at a strength of about 0.9; lower, they stay patches of colour.')
                    : t('Describe only what is in the spot, not the whole picture. The negative and the settings are those of the picture.')}
          </p>
        </div>
      </aside>
    </div>
  )
}
