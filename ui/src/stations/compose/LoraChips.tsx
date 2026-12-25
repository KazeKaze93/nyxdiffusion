import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, X } from 'lucide-react'

import { Select, SliderField } from '@/components/ui/controls'
import { useClosing } from '@/lib/closing'
import { FIT_WORDS, firstWeight, fitOf, madeFor, otherBase, overSteps, scheduleProblem, triggersOf, weightText } from '@/lib/loras'
import { cn } from '@/lib/utils'
import { GOING_ON, modelOf, useStore } from '@/store'
import type { LoraChip, ModelEntry } from '@/types'
import { t } from '@/lib/i18n'
import { BlockOpen } from './PanelBlock'

/* The LoRAs of the request as chips: the block in the request panel, each
 * chip with its popover, and the trigger words as check chips (used by the shelf's detail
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

/** Why a chip is shown red: its LoRA is not on the host, or is made for another line. */
function useChipProblem(chip: LoraChip, entry: ModelEntry | undefined) {
  const options = useStore((state) => state.options)
  const model = useStore(modelOf)
  const checkpoints = useStore((state) => state.models.checkpoints)
  // A name the host takes: one of its LoRAs, or one's alias.
  const known = (name: string) =>
    options!.loras.some((one) => one.toLowerCase() === name) || Object.keys(options!.loraAliases ?? {}).some((alias) => alias.toLowerCase() === name)
  if (options && !known(chip.name.toLowerCase())) return t('Not in the engine\'s LoRA folders.')
  const other = entry ? otherBase(entry, madeFor(options, model, checkpoints ?? [])) : ''
  return other && entry ? `${t('It is {0}, not for the checkpoint in use.', other)} ${FIT_WORDS[fitOf(entry, madeFor(options, model, checkpoints ?? [])) || 'no']}` : ''
}

function ChipPopover({ chip, index }: { chip: LoraChip; index: number }) {
  const entry = useEntry(chip.name)
  const goingOn = useStore((state) => !!state.request?.switch)
  const { setChip, noteModel } = useStore.getState()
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
    <div
      role="dialog"
      aria-label={t('{0}: its weight and trigger words', chip.name)}
      className="absolute left-0 top-full z-30 mt-1 flex w-[328px] max-w-[calc(100vw-32px)] flex-col gap-3 rounded-lg border bg-card p-3 text-left shadow-lg"
    >
      {problem && <p className="text-xs leading-snug text-destructive">{problem}</p>}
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
          />
          {schedule && goingOn && <p className="text-xs leading-snug text-muted-foreground">{GOING_ON}</p>}
          {why ? (
            <p className="text-xs leading-snug text-destructive">{why}</p>
          ) : (
            schedule && (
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
          onChange={(weight) => change({ weight: Math.round(weight * 100) / 100 })}
        />
      )}
      <BlocksField chip={chip} index={index} />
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

/** A LoRA of the request: its name and weight; a click opens what can be changed of it. */
function Chip({ chip, index }: { chip: LoraChip; index: number }) {
  const entry = useEntry(chip.name)
  const problem = useChipProblem(chip, entry)
  const [open, setOpen] = useState(false)
  const inside = useRef<HTMLDivElement>(null)
  useClosing(open, () => setOpen(false), inside)
  const presets = useStore((state) => state.options?.loraBlocks?.presets)
  const part = chip.blocks ? ` · ${presets?.find((preset) => preset.value === chip.blocks?.toUpperCase())?.label.toLowerCase() ?? t('some blocks')}` : ''
  const shown = (overSteps(chip) ? t('over the steps') : weightText(firstWeight(chip) ?? 1)) + part
  const bad = !!problem || !!scheduleProblem(chip)
  return (
    <div ref={inside} className="relative max-w-full">
      <div
        className={cn(
          'flex h-[26px] max-w-full items-center gap-1 rounded-[13px] border pl-[9px] pr-1 text-xs',
          bad ? 'border-destructive' : 'border-input',
          open && 'bg-accent',
        )}
      >
        <button
          type="button"
          aria-expanded={open}
          aria-label={t('{0} {1}: its weight and trigger words', chip.name, shown)}
          title={problem || undefined}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 items-center gap-1.5 rounded outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
        >
          <span className="truncate font-semibold">{chip.name}</span>
          <span className="shrink-0 tabular-nums text-muted-foreground">{shown}</span>
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" aria-hidden />
        </button>
        <button
          type="button"
          aria-label={t('Remove {0}', chip.name)}
          onClick={() => useStore.getState().removeChip(index)}
          className="flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
        >
          <X className="size-3" aria-hidden />
        </button>
      </div>
      {open && <ChipPopover chip={chip} index={index} />}
    </div>
  )
}

/** The chips of the request, in their order. */
export function ChipList() {
  const chips = useStore((state) => state.request?.loras) ?? NO_CHIPS
  if (!chips.length) return null
  return (
    <ul className="flex flex-wrap gap-1">
      {chips.map((chip, index) => (
        <li key={chip.name} className="max-w-full">
          <Chip chip={chip} index={index} />
        </li>
      ))}
    </ul>
  )
}

/** The block `LoRAs N` of the request panel. LoRAs are picked on their shelf, under LoRAs in the
 *  left list: the line goes there. */
export function LorasBlock({ onAdd }: { onAdd: () => void }) {
  const count = useStore((state) => state.request?.loras?.length ?? 0)
  // The index of the LoRAs is read once: the chips need their trigger words and notes.
  useEffect(() => {
    void useStore
      .getState()
      .readModels('loras')
      .catch(() => undefined)
    void useStore
      .getState()
      .readModels('checkpoints')
      .catch(() => undefined)
  }, [])
  return (
    <section aria-label="LoRAs" className="flex flex-col gap-1.5">
      <BlockOpen label={t('LoRAs')} count={count} action={t('Choose LoRAs')} onClick={onAdd} />
      <ChipList />
    </section>
  )
}
