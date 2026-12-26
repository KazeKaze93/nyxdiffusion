import type { ReactNode } from 'react'
import { ChevronRight, ChevronsDownUp, ChevronsUpDown } from 'lucide-react'

import { ICON_GHOST } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/** The name of a group, pressed to fold and open it. */
export function FoldButton({ open, onToggle, children, className }: { open: boolean; onToggle: () => void; children: ReactNode; className?: string }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className={cn('-ml-1 flex min-h-7 min-w-0 items-center gap-1.5 rounded px-1 text-left outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring', className)}
    >
      <ChevronRight className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} aria-hidden />
      {children}
    </button>
  )
}

/** Folds every group of a list, or opens them all when they are folded. */
export function FoldAll({ folded, onToggle }: { folded: boolean; onToggle: () => void }) {
  const words = folded ? t('Unfold all') : t('Fold all')
  return (
    <button type="button" aria-label={words} title={words} onClick={onToggle} className={cn(ICON_GHOST, 'size-8 shrink-0')}>
      {folded ? <ChevronsUpDown className="size-4" aria-hidden /> : <ChevronsDownUp className="size-4" aria-hidden />}
    </button>
  )
}
