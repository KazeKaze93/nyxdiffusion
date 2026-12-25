import type { ReactNode } from 'react'

import { cn } from '@/lib/utils'
import { useStore } from '@/store'

import { Slider, type SliderProps } from './Slider'
import { numberOf, withStep, type Stack } from './stack'
import { useAdjust } from './store'

/* Small pieces the sections share: a slider bound to the stack, a segmented row, a muted line. */

/** What the catalog says of one of Adjust's settings: `group` is its step (or part, mask). */
export const useWords = (group: string, key: string) => useStore((state) => state.options?.descriptions?.tools.adjust?.[group]?.[key] ?? null)

/** The handlers of a slider that reads and writes the stack: a drag is one step of the history. */
export function useBound(write: (stack: Stack, value: number) => Stack) {
  return {
    onStart: () => useAdjust.getState().begin(),
    onEnd: () => useAdjust.getState().end(),
    onChange: (value: number, live: boolean) => {
      const { stack, live: setLive, apply } = useAdjust.getState()
      const next = write(stack, value)
      if (live) setLive(next)
      else apply(next)
    },
  }
}

type Shape = Omit<SliderProps, 'value' | 'onStart' | 'onEnd' | 'onChange' | 'entry' | 'neutral'> & { neutral?: number }

/** A slider of one number setting of a step. */
export function StepSlider({ op, field, words, ...shape }: Shape & { op: string; field: string; words?: [string, string] }) {
  const value = useAdjust((state) => numberOf(state.stack, op, field))
  const neutral = shape.neutral ?? numberOf({ v: 1, steps: [], parts: [] }, op, field)
  const entry = useWords(...(words ?? [op, field]))
  const bound = useBound((stack, next) => withStep(stack, op, { [field]: next }))
  return <Slider {...shape} value={value} neutral={neutral} entry={entry} {...bound} />
}

/** A row of choices, one of them on (`All | Red | Green | Blue`). */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (value: T) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex overflow-hidden rounded-md border border-input text-xs">
      {options.map(([key, text]) => (
        <button
          key={key}
          type="button"
          role="radio"
          aria-checked={value === key}
          onClick={() => onChange(key)}
          className={cn(
            'grid h-[26px] flex-1 place-items-center whitespace-nowrap px-2.5 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60',
            value === key ? 'bg-secondary font-semibold text-foreground' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {text}
        </button>
      ))}
    </div>
  )
}

export const Muted = ({ children, className }: { children: ReactNode; className?: string }) => (
  <p className={cn('text-2xs leading-snug text-muted-foreground', className)}>{children}</p>
)

/** A sub-heading inside a section (White balance, Vignette). */
export const Sub = ({ children, aside }: { children: ReactNode; aside?: ReactNode }) => (
  <div className="flex items-center justify-between gap-2 pt-0.5 text-xs text-muted-foreground">
    <span>{children}</span>
    {aside}
  </div>
)

/** A quiet link-like button (Reset, Rename, Save as a look…). */
export const LINK =
  'inline-flex items-center gap-1 text-xs text-muted-foreground underline underline-offset-2 outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:text-disabled-foreground'
