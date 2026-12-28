import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { create } from 'zustand'

import { fitScale } from '@/lib/fit'
import { useStore } from '@/store'

/* How the picture lies on the canvas of a Fix tool: one zoom, one pan and one way
 * back for every tool. What the user set (the scale and which point of the picture is in the
 * middle) goes with them from tool to tool; a picture that is only fitted is fitted anew by each. */

export const MIN_ZOOM = 0.05
export const MAX_ZOOM = 16
/** The scales offered by name in the list of the canvas bar. */
export const ZOOMS = [0.25, 0.5, 1, 2, 4, 8]

interface Held {
  /** The picture the view was set on: another one starts fitted. */
  of: string
  /** null: fitted to the canvas. */
  scale: number | null
  /** The point of the picture in the middle of the canvas, as shares of its sides. */
  cx: number
  cy: number
}
export const useHeldView = create<Held>(() => ({ of: '', scale: null, cx: 0.5, cy: 0.5 }))

const share = (at: number) => Math.min(1, Math.max(0, at))
export const inZoom = (scale: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale))

/** Whether a key goes to a field the user is typing in. */
const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
/** What lies over the picture and takes its own presses: a press on it moves nothing. */
const OWN = 'button, input, select, a, video[controls], [role="slider"]'

export interface CanvasView {
  /** Given to the canvas: what is measured, and what the wheel and the dragging are heard on. */
  area: (element: HTMLDivElement | null) => void
  /** Pixels of the screen per pixel of the picture; 0 while either size is not known. */
  scale: number
  fitted: boolean
  /** Where the picture's top left corner lies on the canvas (on each half of it, with two). */
  x: number
  y: number
  /** The size of the canvas. */
  room: { width: number; height: number }
  /** The picture's size on the screen. */
  shown: { width: number; height: number }
  /** For a box in the middle of the canvas: its size, and how far it is moved from there. */
  style: CSSProperties
  /** Zoom by a factor about the middle of the canvas. */
  zoomBy: (factor: number) => void
  zoomTo: (scale: number) => void
  toFit: () => void
  /** Put the picture's corner here at the same scale (a tool that pans in a way of its own). */
  place: (x: number, y: number) => void
  /** Space is held over the canvas, or the picture is being moved. */
  moving: boolean
  /** The canvas fills the window. */
  wide: boolean
  setWide: (wide: boolean) => void
  columns: 1 | 2
}

export function useCanvasView(
  size: { width: number; height: number } | null | undefined,
  { pad = 16, columns = 1, grab = false, whose }: {
    /** The room left around a fitted picture. */
    pad?: number
    /** Two pictures side by side, each with half of the canvas. */
    columns?: 1 | 2
    /** The left button moves the picture: a tool that does nothing with a press on it. */
    grab?: boolean
    /** What is on the canvas, where it is not the picture of Fix (a comic page): another one starts fitted. */
    whose?: string
  } = {},
): CanvasView {
  const fixing = useStore((state) => state.fixing) ?? ''
  const of = whose ?? fixing
  const kept = useHeldView()
  const held = kept.of === of ? kept : { of, scale: null, cx: 0.5, cy: 0.5 }
  const [element, setElement] = useState<HTMLDivElement | null>(null)
  const [room, setRoom] = useState({ width: 0, height: 0 })
  const [space, setSpace] = useState(false)
  const [dragged, setDragged] = useState(false)
  const [wide, setWide] = useState(false)
  const area = useCallback((next: HTMLDivElement | null) => setElement(next), [])

  useLayoutEffect(() => {
    if (!element) return
    const measure = () => setRoom({ width: element.clientWidth, height: element.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])

  const width = size?.width ?? 0
  const height = size?.height ?? 0
  const pane = room.width / columns
  const fit = fitScale(pane - pad * 2, room.height - pad * 2, width, height)
  const scale = fit ? held.scale ?? fit : 0
  const fitted = held.scale === null
  const cx = fitted ? 0.5 : held.cx
  const cy = fitted ? 0.5 : held.cy
  const x = pane / 2 - cx * width * scale
  const y = room.height / 2 - cy * height * scale

  /** The view with the picture's corner at a point of the canvas. */
  const put = (next: number, left: number, top: number) => {
    if (!width || !height || !next) return
    useHeldView.setState({ of, scale: next, cx: share((pane / 2 - left) / (width * next)), cy: share((room.height / 2 - top) / (height * next)) })
  }
  /** Zoom about a point of the canvas: what lies under it stays there. */
  const zoomAt = (to: number, px: number, py: number) => {
    if (!scale) return
    const next = inZoom(to)
    const at = columns === 2 && px > pane ? px - pane : px
    const ratio = next / scale
    put(next, at - (at - x) * ratio, py - (py - y) * ratio)
  }

  const latest = useRef({ x, y, scale, grab, space, zoomAt, put })
  latest.current = { x, y, scale, grab, space, zoomAt, put }

  // Heard by the canvas itself before anything in it: a press that moves the picture starts no
  // stroke, and the wheel (never passive) does not scroll what is around.
  useEffect(() => {
    if (!element) return
    const wheel = (event: WheelEvent) => {
      const now = latest.current
      if (!now.scale) return
      event.preventDefault()
      const box = element.getBoundingClientRect()
      // Lines or pages of a wheel that says so, as pixels; a pinch comes as Ctrl with small steps.
      const turned = event.deltaY * (event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 400 : 1)
      now.zoomAt(now.scale * Math.exp(-turned * (event.ctrlKey ? 0.01 : 0.0015)), event.clientX - box.left, event.clientY - box.top)
    }
    const down = (event: PointerEvent) => {
      const now = latest.current
      const left = event.button === 0 && (now.space || (now.grab && !(event.target as Element).closest(OWN)))
      if (!now.scale || (event.button !== 1 && !left)) return
      event.preventDefault()
      event.stopPropagation()
      const from = { x: event.clientX, y: event.clientY, left: now.x, top: now.y }
      setDragged(true)
      const move = (next: PointerEvent) => {
        if (next.pointerId !== event.pointerId) return
        latest.current.put(latest.current.scale, from.left + next.clientX - from.x, from.top + next.clientY - from.y)
      }
      const up = (next: PointerEvent) => {
        if (next.pointerId !== event.pointerId) return
        setDragged(false)
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', up)
        window.removeEventListener('pointercancel', up)
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up)
      window.addEventListener('pointercancel', up)
    }
    // The middle button would start the browser's own scrolling.
    const press = (event: MouseEvent) => event.button === 1 && event.preventDefault()
    let over = false
    const enter = () => (over = true)
    const leave = () => (over = false)
    const key = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || !over || typing(event.target)) return
      event.preventDefault()
      setSpace(true)
    }
    const keyUp = (event: KeyboardEvent) => event.code === 'Space' && setSpace(false)
    const away = () => setSpace(false)
    element.addEventListener('wheel', wheel, { passive: false })
    element.addEventListener('pointerdown', down, true)
    element.addEventListener('mousedown', press)
    element.addEventListener('pointerenter', enter)
    element.addEventListener('pointerleave', leave)
    window.addEventListener('keydown', key)
    window.addEventListener('keyup', keyUp)
    window.addEventListener('blur', away)
    return () => {
      element.removeEventListener('wheel', wheel)
      element.removeEventListener('pointerdown', down, true)
      element.removeEventListener('mousedown', press)
      element.removeEventListener('pointerenter', enter)
      element.removeEventListener('pointerleave', leave)
      window.removeEventListener('keydown', key)
      window.removeEventListener('keyup', keyUp)
      window.removeEventListener('blur', away)
    }
  }, [element])

  // Esc leaves the full window first, before a tool hears it and closes.
  useEffect(() => {
    if (!wide) return
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || typing(event.target)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      setWide(false)
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [wide])

  const shown = scale ? { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) } : { width: 0, height: 0 }
  const zoomTo = (next: number) => zoomAt(next, pane / 2, room.height / 2)
  return {
    area,
    scale,
    fitted,
    x,
    y,
    room,
    shown,
    style: { ...shown, transform: fitted ? undefined : `translate(${(0.5 - cx) * shown.width}px, ${(0.5 - cy) * shown.height}px)` },
    zoomBy: (factor) => zoomTo(scale * factor),
    zoomTo,
    toFit: () => useHeldView.setState({ of, scale: null, cx: 0.5, cy: 0.5 }),
    place: (left, top) => put(scale, left, top),
    moving: space || dragged,
    wide,
    setWide,
    columns,
  }
}
