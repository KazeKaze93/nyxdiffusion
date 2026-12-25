import * as React from 'react'

import { FOCUS } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/** A row of a list that is pressed as a whole: a category, a block of the panel, a section of
 * Settings. `chosen` is where one is now (grey, as every chosen mode); `count` stands at the
 * right; `note` is a second line. Long words are cut with the whole text in the tip. */
export function Row({
  icon,
  label,
  note,
  count,
  chosen,
  dense,
  className,
  title,
  ...props
}: Omit<React.ComponentProps<'button'>, 'children'> & {
  icon?: React.ReactNode
  label: string
  note?: string
  count?: React.ReactNode
  chosen?: boolean
  dense?: boolean
}) {
  return (
    <button
      type="button"
      data-slot="row"
      aria-current={chosen || undefined}
      title={title ?? label}
      className={cn(
        'flex w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm transition-colors select-none hover:bg-accent/60 active:bg-selected disabled:cursor-not-allowed disabled:bg-transparent disabled:text-disabled-foreground [&_svg]:size-4 [&_svg]:shrink-0',
        dense ? 'min-h-7' : 'min-h-8',
        note && 'py-1.5',
        chosen && 'bg-selected font-medium text-selected-foreground hover:bg-selected disabled:bg-disabled',
        FOCUS,
        className,
      )}
      {...props}
    >
      {icon}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{label}</span>
        {note && <span className={cn('truncate text-xs', !props.disabled && 'text-muted-foreground')}>{note}</span>}
      </span>
      {count !== undefined && <span className={cn('shrink-0 text-xs tabular-nums', !props.disabled && 'text-muted-foreground')}>{count}</span>}
    </button>
  )
}
