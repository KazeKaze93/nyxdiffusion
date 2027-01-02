import { useRef, useState, type KeyboardEvent } from 'react'

import { FOCUS } from '@/components/ui/button'
import { Tooltip } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import type { Tally } from '@/types'

/** What a bar of Statistics is drawn with: the picked in the blue of what is picked, the rest in grey. */
export const PICKED = 'bg-chosen'
export const REST = 'bg-faint/60'

export type Rate = 'all' | 'rated'
/** The picked of all, or of those marked either way; null when none was. */
export const share = (tally: Tally, rate: Rate) => {
  const of = rate === 'all' ? tally.made : tally.picked + tally.rejected
  return of ? Math.round((tally.picked / of) * 1000) / 10 : null
}
export const percent = (value: number | null) => (value === null ? t('No data') : `${value} %`)
/** All the numbers of a tally in words. */
export const inWords = (tally: Tally) => t('{0} made, {1} picked, {2} rejected, {3} not rated', tally.made, tally.picked, tally.rejected, tally.made - tally.picked - tally.rejected)

/** The picked in hundredths, of what the page counts them of. */
export const rateSaid = (tally: Tally, rate: Rate) => `${rate === 'all' ? t('Picked of all') : t('Picked of rated')}: ${percent(share(tally, rate))}`

export interface Bar {
  key: string
  /** Under the bar; '' for one without a name there. */
  label: string
  /** The whole of its name. */
  name: string
  tally: Tally
  onOpen: () => void
}

/** Bars side by side, the picked at the foot of each. One stop of Tab for all of them: the arrows go
 * from bar to bar, each says its numbers when it is rested on or reached. */
export function Bars({ label, bars, rate, height, wrap }: { label: string; bars: Bar[]; rate: Rate; height: number; /** Long names go on in a second line. */ wrap?: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState('')
  const most = Math.max(...bars.map((bar) => bar.tally.made))
  const full = bars.filter((bar) => bar.tally.made > 0)
  const stop = full.some((bar) => bar.key === at) ? at : full[full.length - 1]?.key
  const walk = (event: KeyboardEvent) => {
    const now = full.findIndex((bar) => bar.key === stop)
    const next = { ArrowLeft: now - 1, ArrowRight: now + 1, Home: 0, End: full.length - 1 }[event.key]
    if (next === undefined) return
    event.preventDefault()
    const bar = full[Math.min(full.length - 1, Math.max(0, next))]
    setAt(bar.key)
    box.current?.querySelector<HTMLElement>(`[data-bar="${CSS.escape(bar.key)}"]`)?.focus()
  }
  return (
    <div>
      <div ref={box} role="group" aria-label={label} onKeyDown={walk} className="flex items-stretch gap-0.5 border-b border-border" style={{ height }}>
        {bars.map((bar) => {
          const { made, picked } = bar.tally
          if (!made) return <span key={bar.key} className="min-w-0 flex-1" />
          return (
            <Tooltip
              key={bar.key}
              side="top"
              content={
                <>
                  <span className="block font-semibold">{bar.name}</span>
                  <span className="block">{inWords(bar.tally)}</span>
                  <span className="block">{rateSaid(bar.tally, rate)}</span>
                </>
              }
            >
              <button
                type="button"
                data-bar={bar.key}
                tabIndex={bar.key === stop ? 0 : -1}
                aria-label={`${bar.name}: ${inWords(bar.tally)}. ${rateSaid(bar.tally, rate)}`}
                onFocus={() => setAt(bar.key)}
                onClick={bar.onOpen}
                className={cn('flex min-w-0 flex-1 flex-col items-center justify-end gap-0.5 rounded-t hover:bg-accent/60 active:bg-selected', FOCUS)}
              >
                {made > picked && <span aria-hidden className={cn('w-[62%] min-w-[2px] max-w-6 rounded-t-[3px]', REST)} style={{ height: `${((made - picked) / most) * 94}%` }} />}
                {picked > 0 && <span aria-hidden className={cn('min-h-[2px] w-[62%] min-w-[2px] max-w-6', made === picked && 'rounded-t-[3px]', PICKED)} style={{ height: `${(picked / most) * 94}%` }} />}
              </button>
            </Tooltip>
          )
        })}
      </div>
      <div aria-hidden className="mt-1 flex gap-0.5 text-2xs tabular-nums text-muted-foreground">
        {bars.map((bar) => (
          <span key={bar.key} className={cn('flex min-w-0 flex-1 justify-center text-center', !wrap && 'whitespace-nowrap')}>{bar.label}</span>
        ))}
      </div>
    </div>
  )
}
