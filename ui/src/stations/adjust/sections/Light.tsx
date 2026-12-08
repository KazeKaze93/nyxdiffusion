import { StepSlider, Sub } from '../controls'

/** Light: the vignette and bloom. */
export function Light() {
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
    </>
  )
}
