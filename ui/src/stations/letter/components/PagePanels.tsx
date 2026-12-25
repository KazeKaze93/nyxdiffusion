import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { api } from '../api'
import { dragGutter, layoutRects, MAX_ZOOM, readingOrder, UPSCALE_WARN, viewCrop, type Gutter, type Rect } from '../pageLayout'
import { useStore } from '../store'
import type { LayoutNode, PageImage, PanelFill, Slot } from '../types'
import { t } from '@/lib/i18n'
import { pageable, PICTURE_DRAG } from '@/lib/pages'
import { useStore as useWorks } from '@/store'

/** What an image dragged from Images carries. */
export const TRAY_DRAG = 'application/x-comic-lettering-image'

/** Black or white, whichever reads better on the page's colour. */
function inkOn(background: string) {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(background.slice(at, at + 2), 16) || 0)
  return r * 0.299 + g * 0.587 + b * 0.114 > 140 ? '#000000' : '#ffffff'
}

type View = Pick<PanelFill, 'cx' | 'cy' | 'zoom'>

/** Keep receiving the pointer while it is down, where the browser allows it. */
function capture(event: ReactPointerEvent) {
  try {
    event.currentTarget.setPointerCapture(event.pointerId)
  } catch {
    // a scripted pointer: the drag still works inside the element
  }
}

/** How many panel pixels each source pixel becomes. */
function upscaleOf(fill: PanelFill, rect: Rect, view: View) {
  const crop = viewCrop([fill.width, fill.height], [rect[2] - rect[0], rect[3] - rect[1]], view)
  return (rect[2] - rect[0]) / (crop[2] - crop[0])
}

/** One panel: a click picks it, a drag moves its image, the wheel zooms it, an image file dropped on it fills it. */
function PanelBox({ id, number, rect, fill, scale, picked }: { id: string; number: number; rect: Rect; fill: PanelFill | undefined; scale: number; picked: boolean }) {
  const revision = useStore((state) => state.slots.page?.revision ?? 0)
  const background = useStore((state) => state.page.background)
  const { pickPanel, setPanelView } = useStore.getState()
  // What a drag or the wheel shows at once, before the page is built again.
  const [draft, setDraft] = useState<View | null>(null)
  const [over, setOver] = useState(false)
  const drag = useRef<{ x: number; y: number; view: View; moved: boolean } | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const wheelTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const latest = useRef<View | null>(null)
  useEffect(() => setDraft(null), [revision])

  const panelW = rect[2] - rect[0]
  const panelH = rect[3] - rect[1]
  const view: View = draft ?? { cx: fill?.cx, cy: fill?.cy, zoom: fill?.zoom }

  // The wheel zooms about the pointer. React listens to the wheel passively, so the page would scroll too: listen here.
  useEffect(() => {
    const element = box.current
    if (!element || !fill) return
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const now = latest.current ?? { cx: fill.cx, cy: fill.cy, zoom: fill.zoom }
      const crop = viewCrop([fill.width, fill.height], [panelW, panelH], now)
      const bounds = element.getBoundingClientRect()
      const fx = (event.clientX - bounds.left) / bounds.width
      const fy = (event.clientY - bounds.top) / bounds.height
      // The source point under the pointer stays under it.
      const px = crop[0] + fx * (crop[2] - crop[0])
      const py = crop[1] + fy * (crop[3] - crop[1])
      const zoom = Math.min(MAX_ZOOM, Math.max(1, (now.zoom ?? 1) * Math.exp(-event.deltaY * 0.0015)))
      const factor = (now.zoom ?? 1) / zoom
      const width = (crop[2] - crop[0]) * factor
      const height = (crop[3] - crop[1]) * factor
      const next = { zoom, cx: px - fx * width + width / 2, cy: py - fy * height + height / 2 }
      const settled = viewCrop([fill.width, fill.height], [panelW, panelH], next)
      const kept = { zoom, cx: (settled[0] + settled[2]) / 2, cy: (settled[1] + settled[3]) / 2 }
      latest.current = kept
      setDraft(kept)
      clearTimeout(wheelTimer.current)
      wheelTimer.current = setTimeout(() => {
        latest.current = null
        setPanelView(id, kept)
      }, 350)
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [fill, panelW, panelH, id, setPanelView])

  const down = (event: ReactPointerEvent) => {
    if (event.button !== 0) return
    event.stopPropagation()
    pickPanel(id)
    if (!fill) return
    capture(event)
    drag.current = { x: event.clientX, y: event.clientY, view, moved: false }
  }
  const move = (event: ReactPointerEvent) => {
    const from = drag.current
    if (!from || !fill) return
    const dx = event.clientX - from.x
    const dy = event.clientY - from.y
    if (!from.moved && Math.hypot(dx, dy) < 3) return
    from.moved = true
    const crop = viewCrop([fill.width, fill.height], [panelW, panelH], from.view)
    // Screen pixels to source pixels: the image follows the pointer.
    const perSource = (panelW * scale) / (crop[2] - crop[0])
    const next = { zoom: from.view.zoom, cx: (crop[0] + crop[2]) / 2 - dx / perSource, cy: (crop[1] + crop[3]) / 2 - dy / perSource }
    const settled = viewCrop([fill.width, fill.height], [panelW, panelH], next)
    setDraft({ zoom: from.view.zoom, cx: (settled[0] + settled[2]) / 2, cy: (settled[1] + settled[3]) / 2 })
  }
  const up = (event: ReactPointerEvent) => {
    const from = drag.current
    drag.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    if (from?.moved && draft) setPanelView(id, draft)
  }

  // While a drag or the wheel is under way, the image is shown here from its source.
  let preview = null
  if (fill && draft) {
    const crop = viewCrop([fill.width, fill.height], [panelW, panelH], draft)
    const perSource = (panelW * scale) / (crop[2] - crop[0])
    preview = (
      <img
        src={api.imageUrl(fill.session, 'original', 0)}
        alt=""
        draggable={false}
        className="pointer-events-none absolute max-w-none select-none"
        style={{ left: -crop[0] * perSource, top: -crop[1] * perSource, width: fill.width * perSource, height: fill.height * perSource }}
      />
    )
  }
  const upscale = fill ? upscaleOf(fill, rect, view) : null
  const soft = upscale !== null && upscale > UPSCALE_WARN
  return (
    <div
      ref={box}
      data-comic-panel={number}
      role="group"
      aria-label={fill ? t('Panel {0}: {1}. Drag to move the image, wheel to zoom.', number, fill.name) : t('Panel {0} is empty', number)}
      className={`absolute touch-none overflow-hidden ${fill ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'} ${
        picked ? 'outline outline-2 outline-cl-accent' : over ? 'outline outline-2 outline-cl-hand' : 'outline outline-1 outline-cl-accent/40 hover:outline-cl-accent'
      }`}
      style={{ left: rect[0] * scale, top: rect[1] * scale, width: panelW * scale, height: panelH * scale }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => {
        drag.current = null
        setDraft(null)
      }}
      onDragOver={(event) => {
        event.preventDefault()
        event.stopPropagation()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault()
        event.stopPropagation()
        setOver(false)
        // An image dragged from Images, or files: the first into this panel, the next ones into the empty panels after it.
        const kept = event.dataTransfer.getData(TRAY_DRAG)
        if (kept) {
          useStore.getState().putImage(JSON.parse(kept) as PageImage, id)
          return
        }
        const picture = event.dataTransfer.getData(PICTURE_DRAG)
        if (picture) {
          void useStore.getState().putPicture(picture, id)
          return
        }
        const files = Array.from(event.dataTransfer.files)
        if (files.length) void useStore.getState().addFiles(files, id)
      }}
    >
      {preview}
      {!fill && (
        // The page's own colour shows through: the words are written in ink that reads on it.
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-0.5 p-2 text-center" style={{ color: inkOn(background) }}>
          <button
            type="button"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => {
              const state = useStore.getState()
              pickPanel(id)
              state.setOpen('pictures', true)
              useStore.setState({ picturesFrom: state.picturesFrom === 'tray' && !useWorks.getState().tray.some(pageable) ? 'library' : state.picturesFrom })
              document.getElementById('cl-pictures-body')?.scrollIntoView({ block: 'nearest' })
            }}
            className="rounded px-2 py-1 text-sm font-semibold outline-none hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
          >
            {t('+ Add image')}</button>
          {panelW * scale > 150 && panelH * scale > 90 && <span className="text-xs opacity-70">{t('drop it here or choose on the right')}</span>}
        </div>
      )}
      <span
        className={`pointer-events-none absolute left-1 top-1 rounded px-1.5 text-2xs leading-5 ${
          soft ? 'bg-cl-warning text-cl-bg' : 'bg-cl-bg/80 text-cl-text'
        }`}
        title={soft ? t('Each source pixel becomes {0} panel pixels: the panel will look soft. Zoom out or use a larger image.', upscale?.toFixed(2)) : undefined}
      >
        {number}
        {upscale !== null && ` · ×${upscale.toFixed(2)}${soft ? ` ${t('soft')}` : ''}`}
      </span>
    </div>
  )
}

/** A gap between two panels: dragged, it gives one of them room from the other. */
function GutterGrip({ gutter, scale, onDraft, onDone }: { gutter: Gutter; scale: number; onDraft: (by: number) => void; onDone: (by: number) => void }) {
  const start = useRef<number | null>(null)
  const across = gutter.axis === 'cols'
  const [x0, y0, x1, y1] = gutter.rect
  // At least 10 screen pixels to take hold of, however thin the gutter is on screen.
  const thick = Math.max(10, (across ? x1 - x0 : y1 - y0) * scale)
  const at = (event: ReactPointerEvent) => (across ? event.clientX : event.clientY)
  return (
    <div
      title={t('Drag to resize the panels on both sides')}
      className={`absolute z-10 touch-none rounded-sm hover:bg-cl-accent/40 ${across ? 'cursor-col-resize' : 'cursor-row-resize'}`}
      style={
        across
          ? { left: ((x0 + x1) / 2) * scale - thick / 2, top: y0 * scale, width: thick, height: (y1 - y0) * scale }
          : { left: x0 * scale, top: ((y0 + y1) / 2) * scale - thick / 2, width: (x1 - x0) * scale, height: thick }
      }
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.stopPropagation()
        capture(event)
        start.current = at(event)
      }}
      onPointerMove={(event) => {
        if (start.current === null) return
        onDraft((at(event) - start.current) / scale)
      }}
      onPointerUp={(event) => {
        if (start.current === null) return
        const by = (at(event) - start.current) / scale
        start.current = null
        onDone(by)
      }}
      onPointerCancel={() => {
        start.current = null
        onDraft(0)
      }}
    />
  )
}

/** The panels of a comic page over its picture, with the panels tool: pick, move and zoom the
 * images, drop images in, drag the gutters. */
export function PagePanels({ slot, scale }: { slot: Slot; scale: number }) {
  const page = useStore((state) => state.page)
  const picked = useStore((state) => state.panel)
  // A gutter being dragged: the layout it gives, shown before the page is built again.
  const [draft, setDraft] = useState<LayoutNode | null>(null)
  useEffect(() => setDraft(null), [slot.revision])
  const layout = draft ?? page.layout
  const { rects, gutters } = layoutRects({ ...page, layout })
  const ids = readingOrder(rects, page.gutter)
  return (
    <div className="absolute inset-0" onPointerDown={() => useStore.getState().pickPanel(null)}>
      {ids.map((id, index) =>
        rects[id] ? (
          <PanelBox key={id} id={id} number={index + 1} rect={rects[id]} fill={page.panels[id]} scale={scale} picked={picked === id} />
        ) : null,
      )}
      {layoutRects(page).gutters.map((gutter, index) => (
        <GutterGrip
          key={`${gutter.path.join('.')}:${gutter.index}:${index}`}
          gutter={gutters[index] ?? gutter}
          scale={scale}
          onDraft={(by) => setDraft(by ? dragGutter(page.layout, gutter, by) : null)}
          onDone={(by) => {
            if (Math.abs(by) < 1) {
              setDraft(null)
              return
            }
            useStore.getState().changePage({ layout: dragGutter(page.layout, gutter, by) })
          }}
        />
      ))}
    </div>
  )
}
