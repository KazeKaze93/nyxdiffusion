import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode, type RefObject } from 'react'
import { flushSync } from 'react-dom'

import { cn } from '@/lib/utils'

/* A long list of tiles of which only those near the view are in the page: with ten thousand there, each frame of
 * a scroll took the browser a tenth of a second. The room of the others is kept, so that the scrollbar, the place
 * and the sizes are those of the whole list. */

/** One grid of the list, as the list knows it. */
interface Grid {
  box: HTMLElement
  rows: Rows
  /** The rows drawn: from `first` up to, not with, `end`. */
  first: number
  end: number
  draw: () => void
}
interface Rows {
  ids: string[]
  columns: number
  /** Where each row begins, and after the last one where the next would. */
  tops: number[]
}

/** The row at a height from the top of its grid. */
function rowAt({ tops }: Rows, top: number) {
  let low = 0
  let high = tops.length - 2
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (tops[middle] <= top) low = middle
    else high = middle - 1
  }
  return Math.max(0, low)
}

/** What scrolls, with all its grids. The browser's own holding of the place does not work where rows are put in and
 * taken out above it: what stood at the top of the view is kept there by this. */
class Near {
  width = 0
  /** The tile that had the keys last: it stays in the page, or they would be lost by a scroll. */
  focused = ''
  private grids = new Set<Grid>()
  private held: { grid: Grid; id: string; top: number } | null = null
  /** How far the list was scrolled when `held` was noted. */
  private top = 0
  /** The tile that is to stay in sight until the rows around it are drawn and measured. */
  private wanted = ''
  private soon = 0

  constructor(private scroll: RefObject<HTMLElement | null>) {}

  add(grid: Grid) {
    this.grids.add(grid)
    if (!this.width) this.measure()
    return () => void this.grids.delete(grid)
  }

  /** The width of the grids, all of them as wide as the first. Whether it changed. */
  measure() {
    const [one] = this.grids
    const width = one?.box.getBoundingClientRect().width ?? 0
    if (!width || width === this.width) return false
    this.width = width
    return true
  }

  private from(grid: Grid) {
    return grid.box.getBoundingClientRect().top - this.scroll.current!.getBoundingClientRect().top
  }

  /** Notes what stands at the top of the view. */
  hold() {
    const view = this.scroll.current
    if (!view) return
    this.top = view.scrollTop
    this.held = null
    if (this.wanted)
      for (const grid of this.grids) {
        const at = grid.rows.ids.indexOf(this.wanted)
        if (at >= 0) return void (this.held = { grid, id: this.wanted, top: this.from(grid) + grid.rows.tops[Math.floor(at / grid.rows.columns)] })
      }
    if (this.top <= 0) return
    for (const grid of this.grids) {
      const from = this.from(grid)
      const { tops, ids, columns } = grid.rows
      if (!ids.length || from + tops[tops.length - 1] <= 0) continue
      const row = rowAt(grid.rows, -from)
      this.held = { grid, id: ids[row * columns], top: from + tops[row] }
      return
    }
  }

  /** Puts it back there after the rows above it changed. */
  settle() {
    const view = this.scroll.current
    if (!view) return
    const clamped = view.scrollTop < this.top && view.scrollTop >= view.scrollHeight - view.clientHeight - 1
    // Scrolled since by something else: that is where the list is now.
    if (view.scrollTop !== this.top && !clamped) return this.hold()
    const { held } = this
    const at = held && this.grids.has(held.grid) ? held.grid.rows.ids.indexOf(held.id) : -1
    if (held && at >= 0) {
      const by = this.from(held.grid) + held.grid.rows.tops[Math.floor(at / held.grid.rows.columns)] - held.top
      if (Math.abs(by) >= 0.5) view.scrollTop += by
    }
    this.hold()
  }

  /** Draws what came near, a view's height to each side, and leaves out what is far. */
  update() {
    const view = this.scroll.current
    if (!view) return
    const tall = view.clientHeight
    for (const grid of this.grids) {
      const from = this.from(grid)
      const { tops } = grid.rows
      const end = tops[tops.length - 1]
      const part = (around: number): [number, number] =>
        from > tall + around || from + end < -around ? [0, 0] : [rowAt(grid.rows, -from - around), rowAt(grid.rows, tall + around - from) + 1]
      const [first, last] = part(tall / 2)
      const [least, most] = part(tall * 2)
      // A row at each step would be a drawing at each step: half a view goes by before the next.
      if ((!last || (grid.first <= first && grid.end >= last)) && (grid.first === grid.end || (grid.first >= least && grid.end <= most))) continue
      ;[grid.first, grid.end] = part(tall)
      grid.draw()
    }
  }

  /** After something was drawn: the place first, then what is near it. */
  drawn() {
    this.settle()
    this.update()
    if (!this.wanted) return
    const tile = this.tile(this.wanted)
    if (!tile) return
    tile.scrollIntoView({ block: 'nearest' })
    this.hold()
    // Two frames in which nothing was drawn: it stays where it is.
    cancelAnimationFrame(this.soon)
    this.soon = requestAnimationFrame(() => (this.soon = requestAnimationFrame(() => (this.wanted = ''))))
  }

  private tile(id: string) {
    for (const grid of this.grids) for (const one of grid.box.children) if ((one as HTMLElement).dataset.near === id) return one
  }

  /** Scrolls no further than it takes to see a tile, wherever it stands. */
  reveal(id: string) {
    const view = this.scroll.current
    if (!view || ![...this.grids].some((grid) => grid.rows.ids.includes(id))) return
    this.wanted = id
    if (!this.tile(id)) {
      for (const grid of this.grids) {
        const at = grid.rows.ids.indexOf(id)
        if (at < 0) continue
        const row = Math.floor(at / grid.rows.columns)
        const top = this.from(grid) + grid.rows.tops[row]
        const under = this.from(grid) + grid.rows.tops[row + 1] - view.clientHeight
        view.scrollTop += top < 0 ? top : Math.max(0, under)
        this.hold()
      }
    }
    this.drawn()
  }

  redraw() {
    for (const grid of this.grids) grid.draw()
  }
}

/** For what scrolls: give it to each `NearTiles` in it, and call this in the part that draws them. */
export function useNear(scroll: RefObject<HTMLElement | null>): Near {
  const [near] = useState(() => new Near(scroll))
  const view = useRef<HTMLElement | null>(null)
  const off = useRef<() => void>(() => undefined)
  useLayoutEffect(() => {
    // A column opened beside the list makes it narrower at once.
    if (near.measure()) near.redraw()
    near.drawn()
    if (view.current === scroll.current) return
    off.current()
    const box = (view.current = scroll.current)
    if (!box) return void (off.current = () => undefined)
    const scrolled = () => {
      near.hold()
      // Before the frame is shown, or a fast scroll would show empty places.
      flushSync(() => near.update())
    }
    const sized = new ResizeObserver(() => {
      if (near.measure()) flushSync(() => near.redraw())
      flushSync(() => near.drawn())
    })
    box.addEventListener('scroll', scrolled, { passive: true })
    sized.observe(box)
    off.current = () => {
      box.removeEventListener('scroll', scrolled)
      sized.disconnect()
    }
  })
  useEffect(() => () => {
    off.current()
    view.current = null
  }, [])
  return near
}

/** A grid of tiles in a list that `useNear` watches. */
export function NearTiles<T>({ near, items, idOf, min, gap, tall, also, className, children, ...rest }: {
  near: Near
  items: T[]
  idOf: (item: T) => string
  /** The least width of a tile, and what is between two, in pixels. */
  min: number
  gap: number
  /** How tall a tile of that width is, as near as one can tell before it is drawn. */
  tall: (item: T, width: number) => number
  /** Tiles that are in the page wherever one is: those the keys may go to. */
  also?: string[]
  className?: string
  children: (item: T) => ReactNode
  'data-selecting'?: true
}) {
  const box = useRef<HTMLDivElement>(null)
  const [version, draw] = useReducer((now: number) => now + 1, 0)
  const width = near.width
  const columns = Math.max(1, Math.floor((width + gap) / (min + gap)))
  /** How tall the rows drawn so far were, by their first tile; of another width they are others. */
  const measured = useRef({ of: '', tall: new Map<string, number>() })
  const of = `${width} ${min}`
  if (measured.current.of !== of) measured.current = { of, tall: new Map() }
  const rows = useMemo<Rows>(() => {
    const ids = items.map(idOf)
    const each = (width - gap * (columns - 1)) / columns
    const tops = [0]
    if (width)
      for (let at = 0; at < items.length; at += columns) {
        let most = measured.current.tall.get(ids[at]) ?? 0
        if (!most) for (let one = at; one < Math.min(items.length, at + columns); one++) most = Math.max(most, tall(items[one], each))
        tops.push(tops[tops.length - 1] + most + gap)
      }
    return { ids, columns, tops }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, width, columns, gap, version])
  const grid = useRef<Grid | null>(null)
  if (grid.current) grid.current.rows = rows
  const many = rows.tops.length - 1
  const first = Math.min(grid.current?.first ?? 0, many)
  const end = Math.min(grid.current?.end ?? 0, many)

  useLayoutEffect(() => {
    grid.current = { box: box.current!, rows, first: 0, end: 0, draw }
    const gone = near.add(grid.current)
    draw()
    return () => {
      gone()
      grid.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [near])
  useLayoutEffect(() => {
    let other = false
    for (const one of box.current!.querySelectorAll<HTMLElement>(':scope > [data-row]')) {
      const row = Number(one.dataset.row)
      const now = one.getBoundingClientRect().height
      if (!now || Math.abs(now - (rows.tops[row + 1] - rows.tops[row] - gap)) < 0.05) continue
      measured.current.tall.set(rows.ids[row * columns], now)
      other = true
    }
    if (other) draw()
  })
  useLayoutEffect(() => near.drawn(), [near, rows, first, end])

  const each = (width - gap * (columns - 1)) / columns
  const shown = new Set<number>()
  for (let at = first * columns; at < Math.min(items.length, end * columns); at++) shown.add(at)
  const kept = new Set<number>()
  if (width) {
    const focused = near.focused ? rows.ids.indexOf(near.focused) : -1
    // With its neighbours, or Tab would jump from it to what is in sight.
    const wanted = focused < 0 ? [] : [focused - 1, focused, focused + 1]
    for (const id of also ?? []) wanted.push(rows.ids.indexOf(id))
    for (const at of wanted) if (at >= 0 && at < items.length && !shown.has(at)) kept.add(at)
  }
  return (
    <div
      ref={box}
      {...rest}
      className={cn('relative grid shrink-0 content-start', className)}
      style={{ gap, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, height: Math.max(0, rows.tops[many] - gap), paddingTop: rows.tops[first] }}
      onFocus={(event) => (near.focused = (event.target as HTMLElement).closest<HTMLElement>('[data-near]')?.dataset.near ?? '')}
    >
      {[...shown, ...kept].sort((a, b) => a - b).map((at) => {
        const row = Math.floor(at / columns)
        return (
          <div
            key={rows.ids[at]}
            data-near={rows.ids[at]}
            data-row={!kept.has(at) && at % columns === 0 ? row : undefined}
            className="grid min-w-0 grid-cols-1"
            style={kept.has(at) ? { position: 'absolute', top: rows.tops[row], left: (at % columns) * (each + gap), width: each } : undefined}
          >
            {children(items[at])}
          </div>
        )
      })}
    </div>
  )
}
