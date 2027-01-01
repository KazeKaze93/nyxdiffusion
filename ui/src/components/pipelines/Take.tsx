import { CircleAlert, Undo2, Workflow } from 'lucide-react'

import { Kbd } from '@/components/ui/kbd'
import { t } from '@/lib/i18n'
import { canTake, itemOf, runOf, runDo, takeAndFinish, takesBy, usePipelines } from '@/lib/pipelines'
import { cn } from '@/lib/utils'
import type { Picture } from '@/types'

/** What `Take and finish` says it will do: by which pipeline. */
export const useTakeLabel = () =>
  usePipelines((state) => {
    const by = takesBy(state)
    return by?.name ? t('Take and finish: {0}', by.name) : t('Take and finish')
  })

/** The button of a draft among its quick actions. */
export function TakeButton({ picture, sheet, className }: { picture: Picture; sheet: string; className: string }) {
  const can = usePipelines((state) => canTake(picture, runOf(state.told, sheet)))
  const label = useTakeLabel()
  if (!can) return null
  return (
    <button type="button" data-take aria-label={label} title={`${label} (T)`} onClick={() => void takeAndFinish(picture, sheet)} className={className}>
      <Workflow className="size-3.5" aria-hidden />
      <Kbd glass>T</Kbd>
    </button>
  )
}

/** On a tile, how its picture stands in the run of its batch: when it starts and the way back, or that it was not made. */
export function RunMark({ picture, sheet }: { picture: Picture; sheet: string }) {
  const run = usePipelines((state) => runOf(state.told, sheet))
  const item = itemOf(run, picture.id)
  if (!run || !item) return null
  const bar = 'absolute inset-x-2 bottom-2 flex items-center gap-1.5 rounded-md bg-overlay/80 px-2 py-1 text-xs text-on-overlay'
  if (item.state === 'failed')
    return (
      <span data-run-mark="failed" title={item.why} className={cn(bar, 'pointer-events-none group-focus-within:hidden group-hover:hidden')}>
        <CircleAlert className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate">{t('Not made')}</span>
      </span>
    )
  if (item.state !== 'waits') return null
  return (
    <span data-run-mark="waits" className={cn(bar, 'flex-wrap justify-between pr-1')}>
      <span className="tabular-nums">{item.hold > 0 ? t('In {0} s', Math.ceil(item.hold)) : t('Waits')}</span>
      <button
        type="button"
        data-back
        title={t('Out of the queue, as it was before (T)')}
        onClick={() => void runDo('back', run.id, [item.id])}
        className="flex h-6 items-center gap-1 rounded px-1.5 font-medium outline-none hover:bg-on-overlay/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
      >
        <Undo2 className="size-3.5" aria-hidden />
        {t('Take back')}
      </button>
    </span>
  )
}
