import { useRef, useState } from 'react'
import { ArrowLeftRight, ArrowRight, Film, ImagePlus, Plus, X } from 'lucide-react'

import { api } from '@/api'
import { PicturePicker } from '@/components/PicturePicker'
import { t } from '@/lib/i18n'
import { PICTURE_DRAG } from '@/lib/pages'
import { cn } from '@/lib/utils'

/* The video to be made, as it will stand: its first and last frame in its own shape, what it
 * passes through between them, and a line of what it comes to. */

/** Which part of a picture of another shape is kept: 0 its left or top, 1 its right or bottom. */
export type Crop = [number, number]
export const MIDDLE: Crop = [0.5, 0.5]

export interface Shape {
  width: number
  height: number
  /** The most room a frame takes, in pixels of the page. */
  tall: number
}

const SMALL = 'flex h-6 items-center gap-1 rounded bg-[hsl(var(--canvas)/0.8)] px-1.5 text-2xs text-foreground outline-none hover:bg-[hsl(var(--canvas))] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

/** One frame of the video: empty, it asks for a picture; filled, the picture as it will be cut,
 * moved by dragging (or the arrow keys) when its shape is another. */
export function FrameSlot({ label, shape, value, crop, onChange, onCrop, onRemove, whole, note }: {
  label: string
  shape: Shape
  value: string
  crop?: Crop
  onChange: (id: string) => void
  /** Without it the picture is cut round its middle. */
  onCrop?: (crop: Crop) => void
  /** A place that can be taken away, also while it is empty (a keyframe). */
  onRemove?: () => void
  /** Shown whole, not cut to the frame. */
  whole?: boolean
  note?: string
}) {
  const [over, setOver] = useState(false)
  const [own, setOwn] = useState<{ id: string; width: number; height: number } | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; from: Crop } | null>(null)
  const at = crop ?? MIDDLE
  // What of the picture lies outside the frame, in the page's pixels, each way.
  const spare = () => {
    const room = box.current?.getBoundingClientRect()
    if (!room || !own || own.id !== value) return [0, 0]
    const scale = Math.max(room.width / own.width, room.height / own.height)
    return [own.width * scale - room.width, own.height * scale - room.height]
  }
  const sideways = own && own.id === value && own.width / own.height > (shape.width / shape.height) * 1.01
  const upright = own && own.id === value && own.width / own.height < (shape.width / shape.height) / 1.01
  const movable = !!onCrop && (sideways || upright)
  const to = (x: number, y: number) => {
    const inside = (one: number) => Math.round(Math.min(1, Math.max(0, one)) * 1000) / 1000
    onCrop?.([sideways ? inside(x) : 0.5, upright ? inside(y) : 0.5])
  }
  return (
    <div
      ref={box}
      role="group"
      aria-label={label}
      data-frame-slot
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(PICTURE_DRAG)) return
        event.preventDefault()
        event.stopPropagation()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        const id = event.dataTransfer.getData(PICTURE_DRAG)
        setOver(false)
        if (!id) return
        event.preventDefault()
        event.stopPropagation()
        onChange(id)
      }}
      className={cn('group relative min-w-[96px] flex-1 overflow-hidden rounded-lg border bg-card', !value && 'border-dashed border-input', over && 'ring-2 ring-chosen')}
      style={{ aspectRatio: `${shape.width} / ${shape.height}`, maxWidth: Math.round((shape.tall * shape.width) / shape.height) }}
    >
      {value ? (
        <>
          <img
            src={api.imageUrl(value, 'full')}
            alt=""
            draggable={false}
            tabIndex={movable ? 0 : undefined}
            aria-label={movable ? t('Which part of the picture is kept: drag it, or use the arrow keys') : undefined}
            title={movable ? t('Drag to choose which part of the picture is kept') : undefined}
            onLoad={(event) => setOwn({ id: value, width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
            onPointerDown={(event) => {
              if (!movable || event.button !== 0) return
              event.currentTarget.setPointerCapture(event.pointerId)
              drag.current = { x: event.clientX, y: event.clientY, from: at }
            }}
            onPointerMove={(event) => {
              const from = drag.current
              if (!from) return
              const [x, y] = spare()
              to(x ? from.from[0] - (event.clientX - from.x) / x : 0.5, y ? from.from[1] - (event.clientY - from.y) / y : 0.5)
            }}
            onPointerUp={() => (drag.current = null)}
            onPointerCancel={() => (drag.current = null)}
            onKeyDown={(event) => {
              const step = { ArrowLeft: [-0.05, 0], ArrowRight: [0.05, 0], ArrowUp: [0, -0.05], ArrowDown: [0, 0.05] }[event.key]
              if (!movable || !step) return
              event.preventDefault()
              event.stopPropagation()
              to(at[0] + step[0], at[1] + step[1])
            }}
            className={cn('size-full select-none outline-none', whole ? 'object-contain' : 'object-cover', 'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring', movable && 'cursor-move')}
            style={{ objectPosition: `${at[0] * 100}% ${at[1] * 100}%` }}
          />
          <span className="pointer-events-none absolute left-1.5 top-1.5 rounded bg-[hsl(var(--canvas)/0.8)] px-1.5 py-0.5 text-2xs text-foreground">{label}</span>
          <div className="absolute right-1.5 top-1.5 flex gap-1">
            <PicturePicker label={label} onPick={onChange}>
              <button type="button" className={SMALL}>{t('Change')}</button>
            </PicturePicker>
            <button type="button" aria-label={t('Take the picture out')} title={t('Take the picture out')} onClick={() => (onRemove ? onRemove() : onChange(''))} className={SMALL}>
              <X className="size-3" aria-hidden />
            </button>
          </div>
          {movable && (
            <span className="pointer-events-none absolute inset-x-0 bottom-1.5 text-center text-2xs opacity-0 transition-opacity group-hover:opacity-100">
              <span className="rounded bg-[hsl(var(--canvas)/0.8)] px-1.5 py-0.5 text-foreground">{t('Drag to choose which part is kept')}</span>
            </span>
          )}
        </>
      ) : (
        <>
        <PicturePicker label={label} onPick={onChange}>
          <button type="button" className="flex size-full flex-col items-center justify-center gap-1 p-2 text-center outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60">
            <ImagePlus className="size-5 text-muted-foreground" aria-hidden />
            <span className="text-sm font-medium">{label}</span>
            <span className="text-2xs text-muted-foreground">{note ?? t('Click to choose or drop a picture')}</span>
          </button>
        </PicturePicker>
        {onRemove && (
          <button type="button" aria-label={t('Take the keyframe away')} title={t('Take the keyframe away')} onClick={onRemove} className={cn(SMALL, 'absolute right-1.5 top-1.5')}>
            <X className="size-3" aria-hidden />
          </button>
        )}
        </>
      )}
    </div>
  )
}

export function Stage({ shape, mode, line, words, slots, between, onAdd, onSwap }: {
  shape: Shape
  /** What the filled frames make of it, in words. */
  mode: string
  line: string
  /** The model takes no pictures: only words. */
  words: boolean
  /** The first frame and, on a model that ends on one, the last. */
  slots: React.ReactNode[]
  between: React.ReactNode[]
  onAdd?: () => void
  onSwap?: () => void
}) {
  return (
    <section aria-label={t('The video to make')} className="flex flex-col items-center gap-2.5 border-b px-4 pb-3 pt-4">
      {words ? (
        <div className="flex min-w-[96px] flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-input bg-card p-3 text-center text-muted-foreground"
          style={{ aspectRatio: `${shape.width} / ${shape.height}`, height: shape.tall }}>
          <Film className="size-5" aria-hidden />
          <p className="text-xs">{t('This model makes a video from words alone.')}</p>
        </div>
      ) : (
        <div className="flex w-full items-center justify-center gap-2">
          {slots[0]}
          {between.map((slot, index) => [<ArrowRight key={`arrow-${index}`} className="size-4 shrink-0 text-muted-foreground" aria-hidden />, slot])}
          {slots[1] && (
            <>
              <div className="flex shrink-0 flex-col items-center gap-1.5">
                {onSwap && !between.length ? (
                  <button type="button" onClick={onSwap} aria-label={t('Swap the first and the last frame')} title={t('Swap the first and the last frame')}
                    className="rounded-md border border-input p-1.5 text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
                    <ArrowLeftRight className="size-4" aria-hidden />
                  </button>
                ) : (
                  <ArrowRight className="size-4 text-muted-foreground" aria-hidden />
                )}
                {onAdd && (
                  <button type="button" onClick={onAdd} aria-label={t('Add a keyframe')} title={t('A picture the video passes through on its way from the first frame to the last')}
                    className="rounded-md border border-input p-1.5 text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
                    <Plus className="size-4" aria-hidden />
                  </button>
                )}
              </div>
              {slots[1]}
            </>
          )}
        </div>
      )}
      <p role="note" aria-label={t('What will be made')} className="text-center text-xs tabular-nums text-muted-foreground">
        <span className="font-medium text-foreground">{mode}</span> · {line}
      </p>
    </section>
  )
}
