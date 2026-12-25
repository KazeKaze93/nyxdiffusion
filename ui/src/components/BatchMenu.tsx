import { useMemo } from 'react'
import { Check, Copy, EyeOff, MoreHorizontal, RefreshCw, SlidersHorizontal } from 'lucide-react'
import { DropdownMenu } from 'radix-ui'

import { t } from '@/lib/i18n'
import { copyText, parametersOf } from '@/lib/parameters'
import { useStore } from '@/store'
import type { Sheet } from '@/types'

const ROW =
  'flex h-8 cursor-default select-none items-center gap-2.5 rounded-md px-2 text-sm outline-none data-[disabled]:text-disabled-foreground data-[highlighted]:bg-accent [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground'

/** What can be done with a whole batch, at the end of its line. */
export function BatchMenu({ sheet, name }: { sheet: Sheet; name: string }) {
  const plot = !!sheet.pictures[0]?.params.matrix
  const asked = useStore((state) => !!state.matrixAsked[sheet.id]?.sent)
  const { hideSheet, mark, repeatMatrix, repeatSheet, takeSheet } = useStore.getState()
  // Made by a generation, not taken in from a file: it can be made again.
  const made = useMemo(() => sheet.pictures.length > 0 && sheet.pictures[0].params.imported === undefined && !sheet.pictures[0].params.page, [sheet])
  if (!sheet.pictures.length) return null
  const unpicked = sheet.pictures.filter((picture) => !picture.picked && !picture.rejected)
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label={t('Batch: {0}', name)}
        title={t('What can be done with this batch')}
        className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring data-[state=open]:bg-accent"
      >
        <MoreHorizontal className="size-4" aria-hidden />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} collisionPadding={8} onKeyDown={(event) => event.stopPropagation()} className="z-50 min-w-64 rounded-panel border bg-popover p-1 shadow-elevation-3 outline-none">
          <DropdownMenu.Item className={ROW} disabled={!made || (plot && !asked)} onSelect={() => void (plot ? repeatMatrix(sheet.id) : repeatSheet(sheet.id))}>
            <RefreshCw aria-hidden />
            {t('Generate again with new seeds')}
          </DropdownMenu.Item>
          <DropdownMenu.Item className={ROW} disabled={!made} onSelect={() => void takeSheet(sheet.id)}>
            <SlidersHorizontal aria-hidden />
            {t('Use its prompt and settings')}
          </DropdownMenu.Item>
          <DropdownMenu.Separator className="mx-1 my-1 h-px bg-border" />
          <DropdownMenu.Item className={ROW} disabled={!unpicked.length} onSelect={() => unpicked.forEach((picture) => void mark(picture.id, { picked: true }))}>
            <Check aria-hidden />
            {t('Pick all pictures')}
          </DropdownMenu.Item>
          <DropdownMenu.Item className={ROW} onSelect={() => void copyText(parametersOf(sheet.pictures[0]), t('All parameters copied. They can be pasted into A1111, Forge or reForge.'))}>
            <Copy aria-hidden />
            {t('Copy all parameters')}
          </DropdownMenu.Item>
          <DropdownMenu.Separator className="mx-1 my-1 h-px bg-border" />
          <DropdownMenu.Item className={ROW} onSelect={() => hideSheet(sheet.id)}>
            <EyeOff aria-hidden />
            {t('Take off this screen')}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
