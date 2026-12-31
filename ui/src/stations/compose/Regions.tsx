import { Button, ICON_GHOST, QUIET_LINK, SMALL_OUTLINE } from '@/components/ui/button'
import { WordsField } from '@/components/WordsField'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { ArrowLeft, Brush, ChevronDown, Columns2, Eraser, Grid2x2, Loader2, PersonStanding, Plus, RotateCcw, Rows2, X } from 'lucide-react'

import { api } from '@/api'
import { HintScope, HintNote, Hinted } from '@/components/Hint'
import { Slider, SliderField, Switch } from '@/components/ui/controls'
import {
  DIT,
  FLOOR,
  MAX_WORDS,
  MOST_PARTS,
  NO_STRENGTH,
  areaPercents,
  equalShares,
  familyName,
  gridLine,
  gridPercents,
  isEqual,
  layoutOf,
  namesOf,
  newRegions,
  paintedShares,
  partProblem,
  percents,
  regionColor,
  splitLine,
} from '@/lib/regions'
import {
  LEAST_PAINTED,
  drawMap,
  emptyMap,
  encodeMap,
  mapFromSplit,
  mapSize,
  partCounts,
  readMap,
  rememberShares,
  resizeMap,
  type PaintMap,
} from '@/lib/paintmap'
import { cardTitle } from '@/lib/tokens'
import { hasLora } from '@/lib/loras'
import { keyOf } from '@/lib/keyOf'
import { cn } from '@/lib/utils'
import { GOING_ON, familyOf, useStore } from '@/store'
import type { RegionLayout, Regions } from '@/types'
import { t } from '@/lib/i18n'
import { countLine, describesPerson, missingCount, withPeople } from '@/lib/people'
import { BlockHead, BlockOpen, Fold } from './PanelBlock'

/* Regions on Compose: the `Regions` block of the request panel, and the
 * editor that opens over the card grid as a guide does. Everything applies at once. */

/** A button of the bar over the frame; the one in force is told by `aria-pressed`. */
const CHIP = cn(SMALL_OUTLINE, 'font-normal text-muted-foreground')
const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-placeholder focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

/** The ways to split, by Regional Prompter's own names. Columns and rows are one layout, `bands`, either way round. */
const KINDS: { layout: RegionLayout; across?: boolean; label: string; Icon: typeof Columns2 }[] = [
  { layout: 'bands', across: true, label: t('Columns'), Icon: Columns2 },
  { layout: 'bands', across: false, label: t('Rows'), Icon: Rows2 },
  { layout: 'grid', label: t('Grid 2 × 2'), Icon: Grid2x2 },
  { layout: 'paint', label: t('Mask'), Icon: Brush },
]
const GRID_LIMITS = [10, 90]
const BRUSH = { min: 8, max: 200, start: 48 }
const MOST_STROKES = 50

/** A part's number in a round badge of its colour. */
export function Badge({ index, size = 20 }: { index: number; size?: number }) {
  return (
    <span
      aria-hidden
      className="flex shrink-0 items-center justify-center rounded-full font-bold leading-none tabular-nums text-[hsl(var(--canvas))]"
      style={{ width: size, height: size, background: regionColor(index), fontSize: 12 }}
    >
      {index + 1}
    </span>
  )
}

/** A painted map read from its text, followed as the text changes; null while it is read. */
function useMap(text: string | undefined) {
  const [map, setMap] = useState<{ text: string; map: PaintMap } | null>(null)
  useEffect(() => {
    if (!text) return setMap(null)
    let live = true
    readMap(text).then((found) => {
      if (live && found) setMap({ text, map: found })
    })
    return () => {
      live = false
    }
  }, [text])
  return map && map.text === text ? map.map : null
}

/** The split as a small picture: bands, four cells, or the painted map. */
function SplitPicture({ regions }: { regions: Regions }) {
  const layout = layoutOf(regions)
  const map = useMap(layout === 'paint' ? regions.map : undefined)
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (canvas.current && map) drawMap(canvas.current, map, 0.55, 0.55)
  }, [map])
  const box = 'h-[34px] w-[44px] shrink-0 overflow-hidden rounded-[4px] border border-border'
  if (layout === 'paint') return <canvas ref={canvas} aria-hidden className={cn(box, 'block bg-canvas')} />
  if (layout === 'grid') {
    const [left, top] = gridPercents(regions)
    return (
      <span aria-hidden className={cn(box, 'grid gap-[2px]')} style={{ gridTemplateColumns: `${left}fr ${100 - left}fr`, gridTemplateRows: `${top}fr ${100 - top}fr` }}>
        {[0, 1, 2, 3].map((index) => (
          <span key={index} style={{ background: regionColor(index, 0.35), borderTop: `2px solid ${regionColor(index)}` }} />
        ))}
      </span>
    )
  }
  const shares = percents(regions.ratios)
  return (
    <span aria-hidden className={cn(box, 'flex gap-[2px]', !regions.across && 'flex-col')}>
      {shares.map((share, index) => (
        <span
          key={index}
          style={{
            flexGrow: share,
            flexBasis: 0,
            background: regionColor(index, 0.35),
            [regions.across ? 'borderTop' : 'borderLeft']: `2px solid ${regionColor(index)}`,
          }}
        />
      ))}
    </span>
  )
}

/** Whether the request holds a reference that does not go with regions. */
const otherRefs = (refs: { kind: string }[]) => refs.some((pick) => pick.kind !== 'pose')

/** The regions as they were before a change of them, with what was typed or moved since kept. */
function regionsBack(now: Regions | undefined, was: Regions | undefined, made: Regions | undefined): Regions | undefined {
  const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)
  if (!now || !was || !made || now.prompts.length !== made.prompts.length) return was
  const back = { ...now } as Record<string, unknown>
  for (const key of new Set([...Object.keys(was), ...Object.keys(made)]) as Set<keyof Regions>) {
    const [a, b, c] = [was[key], made[key], now[key]]
    if (same(b, c)) back[key] = a
    else if (Array.isArray(a) && Array.isArray(b) && Array.isArray(c)) back[key] = key === 'prompts' || key === 'negatives' || key === 'cards' ? a.map((one, index) => (same(b[index], c[index]) ? one : c[index])) : a.length === c.length ? c : a
  }
  return back as unknown as Regions
}

/** Show a notice with `Undo` that gives back the regions as they were. */
function noticeWithUndo(notice: string, before: Regions | undefined) {
  const made = useStore.getState().request?.regions
  useStore.setState({
    error: '',
    notice,
    noticeUndo: { notice, run: () => useStore.setState({ request: { ...useStore.getState().request!, regions: regionsBack(useStore.getState().request?.regions, before, made) }, notice: '', noticeUndo: null }) },
  })
}

/** The regions with `count` parts: words, negatives and cards kept by position, new parts empty. */
function withCount(regions: Regions, count: number): Regions {
  const fit = <T,>(list: T[], fill: T) => Array.from({ length: count }, (_, index) => (index < list.length ? list[index] : fill))
  return {
    ...regions,
    prompts: fit(regions.prompts, ''),
    negatives: fit(regions.negatives, ''),
    ...(regions.cards ? { cards: fit(regions.cards, []) } : {}),
  }
}

/** The parts after `count` that had words or cards, by number: what a notice names as taken out. */
function lostParts(regions: Regions, count: number) {
  return regions.prompts
    .map((_, index) => index)
    .filter((index) => index >= count && (regions.prompts[index]?.trim() || regions.negatives[index]?.trim() || regions.cards?.[index]?.length))
}

const takenOut = (gone: number[]) => (gone.length === 1 ? t('Region {0} taken out.', gone[0] + 1) : t('Regions {0} taken out.', gone.map((index) => index + 1).join(', ')))

/** The `Regions` block of the request panel, after the guides. */
export function RegionsBlock({ open, onOpen, onClose }: { open: boolean; onOpen: () => void; onClose: () => void }) {
  const regions = useStore((state) => state.request?.regions)
  const refs = useStore((state) => state.request?.refs) ?? []
  const goingOn = useStore((state) => !!state.request?.switch)
  const { takeRegionsOff } = useStore.getState()
  // A painted map that came from elsewhere (a recipe, the server) is read once for the check
  // of its parts; the request is drawn again when it is.
  const map = regions?.layout === 'paint' ? regions.map : undefined
  useEffect(() => {
    if (!map || paintedShares.has(map)) return
    readMap(map).then(() => {
      const now = useStore.getState().request
      if (now?.regions?.map === map) useStore.setState({ request: { ...now } })
    })
  }, [map])
  const family = useStore(familyOf)
  const never = !!family && !DIT.has(family)
  if (!regions) {
    const blocked = otherRefs(refs) || goingOn
    return (
      <div className="flex flex-col gap-1">
        {/* The whole row opens the place where it is switched on: a look at it changes nothing. */}
        <BlockOpen
          label={t('Regional Prompter')}
          count={t('off')}
          action={t('Open Regional Prompter')}
          note={never ? t('not with this model') : undefined}
          why={never ? t('Regional Prompter does not work with this model.') : blocked ? (goingOn ? GOING_ON : t('Regions work only with a Pose reference. Remove the other references first.')) : undefined}
          onClick={onOpen}
        />
        {blocked && !never && (
          <p className="text-xs leading-snug text-muted-foreground">
            {goingOn ? GOING_ON : t('Regions work only with a Pose reference. Remove the other references first.')}
          </p>
        )}
      </div>
    )
  }
  const count = regions.prompts.length
  return (
    <div className="flex flex-col gap-1.5">
      <BlockHead label={t('Regional Prompter')} count={`${count}/${MOST_PARTS}`} />
      <div className={cn('flex items-center gap-2 rounded-lg border bg-background p-1.5', open ? 'border-foreground/60' : 'border-border')}>
        <button
          type="button"
          onClick={onOpen}
          aria-label={t('Open the regions: {0}', splitLine(regions))}
          className="flex min-w-0 flex-1 items-center gap-2 rounded text-left outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
        >
          {!open && <SplitPicture regions={regions} />}
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-sm font-semibold tabular-nums">{splitLine(regions)}</span>
            {/* One line while the editor is open: the prompts are there. */}
            {!open && <span className="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap text-xs text-muted-foreground">
              {regions.prompts.map((words, index) => (
                <span key={index} className="flex min-w-0 shrink items-center gap-1">
                  <Badge index={index} size={16} />
                  <span className="truncate">{words.trim() || t('no prompt')}</span>
                </span>
              ))}
            </span>}
          </span>
        </button>
        <button
          type="button"
          aria-label={t('Remove regions')}
          title={t('Remove regions: one prompt for the whole frame')}
          onClick={takeRegionsOff}
          className={ICON_GHOST}
        >
          <X aria-hidden />
        </button>
        <button
          type="button"
          aria-label={open ? t('Close the regions') : t('Open the regions')}
          aria-expanded={open}
          onClick={open ? onClose : onOpen}
          className={ICON_GHOST}
        >
          <ChevronDown className={cn('size-4 transition-transform', open && 'rotate-180')} aria-hidden />
        </button>
      </div>
    </div>
  )
}

/** The size of an element, followed as it changes. `there`: whether it is on the page yet. */
function useBox<T extends HTMLElement>(there: boolean) {
  const ref = useRef<T>(null)
  const [box, setBox] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => setBox({ width: entry.contentRect.width, height: entry.contentRect.height }))
    observer.observe(element)
    return () => observer.disconnect()
  }, [there])
  return [ref, box] as const
}

/** A disc of `value` painted on a map. */
function stamp(map: PaintMap, cx: number, cy: number, radius: number, value: number) {
  const r2 = radius * radius
  for (let y = Math.max(0, Math.floor(cy - radius)); y <= Math.min(map.height - 1, Math.ceil(cy + radius)); y++)
    for (let x = Math.max(0, Math.floor(cx - radius)); x <= Math.min(map.width - 1, Math.ceil(cx + radius)); x++) {
      const dx = x + 0.5 - cx
      const dy = y + 0.5 - cy
      if (dx * dx + dy * dy <= r2) map.data[y * map.width + x] = value
    }
}

/** The regions open in the middle column: the frame with its parts at the left, each part's
 * words in a column at the right. Every change applies at once; there is no Apply. */
export function RegionEditor({ onBack, whole }: { onBack: () => void; /** The main prompt with its styles, as it will be. */ whole: string }) {
  const regions = useStore((state) => state.request?.regions)
  const width = useStore((state) => state.request?.width ?? 1)
  const height = useStore((state) => state.request?.height ?? 1)
  const pose = useStore((state) => state.request?.refs.find((pick) => pick.kind === 'pose'))
  const family = useStore((state) => familyOf(state))
  const sampling = useStore((state) => state.request?.sampling)
  const fields = useStore((state) => state.options?.descriptions?.fields)
  const prompt = useStore((state) => state.request?.prompt ?? '')
  const overResults = useStore((state) => state.middle === 'results')
  const { setRegions, setRequest } = useStore.getState()
  const [area, box] = useBox<HTMLDivElement>(!!regions)
  const frame = useRef<HTMLDivElement>(null)
  const words = useRef<(HTMLTextAreaElement | null)[]>([])
  const [dragging, setDragging] = useState<number | 'x' | 'y' | 'both' | null>(null)
  // The grip being dragged, read by the pointer's moves before the page has drawn it.
  const drag = useRef<number | 'x' | 'y' | 'both' | null>(null)
  const [againstOpen, setAgainstOpen] = useState<boolean[]>([])
  // The regions whose prompt was left: only those are marked while empty, none at opening.
  const [visited, setVisited] = useState<boolean[]>([])

  // Paint: the map as it is painted, the part being painted, the brush, the strokes to undo.
  const [paint, setPaint] = useState<PaintMap | null>(null)
  const sent = useRef('')
  const [current, setCurrent] = useState(0)
  const [erasing, setErasing] = useState(false)
  const [brush, setBrush] = useState(BRUSH.start)
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null)
  const undo = useRef<Uint8Array[]>([])
  const redo = useRef<Uint8Array[]>([])
  const stroke = useRef<{ before: Uint8Array; last: [number, number] } | null>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  // From the pose: the bones read, shown under the parts while `Show the pose` is on.
  const [skeleton, setSkeleton] = useState('')
  const [showPose, setShowPose] = useState(false)
  const [poseBusy, setPoseBusy] = useState(false)
  const [poseError, setPoseError] = useState('')
  // A refusal is of the Pose reference it was read from: another one, or none, clears it.
  // The bones are of that one too.
  const posed = useRef(pose?.id)
  useEffect(() => {
    posed.current = pose?.id
    setPoseError('')
    setSkeleton('')
    setShowPose(false)
  }, [pose?.id])

  const layout = regions ? layoutOf(regions) : 'bands'
  const count = regions?.prompts.length ?? 0

  /** The map painted kept in the request: written as the server reads it, its shares remembered. */
  const savePaint = useCallback(async (map: PaintMap) => {
    const text = await encodeMap(map)
    rememberShares(text, map)
    sent.current = text
    const now = useStore.getState().request?.regions
    if (now && layoutOf(now) === 'paint') useStore.getState().setRegions({ ...now, map: text })
  }, [])

  // The map of the request read into the editor, unless it is the one the editor wrote; one of
  // another size (the request's size changed) is fitted to a quarter of the request's.
  const mapText = layout === 'paint' ? regions?.map : undefined
  useEffect(() => {
    if (!mapText) {
      sent.current = ''
      return setPaint(null)
    }
    if (mapText === sent.current) return
    let live = true
    readMap(mapText).then((map) => {
      if (!live || !map) return
      const size = mapSize(width, height)
      const fitted = resizeMap(map, size.width, size.height)
      setPaint(fitted)
      undo.current = []
      redo.current = []
      if (fitted !== map) void savePaint(fitted)
      else sent.current = mapText
    })
    return () => {
      live = false
    }
  }, [mapText, width, height, savePaint])

  useEffect(() => {
    if (canvas.current && paint) drawMap(canvas.current, paint, 0.32, 0.8)
  }, [paint])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      const target = event.target as HTMLElement | null
      const typing = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      if (event.key === 'Escape') {
        if (typing) return target!.blur()
        return onBack()
      }
      if (typing || layout !== 'paint') return
      const key = keyOf(event)
      if ((event.ctrlKey || event.metaKey) && key === 'z') {
        event.preventDefault()
        return event.shiftKey ? redoStroke() : undoStroke()
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (/^[1-4]$/.test(event.key) && Number(event.key) <= count) {
        setCurrent(Number(event.key) - 1)
        setErasing(false)
      } else if (key === 'e') setErasing(true)
      else if (key === '[') setBrush((now) => Math.max(BRUSH.min, Math.round(now / 1.1)))
      else if (key === ']') setBrush((now) => Math.min(BRUSH.max, Math.round(now * 1.1)))
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // The regions taken off while open (`Clear`, `×`): the cards come back. Opened with none, the
  // editor says what they are for and has the button that makes them.
  const had = useRef(!!regions)
  useEffect(() => {
    if (!regions && had.current) onBack()
    had.current = !!regions
  }, [regions, onBack])

  if (!regions)
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex h-[30px] shrink-0 items-center gap-3 px-4 pt-[10px]">
          <button type="button" onClick={onBack} className={SMALL_OUTLINE}>
            <ArrowLeft className="size-3.5" aria-hidden />
            {overResults ? t('Back to the results') : t('Back to the styles')}</button>
          <span className="shrink-0 text-sm font-bold">{t('Regional Prompter')}</span>
        </div>
        <div className="m-auto flex max-w-md flex-col items-center gap-3 p-8 text-center text-sm">
          <SplitPicture regions={newRegions()} />
          <p className="text-muted-foreground">{t('One prompt for the whole frame. Split it to give two to four characters their own prompts.')}</p>
          <Button variant="outline" onClick={() => setRegions(newRegions())}>
            {t('Split the frame')}</Button>
        </div>
      </div>
    )
  const names = namesOf(regions)
  const dit = DIT.has(family)
  const change = (changes: Partial<Regions>) => setRegions({ ...regions, ...changes })
  const setPart = (index: number, key: 'prompts' | 'negatives', text: string) =>
    change({ [key]: regions[key].map((value, place) => (place === index ? text : value)) })

  function undoStroke() {
    const last = undo.current.pop()
    if (!last || !paint) return
    redo.current.push(paint.data.slice())
    const map = { ...paint, data: last }
    setPaint(map)
    void savePaint(map)
  }
  function redoStroke() {
    const next = redo.current.pop()
    if (!next || !paint) return
    undo.current.push(paint.data.slice())
    const map = { ...paint, data: next }
    setPaint(map)
    void savePaint(map)
  }

  /** Another kind of regions: every part's words, negative and cards stay by position. */
  const setLayout = async (next: RegionLayout, across?: boolean) => {
    if (next === layout) {
      if (across !== undefined && across !== regions.across) change({ across })
      return
    }
    const before = regions
    let made: Regions = { ...regions, layout: next, ...(across === undefined ? {} : { across }) }
    const notices: string[] = []
    if (next === 'grid') {
      if (count < 4) {
        const added = Array.from({ length: 4 - count }, (_, index) => count + index + 1)
        notices.push(t('A grid has four regions: {0} added.', added.join(', ')))
      }
      made = { ...withCount(made, 4), ratios: [0.5, 0.5] }
    } else if (next === 'bands') made = { ...made, ratios: equalShares(count) }
    else {
      const size = mapSize(width, height)
      const map = mapFromSplit(regions, size.width, size.height)
      const text = await encodeMap(map)
      rememberShares(text, map)
      made = { ...made, ratios: equalShares(count), map: text }
    }
    if (next !== 'paint') {
      delete made.map
      if (layout === 'paint') notices.unshift(t('The mask is gone.'))
    }
    setRegions(made)
    if (notices.length) noticeWithUndo(notices.join(' '), before)
  }

  const setCount = (next: number) => {
    if (next === count) return
    const before = regions
    const gone = lostParts(regions, next)
    // A region taken out and added again is a new one.
    setVisited((now) => now.slice(0, next))
    const made = withCount(regions, next)
    let painted = Promise.resolve()
    if (layout === 'paint') {
      // The ground of the parts taken out is no part's; a part added has nothing painted yet.
      if (paint && next < count) {
        const map = { ...paint, data: paint.data.map((value) => (value > next ? 0 : value)) }
        undo.current.push(paint.data.slice())
        setPaint(map)
        painted = savePaint(map)
      }
      change({ prompts: made.prompts, negatives: made.negatives, cards: made.cards, ratios: equalShares(next) })
      if (current >= next) setCurrent(0)
    } else change({ ...made, ratios: equalShares(next) })
    // Once the mask is kept: Undo would take it for a change made since, and leave it cut.
    if (gone.length) void painted.then(() => noticeWithUndo(takenOut(gone), before))
  }

  const fromPose = async () => {
    if (!pose) return
    setPoseBusy(true)
    setPoseError('')
    try {
      const answer = await api.regionsFromPose(pose.id, width, height)
      if (posed.current !== pose.id) return // another one is chosen by now
      const before = useStore.getState().request?.regions ?? regions
      await readMap(answer.map)
      const made = withCount({ ...before, layout: 'paint', map: answer.map, ratios: equalShares(answer.figures) }, answer.figures)
      setSkeleton(answer.skeleton)
      setShowPose(true)
      setCurrent(0)
      setRegions(made)
      const notices = [before.map ? t('The pose took the place of the painted mask.') : '', lostParts(before, answer.figures).length ? takenOut(lostParts(before, answer.figures)) : '', answer.note ?? ''].filter(Boolean)
      if (notices.length) noticeWithUndo(notices.join(' '), before)
    } catch (error) {
      setPoseError(error instanceof Error ? error.message : String(error))
    } finally {
      setPoseBusy(false)
    }
  }

  // The frame: the request's shape, as large as the room allows.
  const ratio = width / height
  const frameWidth = Math.max(0, Math.min(box.width, box.height * ratio))
  const frameHeight = frameWidth / ratio
  const shares = percents(regions.ratios)
  const [left, top] = gridPercents(regions)

  /** Where the pointer is in the frame, 0..1 each way. */
  const inFrame = (event: ReactPointerEvent) => {
    const rect = frame.current!.getBoundingClientRect()
    return [(event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height] as const
  }
  const onGripDown = (grip: number | 'x' | 'y' | 'both') => (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = grip
    setDragging(grip)
  }
  /** A band's grip dragged: the share between the two parts beside it moves, in whole percents, none under the floor. */
  const onGripMove = (index: number) => (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current !== index || !frame.current) return
    const [x, y] = inFrame(event)
    const along = regions.across ? x : y
    const start = shares.slice(0, index).reduce((sum, value) => sum + value, 0)
    const pair = shares[index] + shares[index + 1]
    const first = Math.min(pair - FLOOR, Math.max(FLOOR, Math.round(along * 100) - start))
    if (first === shares[index]) return
    const next = [...shares]
    next[index] = first
    next[index + 1] = pair - first
    change({ ratios: next })
  }
  /** A grid's line or cross dragged: its share in whole percents, 10 to 90. */
  const onCrossMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const grip = drag.current
    if ((grip !== 'x' && grip !== 'y' && grip !== 'both') || !frame.current) return
    const [x, y] = inFrame(event)
    const clamp = (value: number) => Math.min(GRID_LIMITS[1], Math.max(GRID_LIMITS[0], Math.round(value * 100)))
    const nextLeft = grip === 'y' ? left : clamp(x)
    const nextTop = grip === 'x' ? top : clamp(y)
    if (nextLeft !== left || nextTop !== top) change({ ratios: [nextLeft / 100, nextTop / 100] })
  }
  const onGripUp = () => {
    drag.current = null
    setDragging(null)
  }

  // Painting: a stroke paints the current part, or ground, and takes it from any other part.
  const radius = brush / 8 // half the brush, at a quarter of the frame's size
  const toMap = (event: ReactPointerEvent): [number, number] => {
    const [x, y] = inFrame(event)
    return [x * (paint?.width ?? 1), y * (paint?.height ?? 1)]
  }
  const value = erasing ? 0 : current + 1
  const onPaintDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!paint || event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    const at = toMap(event)
    stroke.current = { before: paint.data.slice(), last: at }
    stamp(paint, at[0], at[1], radius, value)
    if (canvas.current) drawMap(canvas.current, paint, 0.32, 0.8)
  }
  const onPaintMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const [x, y] = inFrame(event)
    setPointer({ x, y })
    if (!stroke.current || !paint) return
    const at = toMap(event)
    const [fromX, fromY] = stroke.current.last
    const steps = Math.max(1, Math.ceil(Math.hypot(at[0] - fromX, at[1] - fromY) / Math.max(0.5, radius / 2)))
    for (let step = 1; step <= steps; step++) stamp(paint, fromX + ((at[0] - fromX) * step) / steps, fromY + ((at[1] - fromY) * step) / steps, radius, value)
    stroke.current.last = at
    if (canvas.current) drawMap(canvas.current, paint, 0.32, 0.8)
  }
  const onPaintUp = () => {
    const done = stroke.current
    stroke.current = null
    if (!done || !paint) return
    undo.current = [...undo.current, done.before].slice(-MOST_STROKES)
    redo.current = []
    const map = { ...paint, data: paint.data.slice() }
    setPaint(map)
    void savePaint(map)
  }
  const clearPaint = () => {
    if (!paint) return
    const before = regions
    undo.current = [...undo.current, paint.data.slice()].slice(-MOST_STROKES)
    const map = emptyMap(paint.width, paint.height)
    setPaint(map)
    void savePaint(map).then(() => noticeWithUndo(t('Mask cleared.'), before))
  }

  // A painted part's share is its painted area; a grid's, its cell's.
  const painted = paint ? partCounts(paint, count).map((pixels) => pixels / (paint.width * paint.height)) : []
  const partShares = layout === 'paint' ? painted.map((share) => Math.round(share * 100)) : areaPercents(regions)
  // Where each painted part's badge goes: the top-left corner of its bounding box.
  const corners: ([number, number] | null)[] = Array(count).fill(null)
  if (paint)
    for (let y = 0; y < paint.height; y++)
      for (let x = 0; x < paint.width; x++) {
        const part = paint.data[y * paint.width + x] - 1
        if (part < 0 || part >= count) continue
        const now = corners[part]
        corners[part] = now ? [Math.min(now[0], x), Math.min(now[1], y)] : [x, y]
      }

  const missing = missingCount(whole || prompt, regions.prompts)
  const strength = regions.strength ?? 0
  const bound = regions.bound ?? 0
  const until = regions.until ?? 0.4
  let offset = 0
  const bands = shares.map((share, index) => {
    const from = offset
    offset += share
    return { index, from, share }
  })
  const lineUnder = {
    bands: t('Drag the line between regions to resize them. The frame matches the image size, {0} × {1}.', width, height),
    grid: t('Drag the cross to change all region sizes; drag a single line to move only that division. The frame matches the image size, {0} × {1}.', width, height),
    paint: t('Paint where each one is. Ground no region covers has the main prompt only. Keys: 1–4 a region, E erase, [ ] brush size.'),
  }[layout]
  const scale = frameWidth / width

  const partBox = (index: number, text: string, place: CSSProperties) => (
    <button
      key={index}
      type="button"
      tabIndex={-1}
      aria-label={t('{0} region: write its prompt', names[index])}
      onClick={() => words.current[index]?.focus()}
      className="absolute flex items-center justify-center overflow-hidden outline-none"
      style={{ ...place, background: regionColor(index, 0.1) }}
    >
      <span className="absolute left-[10px] top-[10px]">
        <Badge index={index} />
      </span>
      <span className="line-clamp-6 max-h-full overflow-hidden px-6 text-center text-sm leading-snug text-foreground/55">{text}</span>
    </button>
  )

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-h-[30px] shrink-0 items-center gap-3 px-4 pt-[10px]">
        <button type="button" onClick={onBack} className={SMALL_OUTLINE}>
          <ArrowLeft className="size-3.5" aria-hidden />
          {overResults ? t('Back to the results') : t('Back to the styles')}</button>
        <span className="shrink-0 text-sm font-bold tabular-nums">{t('Regional Prompter · {0} {0|region|regions}', count)}</span>
        <span className="min-w-0 text-xs leading-snug text-muted-foreground">
          {t('Main prompt: how many people, the place, what they do together. Region: the looks and pose of one.')}</span>
      </div>
      <div role="toolbar" aria-label={t('Regional Prompter')} className="flex shrink-0 flex-wrap items-center gap-2 px-4 pt-3">
        <div role="group" aria-label={t('How the frame is split')} className="flex shrink-0 items-center gap-1">
          {KINDS.map(({ layout: kind, across, label, Icon }) => {
            const on = layout === kind && (across === undefined || across === (regions.across !== false))
            return (
              <button
                key={label}
                type="button"
                aria-pressed={on}
                disabled={poseBusy}
                onClick={() => void setLayout(kind, across)}
                className={CHIP}
              >
                <Icon className="size-3.5" aria-hidden />
                {label}
              </button>
            )
          })}
        </div>
        {layout !== 'grid' && (
          <>
            <span aria-hidden className="mx-1 h-5 w-px bg-border" />
            <div role="group" aria-label={t('How many regions')} className="flex shrink-0 items-center gap-1">
              <span className="mr-1 text-xs text-muted-foreground">{t('Regions')}</span>
              {[2, 3, 4].map((number) => (
                <button
                  key={number}
                  type="button"
                  aria-pressed={count === number}
                  aria-label={t('{0} {0|region|regions}', number)}
                  disabled={poseBusy}
                  onClick={() => setCount(number)}
                  className={cn(CHIP, 'w-7 px-0 tabular-nums')}
                >
                  {number}
                </button>
              ))}
            </div>
          </>
        )}
        {layout !== 'paint' && (
          <button
            type="button"
            aria-label={t('Make them equal')}
            title={t('Make them equal')}
            disabled={poseBusy || (layout === 'grid' ? left === 50 && top === 50 : isEqual(shares))}
            onClick={() => change({ ratios: layout === 'grid' ? [0.5, 0.5] : equalShares(count) })}
            className={cn(CHIP, 'w-7 px-0 text-foreground')}
          >
            <RotateCcw className="size-3.5" aria-hidden />
          </button>
        )}
        <span aria-hidden className="mx-1 h-5 w-px bg-border" />
        <button
          type="button"
          disabled={!pose || poseBusy}
          title={pose ? t('One region for each figure of the Pose reference') : t('Add a Pose reference first.')}
          onClick={() => void fromPose()}
          className={CHIP}
        >
          {poseBusy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <PersonStanding className="size-3.5" aria-hidden />}
          {t('From the pose')}</button>
      </div>
      <div className="flex min-h-0 flex-1 gap-4 px-4 pb-4 pt-3">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-[10px]">
          {poseError && <p className="shrink-0 text-xs text-destructive">{poseError}</p>}
          {layout === 'paint' && (
            <div role="toolbar" aria-label={t('Mask brush')} className="flex min-h-[30px] shrink-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-xs text-muted-foreground">{t('Mask brush')}</span>
              {regions.prompts.map((_, index) => {
                const on = !erasing && current === index
                return (
                  <button
                    key={index}
                    type="button"
                    aria-pressed={on}
                    aria-label={t('Paint region {0}', index + 1)}
                    onClick={() => {
                      setCurrent(index)
                      setErasing(false)
                    }}
                    className="flex size-[26px] shrink-0 items-center justify-center rounded-full text-xs font-bold tabular-nums text-[hsl(var(--canvas))] outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
                    style={{ background: regionColor(index), boxShadow: on ? '0 0 0 2px hsl(var(--background)), 0 0 0 4px hsl(var(--chosen))' : undefined }}
                  >
                    {index + 1}
                  </button>
                )
              })}
              <button type="button" aria-pressed={erasing} onClick={() => setErasing(true)} className={CHIP}>
                <Eraser className="size-3.5" aria-hidden />
                {t('Erase')}</button>
              <span aria-hidden className="mx-1 h-5 w-px bg-border" />
              <label className="flex items-center gap-2 whitespace-nowrap text-xs text-muted-foreground">
                {t('Size')}<Slider
                  min={BRUSH.min}
                  max={BRUSH.max}
                  value={[brush]}
                  onValueChange={([size]) => setBrush(size)}
                  label={t('Brush size')}
                  className="w-28"
                />
                <span className="w-12 tabular-nums text-foreground">{brush} {' '}{t('px')}</span>
              </label>
              <span aria-hidden className="mx-1 h-5 w-px bg-border" />
              {skeleton && (
                <label className="flex items-center gap-2 whitespace-nowrap text-xs text-muted-foreground">
                  {t('Show the pose')}<Switch checked={showPose} onCheckedChange={setShowPose} aria-label={t('Show the pose')} />
                </label>
              )}
              <button type="button" onClick={clearPaint} className={cn(QUIET_LINK, 'whitespace-nowrap')}>
                {t('Clear the mask')}</button>
            </div>
          )}
          <div ref={area} className="flex min-h-0 flex-1 items-center justify-center">
            <div
              ref={frame}
              className={cn(
                'relative shrink-0 overflow-hidden rounded-[6px] border border-border bg-canvas',
                dragging !== null && typeof dragging === 'number' && (regions.across ? 'cursor-ew-resize' : 'cursor-ns-resize'),
                layout === 'paint' && 'cursor-none touch-none',
              )}
              style={{ width: frameWidth, height: frameHeight }}
              onPointerDown={layout === 'paint' ? onPaintDown : undefined}
              onPointerMove={layout === 'paint' ? onPaintMove : undefined}
              onPointerUp={layout === 'paint' ? onPaintUp : undefined}
              onPointerCancel={layout === 'paint' ? onPaintUp : undefined}
              onPointerLeave={layout === 'paint' ? () => setPointer(null) : undefined}
            >
              {layout === 'bands' &&
                bands.map(({ index, from, share }) =>
                  partBox(
                    index,
                    regions.prompts[index],
                    regions.across
                      ? { left: `${from}%`, width: `${share}%`, top: 0, bottom: 0, borderTop: `3px solid ${regionColor(index)}` }
                      : { top: `${from}%`, height: `${share}%`, left: 0, right: 0, borderLeft: `3px solid ${regionColor(index)}` },
                  ),
                )}
              {layout === 'bands' &&
                bands.slice(1).map(({ index, from }) => {
                  const grip = index - 1
                  return (
                    <div
                      key={`grip-${grip}`}
                      role="separator"
                      aria-orientation={regions.across ? 'vertical' : 'horizontal'}
                      aria-valuenow={shares[grip]}
                      aria-label={t('Between region {0} and region {1}', grip + 1, grip + 2)}
                      onPointerDown={onGripDown(grip)}
                      onPointerMove={onGripMove(grip)}
                      onPointerUp={onGripUp}
                      onPointerCancel={onGripUp}
                      className={cn('absolute z-10 flex touch-none items-center justify-center', regions.across ? 'cursor-ew-resize' : 'cursor-ns-resize')}
                      style={regions.across ? { left: `calc(${from}% - 6px)`, width: 12, top: 0, bottom: 0 } : { top: `calc(${from}% - 6px)`, height: 12, left: 0, right: 0 }}
                    >
                      <span aria-hidden className={cn('absolute bg-foreground/70', regions.across ? 'inset-y-0 left-[5px] w-[2px]' : 'inset-x-0 top-[5px] h-[2px]')} />
                      <span
                        aria-hidden
                        className="relative rounded-[3px] bg-foreground ring-2 ring-[hsl(var(--canvas))]"
                        style={regions.across ? { width: 10, height: 44 } : { width: 44, height: 10 }}
                      />
                      <span
                        className={cn(
                          'pointer-events-none absolute whitespace-nowrap rounded bg-[hsl(var(--canvas)/0.85)] px-1.5 py-0.5 text-xs tabular-nums',
                          regions.across ? 'top-[calc(50%-48px)] -translate-y-full' : 'left-[calc(50%+30px)]',
                        )}
                      >
                        {shares[grip]} : {shares[grip + 1]}
                      </span>
                    </div>
                  )
                })}
              {layout === 'grid' && (
                <>
                  {[0, 1, 2, 3].map((index) => {
                    const right = index % 2 === 1
                    const bottom = index >= 2
                    return partBox(index, regions.prompts[index] ?? '', {
                      left: right ? `${left}%` : 0,
                      width: `${right ? 100 - left : left}%`,
                      top: bottom ? `${top}%` : 0,
                      height: `${bottom ? 100 - top : top}%`,
                      borderTop: `3px solid ${regionColor(index)}`,
                    })
                  })}
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-valuenow={left}
                    aria-label={t('Between the columns')}
                    onPointerDown={onGripDown('x')}
                    onPointerMove={onCrossMove}
                    onPointerUp={onGripUp}
                    onPointerCancel={onGripUp}
                    className="absolute inset-y-0 z-10 w-3 cursor-ew-resize touch-none"
                    style={{ left: `calc(${left}% - 6px)` }}
                  >
                    <span aria-hidden className="absolute inset-y-0 left-[5px] w-[2px] bg-foreground/70" />
                  </div>
                  <div
                    role="separator"
                    aria-orientation="horizontal"
                    aria-valuenow={top}
                    aria-label={t('Between the rows')}
                    onPointerDown={onGripDown('y')}
                    onPointerMove={onCrossMove}
                    onPointerUp={onGripUp}
                    onPointerCancel={onGripUp}
                    className="absolute inset-x-0 z-10 h-3 cursor-ns-resize touch-none"
                    style={{ top: `calc(${top}% - 6px)` }}
                  >
                    <span aria-hidden className="absolute inset-x-0 top-[5px] h-[2px] bg-foreground/70" />
                  </div>
                  <div
                    role="slider"
                    aria-label={t('The cross of the grid')}
                    aria-valuetext={gridLine(regions)}
                    onPointerDown={onGripDown('both')}
                    onPointerMove={onCrossMove}
                    onPointerUp={onGripUp}
                    onPointerCancel={onGripUp}
                    className="absolute z-20 size-[22px] -translate-x-1/2 -translate-y-1/2 cursor-move touch-none"
                    style={{ left: `${left}%`, top: `${top}%` }}
                  >
                    <span aria-hidden className="absolute left-1 top-1 size-[14px] rounded-full bg-foreground ring-2 ring-[hsl(var(--canvas))]" />
                  </div>
                  {dragging !== null && typeof dragging !== 'number' && (
                    <span
                      className="pointer-events-none absolute z-30 whitespace-nowrap rounded bg-[hsl(var(--canvas)/0.85)] px-1.5 py-0.5 text-xs tabular-nums"
                      style={{ left: `calc(${left}% + 16px)`, top: `calc(${top}% + 12px)` }}
                    >
                      {gridLine(regions)}
                    </span>
                  )}
                </>
              )}
              {layout === 'paint' && (
                <>
                  {showPose && skeleton && (
                    <>
                      {pose && <img alt="" src={api.referenceUrl(pose.id, 'full')} className="pointer-events-none absolute inset-0 size-full object-cover opacity-[0.22]" />}
                      <img alt="" src={`data:image/png;base64,${skeleton}`} className="pointer-events-none absolute inset-0 size-full opacity-[0.45]" />
                    </>
                  )}
                  <canvas ref={canvas} aria-label={t('The painted regions')} className="pointer-events-none absolute inset-0 size-full" />
                  {corners.map((corner, index) =>
                    corner ? (
                      <span
                        key={index}
                        className="pointer-events-none absolute"
                        style={{ left: `calc(${(corner[0] / (paint?.width ?? 1)) * 100}% + 6px)`, top: `calc(${(corner[1] / (paint?.height ?? 1)) * 100}% + 6px)` }}
                      >
                        <Badge index={index} />
                      </span>
                    ) : null,
                  )}
                  {pointer && (
                    <span
                      aria-hidden
                      className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full"
                      style={{ left: `${pointer.x * 100}%`, top: `${pointer.y * 100}%`, width: brush * scale, height: brush * scale, border: '1.5px solid hsl(var(--foreground))' }}
                    />
                  )}
                </>
              )}
            </div>
          </div>
          <p className="shrink-0 text-xs text-muted-foreground">{lineUnder}</p>
        </div>
        <HintScope>
          <div className="flex w-[300px] shrink-0 flex-col">
            <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
              <div className="flex shrink-0 flex-col gap-1.5 rounded-lg border bg-background p-2 pl-3">
                <span className="text-sm font-bold">{t('Main prompt · the whole frame')}</span>
                <WordsField
                  rows={3}
                  cards
                  aria-label={t('Main prompt of the whole frame')}
                  className={AREA}
                  value={prompt}
                  spellCheck={false}
                  placeholder={t('For example: 2girls, cafe, sitting at a table, looking at each other')}
                  onChange={(text) => setRequest({ prompt: text })}
                />
                <p className="text-xs leading-snug text-muted-foreground">{t('The same field as Prompt on the right.')}</p>
                {missing && (
                  <div role="note" className="flex flex-col gap-1.5 rounded-md border border-warning/50 bg-warning/10 px-2 py-1.5 text-xs leading-snug">
                    {countLine(missing)}
                    <button type="button" onClick={() => setRequest({ prompt: withPeople(prompt, missing) })} className={cn(SMALL_OUTLINE, 'self-start')}>
                      <Plus className="size-3.5" aria-hidden />
                      {t('Add {0}', missing)}
                    </button>
                  </div>
                )}
                {describesPerson(prompt) && (
                  <p className="text-xs leading-snug text-warning">{t('The main prompt describes someone’s looks: every region gets them. Move them into a region.')}</p>
                )}
              </div>
              {regions.prompts.map((text, index) => {
                const problem = partProblem(regions, index, family, sampling)
                const against = regions.negatives[index] ?? ''
                const showAgainst = againstOpen[index] || !!against
                const empty = !text.trim() && !(regions.cards?.[index]?.length)
                const unpainted = layout === 'paint' && !!paint && (painted[index] ?? 0) < LEAST_PAINTED
                return (
                  <div
                    key={index}
                    className={cn('relative flex shrink-0 flex-col gap-1.5 overflow-hidden rounded-lg border bg-background p-2 pl-3', (empty && visited[index]) || unpainted ? 'border-destructive' : 'border-border')}
                  >
                    <span aria-hidden className="absolute inset-y-0 left-0 w-[3px]" style={{ background: regionColor(index) }} />
                    <div className="flex items-center gap-2">
                      <Badge index={index} />
                      <span className="text-sm font-bold">{names[index]}</span>
                      <span className="text-xs tabular-nums text-muted-foreground">{partShares[index] ?? 0}%</span>
                    </div>
                    <Hinted hint={{ name: t('{0}: its prompt', names[index]), entry: hasLora(text) ? fields?.region_lora : fields?.regions }}>
                      <WordsField
                        onBlur={() => setVisited((now) => Object.assign([...now], { [index]: true }))}
                        areaRef={(element) => {
                          words.current[index] = element
                        }}
                        rows={3}
                        aria-label={t('Prompt of region {0}, {1}', index + 1, names[index])}
                        maxLength={MAX_WORDS}
                        className={AREA}
                        value={text}
                        spellCheck={false}
                        placeholder={index % 2 ? t('For example: black hair, blue eyes, school uniform, smiling') : t('For example: red hair, green eyes, white dress, holding a cup')}
                        onChange={(text) => setPart(index, 'prompts', text)}
                      />
                    </Hinted>
                    <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                      {!!regions.cards?.[index]?.length && (
                        <span className="min-w-0 truncate">{t('Styles:')}{' '}{regions.cards[index].map((card) => cardTitle(card.name)).join(', ')}</span>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          useStore.getState().setCardTarget(index)
                          onBack()
                        }}
                        className="shrink-0 whitespace-nowrap underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
                      >
                        {regions.cards?.[index]?.length ? t('Choose in the grid') : t('Choose styles in the grid')}
                      </button>
                    </p>
                    {unpainted && <p className="text-xs leading-snug text-destructive">{t('Region')}{' '}{index + 1} {' '}{t('has nothing painted.')}</p>}
                    {empty && visited[index] && <p className="text-xs leading-snug text-destructive">{t('Region {0} has no prompt.', index + 1)}</p>}
                    {problem && <p className="text-xs leading-snug text-destructive">{problem}</p>}
                    {showAgainst ? (
                      <Hinted hint={{ name: t('Not in this region'), entry: fields?.region_negative }}>
                        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                          {t('Not in this region')}<WordsField
                            rows={1}
                            maxLength={MAX_WORDS}
                            className={AREA}
                            value={against}
                            spellCheck={false}
                            onChange={(text) => setPart(index, 'negatives', text)}
                          />
                        </label>
                      </Hinted>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setAgainstOpen((now) => Object.assign([...now], { [index]: true }))}
                        className="inline-flex items-center gap-1 self-start rounded text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
                      >
                        <Plus className="size-3.5" aria-hidden />
                        {t('Negative prompt of this region')}</button>
                    )}
                  </div>
                )
              })}
              <Fold keep="nyxdiffusion.regions.advanced" label={t('Advanced')} summary={[strength && t('Region prompt strength'), !dit && bound && t('Region isolation')].filter(Boolean).join(', ') || undefined}>
              {NO_STRENGTH.has(family) ? (
                <p className="text-xs leading-snug text-muted-foreground">{t('Region prompt strength is not used with {0} models.', familyName(family))}</p>
              ) : (
                <Hinted className="flex flex-col gap-1" hint={{ name: t('Region prompt strength'), value: strength.toFixed(2), entry: fields?.region_strength }}>
                  <SliderField
                    label={t('Region prompt strength')}
                    value={strength}
                    min={0}
                    max={2}
                    step={0.05}
                    format={(number) => number.toFixed(2)}
                    onChange={(number) => change({ strength: number })}
                  />
                  <p className="text-xs leading-snug text-muted-foreground">{t('How much the prompt of a region outweighs the main one inside it. 0 is usually right.')}</p>
                </Hinted>
              )}
              {dit ? (
                <p className="text-xs leading-snug text-muted-foreground">{t('Region isolation is not used with {0} models.', familyName(family))}</p>
              ) : (
                <>
                  <Hinted className="flex flex-col gap-1" hint={{ name: t('Region isolation'), value: bound.toFixed(1), entry: fields?.region_bound }}>
                    <SliderField
                      label={t('Region isolation')}
                      value={bound}
                      min={0}
                      max={10}
                      step={0.5}
                      format={(number) => number.toFixed(1)}
                      onChange={(number) => change({ bound: number })}
                    />
                    <p className="text-xs leading-snug text-muted-foreground">
                      {bound > 0 ? t('Above about 2 the frame may split into panels, or extra people appear.') : t('Off. High values may split the frame into panels or add extra people.')}
                    </p>
                  </Hinted>
                  {bound > 0 && (
                    <Hinted hint={{ name: t('Isolation: share of the steps'), value: `${Math.round(until * 100)}%`, entry: fields?.region_bound }}>
                      <SliderField
                        label={t('Isolation: share of the steps')}
                        value={until}
                        min={0}
                        max={1}
                        step={0.05}
                        format={(number) => `${Math.round(number * 100)}%`}
                        onChange={(number) => change({ until: number })}
                      />
                    </Hinted>
                  )}
                </>
              )}
              </Fold>
            </div>
            <HintNote />
          </div>
        </HintScope>
      </div>
    </div>
  )
}
