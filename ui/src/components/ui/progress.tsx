import { cn } from '@/lib/utils'

/** How much is done, 0 to 1. Null: nothing can be counted yet, and the line only moves. */
export function Progress({ label, share, className }: { label: string; share: number | null; className?: string }) {
  const done = share === null ? null : Math.round(share * 100)
  return (
    <span role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={done ?? undefined} className={cn('block h-1 overflow-hidden rounded-full bg-input', className)}>
      {done === null ? <span className="nx-moving block h-full w-1/3 bg-progress" /> : <span className="nx-fill block h-full bg-progress" style={{ transform: `scaleX(${done / 100})` }} />}
    </span>
  )
}
