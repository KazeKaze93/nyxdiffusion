import { useEffect, useRef, type ReactNode } from 'react'
import { SectionHead, Select as PageSelect, SliderField } from '@/components/ui/controls'
import { word } from '../words'
import { t } from '@/lib/i18n'

export function Label({ children }: { children: ReactNode }) {
  return <span className="text-xs text-cl-muted">{children}</span>
}

/** An icon drawn with lines on a 16 by 16 grid, in the color of the text around it. */
export function Icon({ children, size = 16 }: { children: ReactNode; size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  )
}

/** A part of the panel that folds away under its title. Folded, it says in a line what it holds. */
export function Section({
  id,
  title,
  summary,
  open,
  onToggle,
  actions,
  children,
}: {
  id: string
  title: string
  /** Shown beside the title while the section is folded. */
  summary?: string
  open: boolean
  onToggle: (open: boolean) => void
  /** Buttons at the right of the title, while the section is open. */
  actions?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="flex flex-col gap-2 border-t border-cl-border pb-0.5 pt-2 first:border-t-0 first:pt-0">
      {/* The heading of every tool's panel: Adjust's. */}
      <SectionHead
        title={title}
        open={open}
        onToggle={() => onToggle(!open)}
        controls={`${id}-body`}
        aside={
          open ? (
            actions && <span className="flex shrink-0 items-center gap-1">{actions}</span>
          ) : (
            summary && <span className="min-w-0 truncate text-2xs text-cl-muted">{summary}</span>
          )
        }
      />
      {open && (
        <div id={`${id}-body`} className="flex flex-col gap-2">
          {children}
        </div>
      )}
    </section>
  )
}

type ButtonVariant = 'plain' | 'quiet' | 'primary'

export function Button({
  children,
  onClick,
  active,
  title,
  disabled,
  variant = 'plain',
  onHold,
}: {
  children: ReactNode
  onClick?: () => void
  active?: boolean
  title?: string
  disabled?: boolean
  variant?: ButtonVariant
  /** For a button that acts while it is held down: told true on press and false on release. */
  onHold?: (held: boolean) => void
}) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      onPointerDown={onHold && (() => onHold(true))}
      onPointerUp={onHold && (() => onHold(false))}
      onPointerLeave={onHold && (() => onHold(false))}
      onPointerCancel={onHold && (() => onHold(false))}
      className={`inline-flex h-7 items-center gap-1.5 rounded px-2 text-xs disabled:text-disabled-foreground ${buttonLook(variant, active)}`}
    >
      {children}
    </button>
  )
}

/** How a button is painted: with a frame, quiet until pointed at, or as the one to press; an active one stands out. */
function buttonLook(variant: ButtonVariant, active?: boolean) {
  if (variant === 'primary') return 'border border-cl-main bg-cl-main font-semibold text-cl-on-main hover:bg-cl-main/85'
  // A quiet button keeps an unseen frame, so that turning active does not move its neighbours.
  if (variant === 'quiet' && !active) return 'border border-transparent text-cl-muted hover:text-cl-text'
  return `border border-cl-border ${active ? 'bg-cl-accent/20 text-cl-accent-text' : 'bg-cl-raised hover:border-cl-muted'}`
}

/** A square button that shows only an icon; `label` is what it is called and its tooltip. */
export function IconButton({
  label,
  onClick,
  disabled,
  active,
  small,
  children,
}: {
  label: string
  onClick?: () => void
  disabled?: boolean
  active?: boolean
  /** For a row of a list. */
  small?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex ${small ? 'h-6 w-6' : 'h-7 w-7'} shrink-0 items-center justify-center rounded disabled:text-disabled-foreground ${buttonLook('quiet', active)}`}
    >
      {children}
    </button>
  )
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  compact,
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
  /** Low enough to stand in a one-line row. */
  compact?: boolean
}) {
  return (
    <div className={`flex overflow-hidden rounded border border-cl-border ${compact ? 'h-[22px] text-2xs' : 'text-xs'}`} role="tablist">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          aria-selected={option.value === value}
          onClick={() => onChange(option.value)}
          className={`flex-1 ${compact ? 'px-1.5' : 'px-2 py-1'} ${
            option.value === value ? 'bg-cl-accent/20 text-cl-accent-text' : 'text-cl-muted hover:text-cl-text'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

export function Toggle({
  checked,
  onChange,
  label,
  id,
}: {
  checked: boolean
  onChange: (value: boolean) => void
  label: string
  id?: string
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-xs text-cl-text">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="h-3.5 w-3.5 accent-[rgb(var(--cl-accent))]"
      />
      {label}
    </label>
  )
}

/** A list to choose from, worded by the page (words.ts); it can draw each entry in its own font. */
export function Select({
  label,
  value,
  options,
  onChange,
  fontOf,
  nameOf = word,
  ariaLabel,
  detail,
}: {
  /** Shown above the list. Without it nothing is shown, and `ariaLabel` names the list instead. */
  label?: string
  ariaLabel?: string
  value: string
  options: string[]
  onChange: (value: string) => void
  fontOf?: (option: string) => string | undefined
  /** What an entry is called; a font is called by its own name. */
  nameOf?: (option: string) => string
  /** Lines under an option in the open list: what it means (NyxDiffusion's descriptions). */
  detail?: (option: string) => ReactNode
}) {
  return (
    <div className="min-w-0 space-y-1">
      {label !== undefined && <Label>{label}</Label>}
      <PageSelect
        small
        label={label ?? ariaLabel}
        value={value}
        options={options.includes(value) ? options : [value, ...options]}
        onValueChange={onChange}
        detail={detail}
        renderOption={(option) => (fontOf ? <span style={{ fontFamily: fontOf(option) }}>{nameOf(option)}</span> : nameOf(option))}
      />
    </div>
  )
}

/** What a slider counts in, and how that is said. */
export type Unit = 'percent' | 'height' | 'degrees' | 'pixels'
const UNITS: Record<Unit, (value: number) => string> = {
  percent: (value) => `${value}%`,
  height: (value) => t('{0}% of height', value),
  degrees: (value) => `${value}°`,
  pixels: (value) => t('{0} px', value),
}

/** A setting's name and value in one line, its slider under them. The value is reported while
 * dragging; `onCommit` fires when it is let go. */
export function Slider({
  label,
  hint,
  value,
  min,
  max,
  step,
  unit,
  usual,
  onChange,
  onCommit,
}: {
  label: string
  hint?: string
  value: number
  min: number
  max: number
  step: number
  unit?: Unit
  /** The value it starts with: a double-click on the name sets it again. */
  usual?: number
  onChange: (value: number) => void
  /** With the value it was let go on: one typed, or set again by a double click, is not in a draft yet. */
  onCommit: (value: number) => void
}) {
  return (
    <SliderField label={label} hint={hint} value={value} min={min} max={max} step={step} usual={usual} format={unit && UNITS[unit]} onChange={onChange} onCommit={onCommit} />
  )
}

/** The colour a system picker was closed on. React's onChange hears every move inside the picker;
 * the browser's own "change" comes once, when it is closed: that is the moment to draw. */
export function usePickedColour(onPicked: (value: string) => void) {
  const input = useRef<HTMLInputElement>(null)
  const picked = useRef(onPicked)
  picked.current = onPicked
  useEffect(() => {
    const element = input.current
    if (!element) return
    const done = () => picked.current(element.value)
    element.addEventListener('change', done)
    return () => element.removeEventListener('change', done)
  })
  return input
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i

/** A color that is either left to the script ("auto") or picked: a swatch that opens the system's
 * picker, the switch between the two, and the picked color written out. */
export function ColorField({
  label,
  hint,
  value,
  onDraft,
  onCommit,
}: {
  label: string
  hint?: string
  /** 'auto' or '#rrggbb'. */
  value: string
  /** The color under the pointer while the picker is open: to show, not to draw with yet. */
  onDraft: (value: string) => void
  /** The color the picker was closed on, or 'auto'. */
  onCommit: (value: string) => void
}) {
  const input = usePickedColour(onCommit)
  const picked = HEX_COLOR.test(value)
  // What the picker opens on while the color is left to the script: the color picked last.
  const last = useRef('#ffffff')
  if (picked) last.current = value.toLowerCase()
  return (
    <div className="grid min-h-[22px] min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
      <span className="truncate text-xs text-cl-text" title={hint ?? label}>
        {label}
      </span>
      <span className="flex items-center gap-1.5">
        {picked && <span className="text-2xs text-cl-muted">{value.toLowerCase()}</span>}
        <span className="relative h-[22px] w-[22px] shrink-0">
          <input
            ref={input}
            type="color"
            value={picked ? value.toLowerCase() : last.current}
            aria-label={t('{0}: pick a colour', label)}
            onChange={(event) => onDraft(event.target.value)}
            className="cl-swatch h-[22px] w-[22px] cursor-pointer rounded border border-cl-border bg-transparent p-0"
          />
          {!picked && <span className="cl-checker pointer-events-none absolute inset-px rounded-sm" aria-hidden="true" />}
        </span>
        <span className="min-w-[88px]">
          <Segmented
            compact
            value={picked ? 'pick' : 'auto'}
            options={[
              { value: 'auto', label: t('Auto') },
              { value: 'pick', label: t('Own') },
            ]}
            onChange={(next) => {
              if (next === 'auto') {
                onCommit('auto')
                return
              }
              // From "auto" the color the picker opens on is taken at once: a browser says
              // nothing when the picker is closed on the color it opened with.
              if (!picked) onCommit(last.current)
              input.current?.click()
            }}
          />
        </span>
      </span>
    </div>
  )
}
