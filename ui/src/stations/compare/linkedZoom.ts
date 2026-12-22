import { useEffect, useRef, useState, type PointerEvent } from 'react'

/** How far every cell of a plot is zoomed, all of them at the same place of their picture: the
 * left and top edge of what is seen, as parts of the picture (0 to 1). */
export interface Zoom {
  scale: number
  left: number
  top: number
}

export const WHOLE: Zoom = { scale: 1, left: 0, top: 0 }
const MOST = 8
const STEP = 1.25

const kept = (scale: number, left: number, top: number): Zoom => {
  const s = Math.min(MOST, Math.max(1, scale))
  if (s < 1.01) return WHOLE
  const edge = 1 - 1 / s
  return { scale: s, left: Math.min(edge, Math.max(0, left)), top: Math.min(edge, Math.max(0, top)) }
}

/** Zoomed to `scale` with the place at (x, y) of the cell staying where it is. */
export const zoomedAt = (now: Zoom, scale: number, x: number, y: number): Zoom => {
  const s = Math.min(MOST, Math.max(1, scale))
  return kept(s, now.left + x / now.scale - x / s, now.top + y / now.scale - y / s)
}

/** The zoom of a plot: Ctrl+wheel over a cell, a drag once zoomed. The pictures take it from the
 * CSS variables of the table (`.nx-linked` in index.css). */
export function useLinkedZoom() {
  // Held as state: a plot with nothing to show yet has no element, and gets one later.
  const [node, setNode] = useState<HTMLElement | null>(null)
  const [zoom, setZoom] = useState<Zoom>(WHOLE)
  const drag = useRef<{ x: number; y: number; from: Zoom; width: number; height: number; moved: boolean } | null>(null)

  useEffect(() => {
    if (!node) return
    // Not React's wheel: the page must not zoom or scroll with it, and React listens passively.
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      const picture = (event.target as Element).closest('[role="cell"]')?.querySelector('[data-tile]')
      if (!picture) return
      event.preventDefault()
      const box = picture.getBoundingClientRect()
      const x = (event.clientX - box.left) / box.width
      const y = (event.clientY - box.top) / box.height
      setZoom((now) => zoomedAt(now, now.scale * (event.deltaY < 0 ? STEP : 1 / STEP), x, y))
    }
    node.addEventListener('wheel', wheel, { passive: false })
    return () => node.removeEventListener('wheel', wheel)
  }, [node])

  const on = zoom.scale > 1
  return {
    area: setNode,
    zoom,
    on,
    setZoom,
    /** For the table: a drag moves every cell; the click that ends it picks nothing. */
    handlers: {
      onPointerDownCapture: (event: PointerEvent) => {
        drag.current = null
        const picture = (event.target as Element).closest('[data-tile]')
        if (!on || !picture || event.button !== 0) return
        const box = picture.getBoundingClientRect()
        const held = { x: event.clientX, y: event.clientY, from: zoom, width: box.width, height: box.height, moved: false }
        drag.current = held
        // On the window: the drag goes on past the edge of the table, however fast it leaves it.
        const move = (event: globalThis.PointerEvent) => {
          const [dx, dy] = [event.clientX - held.x, event.clientY - held.y]
          if (Math.hypot(dx, dy) > 4) held.moved = true
          if (held.moved) setZoom(kept(held.from.scale, held.from.left - dx / held.width / held.from.scale, held.from.top - dy / held.height / held.from.scale))
        }
        const done = () => {
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', done)
          window.removeEventListener('pointercancel', done)
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', done)
        window.addEventListener('pointercancel', done)
      },
      onClickCapture: (event: React.MouseEvent) => {
        if (!drag.current?.moved) return
        drag.current = null
        event.preventDefault()
        event.stopPropagation()
      },
      onDragStart: (event: React.DragEvent) => on && event.preventDefault(),
    },
  }
}
