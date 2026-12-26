import * as React from 'react'
import { ChevronDown, ChevronUp, Dices, RotateCcw } from 'lucide-react'

import { t } from '@/lib/i18n'
import { keepIn, readNumber, showNumber, stepFrom } from '@/lib/numbers'
import { cn } from '@/lib/utils'

const BOX =
  'flex min-w-0 items-stretch overflow-hidden rounded-md border border-input bg-sunken transition-colors hover:border-foreground/40 focus-within:border-ring focus-within:ring-1 focus-within:ring-ring'
const BOX_OFF = 'border-input/50 bg-disabled text-disabled-foreground hover:border-input/50'
const SIDE =
  'flex w-7 shrink-0 items-center justify-center text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground active:bg-selected focus-visible:bg-accent focus-visible:text-foreground disabled:cursor-not-allowed disabled:bg-transparent disabled:text-disabled-foreground [&_svg]:size-3.5'
/** One of the two arrows at the end of a field, one over the other. */
const ARROW =
  'flex min-h-0 w-6 flex-1 items-center justify-center text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground active:bg-selected disabled:cursor-not-allowed disabled:bg-transparent disabled:text-disabled-foreground [&_svg]:size-3'
const TEXT = 'min-w-0 flex-1 bg-transparent px-1 text-center tabular-nums outline-none disabled:cursor-not-allowed'

/** Pressed once: one step; held: steps on, faster than one can click, until let go. */
function useHold(act: () => void) {
  const latest = React.useRef(act)
  latest.current = act
  const timer = React.useRef(0)
  const stop = React.useCallback(() => {
    window.clearTimeout(timer.current)
    timer.current = 0
  }, [])
  React.useEffect(() => stop, [stop])
  const start = (event: React.PointerEvent) => {
    if (event.button !== 0) return
    event.preventDefault() // the field keeps the focus it has
    stop()
    latest.current()
    const again = (wait: number) => {
      timer.current = window.setTimeout(() => {
        latest.current()
        again(60)
      }, wait)
    }
    again(400)
  }
  return { onPointerDown: start, onPointerUp: stop, onPointerLeave: stop, onPointerCancel: stop }
}

/** The one field for a number: typing, and at its end the arrows up and down. A number within its
 * ends counts as it is typed; Enter or leaving the field brings any other to the nearest end, Esc
 * gives the old value back; ↑ and ↓ step, with Shift by ten. The wheel does nothing, so that
 * scrolling a panel never changes a setting. */
export function NumberStepper({
  value,
  onChange,
  label,
  min = -Infinity,
  max = Infinity,
  step = 1,
  unit,
  small,
  disabled,
  title,
  id,
  whole,
  inside,
  placeholder,
  start,
  onClear,
  onFocus,
  onBlur,
  className,
}: {
  /** undefined: nothing set, the placeholder says what is used then. */
  value: number | undefined
  onChange: (value: number) => void
  /** Its name for screen readers; the words beside it are the caller's. */
  label: string
  min?: number
  max?: number
  step?: number
  unit?: string
  small?: boolean
  disabled?: boolean
  title?: string
  id?: string
  /** No fractions: what is typed is rounded. */
  whole?: boolean
  /** Its name stands in the field, without the arrows: where four of them share a line. */
  inside?: boolean
  placeholder?: string
  /** With nothing set, the first step goes from here. */
  start?: number
  /** Emptied: nothing set again. Without it an emptied field takes its last value back. */
  onClear?: () => void
  onFocus?: () => void
  onBlur?: () => void
  className?: string
}) {
  const [text, setText] = React.useState<string | null>(null)
  const from = value ?? start ?? (Number.isFinite(min) ? min : 0)
  const now = React.useRef(from)
  now.current = from
  /** The value before the typing, for Esc. */
  const before = React.useRef(value)
  const go = (by: number) => {
    // From what is typed, when something is: the button never throws typing away.
    const typed = text === null ? null : readNumber(text)
    const next = stepFrom(typed ?? now.current, by, step, min, max)
    setText(null)
    if (next === now.current && value !== undefined) return
    now.current = next
    onChange(next)
  }
  const take = () => {
    if (text === null) return
    const typed = readNumber(text)
    setText(null)
    if (typed === null) {
      if (!text.trim()) onClear?.()
      return
    }
    const next = keepIn(whole ? Math.round(typed) : typed, min, max)
    if (next !== value) onChange(next)
  }
  const type = (next: string) => {
    if (text === null) before.current = value
    setText(next)
    const typed = readNumber(next)
    if (typed !== null && typed >= min && typed <= max && !(whole && !Number.isInteger(typed)) && typed !== value) onChange(typed)
  }
  const undo = () => {
    setText(null)
    if (before.current === value) return
    if (before.current === undefined) onClear?.()
    else onChange(before.current)
  }
  const less = useHold(() => go(-1))
  const more = useHold(() => go(1))
  return (
    <span data-slot="number" title={title} className={cn(BOX, small ? 'h-7 text-xs' : 'h-8 text-sm', disabled && BOX_OFF, className)}>
      {inside && <span aria-hidden className={cn('flex shrink-0 items-center pl-2 text-xs', !disabled && 'text-muted-foreground')}>{label}</span>}
      <input
        id={id}
        role="spinbutton"
        inputMode="decimal"
        autoComplete="off"
        aria-label={label}
        aria-valuenow={value}
        aria-valuemin={Number.isFinite(min) ? min : undefined}
        aria-valuemax={Number.isFinite(max) ? max : undefined}
        aria-valuetext={unit && value !== undefined ? `${showNumber(value)} ${unit}` : undefined}
        placeholder={placeholder}
        disabled={disabled}
        value={text ?? (value === undefined ? '' : showNumber(value))}
        onFocus={(event) => {
          event.target.select()
          onFocus?.()
        }}
        onChange={(event) => type(event.target.value)}
        onBlur={() => {
          take()
          onBlur?.()
        }}
        onKeyDown={(event) => {
          const by = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0
          if (by) {
            event.preventDefault()
            go(event.shiftKey ? by * 10 : by)
          } else if (event.key === 'Enter') take()
          else if (event.key === 'Escape' && text !== null) {
            event.stopPropagation()
            undo()
          }
        }}
        className={cn(TEXT, 'placeholder:text-faint', inside ? 'px-2 text-right' : 'pl-2.5 pr-1 text-left')}
      />
      {unit && <span aria-hidden className={cn('flex items-center pr-1 text-xs', !disabled && 'text-muted-foreground')}>{unit}</span>}
      {!inside && (
        <span className="flex shrink-0 flex-col">
          <button type="button" tabIndex={-1} aria-label={t('{0}: more', label)} disabled={disabled || (value !== undefined && value >= max)} className={ARROW} {...more}>
            <ChevronUp aria-hidden />
          </button>
          <button type="button" tabIndex={-1} aria-label={t('{0}: less', label)} disabled={disabled || (value !== undefined && value <= min)} className={ARROW} {...less}>
            <ChevronDown aria-hidden />
          </button>
        </span>
      )}
    </span>
  )
}

/** The largest seed the server takes (request.rs). */
const MOST_SEED = 2 ** 32 - 1

/** The seed: −1 is a random one and is said so; beside it a new random seed for each picture
 * and the seed of the last one. */
export function SeedField({
  value,
  onChange,
  last,
  small,
  disabled,
  id,
  least = -1,
  className,
}: {
  value: number
  onChange: (value: number) => void
  id?: string
  /** 0 where the seed must be a number: no random one. */
  least?: -1 | 0
  /** The seed of the last picture, when there is one. */
  last?: number
  small?: boolean
  disabled?: boolean
  className?: string
}) {
  const [text, setText] = React.useState<string | null>(null)
  const before = React.useRef(value)
  const take = () => {
    if (text === null) return
    const typed = readNumber(text)
    setText(null)
    const next = !text.trim() ? least : typed === null ? value : keepIn(Math.trunc(typed), least, MOST_SEED)
    if (next !== value) onChange(next)
  }
  const type = (next: string) => {
    if (text === null) before.current = value
    setText(next)
    const typed = readNumber(next)
    if (typed !== null && Number.isInteger(typed) && typed >= least && typed <= MOST_SEED && typed !== value) onChange(typed)
  }
  return (
    <span data-slot="seed" className={cn(BOX, small ? 'h-7 text-xs' : 'h-8 text-sm', disabled && BOX_OFF, className)}>
      <input
        id={id}
        inputMode="numeric"
        autoComplete="off"
        aria-label={t('Seed')}
        placeholder={t('Random')}
        disabled={disabled}
        value={text ?? (value < 0 ? '' : String(value))}
        onFocus={(event) => event.target.select()}
        onChange={(event) => type(event.target.value)}
        onBlur={take}
        onKeyDown={(event) => {
          if (event.key === 'Enter') take()
          else if (event.key === 'Escape' && text !== null) {
            event.stopPropagation()
            setText(null)
            if (before.current !== value) onChange(before.current)
          }
        }}
        className={cn(TEXT, 'px-2.5 text-left')}
      />
      {least < 0 && <button type="button" aria-label={t('Random seed')} title={t('Random seed')} disabled={disabled || value < 0} onClick={() => onChange(-1)} className={SIDE}>
        <Dices aria-hidden />
      </button>}
      {last !== undefined && <button
        type="button"
        aria-label={t('Seed of the last picture')}
        title={t('Seed of the last picture: {0}', last)}
        disabled={disabled || last === value}
        onClick={() => onChange(last)}
        className={SIDE}
      >
        <RotateCcw aria-hidden />
      </button>}
    </span>
  )
}
