import { ArrowLeftRight } from 'lucide-react'

import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'

import { LINK, StepSlider, Sub, useWords } from '../controls'
import { numberOf, settingOf, withStep, type Stack } from '../stack'
import { useAdjust } from '../store'

/** A colour of the gradient: where it sits (0..100, dark to light) and #rrggbb. */
export type Stop = [number, string]

/* Ready gradients. Their colours are data the picture takes, not colours of the page. */
export const PRESETS: [string, Stop[]][] = [
  [t('Black and white'), [[0, '#000000'], [100, '#ffffff']]],
  [t('Sepia'), [[0, '#1e130a'], [55, '#8a6a45'], [100, '#f5e6c8']]],
  [t('Cyanotype'), [[0, '#0b1d3a'], [100, '#d9ecf7']]],
  [t('Teal and orange'), [[0, '#0d2b33'], [50, '#5f7f7a'], [100, '#ffc27a']]],
  [t('Sunset'), [[0, '#1a0533'], [40, '#b0306a'], [75, '#ff8c42'], [100, '#fff1a8']]],
  [t('Night vision'), [[0, '#001a00'], [100, '#9dff7a']]],
]

const stopsOf = (stack: Stack) => settingOf<Stop[]>(stack, 'gradient_map', 'stops')
const same = (a: Stop[], b: Stop[]) => JSON.stringify(a) === JSON.stringify(b)

/** The gradient turned round: the darkest tones take the light end's colour. */
export const reversed = (stops: Stop[]): Stop[] => stops.map(([at, colour]) => [100 - at, colour] as Stop).reverse()

/** New colours; a gradient picked while the amount is 0 comes in at full. */
function withStops(stack: Stack, stops: Stop[]): Stack {
  return withStep(stack, 'gradient_map', numberOf(stack, 'gradient_map', 'amount') > 0 ? { stops } : { stops, amount: 100 })
}

export function GradientMap() {
  const stops = useAdjust((state) => stopsOf(state.stack))
  const stopsWords = useWords('gradient_map', 'stops')
  const presetWords = useWords('gradient_map', 'preset')
  const reverseWords = useWords('gradient_map', 'reverse')
  const apply = (next: Stop[]) => {
    const state = useAdjust.getState()
    state.apply(withStops(state.stack, next))
  }
  const recolour = (index: number, colour: string) => {
    const state = useAdjust.getState()
    state.live(withStops(state.stack, stopsOf(state.stack).map((stop, at) => (at === index ? [stop[0], colour.toLowerCase()] : stop))))
  }
  const bar = `linear-gradient(to right, ${stops.map(([at, colour]) => `${colour} ${at}%`).join(', ')})`
  return (
    <>
      <Sub
        aside={
          <button type="button" className={LINK} title={reverseWords?.summary} onClick={() => apply(reversed(stopsOf(useAdjust.getState().stack)))}>
            <ArrowLeftRight className="size-3" aria-hidden />
            {t('Reverse')}
          </button>
        }
      >
        {t('Gradient map')}
      </Sub>
      <StepSlider op="gradient_map" field="amount" label={t('Amount')} min={0} max={100} />
      <div className="mt-1 px-2.5" title={stopsWords?.summary}>
        <div data-testid="gradient-bar" className="h-3.5 rounded-sm border border-input" style={{ background: bar }} />
      </div>
      <div className="relative mx-2.5 h-6">
        {stops.map(([at, colour], index) => (
          <input
            key={index}
            type="color"
            value={colour}
            aria-label={t('Colour {n} of the gradient').replace('{n}', String(index + 1))}
            onFocus={() => useAdjust.getState().begin()}
            onChange={(event) => recolour(index, event.target.value)}
            onBlur={() => useAdjust.getState().end()}
            className="absolute top-1 size-5 -translate-x-1/2 cursor-pointer rounded-sm border border-input bg-background p-0"
            style={{ left: `${at}%` }}
          />
        ))}
      </div>
      <div role="group" aria-label={t('Ready gradients')} title={presetWords?.summary} className="mt-1 flex flex-wrap gap-1">
        {PRESETS.map(([name, preset]) => (
          <button
            key={name}
            type="button"
            aria-pressed={same(stops, preset)}
            onClick={() => apply(preset)}
            className={cn(
              'flex items-center gap-1.5 rounded-md border border-input px-2 py-0.5 text-xs outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
              same(stops, preset) ? 'bg-secondary font-semibold text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <span
              aria-hidden
              className="h-2.5 w-5 rounded-sm"
              style={{ background: `linear-gradient(to right, ${preset.map(([at, colour]) => `${colour} ${at}%`).join(', ')})` }}
            />
            {name}
          </button>
        ))}
      </div>
    </>
  )
}
