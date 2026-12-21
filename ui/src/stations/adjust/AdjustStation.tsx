import { Eye, EyeOff } from 'lucide-react'
import { SizeChip } from '@/components/ui/size-chip'
import { crisp, fitScale } from '@/lib/fit'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'

import { api } from '@/api'
import { SectionHead } from '@/components/ui/controls'
import { SplitView } from '@/components/SplitView'
import { useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Picture } from '@/types'

import { LINK } from './controls'
import { LookRow } from './Looks'
import { maskColour, paintPlane, plane, lumaOf, type BrushMap } from './masks'
import { BrushBar, forgetMaps, mapOf, mapPainted, Parts, withMask } from './Parts'
import { SECTIONS, type Section } from './sections'
import { ADDED_PREFIX, Addons, registerAddonSteps, useAddonSteps } from './sections/Addons'
import { changes, empty, fromWire, needsDepth, numberOf, RANGE_CENTRES, RANGES, same, settingOf, wire, withoutSteps, withStep, withSteps, type GradientMask, type HslRange, type Point } from './stack'
import { useAdjust } from './store'
import { t } from '@/lib/i18n'

/* The Adjust tool of the Fix station (handoff 18 §4): tone, colour and sharpness of the whole
 * picture and of parts of it, without a model. The preview is worked out by the core on a
 * smaller copy; Keep makes the picture at full size as a new version. */

const QUIET =
  'h-8 rounded-md border border-input px-3 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground'
const LETTERED = t('Adjust works on this picture without its lettering. After Keep, open Letter: its text is still there, and one Keep there puts it back.')
const COMIC_PAGE = t('A comic page is adjusted panel by panel: adjust its pictures, then open the page again.')
const SOURCE_PIXELS = 400 // the long side of the small copy a brightness mask is read on

const said = (error: unknown) => (error instanceof Error ? error.message : String(error))

function typing(target: EventTarget | null) {
  const element = target as HTMLElement | null
  return !!element && (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.tagName === 'SELECT' || element.isContentEditable)
}

/** The colour range with the most weight at a hue, as the core weighs them (raised cosines). */
function rangeAt(hue: number): HslRange {
  let best: HslRange = 'red'
  let weight = -1
  for (const range of RANGES) {
    const distance = Math.abs((((hue - RANGE_CENTRES[range]) % 360) + 540) % 360 - 180)
    const index = RANGES.indexOf(range)
    const neighbour = Math.min(
      Math.abs((((RANGE_CENTRES[RANGES[(index + 1) % RANGES.length]] - RANGE_CENTRES[range]) % 360) + 360) % 360),
      Math.abs((((RANGE_CENTRES[range] - RANGE_CENTRES[RANGES[(index + RANGES.length - 1) % RANGES.length]]) % 360) + 360) % 360),
    )
    const share = distance >= neighbour ? 0 : 0.5 * (1 + Math.cos((Math.PI * distance) / neighbour))
    if (share > weight) {
      weight = share
      best = range
    }
  }
  return best
}

function hueOf(r: number, g: number, b: number) {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  if (max === min) return 0
  const span = max - min
  const hue = max === r ? ((g - b) / span) % 6 : max === g ? (b - r) / span + 2 : (r - g) / span + 4
  return (hue * 60 + 360) % 360
}

// ------------------------------------------------------------ the panel's sections

function SectionBox({ section }: { section: Section }) {
  const open = useAdjust((state) => !!state.sections[section.id])
  const steps = useAdjust((state) => state.stack.steps)
  const present = steps.filter((step) => section.ops.includes(step.op))
  const changed = present.length > 0
  const off = changed && present.every((step) => step.on === false)
  const { Body } = section
  return (
    <section className="flex flex-col gap-2 border-t pb-2.5 pt-2">
      <SectionHead
        title={section.title}
        open={open}
        muted={off}
        onToggle={() => useAdjust.getState().toggleSection(section.id)}
        aside={
          <>
          {changed && <i className="size-1.5 rounded-full bg-foreground" title="changed" />}
          <button
            type="button"
            disabled={!changed}
            aria-label={off ? t('Turn {0} on', section.title) : t('Turn {0} off', section.title)}
            title={off ? t('Turn this section on again') : t('Show the picture without this section')}
            onClick={() => {
              const state = useAdjust.getState()
              state.apply(withSteps(state.stack, section.ops, off))
            }}
            className="grid size-6 place-items-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none"
          >
            {off ? <EyeOff className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
          </button>
          {changed && (
            <button
              type="button"
              className={cn(LINK, 'text-[11px]')}
              onClick={() => {
                const state = useAdjust.getState()
                state.apply(withoutSteps(state.stack, section.ops))
              }}
            >
              {t('Reset')}</button>
          )}
          </>
        }
      />
      {open && <Body />}
    </section>
  )
}

/** The section of the steps the add-ons bring: shown when there is one, or when the stack holds
 * a step of an add-on that is not on here. */
function AddonsBox() {
  const steps = useAddonSteps()
  registerAddonSteps(steps)
  // Every step of an add-on in the stack, so Reset and the eye also take one whose add-on is gone.
  const inStack = useAdjust((state) => state.stack.steps.filter((step) => step.op.startsWith(ADDED_PREFIX)).map((step) => step.op).join('\n'))
  const section = useMemo<Section>(() => {
    const ops = [...new Set([...steps.map((step) => step.op), ...inStack.split('\n').filter(Boolean)])]
    return { id: 'addons', title: t('From add-ons'), ops, Body: Addons }
  }, [steps, inStack])
  if (!steps.length && !inStack) return null
  return <SectionBox section={section} />
}

// ------------------------------------------------------------ the preview

/** Ask the core for previews: one in flight, and while it runs only the newest waits. */
function usePreview(source: string, wired: string, long: number, ready: boolean) {
  const [url, setUrl] = useState<string | null>(null)
  const [working, setWorking] = useState(false)
  const flight = useRef<{ busy: boolean; next: { source: string; wired: string; long: number } | null }>({ busy: false, next: null })
  const shownFor = useRef('')
  const current = useRef('')
  current.current = source

  // Another picture: its source is on show until its first preview comes.
  useEffect(() => {
    setUrl((was) => {
      if (was) URL.revokeObjectURL(was)
      return null
    })
    shownFor.current = ''
  }, [source])
  useEffect(
    () => () => {
      setUrl((was) => {
        if (was) URL.revokeObjectURL(was)
        return null
      })
    },
    [],
  )

  useEffect(() => {
    if (!ready || !source || !long) return
    const ask = { source, wired, long }
    if (flight.current.busy) {
      flight.current.next = ask
      return
    }
    const run = async (payload: typeof ask) => {
      flight.current.busy = true
      const timer = window.setTimeout(() => setWorking(true), 400)
      try {
        const blob = await api.adjustPreview(payload.source, JSON.parse(payload.wired), payload.long)
        const made = URL.createObjectURL(blob)
        const image = new Image()
        image.src = made
        await image.decode()
        if (payload.source !== current.current) {
          URL.revokeObjectURL(made)
        } else {
          shownFor.current = payload.wired
          setUrl((was) => {
            if (was) URL.revokeObjectURL(was)
            return made
          })
          readPixels(image)
        }
      } catch (error) {
        // The last good preview stays; the message band says why.
        useStore.setState({ error: said(error) })
      } finally {
        window.clearTimeout(timer)
        setWorking(false)
        flight.current.busy = false
        const next = flight.current.next
        flight.current.next = null
        if (next && next.source === current.current) void run(next)
      }
    }
    void run(ask)
  }, [source, wired, long, ready])

  return { url, working }
}

/** The preview's histogram (every 4th pixel) and its pixels, for the colour picker. */
function readPixels(image: HTMLImageElement) {
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.drawImage(image, 0, 0)
  const data = context.getImageData(0, 0, canvas.width, canvas.height)
  const r = new Uint32Array(256)
  const g = new Uint32Array(256)
  const b = new Uint32Array(256)
  const pixels = data.data
  for (let at = 0; at < pixels.length; at += 16) {
    r[pixels[at]] += 1
    g[pixels[at + 1]] += 1
    b[pixels[at + 2]] += 1
  }
  useAdjust.getState().setShown(data, { r, g, b })
}

// ------------------------------------------------------------ the station

function Refusal({ picture, words }: { picture: Picture | undefined; words: string }) {
  useToolBar({ seed: String(picture?.params.seed ?? ''), size: useVersionSize(picture, picture?.clean), keep: () => undefined, canKeep: false, close: () => useStore.getState().closeFix() })
  return <p className="m-auto max-w-md text-center text-sm text-muted-foreground">{words}</p>
}

export function AdjustStation() {
  const fixing = useStore((state) => state.fixing)
  const picture = useStore((state) => state.tray.find((entry) => entry.id === state.fixing))
  if (!fixing || !picture) return <Refusal picture={picture} words={t('Pick a picture and send it here from the tray.')} />
  if (picture.params.page) return <Refusal picture={picture} words={COMIC_PAGE} />
  return <Adjusting picture={picture} />
}

type Drag =
  | { kind: 'brush'; map: BrushMap; last: Point }
  | { kind: 'gradient'; end: 'from' | 'to' | 'both' | 'new'; start: Point; mask: GradientMask; moved: boolean }
  | { kind: 'glow' }
  | { kind: 'dof'; start: Point }

const GLOW_GRAB = 12 // px from the glow's point that take it
const roundPoint = (value: number) => Math.round(value * 10000) / 10000

/** Whole or Split under the picture, and where Split's line stands: kept for the next time,
 * apart from the large view's own setting (handoff 25 §4.2). */
const SPLIT_KEY = 'nyxdiffusion.adjustSplit'
type Splitting = { on: boolean; at: number }
function storedSplit(): Splitting {
  try {
    const kept = JSON.parse(localStorage.getItem(SPLIT_KEY) || '{}') as Partial<Splitting>
    const at = typeof kept.at === 'number' && kept.at >= 0.02 && kept.at <= 0.98 ? kept.at : 0.5
    return { on: kept.on === true, at }
  } catch {
    return { on: false, at: 0.5 }
  }
}
function keepSplit(splitting: Splitting) {
  try {
    localStorage.setItem(SPLIT_KEY, JSON.stringify(splitting))
  } catch {
    // Kept for this opening only.
  }
}

function Adjusting({ picture }: { picture: Picture }) {
  const clean = picture.clean || picture.id
  const graded = picture.adjusted
  const source = graded?.from || clean
  const openedKey = `${picture.id}|${source}|${graded?.from ? JSON.stringify(graded.stack) : ''}`
  const lettered = picture.last === 'lettered' || !!picture.relettering

  // Opened anew for another picture, or after a Keep: its stack as kept, the history cleared.
  useLayoutEffect(() => {
    forgetMaps()
    useAdjust.getState().open(picture.id, source, graded?.from ? fromWire(graded.stack) : empty())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openedKey])

  const ready = useAdjust((state) => state.picture === picture.id && state.source === source)
  const stack = useAdjust((state) => state.stack)
  const opened = useAdjust((state) => state.opened)
  const canUndo = useAdjust((state) => state.past.length > 0)
  const canRedo = useAdjust((state) => state.future.length > 0)
  const picking = useAdjust((state) => state.picking)
  const chosenId = useAdjust((state) => state.chosen)
  const showMask = useAdjust((state) => state.showMask)
  const masking = useAdjust((state) => state.masking)
  const brushSize = useAdjust((state) => state.size)
  const soft = useAdjust((state) => state.soft)
  const sourcePixels = useAdjust((state) => state.sourcePixels)
  const part = stack.parts.find((entry) => entry.id === chosenId)
  const wired = useMemo(() => JSON.stringify(wire(stack)), [stack])

  // The source's own size, and a small copy of it for the brightness masks.
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  useEffect(() => {
    setSize(null)
    useAdjust.getState().setSourcePixels(null)
    useAdjust.getState().setDepth(null)
    const image = new Image()
    image.onload = () => {
      setSize({ width: image.naturalWidth, height: image.naturalHeight })
      const scale = Math.min(1, SOURCE_PIXELS / Math.max(image.naturalWidth, image.naturalHeight))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
      const context = canvas.getContext('2d', { willReadFrequently: true })!
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      useAdjust.getState().setSourcePixels(context.getImageData(0, 0, canvas.width, canvas.height))
    }
    image.src = api.imageUrl(source, 'full')
    return () => {
      image.onload = null
    }
  }, [source])

  // The source's depth, worked out by the server once and kept beside it, when the stack first
  // needs it: for the depth mask's overlay and to say it is being worked out (the preview waits
  // for it all the same). Asked once per source; a failure stays until Adjust is opened anew.
  const wantsDepth = needsDepth(stack)
  const depth = useAdjust((state) => state.depth)
  useEffect(() => {
    if (!wantsDepth || !ready || useAdjust.getState().depth?.source === source) return
    const current = () => useAdjust.getState().source === source
    useAdjust.getState().setDepth({ source, state: 'working' })
    api
      .adjustDepth(source)
      .then(async ({ map }) => {
        const image = new Image()
        image.src = `data:image/png;base64,${map}`
        await image.decode()
        const scale = Math.min(1, SOURCE_PIXELS / Math.max(image.naturalWidth, image.naturalHeight))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
        const context = canvas.getContext('2d', { willReadFrequently: true })!
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
        const values = new Float32Array(canvas.width * canvas.height)
        for (let index = 0; index < values.length; index += 1) values[index] = (pixels[index * 4] / 255) * 100
        if (current()) useAdjust.getState().setDepth({ source, state: 'ready', values, width: canvas.width, height: canvas.height })
      })
      .catch((error: unknown) => {
        if (current()) useAdjust.getState().setDepth({ source, state: 'failed', why: said(error) })
      })
  }, [wantsDepth, ready, source])

  // The room for the picture, and the picture's size on the page.
  const area = useRef<HTMLDivElement | null>(null)
  const [room, setRoom] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const element = area.current
    if (!element) return
    const observer = new ResizeObserver(() => setRoom({ width: element.clientWidth - 24, height: element.clientHeight - 24 }))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const fit = size ? fitScale(room.width, room.height, size.width, size.height) : 0
  const shownSize = size ? { width: Math.round(size.width * fit), height: Math.round(size.height * fit) } : { width: 0, height: 0 }
  // The preview is never asked larger than the picture: a small one is made larger by the page.
  const long = shownSize.width ? Math.min(1600, Math.max(400, Math.ceil((Math.max(shownSize.width, shownSize.height) * Math.min(1, 1 / fit) * (window.devicePixelRatio || 1)) / 100) * 100)) : 0

  const { url, working } = usePreview(source, wired, long, ready)
  const [holding, setHolding] = useState(false)
  const [splitting, setSplitting] = useState<Splitting>(storedSplit)
  const changeSplit = (change: (now: Splitting) => Splitting) =>
    setSplitting((now) => {
      const next = change(now)
      keepSplit(next)
      return next
    })

  // ---- the mask over the picture
  const overlay = useRef<HTMLCanvasElement | null>(null)
  const [strokeTick, setStrokeTick] = useState(0)
  const brushMap = useRef<BrushMap | null>(null)
  const maskKey = part ? JSON.stringify(part.mask) : ''
  useEffect(() => {
    brushMap.current = null
    if (!part || part.mask.kind !== 'brush' || !size) return
    let live = true
    void mapOf(part, size.width, size.height).then((map) => {
      if (live) {
        brushMap.current = map
        setStrokeTick((tick) => tick + 1)
      }
    })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [part?.id, maskKey, size?.width, size?.height])

  const overlayOn = !!part && (showMask || masking)
  useEffect(() => {
    const canvas = overlay.current
    if (!canvas) return
    canvas.width = Math.max(1, shownSize.width)
    canvas.height = Math.max(1, shownSize.height)
    const context = canvas.getContext('2d')!
    context.clearRect(0, 0, canvas.width, canvas.height)
    if (!overlayOn || !part) return
    const colour = maskColour()
    if (part.mask.kind === 'brush') {
      const map = brushMap.current
      if (!map) return
      context.fillStyle = `rgb(${colour.join(',')})`
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.globalCompositeOperation = part.mask.invert ? 'destination-out' : 'destination-in'
      context.drawImage(map.canvas, 0, 0, canvas.width, canvas.height)
      context.globalCompositeOperation = 'source-over'
      return
    }
    const byDepth = part.mask.kind === 'depth' && depth?.state === 'ready' ? depth : null
    const grid = byDepth ?? sourcePixels ?? { width: 160, height: Math.max(1, Math.round((160 * shownSize.height) / Math.max(1, shownSize.width))) }
    const values = plane(part.mask, grid.width, grid.height, byDepth ? byDepth.values : part.mask.kind === 'luminance' && sourcePixels ? lumaOf(sourcePixels) : null)
    const small = document.createElement('canvas')
    paintPlane(small, values, grid.width, grid.height, colour)
    context.imageSmoothingEnabled = true
    context.drawImage(small, 0, 0, canvas.width, canvas.height)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overlayOn, maskKey, strokeTick, shownSize.width, shownSize.height, sourcePixels, depth])

  // ---- the pointer on the picture
  const frame = useRef<HTMLDivElement | null>(null)
  const drag = useRef<Drag | null>(null)
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null)
  const where = (event: PointerEvent): Point => {
    const box = frame.current!.getBoundingClientRect()
    return [Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)), Math.min(1, Math.max(0, (event.clientY - box.top) / box.height))]
  }
  const brushing = !!part && part.mask.kind === 'brush' && !picking
  // The glow's point shows while Light is open and the glow is on; it takes the pointer near it,
  // and anywhere when no part is chosen.
  const lightOpen = useAdjust((state) => !!state.sections.light)
  const glowStrength = numberOf(stack, 'glow', 'strength')
  const glowAt: Point = [numberOf(stack, 'glow', 'x'), numberOf(stack, 'glow', 'y')]
  const glowShown = lightOpen && glowStrength > 0 && !picking && !!size
  const [glowDragging, setGlowDragging] = useState(false)
  const gradient = part && part.mask.kind === 'gradient' && !picking ? part : null
  // Depth of field's focus, and its gradient when it goes by one, show while Light is open.
  const dofShown = lightOpen && numberOf(stack, 'depth_of_field', 'amount') > 0 && !!size && picking !== 'dof_gradient'
  const dofFocus = settingOf<Point>(stack, 'depth_of_field', 'focus')
  const dofGradient = settingOf<string>(stack, 'depth_of_field', 'source') === 'gradient'

  const pick = async (at: Point) => {
    const state = useAdjust.getState()
    state.setPicking(null)
    if (picking === 'focus') {
      state.apply(withStep(state.stack, 'depth_of_field', { focus: [roundPoint(at[0]), roundPoint(at[1])] }))
      return
    }
    if (picking === 'grey') {
      try {
        const { temperature, tint } = await api.adjustNeutral(state.source, wire(state.stack), at[0], at[1])
        const now = useAdjust.getState()
        now.apply(withStep(now.stack, 'white_balance', { temperature, tint }))
      } catch (error) {
        useStore.setState({ error: said(error) })
      }
      return
    }
    const shown = state.shown
    if (!shown) return
    const x = Math.min(shown.width - 1, Math.floor(at[0] * shown.width))
    const y = Math.min(shown.height - 1, Math.floor(at[1] * shown.height))
    const index = (y * shown.width + x) * 4
    const range = rangeAt(hueOf(shown.data[index], shown.data[index + 1], shown.data[index + 2]))
    if (!state.sections.colour) state.toggleSection('colour')
    state.setFlash(null)
    window.setTimeout(() => useAdjust.getState().setFlash(range), 0)
  }

  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !frame.current) return
    const at = where(event)
    if (picking === 'dof_gradient') {
      // Drawn as a drag: sharp-near where it starts, far where it ends.
      event.currentTarget.setPointerCapture(event.pointerId)
      useAdjust.getState().begin()
      drag.current = { kind: 'dof', start: at }
      return
    }
    if (picking) {
      void pick(at)
      return
    }
    const state = useAdjust.getState()
    if (glowShown) {
      const box = frame.current.getBoundingClientRect()
      const near = Math.hypot((at[0] - glowAt[0]) * box.width, (at[1] - glowAt[1]) * box.height) <= GLOW_GRAB
      if (near || !part) {
        event.currentTarget.setPointerCapture(event.pointerId)
        state.begin()
        drag.current = { kind: 'glow' }
        setGlowDragging(true)
        if (!near) state.live(withStep(state.stack, 'glow', { x: roundPoint(at[0]), y: roundPoint(at[1]) }))
        return
      }
    }
    if (brushing && brushMap.current && part) {
      event.currentTarget.setPointerCapture(event.pointerId)
      const map = brushMap.current
      const point: Point = [at[0] * map.canvas.width, at[1] * map.canvas.height]
      const radius = (state.size / 2) * (map.canvas.width / frame.current.getBoundingClientRect().width)
      map.dab(point[0], point[1], radius, state.soft, state.tool === 'erase')
      drag.current = { kind: 'brush', map, last: point }
      state.setMasking(true)
      setStrokeTick((tick) => tick + 1)
      return
    }
    if (gradient && gradient.mask.kind === 'gradient') {
      event.currentTarget.setPointerCapture(event.pointerId)
      const box = frame.current.getBoundingClientRect()
      const mask = gradient.mask
      const px = (point: Point) => [point[0] * box.width, point[1] * box.height]
      const [cx, cy] = [at[0] * box.width, at[1] * box.height]
      const near = (point: Point) => Math.hypot(px(point)[0] - cx, px(point)[1] - cy) <= 10
      const mid: Point = [(mask.from[0] + mask.to[0]) / 2, (mask.from[1] + mask.to[1]) / 2]
      // Distance to the middle line: across the gradient's direction through its middle.
      const [dx, dy] = [(mask.to[0] - mask.from[0]) * box.width, (mask.to[1] - mask.from[1]) * box.height]
      const length = Math.hypot(dx, dy) || 1
      const along = Math.abs(((cx - px(mid)[0]) * dx + (cy - px(mid)[1]) * dy) / length)
      const end = near(mask.from) ? 'from' : near(mask.to) ? 'to' : along <= 6 ? 'both' : 'new'
      state.begin()
      state.setMasking(true)
      drag.current = { kind: 'gradient', end, start: at, mask, moved: false }
    }
  }

  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (brushing && frame.current) {
      const box = frame.current.getBoundingClientRect()
      setPointer({ x: event.clientX - box.left, y: event.clientY - box.top })
    }
    const held = drag.current
    if (!held || !frame.current) return
    const at = where(event)
    const state = useAdjust.getState()
    if (held.kind === 'brush') {
      const point: Point = [at[0] * held.map.canvas.width, at[1] * held.map.canvas.height]
      const radius = (state.size / 2) * (held.map.canvas.width / frame.current.getBoundingClientRect().width)
      held.map.line(held.last, point, radius, state.soft, state.tool === 'erase')
      held.last = point
      setStrokeTick((tick) => tick + 1)
      return
    }
    if (held.kind === 'glow') {
      state.live(withStep(state.stack, 'glow', { x: roundPoint(at[0]), y: roundPoint(at[1]) }))
      return
    }
    if (held.kind === 'dof') {
      // A gradient of no length is never sent.
      if (Math.abs(at[0] - held.start[0]) < 0.002 && Math.abs(at[1] - held.start[1]) < 0.002) return
      state.live(withStep(state.stack, 'depth_of_field', { from: [roundPoint(held.start[0]), roundPoint(held.start[1])], to: [roundPoint(at[0]), roundPoint(at[1])] }))
      return
    }
    if (!part) return
    const box = frame.current.getBoundingClientRect()
    if (!held.moved && Math.hypot((at[0] - held.start[0]) * box.width, (at[1] - held.start[1]) * box.height) < 3) return
    held.moved = true
    const shift: Point = [at[0] - held.start[0], at[1] - held.start[1]]
    const moved = (point: Point): Point => [Math.min(1, Math.max(0, point[0] + shift[0])), Math.min(1, Math.max(0, point[1] + shift[1]))]
    const round = (point: Point): Point => [Math.round(point[0] * 10000) / 10000, Math.round(point[1] * 10000) / 10000]
    const next =
      held.end === 'new'
        ? { from: round(held.start), to: round(at) }
        : held.end === 'from'
          ? { from: round(moved(held.mask.from)) }
          : held.end === 'to'
            ? { to: round(moved(held.mask.to)) }
            : { from: round(moved(held.mask.from)), to: round(moved(held.mask.to)) }
    const candidate = { ...held.mask, ...next }
    // A gradient of no length is never sent.
    if (Math.abs(candidate.from[0] - candidate.to[0]) < 0.002 && Math.abs(candidate.from[1] - candidate.to[1]) < 0.002) return
    state.live(withMask(state.stack, part.id, next))
  }

  const up = () => {
    const held = drag.current
    drag.current = null
    if (!held) return
    const state = useAdjust.getState()
    if (held.kind === 'glow') {
      setGlowDragging(false)
      state.end()
      return
    }
    if (held.kind === 'dof') {
      state.setPicking(null)
      state.end()
      return
    }
    state.setMasking(false)
    if (held.kind === 'brush' && part) {
      // A stroke is one undo step; the map goes out now, not during it.
      const map = mapPainted(part.id)
      state.apply(withMask(state.stack, part.id, { map }))
      return
    }
    state.end()
  }

  const clearBrush = () => {
    if (!part || !brushMap.current) return
    brushMap.current.clear()
    const state = useAdjust.getState()
    state.apply(withMask(state.stack, part.id, { map: mapPainted(part.id) }))
    setStrokeTick((tick) => tick + 1)
  }

  // ---- keys
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (typing(event.target) || document.querySelector('[role="dialog"]')) return
      const state = useAdjust.getState()
      const control = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()
      if (control && key === 'z') {
        event.preventDefault()
        if (event.shiftKey) state.redo()
        else state.undo()
      } else if (control && key === 'y') {
        event.preventDefault()
        state.redo()
      } else if (control || event.altKey) {
        return
      } else if (event.key === '\\') {
        event.preventDefault()
        if (!event.repeat) setHolding(true)
      } else if (key === 's') {
        event.preventDefault()
        changeSplit((now) => ({ ...now, on: !now.on }))
      } else if (event.key === 'Escape') {
        if (state.picking) state.setPicking(null)
      } else if (key === 'm' && state.chosen) {
        state.setShowMask(!state.showMask)
      } else if (state.stack.parts.find((entry) => entry.id === state.chosen)?.mask.kind === 'brush') {
        if (key === 'b') state.setTool('brush')
        else if (key === 'e') state.setTool('erase')
        else if (event.key === '[') state.setSize(state.size - Math.max(2, state.size * 0.1))
        else if (event.key === ']') state.setSize(state.size + Math.max(2, state.size * 0.1))
      }
    }
    const onUp = (event: KeyboardEvent) => {
      if (event.key === '\\') setHolding(false)
    }
    const onBlur = () => setHolding(false)
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  // ---- keep
  const differs = ready && !same(stack, opened)
  const canKeep = differs && changes(stack)
  const keep = async () => {
    if (!canKeep) return
    const state = useAdjust.getState()
    try {
      // The look's name goes with it only while the look is unchanged (handoff 25).
      const look = state.look && same(state.look.stack, state.stack) ? state.look.name : ''
      const { tray } = await api.adjustKeep(picture.id, state.source, wire(state.stack), look)
      const notice = lettered ? t('Kept. Its lettering is not on the new version yet.') : t('Kept.')
      useStore.setState({
        tray,
        error: '',
        unkept: '',
        kept: useStore.getState().kept + 1,
        notice,
        noticeUndo: lettered ? { notice, label: t('Open Letter'), run: () => useStore.getState().openLetter(picture.id) } : null,
      })
    } catch (error) {
      useStore.setState({ error: said(error) })
    }
  }

  useUnkept(t('Adjust has changes you have not kept'), differs ? wired : '')
  useToolBar({
    seed: String(picture.params.seed ?? ''),
    size: useVersionSize(picture, picture?.clean),
    undo: () => useAdjust.getState().undo(),
    redo: () => useAdjust.getState().redo(),
    canUndo,
    canRedo,
    undoHint: t('Undo (Ctrl+Z)'),
    redoHint: t('Redo (Ctrl+Shift+Z)'),
    keep: () => void keep(),
    canKeep,
    keepHint: t('Keep this: it takes the place of this picture in the tray'),
    close: () => useStore.getState().closeFix(),
  })

  const shownUrl = holding || !url ? api.imageUrl(source, 'full') : url
  // Holding shows the picture whole, Split or not.
  const showSplit = splitting.on && !holding
  const gradientLines = gradient && gradient.mask.kind === 'gradient' && shownSize.width ? lines(gradient.mask, shownSize) : null
  // The reach as the core spreads it (adjust.glow_sigma), on the picture as shown.
  const glowReach =
    glowShown && size && shownSize.width ? (0.05 + (numberOf(stack, 'glow', 'reach') / 100) * 0.6) * (Math.hypot(size.width, size.height) / 2) * (shownSize.width / size.width) : 0

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col bg-canvas">
        <div ref={area} className="relative flex min-h-0 flex-1 items-center justify-center p-3">
          {size && shownSize.width > 0 ? (
            <div
              ref={frame}
              className={cn('relative shrink-0 touch-none select-none', picking ? 'cursor-crosshair' : glowDragging ? 'cursor-grabbing' : brushing ? 'cursor-none' : gradient ? 'cursor-crosshair' : '')}
              style={{ width: shownSize.width, height: shownSize.height }}
              onPointerDown={down}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={up}
              onPointerLeave={() => setPointer(null)}
            >
              {showSplit && url ? (
                // Only the line takes the pointer: every tool still works over the whole frame.
                <div className="pointer-events-none absolute inset-0 flex">
                  <SplitView
                    before={api.imageUrl(source, 'full')}
                    after={url}
                    at={splitting.at}
                    onAt={(at) => changeSplit((now) => ({ ...now, at }))}
                    leftTag={graded?.from ? t('Before · as it was kept') : t('Before · the picture')}
                    rightTag={t('After · your changes')}
                  />
                </div>
              ) : (
                <img src={shownUrl} alt="" draggable={false} className="absolute inset-0 h-full w-full" style={{ imageRendering: crisp(fit) }} />
              )}
              <canvas ref={overlay} className="pointer-events-none absolute inset-0 h-full w-full opacity-[0.42]" />
              {gradientLines && (
                <svg className="pointer-events-none absolute inset-0 overflow-hidden" width={shownSize.width} height={shownSize.height}>
                  <g stroke="hsl(var(--foreground))" strokeWidth="1.5">
                    <path d={gradientLines.from} />
                    <path d={gradientLines.to} />
                    <path d={gradientLines.mid} strokeDasharray="6 5" strokeOpacity=".7" />
                  </g>
                  <circle cx={gradientLines.a[0]} cy={gradientLines.a[1]} r="5" fill="hsl(var(--foreground))" />
                  <circle cx={gradientLines.b[0]} cy={gradientLines.b[1]} r="5" fill="hsl(var(--card))" stroke="hsl(var(--foreground))" strokeWidth="1.5" />
                </svg>
              )}
              {glowShown && (
                <>
                  <svg className="pointer-events-none absolute inset-0 overflow-hidden" width={shownSize.width} height={shownSize.height}>
                    <circle cx={glowAt[0] * shownSize.width} cy={glowAt[1] * shownSize.height} r={glowReach} fill="none" stroke="hsl(var(--foreground))" strokeWidth="1.5" strokeDasharray="6 5" strokeOpacity=".5" />
                  </svg>
                  <span
                    aria-hidden="true"
                    className={cn('absolute size-[14px] rounded-full border-[1.5px] border-foreground bg-card', glowDragging ? 'cursor-grabbing' : 'cursor-grab')}
                    style={{ left: glowAt[0] * shownSize.width - 7, top: glowAt[1] * shownSize.height - 7 }}
                  />
                </>
              )}
              {dofShown && (
                <svg data-testid="dof-focus" className="pointer-events-none absolute inset-0 overflow-hidden" width={shownSize.width} height={shownSize.height}>
                  {dofGradient && (
                    <line
                      x1={settingOf<Point>(stack, 'depth_of_field', 'from')[0] * shownSize.width}
                      y1={settingOf<Point>(stack, 'depth_of_field', 'from')[1] * shownSize.height}
                      x2={settingOf<Point>(stack, 'depth_of_field', 'to')[0] * shownSize.width}
                      y2={settingOf<Point>(stack, 'depth_of_field', 'to')[1] * shownSize.height}
                      stroke="hsl(var(--foreground))"
                      strokeWidth="1.5"
                      strokeDasharray="6 5"
                      strokeOpacity=".6"
                    />
                  )}
                  <g stroke="hsl(var(--foreground))" strokeWidth="1.5" fill="none" transform={`translate(${dofFocus[0] * shownSize.width} ${dofFocus[1] * shownSize.height})`}>
                    <circle r="9" />
                    <path d="M-15 0h8M7 0h8M0 -15v8M0 7v8" />
                  </g>
                </svg>
              )}
              {brushing && pointer && (
                <span
                  className="pointer-events-none absolute rounded-full"
                  style={{
                    left: pointer.x - brushSize / 2,
                    top: pointer.y - brushSize / 2,
                    width: brushSize,
                    height: brushSize,
                    boxShadow: `0 0 0 1.5px hsl(var(--foreground)), inset 0 0 0 ${Math.round((brushSize / 2) * (soft / 100))}px hsl(var(--foreground) / .18)`,
                  }}
                />
              )}
              {working && (
                <span className={cn('absolute right-2 rounded bg-[hsl(var(--canvas)/0.85)] px-1.5 text-[11px] text-muted-foreground', showSplit ? 'top-9' : 'top-2')}>{t('Working…')}</span>
              )}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{t('Opening the picture…')}</p>
          )}
          {size && <SizeChip width={size.width} height={size.height} scale={fit} className="absolute bottom-1 right-3" />}
        </div>
        <div className="flex shrink-0 flex-col items-center gap-2 px-3 pb-3">
          {part && part.mask.kind === 'brush' && <BrushBar part={part} onClear={clearBrush} />}
          <div className="flex flex-wrap items-center justify-center gap-2.5 text-xs">
            <button
              type="button"
              className={QUIET}
              title={t('Or hold the \\ key')}
              onPointerDown={() => setHolding(true)}
              onPointerUp={() => setHolding(false)}
              onPointerLeave={() => setHolding(false)}
            >
              {t('Hold to see the picture')}</button>
            <span role="group" aria-label={t('How the picture is shown')} className="flex items-center gap-1">
              <span className="flex rounded-md border border-input p-0.5">
                {[false, true].map((on) => (
                  <button
                    key={String(on)}
                    type="button"
                    aria-pressed={splitting.on === on}
                    onClick={() => splitting.on !== on && changeSplit((now) => ({ ...now, on }))}
                    className={cn(
                      'flex h-6 items-center rounded-[4px] px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
                      splitting.on === on ? 'bg-accent font-semibold' : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {on ? t('Split') : t('Whole')}
                  </button>
                ))}
              </span>
              <kbd className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-[4px] border border-input px-1 font-sans text-xs text-muted-foreground">S</kbd>
            </span>
            <span className="text-[11px] text-muted-foreground">
              {t('or hold \\ · the preview is worked out on a smaller copy; Keep makes it at full size.')}</span>
          </div>
        </div>
      </div>
      <aside className="scroll-thin flex w-[360px] shrink-0 flex-col gap-2 overflow-y-auto border-l bg-card px-3.5 py-3">
        <LookRow />
        {lettered && <p className="rounded-md bg-secondary px-2.5 py-2 text-[11px] leading-snug text-muted-foreground">{LETTERED}</p>}
        {SECTIONS.map((section) => (
          <SectionBox key={section.id} section={section} />
        ))}
        <AddonsBox />
        <Parts size={size} />
      </aside>
    </div>
  )
}

/** The lines of a gradient over the picture: across its direction at each end and the middle. */
function lines(mask: GradientMask, shown: { width: number; height: number }) {
  const a: Point = [mask.from[0] * shown.width, mask.from[1] * shown.height]
  const b: Point = [mask.to[0] * shown.width, mask.to[1] * shown.height]
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const length = Math.hypot(dx, dy) || 1
  const across: Point = [(-dy / length) * (shown.width + shown.height), (dx / length) * (shown.width + shown.height)]
  const line = (point: Point) => `M${point[0] - across[0]} ${point[1] - across[1]}L${point[0] + across[0]} ${point[1] + across[1]}`
  return { a, b, from: line(a), to: line(b), mid: line([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]) }
}
