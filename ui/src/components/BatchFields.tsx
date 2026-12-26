import { NumberStepper } from '@/components/ui/number'
import { batches, countOf, sizeOf } from '@/lib/batches'
import { t } from '@/lib/i18n'
import { batchBlock, useStore } from '@/store'

const MOST_PICTURES = 64
const MOST_AT_ONCE = 8

/** Both fields, by one rule wherever they stand: beside the button and among the settings. */
export function BatchStepper({ of, id, className }: { of: 'count' | 'batch'; id?: string; className?: string }) {
  const request = useStore((state) => state.request)
  const options = useStore((state) => state.options)
  const setRequest = useStore((state) => state.setRequest)
  if (!request || !options) return null
  const most = options.limits.count?.[1] ?? MOST_PICTURES
  const [count, size] = [countOf(request, options), sizeOf(request, options)]
  const can = !!options.batch?.can
  return of === 'count' ? (
    <NumberStepper id={id} whole label={t('Batch count')} title={t('How many times in a row the model goes')} min={1} max={Math.max(1, Math.floor(most / size))} value={count}
      onChange={(next) => setRequest(batches(next, size, most))} className={className} />
  ) : (
    <NumberStepper id={id} whole label={t('Batch size')} title={can ? t('How many pictures the model makes at once: quicker, and takes more video memory') : t('This engine makes one picture at a time.')} disabled={!can}
      min={1} max={Math.min(options.batch?.most ?? MOST_AT_ONCE, most)} value={size} onChange={(next) => setRequest(batches(count, next, most))} className={className} />
  )
}

/** Count and size side by side over the button, with what they come to, and why the size does not
 * work now when it does not. */
export function BatchRow() {
  const total = useStore((state) => state.request?.count ?? 1)
  const size = useStore((state) => (state.request ? sizeOf(state.request, state.options) : 1))
  const why = useStore(batchBlock)
  const label = 'flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground'
  return (
    <div data-batches className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className={label}>{t('Batch count')}<BatchStepper of="count" className="w-[62px] text-foreground" /></span>
        <span className={label}>{t('Batch size')}<BatchStepper of="batch" className="w-[54px] text-foreground" /></span>
        {size > 1 && <span className="text-xs tabular-nums text-muted-foreground">{t('{0} in all', total)}</span>}
      </div>
      {why && <p className="text-2xs leading-snug text-muted-foreground">{why}</p>}
    </div>
  )
}
