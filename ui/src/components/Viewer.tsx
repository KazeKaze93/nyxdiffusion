import { useEffect, useRef, useState, type PointerEvent, type ReactNode, type WheelEvent } from 'react'
import { Check, Tag } from 'lucide-react'

import { api } from '@/api'
import { RegionChip, RegionsSection } from '@/components/RegionMark'
import { useClosing } from '@/lib/closing'
import { drawMap, mapFromSplit, mapSize, readMap, type PaintMap } from '@/lib/paintmap'
import { layoutOf } from '@/lib/regions'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import { SECTIONS } from '@/stations/adjust/sections'
import type { Picture, Regions, Sheet } from '@/types'

interface Lens {
  zoom: number
  x: number
  y: number
}

const START: Lens = { zoom: 1, x: 0, y: 0 }
const MAX_ZOOM = 8
/** The bar under the picture, when the picture leaves no room at its sides. */
const STRIP = 40
/** Free room wanted at each side of the fitted picture for the panels to stand there. */
const SIDE_ROOM = 336

/** Each part of a picture's regions as the outline of its mask, in its colour: bands, a grid
 * and painted parts alike (handoff 17 §5). */
function PartOutlines({ regions, width, height }: { regions: Regions; width: number; height: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const painted = layoutOf(regions) === 'paint' ? regions.map : undefined
  useEffect(() => {
    let live = true
    const size = mapSize(width || 1024, height || 1024)
    const draw = (map: PaintMap | null) => {
      if (live && map && canvas.current) drawMap(canvas.current, map, 0, 1)
    }
    if (painted) readMap(painted).then(draw)
    else draw(mapFromSplit(regions, size.width, size.height))
    return () => {
      live = false
    }
  }, [regions, painted, width, height])
  return <canvas ref={canvas} className="absolute inset-0 size-full" />
}

/** One picture in a pane. Every pane is moved by the same lens, so two pictures side by side
 * always show the same spot at the same size. Nothing is drawn over the picture, except the
 * parts of its regions while the pointer is over the section that tells of them (`parts`). */
function Pane({ id, lens, onSize, parts }: { id: string; lens: Lens; onSize?: (width: number, height: number) => void; parts?: Regions | null }) {
  const picture = useRef<HTMLImageElement>(null)
  const transform = `translate(${lens.x}px, ${lens.y}px) scale(${lens.zoom})`
  const image = picture.current
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden bg-canvas">
      <img
        ref={picture}
        src={api.imageUrl(id, 'full')}
        alt=""
        draggable={false}
        data-viewed={id}
        onLoad={(event) => onSize?.(event.currentTarget.naturalWidth, event.currentTarget.naturalHeight)}
        className="max-h-full max-w-full select-none"
        style={{ transform, transformOrigin: 'center' }}
      />
      {parts && image && (
        // Over the picture as it lies on the page, moved by the same lens.
        <div
          aria-hidden
          className="pointer-events-none absolute"
          style={{ left: image.offsetLeft, top: image.offsetTop, width: image.offsetWidth, height: image.offsetHeight, transform, transformOrigin: 'center' }}
        >
          <PartOutlines regions={parts} width={image.naturalWidth} height={image.naturalHeight} />
        </div>
      )}
    </div>
  )
}

/** A key, in a small box. */
function Key({ children }: { children: ReactNode }) {
  return (
    <kbd className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-[4px] border border-input px-1 font-sans text-xs text-muted-foreground">
      {children}
    </kbd>
  )
}

/** Picked or rejected, as a pill; nothing for a picture that is neither. */
function State({ picture, small }: { picture: Picture | undefined; small?: boolean }) {
  if (!picture || (!picture.picked && !picture.rejected)) return null
  return (
    <span
      className={cn(
        'flex shrink-0 items-center gap-1 self-start rounded-full px-2.5 text-xs font-semibold',
        small ? 'h-[22px] self-center' : 'h-7',
        picture.picked ? 'bg-chosen text-[hsl(var(--canvas))]' : 'bg-secondary font-normal text-muted-foreground',
      )}
    >
      {picture.picked && <Check className="size-3.5" strokeWidth={3} aria-hidden />}
      {picture.picked ? 'Picked' : 'Rejected'}
    </span>
  )
}

/** A card's name as its title: what follows its category, as the packs are read. */
const cardTitle = (name: string) => (name.includes('_') ? name.split('_').slice(1).join(' ') : name.includes('-') ? name.split('-').slice(1).join(' ') : name)
const modelName = (name: string) =>
  name
    .replace(/^.*[\\/]/, '')
    .replace(/\s*\[[0-9a-f]+\]$/i, '')
    .replace(/\.(safetensors|sft|ckpt)$/i, '')
const seedOf = (picture: Picture | undefined) => (picture ? String(picture.params.subseed ?? picture.params.seed ?? '') : '')

/** How a picture was made, to read: its own words, its cards in their order, its settings, its
 * sheet. What the picture does not say of itself is left out. */
/** What Adjust changed, by the names of its sections, Parts last. */
function adjustedLine(stack: unknown) {
  const given = (stack ?? {}) as { steps?: { op: string; on?: boolean }[]; parts?: { on?: boolean }[] }
  const ops = (given.steps ?? []).filter((step) => step.on !== false).map((step) => step.op)
  const names = SECTIONS.filter((section) => section.ops.some((op) => ops.includes(op))).map((section) => section.title)
  if ((given.parts ?? []).some((part) => part.on !== false)) names.push('Parts')
  return names.join(' · ') || 'Nothing changed'
}

function Made({ picture, sheet }: { picture: Picture | undefined; sheet: Sheet | undefined }) {
  const names = useStore((state) => state.options?.names)
  if (!picture) return null
  const params = picture.params
  /** A sampler or a schedule under the name the statistics count it by. */
  const named = (key: 'sampler' | 'scheduler') => {
    const value = params[key] ?? ''
    return names?.[key]?.[value] ?? value
  }
  const words = (params.own?.prompt ?? params.prompt ?? '').trim()
  const cards = params.cards ?? []
  const drawn = params.drawn ?? []
  const settings = [
    params.model ? modelName(params.model) : '',
    params.steps ? `${params.steps} steps` : '',
    params.cfg !== undefined ? `CFG ${params.cfg}` : '',
    named('sampler'),
    named('scheduler'),
  ]
    .filter(Boolean)
    .join(' · ')
  const block = (label: string, body: ReactNode) => (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      {body}
    </div>
  )
  return (
    <div className="flex flex-col gap-3 text-[13px] leading-snug">
      <h2 className="text-sm font-semibold">How it was made</h2>
      {words && block('Your own words', <p className="whitespace-pre-wrap break-words">{words}</p>)}
      {cards.length > 0 &&
        block(
          'Cards, in prompt order',
          <ul className="flex flex-wrap gap-1">
            {cards.map((card) => (
              <li key={`${card.source}\n${card.name}`} className="rounded-full border border-input px-2 py-0.5 text-xs" title={card.name}>
                {cardTitle(card.name)}
              </li>
            ))}
          </ul>,
        )}
      {drawn.length > 0 &&
        block(
          'Drawn for this picture',
          <>
            <ul className="flex flex-wrap gap-1">
              {drawn.map((card, index) => (
                <li key={`${index}:${card.source}\n${card.name}`} title={card.source} className="flex h-6 items-center rounded-md border border-input px-2 text-xs">
                  {card.region !== undefined && `${card.region + 1} · `}
                  {card.category} → {cardTitle(card.name)}
                </li>
              ))}
            </ul>
            {params.own?.prompt && <p className="break-words text-[11px] text-muted-foreground">Its words as written: {params.own.prompt}</p>}
          </>,
        )}
      {settings && block('Settings', <p className="tabular-nums">{settings}</p>)}
      {picture.adjusted && block('Adjusted', <p>{adjustedLine(picture.adjusted.stack)}</p>)}
      {sheet &&
        block(
          'Sheet',
          <p className="tabular-nums">
            {new Date(sheet.created * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · {sheet.pictures.length}{' '}
            {sheet.pictures.length === 1 ? 'picture' : 'pictures'}
          </p>,
        )}
    </div>
  )
}

const ROW = 'flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-[13px] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60'
const CHIP = 'flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60'

/** A picture large, over the whole page. The wheel zooms, a drag moves, the arrows step through
 * the sheet. C keeps the picture on the left and the arrows then bring others beside it.
 *
 * What is said about the picture and what can be done with it stands beside it when it leaves
 * room at both sides, and in a bar under it when it does not, or when two are shown. */
export function Viewer() {
  const viewing = useStore((state) => state.viewing)
  const sheets = useStore((state) => state.sheets)
  const tray = useStore((state) => state.tray)
  const tagger = useStore((state) => !!state.options?.tagger)
  const [lens, setLens] = useState<Lens>(START)
  const [box, setBox] = useState({ width: window.innerWidth, height: window.innerHeight })
  const [loaded, setLoaded] = useState<{ id: string; width: number; height: number } | null>(null)
  const [made, setMade] = useState(false) // "How it was made", open over the picture
  const [menu, setMenu] = useState(false)
  // The pointer over the section `The regions`: its parts are drawn on the picture.
  const [pointing, setPointing] = useState(false)
  const madeInside = useRef<HTMLDivElement>(null)
  const menuInside = useRef<HTMLDivElement>(null)
  const over = useRef(false) // a panel lies over the picture: Esc closes it first
  over.current = made || menu
  const drag = useRef<{ x: number; y: number; lens: Lens } | null>(null)
  const id = viewing ? viewing.ids[viewing.index] : null
  useClosing(made, () => setMade(false), madeInside)
  useClosing(menu, () => setMenu(false), menuInside)

  useEffect(() => {
    const onResize = () => setBox({ width: window.innerWidth, height: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    if (!viewing) return
    // Each opening starts at the whole picture; stepping through a sheet keeps the spot.
    setLens(START)
    setMade(false)
    setMenu(false)
    setPointing(false)
    const onKey = (event: KeyboardEvent) => {
      const state = useStore.getState()
      const now = state.viewing
      if (!now || event.ctrlKey || event.metaKey || event.altKey) return
      const here = now.ids[now.index]
      const picture = state.find(here)
      const key = event.key.toLowerCase()
      if (key === 'escape') {
        // A panel over the picture closes first (it hears the key itself); the viewer on the next press.
        if (over.current) return
        state.view(null)
      } else if (key === 'arrowright' || key === 'arrowleft') {
        const index = now.index + (key === 'arrowright' ? 1 : -1)
        if (index >= 0 && index < now.ids.length) state.view({ ...now, index })
      } else if (key === 'c') state.view({ ...now, beside: now.beside === null ? here : null })
      else if (key === '0') setLens(START)
      else if (picture && (key === 'p' || key === ' ')) void state.mark(here, { picked: !picture.picked })
      else if (picture && key === 'x') void state.mark(here, { rejected: !picture.rejected })
      else if (picture && key === 'm') void state.moreLike(here)
      else return
      // The page under the viewer must not hear the same key.
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
    // One listener for as long as the viewer is open; it reads the store each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewing !== null])

  if (!viewing || !id) return null
  const { view, mark, moreLike, recipeFrom, referenceFrom, putTags } = useStore.getState()
  const find = (picture: string) => {
    for (const sheet of sheets) {
      const found = sheet.pictures.find((entry) => entry.id === picture)
      if (found) return found
    }
    return undefined
  }

  /** The picture on show, when it is one of a sheet: only such a one can be picked or rejected. */
  const current = find(id)
  const beside = viewing.beside !== null && viewing.beside !== id ? viewing.beside : null
  const kept = beside ? find(beside) : undefined
  // A finished, fixed or lettered picture is not on a sheet: what is known of it is its draft's.
  const draft = current ?? tray.find((entry) => entry.final === id || entry.id === id) ?? kept
  const sheet = draft ? sheets.find((entry) => entry.id === draft.sheet) : undefined
  const finished = !current && !!draft // opened from the tray: the newest version of a picked picture

  // The size of the picture: as the page knows it, or as the file says once it is there.
  const size =
    loaded && loaded.id === id ? { width: loaded.width, height: loaded.height } : current ? { width: current.width, height: current.height } : null
  const fitted = (width: number, height: number) => (size ? Math.min(width / size.width, height / size.height, 1) : 1)
  // Room at both sides of the picture fitted to the whole window: the panels stand there. A
  // finished picture whose file is not there yet has the proportions of its draft.
  const shape = size ?? (draft ? { width: draft.width, height: draft.height } : null)
  const whole = fitted(box.width, box.height)
  const side =
    !beside && !!shape && (box.width - (size ? size.width * whole : (box.height * shape.width) / shape.height)) / 2 >= SIDE_ROOM
  const fit = side ? whole : fitted(beside ? (box.width - 1) / 2 : box.width, box.height - STRIP)
  const scale = fit * lens.zoom
  const one = Math.abs(scale - 1) < 0.005
  const of = size ? ` of ${size.width} × ${size.height}` : ''
  const scaleLine = one ? `1 : 1${of}` : lens.zoom === 1 ? `Fits the window · ${Math.round(scale * 100)}%${of}` : `${Math.round(scale * 100)}%${of}`
  /** One picture pixel on one pixel of the page; the middle of the view stays where it is. */
  const oneToOne = () => {
    const zoom = Math.min(MAX_ZOOM, Math.max(1, 1 / fit))
    if (zoom === 1) return setLens(START)
    setLens({ zoom, x: (lens.x * zoom) / lens.zoom, y: (lens.y * zoom) / lens.zoom })
  }

  const onWheel = (event: WheelEvent) => {
    const zoom = Math.min(MAX_ZOOM, Math.max(1, lens.zoom * Math.pow(1.0015, -event.deltaY)))
    // Back at the whole picture, it sits in the middle again.
    setLens(zoom === 1 ? START : { ...lens, zoom })
  }
  const onDown = (event: PointerEvent<HTMLDivElement>) => {
    if (lens.zoom === 1 || (event.target as HTMLElement).closest('[data-panel]')) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { x: event.clientX, y: event.clientY, lens }
  }
  const onMove = (event: PointerEvent) => {
    const from = drag.current
    if (from) setLens({ ...from.lens, x: from.lens.x + event.clientX - from.x, y: from.lens.y + event.clientY - from.y })
  }
  const onUp = () => {
    drag.current = null
  }

  const position = viewing.ids.length > 1 ? `${viewing.index + 1} of ${viewing.ids.length}` : ''
  const seed = seedOf(draft)
  const pick = () => current && void mark(id, { picked: !current.picked })
  const reject = () => current && void mark(id, { rejected: !current.rejected })
  const compare = () => view({ ...viewing, beside: viewing.beside === null ? id : null })
  const oneButton = (
    <button
      type="button"
      onClick={oneToOne}
      title="One pixel of the picture on one pixel of the screen"
      className="flex h-6 shrink-0 items-center rounded-md border border-input px-2 text-xs tabular-nums text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
    >
      1 : 1
    </button>
  )
  // In the bar, the words of M and C go first when the room is short, then "How it was made".
  const room = beside ? box.width / 2 : box.width
  const words = room >= (beside ? 700 : 1180)
  const madeInBar = !beside && box.width >= 980

  const stage = (
    <div
      className="relative flex min-h-0 flex-1 gap-px bg-border"
      style={{ cursor: lens.zoom > 1 ? 'grab' : 'default', touchAction: 'none' }}
      onWheel={onWheel}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      {beside !== null && <Pane id={beside} lens={lens} />}
      <Pane id={id} lens={lens} onSize={(width, height) => setLoaded({ id, width, height })} parts={pointing && !beside ? draft?.params.regions : null} />
      {side && (
        <>
          <aside
            data-panel
            aria-label="About the picture"
            className="absolute bottom-0 left-5 top-0 flex w-[300px] flex-col gap-3.5 bg-[hsl(var(--canvas)/0.85)] py-5"
          >
            <p className="flex items-baseline gap-2.5">
              {position && <span className="text-[22px] font-semibold leading-none tabular-nums">{position}</span>}
              {seed && <span className="text-xs tabular-nums text-muted-foreground">seed {seed}</span>}
            </p>
            <State picture={current} />
            <p className="flex items-center gap-2 text-xs tabular-nums text-muted-foreground">
              <span className="min-w-0">{scaleLine}</span>
              {oneButton}
            </p>
            <hr className="border-border" />
            <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
              <RegionsSection picture={draft} onPoint={setPointing} />
              <Made picture={draft} sheet={sheet} />
            </div>
          </aside>
          <aside data-panel aria-label="What can be done" className="absolute bottom-0 right-5 top-0 flex w-[300px] flex-col gap-0.5 bg-[hsl(var(--canvas)/0.85)] py-5">
            {current && (
              <>
                <button type="button" onClick={pick} className={cn(ROW, current.picked && 'font-semibold text-chosen')}>
                  <Key>P</Key>
                  {current.picked ? 'Picked · press to take back' : 'Pick'}
                </button>
                <button type="button" onClick={reject} className={cn(ROW, current.rejected && 'text-muted-foreground')}>
                  <Key>X</Key>
                  {current.rejected ? 'Rejected · press to take back' : 'Reject'}
                </button>
                <button type="button" onClick={() => void moreLike(id)} className={ROW}>
                  <Key>M</Key>
                  More like this
                </button>
              </>
            )}
            <button type="button" onClick={compare} className={ROW}>
              <Key>C</Key>
              Keep beside the next ones
            </button>
            {current && (
              <>
                <hr className="my-2 border-border" />
                <button
                  type="button"
                  onClick={() => void recipeFrom(id)}
                  title="Keep how this picture was made as a recipe: its words, cards, settings and seed"
                  className={ROW}
                >
                  Save as a recipe
                </button>
                <button
                  type="button"
                  onClick={() => void referenceFrom(id)}
                  title="Keep this picture as a reference card: for its pose, for who is in it, or for its style"
                  className={ROW}
                >
                  Use as a reference
                </button>
                {tagger && (
                  <button type="button" onClick={() => void putTags({ id })} title="Read its booru tags and put them at the end of Compose's own words" className={ROW}>
                    <Tag className="size-3 shrink-0" aria-hidden />
                    Take its tags
                  </button>
                )}
              </>
            )}
            <hr className="my-2 border-border" />
            {viewing.ids.length > 1 && (
              <p className="flex h-7 items-center gap-2.5 px-2 text-xs text-muted-foreground">
                <Key>← →</Key>
                Step through the sheet
              </p>
            )}
            <p className="flex h-7 items-center gap-2.5 px-2 text-xs text-muted-foreground">
              <Key>0</Key>
              Wheel zooms, drag moves, 0 resets
            </p>
            <button type="button" onClick={() => view(null)} className={cn(ROW, 'mt-auto')}>
              <Key>Esc</Key>
              Close
            </button>
          </aside>
        </>
      )}
    </div>
  )

  /** The check's chip in the bar: a click opens the section `The regions` where `How it was made` opens. */
  const chip = draft?.params.region_check && !beside && (
    <button
      type="button"
      title="The regions: how each part held"
      onClick={() => (madeInBar ? setMade(true) : setMenu(true))}
      className="shrink-0 rounded-[11px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
    >
      <RegionChip picture={draft} />
    </button>
  )

  /** The buttons of the bar: what can be done with the picture the keys act on. */
  const actions = (
    <span className="ml-auto flex shrink-0 items-center gap-0.5">
      {current && (
        <>
          <button type="button" onClick={pick} className={cn(CHIP, current.picked && 'font-semibold text-chosen')}>
            <Key>P</Key>
            {current.picked ? 'Picked' : 'Pick'}
          </button>
          <button type="button" onClick={reject} className={cn(CHIP, current.rejected && 'text-muted-foreground')}>
            <Key>X</Key>
            {current.rejected ? 'Rejected' : 'Reject'}
          </button>
          <button type="button" onClick={() => void moreLike(id)} title="More like this" aria-label="More like this" className={CHIP}>
            <Key>M</Key>
            {words && 'More like this'}
          </button>
        </>
      )}
      <button type="button" onClick={compare} title={beside ? 'Stop comparing' : 'Keep beside the next ones'} aria-label={beside ? 'Stop comparing' : 'Keep beside'} className={CHIP}>
        <Key>C</Key>
        {(words || finished) && (beside ? 'Stop comparing' : 'Keep beside')}
      </button>
      {draft && madeInBar && (
        <div ref={madeInside} className="flex">
          <button type="button" aria-expanded={made} onClick={() => setMade(!made)} className={cn(CHIP, made && 'bg-accent')}>
            How it was made
          </button>
          {made && (
            <div
              role="dialog"
              aria-label="How it was made"
              className="scroll-thin absolute bottom-full right-2 z-10 mb-2 flex max-h-[calc(100vh-80px)] w-[320px] flex-col gap-4 overflow-y-auto rounded-lg border bg-card p-4 shadow-lg"
            >
              <RegionsSection picture={draft} onPoint={setPointing} />
              <Made picture={draft} sheet={sheet} />
            </div>
          )}
        </div>
      )}
      {(current || (draft && !madeInBar)) && (
        <div ref={menuInside} className="flex">
          <button type="button" aria-label="More" aria-expanded={menu} title="More" onClick={() => setMenu(!menu)} className={cn(CHIP, 'tracking-widest', menu && 'bg-accent')}>
            ···
          </button>
          {menu && (
            <div role="menu" className="scroll-thin absolute bottom-full right-2 z-10 mb-2 flex max-h-[calc(100vh-80px)] w-[320px] flex-col gap-0.5 overflow-y-auto rounded-lg border bg-card p-2 shadow-lg">
              {current && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    className={ROW}
                    onClick={() => {
                      setMenu(false)
                      void recipeFrom(id)
                    }}
                  >
                    Save as a recipe
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className={ROW}
                    onClick={() => {
                      setMenu(false)
                      void referenceFrom(id)
                    }}
                  >
                    Use as a reference
                  </button>
                  {tagger && (
                    <button
                      type="button"
                      role="menuitem"
                      className={ROW}
                      onClick={() => {
                        setMenu(false)
                        void putTags({ id })
                      }}
                    >
                      <Tag className="size-3 shrink-0" aria-hidden />
                      Take its tags
                    </button>
                  )}
                </>
              )}
              {draft && !madeInBar && (
                <div className={cn('flex flex-col gap-4 p-2', current && 'mt-1 border-t pt-3')}>
                  <RegionsSection picture={draft} onPoint={setPointing} />
                  <Made picture={draft} sheet={sheet} />
                </div>
              )}
            </div>
          )}
        </div>
      )}
      <button type="button" onClick={() => view(null)} className={CHIP}>
        <Key>Esc</Key>
        Close
      </button>
    </span>
  )

  return (
    <div role="dialog" aria-modal="true" aria-label="Picture, large" className="absolute inset-0 z-30 flex flex-col bg-canvas">
      {stage}
      {!side && (
        <div data-panel className="relative flex h-10 shrink-0 bg-card text-[13px]">
          {beside ? (
            <>
              <div className="flex min-w-0 flex-1 items-center gap-3 border-r px-3">
                <span className="shrink-0 font-semibold">{finished ? 'Draft' : 'Kept'}</span>
                {seedOf(kept) && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">seed {seedOf(kept)}</span>}
                <State picture={kept} small />
                <span className="ml-auto min-w-0 truncate text-xs tabular-nums text-muted-foreground">
                  Both halves zoom and move together · {lens.zoom === 1 ? `fits the window, ${Math.round(scale * 100)}%` : one ? '1 : 1' : `${Math.round(scale * 100)}%`}
                </span>
                {oneButton}
              </div>
              <div className="flex min-w-0 flex-1 items-center gap-3 px-3">
                <span className="shrink-0 font-semibold tabular-nums">{finished ? 'Finished' : position}</span>
                <span className="min-w-0 truncate text-xs tabular-nums text-muted-foreground">
                  {seed && `seed ${seed}`}
                  {finished ? of && ` · ${size?.width} × ${size?.height}` : ' · the keys act on this one'}
                </span>
                <State picture={current} small />
                {actions}
              </div>
            </>
          ) : (
            <div className="flex min-w-0 flex-1 items-center gap-3 px-3">
              {position && <span className="shrink-0 font-semibold tabular-nums">{position}</span>}
              {seed && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">seed {seed}</span>}
              <State picture={current} small />
              <span className="min-w-0 truncate text-xs tabular-nums text-muted-foreground">{scaleLine}</span>
              {oneButton}
              {chip}
              {actions}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
