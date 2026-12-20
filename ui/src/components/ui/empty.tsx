import type { LucideIcon } from 'lucide-react'
import type * as React from 'react'

import { cn } from '@/lib/utils'

/** The one empty state of the page: centred in the work area, an icon, a heading, one sentence
 * and at most one action. Never a blank panel. */
export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
  className,
}: {
  icon: LucideIcon
  title: string
  children?: React.ReactNode
  action?: React.ReactNode
  className?: string
}) {
  return (
    <div role="status" className={cn('flex flex-1 items-center justify-center p-8', className)}>
      <div className="flex max-w-[420px] flex-col items-center gap-2 text-center">
        <Icon className="size-8 text-faint" strokeWidth={1.5} aria-hidden />
        <h2 className="text-lg font-semibold text-foreground">{title}</h2>
        {children && <p className="text-sm text-muted-foreground">{children}</p>}
        {action && <div className="mt-2">{action}</div>}
      </div>
    </div>
  )
}
