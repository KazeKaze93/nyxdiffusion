import { useEffect, useRef } from 'react'

import { useStore, type ToolBar } from '@/store'

/** What the tool on the page puts into the one top bar: the seed and size of its picture, undo and redo
 * when it has them, Keep and Close. The tool says it anew on every render; the bar hears of it
 * when something it shows has changed. */
export function useToolBar(bar: ToolBar) {
  const latest = useRef(bar)
  latest.current = bar
  const shown = [bar.seed, bar.size, !!bar.undo, !!bar.redo, bar.canUndo, bar.canRedo, bar.undoHint, bar.redoHint, bar.canKeep, bar.keepHint].join('|')
  useEffect(() => {
    const now = latest.current
    useStore.getState().setToolBar({
      ...now,
      // The bar calls what the tool has now, not what it had when the bar last heard of it.
      undo: now.undo && (() => latest.current.undo?.()),
      redo: now.redo && (() => latest.current.redo?.()),
      keep: () => latest.current.keep(),
      close: () => latest.current.close(),
    })
  }, [shown])
  useEffect(() => () => useStore.getState().setToolBar(null), [])
}

/** A picture's size as the top bar writes it. */
export const sizeOf = (picture: { width: number; height: number } | undefined) => (picture ? `${picture.width} × ${picture.height}` : '')
