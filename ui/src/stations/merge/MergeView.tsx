import { X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { create } from 'zustand'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Field, Input, SliderField, Switch, ToggleGroup } from '@/components/ui/controls'
import { shortName } from '@/lib/loras'
import { useStore } from '@/store'
import type { MergeRecipe } from '@/types'
import { t } from '@/lib/i18n'

/* The Merge station (nyxdiffusion/merging.py): checkpoints mixed into one by a share for the whole
 * model or for each block, LoRAs baked in, tried on a sheet before it is saved; and a LoRA taken
 * out of the difference of two checkpoints. ComfyUI and the app only (options.merge.can). */

const FIELD =
  'h-8 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60'
const said = (error: unknown) => (error instanceof Error ? error.message : String(error))
const percent = (value: number) => `${value}%`

const GROUPS: [string, string, (block: string) => boolean][] = [
  [t('Base'), t('The time and class embeddings and the last layers'), (block) => block === 'BASE'],
  [t('In'), t('The blocks that read the picture: its layout and composition'), (block) => block.startsWith('IN')],
  [t('Middle'), t('The middle block: the whole picture at its smallest'), (block) => block === 'M00'],
  [t('Out'), t('The blocks that draw it again: its look, lines, colour and detail'), (block) => block.startsWith('OUT')],
]

interface MergeState {
  recipe: MergeRecipe
  name: string
  tuned: string
  base: string
  rank: number
  loraName: string
  set: (changes: Partial<Omit<MergeState, 'set' | 'change'>>) => void
  change: (changes: Partial<MergeRecipe>) => void
}

/** Kept while the page is open, so going to Pick for a trial sheet and back loses nothing. */
const useMerge = create<MergeState>((set, get) => ({
  recipe: { a: '', b: '', c: '', method: 'sum', ratio: 0.5, blocks: {}, clip: 0, loras: [] },
  name: '',
  tuned: '',
  base: '',
  rank: 0,
  loraName: '',
  set: (changes) => set(changes),
  change: (changes) => set({ recipe: { ...get().recipe, ...changes } }),
}))

/** The share of a group of blocks: the mean of its blocks. */
const groupShare = (recipe: MergeRecipe, blocks: string[]) =>
  blocks.length ? blocks.reduce((sum, block) => sum + (recipe.blocks[block] ?? recipe.ratio), 0) / blocks.length : recipe.ratio

/** The shares of a preset: every block at the whole share, or the second's look (its Out blocks
 * whole, its In blocks none) or its composition (the other way round); the middle half way. */
function preset(blocks: string[], ratio: number, kind: 'even' | 'look' | 'layout'): Record<string, number> {
  const of = (block: string) => {
    if (kind === 'even') return ratio
    if (block === 'M00') return 0.5
    if (block === 'BASE') return 0
    return block.startsWith('OUT') === (kind === 'look') ? 1 : 0
  }
  return Object.fromEntries(blocks.map((block) => [block, of(block)]))
}

function ModelChoice({ label, value, choices, onChange, hint }: { label: string; value: string; choices: string[]; onChange: (value: string) => void; hint?: string }) {
  return (
    <Field label={label} hint={hint}>
      <select aria-label={label} className={FIELD} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">{t('Choose…')}</option>
        {!!value && !choices.includes(value) && <option value={value}>{value} {' '}{t('(not here)')}</option>}
        {choices.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
    </Field>
  )
}

function MixCard({ choices }: { choices: string[] }) {
  const { recipe, name, change, set } = useMerge()
  const options = useStore((state) => state.options)
  const busy = useStore((state) => state.jobs.some((job) => job.kind === 'merge_save' && (job.state === 'waiting' || job.state === 'running')))
  const [blocks, setBlocks] = useState<string[]>([])
  const [each, setEach] = useState(false)
  const loras = options?.loras ?? []
  const most = options?.merge?.mostLoras ?? 8
  const [low, high] = options?.merge?.loraWeights ?? [-2, 2]
  const byBlocks = Object.keys(recipe.blocks).length > 0
  const difference = recipe.method === 'difference'

  useEffect(() => {
    if (!recipe.a) return setBlocks([])
    let gone = false
    api
      .mergeBlocks(recipe.a)
      .then((answer) => !gone && setBlocks(answer.blocks))
      .catch(() => !gone && setBlocks([]))
    return () => {
      gone = true
    }
  }, [recipe.a])

  // A LoRA may be baked into the first checkpoint alone.
  const ready = !!recipe.a && (difference ? !!recipe.b && !!recipe.c : !!recipe.b || recipe.loras.length > 0)
  const shareOf = (value: number) => Math.round(value * 100)
  const setGroup = (test: (block: string) => boolean, value: number) =>
    change({ blocks: { ...recipe.blocks, ...Object.fromEntries(blocks.filter(test).map((block) => [block, value / 100])) } })

  const save = async (called: string) => {
    try {
      const answer = await api.mergeSave(recipe, called)
      useStore.setState({ error: '', notice: t('Saving {0}: it takes a minute or two.', answer.file), noticeUndo: null, jobs: [...useStore.getState().jobs, answer.job] })
      void useStore.getState().reloadOptions()
    } catch (error) {
      useStore.setState({ error: said(error), notice: '' })
    }
  }

  return (
    <section aria-label={t('Mix checkpoints')} className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <div>
        <h2 className="text-sm font-bold">{t('Mix checkpoints')}</h2>
        <p className="mt-0.5 text-xs leading-snug text-muted-foreground">
          {t('Two or three checkpoints of one kind made into one. Try it on a sheet first: nothing is written until you save it.')}</p>
      </div>
      <ToggleGroup
        value={recipe.method}
        onValueChange={(method) => change({ method })}
        items={[
          { value: 'sum', label: t('Weighted sum'), hint: t('Some of the first and some of the second') },
          { value: 'difference', label: t('Add difference'), hint: t('What the second learned beyond the third, added to the first') },
        ]}
      />
      <ModelChoice label={t('First checkpoint, the base')} value={recipe.a} choices={choices.filter((one) => one !== recipe.b && one !== recipe.c)} onChange={(a) => change({ a, blocks: {} })} />
      <ModelChoice
        label={difference ? t('Second: the one whose training is taken') : t('Second checkpoint (none: only LoRAs baked in)')}
        value={recipe.b}
        choices={choices.filter((one) => one !== recipe.a && one !== recipe.c)}
        onChange={(b) => change({ b })}
      />
      {difference && (
        <ModelChoice
          label={t('Third: what the second was trained from')}
          hint={t('Its weights are taken away from the second\'s, so only what the second learned is added')}
          value={recipe.c}
          choices={choices.filter((one) => one !== recipe.a && one !== recipe.b)}
          onChange={(c) => change({ c })}
        />
      )}
      {!byBlocks && (
        <SliderField
          label={difference ? t('How much of the difference') : t('Share of the second')}
          value={shareOf(recipe.ratio)}
          min={0}
          max={100}
          step={1}
          format={percent}
          onChange={(value) => change({ ratio: value / 100 })}
        />
      )}
      {blocks.length > 0 ? (
        <div className="flex flex-col gap-2.5 rounded-md border bg-background p-3">
          <label className="flex items-center justify-between gap-2 text-xs">
            <span title={t('A share of its own for each part of the model')}>{t('By blocks')}</span>
            <Switch
              aria-label={t('By blocks')}
              checked={byBlocks}
              onCheckedChange={(on) => change({ blocks: on ? preset(blocks, recipe.ratio, 'even') : {} })}
            />
          </label>
          {byBlocks && (
            <>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ['look', t('The second\'s look, the first\'s composition')],
                    ['layout', t('The first\'s look, the second\'s composition')],
                    ['even', t('Every block the same')],
                  ] as const
                ).map(([kind, label]) => (
                  <Button key={kind} variant="outline" className="h-7 px-2 text-xs" onClick={() => change({ blocks: preset(blocks, recipe.ratio, kind) })}>
                    {label}
                  </Button>
                ))}
              </div>
              {GROUPS.map(([label, hint, test]) =>
                blocks.some(test) ? (
                  <SliderField
                    key={label}
                    label={label}
                    hint={hint}
                    value={shareOf(groupShare(recipe, blocks.filter(test)))}
                    min={0}
                    max={100}
                    step={1}
                    format={percent}
                    onChange={(value) => setGroup(test, value)}
                  />
                ) : null,
              )}
              <button type="button" className="self-start text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" onClick={() => setEach(!each)}>
                {each ? t('Hide each block') : t('Each block…')}
              </button>
              {each && (
                <div className="grid gap-x-4 gap-y-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))' }}>
                  {blocks.map((block) => (
                    <SliderField
                      key={block}
                      label={block}
                      value={shareOf(recipe.blocks[block] ?? recipe.ratio)}
                      min={0}
                      max={100}
                      step={1}
                      format={percent}
                      onChange={(value) => change({ blocks: { ...recipe.blocks, [block]: value / 100 } })}
                    />
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        recipe.a && <p className="text-xs text-muted-foreground">{t('This checkpoint is mixed as a whole: its blocks cannot be told apart.')}</p>
      )}
      <SliderField
        label={difference ? t('The text encoder\'s difference') : t('Share of the second\'s text encoder')}
        hint={t('How the words are read. 0 keeps the first checkpoint\'s text encoder as it is')}
        value={shareOf(recipe.clip)}
        min={0}
        max={100}
        step={1}
        format={percent}
        onChange={(value) => change({ clip: value / 100 })}
      />
      <Field label={t('LoRAs baked in')} hint={t('Put into the merged checkpoint for good, at these weights')}>
        <div className="flex flex-col gap-2">
          {recipe.loras.map((one, index) => (
            <div key={one.name} className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <SliderField
                  label={one.name}
                  value={one.weight}
                  min={low}
                  max={high}
                  step={0.05}
                  format={(value) => value.toFixed(2)}
                  onChange={(weight) => change({ loras: recipe.loras.map((entry, at) => (at === index ? { ...entry, weight } : entry)) })}
                />
              </div>
              <button
                type="button"
                aria-label={t('Take {0} out', one.name)}
                className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
                onClick={() => change({ loras: recipe.loras.filter((_, at) => at !== index) })}
              >
                <X className="size-3.5" />
              </button>
            </div>
          ))}
          {recipe.loras.length < most && (
            <select
              aria-label={t('Bake in a LoRA')}
              className={FIELD}
              value=""
              onChange={(event) => event.target.value && change({ loras: [...recipe.loras, { name: event.target.value, weight: 1 }] })}
            >
              <option value="">{t('Add a LoRA…')}</option>
              {loras
                .filter((lora) => !recipe.loras.some((one) => one.name === lora))
                .map((lora) => (
                  <option key={lora} value={lora}>
                    {lora}
                  </option>
                ))}
            </select>
          )}
        </div>
      </Field>
      <div className="flex flex-col gap-2 border-t pt-3">
        <Button className="h-9" variant="outline" disabled={!ready} onClick={() => void useStore.getState().trySheet(recipe)}>
          {t('Try on a sheet')}</Button>
        <p className="text-xs leading-snug text-muted-foreground">
          {t('A sheet of the request on Compose, made on this merge. Its pictures remember the merge, so finishing them uses it too.')}</p>
        <Field label={t('Save as a checkpoint')}>
          <div className="flex gap-2">
            <Input
              aria-label={t('The new checkpoint\'s name')}
              placeholder={recipe.a ? [recipe.a, recipe.b].filter(Boolean).map(shortName).join('-') : t('Its name')}
              value={name}
              onChange={(event) => set({ name: event.target.value })}
              className="h-9"
            />
            <Button
              className="h-9 shrink-0"
              disabled={!ready || busy}
              onClick={() => {
                const called = name.trim() || [recipe.a, recipe.b].filter(Boolean).map(shortName).join('-') + (recipe.b ? '' : '-baked')
                set({ name: called })
                void save(called)
              }}
            >
              {busy ? t('Saving…') : t('Save')}
            </Button>
          </div>
        </Field>
        <p className="text-xs leading-snug text-muted-foreground">
          {t('Written to the')}{' '}{options?.merge?.folder ?? t('NyxDiffusion')} {' '}{t('folder among the checkpoints, with a note beside it of how it was made.')}</p>
      </div>
    </section>
  )
}

function ExtractCard({ choices }: { choices: string[] }) {
  const { tuned, base, rank, loraName, set } = useMerge()
  const options = useStore((state) => state.options)
  const busy = useStore((state) => state.jobs.some((job) => job.kind === 'lora_extract' && (job.state === 'waiting' || job.state === 'running')))
  const [low, high] = options?.merge?.ranks ?? [4, 256]
  const chosenRank = rank || options?.merge?.rank || 32
  const ranks = [4, 8, 16, 32, 64, 128, 256].filter((value) => value >= low && value <= high)
  const fallback = tuned ? `${shortName(tuned)}-extracted` : ''

  const take = async () => {
    try {
      const answer = await api.mergeExtract(tuned, base, chosenRank, loraName.trim() || fallback)
      useStore.setState({ error: '', notice: t('Taking out {0}: it takes a few minutes.', answer.file), noticeUndo: null, jobs: [...useStore.getState().jobs, answer.job] })
      void useStore.getState().reloadOptions()
    } catch (error) {
      useStore.setState({ error: said(error), notice: '' })
    }
  }

  return (
    <section aria-label={t('Take a LoRA out')} className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <div>
        <h2 className="text-sm font-bold">{t('Take a LoRA out')}</h2>
        <p className="mt-0.5 text-xs leading-snug text-muted-foreground">
          {t('What a checkpoint learned beyond the one it was trained from, as a LoRA you can put on other checkpoints of that kind.')}</p>
      </div>
      <ModelChoice label={t('The checkpoint that was trained')} value={tuned} choices={choices.filter((one) => one !== base)} onChange={(value) => set({ tuned: value })} />
      <ModelChoice label={t('The checkpoint it was trained from')} value={base} choices={choices.filter((one) => one !== tuned)} onChange={(value) => set({ base: value })} />
      <Field label={t('Rank')} hint={t('How much of the difference the LoRA can hold: higher is closer and larger')}>
        <ToggleGroup value={String(chosenRank)} onValueChange={(value) => set({ rank: Number(value) })} items={ranks.map((value) => ({ value: String(value), label: String(value) }))} />
      </Field>
      <Field label={t('Its name')}>
        <div className="flex gap-2">
          <Input aria-label={t('The LoRA\'s name')} placeholder={fallback || t('Its name')} value={loraName} onChange={(event) => set({ loraName: event.target.value })} className="h-9" />
          <Button className="h-9 shrink-0" disabled={!tuned || !base || busy} onClick={() => void take()}>
            {busy ? t('Taking out…') : t('Take out')}
          </Button>
        </div>
      </Field>
      <p className="text-xs leading-snug text-muted-foreground">
        {t('Written to the')}{' '}{options?.merge?.folder ?? t('NyxDiffusion')} {' '}{t('folder among the LoRAs. It works in the A1111 family and ComfyUI.')}</p>
    </section>
  )
}

export function MergeView() {
  const options = useStore((state) => state.options)
  // Checkpoints of the A1111 family's kind: the families loaded in parts are not merged.
  const choices = (options?.models ?? []).filter((name) => !options?.modelDefaults?.[name]?.family)
  if (!options?.merge?.can) {
    return <p className="m-auto max-w-md text-center text-sm text-muted-foreground">{t('Checkpoints are merged in ComfyUI and in the app.')}</p>
  }
  return (
    <main className="scroll-thin min-h-0 min-w-0 flex-1 overflow-y-auto px-4 pb-6 pt-4">
      <div className="mx-auto grid max-w-5xl items-start gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))' }}>
        <MixCard choices={choices} />
        <ExtractCard choices={choices} />
      </div>
    </main>
  )
}
