import { useState } from 'react'

import { api } from '@/api'
import { useStore } from '@/store'

import { Muted, Segmented, StepSlider, Sub } from '../controls'
import { Curve } from '../Curve'
import { Histogram, OutRow } from '../Histogram'
import { LEVEL_NEUTRAL, withStep, type Channel, type Level } from '../stack'
import { useAdjust } from '../store'
import { t } from '@/lib/i18n'

const CHANNEL_NAMES: [Channel, string][] = [
  ['all', t('All')],
  ['r', t('Red')],
  ['g', t('Green')],
  ['b', t('Blue')],
]

/** Tone: levels and the curve, over one channel at a time; haze over the whole picture. */
export function Tone() {
  const channel = useAdjust((state) => state.channel)
  const [busy, setBusy] = useState(false)

  // Auto: each colour's own darkest and lightest become black and white; one undo step.
  const auto = async () => {
    const source = useAdjust.getState().source
    if (!source) return
    setBusy(true)
    try {
      const { channels } = await api.adjustAutoLevels(source)
      const state = useAdjust.getState()
      if (state.source !== source) return // another picture is open by now
      const was = (state.stack.steps.find((step) => step.op === 'levels')?.channels as Record<string, Level> | undefined) ?? {}
      const next: Record<string, Level> = { ...was, all: { ...LEVEL_NEUTRAL, ...(was.all ?? {}), black: 0, gamma: 1, white: 255 } }
      for (const name of ['r', 'g', 'b']) next[name] = { ...LEVEL_NEUTRAL, ...(was[name] ?? {}), ...channels[name] } as Level
      state.apply(withStep(state.stack, 'levels', { channels: next }))
    } catch (error) {
      useStore.setState({ error: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Segmented label={t('Channel')} value={channel} options={CHANNEL_NAMES} onChange={(value) => useAdjust.getState().setChannel(value)} />
      <Histogram />
      <OutRow onAuto={() => void auto()} autoBusy={busy} />
      <p className="pt-1 text-xs text-muted-foreground">{t('Curve ·')}{' '}{CHANNEL_NAMES.find(([key]) => key === channel)?.[1]}</p>
      <Curve key={channel} />
      <Sub>{t('Haze')}</Sub>
      <StepSlider op="haze" field="amount" label={t('Amount')} min={-100} max={100} />
      <Muted>{t('Below 0 takes the mist away; above 0 adds it, in the picture’s own light.')}</Muted>
    </>
  )
}
