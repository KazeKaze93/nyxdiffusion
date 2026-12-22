import type { ComponentProps } from 'react'

import { keptWidth, PullEdge } from '@/components/PullEdge'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

export const PANEL = { least: 288, usual: 328, most: 560 }
const kept = keptWidth('nyxdiffusion.toolPanel', PANEL)

/** The settings at the right of a tool of Fix: one width in every tool, pulled wider or narrower
 * by its left edge (the arrow keys too; a double-click sets the usual width) and kept. */
export function ToolPanel({ className, children, ...props }: ComponentProps<'aside'>) {
  const width = kept.useWidth((state) => state.width)
  return (
    <div data-tool-panel className="relative flex min-h-0 max-w-[50%] shrink-0" style={{ width }}>
      <PullEdge side="left" label={t('Width of the settings')} width={width} kept={kept} />
      <aside className={cn('scroll-thin flex w-full min-w-0 flex-col border-l bg-card', className)} {...props}>
        {children}
      </aside>
    </div>
  )
}
