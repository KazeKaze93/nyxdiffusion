import { useState, type ReactNode } from 'react'
import { Contrast, ScanSearch } from 'lucide-react'
import { Popover, ToggleGroup } from 'radix-ui'

import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'

const PLACE =
  'flex size-8 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:cursor-not-allowed disabled:bg-transparent disabled:text-disabled-foreground [&_svg]:size-4'

/** What makes the mask, in a column at the left of the picture: the brushes, the mask turned
 * inside out, and what the detectors find. What a brush is set to stands in the panel. */
export function MaskPalette<Hand extends string, Find extends string>({ hand, onHand, hands, canInvert, onInvert, finds, canFind, onFind }: {
  hand: Hand
  onHand: (hand: Hand) => void
  hands: { value: Hand; label: string; hint: string; icon: ReactNode }[]
  canInvert: boolean
  onInvert: () => void
  /** Empty: no detector is here, and the button is not there. */
  finds: { value: Find; label: string; hint: string }[]
  canFind: boolean
  onFind: (find: Find) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <div className="shrink-0 bg-canvas py-3 pl-3">
      <div role="toolbar" aria-label={t('Mask')} aria-orientation="vertical" className="flex flex-col gap-1 rounded-lg border bg-card p-1">
        <ToggleGroup.Root type="single" orientation="vertical" aria-label={t('Tool')} value={hand} onValueChange={(next) => next && onHand(next as Hand)} className="flex flex-col gap-1">
          {hands.map((one) => (
            <ToggleGroup.Item key={one.value} value={one.value} aria-label={one.label} title={`${one.label}\n${one.hint}`} className={cn(PLACE, 'data-[state=on]:bg-selected data-[state=on]:text-selected-foreground')}>
              {one.icon}
            </ToggleGroup.Item>
          ))}
        </ToggleGroup.Root>
        <span aria-hidden className="mx-1 h-px bg-divider" />
        <button type="button" aria-label={t('Invert')} title={`${t('Invert')}\n${t('Redraw everything but what is marked')}`} disabled={!canInvert} onClick={onInvert} className={PLACE}>
          <Contrast aria-hidden />
        </button>
        {finds.length > 0 && (
          <Popover.Root open={open} onOpenChange={setOpen}>
            <Popover.Trigger aria-label={t('Auto-find')} title={t('Auto-find')} disabled={!canFind} className={cn(PLACE, 'data-[state=open]:bg-accent')}>
              <ScanSearch aria-hidden />
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content side="right" align="start" sideOffset={8} collisionPadding={8} className="z-50 flex min-w-40 flex-col rounded-lg border bg-card p-1 shadow-lg outline-none">
                <div role="menu" aria-label={t('Auto-find')} className="flex flex-col">
                  {finds.map((one) => (
                    <button
                      key={one.value}
                      type="button"
                      role="menuitem"
                      title={one.hint}
                      className="flex h-8 items-center rounded px-2 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent"
                      onClick={() => {
                        setOpen(false)
                        onFind(one.value)
                      }}
                    >
                      {one.label}
                    </button>
                  ))}
                </div>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        )}
      </div>
    </div>
  )
}
