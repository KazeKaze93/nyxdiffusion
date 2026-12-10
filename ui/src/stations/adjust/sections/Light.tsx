import { Muted, StepSlider, Sub } from '../controls'
import { hueColour, lightColour } from '../Slider'
import { numberOf } from '../stack'
import { useAdjust } from '../store'
import { t } from '@/lib/i18n'

/** Light: the vignette, bloom and a glow from a point (its point is dragged on the picture). */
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
    </>
  )
}
