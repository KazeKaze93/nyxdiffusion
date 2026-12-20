import { cn } from '@/lib/utils'

/** A key, as hints and menus write it: small, mono, on the sunken surface with an edge below.
 * Never inside a button's own label; on a picture, `glass` makes it readable over any colour. */
export function Kbd({ children, glass = false, className }: { children: React.ReactNode; glass?: boolean; className?: string }) {
  return (
    <kbd
      className={cn(
        'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[4px] border border-b-2 px-1 font-mono text-2xs leading-none',
        glass ? 'border-on-overlay/40 text-on-overlay' : 'border-border bg-sunken text-muted-foreground',
        className,
      )}
    >
      {children}
    </kbd>
  )
}
