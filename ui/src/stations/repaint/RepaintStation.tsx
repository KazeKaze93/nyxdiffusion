import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { Brush, Eraser, MousePointerClick, PaintBucket, Pipette } from 'lucide-react'

import { escapeTaken } from '@/lib/closing'
import { ToolPanel } from '@/components/ToolPanel'
import { FaceChoice } from '@/components/FaceChoice'
import { PicturePicker } from '@/components/PicturePicker'
import { api } from '@/api'
import { Labeled } from '@/components/Sheet'
import { KitOffer } from '@/components/KitInstall'
import { DISABLED } from '@/components/Shell'
import { Button, SMALL_OUTLINE } from '@/components/ui/button'
import { SliderField, Switch, SwitchField, ToggleGroup } from '@/components/ui/controls'
import { useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { placeIn, useFirstShown, useToolJob } from '@/lib/toolJob'
import { useWork } from '@/lib/work'
import { cn } from '@/lib/utils'
import { WordsField } from '@/components/WordsField'
import { useVariants, VariantsField } from '@/components/Variants'
import { useStore } from '@/store'
import type { Box, Finds, ReferenceCard, Stroke } from '@/types'
import { t } from '@/lib/i18n'
import { CanvasFrame, Compared } from '@/components/CanvasFrame'
import { PictureLoras } from '@/components/PictureLoras'
import { VariantStrip } from '@/components/VariantStrip'
import { useCanvasView } from '@/lib/canvasView'
import { useCompare } from '@/lib/compare'
import { useHistory } from '@/lib/history'
import { MaskPalette } from './MaskPalette'
import { fitWayOf } from '@/lib/loras'
import { RepairCheckpoint, repairModel } from '@/components/RepairCheckpoint'
import { modelName } from '@/lib/modelName'
import { spotMask, touches } from '@/lib/spotMask'
import { handStandIn, keepsHand, madeWhole, onlyPainted, PLACE_WORDS, standInOf, useUnder } from '@/lib/places'
import { NoHands, SpotHint } from '@/components/SpotHint'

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
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-placeholder focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

function typing(target: EventTarget | null) {
  const element = target as HTMLElement | null
  return !!element && (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.tagName === 'SELECT')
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
type Switches = { feather: number; inpaint: boolean; /** The strength switched `inpaint` on, not a hand. */ byStrength: boolean; loras: boolean; /** The checkpoint of the repair; '' for the picture's own. */ model: string }
/** The widest edge, in pixels, and the one the switch "Soft edges" of before stood for. */
const MOST_FEATHER = 64
const SOFT_EDGE = 24
/** From this strength on nothing of the spot is left to go by: alone, the model draws a small scene of its own into it. */
const FROM_NOTHING = 0.9
/** What was kept, as it is now: the switch of before is an edge of its width. */
function storedSwitches(): Switches {
  const was = stored(SWITCHES_KEY, {}, (value): value is Record<string, unknown> => !!value && typeof value === 'object')
  const feather = typeof was.feather === 'number' && was.feather >= 0 ? Math.min(MOST_FEATHER, was.feather) : was.soft === true ? SOFT_EDGE : 0
  return { feather, inpaint: was.inpaint === true, byStrength: was.byStrength === true, loras: was.loras !== false, model: typeof was.model === 'string' ? was.model : '' }
}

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


/** A stroke as it is drawn: a line round at its ends, or a dot. */
const Line = ({ stroke, paint }: { stroke: Stroke; paint: string }) =>
  stroke.points.length > 1 ? (
    <polyline points={stroke.points.map(([x, y]) => `${x},${y}`).join(' ')} fill="none" stroke={paint} strokeWidth={stroke.width} strokeLinecap="round" strokeLinejoin="round" />
  ) : (
    <circle cx={stroke.points[0][0]} cy={stroke.points[0][1]} r={stroke.width / 2} fill={paint} />
  )

/** The masks made on a picture, which the steps of its Undo name by number: they outlive the station, as the steps do. */
const MASKS = new Map<string, string[]>()
function masksOf(source: string) {
  const masks = MASKS.get(source) ?? []
  MASKS.delete(source)
  MASKS.set(source, masks)
  if (MASKS.size > 12) MASKS.delete(MASKS.keys().next().value!)
  return masks
}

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
  // The newest version of the picture: what was finished or fixed last, or the draft.
  const source = picture ? picture.final || picture.id : null

  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [strokes, setStrokes] = useWork<Stroke[]>('repaint.strokes', source, [])
  const [brush, setBrush] = useState(0.06) // of the picture's shorter side
  const [strength, setStrength] = useWork('repaint.strength', '', limits?.strength ?? 0.75)
  // What is done with the spot: repainted by words, or the thing in it taken away.
  const [mode, setMode] = useWork<'repaint' | 'take' | 'face'>('repaint.mode', '', 'repaint')
  // Each has words of its own: those of a thing painted in are not how a face looks.
  const [prompt, setPrompt] = useWork('repaint.prompt', mode, '')
  const take = mode === 'take'
  // A face put on from another picture: a reference card, its face followed inside the spot.
  const faceLimits = limits?.face
  const faceMode = mode === 'face'
  const [faceStrength, setFaceStrength] = useWork('repaint.face', '', faceLimits?.strength ?? 0.8)
  const [cards, setCards] = useState<ReferenceCard[]>([])
  const [donor, setDonor] = useWork<string | null>('repaint.donor', '', null)
  const takeLimits = limits?.take
  // The part of it that is the face, with the card it is of.
  const [donorBox, setDonorBox] = useWork<{ id: string; box: Box } | null>('repaint.donorBox', '', null)
  const faceBox = donorBox && donorBox.id === donor ? donorBox.box : undefined
  const [takeStrength, setTakeStrength] = useWork('repaint.take', '', takeLimits?.strength ?? 0.3)
  const lama = takeLimits?.lama ?? ''
  const [count, setCount] = useVariants('repaint')
  const { job, running, variants, asked, press, begun, pressed, jobId, former } = useToolJob('repaint', source)
  const [shown, setShown] = useWork<string | null>('repaint.shown', source, null) // a variant on show, or null for the picture
  // The brush in hand: the spot brush of before, or the one that paints a colour (a hint).
  const [hand, setHand] = useState<'spot' | 'erase' | 'colour' | 'click'>('spot')
  // The mask is over the picture; put away to see what is under it, and back with the next stroke.
  const [maskSeen, setMaskSeen] = useState(true)
  // A mask without a brush: points clicked on a thing (SAM), or what the detectors found.
  const [points, setPoints] = useWork<{ x: number; y: number; on: boolean }[]>('repaint.points', source, [])
  const [mask, setMask] = useWork<string | null>('repaint.mask', source, null)
  // The masks made here by number: a step of Undo holds the number, not the picture.
  const masks = masksOf(source ?? '')
  const maskNumber = (url: string | null) => {
    if (!url) return null
    if (!masks.includes(url)) masks.push(url)
    return masks.indexOf(url)
  }
  const [masking, setMasking] = useState(false)
  const sam = limits?.mask?.sam ?? ''
  const finds = limits?.mask?.finds ?? []
  const [colours, setColours] = useState<string[]>(() => stored(COLOURS_KEY, [], isColours))
  const [colour, setColour] = useState<string | null>(colours[0] ?? null)
  const [switches, setSwitches] = useState(storedSwitches)
  const [dropper, setDropper] = useState(false) // the next click takes a colour from the picture
  const [pointer, setPointer] = useState<[number, number] | null>(null) // where the brush is, in the picture's pixels
  const other = useRef<HTMLInputElement>(null)
  const inpaintModel = useStore((state) => state.options?.repaint.inpaintModel ?? '')
  const own = String(picture?.params.model ?? '')
  // The one chosen for the repair, where it is still here and is not the picture's own; a face goes on with the picture's.
  const chosen = useStore((state) => (faceMode ? '' : repairModel(state.options, switches.model, own)))
  const fitWay = useStore((state) => fitWayOf(state.options, chosen || own))
  const canFit = fitWay === 'control' || fitWay === 'turns'
  const fromNothing = mode === 'repaint' && strength >= FROM_NOTHING
  // At such a strength the spot is made to fit by itself; lowered again, the switch goes back. A hand on it has the last word.
  const setRepaintStrength = (next: number) => {
    setStrength(next)
    const [was, is] = [strength >= FROM_NOTHING, next >= FROM_NOTHING]
    if (!was && is && canFit && !switches.inpaint) setSwitch({ inpaint: true, byStrength: true })
    else if (was && !is && switches.byStrength) setSwitch({ inpaint: false, byStrength: false })
  }
  const drawing = useRef(false)
  const svg = useRef<SVGSVGElement>(null)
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
  const setSwitch = (changes: Partial<Switches>) =>
    setSwitches((now) => {
      const next = { ...now, ...changes }
      store(SWITCHES_KEY, next)
      return next
    })


  // Another picture sent here: its own size, and its own strokes and variants. What was kept
  // from this one changes the source too, and the next spot is painted on that.
  useEffect(() => {
    setSize(null)
    if (!source) return
    const image = new Image()
    image.onload = () => setSize({ width: image.naturalWidth, height: image.naturalHeight })
    image.src = api.imageUrl(source, 'full')
    return () => {
      image.onload = null
    }
  }, [source])

  useFirstShown('repaint', source, pressed, variants, shown, setShown)

  const width = size ? Math.max(2, Math.round(brush * Math.min(size.width, size.height))) : 0
  // Taking away: colour strokes have no part in it; the words are not needed.
  const spot = take ? strokes.filter((stroke) => !stroke.colour) : strokes
  const painted = strokes.some((stroke) => !stroke.colour && !stroke.erase)
  const marked = painted || !!mask // there is a mask to erase from, to hide, to turn inside out
  const runs = take && takeStrength === 0 ? 1 : count
  // What the spot lies on: its words stand in for an empty prompt, and a hand is offered whole.
  const found = useUnder(source && fixing ? { id: fixing, version: source } : null, size, strokes, mask, mode === 'repaint' && finds.some((what) => what === 'hand' || what === 'face'))
  const [handRoom, setHandRoom] = useWork('repaint.handRoom', source, true)
  const keeps = useStore((state) => keepsHand(state.options, chosen || own))
  // Anima paints a background of its own behind a hand, which ends in an edge: there the spot is made to fit by
  // itself, with the switch as its way back, and the switch of the other spots stays as it was.
  const handFits = canFit && keeps && found?.what === 'hand'
  const [handFit, setHandFit] = useWork('repaint.handFit', source, true)
  const fits = canFit && (handFits ? handFit : switches.inpaint)
  const [tagsBack, setTagsBack] = useWork('repaint.tagsBack', source, false)
  const made = String(picture?.params.prompt ?? '')
  const forHand = found?.what === 'hand' ? handStandIn(made, tagsBack) : null
  const instead = forHand ? forHand.words : found ? standInOf(PLACE_WORDS[found.what], made) : ''
  // Only a part of a hand painted: the rest of it too, once, with its way back.
  useEffect(() => {
    const whole = madeWhole(`inpaint:${source}`, strokes, found, !!mask)
    if (whole) setStrokes(whole)
  }, [source, found, strokes, mask, setStrokes])
  const part = onlyPainted(strokes, found, !!mask)
  const words = prompt.trim() || mode !== 'repaint' ? prompt : instead
  const ready =
    !!size && (marked || (!take && strokes.some((stroke) => stroke.colour))) && (take || (faceMode ? !!donor && !!faceBox : words.trim().length > 0)) && !running && !masking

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
  const addDonor = (id: string) => {
    setCards(useStore.getState().refCards)
    setDonor(id)
  }

  /** The mask asked for anew: from these points, or from what a detector finds. */
  const maskAsked = useRef(0)
  const askMask = async (body: { points?: typeof points; find?: Finds }) => {
    if (!fixing) return
    const mine = ++maskAsked.current
    if (body.points && !body.points.some((point) => point.on)) {
      setMask(null)
      setMasking(false)
      return
    }
    setMasking(true)
    try {
      const made = await api.mask({ id: fixing, ...body })
      if (mine !== maskAsked.current) return // clicked again since: that answer is the one to show
      setMask(made.mask || null)
      if (body.find && !made.found) useStore.setState({ notice: t('No {0} found on the picture.', FIND_NAMES[body.find].toLowerCase()), noticeUndo: null })
    } catch (error) {
      if (mine === maskAsked.current) useStore.setState({ error: error instanceof Error ? error.message : String(error) })
    } finally {
      if (mine === maskAsked.current) setMasking(false)
    }
  }
  const click = (point: { x: number; y: number; on: boolean }) => {
    const next = [...points, point]
    setPoints(next)
    void askMask({ points: next })
  }
  // One step of Undo: a stroke, a click with the mask it made, a mask found, or Clear.
  const marks = { strokes, points, mask: maskNumber(mask) }
  const settledMarks = useRef(marks)
  if (!masking) settledMarks.current = marks
  const history = useHistory(settledMarks.current, (next) => {
    setStrokes(next.strokes)
    setPoints(next.points)
    setMask(next.mask === null ? null : masks[next.mask])
    setShown(null)
  }, { of: source, tool: 'repaint' })
  const clear = () => {
    setStrokes([])
    setPoints([])
    setMask(null)
  }
  /** The mask turned inside out: what was kept is redrawn. The strokes become one mask. */
  const invert = async () => {
    if (!size || !marked) return
    try {
      const made = await spotMask(size, strokes, mask, true)
      setMask(made || null)
      setStrokes((now) => now.filter((stroke) => stroke.colour))
      setPoints([])
      setShown(null)
      setMaskSeen(true)
    } catch (error) {
      useStore.setState({ error: error instanceof Error ? error.message : String(error) })
    }
  }

  const asking = useRef(false)
  const run = async () => {
    if (!ready || !size || asking.current) return
    asking.current = true
    await ask().finally(() => (asking.current = false))
  }
  const ask = async () => {
    if (!size) return
    // With something erased the mask is made here, as one picture; else the server draws the strokes.
    let [sent, whole] = [spot, mask]
    if (spot.some((stroke) => stroke.erase)) {
      whole = (await spotMask(size, spot, mask)) || null
      sent = spot.filter((stroke) => stroke.colour)
      if (!whole && !sent.length) return useStore.setState({ error: t('The mask is empty: all of it was erased.') })
    }
    setShown(null)
    press(runs)
    const started = await useStore.getState().repaint(sent, words, take ? takeStrength : faceMode ? faceStrength : strength, runs, {
      ...(switches.feather ? { soft: true, blur: switches.feather } : {}),
      inpaint: fits,
      hand: mode === 'repaint' && found?.what === 'hand' && handRoom,
      take,
      loras: switches.loras && !take,
      ...(chosen && !(take && takeStrength === 0) ? { model: chosen } : {}),
      ...(faceMode && donor ? { face: donor, faceBox } : {}),
      ...(whole ? { mask: whole } : {}),
    })
    begun(started)
  }

  const keep = async () => {
    if (shown && (await useStore.getState().promote(shown))) {
      // The kept one becomes the picture; the source changes and the effect above starts anew.
      setStrokes([])
    }
  }

  // Strokes painted or variants made, and none kept yet: leaving the page asks first.
  // Undo takes back the strokes and leaves the variants made of them.
  const drawn = !!strokes.length || !!mask
  useUnkept(t('Inpaint has unsaved strokes'), drawn || shown || variants.length || running ? `${strokes.length}:${mask ? points.length + 1 : 0}:${shown ?? ''}:${jobId ?? ''}` : '', { job: drawn || shown || variants.length || former ? null : jobId })
  useToolBar({
    seed: String(picture?.params.seed ?? ''),
    size: useVersionSize(picture, picture?.final),
    undo: history.undo,
    redo: history.redo,
    canUndo: history.canUndo && !running,
    canRedo: history.canRedo && !running,
    keep: () => void keep(),
    canKeep: !!shown && !running,
    keepHint: t('Keep the displayed variant. It replaces the current picture in the tray.'),
    close: () => useStore.getState().closeFix(),
  })

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && escapeTaken(event)) {
        return // it closed the picker of the face or a panel over the page
      } else if (event.key === 'Escape' && dropper) {
        setDropper(false) // Esc only puts the eyedropper away
      } else if (event.key === 'Escape') {
        if (typing(event.target)) (event.target as HTMLElement).blur()
        else useStore.getState().closeFix()
      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        void run()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // `run` reads the state of this render: the listener is set anew with each.
  })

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
      void colourAt(api.imageUrl(shown && !compare.held ? shown : source!, 'full'), point[0], point[1]).then((found) => found && choose(found))
      return
    }
    if (shown || running) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drawing.current = true
    setMaskSeen(true)
    const erase = hand === 'erase' || (hand === 'spot' && event.altKey)
    setStrokes((list) => [...list, { points: [point], width, ...(erase ? { erase } : hand === 'colour' && colour ? { colour } : {}) }])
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
    if (!drawing.current) return
    drawing.current = false
    // A stroke of colour the eraser went over is gone whole; with no mask the eraser leaves nothing.
    setStrokes((list) => {
      const eraser = list[list.length - 1]
      if (!eraser?.erase) return list
      const before = list.slice(0, -1).filter((stroke) => !stroke.colour || !touches(eraser, stroke))
      return mask || before.some((stroke) => !stroke.colour && !stroke.erase) ? [...before, eraser] : before
    })
  }

  const compare = useCompare(!!shown)
  const view = useCanvasView(size, { columns: compare.columns, grab: !!shown && !dropper })
  if (!fixing || !source) {
    return <p className="m-auto text-sm text-muted-foreground">{t('Pick a picture and send it here from the tray.')}</p>
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <CanvasFrame view={view} size={size} compare={compare} className={shown && !dropper ? 'cursor-grab' : undefined}
        tools={
          <MaskPalette
            hand={hand}
            onHand={(next) => {
              // Paint colour with no colour yet: the browser's own picker opens to choose one.
              if (next === 'colour' && !colour) return other.current?.click()
              setHand(next)
            }}
            hands={[
              { value: 'spot', label: t('Brush'), hint: t('Paint what is to be redrawn; with Alt held it erases'), icon: <Brush aria-hidden /> },
              { value: 'erase', label: t('Eraser'), hint: t('Take away from the mask; a stroke of colour it touches goes whole'), icon: <Eraser aria-hidden /> },
              ...(sam ? [{ value: 'click' as const, label: t('Click a thing'), hint: t('Click the object: {0} finds its outline', sam), icon: <MousePointerClick aria-hidden /> }] : []),
              ...(take || faceMode ? [] : [{ value: 'colour' as const, label: t('Colour'), hint: t('Paint in a colour: the model makes something of that colour there'), icon: <PaintBucket aria-hidden style={{ color: colour ?? undefined }} /> }]),
            ]}
            canInvert={marked && !running && !masking}
            onInvert={() => void invert()}
            finds={finds.map((what) => ({ value: what, label: FIND_NAMES[what], hint: FIND_HINTS[what] }))}
            canFind={!!size && !running && !masking}
            onFind={(what) => {
              setPoints([])
              void askMask({ find: what })
            }}
          />
        }
        strip={<VariantStrip source={source} job={job} asked={asked} shown={shown} onShow={setShown} hint={t('The picture with the painted spot')} />}>
        {size ? (
          <Compared view={view} compare={compare} before={api.imageUrl(source, 'full')} after={shown && api.imageUrl(shown, 'full')}>
            <svg
              ref={svg}
              viewBox={`0 0 ${size.width} ${size.height}`}
              preserveAspectRatio="xMidYMid meet"
              className="absolute inset-0 h-full w-full"
              style={{ cursor: dropper || hand === 'click' ? 'crosshair' : shown || running ? 'default' : 'none', touchAction: 'none' }}
              onContextMenu={(event) => hand === 'click' && event.preventDefault()}
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
              onPointerLeave={() => setPointer(null)}
            >
              {/* What is marked is shown over the picture it was marked on, not over a variant: the mask
                  as one translucent orange, a stroke of colour in its colour, solid. */}
              {!shown && maskSeen && (
                <g pointerEvents="none">
                  <defs>
                    <mask id="repaint-found" maskUnits="userSpaceOnUse" x={0} y={0} width={size.width} height={size.height}>
                      {mask && <image href={mask} width={size.width} height={size.height} />}
                      {strokes.map((stroke, index) => !stroke.colour && <Line key={index} stroke={stroke} paint={stroke.erase ? 'black' : 'white'} />)}
                    </mask>
                  </defs>
                  {marked && <rect data-mask width={size.width} height={size.height} fill="hsl(var(--primary))" fillOpacity={0.5} mask="url(#repaint-found)" />}
                </g>
              )}
              {!shown && strokes.map((stroke, index) => stroke.colour && <Line key={index} stroke={stroke} paint={stroke.colour} />)}
              {!shown && maskSeen &&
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
                      fill={hand === 'erase' ? 'none' : 'hsl(var(--primary))'}
                      fillOpacity={0.15}
                      stroke="white"
                      strokeWidth={1.5}
                      strokeDasharray={hand === 'erase' ? '5 4' : undefined}
                      vectorEffect="non-scaling-stroke"
                    />
                  )}
                </g>
              )}
            </svg>
          </Compared>
        ) : (
          <p className="text-sm text-muted-foreground">{t('Opening the picture…')}</p>
        )}
      </CanvasFrame>
      <ToolPanel className="gap-3 overflow-y-auto p-3">
        <ToggleGroup
          value={mode}
          onValueChange={(next) => {
            setMode(next)
            if (next !== 'repaint' && hand === 'colour') setHand('spot')
          }}
          className="w-full [&>*]:h-8 [&>*]:flex-1 [&>*]:justify-center [&>[data-state=on]]:font-semibold"
          items={[
            { value: 'repaint', label: t('Redraw it') },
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
                    'aspect-square overflow-hidden rounded-[5px] outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
                    donor === card.id && 'ring-2 ring-chosen ring-offset-2 ring-offset-card',
                  )}
                >
                  <img src={api.referenceUrl(card.id, 'thumb')} alt="" className="size-full object-cover" />
                </button>
              ))}
              <PicturePicker label={t('The face of')} takes="card" references={false} onPick={addDonor}>
                <button type="button" className={cn(SMALL_OUTLINE, 'aspect-square px-1 text-2xs')}>
                  {t('Add…')}</button>
              </PicturePicker>
            </div>
            {donor && <FaceChoice id={donor} name={cards.find((card) => card.id === donor)?.name ?? ''} box={faceBox} onBox={(box) => setDonorBox(box ? { id: donor, box } : null)} />}
            <p className="text-xs leading-snug text-muted-foreground">
              {t('Reference images: choose “Use as a reference” on a library picture.')}</p>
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
              model={chosen || own}
              rows={take || faceMode ? 2 : 4}
              className={AREA}
              value={prompt}
              spellCheck={false}
              placeholder={take ? t('optional: a wooden floor') : faceMode ? t('optional: smiling') : t('e.g. {0}', t('an open hand, five fingers'))}
              onChange={(text) => setPrompt(text)}
            />
          )}
        </Labeled>
        <SpotHint
          under={found}
          words={prompt}
          instead={instead}
          left={forHand ? { tags: forHand.left, back: tagsBack, onBack: setTagsBack } : undefined}
          disabled={running}
          ways={{
            whole: part ? true : found?.part ? false : null,
            onWhole: (whole) => {
              if (whole ? !found : !part) return
              setStrokes(whole ? [...strokes, found!.stroke] : part!)
              setShown(null)
              setMaskSeen(true)
            },
            room: handRoom,
            onRoom: setHandRoom,
            keeps,
          }}
        />
        <NoHands painted={mode === 'repaint' && (painted || !!mask)} />
        <section aria-label={t('Mask')} className="flex flex-col gap-2 border-t border-divider pt-2.5">
          <h3 className="text-sm font-semibold">{t('Mask')}</h3>
          {hand === 'click' ? (
            <p className="text-xs leading-snug text-muted-foreground">
              {t('Click the object, then click again to add more of it. Alt+click or right-click marks what to exclude.')}
            </p>
          ) : (
            <SliderField
              label={t('Brush width')}
              hint={t('The width of the brushes, as a share of the picture\'s shorter side')}
              value={brush}
              min={0.01}
              max={0.3}
              step={0.005}
              usual={0.06}
              format={() => `${width} px`}
              onChange={setBrush}
            />
          )}
          {!take && !faceMode && hand !== 'click' && (
            <div className="flex flex-wrap items-center gap-1.5">
              {colours.map((entry) => (
                <button
                  key={entry}
                  type="button"
                  aria-label={entry}
                  title={entry}
                  onClick={() => choose(entry)}
                  className={cn(
                    'size-[26px] shrink-0 rounded-[5px] outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
                    hand === 'colour' && entry === colour && 'ring-2 ring-chosen ring-offset-2 ring-offset-card',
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
                className={cn(SMALL_OUTLINE, 'flex size-[26px] items-center justify-center', dropper && 'border-chosen bg-chosen-soft text-foreground')}
              >
                <Pipette className="size-3.5" aria-hidden />
              </button>
              <button type="button" onClick={() => other.current?.click()} className={cn(SMALL_OUTLINE, 'h-[26px] px-2')}>
                {t('Another colour…')}</button>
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
          )}
          <SwitchField label={t('Show the mask')} checked={maskSeen} onChange={setMaskSeen} disabled={!marked} />
          <div className="grid grid-cols-2 gap-1.5">
            <button type="button" disabled={!history.canUndo || running} onClick={history.undo} aria-label={hand === 'click' ? t('Undo click') : t('Undo stroke')} title={`${hand === 'click' ? t('Undo click') : t('Undo stroke')} (Ctrl+Z)`} className={SMALL_OUTLINE}>
              {t('Undo')}
            </button>
            <button type="button" disabled={(!strokes.length && !mask && !points.length) || running} onClick={clear} className={SMALL_OUTLINE}>
              {t('Clear')}</button>
          </div>
        </section>
        <div className="flex flex-col gap-1.5 empty:hidden">
          {!sam && <KitOffer id="masks" />}
          {!limits?.mask?.cutout && <KitOffer id="cutout" />}
          {take && !lama && <KitOffer id="erase" />}
          {!take && !faceMode && fitWay === 'missing' && <KitOffer id="control" />}
        </div>
        <div className="border-t border-divider" />
        {!faceMode && <RepairCheckpoint own={own} value={chosen} onChange={(model) => setSwitch({ model })} disabled={take && takeStrength === 0} />}
        {take ? (
          <SliderField
            label={t('Denoising strength')}
            hint={t('How strongly the model redraws the filled spot to hide seams. 0 uses only the fill, without the model')}
            value={takeStrength}
            min={takeLimits?.limits.strength[0] ?? 0}
            max={takeLimits?.limits.strength[1] ?? 0.8}
            step={0.05}
            format={() => takeStrength === 0 ? t('fill only') : takeStrength.toFixed(2)}
            usual={takeLimits?.strength ?? 0.3}
            onChange={setTakeStrength}
          />
        ) : faceMode ? (
          <SliderField
            label={t('Denoising strength')}
            hint={t('How much of the face is replaced: low keeps its shape and appearance, high draws more of the new face')}
            value={faceStrength}
            min={limits?.limits.strength[0] ?? 0.2}
            max={limits?.limits.strength[1] ?? 1}
            step={0.05}
            format={() => faceStrength.toFixed(2)}
            usual={faceLimits?.strength ?? 0.8}
            ends={[t('Keep the shape'), t('Replace it')]}
            onChange={setFaceStrength}
          />
        ) : (
          <SliderField
            label={t('Denoising strength')}
            hint={t('How strongly the model redraws the spot. Low keeps its contents; 1 replaces them entirely')}
            value={strength}
            min={limits?.limits.strength[0] ?? 0.2}
            max={limits?.limits.strength[1] ?? 1}
            step={0.05}
            format={() => strength.toFixed(2)}
            usual={limits?.strength ?? 0.75}
            ends={[t('Keep what is there'), t('Replace it')]}
            onChange={setRepaintStrength}
          />
        )}
        {fromNothing && !fits && (
          <p className="text-xs leading-snug text-muted-foreground" data-from-nothing>
            {canFit
              ? t('At this strength nothing of the spot is kept, and hands and faces rarely come out. Turn on “Fit what is around” or lower it to about 0.75.')
              : t('At this strength nothing of the spot is kept, and hands and faces rarely come out. Lower it to about 0.75.')}
          </p>
        )}
        <SliderField
          label={t('Feather')}
          hint={t('How wide the edge is where the spot fades into the picture. 0: the usual narrow edge; about 24 px and more for skin and sky')}
          value={switches.feather}
          min={0}
          max={MOST_FEATHER}
          step={4}
          usual={0}
          format={(value) => `${value} px`}
          onChange={(feather) => setSwitch({ feather })}
        />
        {canFit && (
          <label className="flex cursor-pointer items-start justify-between gap-3">
            <span className="flex min-w-0 flex-col">
              <span className="text-sm">{t('Fit what is around')}</span>
              <span className="break-words text-xs leading-snug text-muted-foreground" title={fitWay === 'control' ? inpaintModel : undefined}>
                {fitWay === 'control' ? t('{0}: a new thing is drawn whole and sits on the surface.', modelName(inpaintModel)) : t('A new thing takes the light and the lines around it. It takes two to four times as long.')}</span>
            </span>
            <Switch className="mt-0.5" checked={fits} onCheckedChange={(value) => (handFits ? setHandFit(value) : setSwitch({ inpaint: value, byStrength: false }))} />
          </label>
        )}
        {!take && picture && <PictureLoras picture={picture} model={chosen} checked={switches.loras} onChange={(loras) => setSwitch({ loras })} />}
        <div className="sticky -bottom-3 -mx-3 -mb-3 mt-auto flex flex-col gap-1.5 border-t bg-card p-3">
          {running && job && (
            <div className="flex h-9 shrink-0 items-center justify-between gap-2 rounded-[6px] border border-input pl-3 pr-1.5 text-sm tabular-nums">
              <span className="min-w-0 truncate">{job.state === 'waiting' ? t('Waiting') : t('Variant {0} of {1}', placeIn(job), job.total)}</span>
              <button
                type="button"
                onClick={() => void useStore.getState().cancel(job.id)}
                className="h-[26px] shrink-0 rounded-md bg-secondary px-2.5 text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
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
              {take ? t('Remove it') : faceMode ? t('Put the face on') : t('Inpaint')} · {t('{0} {0|variant|variants}', runs)}
            </Button>
          </div>
          <p className="text-2xs leading-snug text-muted-foreground">
            {take
              ? !marked
                ? t('Paint over the thing to take away, a little beyond its edge.')
                : t('The spot is filled from what is around it ({0}), then the model goes over it lightly. The prompt is optional.', lama ? `LaMa, ${lama}` : 'OpenCV')
              : faceMode
                ? !donor
                  ? t('Choose a picture to take the face from, or add one.')
                  : !faceBox
                    ? t('The face on the chosen picture is not known yet.')
                  : !marked && !strokes.length
                    ? t('Mark the face to change: Auto-find › Faces, click the face or use the brush.')
                    : t('The face of the chosen picture is drawn in the marked spot, in this picture’s style and light. SD 1.5 and SDXL checkpoints.')
              : !marked && !strokes.length
                ? t('Paint over the spot on the picture. The model repaints only what is painted, with a little around it to blend in.')
                : !words.trim()
                  ? t('Say what should be in the painted spot.')
                  : strokes.some((stroke) => stroke.colour)
                    ? t('Describe only what is in the spot. Colour strokes turn into things at a denoising strength of about 0.9; lower, they stay patches of colour.')
                    : chosen
                      ? t('Describe only what is in the spot, not the whole picture. The negative is that of the picture, the settings are those {0} is made for.', modelName(chosen))
                      : t('Describe only what is in the spot, not the whole picture. The negative and the settings are those of the picture.')}
          </p>
        </div>
      </ToolPanel>
    </div>
  )
}
