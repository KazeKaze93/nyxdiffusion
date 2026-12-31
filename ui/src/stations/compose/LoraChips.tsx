import { useEffect, useState } from 'react'
import { Check } from 'lucide-react'

import { Select, SliderField } from '@/components/ui/controls'
import { useLoraPlace } from '@/lib/loraPlace'
import { ANIMA_KINDS, FIT_WORDS, animaNote, firstWeight, fitOf, fitWords, otherBase, overSteps, scheduleProblem, triggersOf, weightText } from '@/lib/loras'
import { cn } from '@/lib/utils'
import { GOING_ON, useStore } from '@/store'
import type { LoraChip, ModelEntry } from '@/types'
import { t } from '@/lib/i18n'

/* The LoRAs of the request: what the chip of one says (Chips.tsx), what can be changed of it, and the trigger words as check chips (used by the shelf's detail
 * column too). */

/** No chips: one array, so a selector gives the same thing each time. */
export const NO_CHIPS: LoraChip[] = []

const FIELD =
  'h-8 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground'

/** One trigger word that can be ticked: it then goes into the words with its LoRA. */
export function CheckChip({ word, on, onChange }: { word: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      onClick={() => onChange(!on)}
      className={cn(
        'flex h-6 max-w-full items-center gap-1 rounded-full px-2.5 text-xs outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
        on ? 'bg-foreground text-background' : 'bg-secondary text-muted-foreground hover:text-foreground',
      )}
    >
      {on && <Check className="size-3 shrink-0" aria-hidden />}
      <span className="truncate" title={word}>{word}</span>
    </button>
  )
}

/** The trigger words of a LoRA as check chips; `ticked` the ones that go in. */
export function TriggerChips({ words, ticked, onChange, all }: { words: string[]; ticked: string[]; onChange: (ticked: string[]) => void; all?: boolean }) {
  const has = (word: string) => ticked.some((entry) => entry.toLowerCase() === word.toLowerCase())
  const every = words.every(has)
  return (
    <div className="flex flex-wrap items-center gap-1">
      {all && words.length > 1 && (
        <button
          type="button"
          onClick={() => onChange(every ? [] : words)}
          className="w-full rounded text-left text-xs text-muted-foreground outline-none hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
        >
          {every ? t('Select none') : t('Select all')}
        </button>
      )}
      {words.map((word) => (
        <CheckChip
          key={word}
          word={word}
          on={has(word)}
          // In the order of the LoRA's own list, whatever order they were ticked in.
          onChange={(on) => onChange(words.filter((entry) => (entry === word ? on : has(entry))))}
        />
      ))}
    </div>
  )
}

/** The LoRA of a chip in the index, by its name. */
const useEntry = (name: string) =>
  useStore((state) => state.models.loras?.find((entry) => entry.name.toLowerCase() === name.toLowerCase()))

/** What the chip of a LoRA says after its name, and what is wrong with it. */
export function useLoraChip(chip: LoraChip): { shown: string; problem: string } {
  const entry = useEntry(chip.name)
  const problem = useChipProblem(chip, entry)
  const presets = useStore((state) => state.options?.loraBlocks?.presets)
  const part = chip.blocks && ANIMA_KINDS.includes(chip.blocks.toUpperCase()) ? ` · ${chip.blocks.toUpperCase()}` : chip.blocks ? ` · ${presets?.find((preset) => preset.value === chip.blocks?.toUpperCase())?.label.toLowerCase() ?? t('some blocks')}` : ''
  return { shown: (overSteps(chip) ? t('over the steps') : weightText(firstWeight(chip) ?? 1)) + part, problem: problem || scheduleProblem(chip) }
}

/** Why a chip is shown red: its LoRA is not on the host, or is made for another line. */
function useChipProblem(chip: LoraChip, entry: ModelEntry | undefined) {
  const options = useStore((state) => state.options)
  const { against, film } = useLoraPlace()
  // A name the host takes: one of its LoRAs, or one's alias.
  const known = (name: string) =>
    options!.loras.some((one) => one.toLowerCase() === name) || Object.keys(options!.loraAliases ?? {}).some((alias) => alias.toLowerCase() === name)
  if (options && !known(chip.name.toLowerCase())) return t('Not in the engine\'s LoRA folders.')
  const wrong = film?.problem(chip)
  if (wrong) return wrong
  const other = entry ? otherBase(entry, against) : ''
  const fit = entry ? fitOf(entry, against) : ''
  if (other && film && fit === 'architecture') return `${other}. ${fitWords(fit, true)}`
  if (other && film) return t('It is {0}, not for the video model in use: it does nothing there.', other)
  return other && entry ? `${t('It is {0}, not for the checkpoint in use.', other)} ${FIT_WORDS[fit || 'no']}` : ''
}

/** What can be changed of a LoRA of the request. */
export function LoraSettings({ chip, index }: { chip: LoraChip; index: number }) {
  const entry = useEntry(chip.name)
  const goingOn = useStore((state) => !!state.request?.switch)
  const { set: setChip, film, against, model } = useLoraPlace()
  const options = useStore((state) => state.options)
  const said = chip.blocks?.toUpperCase()
  const anima = animaNote(entry, options, model, said)
  const { noteModel } = useStore.getState()
  const problem = useChipProblem(chip, entry)
  const words = triggersOf(entry)
  const [text, setText] = useState(chip.text)
  useEffect(() => setText(chip.text), [chip.text])
  /** A change of the chip, written to the LoRA's note too while `Keep…` is on. */
  const change = (changes: Partial<LoraChip>, keep = chip.keep) => {
    setChip(index, changes)
    if (!keep || !entry) return
    const next = { ...chip, ...changes }
    void noteModel('loras', entry.file, {
      ...(next.weight !== null && !next.text ? { weight: next.weight } : {}),
      triggers: next.triggers,
    })
  }
  const schedule = overSteps(chip)
  const why = scheduleProblem({ ...chip, text })
  return (
    <div className="flex flex-col gap-3">
      {problem && <p className="text-xs leading-snug text-destructive">{problem}</p>}
      {film?.note(chip.name) && <p className="text-xs leading-snug text-muted-foreground [overflow-wrap:anywhere]">{film.note(chip.name)}</p>}
      {chip.text ? (
        <div className="flex flex-col gap-1">
          <label className="text-xs text-muted-foreground" htmlFor={`chip-text-${index}`}>
            {schedule ? t('Its weight over the steps') : t('Its weights, as written')}
          </label>
          <input
            id={`chip-text-${index}`}
            className={cn(FIELD, why && 'border-destructive')}
            value={text}
            spellCheck={false}
            disabled={schedule && goingOn}
            onChange={(event) => {
              setText(event.target.value)
              if (event.target.value.trim()) setChip(index, { text: event.target.value.trim() })
            }}
            // Left empty, it shows again what is used.
            onBlur={() => !text.trim() && setText(chip.text)}
          />
          {schedule && goingOn && <p className="text-xs leading-snug text-muted-foreground">{GOING_ON}</p>}
          {why ? (
            <p className="text-xs leading-snug text-destructive">{why}</p>
          ) : (
            schedule && !film && (
              <p className="text-xs leading-snug text-muted-foreground">{useStore.getState().options?.descriptions?.fields.lora_steps?.use}</p>
            )
          )}
        </div>
      ) : (
        <SliderField
          label={t('Weight')}
          value={chip.weight ?? 1}
          min={-2}
          max={2}
          step={0.05}
          format={weightText}
          onChange={(weight) => setChip(index, { weight: Math.round(weight * 100) / 100 })}
          // Its note is written once the slider is let go.
          onCommit={(weight) => change({ weight: Math.round(weight * 100) / 100 })}
        />
      )}
      {anima.note && <p data-anima className="text-xs leading-snug text-muted-foreground">{anima.note}</p>}
      {anima.choice && (
        <div className="flex flex-col gap-1">
          <label className="text-xs text-muted-foreground" htmlFor={`chip-anima-${index}`}>{t('Made for')}</label>
          <Select
            id={`chip-anima-${index}`}
            value={said && ANIMA_KINDS.includes(said) ? said : 'file'}
            onValueChange={(next) => setChip(index, { blocks: next === 'file' ? undefined : next })}
            items={[{ value: 'file', label: t('As its file says') }, ...ANIMA_KINDS.map((kind) => ({ value: kind, label: `Anima ${kind}` }))]}
          />
        </div>
      )}
      {/* Block weights are of SD and SDXL; one written by hand can still be taken off. */}
      {!film && (against.base !== 'Anima' || (said && !ANIMA_KINDS.includes(said))) && <BlocksField chip={chip} index={index} />}
      {words.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">{t('Trigger words that go with it')}</span>
          <TriggerChips words={words} ticked={chip.triggers} onChange={(triggers) => change({ triggers })} />
        </div>
      )}
      {entry && (
        <label className="flex items-start gap-2 text-xs leading-snug">
          <input
            type="checkbox"
            className="mt-0.5 accent-[hsl(var(--foreground))]"
            checked={!!chip.keep}
            onChange={(event) => change({ keep: event.target.checked }, event.target.checked)}
          />
          {t('Keep this weight and these words for next time')}</label>
      )}
    </div>
  )
}

/** Which blocks of the model the LoRA works on: all of it, a preset, or a list kept as written. */
function BlocksField({ chip, index }: { chip: LoraChip; index: number }) {
  const blocks = useStore((state) => state.options?.loraBlocks)
  if (!blocks?.can) return null
  const value = chip.blocks?.toUpperCase() ?? 'ALL'
  const known = blocks.presets.some((preset) => preset.value === value)
  return (
    <div className="flex flex-col gap-1">
      <label className="text-xs text-muted-foreground" htmlFor={`chip-blocks-${index}`}>
        {t('Where it works')}</label>
      <Select
        id={`chip-blocks-${index}`}
        value={known ? value : (chip.blocks ?? '')}
        onValueChange={(next) => useStore.getState().setChip(index, { blocks: next === 'ALL' ? undefined : next })}
        items={[
          ...blocks.presets.map((preset) => ({ value: preset.value, label: preset.label })),
          ...(!known ? [{ value: chip.blocks ?? '', label: `${t('As written:')} ${chip.blocks}` }] : []),
        ]}
      />
      <p className="text-xs leading-snug text-muted-foreground">
        {t('Without its style keeps what it draws (a character or object); style only keeps how it draws it.')}</p>
    </div>
  )
}
