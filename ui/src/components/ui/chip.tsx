import * as React from 'react'
import { ChevronDown, GripVertical, X } from 'lucide-react'

import { FOCUS } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/** A small thing in a line of its kind: a style of the prompt (with a grip and a ×), or a filter
 * (`menu`, and `on` when in use: blue, as everything the user has picked). */
export function Chip({
  label,
  dot,
  on,
  menu,
  grip,
  onRemove,
  disabled,
  className,
  title,
  ...props
}: Omit<React.ComponentProps<'button'>, 'children'> & {
  label: string
  /** The colour of its category, any CSS colour. */
  dot?: string
  on?: boolean
  menu?: boolean
  grip?: boolean
  onRemove?: () => void
}) {
  return (
    <span className={cn('inline-flex h-7 min-w-0 max-w-full items-stretch', className)}>
      <button
        type="button"
        data-slot="chip"
        disabled={disabled}
        title={title ?? label}
        className={cn(
          'flex min-w-0 items-center gap-1.5 rounded-md border px-2 text-xs transition-colors select-none disabled:cursor-not-allowed disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground',
          on ? 'border-chosen bg-chosen-soft text-foreground' : 'border-input bg-raised hover:border-foreground/40 hover:bg-accent active:bg-selected',
          grip && 'pl-1',
          onRemove && 'rounded-r-none',
          FOCUS,
          'focus-visible:z-10',
        )}
        {...props}
      >
        {grip && <GripVertical aria-hidden className="size-3.5 shrink-0 cursor-grab text-muted-foreground" />}
        {dot && <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: disabled ? 'currentColor' : dot }} />}
        <span className="truncate">{label}</span>
        {menu && <ChevronDown aria-hidden className="size-3.5 shrink-0" />}
      </button>
      {onRemove && (
        <button
          type="button"
          disabled={disabled}
          aria-label={t('Remove: {0}', label)}
          title={t('Remove: {0}', label)}
          onClick={onRemove}
          className={cn(
            '-ml-px flex w-6 shrink-0 items-center justify-center rounded-r-md border text-muted-foreground transition-colors disabled:cursor-not-allowed disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground',
            on ? 'border-chosen bg-chosen-soft hover:text-foreground' : 'border-input bg-raised hover:bg-accent hover:text-foreground active:bg-selected',
            FOCUS,
            'focus-visible:z-10',
          )}
        >
          <X aria-hidden className="size-3.5" />
        </button>
      )}
    </span>
  )
}
