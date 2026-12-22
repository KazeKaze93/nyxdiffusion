import { Check, CircleAlert, CircleHelp } from 'lucide-react'

import { checkMark, leaksOf, namesOf, regionColor, regionsOf } from '@/lib/regions'
import { cn } from '@/lib/utils'
import type { Picture } from '@/types'
import { t } from '@/lib/i18n'

/* The check after a sheet with regions (handoff 15a §5): its chip on a tile and in the large
 * view's strip, and the section `The regions` of the large view. */

const ICONS = { check: Check, alert: CircleAlert, help: CircleHelp }

/** The check's chip: quiet when the parts hold or nothing can be told, red when a part does not
 * hold. `fit` shortens its text on a narrow tile (a container query of `.tile-box`). */
export function RegionChip({ picture, fit, className }: { picture: Picture; fit?: boolean; className?: string }) {
  const mark = checkMark(picture.params.region_check)
  if (!mark) return null
  const Icon = ICONS[mark.icon]
  return (
    <span
      className={cn(
        'flex h-[22px] items-center gap-[5px] whitespace-nowrap rounded-[11px] px-2 text-xs',
        mark.tone === 'bad' ? 'bg-destructive font-semibold text-[hsl(var(--canvas))]' : 'bg-[hsl(var(--canvas)/0.82)] text-foreground',
        className,
      )}
    >
      <Icon className="size-3 shrink-0" aria-hidden />
      {fit ? (
        <>
          <span className="chip-long">{mark.text}</span>
          <span className="chip-short">{mark.short}</span>
        </>
      ) : (
        mark.text
      )}
    </span>
  )
}

/** The full sentence of a picture's check, for a tile's title; '' when there is none. */
export const checkTitle = (picture: Picture) => {
  const mark = checkMark(picture.params.region_check)
  if (!mark) return ''
  return mark.sentence || (mark.icon === 'check' ? t('Regions: every region holds ({0}).', mark.text) : t('Regions: {0}.', mark.text))
}

/** The section `The regions` of the large view, for a picture made with regions; nothing for
 * another. `onPoint` says whether the pointer is over it: the parts are then drawn on the picture. */
export function RegionsSection({ picture, onPoint }: { picture: Picture | undefined; onPoint?: (over: boolean) => void }) {
  const regions = regionsOf(picture)
  if (!picture || !regions) return null
  const check = picture.params.region_check
  const names = namesOf(regions)
  const mark = checkMark(check)
  const faces = (check?.regions ?? []).reduce((sum, part) => sum + (part.figures || 0), 0)
  return (
    <section
      aria-label={t('The regions')}
      onPointerEnter={() => onPoint?.(true)}
      onPointerLeave={() => onPoint?.(false)}
      className="flex flex-col gap-2 text-[13px] leading-snug"
    >
      <h2 className="text-sm font-semibold">{t('The regions')}</h2>
      {!check ? (
        <p className="text-xs text-muted-foreground">{t('Not checked: no tagger is on disk.')}</p>
      ) : check.error ? (
        <p className="text-xs text-muted-foreground">{t('The check could not run on this picture:')}{' '}{check.error}</p>
      ) : (
        <>
          {mark?.tone === 'bad' && (
            <p className="flex items-start gap-1.5 rounded-md bg-destructive/15 px-2 py-1.5 text-xs">
              <CircleAlert className="mt-px size-3.5 shrink-0 text-destructive" aria-hidden />
              {mark.sentence}
            </p>
          )}
          {(check.regions ?? []).map((part, index) => {
            const missing = part.own.filter((word) => !part.found.includes(word))
            const leaks = leaksOf(check, index)
            return (
              <div key={index} className="relative flex flex-col gap-1 overflow-hidden rounded-lg border border-border bg-background p-2 pl-3">
                <span aria-hidden className="absolute inset-y-0 left-0 w-[3px]" style={{ background: regionColor(index) }} />
                <div className="flex items-center gap-2">
                  <span
                    aria-hidden
                    className="flex size-5 shrink-0 items-center justify-center rounded-full text-xs font-bold text-[hsl(var(--canvas))]"
                    style={{ background: regionColor(index) }}
                  >
                    {index + 1}
                  </span>
                  <span className="font-bold">{names[index] ?? t('Region {0}', index + 1)}</span>
                  {part.share !== null && (
                    <span className={cn('ml-auto text-xs tabular-nums', part.holds ? 'text-muted-foreground' : 'text-destructive')}>
                      {part.holds ? 'holds' : t('does not hold')} · {part.found.length} {' '}{t('of')}{' '}{part.own.length}
                    </span>
                  )}
                </div>
                {part.share === null ? (
                  <p className="text-xs text-muted-foreground">{t('Cannot tell: the tagger recognises none of its tags.')}</p>
                ) : (
                  <>
                    {part.figures === 0 && check.by === 'faces' && <p className="text-xs text-muted-foreground">{t('No face was found in this region.')}</p>}
                    {part.found.length > 0 && <p className="text-xs text-muted-foreground">{t('Seen:')}{' '}{part.found.join(', ')}</p>}
                    {missing.length > 0 && <p className="text-xs text-muted-foreground">{t('Not seen:')}{' '}{missing.join(', ')}</p>}
                    {leaks.map((leak) => (
                      <p key={leak.from} className="text-xs text-foreground">
                        {leak.from ? t('From region {0}: ', leak.from) : t('From another region: ')}
                        <b>{leak.words.join(', ')}</b>
                      </p>
                    ))}
                  </>
                )}
              </div>
            )
          })}
          <p className="text-xs text-muted-foreground">
            {check.by === 'faces' ? t('Read below the {0} {0|face|faces} found.', faces) : t('No faces found after checking every part of the frame.')} {' '}{t('Tags the regions share, and the main prompt, are not counted.')}</p>
        </>
      )}
    </section>
  )
}
