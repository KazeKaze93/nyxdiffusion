import { useEffect, useMemo, useState } from 'react'
import { Check, Copy, EyeOff, Images, MoreHorizontal, Pin, PinOff, RefreshCw, RotateCcw, SlidersHorizontal, Workflow } from 'lucide-react'
import { DropdownMenu } from 'radix-ui'

import { api } from '@/api'
import { t } from '@/lib/i18n'
import { copyText, parametersOf } from '@/lib/parameters'
import { openFinishPanel, runOf, usePipelines } from '@/lib/pipelines'
import { cn } from '@/lib/utils'
import { fromPicked, useStore } from '@/store'
import type { RefWay, Sheet } from '@/types'

const ROW =
  'flex h-8 cursor-default select-none items-center gap-2.5 rounded-md px-2 text-sm outline-none data-[disabled]:text-disabled-foreground data-[highlighted]:bg-accent [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground'

/** What can be done with a whole batch, at the end of its line. */
export function BatchMenu({ sheet, name }: { sheet: Sheet; name: string }) {
  const plot = !!sheet.pictures[0]?.params.matrix
  // Of several models: there is no one request to make again.
  const compared = !!sheet.pictures[0]?.params.compare
  const asked = useStore((state) => !!state.matrixAsked[sheet.id]?.sent)
  const pinned = useStore((state) => state.pinned === sheet.id)
  const { batchFromPicked, hideSheet, mark, pinSheet, repeatMatrix, repeatSheet, takeSheet } = useStore.getState()
  const cards = useStore((state) => state.refCards)
  const run = usePipelines((state) => runOf(state.told, sheet.id))
  const model = String(sheet.pictures[0]?.params.model ?? '')
  const anima = useStore((state) => state.options?.modelDefaults?.[model]?.family === 'anima')
  // What the batch's own model can follow, asked as the menu opens: the form may stand on another.
  const [open, setOpen] = useState(false)
  const [ways, setWays] = useState<RefWay[] | null>(null)
  useEffect(() => {
    if (!open) return
    let live = true
    api.references(model).then(
      (answer) => {
        if (!live) return
        useStore.setState({ refCards: answer.cards })
        setWays(answer.ways)
      },
      () => live && setWays([]),
    )
    return () => {
      live = false
    }
  }, [open, model])
  // Made by a generation, not taken in from a file: it can be made again.
  const made = useMemo(() => sheet.pictures.length > 0 && sheet.pictures[0].params.imported === undefined && !sheet.pictures[0].params.page, [sheet])
  if (!sheet.pictures.length) return null
  // Comic pages are finished already.
  const pagesOnly = sheet.pictures.every((picture) => picture.kind !== 'draft' || !!picture.params.page)
  const unpicked = sheet.pictures.filter((picture) => !picture.picked && !picture.rejected)
  const picked = sheet.pictures.filter((picture) => picture.picked).length
  const lean = ways ? fromPicked(sheet, ways, cards, anima) : { most: 0, why: '' }
  const taken = Math.min(picked, lean.most)
  return (
    <DropdownMenu.Root open={open} onOpenChange={setOpen}>
      <DropdownMenu.Trigger
        aria-label={t('Batch: {0}', name)}
        title={t('What can be done with this batch')}
        className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring data-[state=open]:bg-accent"
      >
        <MoreHorizontal className="size-4" aria-hidden />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} collisionPadding={8} onKeyDown={(event) => event.stopPropagation()} className="z-50 min-w-64 rounded-panel border bg-popover p-1 shadow-elevation-3 outline-none">
          <DropdownMenu.Item className={ROW} disabled={!made || compared || (plot && !asked)} onSelect={() => void (plot ? repeatMatrix(sheet.id) : repeatSheet(sheet.id))}>
            <RefreshCw aria-hidden />
            {t('Generate again with new seeds')}
          </DropdownMenu.Item>
          <DropdownMenu.Item className={ROW} disabled={pagesOnly} onSelect={() => openFinishPanel(sheet.id, !run || run.state === 'ended')}>
            <Workflow aria-hidden />
            {t('Finish the picked…')}
          </DropdownMenu.Item>
          {run?.state === 'ended' && run.items.some((item) => item.state === 'ready') && (
            <DropdownMenu.Item className={ROW} onSelect={() => usePipelines.setState({ window: { kind: 'again', sheet: sheet.id } })}>
              <RotateCcw aria-hidden />
              {t('Again on these files…')}
            </DropdownMenu.Item>
          )}
          <DropdownMenu.Item className={cn(ROW, 'h-auto min-h-8 items-start py-1.5')} disabled={!made || compared || !taken} onSelect={() => void batchFromPicked(sheet.id, lean.most)}>
            <Images aria-hidden className="mt-0.5" />
            <span className="flex max-w-64 flex-col">
              {t('New batch from the picked')}
              <span className="text-2xs leading-snug text-muted-foreground">
                {lean.why || (picked > taken && taken ? t('Leans to the last {0} of the {1} picked, each picture to one of them. Takes longer than a usual batch.', taken, picked) : t('Same settings, new seeds, each picture leaning to one of the picked. Takes longer than a usual batch.'))}
              </span>
            </span>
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
          <DropdownMenu.Item className={ROW} onSelect={() => void copyText(parametersOf(sheet.pictures[0]), t('All metadata copied.'))}>
            <Copy aria-hidden />
            {t('Copy all metadata')}
          </DropdownMenu.Item>
          <DropdownMenu.Separator className="mx-1 my-1 h-px bg-border" />
          <DropdownMenu.Item className={ROW} onSelect={() => void pinSheet(pinned ? '' : sheet.id)}>
            {pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}
            {pinned ? t('Unpin') : t('Pin beside the new ones')}
          </DropdownMenu.Item>
          <DropdownMenu.Item className={ROW} onSelect={() => hideSheet(sheet.id)}>
            <EyeOff aria-hidden />
            {t('Take off this screen')}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
