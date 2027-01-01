import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { ChevronsLeftRight } from 'lucide-react'
import { t } from '@/lib/i18n'

const LOW = 0.02
const HIGH = 0.98
const clamp = (at: number) => Math.min(HIGH, Math.max(LOW, at))

/** Two pictures of one shape in one place, before on the left of a line and after on its right.
 * Before is drawn in the box of after, so a smaller copy (a draft against its
 * enlarged version) lies exactly under it. The line stays where it is on the screen while `transform` (a lens) moves both
 * pictures under it. Only the line and its knob take the pointer: a press anywhere else goes to
 * what lies under the view, as if it were not there. */
export function SplitView({
  before,
  after,
  at,
  onAt,
  leftTag,
  rightTag,
  transform,
  tiles,
}: {
  before: string
  after: string
  at: number
  onAt: (at: number) => void
  leftTag?: ReactNode
  rightTag?: ReactNode
  transform?: string
  /** The two laid out as tiles instead (Tiled.tsx), and the size they take together before the lens. */
  tiles?: { before: ReactNode; after: ReactNode; width: number; height: number }
}) {
  const root = useRef<HTMLDivElement>(null)
  const picture = useRef<HTMLImageElement>(null)
  // The fitted after picture as it lies in the view, before the lens: the line is placed across it.
  const [box, setBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null)
  const dragging = useRef(false)

  const measure = () => {
    const view = root.current
    if (tiles) {
      if (view) setBox({ left: (view.clientWidth - tiles.width) / 2, top: (view.clientHeight - tiles.height) / 2, width: tiles.width, height: tiles.height })
      return
    }
    const image = picture.current
    if (image && image.offsetWidth) setBox({ left: image.offsetLeft, top: image.offsetTop, width: image.offsetWidth, height: image.offsetHeight })
  }
  useEffect(() => {
    const element = root.current
    if (!element) return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
    // Without tiles the picture tells its size as it loads; the sizes of the tiles are given.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!tiles, tiles?.width, tiles?.height])

  const place = (clientX: number) => {
    const element = root.current
    if (!element || !box) return
    onAt(clamp((clientX - element.getBoundingClientRect().left - box.left) / box.width))
  }
  const down = (event: PointerEvent<HTMLDivElement>) => {
    event.stopPropagation()
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragging.current = true
  }
  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return
    event.stopPropagation()
    place(event.clientX)
  }
  const up = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return
    event.stopPropagation()
    dragging.current = false
  }
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    event.stopPropagation()
    const step = event.shiftKey ? 0.1 : 0.02
    onAt(clamp(at + (event.key === 'ArrowRight' ? step : -step)))
  }

  const x = box ? box.left + clamp(at) * box.width : 0
  const layer = 'pointer-events-none absolute inset-0 flex items-center justify-center'
  const image = 'max-h-full max-w-full select-none'
  const style = transform ? { transform, transformOrigin: 'center' } : undefined
  const tag = 'pointer-events-none absolute top-2 max-w-[45%] truncate rounded-md bg-[hsl(var(--canvas)/0.85)] px-2 py-0.5 text-2xs'

  return (
    <div ref={root} className="pointer-events-none relative min-h-0 min-w-0 flex-1 overflow-hidden bg-canvas">
      <div className={layer}>
        {tiles ? tiles.before : <img src={before} alt="" draggable={false} className={image} style={box ? { ...style, width: box.width, height: box.height } : { ...style, visibility: 'hidden' }} />}
      </div>
      <div className={layer} style={{ clipPath: `inset(0 0 0 ${x}px)` }}>
        {tiles ? tiles.after : <img ref={picture} src={after} alt="" draggable={false} onLoad={measure} className={image} style={style} />}
      </div>
      {box && (
        <div
          className="pointer-events-auto absolute w-3 -translate-x-1/2 cursor-ew-resize touch-none"
          style={{ left: x, top: box.top, height: box.height }}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
        >
          <div className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-foreground" />
          <div
            role="slider"
            tabIndex={0}
            aria-label={t('Where Before ends')}
            aria-valuemin={Math.round(LOW * 100)}
            aria-valuemax={Math.round(HIGH * 100)}
            aria-valuenow={Math.round(clamp(at) * 100)}
            onKeyDown={key}
            className="absolute left-1/2 top-1/2 flex size-[30px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-card text-foreground outline-none ring-2 ring-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-ring"
          >
            <ChevronsLeftRight className="size-4" aria-hidden />
          </div>
        </div>
      )}
      {leftTag && box && (
        <span className={tag} style={{ left: Math.max(8, box.left + 8) }}>
          {leftTag}
        </span>
      )}
      {rightTag && box && (
        <span className={tag} style={{ right: Math.max(8, (root.current?.clientWidth ?? 0) - box.left - box.width + 8) }}>
          {rightTag}
        </span>
      )}
    </div>
  )
}
