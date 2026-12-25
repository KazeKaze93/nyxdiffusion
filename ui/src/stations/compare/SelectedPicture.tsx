import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { axisNamed, headingOf, UNCHANGED } from '@/lib/axes'
import { t } from '@/lib/i18n'
import { modelName } from '@/lib/modelName'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Picture, Sheet } from '@/types'

/** The cell last pressed, at the right of the plots: the picture larger, what the axes gave it
 * first, then the rest it was made with, and its settings to be taken. */
export function SelectedPicture({ found }: { found: { sheet: Sheet; picture: Picture } | null }) {
  const { applyPlace, view } = useStore.getState()
  const params = found?.picture.params
  const matrix = params?.matrix
  const axes: [string, string][] = matrix
    ? ([[matrix.xname, matrix.xs[matrix.x]], [matrix.yname, matrix.ys[matrix.y]], [matrix.zname, matrix.zs?.[matrix.z ?? 0]]] as [string | undefined, string | undefined][])
        .filter((row): row is [string, string] => !!row[0] && row[1] !== undefined)
        // The name stands beside the value here: a number is not named twice.
        .map(([name, value]) => [name, value === UNCHANGED || !/^[+-]?\d/.test(value) ? headingOf(name, value) : value])
    : []
  const rest: [string, unknown][] = params
    ? ([['Checkpoint', params.model && modelName(params.model)], ['Sampler', params.sampler], ['Schedule type', params.scheduler], ['Steps', params.steps], ['CFG', params.cfg], ['Seed', params.seed]] as [string, unknown][]).filter(([name, value]) => value !== undefined && value !== '' && !axes.some(([axis]) => axis === name))
    : []
  return (
    <aside aria-label={t('Selected picture')} className="scroll-thin flex w-60 shrink-0 flex-col gap-3 overflow-y-auto border-l bg-card p-3">
      <h2 className="text-sm font-semibold">{t('Selected picture')}</h2>
      {!found ? (
        <p className="text-xs leading-snug text-muted-foreground">{t('Click a picture of the plot: it shows here larger, with its settings.')}</p>
      ) : (
        <>
          <button
            type="button"
            aria-label={t('View large')}
            title={t('View large (V)')}
            onClick={() => view({ ids: found.sheet.pictures.map((entry) => entry.id), index: found.sheet.pictures.indexOf(found.picture), beside: null })}
            className="shrink-0 overflow-hidden rounded-panel bg-canvas outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
          >
            <img src={api.imageUrl(found.picture.id, 'thumb', found.picture.early)} alt="" className="block max-h-[45vh] w-full object-contain" style={{ aspectRatio: `${found.picture.width} / ${found.picture.height}` }} />
          </button>
          <dl className="flex flex-col gap-1.5 text-xs">
            {[...axes.map((row) => [...row, true] as const), ...rest.map((row) => [...row, false] as const)].map(([name, value, axis], index) => (
              <div key={index} className="flex items-baseline justify-between gap-3">
                <dt className="shrink-0 text-muted-foreground">{axisNamed(name)}</dt>
                <dd title={String(value)} className={cn('line-clamp-3 min-w-0 break-words text-right tabular-nums', axis && 'font-semibold text-chosen-text')}>
                  {String(value)}
                </dd>
              </div>
            ))}
          </dl>
          {matrix?.set && (
            <Button variant="outline" className="h-auto min-h-8 w-full whitespace-normal py-1.5" title={t('Put what the axes changed for this picture into the settings (A)')} onClick={() => applyPlace(found.picture)}>
              {t('Apply these settings')}
            </Button>
          )}
        </>
      )}
    </aside>
  )
}
