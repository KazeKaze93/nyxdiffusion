import { useEffect, useRef, useState, type PointerEvent, type WheelEvent } from 'react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { useStore } from '@/store'

interface Lens {
  zoom: number
  x: number
  y: number
}

const START: Lens = { zoom: 1, x: 0, y: 0 }
const MAX_ZOOM = 8

/** One picture in a pane. Every pane is moved by the same lens, so two pictures side by side
 * always show the same spot at the same size. */
function Pane({ id, lens, label }: { id: string; lens: Lens; label: string }) {
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden bg-canvas">
      <img
        src={api.imageUrl(id, 'full')}
        alt=""
        draggable={false}
        className="max-h-full max-w-full select-none"
        style={{ transform: `translate(${lens.x}px, ${lens.y}px) scale(${lens.zoom})`, transformOrigin: 'center' }}
      />
      <span className="pointer-events-none absolute left-2 top-2 rounded bg-background/80 px-1.5 py-0.5 text-[11px] text-muted-foreground">
        {label}
      </span>
    </div>
  )
}

/** A picture large, over the page. The wheel zooms, a drag moves, the arrows step through the
 * sheet. C keeps the picture on the left and the arrows then bring others beside it. */
export function Viewer() {
  const viewing = useStore((state) => state.viewing)
  const current = useStore((state) => (state.viewing ? state.find(state.viewing.ids[state.viewing.index]) : undefined))
  const [lens, setLens] = useState<Lens>(START)
  const drag = useRef<{ x: number; y: number; lens: Lens } | null>(null)
  const id = viewing ? viewing.ids[viewing.index] : null

  useEffect(() => {
    if (!viewing) return
    // Each opening starts at the whole picture; stepping through a sheet keeps the spot.
    setLens(START)
    const onKey = (event: KeyboardEvent) => {
      const state = useStore.getState()
      const now = state.viewing
      if (!now || event.ctrlKey || event.metaKey || event.altKey) return
      const here = now.ids[now.index]
      const picture = state.find(here)
      const key = event.key.toLowerCase()
      if (key === 'escape') state.view(null)
      else if (key === 'arrowright' || key === 'arrowleft') {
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
  const { view, mark, moreLike } = useStore.getState()

  const onWheel = (event: WheelEvent) => {
    const zoom = Math.min(MAX_ZOOM, Math.max(1, lens.zoom * Math.pow(1.0015, -event.deltaY)))
    // Back at the whole picture, it sits in the middle again.
    setLens(zoom === 1 ? START : { ...lens, zoom })
  }
  const onDown = (event: PointerEvent<HTMLDivElement>) => {
    if (lens.zoom === 1) return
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

  const beside = viewing.beside !== null && viewing.beside !== id ? viewing.beside : null
  const seedOf = (picture: string) => {
    const found = useStore.getState().find(picture)
    return found ? `seed ${String(found.params.subseed ?? found.params.seed ?? '')}` : 'finished'
  }

  return (
    <div role="dialog" aria-modal="true" aria-label="Picture, large" className="absolute inset-0 z-30 flex flex-col bg-background">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b bg-card px-3">
        <span className="text-xs text-muted-foreground tabular-nums">
          {viewing.ids.length > 1 ? `${viewing.index + 1} of ${viewing.ids.length} · ` : ''}
          {Math.round(lens.zoom * 100)}%
        </span>
        <span className="ml-2 hidden text-[11px] text-muted-foreground lg:inline">
          Wheel zooms · drag moves · 0 resets · arrows step · C keeps this one beside · P picks · X rejects · M more like it · Esc closes
        </span>
        <span className="ml-auto flex items-center gap-2">
          {current && (
            <>
              <Button variant={current.picked ? 'default' : 'outline'} size="sm" onClick={() => void mark(id, { picked: !current.picked })}>
                {current.picked ? 'Picked' : 'Pick'}
              </Button>
              <Button variant="outline" size="sm" onClick={() => void moreLike(id)}>
                More like this
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void useStore.getState().recipeFrom(id)}
                title="Keep how this picture was made as a recipe: its words, cards, settings and seed"
              >
                Save as a recipe
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void useStore.getState().referenceFrom(id)}
                title="Keep this picture as a reference card: for its pose, for who is in it, or for its style"
              >
                Use as a reference
              </Button>
            </>
          )}
          <Button variant="outline" size="sm" onClick={() => view({ ...viewing, beside: viewing.beside === null ? id : null })}>
            {viewing.beside === null ? 'Keep beside' : 'Stop comparing'}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => view(null)}>
            Close
          </Button>
        </span>
      </div>
      <div
        className="flex min-h-0 flex-1 gap-px bg-border"
        style={{ cursor: lens.zoom > 1 ? 'grab' : 'default', touchAction: 'none' }}
        onWheel={onWheel}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      >
        {beside !== null && <Pane id={beside} lens={lens} label={`Kept: ${seedOf(beside)}`} />}
        <Pane id={id} lens={lens} label={seedOf(id)} />
      </div>
    </div>
  )
}
