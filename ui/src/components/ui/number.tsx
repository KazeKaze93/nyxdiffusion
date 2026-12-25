import * as React from 'react'
import { Dices, Minus, Plus, RotateCcw } from 'lucide-react'

import { t } from '@/lib/i18n'
import { keepIn, readNumber, showNumber, stepFrom } from '@/lib/numbers'
import { cn } from '@/lib/utils'

const BOX =
  'flex min-w-0 items-stretch overflow-hidden rounded-md border border-input bg-sunken transition-colors hover:border-foreground/40 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30'
const BOX_OFF = 'border-input/50 bg-disabled text-disabled-foreground hover:border-input/50'
const SIDE =
  'flex w-7 shrink-0 items-center justify-center text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground active:bg-selected focus-visible:bg-accent focus-visible:text-foreground disabled:cursor-not-allowed disabled:bg-transparent disabled:text-disabled-foreground [&_svg]:size-3.5'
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

/** The one field for a number: − and + at its sides, typing in the middle. Enter or leaving the
 * field takes what was typed, Esc gives the old value back; ↑ and ↓ step, with Shift by ten. The
 * wheel does nothing, so that scrolling a panel never changes a setting. */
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
  className,
}: {
  value: number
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
  className?: string
}) {
  const [text, setText] = React.useState<string | null>(null)
  const now = React.useRef(value)
  now.current = value
  const go = (by: number) => {
    // From what is typed, when something is: the button never throws typing away.
    const typed = text === null ? null : readNumber(text)
    const next = stepFrom(typed ?? now.current, by, step, min, max)
    setText(null)
    if (next === now.current) return
    now.current = next
    onChange(next)
  }
  const take = () => {
    if (text === null) return
    const typed = readNumber(text)
    setText(null)
    if (typed === null) return
    const next = keepIn(typed, min, max)
    if (next !== value) onChange(next)
  }
  const less = useHold(() => go(-1))
  const more = useHold(() => go(1))
  return (
    <span data-slot="number" title={title} className={cn(BOX, small ? 'h-7 text-xs' : 'h-8 text-sm', disabled && BOX_OFF, className)}>
      <button type="button" tabIndex={-1} aria-label={t('{0}: less', label)} disabled={disabled || value <= min} className={SIDE} {...less}>
        <Minus aria-hidden />
      </button>
      <input
        id={id}
        role="spinbutton"
        inputMode="decimal"
        autoComplete="off"
        aria-label={label}
        aria-valuenow={value}
        aria-valuemin={Number.isFinite(min) ? min : undefined}
        aria-valuemax={Number.isFinite(max) ? max : undefined}
        aria-valuetext={unit ? `${showNumber(value)} ${unit}` : undefined}
        disabled={disabled}
        value={text ?? showNumber(value)}
        onFocus={(event) => event.target.select()}
        onChange={(event) => setText(event.target.value)}
        onBlur={take}
        onKeyDown={(event) => {
          const by = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0
          if (by) {
            event.preventDefault()
            go(event.shiftKey ? by * 10 : by)
          } else if (event.key === 'Enter') take()
          else if (event.key === 'Escape' && text !== null) {
            event.stopPropagation()
            setText(null)
          }
        }}
        className={TEXT}
      />
      {unit && <span aria-hidden className={cn('flex items-center pr-1 text-xs', !disabled && 'text-muted-foreground')}>{unit}</span>}
      <button type="button" tabIndex={-1} aria-label={t('{0}: more', label)} disabled={disabled || value >= max} className={SIDE} {...more}>
        <Plus aria-hidden />
      </button>
    </span>
  )
}

/** The seed: −1 is a random one and is said so; beside it a new random seed for each picture
 * and the seed of the last one. */
export function SeedField({
  value,
  onChange,
  last,
  small,
  disabled,
  className,
}: {
  value: number
  onChange: (value: number) => void
  /** The seed of the last picture, when there is one. */
  last?: number
  small?: boolean
  disabled?: boolean
  className?: string
}) {
  const [text, setText] = React.useState<string | null>(null)
  const take = () => {
    if (text === null) return
    const typed = readNumber(text)
    setText(null)
    const next = !text.trim() ? -1 : typed === null ? value : keepIn(Math.trunc(typed), -1, Number.MAX_SAFE_INTEGER)
    if (next !== value) onChange(next)
  }
  return (
    <span data-slot="seed" className={cn(BOX, small ? 'h-7 text-xs' : 'h-8 text-sm', disabled && BOX_OFF, className)}>
      <input
        inputMode="numeric"
        autoComplete="off"
        aria-label={t('Seed')}
        placeholder={t('Random')}
        disabled={disabled}
        value={text ?? (value < 0 ? '' : String(value))}
        onFocus={(event) => event.target.select()}
        onChange={(event) => setText(event.target.value)}
        onBlur={take}
        onKeyDown={(event) => {
          if (event.key === 'Enter') take()
          else if (event.key === 'Escape' && text !== null) {
            event.stopPropagation()
            setText(null)
          }
        }}
        className={cn(TEXT, 'px-2.5 text-left')}
      />
      <button type="button" aria-label={t('Random seed')} title={t('Random seed')} disabled={disabled || value < 0} onClick={() => onChange(-1)} className={SIDE}>
        <Dices aria-hidden />
      </button>
      <button
        type="button"
        aria-label={t('Seed of the last picture')}
        title={last === undefined ? t('No picture made yet') : t('Seed of the last picture: {0}', last)}
        disabled={disabled || last === undefined || last === value}
        onClick={() => last !== undefined && onChange(last)}
        className={SIDE}
      >
        <RotateCcw aria-hidden />
      </button>
    </span>
  )
}
