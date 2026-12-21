import { Muted, StepSlider, Sub } from '../controls'
import { t } from '@/lib/i18n'

/** Detail: noise reduction and JPEG clean-up (on the full picture), then sharpening, clarity and fine detail. */
export function Detail() {
  return (
    <>
      <Sub>{t('Noise reduction')}</Sub>
      <StepSlider op="denoise" field="luminance" label={t('Luminance')} min={0} max={100} />
      <StepSlider op="denoise" field="colour" label={t('Colour')} min={0} max={100} />
      <Sub>{t('JPEG clean-up')}</Sub>
      <StepSlider op="jpeg" field="amount" label={t('Amount')} min={0} max={100} />
      <Muted>{t('These two work on the full picture: moving them takes a moment longer than the others.')}</Muted>
      <Sub>{t('Sharpening')}</Sub>
      <StepSlider op="sharpen" field="amount" label={t('Sharpen')} min={0} max={150} />
      <StepSlider op="sharpen" field="radius" label={t('Radius')} min={0.5} max={3} step={0.1} format={(value) => `${value.toFixed(1)} px`} />
      <StepSlider op="sharpen" field="edges" label={t('Edges only')} min={0} max={100} />
      <Muted>{t('Edges only keeps flat areas such as skin and sky from getting grainy.')}</Muted>
      <StepSlider op="clarity" field="amount" label={t('Clarity')} min={-100} max={100} />
      <StepSlider op="fine_detail" field="amount" label={t('Fine detail')} min={-100} max={100} />
    </>
  )
}
