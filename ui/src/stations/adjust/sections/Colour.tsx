import { Pipette } from 'lucide-react'
import { useEffect, useRef } from 'react'

import { cn } from '@/lib/utils'

import { LINK, Segmented, StepSlider, Sub, useBound, useWords } from '../controls'
import { RANGE_DOTS, Slider, hueColour } from '../Slider'
import { hslOf, RANGES, stepOf, toneOf, withStep, type HslField, type HslRange, type Stack } from '../stack'
import { useAdjust } from '../store'

const FIELDS: [HslField, string][] = [
  ['hue', 'Hue'],
  ['saturation', 'Saturation'],
  ['lightness', 'Lightness'],
]
const RANGE_NAMES: Record<HslRange, string> = {
  red: 'Red',
  orange: 'Orange',
  yellow: 'Yellow',
  green: 'Green',
  aqua: 'Aqua',
  blue: 'Blue',
  purple: 'Purple',
  magenta: 'Magenta',
}

function withHsl(stack: Stack, range: HslRange, field: HslField, value: number): Stack {
  const ranges = { ...((stepOf(stack, 'hsl')?.ranges as Record<string, Record<string, number>> | undefined) ?? {}) }
  ranges[range] = { ...(ranges[range] ?? {}), [field]: value }
  return withStep(stack, 'hsl', { ranges })
}

function withTone(stack: Stack, which: 'shadows' | 'highlights', changes: { hue?: number; amount?: number }): Stack {
  return withStep(stack, 'split_toning', { [which]: { ...toneOf(stack, which), ...changes } })
}

function PickLink({ what, label, words }: { what: 'grey' | 'colour'; label: string; words: string | undefined }) {
  const picking = useAdjust((state) => state.picking)
  const on = picking === what
  return (
    <button
      type="button"
      aria-pressed={on}
      title={on ? 'Click the picture; Esc to stop' : words}
      onClick={() => useAdjust.getState().setPicking(on ? null : what)}
      className={cn(LINK, on && 'text-foreground no-underline')}
    >
      <Pipette className="size-3" aria-hidden />
      {on ? 'Click the picture…' : label}
    </button>
  )
}

function RangeSlider({ range, field, flash, focusRef }: { range: HslRange; field: HslField; flash: boolean; focusRef: (element: HTMLDivElement | null) => void }) {
  const value = useAdjust((state) => hslOf(state.stack, range, field))
  const entry = useWords('hsl', field)
  const bound = useBound((stack, next) => withHsl(stack, range, field, next))
  return <Slider label={RANGE_NAMES[range]} dot={RANGE_DOTS[range]} value={value} min={-100} max={100} neutral={0} entry={entry} flash={flash} focusRef={focusRef} {...bound} />
}

function ToneSliders({ which, title }: { which: 'shadows' | 'highlights'; title: string }) {
  const stack = useAdjust((state) => state.stack)
  const tone = toneOf(stack, which)
  const hueWords = useWords('split_toning', `${which}_hue`)
  const amountWords = useWords('split_toning', `${which}_amount`)
  const hue = useBound((stack, next) => withTone(stack, which, { hue: next }))
  const amount = useBound((stack, next) => withTone(stack, which, { amount: next }))
  const start = which === 'shadows' ? 215 : 40
  return (
    <>
      <p className="text-[11px] text-muted-foreground">{title}</p>
      <Slider label="Hue" dot={hueColour(tone.hue)} value={tone.hue} min={0} max={359} neutral={start} track="hue" format={(value) => `${value}°`} entry={hueWords} {...hue} />
      <Slider label="Amount" value={tone.amount} min={0} max={100} neutral={0} entry={amountWords} {...amount} />
    </>
  )
}

/** Colour: white balance, saturation and vibrance, the colour ranges, split toning. */
export function Colour() {
  const field = useAdjust((state) => state.hslField)
  const flash = useAdjust((state) => state.flash)
  const pickGrey = useWords('white_balance', 'pick')
  const pickColour = useWords('hsl', 'pick')
  const sliders = useRef(new Map<HslRange, HTMLDivElement>())

  // The colour picker found a range: its slider takes the focus, and the row lights for 1.5 s.
  useEffect(() => {
    if (!flash) return
    const element = sliders.current.get(flash)
    element?.scrollIntoView({ block: 'nearest' })
    element?.focus()
    const timer = window.setTimeout(() => useAdjust.getState().setFlash(null), 1500)
    return () => window.clearTimeout(timer)
  }, [flash])

  return (
    <>
      <Sub aside={<PickLink what="grey" label="Pick something grey" words={pickGrey?.summary} />}>White balance</Sub>
      <StepSlider op="white_balance" field="temperature" label="Temperature" min={-100} max={100} track="temperature" />
      <StepSlider op="white_balance" field="tint" label="Tint" min={-100} max={100} track="tint" />
      <StepSlider op="saturation" field="saturation" label="Saturation" min={-100} max={100} />
      <StepSlider op="saturation" field="vibrance" label="Vibrance" min={-100} max={100} />
      <Sub aside={<PickLink what="colour" label="Pick a colour in the picture" words={pickColour?.summary} />}>Colour ranges</Sub>
      <Segmented label="What the colour ranges change" value={field} options={FIELDS} onChange={(value) => useAdjust.getState().setHslField(value)} />
      {RANGES.map((range) => (
        <RangeSlider
          key={range}
          range={range}
          field={field}
          flash={flash === range}
          focusRef={(element) => {
            if (element) sliders.current.set(range, element)
            else sliders.current.delete(range)
          }}
        />
      ))}
      <Sub>Split toning</Sub>
      <ToneSliders which="shadows" title="Shadows" />
      <ToneSliders which="highlights" title="Highlights" />
      <StepSlider op="split_toning" field="balance" label="Balance" min={-100} max={100} />
    </>
  )
}
