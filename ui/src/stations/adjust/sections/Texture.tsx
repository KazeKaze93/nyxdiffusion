import { Muted, StepSlider, Sub } from '../controls'

/** Texture: grain. */
export function Texture() {
  return (
    <>
      <Sub>Grain</Sub>
      <StepSlider op="grain" field="amount" label="Amount" min={0} max={100} />
      <StepSlider op="grain" field="size" label="Size" min={0.5} max={3} step={0.1} format={(value) => value.toFixed(1)} />
      <StepSlider op="grain" field="colour" label="Colour" min={0} max={100} />
      <Muted>The grain follows the picture’s own seed: it is the same at each Keep.</Muted>
    </>
  )
}
