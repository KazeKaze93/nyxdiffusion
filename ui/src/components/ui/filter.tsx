import { useMemo, useState, type ReactNode } from 'react'
import { Popover } from 'radix-ui'
import { Calendar, Check, ChevronDown, ChevronLeft, ChevronRight, X } from 'lucide-react'

import { holding } from '@/lib/found'
import { SearchField } from '@/components/ui/search'
import { storedLanguage, t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/** The look of a filter's button: quiet when it lets everything through, `chosen` when in use. */
const CHIP = 'flex h-8 min-w-0 items-center gap-1.5 rounded-md border px-2.5 text-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
const chipLook = (on: boolean) => (on ? 'border-chosen bg-chosen-soft text-foreground' : 'border-input bg-sunken text-muted-foreground hover:border-foreground/40 hover:text-foreground')

const POPOVER = 'z-50 rounded-panel border bg-popover p-1.5 text-sm text-popover-foreground shadow-elevation-3 outline-none'

export interface FilterOption {
  value: string
  label: string
  count?: number
}

/** The × of a filter in use: takes it off, beside the button that opens it. */
export function ClearFilter({ name, onClear }: { name: string; onClear: () => void }) {
  return (
    <button
      type="button"
      aria-label={t('Clear the filter {0}', name)}
      title={t('Clear the filter {0}', name)}
      onClick={onClear}
      className="-ml-px flex h-8 w-7 shrink-0 items-center justify-center rounded-r-md border border-chosen bg-chosen-soft text-muted-foreground outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
    >
      <X className="size-3.5" aria-hidden />
    </button>
  )
}

/** One filter of a search, as a button that says its name, and what it is set to when it is.
 * In use it turns blue and gets an ×. Its list opens under it; a long list has a search on top.
 * '' is "any". */
export function FilterChip({
  name,
  value,
  options,
  onChange,
  className,
  field,
}: {
  name: string
  value: string
  options: FilterOption[]
  onChange: (value: string) => void
  className?: string
  /** In a column of fields: as wide as it, the value alone in it (its name stands over it). */
  field?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [find, setFind] = useState('')
  const on = value !== ''
  const current = options.find((option) => option.value === value)
  const shown = holding(options, find, (option) => option.label)
  const choose = (next: string) => {
    onChange(next)
    setOpen(false)
    setFind('')
  }
  return (
    <div className={cn('flex min-w-0', className)}>
      <Popover.Root open={open} onOpenChange={(next) => (setOpen(next), setFind(''))}>
        <Popover.Trigger asChild>
          <button type="button" aria-label={t('{0}: {1}', name, current?.label ?? (on ? value.split('\n').pop() : t('Any')))} className={cn(CHIP, chipLook(on), on && 'rounded-r-none', field && 'flex-1 text-left')}>
            {!field && <span className="shrink-0">{name}</span>}
            {field && !on && <span className="flex-1 text-foreground">{t('Any')}</span>}
            {on && <span className={cn('min-w-0 truncate font-semibold text-foreground', field && 'flex-1')}>{current?.label ?? value.split('\n').pop()}</span>}
            <ChevronDown className="size-3.5 shrink-0" aria-hidden />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="start" sideOffset={4} className={cn(POPOVER, 'flex max-h-[min(420px,var(--radix-popover-content-available-height))] w-[280px] flex-col')}>
            {options.length > 8 && (
              <SearchField
                autoFocus
                value={find}
                onChange={setFind}
                onKeyDown={(event) => {
                  // Enter takes the first of those found.
                  if (event.key !== 'Enter' || event.nativeEvent.isComposing || !find.trim() || !shown.length) return
                  event.preventDefault()
                  choose(shown[0].value)
                }}
                placeholder={t('Find')}
                aria-label={t('Find in {0}', name)}
                wrapClass="mb-1 shrink-0"
              />
            )}
            <div role="listbox" aria-label={name} className="scroll-thin min-h-0 overflow-y-auto">
              {[...(find.trim() ? [] : [{ value: '', label: t('Any') }]), ...shown].map((option) => (
                <button
                  key={option.value || '\u0000any'}
                  type="button"
                  role="option"
                  aria-selected={option.value === value}
                  onClick={() => choose(option.value)}
                  className="relative flex h-8 w-full items-center gap-2 rounded-sm pl-7 pr-2 text-left outline-none hover:bg-accent focus-visible:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
                >
                  {option.value === value && <Check className="absolute left-2 size-3.5" aria-hidden />}
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  {'count' in option && option.count !== undefined && <span className="shrink-0 text-xs tabular-nums text-faint">{option.count}</span>}
                </button>
              ))}
              {!shown.length && <p className="px-2 py-1.5 text-xs text-muted-foreground">{t('Nothing matches.')}</p>}
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {on && <ClearFilter name={name} onClear={() => onChange('')} />}
    </div>
  )
}

/** A filter that takes several values at once: the button says them, `children` choose them. */
export function FilterMenu({ name, said, full, onClear, children, className, wide }: {
  name: string
  said: string
  /** All of it, where the button says only the beginning. */
  full?: string
  onClear: () => void
  children: ReactNode
  className?: string
  /** For many values: a wider panel with its name and a reset on top. */
  wide?: boolean
}) {
  const on = !!said
  return (
    <div className={cn('flex min-w-0', className)}>
      <Popover.Root>
        <Popover.Trigger asChild>
          <button type="button" aria-label={t('{0}: {1}', name, full || said || t('Any'))} title={full || said || undefined} className={cn(CHIP, chipLook(on), on && 'rounded-r-none')}>
            <span className="shrink-0">{name}</span>
            {on && <span className="min-w-0 truncate font-semibold text-foreground">{said}</span>}
            <ChevronDown className="size-3.5 shrink-0" aria-hidden />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content data-keeps-panels align="start" sideOffset={4} aria-label={name} collisionPadding={8} className={cn(POPOVER, wide ? 'w-[420px] max-w-[calc(100vw-16px)] p-3' : 'w-[280px] p-3')}>
            {wide && (
              <div className="mb-2.5 flex items-center justify-between">
                <h3 className="text-sm font-semibold">{name}</h3>
                <button type="button" disabled={!on} onClick={onClear} className="rounded px-1 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:text-disabled-foreground">
                  {t('Reset')}</button>
              </div>
            )}
            {children}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {on && <ClearFilter name={name} onClear={onClear} />}
    </div>
  )
}

/** A filter by one or several of the values there are: a FilterMenu of rows with a tick and how
 * many each has. The values stay in `value` in the order of the rows. */
export function FilterMany({ name, value, options, onChange, className }: { name: string; value: string[]; options: FilterOption[]; onChange: (value: string[]) => void; className?: string }) {
  return (
    <FilterMenu
      name={name}
      said={options.filter((option) => value.includes(option.value)).map((option) => option.label).join(', ')}
      onClear={() => onChange([])}
      className={className}
    >
      <div role="group" aria-label={name} className="scroll-thin -m-1.5 max-h-[min(380px,60vh)] overflow-y-auto">
        {options.map((option) => {
          const on = value.includes(option.value)
          return (
            <button
              key={option.value}
              type="button"
              role="checkbox"
              aria-checked={on}
              onClick={() => onChange(options.map((one) => one.value).filter((one) => (one === option.value ? !on : value.includes(one))))}
              className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left outline-none hover:bg-accent focus-visible:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
            >
              <span aria-hidden className={cn('flex size-4 shrink-0 items-center justify-center rounded-[4px] border', on ? 'border-chosen bg-chosen text-chosen-foreground' : 'border-input')}>
                {on && <Check className="size-3" />}
              </span>
              <span className="min-w-0 flex-1 truncate">{option.label}</span>
              {option.count !== undefined && <span className="shrink-0 text-xs tabular-nums text-faint">{option.count}</span>}
            </button>
          )
        })}
      </div>
    </FilterMenu>
  )
}

/** A day as the date fields write it, 'YYYY-MM-DD', of the day here. */
export const dayKey = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const fromKey = (key: string) => {
  const [year, month, day] = key.split('-').map(Number)
  return new Date(year, month - 1, day)
}

/** Monday first: the week as most of the world writes it. */
const weekStart = (date: Date) => {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7))
  return start
}

/** A range of days with the app's own calendar, in the app's language (never the system's date
 * field): a first click sets the start, a second the end; quick ranges at the foot. */
export function DateRangeChip({
  name,
  from,
  to,
  onChange,
  field,
}: {
  name: string
  from: string
  to: string
  onChange: (from: string, to: string) => void
  /** As FilterChip's. */
  field?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [month, setMonth] = useState(() => {
    const at = from ? fromKey(from) : new Date()
    return new Date(at.getFullYear(), at.getMonth(), 1)
  })
  const language = storedLanguage()
  const on = !!from || !!to
  const short = (key: string) => fromKey(key).toLocaleDateString(language, { day: 'numeric', month: 'short' })
  const said = !on ? t('Any') : from && to && from !== to ? `${short(from)} – ${short(to)}` : short(from || to)
  const weekdays = useMemo(() => {
    const monday = weekStart(new Date(2026, 0, 5))
    return Array.from({ length: 7 }, (_, index) => new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + index).toLocaleDateString(language, { weekday: 'short' }))
  }, [language])
  const first = weekStart(month)
  const days = Array.from({ length: 42 }, (_, index) => new Date(first.getFullYear(), first.getMonth(), first.getDate() + index))
  const today = dayKey(new Date())
  const pick = (key: string) => {
    if (!from || to) onChange(key, '')
    else if (key < from) onChange(key, from)
    else onChange(from, key)
  }
  const quick = (start: Date, end: Date) => {
    onChange(dayKey(start), dayKey(end))
    setMonth(new Date(start.getFullYear(), start.getMonth(), 1))
  }
  const now = new Date()
  return (
    <div className="flex min-w-0">
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button type="button" aria-label={t('{0}: {1}', name, said)} className={cn(CHIP, chipLook(on), on && 'rounded-r-none', field && 'flex-1 text-left')}>
            <Calendar className="size-3.5 shrink-0" aria-hidden />
            {!field && <span className="shrink-0">{name}</span>}
            {field && !on && <span className="text-foreground">{t('Any')}</span>}
            {on && <span className="min-w-0 truncate font-semibold text-foreground">{said}</span>}
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="start" sideOffset={4} className={cn(POPOVER, 'w-[288px] p-3')}>
            <div className="mb-2 flex items-center">
              <span className="flex-1 text-sm font-semibold">{month.toLocaleDateString(language, { month: 'long', year: 'numeric' })}</span>
              <button type="button" aria-label={t('The month before')} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} className="flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
                <ChevronLeft className="size-4" aria-hidden />
              </button>
              <button type="button" aria-label={t('The month after')} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} className="flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
                <ChevronRight className="size-4" aria-hidden />
              </button>
            </div>
            <div role="grid" aria-label={month.toLocaleDateString(language, { month: 'long', year: 'numeric' })} className="grid grid-cols-7 gap-y-0.5 text-center">
              {weekdays.map((day) => (
                <span key={day} className="pb-1 text-2xs text-faint">
                  {day}
                </span>
              ))}
              {days.map((day) => {
                const key = dayKey(day)
                const end = key === from || key === to
                const inside = !!from && !!to && key > from && key < to
                const away = day.getMonth() !== month.getMonth()
                return (
                  <button
                    key={key}
                    type="button"
                    aria-label={day.toLocaleDateString(language, { day: 'numeric', month: 'long', year: 'numeric' })}
                    aria-pressed={end}
                    onClick={() => pick(key)}
                    className={cn(
                      'mx-auto flex size-8 items-center justify-center rounded-md text-xs tabular-nums outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
                      end ? 'bg-chosen font-semibold text-chosen-foreground' : inside ? 'bg-chosen-soft text-foreground' : 'hover:bg-accent',
                      away && !end && !inside && 'text-faint',
                      key === today && !end && 'font-semibold underline underline-offset-2',
                    )}
                  >
                    {day.getDate()}
                  </button>
                )
              })}
            </div>
            <div className="mt-2 flex flex-wrap gap-1 border-t border-divider pt-2">
              <button type="button" className={QUICK} onClick={() => quick(now, now)}>
                {t('Today')}</button>
              <button type="button" className={QUICK} onClick={() => quick(weekStart(now), now)}>
                {t('This week')}</button>
              <button type="button" className={QUICK} onClick={() => quick(new Date(now.getFullYear(), now.getMonth(), 1), now)}>
                {t('This month')}</button>
              <button type="button" className={QUICK} onClick={() => onChange('', '')}>
                {t('All time')}</button>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {on && <ClearFilter name={name} onClear={() => onChange('', '')} />}
    </div>
  )
}

const QUICK = 'h-7 rounded-md px-2 text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
