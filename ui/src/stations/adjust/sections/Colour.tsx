import { Pipette } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { api } from '@/api'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { ColourStats, Lut } from '@/types'

import { Select } from '@/components/ui/controls'
import { LINK, Muted, Segmented, StepSlider, Sub, useBound, useWords } from '../controls'
import { RANGE_DOTS, Slider, hueColour } from '../Slider'
import { hslOf, RANGES, stepOf, toneOf, withoutSteps, withStep, type HslField, type HslRange, type Stack } from '../stack'
import { useAdjust } from '../store'
import { GradientMap } from './GradientMap'
import { t } from '@/lib/i18n'

const FIELDS: [HslField, string][] = [
  ['hue', t('Hue')],
  ['saturation', t('Saturation')],
  ['lightness', t('Lightness')],
]
const RANGE_NAMES: Record<HslRange, string> = {
  red: t('Red'),
  orange: t('Orange'),
  yellow: t('Yellow'),
  green: t('Green'),
  aqua: t('Aqua'),
  blue: t('Blue'),
  purple: t('Purple'),
  magenta: t('Magenta'),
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
      title={on ? t('Click the picture; Esc to stop') : words}
      onClick={() => useAdjust.getState().setPicking(on ? null : what)}
      className={cn(LINK, on && 'text-foreground no-underline')}
    >
      <Pipette className="size-3" aria-hidden />
      {on ? t('Click the picture…') : label}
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
      <p className="text-2xs text-muted-foreground">{title}</p>
      <Slider label={t('Hue')} dot={hueColour(tone.hue)} value={tone.hue} min={0} max={359} neutral={start} track="hue" format={(value) => `${value}°`} entry={hueWords} {...hue} />
      <Slider label={t('Amount')} value={tone.amount} min={0} max={100} neutral={0} entry={amountWords} {...amount} />
    </>
  )
}

const said = (error: unknown) => (error instanceof Error ? error.message : String(error))
const sizeOf = (lut: Lut) => (lut.kind === '3d' ? `${lut.size}³` : '1D')

/** Choose a LUT: one undo step; its strength stays as it was, or 100. */
function chooseLut(lut: Lut | null) {
  const state = useAdjust.getState()
  if (!lut) return state.apply(withoutSteps(state.stack, ['lut']))
  const strength = (stepOf(state.stack, 'lut')?.strength as number | undefined) ?? 100
  state.apply(withStep(state.stack, 'lut', { lut: lut.id, name: lut.name, strength }))
}

/** LUT: a .cube file taken in, chosen, its strength; deleted with Undo. */
function LutGroup() {
  const luts = useAdjust((state) => state.luts)
  const step = useAdjust((state) => stepOf(state.stack, 'lut'))
  const pick = useWords('lut', 'pick')
  const file = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    api
      .luts()
      .then(({ luts: found }) => useAdjust.getState().setLuts(found))
      .catch((error) => useStore.setState({ error: said(error) }))
  }, [])

  const chosenId = (step?.lut as string | undefined) ?? ''
  const chosenName = (step?.name as string | undefined) ?? ''
  const chosen = luts.find((lut) => lut.id === chosenId)
  const gone = !!chosenId && !chosen

  const takeIn = async (picked: File | undefined) => {
    if (!picked) return
    const { source } = useAdjust.getState()
    setBusy(true)
    try {
      const { lut, already, luts: all } = await api.lutAdd(picked, picked.name)
      useAdjust.getState().setLuts(all)
      if (useAdjust.getState().source === source) chooseLut(lut) // not on a picture opened meanwhile
      useStore.setState({ error: '', notice: already ? t('That LUT is here already, as {0}.', lut.name) : t('{0} was imported.', lut.name), noticeUndo: null })
    } catch (error) {
      useStore.setState({ error: said(error) })
    } finally {
      setBusy(false)
      if (file.current) file.current.value = ''
    }
  }

  const remove = async (lut: Lut) => {
    try {
      const { luts: left } = await api.lutDelete(lut.id)
      const state = useAdjust.getState()
      state.setLuts(left)
      if (stepOf(state.stack, 'lut')?.lut === lut.id) state.apply(withoutSteps(state.stack, ['lut']))
      const notice = t('{0} is deleted.', lut.name)
      const run = async () => {
        try {
          const { luts: back } = await api.lutRestore(lut.id)
          useAdjust.getState().setLuts(back)
          useStore.setState({ notice: '', noticeUndo: null })
        } catch (error) {
          useStore.setState({ error: said(error) })
        }
      }
      useStore.setState({ error: '', notice, noticeUndo: { notice, run: () => void run() } })
    } catch (error) {
      useStore.setState({ error: said(error) })
    }
  }

  return (
    <>
      <Sub
        aside={
          <button type="button" className={LINK} disabled={busy} title={pick?.summary} onClick={() => file.current?.click()}>
            {busy ? t('Importing…') : t('Import .cube…')}
          </button>
        }
      >
        {t('LUT')}</Sub>
      <input ref={file} type="file" accept=".cube" className="hidden" onChange={(event) => void takeIn(event.target.files?.[0])} />
      <Select
        label="LUT"
        title={pick ? [pick.summary, pick.use].filter(Boolean).join(' ') : undefined}
        value={chosenId}
        onValueChange={(value) => chooseLut(luts.find((lut) => lut.id === value) ?? null)}
        items={[
          { value: '', label: t('None') },
          ...luts.map((lut) => ({ value: lut.id, label: `${lut.name} · ${sizeOf(lut)}` })),
          ...(gone ? [{ value: chosenId, label: `${chosenName || t('A LUT')} ${t('(not here)')}` }] : []),
        ]}
      />
      {chosenId && <StepSlider op="lut" field="strength" label={t('Strength')} min={0} max={100} />}
      {chosen && (
        <Muted>
          {chosen.addon ? (
            t('From the add-on “{0}”', chosen.addon)
          ) : (
            <button type="button" className={LINK} onClick={() => void remove(chosen)}>
              {t('Delete this LUT')}</button>
          )}
        </Muted>
      )}
      {gone && <Muted>{t('It is missing. Import its .cube file again.')}</Muted>}
    </>
  )
}

/** Colours like another picture: its colours (mean and spread in Lab) carried over, from a picture
 *  in work or a file; how much of its colour, and of its light. */
function MatchGroup() {
  const tray = useStore((state) => state.tray)
  const fixing = useStore((state) => state.fixing)
  const step = useAdjust((state) => stepOf(state.stack, 'colour_match'))
  const pick = useWords('colour_match', 'pick')
  const file = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const others = tray.filter((picture) => picture.id !== fixing)

  const take = async (made: Promise<ColourStats>) => {
    const { source } = useAdjust.getState()
    setBusy(true)
    try {
      const { name, mean, spread } = await made
      const state = useAdjust.getState()
      if (state.source !== source) return // another picture is open by now
      const amount = (stepOf(state.stack, 'colour_match')?.amount as number | undefined) ?? 100
      state.apply(withStep(state.stack, 'colour_match', { name, mean, spread, amount }))
    } catch (error) {
      useStore.setState({ error: said(error) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Sub
        aside={
          <button type="button" className={LINK} disabled={busy} title={pick?.summary} onClick={() => file.current?.click()}>
            {busy ? t('Reading…') : t('From a file…')}
          </button>
        }
      >
        {t('Colours like a picture')}</Sub>
      <input
        ref={file}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(event) => {
          const picked = event.target.files?.[0]
          event.target.value = ''
          if (picked) void take(api.coloursOfFile(picked, picked.name.replace(/\.[^.]+$/, '')))
        }}
      />
      <Select
        label={t('Colours like a picture')}
        title={pick ? [pick.summary, pick.use].filter(Boolean).join(' ') : undefined}
        disabled={busy}
        // A choice is an action: the field goes back to saying what is in use.
        value=""
        onValueChange={(value) => value && void take(api.colours(value))}
        items={[
          { value: '', label: step ? t('Like {0}', String(step.name || t('a picture'))) : t('A tray picture…') },
          ...others.map((picture) => ({ value: picture.id, label: `${t('Seed')} ${String(picture.params.seed ?? '')}` })),
        ]}
      />
      {step && (
        <>
          <StepSlider op="colour_match" field="amount" label={t('Its colour')} min={0} max={100} />
          <StepSlider op="colour_match" field="tone" label={t('Its light')} min={0} max={100} />
          <Muted>
            <button type="button" className={LINK} onClick={() => useAdjust.getState().apply(withoutSteps(useAdjust.getState().stack, ['colour_match']))}>
              {t('Remove these colours')}</button>
          </Muted>
        </>
      )}
    </>
  )
}

/** Colour: white balance, saturation and vibrance, the colour ranges, split toning, a LUT. */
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
      <Sub aside={<PickLink what="grey" label={t('Pick something grey')} words={pickGrey?.summary} />}>{t('White balance')}</Sub>
      <StepSlider op="white_balance" field="temperature" label={t('Temperature')} min={-100} max={100} track="temperature" />
      <StepSlider op="white_balance" field="tint" label={t('Tint')} min={-100} max={100} track="tint" />
      <StepSlider op="saturation" field="saturation" label={t('Saturation')} min={-100} max={100} />
      <StepSlider op="saturation" field="vibrance" label={t('Vibrance')} min={-100} max={100} />
      <Sub aside={<PickLink what="colour" label={t('Pick a colour in the picture')} words={pickColour?.summary} />}>{t('Colour ranges')}</Sub>
      <Segmented label={t('What the colour ranges change')} value={field} options={FIELDS} onChange={(value) => useAdjust.getState().setHslField(value)} />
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
      <Sub>{t('Split toning')}</Sub>
      <ToneSliders which="shadows" title={t('Shadows')} />
      <ToneSliders which="highlights" title={t('Highlights')} />
      <StepSlider op="split_toning" field="balance" label={t('Balance')} min={-100} max={100} />
      <LutGroup />
      <MatchGroup />
      <GradientMap />
    </>
  )
}
