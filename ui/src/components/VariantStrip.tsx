import { useStore } from '@/store'
import { api } from '@/api'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import type { Job } from '@/types'

/** Also for the small pictures of a tool's own lists. */
export const THUMB = 'relative h-20 w-[62px] shrink-0 overflow-hidden rounded-[5px] outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
export const LABEL = 'absolute left-1 top-1 rounded bg-[hsl(var(--canvas)/0.85)] px-1 text-xs tabular-nums'

/** The variants a tool made, under its canvas: the picture itself first, then each variant, then
 * a dashed place for every one still to come. It stands from the press of the run button on, so
 * the canvas changes its size only once. */
export function VariantStrip({ source, job, asked, shown, onShow, hint }: {
  source: string
  job: Job | undefined
  /** How many were asked for; 0 before the first run: no strip. */
  asked: number
  shown: string | null
  onShow: (id: string | null) => void
  /** What the first place of the strip is. */
  hint?: string
}) {
  const running = job?.state === 'waiting' || job?.state === 'running'
  const variants = job?.pictures ?? []
  const coming = running ? Math.max(0, (job?.total ?? asked) - variants.length) : 0
  const fixing = useStore((state) => state.fixing)
  if (asked <= 0 || !fixing) return null
  return (
    <div role="group" aria-label={t('Variants made')} className="flex h-[100px] shrink-0 items-center gap-2 overflow-x-auto border-t bg-background px-3">
      <button type="button" aria-pressed={shown === null} onClick={() => onShow(null)} className={cn(THUMB, shown === null && 'ring-2 ring-foreground')} title={hint ?? t('The picture as it is')}>
        <img src={api.imageUrl(source, 'thumb')} alt="" className="h-full w-full object-cover" />
        <span className={LABEL}>{t('Picture')}</span>
      </button>
      {variants.map((id, index) => (
        <button
          key={id}
          type="button"
          aria-label={t('Variant {0}', index + 1)}
          aria-pressed={shown === id}
          onClick={() => onShow(id)}
          className={cn(THUMB, shown === id && 'ring-2 ring-foreground')}
        >
          <img src={api.imageUrl(id, 'thumb')} alt="" className="h-full w-full object-cover" />
          <span className={LABEL}>{index + 1}</span>
        </button>
      ))}
      {Array.from({ length: coming }, (_, place) => (
        <div
          key={`coming-${place}`}
          className="flex h-20 w-[62px] shrink-0 items-center justify-center rounded-[5px] border border-dashed border-input text-xs tabular-nums text-muted-foreground"
        >
          {variants.length + place + 1}
        </div>
      ))}
    </div>
  )
}
