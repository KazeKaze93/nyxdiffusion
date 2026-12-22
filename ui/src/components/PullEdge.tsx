import { useState, type KeyboardEvent } from 'react'
import { create } from 'zustand'

import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

const STEP = 16

export type Limits = { least: number; usual: number; most: number }

/** A width the user sets by pulling an edge, kept in the browser under `key`. */
export function keptWidth(key: string, limits: Limits) {
  const clean = (value: number) => (Number.isFinite(value) && value > 0 ? Math.round(Math.min(limits.most, Math.max(limits.least, value))) : limits.usual)
  const read = () => {
    try {
      return clean(Number(window.localStorage.getItem(key)))
    } catch {
      return limits.usual
    }
  }
  const useWidth = create<{ width: number }>(() => ({ width: read() }))
  const setWidth = (width: number) => {
    const next = clean(width)
    useWidth.setState({ width: next })
    try {
      if (next === limits.usual) window.localStorage.removeItem(key)
      else window.localStorage.setItem(key, String(next))
    } catch {
      // A browser that keeps nothing: the width holds until the page is left.
    }
  }
  return { useWidth, setWidth, limits }
}

/** The edge itself, on the `side` of a panel: pulled by the mouse or moved by the arrow keys; a
 * double-click sets the usual width. */
export function PullEdge({ side, label, width, kept }: { side: 'left' | 'right'; label: string; width: number; kept: ReturnType<typeof keptWidth> }) {
  const [pulled, setPulled] = useState<{ x: number; width: number } | null>(null)
  const { setWidth, limits } = kept
  // Pulled away from the panel it grows, whichever side the edge is on.
  const grow = side === 'left' ? -1 : 1
  const key = (event: KeyboardEvent) => {
    const to = { ArrowLeft: width - STEP * grow, ArrowRight: width + STEP * grow, Home: side === 'left' ? limits.most : limits.least, End: side === 'left' ? limits.least : limits.most }[event.key]
    if (to === undefined) return
    event.preventDefault()
    setWidth(to)
  }
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={limits.least}
      aria-valuemax={limits.most}
      tabIndex={0}
      title={t('Drag to change the width, double-click for the usual one')}
      className={cn(
        'absolute bottom-0 top-0 z-30 w-2 cursor-col-resize touch-none outline-none hover:bg-primary/40 focus-visible:bg-primary/60',
        side === 'left' ? '-left-1' : '-right-1',
        pulled && 'bg-primary/60',
      )}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        setPulled({ x: event.clientX, width })
      }}
      onPointerMove={(event) => pulled && setWidth(pulled.width + (event.clientX - pulled.x) * grow)}
      onPointerUp={() => setPulled(null)}
      onPointerCancel={() => setPulled(null)}
      onDoubleClick={() => setWidth(limits.usual)}
      onKeyDown={key}
    />
  )
}
