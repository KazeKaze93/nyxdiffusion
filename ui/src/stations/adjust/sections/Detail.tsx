import { Muted, StepSlider } from '../controls'

/** Detail: sharpening and clarity. */
export function Detail() {
  return (
    <>
      <StepSlider op="sharpen" field="amount" label="Sharpen" min={0} max={150} />
      <StepSlider op="sharpen" field="radius" label="Radius" min={0.5} max={3} step={0.1} format={(value) => `${value.toFixed(1)} px`} />
      <StepSlider op="sharpen" field="edges" label="Edges only" min={0} max={100} />
      <Muted>Edges only keeps flat areas, skin and sky, from getting grainy.</Muted>
      <StepSlider op="clarity" field="amount" label="Clarity" min={-100} max={100} />
    </>
  )
}
