import { useEffect, useRef, useState } from 'react'

import { api } from '@/api'
import { useStore, type ToolBar } from '@/store'

/** What the tool on the page puts into the one top bar: the seed and size of its picture, undo and redo
 * when it has them, Keep and Close. The tool says it anew on every render; the bar hears of it
 * when something it shows has changed. */
export function useToolBar(bar: ToolBar) {
  const latest = useRef(bar)
  latest.current = bar
  const shown = [bar.seed, bar.size, !!bar.undo, !!bar.redo, bar.canUndo, bar.canRedo, bar.undoHint, bar.redoHint, bar.canKeep, bar.keepHint, bar.keepLabel].join('|')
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

/** The size of the version a tool works on, as the top bar writes it. A tray entry is the draft and
 * holds the draft's size; a finished, fixed or lettered version (`version`, an id) is another size,
 * read from its file once it has loaded. Empty until then. */
export function useVersionSize(picture: { id: string; width: number; height: number } | undefined, version: string | undefined) {
  const own = !version || version === picture?.id
  const [read, setRead] = useState<{ id: string; size: string } | null>(null)
  useEffect(() => {
    if (own || !version) return
    let live = true
    const image = new Image()
    image.onload = () => {
      if (live) setRead({ id: version, size: `${image.naturalWidth} × ${image.naturalHeight}` })
    }
    image.src = api.imageUrl(version, 'full')
    return () => {
      live = false
    }
  }, [own, version])
  if (own) return sizeOf(picture)
  return read?.id === version ? read.size : ''
}
