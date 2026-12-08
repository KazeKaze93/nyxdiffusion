import * as React from 'react'
import {
  Select as SelectPrimitive,
  Slider as SliderPrimitive,
  Switch as SwitchPrimitive,
  ToggleGroup as ToggleGroupPrimitive,
  Tooltip as TooltipPrimitive,
} from 'radix-ui'
import { Check, ChevronDown, ChevronRight } from 'lucide-react'

import { cn } from '@/lib/utils'

/* shadcn-style parts the editor is built from: Radix underneath, Tailwind on top. */

export function Slider({ className, ...props }: React.ComponentProps<typeof SliderPrimitive.Root>) {
  return (
    <SliderPrimitive.Root
      className={cn('relative flex h-4 w-full touch-none items-center select-none data-[disabled]:opacity-50', className)}
      {...props}
    >
      <SliderPrimitive.Track className="relative h-1.5 w-full grow overflow-hidden rounded-full bg-secondary">
        <SliderPrimitive.Range className="absolute h-full bg-primary" />
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb className="block size-3.5 rounded-full border-2 border-primary bg-background shadow outline-none focus-visible:ring-2 focus-visible:ring-ring/60" />
    </SliderPrimitive.Root>
  )
}

export function Switch({ className, ...props }: React.ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      className={cn(
        'inline-flex h-[18px] w-8 shrink-0 cursor-pointer items-center rounded-full border border-transparent outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-primary data-[state=unchecked]:bg-input',
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb className="pointer-events-none block size-3.5 rounded-full bg-background shadow transition-transform data-[state=checked]:translate-x-[15px] data-[state=unchecked]:translate-x-px" />
    </SwitchPrimitive.Root>
  )
}

export function Input({ className, ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      className={cn(
        'flex h-8 w-full min-w-0 rounded-md border border-input bg-transparent px-2.5 text-sm outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:opacity-50',
        className,
      )}
      {...props}
    />
  )
}

export function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return (
    <textarea
      className={cn(
        'scroll-thin flex min-h-16 w-full resize-y rounded-md border border-input bg-transparent px-2.5 py-1.5 text-sm outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:opacity-50',
        className,
      )}
      {...props}
    />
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

export function Select({
  value,
  onValueChange,
  options,
  className,
  renderOption,
  disabled,
  placeholder,
  detail,
  id,
  label,
}: {
  value: string
  onValueChange: (value: string) => void
  options: string[]
  className?: string
  renderOption?: (option: string) => React.ReactNode
  disabled?: boolean
  placeholder?: string
  /** Lines under an option's name in the open list (what it means); the closed field shows the name alone. */
  detail?: (option: string) => React.ReactNode
  id?: string
  label?: string
}) {
  return (
    <SelectPrimitive.Root value={value} onValueChange={onValueChange} disabled={disabled}>
      <SelectPrimitive.Trigger
        id={id}
        aria-label={label}
        className={cn(
          'flex h-8 w-full items-center justify-between gap-2 rounded-md border border-input bg-transparent px-2.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/30 disabled:opacity-50 [&>span]:truncate',
          className,
        )}
      >
        <SelectPrimitive.Value placeholder={placeholder} />
        <SelectPrimitive.Icon asChild>
          <ChevronDown className="size-4 shrink-0 opacity-60" />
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
            {options.map((option) => (
              <SelectPrimitive.Item
                key={option}
                value={option}
                className={cn(
                  'relative flex cursor-default items-center rounded-sm py-1.5 pr-2 pl-7 text-sm outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground',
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
                {detail?.(option)}
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  )
}

export function ToggleGroup<T extends string>({
  value,
  onValueChange,
  items,
  className,
}: {
  value: T
  onValueChange: (value: T) => void
  items: { value: T; label: React.ReactNode; hint?: string }[]
  className?: string
}) {
  return (
    <ToggleGroupPrimitive.Root
      type="single"
      value={value}
      onValueChange={(next) => next && onValueChange(next as T)}
      className={cn('inline-flex rounded-md border border-input p-0.5', className)}
    >
      {items.map((item) => (
        <ToggleGroupPrimitive.Item
          key={item.value}
          value={item.value}
          title={item.hint}
          className="inline-flex h-7 items-center gap-1.5 rounded-[5px] px-2.5 text-xs font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=on]:bg-secondary data-[state=on]:text-foreground [&_svg]:size-3.5"
        >
          {item.label}
        </ToggleGroupPrimitive.Item>
      ))}
    </ToggleGroupPrimitive.Root>
  )
}

/** A titled part of the side panel that folds away. */
/** The heading of a part of a tool's panel, as Adjust draws it (handoff 29): sentence case,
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
    <div className="flex h-[22px] items-center gap-1.5 text-[13px] font-semibold">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={controls}
        onClick={onToggle}
        className={cn('flex min-w-0 items-center gap-1.5 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60', muted && 'text-muted-foreground')}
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
  defaultOpen?: boolean
  children: React.ReactNode
  aside?: React.ReactNode
}) {
  const [open, setOpen] = React.useState(defaultOpen)
  const id = React.useId()
  return (
    <section className="flex flex-col gap-2 border-t px-3 pb-2.5 pt-2 first:border-t-0">
      <SectionHead title={title} open={open} onToggle={() => setOpen(!open)} aside={aside} controls={id} />
      {open && (
        <div id={id} className="space-y-3 pb-1">
          {children}
        </div>
      )}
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
  disabled?: boolean
}) {
  return (
    <Field label={label} hint={hint} value={format ? format(value) : value}>
      <Slider
        value={[value]}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onValueChange={(values) => onChange(values[0])}
        onValueCommit={(values) => onCommit?.(values[0])}
      />
    </Field>
  )
}

/** A switch with its label beside it. */
export function SwitchField({
  label,
  hint,
  checked,
  onChange,
  disabled,
}: {
  label: string
  hint?: string
  checked: boolean
  onChange: (value: boolean) => void
  disabled?: boolean
}) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 text-xs" title={hint}>
      <span className="text-muted-foreground">{label}</span>
      <Switch checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </label>
  )
}
