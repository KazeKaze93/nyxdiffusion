import { useRef, useState } from 'react'
import { Popover } from 'radix-ui'
import { Check, ListPlus, MoveHorizontal, X } from 'lucide-react'

import { SMALL_OUTLINE } from '@/components/ui/button'
import { FIELD } from '@/components/Sheet'
import { MOST_RANGE, numbersOf, rangeOf } from '@/lib/axes'
import { largeRange } from '@/lib/seeds'
import { holding } from '@/lib/found'
import { SearchField } from '@/components/ui/search'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

export interface Known {
  value: string
  label: string
}

const SMALL =
  cn(SMALL_OUTLINE, 'aria-expanded:bg-accent [&_svg]:size-3.5')

/** The values of an axis, a chip each: typed or pasted into the field at the end, taken from a
 * list of what there is (`known`), or as a range of numbers (`numbers`). */
export function ValueChips({
  label,
  values,
  onChange,
  numbers,
  known,
  named,
  problemOf,
  placeholder,
  quick,
}: {
  /** The axis, for the names of the fields: `X axis`. */
  label: string
  values: string[]
  onChange: (values: string[]) => void
  /** Numbers: what is typed is read as a list and as A1111's ranges. `step` starts the range's step. */
  numbers?: { step: number; limits?: [number, number]; whole?: boolean }
  known?: Known[]
  /** Names that may be written otherwise (A1111's samplers): what one is called here. None has a comma in it, so a list may be apart by them. */
  named?: (text: string) => string
  problemOf?: (value: string) => string
  placeholder?: string
  /** Words offered beside the numbers (`off`, `on`). */
  quick?: string[]
}) {
  const [text, setText] = useState('')
  const [ranging, setRanging] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const has = (value: string) => values.some((one) => one.toLowerCase() === value.toLowerCase())
  const add = (more: string[]) => {
    const made = [...values]
    for (const value of more) if (!made.some((one) => one.toLowerCase() === value.toLowerCase())) made.push(value)
    if (made.length !== values.length) onChange(made)
  }
  const take = (typed: string) => {
    setText('')
    const found = numbers ? numbersOf(typed) : typed.split(named ? /[\n;,]+/ : /[\n;]+/).map((part) => part.trim()).filter(Boolean)
    // A name in any case is the one the list has.
    add(found.map((value) => known?.find((one) => one.value.toLowerCase() === value.toLowerCase() || one.label.toLowerCase() === value.toLowerCase())?.value ?? named?.(value) ?? value))
  }
  return (
    <div className="flex flex-col gap-1.5">
      <div
        className="flex min-h-9 flex-wrap items-center gap-1 rounded-md border border-input bg-background p-1 focus-within:border-ring focus-within:ring-1 focus-within:ring-ring"
        onClick={(event) => event.target === event.currentTarget && field.current?.focus()}
      >
        {values.map((value) => {
          const wrong = problemOf?.(value) ?? ''
          const said = known?.find((one) => one.value === value)?.label ?? value
          return (
            <span
              key={value}
              data-value={value}
              title={wrong || undefined}
              className={cn('inline-flex h-7 max-w-full items-center rounded bg-secondary pl-2 text-xs tabular-nums', wrong && 'bg-destructive/15 text-destructive')}
            >
              <span className="truncate">{said}</span>
              <button
                type="button"
                aria-label={t('Remove {0}', said)}
                onClick={() => onChange(values.filter((one) => one !== value))}
                className="flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
              >
                <X className="size-3" aria-hidden />
              </button>
            </span>
          )
        })}
        <input
          ref={field}
          aria-label={t('{0}: add a value', label)}
          value={text}
          spellCheck={false}
          placeholder={values.length ? undefined : placeholder}
          className="h-7 min-w-12 flex-1 bg-transparent px-1.5 text-sm outline-none placeholder:text-placeholder"
          onChange={(event) => (numbers && /[,;]$/.test(event.target.value) ? take(event.target.value) : setText(event.target.value))}
          onPaste={(event) => {
            const pasted = event.clipboardData.getData('text')
            if (!/[\n;]/.test(pasted) && !((numbers || named) && /,/.test(pasted))) return
            event.preventDefault()
            take(text + pasted)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && text.trim()) {
              event.preventDefault()
              take(text)
            } else if (event.key === 'Backspace' && !text && values.length) onChange(values.slice(0, -1))
          }}
          onBlur={() => text.trim() && take(text)}
        />
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {known && known.length > 0 && <PickKnown label={label} known={known} has={has} onToggle={(value) => (has(value) ? onChange(values.filter((one) => one.toLowerCase() !== value.toLowerCase())) : add([value]))} />}
        {numbers && (
          <button type="button" aria-expanded={ranging} aria-label={t('{0}: a range', label)} className={SMALL} onClick={() => setRanging(!ranging)}>
            <MoveHorizontal aria-hidden />
            {t('Range')}
          </button>
        )}
        {quick?.map((word) => (
          <button key={word} type="button" aria-pressed={has(word)} className={cn(SMALL, has(word) && 'border-chosen bg-chosen-soft')} onClick={() => (has(word) ? onChange(values.filter((one) => one.toLowerCase() !== word)) : add([word]))}>
            {word}
          </button>
        ))}
        {values.length > 1 && (
          <button type="button" className="ml-auto h-7 rounded px-1 text-xs text-muted-foreground outline-none hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring" onClick={() => onChange([])}>
            {t('Clear')}
          </button>
        )}
      </div>
      {numbers && ranging && <Range label={label} step={numbers.step} whole={numbers.whole} limits={numbers.limits} onAdd={(made) => (setRanging(false), add(made))} />}
    </div>
  )
}

/** A range of numbers: from, to, the step, and what they give before it is added. */
function Range({ label, step, whole, limits, onAdd }: { label: string; step: number; whole?: boolean; limits?: [number, number]; onAdd: (values: string[]) => void }) {
  const [typed, setTyped] = useState({ from: '', to: '', step: String(step) })
  const number = (text: string) => (text.trim() === '' ? NaN : Number(text.replace(',', '.')))
  const made = (largeRange(typed.from, typed.to, typed.step, MOST_RANGE) ?? rangeOf(number(typed.from), number(typed.to), number(typed.step))).filter((value) => !whole || /^-?\d+$/.test(value))
  const inside = made.filter((value) => !limits || (Number(value) >= limits[0] && Number(value) <= limits[1]))
  const part = (key: 'from' | 'to' | 'step', name: string) => (
    <label className="flex min-w-0 flex-1 flex-col gap-0.5 text-2xs text-muted-foreground">
      {name}
      <input
        inputMode="decimal"
        aria-label={`${label}: ${name}`}
        className={cn(FIELD, 'h-7 px-1.5 text-xs tabular-nums')}
        value={typed[key]}
        onChange={(event) => setTyped({ ...typed, [key]: event.target.value })}
        onKeyDown={(event) => event.key === 'Enter' && inside.length > 0 && onAdd(inside)}
      />
    </label>
  )
  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-input p-2">
      <div className="flex gap-1.5">
        {part('from', t('Start value'))}
        {part('to', t('End value'))}
        {part('step', t('Increment'))}
      </div>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-xs tabular-nums text-muted-foreground">{inside.join(' · ')}</span>
        <button type="button" disabled={inside.length === 0} className={cn(SMALL, 'disabled:bg-disabled disabled:text-disabled-foreground')} onClick={() => onAdd(inside)}>
          {t('Add {0}', inside.length)}
        </button>
      </div>
    </div>
  )
}

/** What there is to choose from, found by typing, each ticked or not. */
function PickKnown({ label, known, has, onToggle }: { label: string; known: Known[]; has: (value: string) => boolean; onToggle: (value: string) => void }) {
  const [query, setQuery] = useState('')
  const shown = holding(known, query, (one) => `${one.label} ${one.value}`)
  return (
    <Popover.Root onOpenChange={() => setQuery('')}>
      <Popover.Trigger asChild>
        <button type="button" aria-label={t('{0}: choose from the list', label)} className={SMALL}>
          <ListPlus aria-hidden />
          {t('Choose…')}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content data-keeps-panels align="start" sideOffset={4} collisionPadding={8} className="z-50 flex max-h-[min(24rem,var(--radix-popover-content-available-height))] w-72 flex-col rounded-md border bg-popover p-1 shadow-lg outline-none">
          {known.length > 8 && (
            <SearchField aria-label={t('Find')} placeholder={t('Find')} value={query} onChange={setQuery} wrapClass="mb-1 shrink-0" autoFocus />
          )}
          <div role="listbox" aria-label={label} aria-multiselectable className="scroll-thin min-h-0 overflow-y-auto">
            {shown.map((one) => (
              <button
                key={one.value}
                type="button"
                role="option"
                aria-selected={has(one.value)}
                onClick={() => onToggle(one.value)}
                className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent"
              >
                <Check className={cn('size-3.5 shrink-0', !has(one.value) && 'invisible')} aria-hidden />
                <span className="min-w-0 break-words">{one.label}</span>
              </button>
            ))}
            {shown.length === 0 && <p className="px-2 py-2 text-xs text-muted-foreground">{t('Nothing found.')}</p>}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
