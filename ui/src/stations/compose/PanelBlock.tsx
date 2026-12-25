import { useId, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'

import { cn } from '@/lib/utils'

/* What the blocks of the request panel are made of: a heading in one line with its count, a line
 * pressed as a whole that opens where one adds to the block, and a block folded to one line whose state is remembered. */

const RING = 'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

/** The heading of a block: its name, how many are in it, and what can be done, at the right. */
export function BlockHead({ label, count, children }: { label: string; count?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex min-h-[26px] items-center gap-2 text-sm">
      <span className="font-medium">
        {label}
        {count !== undefined && <span className="ml-1.5 tabular-nums text-muted-foreground">{count}</span>}
      </span>
      {children && <span className="ml-auto flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">{children}</span>}
    </div>
  )
}

/** The heading of a block one adds to: the whole line is the button. `action` says what a press
 * does; `why`, for what reason it cannot now; `note` stands at the right; `children` are other
 * actions, beside the button. */
export function BlockOpen({ label, count, action, why, note, onClick, children }: { label: string; count?: ReactNode; action: string; why?: string; note?: ReactNode; onClick: () => void; children?: ReactNode }) {
  return (
    <div className="-mx-1 flex min-h-7 items-center gap-1">
      <button
        type="button"
        aria-label={action}
        aria-disabled={why ? true : undefined}
        title={why || action}
        onClick={why ? undefined : onClick}
        className={cn('flex min-h-7 min-w-0 flex-1 items-center gap-2 rounded px-1 text-left text-sm', why ? 'cursor-not-allowed' : 'hover:bg-accent active:bg-selected', RING)}
      >
        <span className="shrink-0 font-medium">
          {label}
          {count !== undefined && <span className="ml-1.5 font-normal tabular-nums text-muted-foreground">{count}</span>}
        </span>
        {note && <span className="min-w-0 truncate text-xs text-muted-foreground">{note}</span>}
        <ChevronRight className={cn('ml-auto size-4 shrink-0', why ? 'text-disabled-foreground' : 'text-muted-foreground')} aria-hidden />
      </button>
      {children}
    </div>
  )
}

/** Whether a block is unfolded, remembered in the browser under `key`. Folded until opened once. */
export function useFold(key: string): [boolean, () => void] {
  const [open, setOpen] = useState(() => {
    try {
      return window.localStorage.getItem(key) === '1'
    } catch {
      return false
    }
  })
  return [
    open,
    () => {
      try {
        window.localStorage.setItem(key, open ? '0' : '1')
      } catch {
        // Without storage the choice lasts until the page is loaded anew.
      }
      setOpen(!open)
    },
  ]
}

/** A block folded to one line: its name and, while folded, the start of what it holds. */
export function Fold({ keep, label, summary, children }: { keep: string; label: string; summary?: string; children: ReactNode }) {
  const [open, toggle] = useFold(keep)
  const id = useId()
  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={toggle}
        className={cn('-mx-1 flex min-h-[26px] items-center gap-1.5 rounded px-1 text-left text-sm hover:bg-accent', RING)}
      >
        <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} aria-hidden />
        <span className="shrink-0 font-medium">{label}</span>
        {!open && summary && <span className="ml-1 min-w-0 truncate text-xs text-muted-foreground" title={summary}>{summary}</span>}
      </button>
      {open && (
        <div id={id} className="flex flex-col gap-1.5">
          {children}
        </div>
      )}
    </div>
  )
}
