import { useEffect, useId, useRef, useState } from 'react'
import { Plus, X } from 'lucide-react'

import { SMALL_OUTLINE } from '@/components/ui/button'
import { FIELD, Labeled } from '@/components/Sheet'
import { Select, ToggleGroup } from '@/components/ui/controls'
import { WordsField } from '@/components/WordsField'
import { LORA_WEIGHTS, UNCHANGED, blocksProblem, numberProblem, settingProblem, settingValue, valuesOfAxis } from '@/lib/axes'
import { t } from '@/lib/i18n'
import { axisChoice, listedOptions, numberSettings, samplingAxisProblem } from '@/lib/sampling'
import { cn } from '@/lib/utils'
import { familyOf, sendable, useStore, type AxisKey } from '@/store'
import type { SamplingOption } from '@/types'

import { KIND_LABELS, kindItems } from './axisKinds'
import { EmotionFace } from './EmotionFace'
import { ValueChips, type Known } from './ValueChips'

const NO_NAMES: string[] = []
const NO_OPTIONS: SamplingOption[] = []
const NO_PRESETS: Known[] = []
const SMALL = 'text-xs text-muted-foreground'
const asKnown = (names: string[]): Known[] => names.map((name) => ({ value: name, label: name }))

/** The emotions the server draws, in the page's words. */
const EMOTIONS: Record<string, string> = {
  neutral: t('neutral'),
  happy: t('happy'),
  laughing: t('laughing'),
  sad: t('sad'),
  crying: t('crying'),
  angry: t('angry'),
  surprised: t('surprised'),
  scared: t('scared'),
  embarrassed: t('embarrassed'),
  smug: t('smug'),
  thinking: t('thinking'),
  sleepy: t('sleepy'),
}

/** The sampling options this model and host can take. */
function useListed() {
  const options = useStore((state) => state.options)
  const family = useStore(familyOf)
  return listedOptions(options, family)
}

/** `The picture without a change` as a value: a tick instead of the line with only `-`. */
function Unchanged({ values, onChange }: { values: string[]; onChange: (values: string[]) => void }) {
  const on = values.some((value) => value.trim() === UNCHANGED)
  return (
    <label className="flex items-center gap-2 text-xs">
      <input type="checkbox" checked={on} onChange={() => onChange(on ? values.filter((value) => value.trim() !== UNCHANGED) : [UNCHANGED, ...values])} />
      {t('With the original beside them')}
    </label>
  )
}

/** A row for each prompt of an axis. Enter goes on to a new row; several lines pasted are a row each. */
function PromptRows({ label, which, replace }: { label: string; which: AxisKey; replace?: boolean }) {
  const values = useStore((state) => state[which].values)
  const setAxis = useStore((state) => state.setAxis)
  const all = values.split('\n')
  const unchanged = !replace && all.some((line) => line.trim() === UNCHANGED)
  const rows = replace ? all : all.filter((line) => line.trim() !== UNCHANGED)
  if (!rows.length) rows.push('')
  // Prompt S/R has something to look for and something to put.
  if (replace && rows.length < 2) rows.push('')
  const areas = useRef<(HTMLTextAreaElement | null)[]>([])
  const [goTo, setGoTo] = useState<number | null>(null)
  useEffect(() => {
    if (goTo === null) return
    areas.current[goTo]?.focus()
    setGoTo(null)
  }, [goTo])
  const put = (next: string[]) => setAxis(which, { values: [...(unchanged ? [UNCHANGED] : []), ...next].join('\n') })
  return (
    <div className="flex flex-col gap-1.5">
      <ol className="flex flex-col gap-1">
        {rows.map((row, index) => (
          <li key={index} className="flex items-start gap-1">
            <span className="w-4 shrink-0 pt-2 text-right text-2xs tabular-nums text-muted-foreground">{index + 1}</span>
            <div className="min-w-0 flex-1">
              <WordsField
                aria-label={t('{0}: prompt {1}', label, index + 1)}
                rows={row.length > 30 ? 2 : 1}
                spellCheck={false}
                areaRef={(element) => void (areas.current[index] = element)}
                className="block w-full resize-y rounded-md border border-input bg-background px-2 py-1 text-sm outline-none placeholder:text-faint focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
                value={row}
                placeholder={replace ? (index === 0 ? t('Find in the prompt') : t('Replace with')) : ['from above', 'from below', 'from side'][index % 3]}
                onChange={(text) => put([...rows.slice(0, index), ...text.replace(/\r/g, '').split('\n'), ...rows.slice(index + 1)])}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    if (index === rows.length - 1 && row.trim()) put([...rows, ''])
                    setGoTo(index + 1 < rows.length || row.trim() ? index + 1 : index)
                  } else if (event.key === 'Backspace' && !row && rows.length > 1) {
                    event.preventDefault()
                    put(rows.filter((_, at) => at !== index))
                    setGoTo(Math.max(0, index - 1))
                  }
                }}
              />
            </div>
            <button
              type="button"
              aria-label={t('Remove prompt {0}', index + 1)}
              disabled={rows.length === 1 && !row}
              onClick={() => put(rows.filter((_, at) => at !== index))}
              className="flex size-8 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:invisible"
            >
              <X className="size-3.5" aria-hidden />
            </button>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-5">
        <button
          type="button"
          onClick={() => {
            put([...rows, ''])
            setGoTo(rows.length)
          }}
          className={SMALL_OUTLINE}
        >
          <Plus className="size-3.5" aria-hidden />
          {t('Add')}
        </button>
        {!replace && <Unchanged values={all} onChange={(next) => setAxis(which, { values: next.join('\n') })} />}
      </div>
    </div>
  )
}

/** The emotions the server knows as buttons, and any others typed. */
function Emotions({ label, which }: { label: string; which: AxisKey }) {
  const form = useStore((state) => state[which])
  const known = useStore((state) => state.options?.axes.emotions ?? NO_NAMES)
  const setAxis = useStore((state) => state.setAxis)
  const values = valuesOfAxis(form)
  const has = (name: string) => values.some((value) => value.toLowerCase() === name)
  const put = (next: string[]) => setAxis(which, { values: next.join('\n') })
  return (
    <div className="flex flex-col gap-1.5">
      <div role="group" aria-label={t('{0}: emotions', label)} className="grid grid-cols-4 gap-1">
        {known.map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={has(name)}
            title={name}
            onClick={() => put(has(name) ? values.filter((value) => value.toLowerCase() !== name) : [...values, name])}
            className="flex min-w-0 flex-col items-center gap-0.5 rounded-md border border-input px-0.5 py-1.5 text-2xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring aria-pressed:border-chosen aria-pressed:bg-accent aria-pressed:text-foreground"
          >
            <EmotionFace name={name} />
            <span className="w-full truncate text-center">{EMOTIONS[name] ?? name}</span>
          </button>
        ))}
      </div>
      <ValueChips
        label={label}
        values={values.filter((value) => !known.includes(value.toLowerCase()))}
        onChange={(others) => put([...values.filter((value) => known.includes(value.toLowerCase())), ...others])}
        placeholder={t('Another one, in your own words')}
      />
    </div>
  )
}

/** The fields of a sampling axis: one option at several values, or several options side by side. */
function SamplingAxis({ which, label }: { which: AxisKey; label: string }) {
  const form = useStore((state) => state[which])
  const all = useStore((state) => state.options?.sampling) ?? NO_OPTIONS
  const setAxis = useStore((state) => state.setAxis)
  const listed = useListed()
  const several = form.which === 'several'
  const { option, setting } = axisChoice(listed, form.option, form.setting)
  const numbers = numberSettings(option)
  const values = valuesOfAxis(form)
  const put = (next: string[]) => setAxis(which, { values: next.join('\n') })
  return (
    <div className="flex flex-col gap-1.5">
      <ToggleGroup<'one' | 'several'>
        value={several ? 'several' : 'one'}
        label={t('Which')}
        // The values of one are no values of the other.
        onValueChange={(value) => setAxis(which, { which: value, values: '' })}
        items={[
          { value: 'one', label: t('One option') },
          { value: 'several', label: t('Several options') },
        ]}
        className="self-start"
      />
      {several ? (
        <>
          <ValueChips
            label={label}
            values={values.filter((value) => value !== UNCHANGED)}
            onChange={(next) => put([...values.filter((value) => value === UNCHANGED), ...next])}
            known={listed.map((entry) => ({ value: entry.label, label: entry.label }))}
            problemOf={(value) => samplingAxisProblem({ which: 'several', values: value }, all, listed)}
          />
          <Unchanged values={values} onChange={put} />
          <p className="text-xs leading-snug text-muted-foreground">{t('Each is added to the options already in use.')}</p>
        </>
      ) : (
        <>
          <Select label={t('Option')} value={option?.name ?? ''} onValueChange={(value) => setAxis(which, { option: value, setting: '', values: '' })} items={listed.map((entry) => ({ value: entry.name, label: entry.label }))} />
          {numbers.length > 0 && (
            <Select label={t('Setting')} value={setting?.key ?? ''} onValueChange={(value) => setAxis(which, { setting: value, values: '' })} items={numbers.map((entry) => ({ value: entry.key, label: entry.label }))} />
          )}
          <ValueChips
            label={label}
            values={values}
            onChange={put}
            numbers={setting && { step: setting.whole ? 1 : 0.1, whole: setting.whole, limits: [setting.min ?? -Infinity, setting.max ?? Infinity] }}
            quick={['off', 'on']}
            problemOf={(value) => samplingAxisProblem({ ...form, values: value }, all, listed)}
            placeholder={setting ? `${setting.default}, ${setting.max}` : 'off, on'}
          />
        </>
      )}
    </div>
  )
}

/** `Which LoRA` of a LoRA axis: the host's LoRAs, found by typing (the list is long). */
function WhichLora({ which }: { which: AxisKey }) {
  const form = useStore((state) => state[which])
  const loras = useStore((state) => state.options?.loras) ?? NO_NAMES
  // The words as they are sent, the chips' tags in them.
  const words = useStore((state) => (state.request ? sendable(state, state.request).prompt : ''))
  const setAxis = useStore((state) => state.setAxis)
  const [typed, setTyped] = useState(form.lora ?? '')
  const listId = useId()
  const name = form.lora ?? ''
  // The field follows a name set from elsewhere (axes changed places), not the one typed in it:
  // half a name finds no LoRA and would empty the field under the hand.
  const own = useRef(name)
  useEffect(() => {
    if (own.current === name) return
    own.current = name
    setTyped(name)
  }, [name])
  const inWords = !!name && words.toLowerCase().includes(`<lora:${name.toLowerCase()}:`)
  return (
    <div className="flex flex-col gap-1">
      <label className={SMALL} htmlFor={`${listId}-field`}>
        {t('Which LoRA')}
      </label>
      <input
        id={`${listId}-field`}
        className={FIELD}
        list={listId}
        value={typed}
        placeholder={t('Type to find one')}
        spellCheck={false}
        onChange={(event) => {
          setTyped(event.target.value)
          const found = loras.find((entry) => entry.toLowerCase() === event.target.value.trim().toLowerCase())
          own.current = found ?? ''
          setAxis(which, { lora: own.current })
        }}
      />
      <datalist id={listId}>
        {loras.map((entry) => (
          <option key={entry} value={entry} />
        ))}
      </datalist>
      {name && (
        <p className="text-xs leading-snug text-muted-foreground">
          {form.kind === 'lora_blocks'
            ? inWords
              ? t('Already in the prompt: weight stays the same; block weights change with each picture.')
              : t('Not in the prompt: it is added at the end, at weight 1.')
            : inWords
              ? t('In the prompt already: its weight there is changed on each picture.')
              : t('Not in the prompt: it is added at the end, at each weight.')}
        </p>
      )}
    </div>
  )
}

/** The values of an axis, each kind with a field of its own. */
function AxisValues({ which, label, cardTitles, allTitles }: { which: AxisKey; label: string; cardTitles: (category: string) => string[]; allTitles: string[] }) {
  const form = useStore((state) => state[which])
  const options = useStore((state) => state.options)
  const setAxis = useStore((state) => state.setAxis)
  const values = valuesOfAxis(form)
  const put = (next: string[]) => setAxis(which, { values: next.join('\n') })
  const kinds = useStore((state) => [state.axisX.kind, state.axisY.kind, state.axisZ.kind].join('\n'))
  const said = 'text-xs leading-snug text-muted-foreground'
  if (form.kind === 'none') return null
  if (form.kind.startsWith('cards:')) return <p className={said}>{cardTitles(form.kind.slice('cards:'.length)).join(' · ') || t('No selected style remains in this category.')}</p>
  if (form.kind === 'without')
    return <p className={said}>{allTitles.length > 1 ? t('All styles, then without {0}.', allTitles.join(', ')) : t('Choose two styles or more on Generate: each is left out in turn.')}</p>
  if (form.kind === 'text') return <PromptRows key="text" label={label} which={which} />
  if (form.kind === 'replace') return <PromptRows key="replace" label={label} which={which} replace />
  if (form.kind === 'emotions') return <Emotions label={label} which={which} />
  if (form.kind === 'sampling') return <SamplingAxis which={which} label={label} />
  const kind = form.kind
  if ((kind === 'sampler' || kind === 'scheduler') && options) {
    const names = options[`${kind}s`]
    return (
      <ValueChips
        label={label}
        values={values}
        onChange={put}
        known={asKnown(names)}
        named={(text) => settingValue(kind, text, options)}
        problemOf={(value) => settingProblem(kind, value, options, kinds.split('\n'))}
        placeholder={names[0]}
      />
    )
  }
  if (kind === 'model' && options)
    return <ValueChips label={label} values={values} onChange={put} known={asKnown(options.models)} problemOf={(value) => (options.models.includes(value) ? '' : t('“{0}” is not here.', value))} placeholder={options.models[0]} />
  if (form.kind === 'lora_blocks')
    return (
      <>
        <WhichLora which={which} />
        <ValueChips label={label} values={values} onChange={put} known={options?.loraBlocks?.presets ?? NO_PRESETS} problemOf={(value) => blocksProblem(value, (options?.loraBlocks?.presets ?? NO_PRESETS).map((preset) => preset.value))} placeholder="1,0,0,0,0.5…" />
      </>
    )
  const limits = form.kind === 'lora' ? LORA_WEIGHTS : (options?.limits[form.kind] as [number, number] | undefined)
  const whole = form.kind === 'steps' || form.kind === 'seed'
  return (
    <>
      {form.kind === 'lora' && <WhichLora which={which} />}
      <ValueChips
        label={label}
        values={values}
        onChange={put}
        numbers={{ step: { steps: 5, seed: 1, cfg: 1, guidance: 0.5 }[form.kind] ?? 0.2, limits, whole }}
        problemOf={(value) => numberProblem(value, limits)}
        placeholder={{ steps: '15, 25, 40', cfg: '3, 5, 7', guidance: '2.5, 3.5, 5', seed: t('-1: a random one') }[form.kind] ?? '0, 0.4, 0.8'}
      />
    </>
  )
}

export function AxisField({
  which,
  label,
  optional,
  categories,
  cardTitles,
  allTitles,
}: {
  which: AxisKey
  label: string
  optional?: boolean
  categories: { name: string; count: number }[]
  cardTitles: (category: string) => string[]
  /** Every chosen card's title, in the request's order. */
  allTitles: string[]
}) {
  const form = useStore((state) => state[which])
  const axes = useStore((state) => state.options?.descriptions?.axes)
  const sampling = useStore((state) => state.options?.descriptions?.sampling)
  const setAxis = useStore((state) => state.setAxis)
  const listed = useListed()
  const category = form.kind.startsWith('cards:') ? form.kind.slice('cards:'.length) : null
  const chosen = form.kind === 'sampling' && form.which !== 'several' ? axisChoice(listed, form.option, form.setting).option : undefined
  const blocks = useStore((state) => !!state.options?.loraBlocks?.can)
  const guided = useStore((state) => !!state.options?.sampledAs?.guided?.length)
  return (
    <Labeled
      label={label}
      describe={{
        name: label,
        value: category !== null ? t('Chosen styles: {0}', category) : chosen ? `${KIND_LABELS.sampling}: ${chosen.label}` : (KIND_LABELS[form.kind] ?? form.kind),
        entry: chosen ? (sampling?.[chosen.name] ?? axes?.sampling) : axes?.[category !== null ? 'cards' : form.kind],
      }}
    >
      {(id) => (
        <div role="group" aria-label={label} className={cn('flex flex-col gap-1.5')}>
          <Select
            id={id}
            value={form.kind}
            onValueChange={(value) => setAxis(which, { kind: value, values: '' })}
            items={kindItems({ optional: !!optional, categories, styles: allTitles.length, blocks, sampling: listed.length > 0, guided })}
          />
          <AxisValues which={which} label={label} cardTitles={cardTitles} allTitles={allTitles} />
        </div>
      )}
    </Labeled>
  )
}
