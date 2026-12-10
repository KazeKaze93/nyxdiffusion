import { Muted, StepSlider, Sub } from '../controls'
import { t } from '@/lib/i18n'

/** Texture: chromatic aberration and grain; a line on the dithering every Keep gets. */
export function Texture() {
  return (
    <>
      <Sub>{t('Chromatic aberration')}</Sub>
      <StepSlider op="aberration" field="amount" label={t('Amount')} min={-100} max={100} />
      <Sub>{t('Grain')}</Sub>
      <StepSlider op="grain" field="amount" label={t('Amount')} min={0} max={100} />
      <StepSlider op="grain" field="size" label={t('Size')} min={0.5} max={3} step={0.1} format={(value) => value.toFixed(1)} />
      <StepSlider op="grain" field="colour" label={t('Colour')} min={0} max={100} />
      <Muted>{t('The grain follows the picture’s own seed: it is the same at each Keep.')}</Muted>
      <Muted>{t('Every Keep is dithered to 8 bits, so smooth skies do not band.')}</Muted>
    </>
  )
}
