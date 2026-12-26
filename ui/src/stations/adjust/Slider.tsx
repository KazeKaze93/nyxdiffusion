import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'

import { cn } from '@/lib/utils'
import type { Description } from '@/types'
import { t } from '@/lib/i18n'

/* The one slider of Adjust: label about a third, track, value 40 px. The colours of the
 * temperature, tint and hue tracks and of the colour-range dots are colours of what is shown:
 * the only raw colours of the page, all of them here. */

export const TRACKS = {
  temperature: 'linear-gradient(90deg,hsl(215 70% 55%),hsl(0 0% 70%),hsl(40 90% 55%))',
  tint: 'linear-gradient(90deg,hsl(120 50% 45%),hsl(0 0% 70%),hsl(310 60% 55%))',
  hue: 'linear-gradient(90deg,hsl(0 80% 55%),hsl(60 80% 55%),hsl(120 80% 45%),hsl(180 80% 45%),hsl(240 80% 60%),hsl(300 80% 55%),hsl(360 80% 55%))',
} as const
export type Track = keyof typeof TRACKS

/** Black to white: the output bar of levels and the bar of a brightness mask. */
export const GREY_RAMP = 'linear-gradient(90deg,hsl(0 0% 0%),hsl(0 0% 100%))'
/** The curve's line in each channel. */
export const CHANNEL_STROKES: Record<'all' | 'r' | 'g' | 'b', string> = {
  all: 'hsl(var(--foreground))',
  r: 'hsl(0 80% 58%)',
  g: 'hsl(120 60% 45%)',
  b: 'hsl(215 80% 60%)',
}
/** The histogram's red, green and blue, overlaid at 35 %. */
export const HISTOGRAM_FILLS: Record<'r' | 'g' | 'b', string> = { r: 'hsl(0 80% 58% / .35)', g: 'hsl(120 60% 45% / .35)', b: 'hsl(215 80% 60% / .35)' }

export const RANGE_DOTS: Record<string, string> = {
  red: 'hsl(0 80% 58%)',
  orange: 'hsl(28 90% 56%)',
  yellow: 'hsl(52 90% 56%)',
  green: 'hsl(120 50% 48%)',
  aqua: 'hsl(180 60% 50%)',
  blue: 'hsl(215 80% 60%)',
  purple: 'hsl(270 60% 62%)',
  magenta: 'hsl(310 70% 60%)',
}

/** The colour of a hue, for a dot. */
export const hueColour = (hue: number) => `hsl(${Math.round(hue)} 80% 55%)`

/** The colour of a glow's light: white mixed with the pure hue by `share` (0..100). */
export const lightColour = (hue: number, share: number) => `color-mix(in srgb, hsl(${Math.round(hue)} 100% 50%) ${Math.round(share)}%, hsl(0 0% 100%))`

/** A number as the panel writes it: signed ones with + and a true minus. */
export function signedText(value: number, digits = 0) {
  const text = Math.abs(value).toFixed(digits)
  if (value > 0) return `+${text}`
  if (value < 0) return `−${text}`
  return text
}

export interface SliderProps {
  label: string
  value: number
  min: number
  max: number
  step?: number
  /** The value that changes nothing: away from it the value shows in full weight. */
  neutral: number
  track?: Track
  /** A dot before the label (colour ranges). */
  dot?: string
  /** The value as shown. */
  format?: (value: number) => string
  entry?: Description | null
  disabled?: boolean
  /** Picked by the colour picker: the row lights up for a moment. */
  flash?: boolean
  /** A gesture starts and ends: one drag is one undo step. */
  onStart: () => void
  onEnd: () => void
  /** `live` while dragging; otherwise one step of its own (a key, a typed value, a reset). */
  onChange: (value: number, live: boolean) => void
  focusRef?: (element: HTMLDivElement | null) => void
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

export function Slider({ label, value, min, max, step = 1, neutral, track, dot, format, entry, disabled, flash, onStart, onEnd, onChange, focusRef }: SliderProps) {
  const trackRef = useRef<HTMLDivElement | null>(null)
  const [typing, setTyping] = useState<string | null>(null)
  const dragging = useRef(false)
  const decimals = step < 1 ? Math.max(0, -Math.floor(Math.log10(step) + 1e-9)) : 0
  const snap = (raw: number) => {
    const snapped = Math.round(raw / step) * step
    return Number(clamp(snapped, min, max).toFixed(decimals))
  }
  const share = (raw: number) => (clamp(raw, min, max) - min) / (max - min)
  const changed = Math.abs(value - neutral) > 1e-9
  // A slider either side of 0 has its centre tick and fills from it; the others fill from the left.
  const signed = min < 0 && max > 0
  const shown = format ? format(value) : signed ? signedText(value, decimals) : value.toFixed(decimals)
  const at = share(value) * 100
  const from = signed ? share(neutral) * 100 : 0
  const title = entry ? [entry.summary, entry.use].filter(Boolean).join(' ') : undefined

  const fromPointer = (event: PointerEvent) => {
    const box = trackRef.current?.getBoundingClientRect()
    if (!box) return value
    return snap(min + ((event.clientX - box.left) / box.width) * (max - min))
  }
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    event.currentTarget.focus()
    dragging.current = true
    onStart()
    onChange(fromPointer(event), true)
  }
  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (dragging.current) onChange(fromPointer(event), true)
  }
  const up = () => {
    if (!dragging.current) return
    dragging.current = false
    onEnd()
  }
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return
    const by = (event.shiftKey ? 10 : 1) * step
    const next =
      event.key === 'ArrowRight' || event.key === 'ArrowUp'
        ? value + by
        : event.key === 'ArrowLeft' || event.key === 'ArrowDown'
          ? value - by
          : event.key === 'Home'
            ? min
            : event.key === 'End'
              ? max
              : null
    if (next === null) return
    event.preventDefault()
    event.stopPropagation()
    onChange(snap(next), false)
  }
  const typed = () => {
    if (typing === null) return
    const digits = typing.replace(',', '.').replace('−', '-').replace(/[^0-9.+-]/g, '')
    const number = Number(digits)
    setTyping(null)
    if (digits && Number.isFinite(number)) onChange(snap(number), false)
  }

  return (
    <div className={cn('grid grid-cols-[minmax(88px,34%)_1fr_40px] items-center gap-2 rounded text-xs', flash && 'bg-secondary ring-2 ring-chosen', disabled && 'opacity-60')}>
      <span
        className="flex min-w-0 cursor-default select-none items-center gap-1.5 truncate"
        title={title ? t('{0} Double-click to reset.', title) : t('Double-click to reset.')}
        onDoubleClick={() => !disabled && changed && onChange(neutral, false)}
      >
        {dot && <i className="inline-block size-2.5 shrink-0 rounded-full" style={{ background: dot }} />}
        <span className="truncate">{label}</span>
      </span>
      <div
        ref={(element) => {
          trackRef.current = element
          focusRef?.(element)
        }}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={shown}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onKeyDown={key}
        className="group relative flex h-4 cursor-pointer touch-none items-center rounded outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
      >
        <span className="relative h-1 w-full rounded-sm bg-secondary" style={track ? { background: TRACKS[track] } : undefined}>
          {signed && <u className="absolute -bottom-[3px] -top-[3px] w-px bg-muted-foreground/60" style={{ left: `${from}%` }} />}
          {!track && <b className="absolute bottom-0 top-0 rounded-sm bg-foreground/55" style={{ left: `${Math.min(from, at)}%`, width: `${Math.abs(at - from)}%` }} />}
          <i
            className="absolute -top-[4px] -ml-1.5 size-3 rounded-full bg-foreground shadow-[0_0_0_2px_hsl(var(--card))]"
            style={{ left: `${at}%` }}
          />
        </span>
      </div>
      {typing !== null ? (
        <input
          autoFocus
          value={typing}
          onChange={(event) => setTyping(event.target.value)}
          onBlur={typed}
          onKeyDown={(event) => {
            event.stopPropagation()
            if (event.key === 'Enter') typed()
            else if (event.key === 'Escape') setTyping(null)
          }}
          className="h-5 w-10 rounded border border-input bg-background px-1 text-right text-xs tabular-nums outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
        />
      ) : (
        <button
          type="button"
          disabled={disabled}
          onClick={() => setTyping(String(Number(value.toFixed(decimals))))}
          title={t('Type a value')}
          className={cn('truncate text-right tabular-nums outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring', changed ? 'font-semibold text-foreground' : 'text-muted-foreground')}
        >
          {shown}
        </button>
      )}
    </div>
  )
}
