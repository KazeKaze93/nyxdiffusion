import { Muted, StepSlider, Sub } from '../controls'
import { hueColour, lightColour } from '../Slider'
import { numberOf } from '../stack'
import { useAdjust } from '../store'

/** Light: the vignette, bloom and a glow from a point (its point is dragged on the picture). */
export function Light() {
  const hue = useAdjust((state) => numberOf(state.stack, 'glow', 'hue'))
  const share = useAdjust((state) => numberOf(state.stack, 'glow', 'colour'))
  return (
    <>
      <Sub>Vignette</Sub>
      <StepSlider op="vignette" field="amount" label="Amount" min={-100} max={100} />
      <StepSlider op="vignette" field="midpoint" label="Midpoint" min={0} max={100} />
      <StepSlider op="vignette" field="roundness" label="Roundness" min={-100} max={100} />
      <StepSlider op="vignette" field="feather" label="Feather" min={0} max={100} />
      <Sub>Bloom</Sub>
      <StepSlider op="bloom" field="amount" label="Amount" min={0} max={100} />
      <StepSlider op="bloom" field="threshold" label="From" min={50} max={100} />
      <StepSlider op="bloom" field="spread" label="Spread" min={1} max={100} />
      <Sub aside={<span aria-hidden="true" className="size-4 rounded shadow-[inset_0_0_0_1px_hsl(var(--border))]" style={{ background: lightColour(hue, share) }} />}>Glow from a point</Sub>
      <StepSlider op="glow" field="strength" label="Strength" min={0} max={100} />
      <StepSlider op="glow" field="reach" label="Reach" min={1} max={100} />
      <StepSlider op="glow" field="hue" label="Hue" min={0} max={359} track="hue" dot={hueColour(hue)} format={(value) => `${value}°`} />
      <StepSlider op="glow" field="colour" label="Colour" min={0} max={100} />
      <Muted>Drag the point on the picture to move the light.</Muted>
    </>
  )
}
