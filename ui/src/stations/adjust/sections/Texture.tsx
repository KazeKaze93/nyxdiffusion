import { Muted, Segmented, StepSlider, Sub, useWords } from '../controls'
import { settingOf, withStep } from '../stack'
import { useAdjust } from '../store'
import { t } from '@/lib/i18n'

/** Texture: chromatic aberration and grain; a line on the dithering every Keep gets. */
function LineArt() {
  return (
    <>
      <Sub>{t('Line art')}</Sub>
      <StepSlider op="line_art" field="amount" label={t('Amount')} min={0} max={100} />
      <StepSlider op="line_art" field="detail" label={t('Detail')} min={0} max={100} />
      <StepSlider op="line_art" field="width" label={t('Line width')} min={1} max={5} format={(value) => `${value} px`} />
      <StepSlider op="line_art" field="clean" label={t('Clean-up')} min={0} max={100} />
      <StepSlider op="line_art" field="tones" label={t('Tones')} min={0} max={3} />
      <StepSlider op="line_art" field="size" label={t('Tone cell size')} min={2} max={40} />
    </>
  )
}

function Halftone() {
  const mode = useAdjust((state) => settingOf<string>(state.stack, 'halftone', 'mode'))
  const shape = useAdjust((state) => settingOf<string>(state.stack, 'halftone', 'shape'))
  const modeWords = useWords('halftone', 'mode')
  const shapeWords = useWords('halftone', 'shape')
  const change = (changes: Record<string, unknown>) => {
    const state = useAdjust.getState()
    state.apply(withStep(state.stack, 'halftone', changes))
  }
  return (
    <>
      <Sub>{t('Halftone')}</Sub>
      <StepSlider op="halftone" field="amount" label={t('Amount')} min={0} max={100} />
      <StepSlider op="halftone" field="size" label={t('Cell size')} min={2} max={40} />
      <StepSlider op="halftone" field="angle" label={t('Angle')} min={0} max={90} format={(value) => `${value}°`} />
      <div title={modeWords?.summary}>
        <Segmented
          value={mode === 'colour' ? 'colour' : 'mono'}
          options={[
            ['mono', t('Black ink')],
            ['colour', t('Print colours')],
          ]}
          onChange={(value) => change({ mode: value })}
          label={t('Ink of the halftone')}
        />
      </div>
      <div title={shapeWords?.summary} className="mt-1.5">
        <Segmented
          value={shape === 'line' ? 'line' : 'dot'}
          options={[
            ['dot', t('Dots')],
            ['line', t('Halftone lines')],
          ]}
          onChange={(value) => change({ shape: value })}
          label={t('Shape of the halftone')}
        />
      </div>
    </>
  )
}

export function Texture() {
  return (
    <>
      <LineArt />
      <Halftone />
      <Sub>{t('Chromatic aberration')}</Sub>
      <StepSlider op="aberration" field="amount" label={t('Amount')} min={-100} max={100} />
      <Sub>{t('Grain')}</Sub>
      <StepSlider op="grain" field="amount" label={t('Amount')} min={0} max={100} />
      <StepSlider op="grain" field="size" label={t('Size')} min={0.5} max={3} step={0.1} format={(value) => value.toFixed(1)} />
      <StepSlider op="grain" field="colour" label={t('Colour')} min={0} max={100} />
      <Muted>{t('The grain follows the picture’s own seed: it is the same at each Keep.')}</Muted>
      <Muted>{t('Each saved picture is dithered to 8 bits to prevent bands in smooth skies.')}</Muted>
    </>
  )
}
