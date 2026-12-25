import { useId, useState, type ReactNode } from 'react'
import { ChevronRight, Plus } from 'lucide-react'

import { cn } from '@/lib/utils'

/* What the blocks of the request panel are made of: a heading in one line with its count, a `+`
 * that adds to the block, and a block folded to one line whose state is remembered. */

const RING = 'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

/** The heading of a block: its name, how many are in it, and what can be done, at the right. */
export function BlockHead({ label, count, title, children }: { label: string; count?: ReactNode; title?: string; children?: ReactNode }) {
  return (
    <div className="flex min-h-[26px] items-center gap-2 text-sm" title={title}>
      <span className="font-medium">
        {label}
        {count !== undefined && <span className="ml-1.5 tabular-nums text-muted-foreground">{count}</span>}
      </span>
      {children && <span className="ml-auto flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">{children}</span>}
    </div>
  )
}

/** The `+` of a block: `label` is its name for the pointer and for a reader. */
export function AddButton({ label, disabled, onClick }: { label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={cn('flex size-[26px] shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:text-disabled-foreground', RING)}
    >
      <Plus className="size-4" aria-hidden />
    </button>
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
