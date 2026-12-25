import { useRef, useState, type DragEvent, type KeyboardEvent } from 'react'

import { landing, sideTaken, type Side } from '@/lib/order'
import { cn } from '@/lib/utils'

/** Order by dragging, the same everywhere: a line shows between which two the dragged one will stand; let go
 * where it already is, outside the list, or with Esc, nothing changes. Alt and the arrows move it a step. */

export function useOrdering({ axis, onMove, may, ready = true }: {
  /** Along what the list runs: its items side by side, or one under another. */
  axis: 'x' | 'y'
  onMove: (from: number, to: number) => void
  /** Whether this one may stand there; every place is allowed without it. */
  may?: (from: number, to: number) => boolean
  /** False where there is nothing to order. */
  ready?: boolean
}) {
  // The one dragged also in a ref: the first `dragover` may come before the state is drawn.
  const from = useRef<number | null>(null)
  const [dragged, setDragged] = useState<number | null>(null)
  const [at, setAt] = useState<{ over: number; side: Side } | null>(null)
  const end = () => {
    from.current = null
    setDragged(null)
    setAt(null)
  }
  const sideOf = (event: DragEvent): Side => {
    const box = event.currentTarget.getBoundingClientRect()
    return (axis === 'x' ? event.clientX < box.left + box.width / 2 : event.clientY < box.top + box.height / 2) ? 'before' : 'after'
  }
  const target = (over: number, side: Side) => {
    if (from.current === null) return null
    const to = landing(from.current, over, side)
    return to !== from.current && (!may || may(from.current, to)) ? to : null
  }
  return {
    /** The one that is dragged now. */
    dragged,
    /** The side of this item on which the dragged one would stand. */
    side: (index: number): Side | null => (at?.over === index ? at.side : null),
    /** For the list: what leaves it takes the line away, and a drop between two items counts. */
    list: {
      onDragOver: (event: DragEvent) => {
        if (from.current !== null && at) event.preventDefault()
      },
      onDragLeave: (event: DragEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setAt(null)
      },
      onDrop: (event: DragEvent) => {
        if (from.current === null) return
        event.preventDefault()
        event.stopPropagation()
        const [moved, to] = [from.current, at && target(at.over, at.side)]
        end()
        if (to !== null) onMove(moved, to)
      },
    },
    /** For an item of the list (it must be `relative`, for the line). */
    item: (index: number) => ({
      onDragOver: (event: DragEvent) => {
        if (from.current === null) return
        const side = sideTaken(from.current, index, sideOf(event))
        if (target(index, side) === null) {
          event.stopPropagation()
          setAt(null)
          return
        }
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = 'move'
        setAt((was) => (was?.over === index && was.side === side ? was : { over: index, side }))
      },
    }),
    /** For what the item is taken by. `row`: what is drawn under the mouse, when it is more than the handle. */
    handle: (index: number, label: string, row?: string) => ({
      draggable: ready,
      onDragStart: (event: DragEvent) => {
        event.stopPropagation()
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', label)
        const drawn = row ? event.currentTarget.closest(row) : null
        if (drawn) event.dataTransfer.setDragImage(drawn, 10, 10)
        from.current = index
        setDragged(index)
        setAt(null)
      },
      onDragEnd: end,
    }),
    /** Alt and the arrows along the list; true when the key was taken. */
    keys: (index: number, count: number) => (event: KeyboardEvent): boolean => {
      const by = event.code === (axis === 'x' ? 'ArrowLeft' : 'ArrowUp') ? -1 : event.code === (axis === 'x' ? 'ArrowRight' : 'ArrowDown') ? 1 : 0
      if (!ready || !event.altKey || !by) return false
      event.preventDefault()
      event.stopPropagation()
      const to = index + by
      if (to >= 0 && to < count && (!may || may(index, to))) onMove(index, to)
      return true
    },
  }
}

export type Ordering = ReturnType<typeof useOrdering>

/** The line where the dragged one will stand, in the middle of the gap of `gap` pixels to the next item. */
export function InsertLine({ side, axis, gap = 0 }: { side: Side | null; axis: 'x' | 'y'; gap?: number }) {
  if (!side) return null
  const edge = axis === 'x' ? (side === 'before' ? 'left' : 'right') : side === 'before' ? 'top' : 'bottom'
  return <span aria-hidden data-insert={side} className={cn('pointer-events-none absolute z-10 rounded-full bg-chosen', axis === 'x' ? 'inset-y-0 w-0.5' : 'inset-x-0 h-0.5')} style={{ [edge]: -(gap / 2) - 1 }} />
}
