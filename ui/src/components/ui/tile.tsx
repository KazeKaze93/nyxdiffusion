import * as React from 'react'
import { Check, Loader2 } from 'lucide-react'

import { FOCUS, FOCUS_OUT } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/** A tile of a grid: a picture, a style, a layout. Picked is blue with a tick, never by colour
 * alone; the frame lies over the edge, so that picking moves nothing. */
export function Tile({
  label,
  note,
  picked,
  busy,
  children,
  className,
  title,
  ...props
}: React.ComponentProps<'button'> & { label: string; note?: string; picked?: boolean; /** Its picture is being made or read: the place is kept, a ring stands in it. */ busy?: boolean }) {
  return (
    <button
      type="button"
      data-slot="tile"
      aria-pressed={!!picked}
      aria-busy={busy || undefined}
      title={title ?? label}
      className={cn(
        'group relative flex min-w-0 flex-col overflow-hidden rounded-panel border border-border bg-raised text-left shadow-elevation-1 transition-colors select-none hover:border-foreground/40 hover:bg-accent active:bg-selected disabled:cursor-not-allowed disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground disabled:shadow-none',
        picked ? FOCUS_OUT : FOCUS,
        className,
      )}
      {...props}
    >
      {busy && (
        <span className="grid w-full place-items-center bg-sunken">
          {/* The picture's own place, so that nothing moves when it comes. */}
          <span aria-hidden className="invisible col-start-1 row-start-1 w-full">{children}</span>
          <Loader2 aria-hidden className="col-start-1 row-start-1 size-5 animate-spin text-muted-foreground" />
        </span>
      )}
      {!busy && children && <span className="block w-full group-disabled:opacity-40">{children}</span>}
      <span className="flex w-full min-w-0 flex-col px-2.5 py-1.5">
        <span className="truncate text-xs font-medium">{label}</span>
        {note && <span className="truncate text-2xs text-muted-foreground group-disabled:text-disabled-foreground">{note}</span>}
      </span>
      {picked && (
        <>
          <span aria-hidden className="pointer-events-none absolute -inset-px rounded-panel border-2 border-chosen group-disabled:border-disabled-foreground" />
          <span aria-hidden className="absolute left-1.5 top-1.5 flex size-5 items-center justify-center rounded-full bg-chosen text-chosen-foreground group-disabled:bg-disabled-foreground group-disabled:text-disabled">
            <Check className="size-3.5" />
          </span>
        </>
      )}
    </button>
  )
}
