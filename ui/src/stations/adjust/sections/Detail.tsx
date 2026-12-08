import { Muted, StepSlider, Sub } from '../controls'

/** Detail: noise reduction and JPEG clean-up (on the full picture), then sharpening, clarity and fine detail. */
export function Detail() {
  return (
    <>
      <Sub>Noise reduction</Sub>
      <StepSlider op="denoise" field="luminance" label="Luminance" min={0} max={100} />
      <StepSlider op="denoise" field="colour" label="Colour" min={0} max={100} />
      <Sub>JPEG clean-up</Sub>
      <StepSlider op="jpeg" field="amount" label="Amount" min={0} max={100} />
      <Muted>These two work on the full picture: moving them takes a moment longer than the others.</Muted>
      <Sub>Sharpening</Sub>
      <StepSlider op="sharpen" field="amount" label="Sharpen" min={0} max={150} />
      <StepSlider op="sharpen" field="radius" label="Radius" min={0.5} max={3} step={0.1} format={(value) => `${value.toFixed(1)} px`} />
      <StepSlider op="sharpen" field="edges" label="Edges only" min={0} max={100} />
      <Muted>Edges only keeps flat areas, skin and sky, from getting grainy.</Muted>
      <StepSlider op="clarity" field="amount" label="Clarity" min={-100} max={100} />
      <StepSlider op="fine_detail" field="amount" label="Fine detail" min={-100} max={100} />
    </>
  )
}
