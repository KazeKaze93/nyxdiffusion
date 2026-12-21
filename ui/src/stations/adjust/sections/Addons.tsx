import { Select, SwitchField } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { useStore } from '@/store'
import type { AdjustAddonStep } from '@/types'

import { Muted, Segmented, StepSlider, Sub } from '../controls'
import { NEUTRAL, settingOf, SLOTS, START, withStep } from '../stack'
import { useAdjust } from '../store'

/* Steps of Adjust that add-ons bring (add-ons, stage 3): each with its own settings, drawn from
 * what the engine says of them. They go on after every step of Adjust's own, so they sit last. */

export const ADDED_PREFIX = 'addon:'
const ADDED_SLOT = 90

/** Tell the stack helpers the neutral value of each setting of the add-ons' steps: at its
 * defaults a step changes nothing and is left out, as Adjust's own are at neutral. */
export function registerAddonSteps(steps: AdjustAddonStep[]) {
  for (const step of steps) {
    SLOTS[step.op] = ADDED_SLOT
    NEUTRAL[step.op] = Object.fromEntries(step.fields.filter((field) => field.kind === 'number').map((field) => [field.key, field.default as number]))
    START[step.op] = Object.fromEntries(step.fields.filter((field) => field.kind !== 'number').map((field) => [field.key, field.default]))
  }
}

export const useAddonSteps = () => useStore((state) => state.options?.adjustAddons) ?? NONE
const NONE: AdjustAddonStep[] = []

function change(op: string, changes: Record<string, unknown>) {
  const state = useAdjust.getState()
  state.apply(withStep(state.stack, op, changes))
}

function Choice({ op, field }: { op: string; field: AdjustAddonStep['fields'][number] }) {
  const value = useAdjust((state) => settingOf<string>(state.stack, op, field.key))
  const choices = field.choices ?? []
  if (choices.length <= 4) {
    return (
      <div className="flex flex-col gap-1">
        <span className="text-xs text-muted-foreground">{field.label}</span>
        <Segmented value={value} options={choices.map((choice) => [choice, choice])} onChange={(next) => change(op, { [field.key]: next })} label={field.label} />
      </div>
    )
  }
  return <Select small label={field.label} value={value} options={choices} onValueChange={(next) => change(op, { [field.key]: next })} />
}

function Flag({ op, field }: { op: string; field: AdjustAddonStep['fields'][number] }) {
  const value = useAdjust((state) => settingOf<boolean>(state.stack, op, field.key))
  return <SwitchField label={field.label} checked={!!value} onChange={(next) => change(op, { [field.key]: next })} />
}

function Step({ step }: { step: AdjustAddonStep }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Sub>{step.label}</Sub>
      <Muted>{step.description ? t('{0} From the add-on “{1}”.', step.description, step.addon) : t('From the add-on “{0}”.', step.addon)}</Muted>
      {step.fields.map((field) => {
        if (field.kind === 'bool') return <Flag key={field.key} op={step.op} field={field} />
        if (field.kind === 'choice') return <Choice key={field.key} op={step.op} field={field} />
        const min = field.min ?? 0
        const max = field.max ?? 1
        const whole = !!field.whole
        const fine = whole ? 1 : Number(((max - min) / 100).toPrecision(1))
        return <StepSlider key={field.key} op={step.op} field={field.key} label={field.label} min={min} max={max} step={fine} neutral={field.default as number} />
      })}
    </div>
  )
}

/** The body of the section: every step the add-ons that are on bring, and a word on the steps
 * of a look whose add-on is not on here (the server leaves them out). */
export function Addons() {
  const steps = useAddonSteps()
  const known = new Set(steps.map((step) => step.op))
  const missing = useAdjust((state) => state.stack.steps.filter((step) => step.op.startsWith(ADDED_PREFIX) && !known.has(step.op)).length)
  return (
    <>
      {steps.map((step) => (
        <Step key={step.op} step={step} />
      ))}
      {missing > 0 && <Muted>{t('Steps omitted because their add-ons aren\'t installed: {0}.', String(missing))}</Muted>}
    </>
  )
}
