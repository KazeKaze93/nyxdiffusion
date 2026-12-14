import { Crosshair, MoveDiagonal } from 'lucide-react'
import { useEffect } from 'react'

import { api } from '@/api'

import { cn } from '@/lib/utils'

import { LINK, Muted, Segmented, StepSlider, Sub, useWords } from '../controls'
import { hueColour, lightColour } from '../Slider'
import { numberOf, settingOf, stepOf, withStep } from '../stack'
import { useAdjust } from '../store'
import { t } from '@/lib/i18n'

/** Light: the vignette, bloom, a glow from a point (its point is dragged on the picture) and
 * depth of field. */
export function Light() {
  const hue = useAdjust((state) => numberOf(state.stack, 'glow', 'hue'))
  const share = useAdjust((state) => numberOf(state.stack, 'glow', 'colour'))
  return (
    <>
      <Sub>{t('Vignette')}</Sub>
      <StepSlider op="vignette" field="amount" label={t('Amount')} min={-100} max={100} />
      <StepSlider op="vignette" field="midpoint" label={t('Midpoint')} min={0} max={100} />
      <StepSlider op="vignette" field="roundness" label={t('Roundness')} min={-100} max={100} />
      <StepSlider op="vignette" field="feather" label={t('Feather')} min={0} max={100} />
      <Sub>{t('Bloom')}</Sub>
      <StepSlider op="bloom" field="amount" label={t('Amount')} min={0} max={100} />
      <StepSlider op="bloom" field="threshold" label={t('From')} min={50} max={100} />
      <StepSlider op="bloom" field="spread" label={t('Spread')} min={1} max={100} />
      <Sub aside={<span aria-hidden="true" className="size-4 rounded shadow-[inset_0_0_0_1px_hsl(var(--border))]" style={{ background: lightColour(hue, share) }} />}>{t('Glow from a point')}</Sub>
      <StepSlider op="glow" field="strength" label={t('Strength')} min={0} max={100} />
      <StepSlider op="glow" field="reach" label={t('Reach')} min={1} max={100} />
      <StepSlider op="glow" field="hue" label={t('Hue')} min={0} max={359} track="hue" dot={hueColour(hue)} format={(value) => `${value}°`} />
      <StepSlider op="glow" field="colour" label={t('Colour')} min={0} max={100} />
      <Muted>{t('Drag the point on the picture to move the light.')}</Muted>
      <DepthOfField />
    </>
  )
}

/** Depth of field: what lies away from the focus is blurred as a lens would, by the picture's
 * depth (worked out once and kept) or by a gradient drawn on the picture. */
function DepthOfField() {
  const source = useAdjust((state) => settingOf<string>(state.stack, 'depth_of_field', 'source'))
  const near = useAdjust((state) => settingOf<boolean>(state.stack, 'depth_of_field', 'near'))
  const blurred = useAdjust((state) => numberOf(state.stack, 'depth_of_field', 'amount') > 0)
  const depth = useAdjust((state) => (state.depth?.source === state.source ? state.depth : null))
  const focused = useAdjust((state) => Array.isArray(stepOf(state.stack, 'depth_of_field')?.focus))
  const sourceId = useAdjust((state) => state.source)
  // Blur turned on with no focus set: it goes on the subject (the picture's centre is often the
  // far end of what it shows, and nothing lies behind that). Not a step of its own in the history.
  useEffect(() => {
    if (!blurred || focused || !sourceId) return
    let live = true
    api
      .adjustFocus(sourceId)
      .then(({ focus }) => {
        const state = useAdjust.getState()
        if (!live || state.source !== sourceId || numberOf(state.stack, 'depth_of_field', 'amount') <= 0) return
        if (Array.isArray(stepOf(state.stack, 'depth_of_field')?.focus)) return
        state.live(withStep(state.stack, 'depth_of_field', { focus }))
      })
      .catch(() => {
        // The centre stays: the focus is set by hand.
      })
    return () => {
      live = false
    }
  }, [blurred, focused, sourceId])
  const nearWords = useWords('depth_of_field', 'near')
  const sourceWords = useWords('depth_of_field', 'source')
  const change = (changes: Record<string, unknown>) => {
    const state = useAdjust.getState()
    state.apply(withStep(state.stack, 'depth_of_field', changes))
  }
  return (
    <>
      <Sub>{t('Depth of field')}</Sub>
      <StepSlider op="depth_of_field" field="amount" label={t('Blur')} min={0} max={100} />
      <StepSlider op="depth_of_field" field="zone" label={t('Sharp zone')} min={0} max={100} />
      <div title={sourceWords?.summary}>
        <Segmented
          value={source === 'gradient' ? 'gradient' : 'depth'}
          options={[
            ['depth', t('By depth')],
            ['gradient', t('By a gradient')],
          ]}
          onChange={(value) => change({ source: value })}
          label={t('What tells near from far')}
        />
      </div>
      <label className="flex items-center gap-2 text-xs" title={nearWords?.summary}>
        <input type="checkbox" checked={!!near} onChange={() => change({ near: !near })} className="accent-[hsl(var(--foreground))]" />
        {t('Blur in front of the focus too')}</label>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <PickLink what="focus" label={t('Set the focus')} icon={Crosshair} />
        {source === 'gradient' && <PickLink what="dof_gradient" label={t('Draw the gradient')} icon={MoveDiagonal} />}
      </div>
      {source === 'gradient' ? (
        <Muted>{t('Drag on the picture from near to far.')}</Muted>
      ) : blurred && depth?.state === 'working' ? (
        <Muted>{t('Working out the depth… The first time takes a while.')}</Muted>
      ) : blurred && depth?.state === 'failed' ? (
        <Muted className="text-destructive">{depth.why}</Muted>
      ) : null}
    </>
  )
}

function PickLink({ what, label, icon: Icon }: { what: 'focus' | 'dof_gradient'; label: string; icon: typeof Crosshair }) {
  const picking = useAdjust((state) => state.picking)
  const on = picking === what
  return (
    <button
      type="button"
      aria-pressed={on}
      title={on ? t('Click the picture; Esc to stop') : undefined}
      onClick={() => useAdjust.getState().setPicking(on ? null : what)}
      className={cn(LINK, on && 'text-foreground no-underline')}
    >
      <Icon className="size-3" aria-hidden />
      {on ? (what === 'dof_gradient' ? t('Drag on the picture…') : t('Click the picture…')) : label}
    </button>
  )
}
