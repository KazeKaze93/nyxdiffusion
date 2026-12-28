import { useEffect, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { api } from '../api'
import { bodyOf, boxOf, bubbleShapes, draggedBox, extraShapes, fitted, placeKnob, tailEnd, tailStart, tailTo, textless, turned, type Box, type KnobSide, type Side } from '../geometry'
import { areaKey, areaOf, numberIn } from '../objects'
import { printLines } from '../pageLayout'
import { useStore, worded } from '../store'
import type { Pin, Region, SceneItem, Shape, Slot } from '../types'
import { Button } from './controls'
import { PagePanels } from './PagePanels'
import { Typing } from './TextBox'
import { ZoomBar } from '@/components/CanvasFrame'
import { useCanvasView } from '@/lib/canvasView'
import { t } from '@/lib/i18n'
import { useStore as useWorks } from '@/store'

/** The least a bubble put on the image is across, in image pixels. */
const MIN_BUBBLE = 24

/** Keep receiving the pointer while it is down, where the browser allows it. */
function capture(event: ReactPointerEvent) {
  try {
    event.currentTarget.setPointerCapture(event.pointerId)
  } catch {
    // A pointer the browser does not know (a scripted one): the drag still works inside the element.
  }
}

/** The part of the canvas that can be seen, in screen pixels counted from the picture's corner. */
interface View {
  left: number
  top: number
  right: number
  bottom: number
}

/** A frame on the picture that a handle must not sit on: whose it is, and its box in screen pixels. */
interface Frame {
  id: string | null
  box: Box
}

/** Colors by where a thing comes from: found or placed by the script, placed or drawn by hand, kept clear. */
type Tone = 'auto' | 'hand' | 'keepout'
const TONES: Record<Tone, { border: string; soft: string; faint: string; wash: string; fill: string; text: string }> = {
  auto: {
    border: 'border-cl-accent',
    soft: 'border-cl-accent/80',
    faint: 'border-cl-accent/50 hover:border-cl-accent',
    wash: 'bg-cl-accent/10',
    fill: 'bg-cl-accent',
    text: 'text-cl-accent-text',
  },
  hand: {
    border: 'border-cl-hand',
    soft: 'border-cl-hand/80',
    faint: 'border-cl-hand/50 hover:border-cl-hand',
    wash: 'bg-cl-hand/10',
    fill: 'bg-cl-hand',
    text: 'text-cl-hand',
  },
  keepout: {
    border: 'border-cl-danger',
    soft: 'border-cl-danger/80',
    faint: 'border-cl-danger/50 hover:border-cl-danger',
    wash: 'bg-cl-danger/10',
    fill: 'bg-cl-danger',
    text: 'text-cl-danger',
  },
}

/** Where the turn knob and its stem stand, by side. An item's knob is 42 pixels out, an area's 34. */
const KNOBS: Record<'item' | 'area', { reach: number; knob: Record<KnobSide, string>; stem: Record<KnobSide, string> }> = {
  item: {
    reach: 42,
    knob: {
      top: '-top-[52px] left-1/2 -translate-x-1/2',
      bottom: '-bottom-[52px] left-1/2 -translate-x-1/2',
      right: '-right-[52px] top-1/2 -translate-y-1/2',
      left: '-left-[52px] top-1/2 -translate-y-1/2',
    },
    stem: {
      top: '-top-9 left-1/2 h-9 w-px -translate-x-1/2',
      bottom: '-bottom-9 left-1/2 h-9 w-px -translate-x-1/2',
      right: '-right-9 top-1/2 h-px w-9 -translate-y-1/2',
      left: '-left-9 top-1/2 h-px w-9 -translate-y-1/2',
    },
  },
  area: {
    reach: 34,
    knob: {
      top: '-top-[44px] left-1/2 -translate-x-1/2',
      bottom: '-bottom-[44px] left-1/2 -translate-x-1/2',
      right: '-right-[44px] top-1/2 -translate-y-1/2',
      left: '-left-[44px] top-1/2 -translate-y-1/2',
    },
    stem: {
      top: '-top-7 left-1/2 h-7 w-px -translate-x-1/2',
      bottom: '-bottom-7 left-1/2 h-7 w-px -translate-x-1/2',
      right: '-right-7 top-1/2 h-px w-7 -translate-y-1/2',
      left: '-left-7 top-1/2 h-px w-7 -translate-y-1/2',
    },
  },
}

/** The sides and corners a frame is resized by: where each stands on it, in shares, and which way it points. */
const SIDES: Record<Side, [number, number, number]> = {
  n: [0.5, 0, 0], ne: [1, 0, 45], e: [1, 0.5, 90], se: [1, 1, 135], s: [0.5, 1, 180], sw: [0, 1, 225], w: [0, 0.5, 270], nw: [0, 0, 315],
}
const ALL_SIDES = Object.keys(SIDES) as Side[]
const CORNERS: Side[] = ['nw', 'ne', 'se', 'sw']
const CURSORS = ['ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize']

/** The handles that resize a frame, `angle` being how it is turned: the pointer shows the way they really go. */
function Grips({ sides, angle, fill, begin, drag, end }: { sides: Side[]; angle: number; fill: string; begin: (side: Side) => (event: ReactPointerEvent) => void; drag: (event: ReactPointerEvent) => void; end: (event: ReactPointerEvent) => void }) {
  return sides.map((side) => {
    const [x, y, way] = SIDES[side]
    return (
      <div
        key={side}
        data-side={side}
        title={t('Drag to resize')}
        onPointerDown={begin(side)}
        onPointerMove={drag}
        onPointerUp={end}
        onPointerCancel={end}
        className={`pointer-events-auto absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 touch-none rounded-sm border border-cl-bg ${fill}`}
        style={{ left: `${x * 100}%`, top: `${y * 100}%`, cursor: CURSORS[(((Math.round((way + angle) / 45) % 4) + 4) % 4)] }}
      />
    )
  })
}

/** A small round number: on a found bubble, and before a step of what to do first. */
function Pill({ children }: { children: number }) {
  return (
    <span className="inline-block h-[18px] min-w-[18px] shrink-0 rounded-full bg-cl-accent px-1 text-center text-2xs font-bold leading-[18px] text-cl-on-accent ring-2 ring-cl-bg">
      {children}
    </span>
  )
}

/** The arrow going round, on a turn knob. */
function TurnIcon() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13 8a5 5 0 1 1-1.6-3.7" />
      <path d="M13.2 2.6v2.8h-2.8" />
    </svg>
  )
}

/** Where an item stands, in image pixels: its middle, its size and its tilt. */
interface Place {
  cx: number
  cy: number
  width: number
  height: number
  rotation: number
}

function placeOf(item: SceneItem): Place | null {
  if (item.kind === 'sfx') {
    if (item.x === undefined || item.y === undefined || !item.nominal) return null
    return {
      cx: item.x + item.nominal[0] / 2,
      cy: item.y + item.nominal[1] / 2,
      width: item.nominal[0],
      height: item.nominal[1],
      rotation: item.rotation ?? 0,
    }
  }
  if (!item.box) return null
  const [x0, y0, x1, y1] = item.box
  return {
    cx: item.kind === 'caption' && item.cx !== undefined ? item.cx : (x0 + x1) / 2,
    cy: item.kind === 'caption' && item.cy !== undefined ? item.cy : (y0 + y1) / 2,
    width: x1 - x0,
    height: y1 - y0,
    rotation: item.kind === 'caption' ? (item.rotation ?? 0) : 0,
  }
}

const NAMES: Record<SceneItem['kind'], string> = {
  bubble: t('Bubble'),
  caption: t('Caption'),
  balloon: t('Caption'),
  sfx: t('Effect'),
  region: t('Text'),
  path: t('Text'),
  mark: t('Mark'),
}

// What the hand drew is in the color of the hand; an area to keep clear warns.
const TINTS: Record<Region['kind'], string> = {
  text: 'rgb(var(--cl-hand))',
  sfx: 'rgb(var(--cl-hand))',
  keepout: 'rgb(var(--cl-danger))',
  censor: 'rgb(var(--cl-hand))',
  mark: 'rgb(var(--cl-hand))',
  tone: 'rgb(var(--cl-hand))',
  lines: 'rgb(var(--cl-hand))',
  frame: 'rgb(var(--cl-hand))',
  voice: 'rgb(var(--cl-hand))',
  card: 'rgb(var(--cl-hand))',
  narration: 'rgb(var(--cl-hand))',
}
function pathOf(points: [number, number][], closed: boolean) {
  return points.map(([x, y], index) => `${index ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ') + (closed ? ' Z' : '')
}

/** A shape in one flat color: white paints and black rubs out when it is used inside a mask. */
function ShapePath({ shape, color }: { shape: Shape; color: string }) {
  if (shape.type === 'polygon') return <path d={pathOf(shape.points, true)} fill={color} />
  return (
    <path
      d={pathOf(shape.points.length > 1 ? shape.points : [shape.points[0], shape.points[0]], false)}
      fill="none"
      stroke={color}
      strokeWidth={shape.width}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  )
}

/** How an area's tint follows a drag before anything is redrawn: moved, and resized or turned about its middle. */
function nudged(region: Region, nudge: { dx: number; dy: number; factor?: number; turn?: number }) {
  const box = bodyOf(region)?.box
  const cx = box ? (box[0] + box[2]) / 2 : 0
  const cy = box ? (box[1] + box[3]) / 2 : 0
  return `translate(${nudge.dx} ${nudge.dy}) rotate(${nudge.turn ?? 0} ${cx} ${cy}) translate(${cx} ${cy}) scale(${nudge.factor ?? 1}) translate(${-cx} ${-cy})`
}

/** The areas drawn by hand, tinted by what they are for; the one being drawn into stands out. */
function Areas({ slot, drawing }: { slot: Slot; drawing: Shape | null }) {
  const picked = useStore((state) => state.region)
  const nudge = useStore((state) => state.nudge)
  const hover = useStore((state) => state.hover)
  const tool = useStore((state) => state.tool)
  const live = useStore((state) => state.live)
  // An area that is drawn gets out of the way: its tint shows only while it is dragged, drawn
  // into or pointed at, not while its colours are being picked. One that is waiting for a text,
  // or is only kept clear, stays, or it could not be found again.
  const shown = (region: Region) => {
    if (slot.flags[areaKey(region.id)]?.hidden) return false
    if (region.id === live?.id || region.id === nudge?.id || tool === 'eraser') return true
    if (region.id === picked) return tool !== 'off' || region.kind === 'keepout' || (worded(region) && !region.text.trim())
    return region.id === hover || (textless(region) ? tool !== 'off' : !region.text.trim())
  }
  const rubbing = drawing && drawing.type === 'erase' ? drawing : null
  return (
    <svg viewBox={`0 0 ${slot.width} ${slot.height}`} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
      {slot.regions.filter(shown).map((region) => (region.id === live?.id ? live : region)).map((region) => (
        // What the area covers is its shapes in the order they were drawn: paint, then rub out.
        <g key={region.id} transform={nudge && nudge.id === region.id ? nudged(region, nudge) : undefined}>
          <mask id={`area-${region.id}`} maskUnits="userSpaceOnUse" x={0} y={0} width={slot.width} height={slot.height}>
            {region.shapes.map((shape, index) => (
              <ShapePath key={index} shape={shape} color={shape.type === 'erase' ? 'black' : 'white'} />
            ))}
            {/* The eraser shows what it takes away while it moves. */}
            {rubbing && <ShapePath shape={rubbing} color="black" />}
          </mask>
          <rect
            width={slot.width}
            height={slot.height}
            fill={TINTS[region.kind]}
            fillOpacity={region.id === picked ? 0.4 : 0.22}
            mask={`url(#area-${region.id})`}
          />
        </g>
      ))}
      {drawing && !rubbing && (
        <g opacity={0.45}>
          <ShapePath shape={drawing} color="rgb(var(--cl-text))" />
        </g>
      )}
    </svg>
  )
}

/** Catches the pointer while a drawing tool is on and turns each drag into a shape. */
function DrawLayer({ slot, scale, onDraw }: { slot: Slot; scale: number; onDraw: (shape: Shape | null) => void }) {
  const tool = useStore((state) => state.tool)
  const brush = useStore((state) => state.brush)
  const points = useRef<[number, number][] | null>(null)
  const ring = useRef<HTMLDivElement>(null)
  const width = Math.max(4, Math.round(brush * Math.min(slot.width, slot.height)))
  const round = tool === 'brush' || tool === 'eraser'

  /** The ring that shows how wide the brush or the eraser is, where the pointer is. */
  const follow = (event: ReactPointerEvent | null) => {
    const element = ring.current
    if (!element) return
    if (!event) {
      element.style.display = 'none'
      return
    }
    const rect = event.currentTarget.getBoundingClientRect()
    element.style.display = 'block'
    element.style.left = `${event.clientX - rect.left}px`
    element.style.top = `${event.clientY - rect.top}px`
  }

  const at = (event: ReactPointerEvent): [number, number] => {
    const rect = event.currentTarget.getBoundingClientRect()
    const x = Math.min(slot.width, Math.max(0, (event.clientX - rect.left) / scale))
    const y = Math.min(slot.height, Math.max(0, (event.clientY - rect.top) / scale))
    return [Math.round(x * 10) / 10, Math.round(y * 10) / 10]
  }
  const stamp = useStore((state) => state.stamp)
  /** The box a bubble is dragged out to; a click alone gives one of a handy size around the point. */
  const boxOfDrag = (list: [number, number][]): Box => {
    const [ax, ay] = list[0]
    const [bx, by] = list[list.length - 1]
    const keep = (box: Box): Box => {
      // Inside the image, and never flat: a bubble dragged out along one line is given the room of a few pixels.
      const [x0, y0, x1, y1] = box
      const left = Math.max(0, Math.min(x0, slot.width - MIN_BUBBLE))
      const top = Math.max(0, Math.min(y0, slot.height - MIN_BUBBLE))
      return [left, top, Math.min(slot.width, Math.max(x1, left + MIN_BUBBLE)), Math.min(slot.height, Math.max(y1, top + MIN_BUBBLE))]
    }
    if (Math.hypot(bx - ax, by - ay) * scale < 12) {
      const half = [0.13 * slot.width, 0.09 * slot.height]
      return keep([ax - half[0], ay - half[1], ax + half[0], ay + half[1]])
    }
    return keep([Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)])
  }
  // A voice box or a form is dragged out as a box, like a bubble.
  const boxed = tool === 'bubble' || tool === 'voice' || tool === 'card'
  const shapeOf = (list: [number, number][]): Shape => {
    if (tool === 'brush') return { type: 'stroke', points: list, width }
    if (tool === 'eraser') return { type: 'erase', points: list, width }
    if (tool === 'voice' || tool === 'card') {
      const [x0, y0, x1, y1] = boxOfDrag(list)
      return { type: 'polygon', points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] }
    }
    return bubbleShapes({ shape: stamp.shape, tail: 'none', box: boxOfDrag(list) })[0]
  }

  return (
    <div
      className="absolute inset-0 touch-none overflow-hidden"
      style={{ cursor: round ? 'none' : 'crosshair' }}
      onPointerLeave={() => follow(null)}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.stopPropagation()
        capture(event)
        points.current = [at(event)]
        onDraw(shapeOf(points.current))
      }}
      onPointerMove={(event) => {
        if (round) follow(event)
        const list = points.current
        if (!list) return
        const next = at(event)
        const last = list[list.length - 1]
        // A point every few screen pixels is plenty.
        if (Math.hypot(next[0] - last[0], next[1] - last[1]) * scale < 3) return
        if (boxed) list.splice(1, list.length - 1, next) // a bubble, a voice box or a form is its two corners
        else list.push(next)
        onDraw(shapeOf([...list]))
      }}
      onPointerUp={(event) => {
        const list = points.current
        points.current = null
        onDraw(null)
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
        if (!list) return
        if (tool === 'bubble') {
          useStore.getState().addBubble(boxOfDrag(list))
          return
        }
        if (tool === 'voice' || tool === 'card') {
          useStore.getState().addBox(tool, boxOfDrag(list))
          return
        }
        useStore.getState().addShape(shapeOf(list))
      }}
      onPointerCancel={() => {
        points.current = null
        onDraw(null)
      }}
    >
      {round && (
        <div
          ref={ring}
          className="pointer-events-none absolute hidden rounded-full border border-white mix-blend-difference"
          style={{ width: width * scale, height: width * scale, transform: 'translate(-50%, -50%)' }}
        />
      )}
    </div>
  )
}

/** A bubble found in the art: a click picks it, a double-click types in it. */
function FoundGrip({ index, slot, scale }: { index: number; slot: Slot; scale: number }) {
  const key = `bubble:${index}`
  const chosen = useStore((state) => state.selected === key)
  const { choose, edit } = useStore.getState()
  if (slot.flags[key]?.locked) return null
  const [x0, y0, x1, y1] = slot.bubbles[index]
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={t('Bubble {0}', index + 1)}
      title={t('Click to pick, double-click to type')}
      onPointerDown={(event) => event.button === 0 && event.stopPropagation()}
      onClick={() => choose(key)}
      onFocus={() => choose(key)}
      onDoubleClick={() => edit(key)}
      className={`absolute cursor-pointer rounded-sm outline-none ${chosen ? 'bg-cl-accent/10 ring-2 ring-cl-accent' : 'hover:bg-cl-accent/10'}`}
      style={{ left: x0 * scale, top: y0 * scale, width: (x1 - x0) * scale, height: (y1 - y0) * scale }}
    />
  )
}

/** Frames of the bubbles found in the art: numbered in reading order, dashed if left empty. */
function FoundBubbles({ slot, scale }: { slot: Slot; scale: number }) {
  const filled = new Set(slot.items.filter((item) => item.kind === 'bubble').map((item) => item.bubble))
  const wide = slot.width * scale
  const tall = slot.height * scale
  return (
    <>
    <svg viewBox={`0 0 ${slot.width} ${slot.height}`} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
      {slot.bubbles.map((box, index) => (
        <g key={index}>
          <rect
            x={box[0]}
            y={box[1]}
            width={box[2] - box[0]}
            height={box[3] - box[1]}
            fill="none"
            stroke={filled.has(index) ? 'rgb(var(--cl-accent))' : 'rgb(var(--cl-warning))'}
            strokeDasharray={filled.has(index) ? undefined : '6 4'}
            vectorEffect="non-scaling-stroke"
            strokeWidth={1.5}
          />
        </g>
      ))}
    </svg>
    {/* The numbers stand on the bubbles' corners, one size on screen whatever the size of the image. */}
    <div className="pointer-events-none absolute inset-0" aria-hidden="true">
      {slot.bubbles.map((box, index) => (
        <span
          key={index}
          className="absolute flex"
          style={{
            left: Math.max(0, Math.min(wide - 18, box[0] * scale - 9)),
            top: Math.max(0, Math.min(tall - 18, box[1] * scale - 9)),
          }}
        >
          <Pill>{index + 1}</Pill>
        </span>
      ))}
    </div>
    </>
  )
}

/** What is shown at once while something is dragged, before the server has drawn it again:
 * the art without lettering where the thing was, and the piece of the lettered image that
 * held it, moved, resized and turned the way the drag says. Rough at the edges, and gone
 * as soon as the real picture arrives. */
function Ghost({
  slot,
  scale,
  box,
  dx = 0,
  dy = 0,
  factor = 1,
  turn = 0,
  about,
}: {
  slot: Slot
  scale: number
  box: Box
  dx?: number
  dy?: number
  factor?: number
  turn?: number
  /** What it is resized and turned about, on the image; the middle of the box if not given. */
  about?: [number, number]
}) {
  const left = Math.max(0, box[0]) * scale
  const top = Math.max(0, box[1]) * scale
  const width = (Math.min(slot.width, box[2]) - Math.max(0, box[0])) * scale
  const height = (Math.min(slot.height, box[3]) - Math.max(0, box[1])) * scale
  if (width <= 0 || height <= 0) return null
  const piece = (which: 'original' | 'result') => ({
    left,
    top,
    width,
    height,
    backgroundImage: `url(${api.imageUrl(slot.session, which, which === 'original' ? (slot.revision ?? 0) : slot.version)})`,
    backgroundSize: `${slot.width * scale}px ${slot.height * scale}px`,
    backgroundPosition: `${-left}px ${-top}px`,
  })
  return (
    <>
      <div className="pointer-events-none absolute" style={piece('original')} />
      <div
        className="pointer-events-none absolute"
        style={{ ...piece('result'), transform: `translate(${dx * scale}px, ${dy * scale}px) rotate(${-turn}deg) scale(${factor})`, transformOrigin: about && `${about[0] * scale - left}px ${about[1] * scale - top}px` }}
      />
    </>
  )
}

/** The art without lettering over a part of the picture. */
function Bare({ slot, scale, box }: { slot: Slot; scale: number; box: Box }) {
  // Outlines and glows reach a little past the shapes.
  const pad = 8
  const left = Math.max(0, box[0] * scale - pad)
  const top = Math.max(0, box[1] * scale - pad)
  return (
    <div
      className="pointer-events-none absolute"
      style={{
        left,
        top,
        width: Math.min(slot.width * scale, box[2] * scale + pad) - left,
        height: Math.min(slot.height * scale, box[3] * scale + pad) - top,
        backgroundImage: `url(${api.imageUrl(slot.session, 'original', slot.revision ?? 0)})`,
        backgroundSize: `${slot.width * scale}px ${slot.height * scale}px`,
        backgroundPosition: `${-left}px ${-top}px`,
      }}
    />
  )
}

/** The box a tilted frame takes up on the image, with a little room around for outlines. */
function reach(place: Place): Box {
  const angle = (place.rotation * Math.PI) / 180
  const wide = (Math.abs(place.width * Math.cos(angle)) + Math.abs(place.height * Math.sin(angle))) * 1.12
  const tall = (Math.abs(place.width * Math.sin(angle)) + Math.abs(place.height * Math.cos(angle))) * 1.12
  return [place.cx - wide / 2, place.cy - tall / 2, place.cx + wide / 2, place.cy + tall / 2]
}

type Gesture = 'move' | 'size' | 'turn'

/** What a drag has changed so far, before the server has drawn it. */
interface Pending {
  id: string
  dx: number
  dy: number
  factor: number
  turn: number
}

const STILL: Omit<Pending, 'id'> = { dx: 0, dy: 0, factor: 1, turn: 0 }

/** A frame that can be dragged, with corners to resize it and a knob to turn it. */
function Handle({ item, slot, scale, view, frames }: { item: SceneItem; slot: Slot; scale: number; view: View; frames: Frame[] }) {
  const id = item.id as string
  const selected = useStore((state) => state.selected === id)
  const { select, setPin, clearPins, edit } = useStore.getState()
  const [pending, setPending] = useState<Pending | null>(null)
  const gesture = useRef<{ kind: Gesture; x: number; y: number; moved: boolean } | null>(null)
  const frame = useRef<HTMLDivElement>(null)
  const place = placeOf(item)

  // The server's answer replaces what the drag showed meanwhile; a render that changed nothing
  // (the item was put back where it was) ends the drag's picture too, or it would stay.
  const settled = useStore((state) => state.settled)
  useEffect(() => setPending(null), [slot.version, settled])

  if (!place || slot.flags[id]?.hidden) return null
  // A locked one lets every click through to what is behind it: it is picked from the list.
  const locked = !!slot.flags[id]?.locked
  if (locked && !selected) return null
  const pinned = id in slot.pins
  const canTurn = item.kind !== 'balloon'
  const shown = pending ?? { id, ...STILL }
  const cx = (place.cx + shown.dx) * scale
  const cy = (place.cy + shown.dy) * scale
  const width = place.width * shown.factor * scale
  const height = place.height * shown.factor * scale
  // The image turns counter-clockwise for a positive tilt; CSS turns clockwise.
  const angle = -(place.rotation + shown.turn)

  /** Everything about the item as it stands, so that changing one thing moves nothing else. */
  const pinNow = (): Pin => ({
    cx: place.cx,
    cy: place.cy,
    size: item.size,
    rotation: canTurn ? place.rotation : undefined,
    reach: item.reach,
    tall: item.tall,
    ...slot.pins[id],
  })

  const middle = () => {
    const rect = frame.current?.parentElement?.getBoundingClientRect()
    return { x: (rect?.left ?? 0) + cx, y: (rect?.top ?? 0) + cy }
  }

  const begin = (kind: Gesture) => (event: ReactPointerEvent) => {
    if (event.button !== 0) return
    event.stopPropagation()
    event.preventDefault()
    capture(event)
    gesture.current = { kind, x: event.clientX, y: event.clientY, moved: false }
    select(id)
  }

  const drag = (event: ReactPointerEvent) => {
    const active = gesture.current
    if (!active) return
    const dx = event.clientX - active.x
    const dy = event.clientY - active.y
    if (!active.moved && Math.hypot(dx, dy) < 3) return
    active.moved = true
    if (active.kind === 'move') {
      setPending({ id, ...STILL, dx: dx / scale, dy: dy / scale })
      return
    }
    const center = middle()
    if (active.kind === 'size') {
      const before = Math.hypot(active.x - center.x, active.y - center.y)
      const now = Math.hypot(event.clientX - center.x, event.clientY - center.y)
      setPending({ id, ...STILL, factor: Math.min(6, Math.max(0.2, now / Math.max(before, 1))) })
      return
    }
    const before = Math.atan2(active.y - center.y, active.x - center.x)
    const now = Math.atan2(event.clientY - center.y, event.clientX - center.x)
    setPending({ id, ...STILL, turn: -((now - before) * 180) / Math.PI })
  }

  const end = (event: ReactPointerEvent) => {
    const active = gesture.current
    gesture.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    if (!active || !active.moved || !pending) return
    const pin = pinNow()
    if (active.kind === 'move') {
      pin.cx = Math.min(slot.width, Math.max(0, place.cx + pending.dx))
      pin.cy = Math.min(slot.height, Math.max(0, place.cy + pending.dy))
    } else if (active.kind === 'size') {
      pin.size = Math.round(Math.min(slot.height * 0.6, Math.max(8, item.size * pending.factor)))
    } else {
      let turned = place.rotation + pending.turn
      while (turned > 180) turned -= 360
      while (turned < -180) turned += 360
      pin.rotation = Math.round(turned * 2) / 2
    }
    setPin(id, pin)
  }

  // Placed by the script or by hand: the frame says which by its color.
  const tone = TONES[pinned ? 'hand' : 'auto']
  const border = selected ? tone.border : pinned ? tone.soft : tone.faint
  // The handles go where they can be reached. Worked out from where the item stands, not
  // from the drag under way: a handle that changed sides under the pointer would be lost.
  const home: [number, number] = [place.cx * scale, place.cy * scale]
  const knob = placeKnob({
    center: home,
    size: [place.width * scale, place.height * scale],
    angle: -place.rotation,
    knobReach: canTurn ? KNOBS.item.reach : 0,
    viewport: view,
    obstacles: frames.filter((frame) => frame.id !== id).map((frame) => frame.box),
    margin: 6,
  })
  // "Place automatically" goes under the frame; above it when there is no room under, and
  // never on the side the knob took.
  const under = turned([[home[0], home[1] + (place.height * scale) / 2 + 18]], home[0], home[1], -place.rotation, 1)[0]
  let buttonAt: 'top' | 'bottom' = under[1] + 12 > view.bottom ? 'top' : 'bottom'
  if (knob === buttonAt) buttonAt = buttonAt === 'top' ? 'bottom' : 'top'
  return (
    <>
    {pending && <Ghost slot={slot} scale={scale} box={reach(place)} dx={pending.dx} dy={pending.dy} factor={pending.factor} turn={pending.turn} />}
    <div
      ref={frame}
      className={`group absolute ${locked ? 'pointer-events-none' : ''}`}
      style={{ left: cx, top: cy, width, height, transform: `translate(-50%, -50%) rotate(${angle}deg)` }}
    >
      <div
        role="button"
        tabIndex={0}
        aria-label={t('{0}: {1}. Drag to move.', NAMES[item.kind], item.text)}
        title={t('Double-click to type, drag to move')}
        onDoubleClick={() => edit(id)}
        onPointerDown={begin('move')}
        onPointerMove={drag}
        onPointerUp={end}
        onPointerCancel={end}
        onKeyDown={(event) => {
          // Arrow keys nudge the item.
          const step = event.shiftKey ? 10 : 1
          const by: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }
          if (event.key in by) {
            event.preventDefault()
            const pin = pinNow()
            setPin(id, { ...pin, cx: (pin.cx ?? place.cx) + by[event.key][0], cy: (pin.cy ?? place.cy) + by[event.key][1] })
          }
        }}
        onFocus={() => select(id)}
        className={`h-full w-full cursor-move touch-none rounded-sm border ${selected || pinned ? 'border-solid' : 'border-dashed'} ${border} ${
          selected ? tone.wash : ''
        } outline-none`}
      />
      <span className={`pointer-events-none absolute -top-5 left-0 whitespace-nowrap rounded bg-cl-bg px-1 text-2xs leading-4 ${tone.text} ${selected ? '' : 'hidden group-hover:block'}`}>
        {NAMES[item.kind]}
        {pinned ? t(' · placed by hand') : ''}
      </span>
      {selected && !locked && (
        <>
          <Grips sides={CORNERS} angle={angle} fill={tone.fill} begin={() => begin('size')} drag={drag} end={end} />
          {knob && (
            <>
              {/* The knob stands clear of the frame, on a stem, so it is seen at once. */}
              <div className={`pointer-events-none absolute ${KNOBS.item.stem[knob]} ${tone.fill}`} />
              <div
                title={t('Drag to turn')}
                aria-label={t('Drag to turn')}
                onPointerDown={begin('turn')}
                onPointerMove={drag}
                onPointerUp={end}
                onPointerCancel={end}
                className={`absolute ${KNOBS.item.knob[knob]} z-10 flex h-5 w-5 cursor-grab touch-none items-center justify-center rounded-full border border-cl-bg ${tone.fill} text-cl-on-accent`}
              >
                <TurnIcon />
              </div>
            </>
          )}
          {pinned && (
            <button
              type="button"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => clearPins(id)}
              className={`absolute ${buttonAt === 'bottom' ? '-bottom-7' : '-top-[46px]'} left-0 whitespace-nowrap rounded border border-cl-border bg-cl-raised px-1.5 text-2xs leading-5 text-cl-text hover:border-cl-muted`}
            >
              {t('Place automatically')}</button>
          )}
        </>
      )}
    </div>
    </>
  )
}

/** With the arrow: a click on an area picks it, a double-click types in it, a drag moves it. */
function AreaGrip({ region, slot, scale }: { region: Region; slot: Slot; scale: number }) {
  const start = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  // What the drag showed, kept until the server has drawn the area where it now is.
  const [ghost, setGhost] = useState<{ box: Box; dx: number; dy: number } | null>(null)
  const settled = useStore((state) => state.settled)
  const nudge = useStore((state) => (state.nudge?.id === region.id ? state.nudge : null))
  useEffect(() => setGhost(null), [slot.version, settled])
  const body = bodyOf(region)
  const whole = boxOf(region.shapes)
  const flags = slot.flags[areaKey(region.id)]
  // A locked one lets every click through to what is behind it: it is picked from the list.
  if (!body || !whole || flags?.hidden || flags?.locked) return null
  const { box, angle } = body
  return (
    <>
      {ghost && <Ghost slot={slot} scale={scale} box={ghost.box} dx={ghost.dx} dy={ghost.dy} />}
      <div
        data-area={region.id}
        title={worded(region) ? t('Double-click to type, drag to move') : t('Click to pick, drag to move')}
        className="absolute cursor-move touch-none"
        onPointerEnter={() => useStore.getState().setHover(region.id)}
        onPointerLeave={() => useStore.getState().setHover(null)}
        style={{
          left: ((box[0] + box[2]) / 2 + (nudge?.dx ?? 0)) * scale,
          top: ((box[1] + box[3]) / 2 + (nudge?.dy ?? 0)) * scale,
          width: (box[2] - box[0]) * scale,
          height: (box[3] - box[1]) * scale,
          transform: `translate(-50%, -50%) rotate(${angle}deg)`,
        }}
        onDoubleClick={() => worded(region) && useStore.getState().edit(areaKey(region.id))}
        onPointerDown={(event) => {
          if (event.button !== 0) return
          event.stopPropagation()
          capture(event)
          start.current = { x: event.clientX, y: event.clientY, moved: false }
          useStore.getState().pickRegion(region.id)
        }}
        onPointerMove={(event) => {
          const from = start.current
          if (!from) return
          const dx = (event.clientX - from.x) / scale
          const dy = (event.clientY - from.y) / scale
          if (!from.moved && Math.hypot(dx, dy) * scale < 3) return
          from.moved = true
          setGhost({ box: whole, dx, dy })
          useStore.getState().setNudge({ id: region.id, dx, dy })
        }}
        onPointerUp={(event) => {
          const from = start.current
          start.current = null
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
          if (from?.moved && ghost) useStore.getState().moveRegion(region.id, ghost.dx, ghost.dy)
        }}
        onPointerCancel={() => {
          start.current = null
          setGhost(null)
          useStore.getState().setNudge(null)
        }}
      />
    </>
  )
}

/** The frame of the picked area, over everything else: eight handles to resize it, a knob to turn it. */
function AreaFrame({ region, slot, scale, view, frames }: { region: Region; slot: Slot; scale: number; view: View; frames: Frame[] }) {
  const gesture = useRef<{ side: Side | 'turn'; x: number; y: number } | null>(null)
  const live = useStore((state) => (state.live?.id === region.id ? state.live : null))
  const nudge = useStore((state) => (state.nudge?.id === region.id ? state.nudge : null))
  const settled = useStore((state) => state.settled)
  // What covers the old drawing until the new one is there: what was drawn, turned with the
  // knob; the bare art while it is resized, since its text will be laid out anew.
  const [ghost, setGhost] = useState<{ box: Box; about: [number, number]; turn: number } | null>(null)
  const [bare, setBare] = useState<Box | null>(null)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    setGhost(null)
    setBare(null)
  }, [slot.version, settled])
  const body = bodyOf(region)
  const shown = live ? bodyOf(live) : body
  const whole = boxOf(region.shapes)
  if (!body || !shown || !whole) return null
  const { setLive, setNudge, fitRegion, transformRegion } = useStore.getState()
  const about: [number, number] = [(body.box[0] + body.box[2]) / 2, (body.box[1] + body.box[3]) / 2]
  const locked = !!slot.flags[areaKey(region.id)]?.locked
  const tone = TONES[region.kind === 'keepout' ? 'keepout' : 'hand']
  const wide = (shown.box[2] - shown.box[0]) * scale
  const tall = (shown.box[3] - shown.box[1]) * scale

  const begin = (side: Side | 'turn') => (event: ReactPointerEvent) => {
    if (event.button !== 0) return
    event.stopPropagation()
    event.preventDefault()
    capture(event)
    gesture.current = { side, x: event.clientX, y: event.clientY }
  }
  /** What the drag has come to: a box, or an angle. */
  const reached = (event: ReactPointerEvent) => {
    const from = gesture.current
    if (!from) return null
    if (from.side !== 'turn') return { box: draggedBox(body.box, body.angle, from.side, (event.clientX - from.x) / scale, (event.clientY - from.y) / scale, event.shiftKey), turn: 0 }
    const rect = root.current?.parentElement?.getBoundingClientRect()
    const x = (rect?.left ?? 0) + about[0] * scale
    const y = (rect?.top ?? 0) + about[1] * scale
    const turn = ((Math.atan2(event.clientY - y, event.clientX - x) - Math.atan2(from.y - y, from.x - x)) * 180) / Math.PI
    // With Shift it stops at every 15 degrees.
    return { box: null, turn: event.shiftKey ? Math.round((body.angle + turn) / 15) * 15 - body.angle : Math.round(turn * 2) / 2 }
  }
  const drag = (event: ReactPointerEvent) => {
    const now = reached(event)
    if (!now) return
    if (now.box) {
      setBare(whole)
      setLive({ ...region, ...fitted(region, now.box) })
    } else {
      setGhost({ box: whole, about, turn: now.turn })
      setNudge({ id: region.id, dx: 0, dy: 0, turn: now.turn })
    }
  }
  const end = (event: ReactPointerEvent) => {
    const now = reached(event)
    gesture.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    setLive(null)
    setNudge(null)
    if (!now || event.type === 'pointercancel') {
      setGhost(null)
      setBare(null)
    } else if (now.box) {
      if (live) fitRegion(region.id, now.box)
    } else if (now.turn) transformRegion(region.id, 1, now.turn)
  }
  // Where the area stands, not where a drag under way shows it: see Handle.
  const knob =
    placeKnob({
      center: [about[0] * scale, about[1] * scale],
      size: [(body.box[2] - body.box[0]) * scale, (body.box[3] - body.box[1]) * scale],
      angle: body.angle,
      knobReach: KNOBS.area.reach,
      viewport: view,
      obstacles: frames.filter((frame) => frame.id !== areaKey(region.id)).map((frame) => frame.box),
      margin: 6,
    }) ?? 'top'
  // On a small frame the handles of the sides would cover it: its corners are enough.
  const sides = ALL_SIDES.filter((side) => side.length === 2 || (side === 'n' || side === 's' ? wide : tall) >= 44)
  return (
    <>
      {ghost && <Ghost slot={slot} scale={scale} box={ghost.box} about={ghost.about} turn={-ghost.turn} />}
      {bare && <Bare slot={slot} scale={scale} box={bare} />}
      <div
        ref={root}
        data-frame={region.id}
        className={`pointer-events-none absolute rounded-sm border ${tone.border}`}
        style={{
          left: ((shown.box[0] + shown.box[2]) / 2 + (nudge?.dx ?? 0)) * scale,
          top: ((shown.box[1] + shown.box[3]) / 2 + (nudge?.dy ?? 0)) * scale,
          width: wide,
          height: tall,
          transform: `translate(-50%, -50%) rotate(${shown.angle + (nudge?.turn ?? 0)}deg)`,
        }}
      >
        {!locked && (
          <>
            <Grips sides={sides} angle={shown.angle} fill={tone.fill} begin={begin} drag={drag} end={end} />
            <div className={`absolute ${KNOBS.area.stem[knob]} ${tone.fill}`} />
            <div
              title={t('Drag to turn')}
              aria-label={t('Drag to turn')}
              onPointerDown={begin('turn')}
              onPointerMove={drag}
              onPointerUp={end}
              onPointerCancel={end}
              className={`pointer-events-auto absolute ${KNOBS.area.knob[knob]} z-10 flex h-5 w-5 cursor-grab touch-none items-center justify-center rounded-full border border-cl-bg ${tone.fill} text-cl-on-accent`}
            >
              <TurnIcon />
            </div>
          </>
        )}
      </div>
    </>
  )
}

/** The end of a bubble's tail: dragged, the tail points there (at a mouth); dropped on the
 * bubble, the tail is gone. A bubble without one has the dot at its edge, to pull a tail out. */
function TailGrip({ region, scale }: { region: Region; scale: number }) {
  const [at, setAt] = useState<[number, number] | null>(null)
  const dragging = useRef(false)
  const { template } = region
  if (!template) return null
  const own = tailEnd(template)
  const end = at ?? own ?? tailStart(template)
  if (!end) return null
  const { setLive, setTip } = useStore.getState()
  const where = (event: ReactPointerEvent): [number, number] => {
    const rect = (event.currentTarget.parentElement as HTMLElement).getBoundingClientRect()
    return [Math.round(((event.clientX - rect.left) / scale) * 10) / 10, Math.round(((event.clientY - rect.top) / scale) * 10) / 10]
  }
  const label = own ? t('Tail end: drag it to the speaker\'s mouth, or into the bubble for no tail') : t('Drag from here to pull out a tail')
  return (
    <div
      role="button"
      aria-label={label}
      title={label}
      className={`absolute z-20 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 cursor-crosshair touch-none rounded-full border-2 shadow ${own || at ? 'border-cl-bg bg-cl-hand' : 'border-cl-hand bg-cl-bg'}`}
      style={{ left: end[0] * scale, top: end[1] * scale }}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.stopPropagation()
        capture(event)
        dragging.current = true
      }}
      onPointerMove={(event) => {
        if (!dragging.current) return
        const tip = where(event)
        const next = tailTo(template, tip)
        setAt(tip)
        setLive({ ...region, template: next, shapes: [...bubbleShapes(next), ...extraShapes(region)] })
      }}
      onPointerUp={(event) => {
        if (!dragging.current) return
        dragging.current = false
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
        setLive(null)
        setAt(null)
        if (at) setTip(region.id, at)
      }}
      onPointerCancel={() => {
        dragging.current = false
        setLive(null)
        setAt(null)
      }}
    />
  )
}

/** Where a page for print is cut, and the area words are safe in: seen while one works, never in
 * the picture. Each line is drawn twice, dark over light, to be seen on any art. */
function PrintLines({ slot }: { slot: Slot }) {
  const print = useStore((state) => state.page.print)
  if (!print) return null
  const { cut, safe } = printLines([slot.width, slot.height], print)
  return (
    <svg viewBox={`0 0 ${slot.width} ${slot.height}`} className="pointer-events-none absolute inset-0 h-full w-full" data-print-lines="" aria-hidden="true">
      {[cut, safe].map(([x0, y0, x1, y1], index) =>
        ['#fff', '#000'].map((stroke) => (
          <rect
            key={`${index}${stroke}`}
            x={x0}
            y={y0}
            width={x1 - x0}
            height={y1 - y0}
            fill="none"
            stroke={stroke}
            strokeWidth={stroke === '#fff' ? 3 : 1}
            strokeOpacity={stroke === '#fff' ? 0.6 : 1}
            strokeDasharray={index ? '6 5' : undefined}
            vectorEffect="non-scaling-stroke"
          />
        )),
      )}
    </svg>
  )
}

/** Whose place on the canvas is kept: each page of a comic has one of its own, a picture the one Fix has. */
function useWhose() {
  const page = useStore((state) => (state.source === 'page' ? `page:${state.page.project}/${state.page.number}` : ''))
  const fixing = useWorks((state) => state.fixing) ?? ''
  return page || fixing
}

function Picture({ slot }: { slot: Slot }) {
  const showOriginal = useStore((state) => state.showOriginal)
  const showFrames = useStore((state) => state.showFrames)
  const tool = useStore((state) => state.tool)
  const pickedId = useStore((state) => state.region)
  const editing = useStore((state) => state.editing)
  // A comic page with the panels tool: its panels are worked on, not its lettering.
  const panels = useStore((state) => state.source === 'page' && state.tool === 'panels')
  const onPage = useStore((state) => state.source === 'page')
  const [drawing, setDrawing] = useState<Shape | null>(null)
  // A stroke under way when the tool changes (a key pressed, C held) would never get its pointer-up.
  useEffect(() => setDrawing(null), [tool, showOriginal])
  const picked = slot.regions.find((region) => region.id === pickedId)
  // The zoom Fix has: the wheel, the middle button, Space and the bar under the canvas.
  const canvas = useCanvasView(slot, { pad: 12, whose: useWhose() })
  const which = showOriginal || slot.empty ? 'original' : 'result'
  const { scale } = canvas
  // What can be seen of the canvas around the picture, and the frames standing on it: the
  // handles of a picked frame keep inside the one and off the others.
  const view: View = { left: -canvas.x, top: -canvas.y, right: canvas.room.width - canvas.x, bottom: canvas.room.height - canvas.y }
  const onScreen = (box: Box): Box => [box[0] * scale, box[1] * scale, box[2] * scale, box[3] * scale]
  const handled = slot.items.filter((item) => item.id && item.kind !== 'region' && item.kind !== 'path' && item.region === undefined)
  const frames: Frame[] = slot.bubbles.map((box) => ({ id: null, box: onScreen(box) }))
  for (const item of handled) {
    const place = placeOf(item)
    if (place) frames.push({ id: item.id as string, box: onScreen(reach(place)) })
  }
  /** Where the text being typed stands; an area knows that itself. */
  const typedAt = (key: string) => {
    if (areaOf(key)) return null
    const found = slot.bubbles[numberIn(key, 'bubble')]
    if (found) return { box: found, angle: 0 }
    const item = slot.items.find((entry) => entry.id === key)
    const place = item && placeOf(item)
    return place ? { box: [place.cx - place.width / 2, place.cy - place.height / 2, place.cx + place.width / 2, place.cy + place.height / 2] as Box, angle: -place.rotation } : null
  }
  const areaFrames: Frame[] = [...frames]
  for (const region of slot.regions) {
    const box = boxOf(region.shapes)
    if (box) areaFrames.push({ id: `area:${region.id}`, box: onScreen(box) })
  }
  return (
    <div className={`flex min-h-0 flex-1 flex-col ${canvas.wide ? 'fixed inset-0 z-40 bg-cl-bg' : ''}`}>
    <div
      ref={canvas.area}
      data-canvas
      className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden"
      onPointerDown={() => (tool === 'off' ? useStore.getState().choose(null) : useStore.getState().select(null))}
    >
      {scale > 0 && (
        <div className="relative shrink-0" style={canvas.style}>
          <img
            src={api.imageUrl(slot.session, which, which === 'original' ? (slot.revision ?? 0) : slot.version)}
            alt={which === 'original' ? t('The original image') : t('The lettered image')}
            className="h-full w-full select-none"
            draggable={false}
          />
          {panels && !showOriginal && <PagePanels slot={slot} scale={scale} />}
          {showFrames && !showOriginal && onPage && <PrintLines slot={slot} />}
          {showFrames && !showOriginal && !panels && (
            <>
              <FoundBubbles slot={slot} scale={scale} />
              {tool === 'off' && slot.bubbles.map((_, index) => <FoundGrip key={index} index={index} slot={slot} scale={scale} />)}
              {tool === 'off' && slot.regions.map((region) => <AreaGrip key={region.id} region={region} slot={slot} scale={scale} />)}
              {tool === 'off' &&
                handled.map((item) => <Handle key={item.id} item={item} slot={slot} scale={scale} view={view} frames={frames} />)}
              {picked && tool === 'off' && !slot.flags[areaKey(picked.id)]?.hidden && <AreaFrame key={`frame-${picked.id}`} region={picked} slot={slot} scale={scale} view={view} frames={areaFrames} />}
              <Areas slot={slot} drawing={drawing} />
            </>
          )}
          {tool !== 'off' && !panels && !showOriginal && <DrawLayer slot={slot} scale={scale} onDraw={setDrawing} />}
          {editing && !panels && !showOriginal && <Typing key={editing} id={editing} slot={slot} scale={scale} place={typedAt(editing)} />}
          {picked?.template && tool === 'off' && !slot.flags[areaKey(picked.id)]?.hidden && !slot.flags[areaKey(picked.id)]?.locked && showFrames && !showOriginal && <TailGrip key={`tail-${picked.id}`} region={picked} scale={scale} />}
        </div>
      )}
      {canvas.moving && <div aria-hidden className="absolute inset-0 z-40 cursor-grab" />}
    </div>
    <div className="flex h-10 shrink-0 items-center gap-3 border-t border-cl-border bg-background px-2 py-1">
      {panels && <span title={t('Over a panel the wheel zooms its image; with Ctrl it zooms the page.')} className="min-w-0 truncate text-xs text-cl-muted">{t('Ctrl + wheel zooms the page.')}</span>}
      <ZoomBar view={canvas} />
    </div>
    </div>
  )
}

/** Where an image is chosen: a click opens the file picker, a drop takes the file. It comes into
 * the program as any other, so that what is lettered on it can be kept. */
function DropZone() {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const take = (file: File | undefined) => {
    if (file && file.type.startsWith('image/')) void useWorks.getState().readFiles([file])
  }
  const drop = (event: DragEvent) => {
    event.preventDefault()
    event.stopPropagation() // the canvas around takes a drop too: the file would be uploaded twice
    setOver(false)
    take(event.dataTransfer.files[0])
  }
  return (
    <button
      type="button"
      onClick={() => input.current?.click()}
      onDragOver={(event) => {
        event.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={drop}
      className={`flex min-h-0 flex-1 flex-col items-center justify-center gap-2 rounded border border-dashed text-sm ${
        over ? 'border-cl-accent text-cl-text' : 'border-cl-border text-cl-muted hover:border-cl-muted'
      }`}
    >
      <span>{t('Drop an image here, or click to choose one')}</span>
      <span className="text-xs">{t('PNG, JPEG or WebP. It stays on this machine.')}</span>
      <span className="text-xs">{t('Then double-click a bubble and type.')}</span>
      <input
        ref={input}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(event) => {
          take(event.target.files?.[0])
          event.target.value = ''
        }}
      />
    </button>
  )
}

/** What to do first, when there is no image to letter yet: three steps and a way on without them. */
function FirstSteps({ title, steps }: { title: string; steps: [string, string, string] }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center">
      <div className="flex max-w-[320px] flex-col gap-3">
        <div className="text-sm font-medium text-cl-text">{title}</div>
        <ol className="flex flex-col gap-2">
          {steps.map((step, index) => (
            <li key={index} className="flex items-start gap-2 text-xs text-cl-muted">
              <Pill>{index + 1}</Pill>
              <span className="pt-px">{step}</span>
            </li>
          ))}
        </ol>
        <div>
          <Button onClick={() => useStore.getState().setSource('own')}>{t('Letter your own image')}</Button>
        </div>
      </div>
    </div>
  )
}

export function Canvas() {
  const source = useStore((state) => state.source)
  const slot = useStore((state) => state.slots[state.source])
  const hostImage = useStore((state) => state.hostImage)
  const comfy = useStore((state) => state.comfy)
  const loadFile = useStore((state) => state.loadFile)

  let body
  if (slot) body = <Picture slot={slot} />
  else if (source === 'own') body = <DropZone />
  else if (source === 'page')
    body = <div className="flex min-h-0 flex-1 items-center justify-center text-sm text-cl-muted">{t('Building the page…')}</div>
  else if (comfy)
    body = (
      <FirstSteps
        title={t('The node has no image yet')}
        steps={[t('Run the workflow once.'), t('Open this editor again from the node.'), t('Double-click a bubble and type; the node keeps everything.')]}
      />
    )
  else if (hostImage)
    body = (
      <FirstSteps
        title={t('Nothing to letter yet')}
        steps={[
          t('Generate an image in txt2img or img2img.'),
          t('Double-click a bubble and type.'),
          t('Press To gallery to put the lettered image back, or Save.'),
        ]}
      />
    )
  else body = <div className="flex min-h-0 flex-1 items-center justify-center text-sm text-cl-muted">{t('Waiting for the image…')}</div>

  return (
    <div
      data-letter-canvas=""
      className={`flex min-h-0 min-w-0 flex-1 flex-col bg-cl-bg ${slot ? '' : 'p-3'}`}
      onDragOver={(event) => {
        if (source === 'own') event.preventDefault()
      }}
      onDrop={(event) => {
        if (source !== 'own') return
        event.preventDefault()
        const file = event.dataTransfer.files[0]
        if (file && file.type.startsWith('image/')) void loadFile(file, file.name)
      }}
    >
      {body}
    </div>
  )
}
