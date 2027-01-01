import * as React from 'react'
import {
  Checkbox as CheckboxPrimitive,
  Select as SelectPrimitive,
  Tabs as TabsPrimitive,
  Slider as SliderPrimitive,
  Switch as SwitchPrimitive,
  ToggleGroup as ToggleGroupPrimitive,
  Tooltip as TooltipPrimitive,
} from 'radix-ui'
import { Check, ChevronDown, ChevronRight, Loader2 } from 'lucide-react'

import { FOCUS, FOCUS_OUT } from '@/components/ui/button'
import { NumberStepper } from '@/components/ui/number'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/* shadcn-style parts the editor is built from: Radix underneath, Tailwind on top. */

/** The one slider of the page (Adjust's centred ones are its own mode, stations/adjust/Slider).
 * `label` names it for the keyboard and for screen readers; `id` goes on its handle, so that a
 * field's label can point at it. */
export function Slider({
  className,
  label,
  describedBy,
  id,
  zero,
  ...props
}: React.ComponentProps<typeof SliderPrimitive.Root> & { label?: string; describedBy?: string; /** Fills from here, with a mark: a value that goes both ways. */ zero?: number }) {
  const { min = 0, max = 100, value } = props
  const share = (at: number) => ((Math.min(max, Math.max(min, at)) - min) / (max - min || 1)) * 100
  const both = zero !== undefined && value?.length === 1 ? { from: share(zero), at: share(value[0]) } : null
  return (
    <SliderPrimitive.Root
      className={cn('relative flex h-4 w-full touch-none items-center select-none data-[disabled]:opacity-50', className)}
      {...props}
    >
      <SliderPrimitive.Track className="relative h-1 w-full grow overflow-hidden rounded-full bg-input/40">
        {both ? (
          <span className={cn('absolute h-full', props.disabled ? 'bg-disabled-foreground' : 'bg-chosen')} style={{ left: `${Math.min(both.from, both.at)}%`, width: `${Math.abs(both.at - both.from)}%` }} />
        ) : (
          <SliderPrimitive.Range className="absolute h-full bg-chosen data-[disabled]:bg-disabled-foreground" />
        )}
      </SliderPrimitive.Track>
      {both && <span aria-hidden data-slider-zero className="pointer-events-none absolute h-2.5 w-px bg-muted-foreground/60" style={{ left: `${both.from}%` }} />}
      <SliderPrimitive.Thumb
        id={id}
        aria-label={label}
        aria-describedby={describedBy}
        className={cn('block size-3.5 rounded-full border border-input bg-raised shadow-elevation-1 transition-[width,height] duration-instant hover:size-4 active:bg-selected data-[disabled]:bg-disabled data-[disabled]:shadow-none', FOCUS_OUT)}
      />
    </SliderPrimitive.Root>
  )
}

export function Switch({ className, ...props }: React.ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      className={cn(
        'inline-flex h-[18px] w-8 shrink-0 cursor-pointer items-center rounded-full border border-transparent transition-colors hover:brightness-110 active:brightness-90 disabled:cursor-not-allowed disabled:opacity-50 disabled:brightness-100 data-[state=checked]:bg-chosen data-[state=unchecked]:bg-input',
        FOCUS_OUT,
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb className="pointer-events-none block size-3.5 rounded-full bg-background shadow transition-transform data-[state=checked]:translate-x-[15px] data-[state=unchecked]:translate-x-px" />
    </SwitchPrimitive.Root>
  )
}

/** A tick for one of several things in a list; a setting that is on or off is a Switch. */
export function Checkbox({ className, ...props }: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      className={cn(
        'flex size-4 shrink-0 items-center justify-center rounded-sm border border-input bg-sunken transition-colors hover:border-foreground/40 hover:bg-accent active:bg-selected disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-chosen data-[state=checked]:bg-chosen data-[state=checked]:text-chosen-foreground',
        FOCUS_OUT,
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator>
        <Check className="size-3" strokeWidth={3} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
}

/** The pages of one station side by side (Catalog, Merge): underlined in blue. */
export function PageTabs<T extends string>({ value, onValueChange, items, label }: { value: T; onValueChange: (value: T) => void; items: { value: T; label: React.ReactNode; disabled?: boolean }[]; label: string }) {
  return (
    <TabsPrimitive.Root value={value} onValueChange={(next) => onValueChange(next as T)} activationMode="manual">
      <TabsPrimitive.List aria-label={label} className="flex min-w-0 border-b border-divider">
        {items.map((item) => (
          <TabsPrimitive.Trigger
            key={item.value}
            value={item.value}
            disabled={item.disabled}
            className={cn(
              '-mb-px flex h-9 min-w-0 items-center gap-1.5 whitespace-nowrap rounded-t-md border-b-2 border-transparent px-3 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground active:bg-selected disabled:cursor-not-allowed disabled:bg-transparent disabled:text-disabled-foreground data-[state=active]:border-chosen data-[state=active]:text-foreground data-[state=active]:disabled:border-disabled-foreground data-[state=active]:disabled:text-disabled-foreground',
              FOCUS,
              'focus-visible:z-10 focus-visible:-outline-offset-2',
            )}
          >
            {item.label}
          </TabsPrimitive.Trigger>
        ))}
      </TabsPrimitive.List>
    </TabsPrimitive.Root>
  )
}

export function Input({ className, ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      className={cn(
        'flex h-8 w-full min-w-0 rounded-md border border-input bg-sunken px-2.5 text-sm outline-none transition-colors placeholder:text-placeholder hover:border-foreground/40 focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring aria-[invalid=true]:border-destructive aria-[invalid=true]:ring-destructive disabled:cursor-not-allowed disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground',
        className,
      )}
      {...props}
    />
  )
}

/** The look of a many-line field, for a field that is not a Textarea (WordsField). */
export const TEXTAREA =
  'scroll-thin flex min-h-16 w-full resize-y rounded-md border border-input bg-sunken px-2.5 py-1.5 text-sm outline-none transition-colors placeholder:text-placeholder hover:border-foreground/40 focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring aria-[invalid=true]:border-destructive aria-[invalid=true]:ring-destructive disabled:cursor-not-allowed disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground'

export function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return <textarea className={cn(TEXTAREA, className)} {...props} />
}

/** A field whose answer is on its way (a search, a name being checked): a small ring at its end;
 * the field itself goes on taking what is typed. */
export function BusyField({ busy, className, children }: { busy: boolean; className?: string; children: React.ReactNode }) {
  return (
    <span aria-busy={busy || undefined} className={cn('relative flex w-full min-w-0', busy && '[&>input]:pr-8', className)}>
      {children}
      {busy && <Loader2 aria-hidden className="pointer-events-none absolute right-2.5 top-1/2 -mt-2 size-4 animate-spin text-muted-foreground" />}
    </span>
  )
}

export const TooltipProvider = TooltipPrimitive.Provider

export function Tooltip({
  content,
  children,
  side = 'bottom',
}: {
  content: React.ReactNode
  children: React.ReactNode
  side?: 'top' | 'bottom' | 'left' | 'right'
}) {
  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={side}
          sideOffset={6}
          className="z-50 max-w-72 rounded-md border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-md"
        >
          {content}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  )
}

/** An option of a Select given with its words: `value` may be '' (none, the usual). */
export interface SelectItem {
  value: string
  label: React.ReactNode
  disabled?: boolean
  /** Options of one group stand together under its name. */
  group?: string
  /** A word at the right of the option in the open list; the closed field shows the label alone. */
  note?: string
}

/** Radix keeps '' for "nothing chosen": an option whose value is '' stands under this name. */
const EMPTY = '\u0000none'
const inner = (value: string) => (value === '' ? EMPTY : value)
const outer = (value: string) => (value === EMPTY ? '' : value)

/** The one list to choose from on the page: never the browser's own. Options are given as
 * strings (`options`, worded by `renderOption`) or with their words (`items`). `small` is the
 * height of the rows of a panel's list (28 px). */
export function Select({
  value,
  onValueChange,
  options: given,
  items,
  className,
  renderOption: wording,
  disabled,
  placeholder,
  detail,
  id,
  label,
  title,
  small,
  busy,
  before,
  after,
}: {
  value: string
  onValueChange: (value: string) => void
  options?: string[]
  items?: SelectItem[]
  className?: string
  renderOption?: (option: string) => React.ReactNode
  disabled?: boolean
  placeholder?: string
  /** Lines under an option's name in the open list (what it means); the closed field shows the name alone. */
  detail?: (option: string) => React.ReactNode
  id?: string
  label?: string
  title?: string
  small?: boolean
  /** Its options are still being read: a ring in place of the arrow, nothing to open yet. */
  busy?: boolean
  /** What stands in the closed field at the left and at the right of the name. */
  before?: React.ReactNode
  after?: React.ReactNode
}) {
  const options = items ? items.map((item) => item.value) : (given ?? [])
  const renderOption = items ? (option: string) => items.find((item) => item.value === option)?.label ?? option : wording
  const off = (option: string) => !!items?.find((item) => item.value === option)?.disabled
  return (
    <SelectPrimitive.Root
      // Nothing chosen: only Radix's own '' shows the placeholder.
      value={(busy || value === '') && !options.includes(value) ? '' : inner(value)}
      onValueChange={(next) => onValueChange(outer(next))}
      disabled={disabled || busy}
    >
      <SelectPrimitive.Trigger
        id={id}
        aria-label={label}
        title={title}
        aria-busy={busy || undefined}
        className={cn(
          'flex w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-sunken text-left transition-colors outline-none hover:border-foreground/40 active:bg-accent focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground [&>span]:truncate',
          small ? 'h-7 px-2 text-xs' : 'h-8 px-2.5 text-sm',
          className,
        )}
      >
        {before}
        <SelectPrimitive.Value placeholder={placeholder} />
        {after}
        <SelectPrimitive.Icon asChild>
          {busy ? <Loader2 className="size-4 shrink-0 animate-spin" /> : <ChevronDown className="size-4 shrink-0 opacity-60" />}
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={4}
          // A press in the open list is not a press outside the panel the field is in.
          data-keeps-panels
          className={cn(
            'z-50 max-h-[min(26rem,var(--radix-select-content-available-height))] min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-lg',
            detail && 'max-w-[min(26rem,calc(100vw-32px))]',
          )}
        >
          <SelectPrimitive.Viewport className="scroll-thin p-1">
            {options.map((option, index) => (
              <React.Fragment key={option}>
              {items?.[index]?.group && items[index].group !== items[index - 1]?.group && (
                <div aria-hidden className="px-2 pb-0.5 pt-2 text-2xs font-medium text-muted-foreground first:pt-1">
                  {items[index].group}
                </div>
              )}
              <SelectPrimitive.Item
                value={inner(option)}
                disabled={off(option)}
                aria-description={items?.[index]?.note}
                className={cn(
                  'relative flex cursor-default items-center rounded-sm py-1.5 pr-2 pl-7 text-sm outline-none select-none data-[disabled]:text-disabled-foreground data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground',
                  detail && 'flex-col items-start gap-0.5 data-[state=checked]:bg-accent',
                )}
              >
                <span className={cn('absolute left-2 flex size-3.5 items-center justify-center', detail && 'top-2')}>
                  <SelectPrimitive.ItemIndicator>
                    <Check className="size-3.5" />
                  </SelectPrimitive.ItemIndicator>
                </span>
                <span className={cn(detail && 'text-xs font-semibold')}>
                  <SelectPrimitive.ItemText>{renderOption ? renderOption(option) : option}</SelectPrimitive.ItemText>
                </span>
                {items?.[index]?.note && <span className="ml-auto shrink-0 pl-4 text-xs text-muted-foreground">{items[index].note}</span>}
                {detail?.(option)}
              </SelectPrimitive.Item>
              </React.Fragment>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  )
}

const COLUMNS = { 2: 'grid-cols-2', 3: 'grid-cols-3', 4: 'grid-cols-4' } as const

export function ToggleGroup<T extends string>({
  value,
  onValueChange,
  items,
  label,
  columns,
  small,
  className,
}: {
  value: T
  onValueChange: (value: T) => void
  items: { value: T; label: React.ReactNode; hint?: string; disabled?: boolean }[]
  label?: string
  /** So many equal columns over the whole width: rows of their own for more choices than fit in one. */
  columns?: 2 | 3 | 4
  /** For a bar of tools: 28 px in all instead of 32. */
  small?: boolean
  className?: string
}) {
  return (
    <ToggleGroupPrimitive.Root
      type="single"
      aria-label={label}
      value={value}
      onValueChange={(next) => next && onValueChange(next as T)}
      className={cn('rounded-md bg-sunken p-0.5', columns ? cn('grid w-full gap-0.5', COLUMNS[columns]) : 'inline-flex', className)}
    >
      {items.map((item) => (
        <ToggleGroupPrimitive.Item
          key={item.value}
          value={item.value}
          title={item.hint}
          disabled={item.disabled}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-[5px] text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground active:bg-selected disabled:cursor-not-allowed disabled:bg-transparent disabled:text-disabled-foreground data-[state=on]:bg-selected data-[state=on]:text-selected-foreground data-[state=on]:disabled:bg-disabled data-[state=on]:disabled:text-disabled-foreground [&_svg]:size-3.5',
            FOCUS,
            'focus-visible:z-10 focus-visible:-outline-offset-2',
            small ? 'min-h-6' : 'min-h-7',
            columns ? 'min-w-0 justify-center px-1 text-center leading-tight' : 'px-2.5',
          )}
        >
          {item.label}
        </ToggleGroupPrimitive.Item>
      ))}
    </ToggleGroupPrimitive.Root>
  )
}

/** One choice of a few, a row each: a name, and beside or under it what the choice gives (its
 * colours, its size in pixels). */
export function Choices<T extends string>({
  value,
  onValueChange,
  items,
  label,
}: {
  value: T
  onValueChange: (value: T) => void
  items: { value: T; label: string; hint?: string; aside?: React.ReactNode; below?: React.ReactNode }[]
  label: string
}) {
  return (
    <ToggleGroupPrimitive.Root type="single" orientation="vertical" aria-label={label} value={value} onValueChange={(next) => next && onValueChange(next as T)} className="flex flex-col gap-1">
      {items.map((item) => (
        <ToggleGroupPrimitive.Item
          key={item.value}
          value={item.value}
          title={item.hint}
          aria-label={item.label}
          className="flex w-full flex-col gap-1.5 rounded-md border border-input px-2.5 py-1.5 text-left text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring data-[state=on]:border-chosen data-[state=on]:bg-chosen-soft"
        >
          <span className="flex w-full items-baseline justify-between gap-2">
            <span className="font-medium">{item.label}</span>
            {item.aside && <span className="tabular-nums text-muted-foreground">{item.aside}</span>}
          </span>
          {item.below}
        </ToggleGroupPrimitive.Item>
      ))}
    </ToggleGroupPrimitive.Root>
  )
}

/** The steps of a tool that is gone through in order: numbered, a done one ticked. Each can be
 * gone to; one that cannot be yet says why when pressed (the tool's own doing). */
export function Steps<T extends string>({
  value,
  onValueChange,
  items,
  label,
}: {
  value: T
  onValueChange: (value: T) => void
  items: { value: T; label: string; hint?: string; done: boolean }[]
  label: string
}) {
  return (
    <ToggleGroup
      label={label}
      value={value}
      onValueChange={onValueChange}
      columns={3}
      items={items.map((item, index) => ({
        value: item.value,
        hint: item.hint,
        label: (
          <>
            <span aria-hidden data-step-done={item.done || undefined} className={cn('flex size-4 shrink-0 items-center justify-center rounded-full border text-2xs tabular-nums', item.done ? 'border-chosen bg-chosen text-chosen-foreground' : 'border-input')}>
              {item.done ? <Check className="!size-2.5" /> : index + 1}
            </span>
            {item.label}
          </>
        ),
      }))}
    />
  )
}

/** A whole number with its name inside the field, where several share a line. */
export function NumberField({
  label,
  value,
  min,
  max,
  onChange,
  disabled,
  hint,
}: {
  label: string
  value: number
  min: number
  max: number
  onChange: (value: number) => void
  disabled?: boolean
  hint?: string
}) {
  return <NumberStepper inside whole label={label} title={hint} value={value} min={min} max={max} disabled={disabled} onChange={onChange} className="flex-1" />
}

/** A titled part of the side panel that folds away. */
/** The heading of a part of a tool's panel, as Adjust draws it: sentence case,
 * 13 px semibold, the chevron on the left, down when open and right when shut. `aside` lies at
 * the right of the heading; `muted` greys the title (a section that is off). */
export function SectionHead({
  title,
  open,
  onToggle,
  aside,
  muted = false,
  controls,
}: {
  title: React.ReactNode
  open: boolean
  onToggle: () => void
  aside?: React.ReactNode
  muted?: boolean
  /** The id of the body the heading opens and shuts. */
  controls?: string
}) {
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <div className="flex h-[22px] items-center gap-1.5 text-sm font-semibold">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={controls}
        onClick={onToggle}
        className={cn('flex min-w-0 items-center gap-1.5 rounded text-left outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring', muted && 'text-muted-foreground')}
      >
        <Chevron className="size-3.5 shrink-0" aria-hidden />
        {title}
      </button>
      {aside && <span className="ml-auto flex min-w-0 items-center gap-2 font-normal">{aside}</span>}
    </div>
  )
}

/** A part of a tool's panel that folds away under its heading (SectionHead). */
export function Section({
  title,
  defaultOpen = true,
  children,
  aside,
}: {
  title: string
  /** Open or shut until the user folds it: as it changes (a step reached), so does the part. */
  defaultOpen?: boolean
  children: React.ReactNode
  aside?: React.ReactNode
}) {
  const [chosen, setChosen] = React.useState<boolean | null>(null)
  const open = chosen ?? defaultOpen
  const id = React.useId()
  return (
    <section className="flex flex-col gap-2 border-t border-divider px-3 pb-2.5 pt-2 first:border-t-0">
      <SectionHead title={title} open={open} onToggle={() => setChosen(!open)} aside={aside} controls={id} />
      {open && (
        <div id={id} className="space-y-3 pb-1">
          {children}
        </div>
      )}
    </section>
  )
}

/** The name of a part of a panel that does not fold: the same as of one that does. Larger than the
 * names of the settings under it; a part with one setting has that setting's `Field`, no name of its own. */
export function SectionName({ className, children }: { className?: string; children: React.ReactNode }) {
  return <h3 className={cn('text-sm font-semibold', className)}>{children}</h3>
}

/** A part of a tool's panel that does not fold: more room above it than between its settings.
 * With no title, settings that belong to no named part, kept apart from the part above them. */
export function PanelSection({ title, className, children, ...props }: Omit<React.ComponentProps<'section'>, 'title'> & { title?: string }) {
  return (
    <section data-part className={cn('flex flex-col gap-2 [&:not(:first-child)]:pt-2', className)} {...props}>
      {title && <SectionName>{title}</SectionName>}
      {children}
    </section>
  )
}

/** A label above a control, with the control's value at the right. */
export function Field({
  label,
  value,
  hint,
  children,
}: {
  label: string
  value?: React.ReactNode
  hint?: string
  children: React.ReactNode
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-muted-foreground" title={hint}>
          {label}
        </span>
        {value !== undefined && <span className="tabular-nums text-foreground/80">{value}</span>}
      </div>
      {children}
    </div>
  )
}

/** A slider with its label and value: the most common control of the side panel. */
export function SliderField({
  label,
  hint,
  value,
  onChange,
  onCommit,
  min,
  max,
  step,
  format,
  usual,
  ends,
  disabled,
}: {
  label: string
  hint?: string
  value: number
  onChange: (value: number) => void
  onCommit?: (value: number) => void
  min: number
  max: number
  step: number
  format?: (value: number) => string
  /** The value it starts with: a double-click on the name sets it again. */
  usual?: number
  /** What its two ends do, under the track. */
  ends?: [string, string]
  disabled?: boolean
}) {
  const [typing, setTyping] = React.useState<string | null>(null)
  const decimals = Math.min(4, (String(step).split('.')[1] ?? '').length)
  const take = (next: number) => {
    onChange(next)
    onCommit?.(next)
  }
  const typed = () => {
    if (typing === null) return
    const digits = typing.replace(',', '.').replace('−', '-').replace(/[^0-9.+-]/g, '')
    const number = Number(digits)
    setTyping(null)
    if (!digits || !Number.isFinite(number)) return // words alone are no zero
    // To the nearest step, as the slider itself goes.
    const next = Number((min + Math.round((Math.min(max, Math.max(min, number)) - min) / step) * step).toFixed(decimals))
    if (next !== value) take(Math.min(max, next))
  }
  const reset = usual !== undefined && !disabled && value !== usual ? () => take(usual) : undefined
  return (
    <div className="space-y-1.5">
      <div className="flex min-h-4 items-baseline justify-between gap-2 text-xs">
        <span className="select-none text-muted-foreground" title={usual === undefined ? hint : hint ? t('{0} Double-click to reset.', hint) : t('Double-click to reset.')} onDoubleClick={reset}>
          {label}
        </span>
        {typing === null ? (
          <button type="button" tabIndex={-1} disabled={disabled} title={t('Type a value')} onClick={() => setTyping(String(Number(value.toFixed(decimals))))}
            className="-my-1 h-6 min-w-6 cursor-text whitespace-nowrap rounded-sm text-right tabular-nums text-foreground/80 outline-none hover:text-foreground hover:underline hover:underline-offset-2 disabled:pointer-events-none">
            {format ? format(value) : value}
          </button>
        ) : (
          <input autoFocus aria-label={label} value={typing} onFocus={(event) => event.target.select()} onChange={(event) => setTyping(event.target.value)} onBlur={typed}
            onKeyDown={(event) => {
              event.stopPropagation()
              if (event.key === 'Enter') typed()
              else if (event.key === 'Escape') setTyping(null)
            }}
            className="-my-0.5 h-5 w-16 rounded border border-input bg-background px-1 text-right tabular-nums outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring" />
        )}
      </div>
      <Slider
        label={label}
        value={[value]}
        min={min}
        max={max}
        step={step}
        zero={min < 0 && max > 0 ? 0 : undefined}
        disabled={disabled}
        onValueChange={(values) => onChange(values[0])}
        onValueCommit={(values) => onCommit?.(values[0])}
      />
      {ends && (
        <p className="flex justify-between gap-2 text-2xs text-muted-foreground">
          <span>{ends[0]}</span>
          <span className="text-right">{ends[1]}</span>
        </p>
      )}
    </div>
  )
}

/** A switch with its label beside it. */
export function SwitchField({
  label,
  name,
  hint,
  checked,
  onChange,
  disabled,
}: {
  label: string
  /** What is read out in place of the label, where several switches on the page have one label. */
  name?: string
  hint?: string
  checked: boolean
  onChange: (value: boolean) => void
  disabled?: boolean
}) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 text-xs" title={hint}>
      <span className="text-muted-foreground">{label}</span>
      <Switch aria-label={name} checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </label>
  )
}

/** `Tiles S M L`: the size of the tiles of a grid (Pick, Compose), a segmented control with
 * pressed buttons, so that each size is its own button for the keyboard. */
export function TileSizes<Size extends string>({
  value,
  sizes,
  onChange,
  title,
  label,
}: {
  value: Size
  sizes: Size[]
  onChange: (size: Size) => void
  title: (size: Size) => string
  label: string
}) {
  return (
    <div role="group" aria-label={label} className="flex shrink-0 items-center">
      <span className="mr-1.5 text-xs text-muted-foreground">{t('Size')}</span>
      <span className="flex rounded-md bg-sunken p-0.5">
        {sizes.map((size) => (
          <button
            key={size}
            type="button"
            aria-pressed={value === size}
            title={title(size)}
            onClick={() => onChange(size)}
            className={cn(
              'flex h-6 min-w-6 items-center justify-center rounded-[5px] px-1.5 text-xs outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
              value === size ? 'bg-raised font-semibold text-foreground shadow-elevation-1' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {size === 'Auto' ? t('Auto') : size}
          </button>
        ))}
      </span>
    </div>
  )
}
