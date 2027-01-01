import { useRef, type KeyboardEvent, type PointerEvent, type ReactNode, type Ref } from 'react'
import { ChevronsLeftRight, Eye, Maximize, Minimize, Minus, Plus } from 'lucide-react'

import { Select, ToggleGroup } from '@/components/ui/controls'
import { Kbd } from '@/components/ui/kbd'
import { ZOOMS, type CanvasView } from '@/lib/canvasView'
import { HIGH, LOW, setCompare, useCompareStore, type Compare, type CompareMode } from '@/lib/compare'
import { crisp } from '@/lib/fit'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/* The frame every Fix tool has around its picture: the canvas, one bar under it with
 * the views of the tool, the comparison and the zoom, and under that the variants made. */

const ICON =
  'flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:text-disabled-foreground'
const WORD =
  'flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:text-disabled-foreground'

export function CanvasFrame({
  view,
  size,
  compare,
  views,
  hint,
  tools,
  strip,
  className,
  children,
}: {
  view: CanvasView
  /** The picture's own size, written in the bar. */
  size?: { width: number; height: number } | null
  compare?: Compare
  /** The tool's own ways to look at the picture (a draft, a strength map), apart from the comparison. */
  views?: ReactNode
  /** One line of what to do now: in a row of its own under the picture, never over it. */
  hint?: ReactNode
  /** A column of tools at the left of the picture, over none of it. */
  tools?: ReactNode
  /** The variants made, under the bar. */
  strip?: ReactNode
  /** For the canvas: its cursor. */
  className?: string
  children: ReactNode
}) {
  return (
    <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col', view.wide && 'fixed inset-0 z-40 bg-canvas')} data-canvas-wide={view.wide || undefined}>
      <div className="flex min-h-0 min-w-0 flex-1">
      {tools}
      <div ref={view.area} data-canvas className={cn('relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden bg-canvas', className)}>
        {children}
        {view.moving && <div aria-hidden className="absolute inset-0 z-20 cursor-grab" />}
      </div>
      </div>
      {/* One line whatever it says, and there while it is empty: the canvas over it never moves. */}
      {hint !== undefined && <p role="note" title={typeof hint === 'string' ? hint : undefined} className="h-7 shrink-0 truncate border-t bg-background px-3 text-xs leading-7 text-muted-foreground">{hint}</p>}
      <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t bg-background px-2 py-1">
        {views}
        {compare && <CompareBar compare={compare} />}
        <ZoomBar view={view} size={size} />
      </div>
      {strip}
    </div>
  )
}

/** `896 × 1152  [−] [78% ⌄] [+] │ [1:1] [Fit] [⛶]` */
export function ZoomBar({ view, size }: { view: CanvasView; size?: { width: number; height: number } | null }) {
  const percent = Math.round(view.scale * 100)
  const off = !view.scale
  const named = ZOOMS.map((zoom) => String(Math.round(zoom * 100)))
  // A scale of the wheel's own stands in the list too, so that the field shows it.
  const options = named.includes(String(percent)) || off ? named : [...named, String(percent)].sort((a, b) => Number(a) - Number(b))
  return (
    <div role="group" aria-label={t('Zoom')} data-zoom className="ml-auto flex shrink-0 items-center gap-0.5">
      {size && size.width > 0 && (
        <span data-picture-size title={t('The size of the picture, in pixels')} className="mr-1.5 whitespace-nowrap text-xs tabular-nums text-muted-foreground">
          {t('{0} × {1}', size.width, size.height)}
        </span>
      )}
      <button type="button" aria-label={t('Zoom out')} title={t('Zoom out (mouse wheel)')} disabled={off} onClick={() => view.zoomBy(1 / 1.25)} className={ICON}>
        <Minus className="size-3.5" aria-hidden />
      </button>
      <Select
        small
        label={t('Zoom level')}
        title={t('The wheel zooms. Drag with the middle button, or with Space held, to move the picture.')}
        className="w-[88px] tabular-nums"
        disabled={off}
        value={off ? '' : String(percent)}
        options={options}
        renderOption={(option) => `${option}%`}
        onValueChange={(option) => view.zoomTo(Number(option) / 100)}
      />
      <button type="button" aria-label={t('Zoom in')} title={t('Zoom in (mouse wheel)')} disabled={off} onClick={() => view.zoomBy(1.25)} className={ICON}>
        <Plus className="size-3.5" aria-hidden />
      </button>
      <span aria-hidden className="mx-1 h-4 w-px bg-divider" />
      <button type="button" title={t('Actual size: one pixel of the picture is one pixel of the screen')} disabled={off} onClick={() => view.zoomTo(1)} className={cn(WORD, 'text-muted-foreground')}>
        1:1
      </button>
      <button type="button" aria-pressed={view.fitted} title={t('Fit the whole picture to the canvas')} disabled={off} onClick={view.toFit} className={cn(WORD, view.fitted ? 'text-foreground' : 'text-muted-foreground')}>
        {t('Fit')}
      </button>
      <button
        type="button"
        aria-pressed={view.wide}
        aria-label={view.wide ? t('Leave full window (Esc)') : t('Canvas over the full window')}
        title={view.wide ? t('Leave full window (Esc)') : t('Canvas over the full window')}
        onClick={() => view.setWide(!view.wide)}
        className={ICON}
      >
        {view.wide ? <Minimize className="size-3.5" aria-hidden /> : <Maximize className="size-3.5" aria-hidden />}
      </button>
    </div>
  )
}

const NAMES: Record<CompareMode, { label: string; hint: string }> = {
  result: { label: t('Result'), hint: t('The result alone') },
  side: { label: t('Side by side'), hint: t('The original on the left, the result on the right') },
  slider: { label: t('Slider'), hint: t('The original left of a line you drag, the result right of it') },
}

function CompareBar({ compare }: { compare: Compare }) {
  return (
    <div role="group" aria-label={t('Compare with the original')} className="flex shrink-0 items-center gap-1.5">
      <button
        type="button"
        disabled={!compare.can || compare.base?.on || compare.mode === 'side'}
        aria-pressed={compare.held}
        title={compare.can ? t('Hold to see the original, or hold the \\ key') : t('There is no result to compare yet')}
        onPointerDown={() => compare.hold(true)}
        onPointerUp={() => compare.hold(false)}
        onPointerLeave={() => compare.hold(false)}
        className={cn(WORD, compare.held && 'bg-accent')}
      >
        <Eye className="size-3.5" aria-hidden />
        {t('Original')}
        <Kbd>\</Kbd>
      </button>
      {compare.can && (compare.modes.length > 1 || compare.base) && (
        <ToggleGroup<CompareMode | 'base'>
          label={t('How the result is shown')}
          value={compare.base?.on ? 'base' : compare.mode}
          onValueChange={(mode) => {
            if (mode === 'base') return compare.base?.choose()
            compare.base?.leave()
            setCompare({ mode })
          }}
          items={[
            ...(compare.base ? [{ value: 'base' as const, label: compare.base.label, hint: compare.base.hint }] : []),
            ...compare.modes.map((mode) => ({ value: mode, ...NAMES[mode] })),
          ]}
        />
      )}
    </div>
  )
}

/** The picture and its result on the canvas, as the comparison is set. `children` (marks, a brush)
 * lie over the picture; side by side there are none. */
export function Compared({
  view,
  compare,
  before,
  after,
  beforeBox,
  alt,
  boxRef,
  testId,
  pixelated,
  children,
}: {
  view: CanvasView
  compare: Compare
  before: string
  /** null: no result yet, or none chosen. */
  after: string | null
  /** Where the original lies on the result, in pixels of the result, when it is not the whole of
   * it (margins drawn around it, an edge cut off). */
  beforeBox?: { left: number; top: number; width: number; height: number }
  alt?: { before: string; after: string }
  boxRef?: Ref<HTMLDivElement>
  testId?: string
  /** Each pixel of the result drawn as a square at any scale (pixel art). */
  pixelated?: boolean
  children?: ReactNode
}) {
  if (!view.scale) return null
  const smooth = crisp(view.scale)
  const own = beforeBox && {
    left: beforeBox.left * view.scale,
    top: beforeBox.top * view.scale,
    width: beforeBox.width * view.scale,
    height: beforeBox.height * view.scale,
  }
  const names = alt ?? { before: t('Original'), after: t('Result') }
  const full = 'pointer-events-none absolute inset-0 h-full w-full max-w-none select-none object-contain'
  const placed = 'pointer-events-none absolute max-w-none select-none'
  const original = (id?: string) => <img data-testid={id} src={before} alt={names.before} draggable={false} className={own ? placed : full} style={{ imageRendering: smooth, ...own }} />
  if (after && compare.mode === 'side') {
    return (
      <div className="absolute inset-0 grid grid-cols-2" data-testid={testId} data-compare="side">
        {[
          { word: t('Original'), picture: original() },
          { word: t('Result'), picture: <img src={after} alt={names.after} draggable={false} className={full} style={{ imageRendering: pixelated ? 'pixelated' : smooth }} /> },
        ].map(({ word, picture }, index) => (
          <div key={word} className={cn('relative flex items-center justify-center overflow-hidden', index > 0 && 'border-l')}>
            <div className="relative shrink-0 overflow-hidden" style={view.style}>
              {picture}
            </div>
            <span className={TAG}>{word}</span>
          </div>
        ))}
      </div>
    )
  }
  return (
    <div ref={boxRef} className="relative shrink-0" style={view.style} data-compare={after ? compare.mode : undefined}>
      {after && compare.mode === 'slider' && !compare.held ? (
        <SplitBox before={original()} after={after} alt={names.after} rendering={pixelated ? 'pixelated' : smooth} />
      ) : !after || compare.held ? (
        original(testId)
      ) : (
        <img data-testid={testId} src={after} alt={names.after} draggable={false} className={full} style={{ imageRendering: pixelated ? 'pixelated' : smooth }} />
      )}
      {children}
    </div>
  )
}
const TAG = 'pointer-events-none absolute left-2 top-2 max-w-[45%] truncate rounded-md bg-[hsl(var(--canvas)/0.85)] px-2 py-0.5 text-2xs'

/** The original left of a line and the result right of it, in a box of the picture's size. Only
 * the line takes the pointer: a press anywhere else goes to what lies under. */
export function SplitBox({ before, after, alt = '', rendering }: { before: ReactNode; after: string; alt?: string; rendering?: 'pixelated' | 'auto' }) {
  const at = useCompareStore((state) => state.at)
  const root = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)
  const put = (next: number) => setCompare({ at: Math.min(HIGH, Math.max(LOW, next)) })
  const place = (clientX: number) => {
    const box = root.current?.getBoundingClientRect()
    if (box?.width) put((clientX - box.left) / box.width)
  }
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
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
    put(at + (event.key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? 0.1 : 0.02))
  }
  return (
    <div ref={root} className="pointer-events-none absolute inset-0 overflow-hidden">
      {before}
      <img src={after} alt={alt} draggable={false} className="absolute inset-0 h-full w-full max-w-none select-none" style={{ clipPath: `inset(0 0 0 ${at * 100}%)`, imageRendering: rendering }} />
      <span className={TAG}>{t('Original')}</span>
      <span className={cn(TAG, 'left-auto right-2')}>{t('Result')}</span>
      <div
        role="slider"
        tabIndex={0}
        aria-label={t('Where the original ends')}
        aria-valuemin={Math.round(LOW * 100)}
        aria-valuemax={Math.round(HIGH * 100)}
        aria-valuenow={Math.round(at * 100)}
        onKeyDown={key}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        className="group pointer-events-auto absolute inset-y-0 z-10 w-3 -translate-x-1/2 cursor-ew-resize touch-none outline-none"
        style={{ left: `${at * 100}%` }}
      >
        <span aria-hidden className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-foreground" />
        <span aria-hidden className="absolute left-1/2 top-1/2 flex size-[30px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-card text-foreground ring-2 ring-foreground group-focus-visible:outline group-focus-visible:outline-2 group-focus-visible:outline-offset-[3px] group-focus-visible:outline-ring">
          <ChevronsLeftRight className="size-4" />
        </span>
      </div>
    </div>
  )
}
