import { TriangleAlert, X } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { create } from 'zustand'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, SliderField, Switch, ToggleGroup, TEXTAREA } from '@/components/ui/controls'
import { shortSize } from '@/lib/civitai'
import { entryOfCheckpoint, shortName } from '@/lib/loras'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { MergeAbout, MergeRecipe } from '@/types'
import { WordsField } from '@/components/WordsField'
import { t } from '@/lib/i18n'

/* The Merge station (nyxdiffusion/merging.py): checkpoints mixed into one by a share for the whole
 * model or for each block, LoRAs baked into one, a LoRA taken out of the difference of two; each on
 * a tab, its results on one seed beside it before anything is saved (critique 2026-12-22, items
 * 1–7). ComfyUI and the app only (options.merge.can). */

const said = (error: unknown) => (error instanceof Error ? error.message : String(error))
const percent = (value: number) => `${value}%`

const GROUPS: [string, string, (block: string) => boolean][] = [
  [t('Base'), t('The time and class embeddings and the last layers'), (block) => block === 'BASE'],
  [t('In'), t('The blocks that read the picture: its layout and composition'), (block) => block.startsWith('IN')],
  [t('Middle'), t('The middle block: the whole picture at its smallest'), (block) => block === 'M00'],
  [t('Out'), t('The blocks that draw it again: its look, lines, colour and detail'), (block) => block.startsWith('OUT')],
]

type Tab = 'mix' | 'bake' | 'extract'
/** Results on one seed: what each is, and the batch it is in. */
interface Trial {
  tab: Tab
  items: { label: string; sheet: string }[]
}

interface MergeState {
  tab: Tab
  recipe: MergeRecipe
  /** LoRAs left out for now, by name: they stay in the list with their weights. */
  off: string[]
  trials: Trial[]
  name: string
  tuned: string
  base: string
  rank: number
  loraName: string
  set: (changes: Partial<Omit<MergeState, 'set' | 'change'>>) => void
  change: (changes: Partial<MergeRecipe>) => void
}

/** Kept while the page is open, so going to the results and back loses nothing. */
const useMerge = create<MergeState>((set, get) => ({
  tab: 'mix',
  off: [],
  trials: [],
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
      <Select
        label={label}
        value={value}
        onValueChange={onChange}
        items={[
          { value: '', label: t('Choose…') },
          ...(!!value && !choices.includes(value) ? [{ value, label: `${value} ${t('(not here)')}` }] : []),
          ...choices.map((name) => ({ value: name, label: name })),
        ]}
      />
    </Field>
  )
}

/** What is really merged: without the LoRAs that are off, on the baking tab of one checkpoint alone. */
const asked = (recipe: MergeRecipe, off: string[], baking: boolean): MergeRecipe => ({
  ...recipe,
  ...(baking ? { b: '', c: '', method: 'sum' as const, blocks: {}, clip: 0 } : {}),
  loras: recipe.loras.filter((one) => !off.includes(one.name)),
})

const PRECISIONS: Record<string, string> = { f16: 'fp16', bf16: 'bf16', f32: 'fp32', f64: 'fp64' }

/** The engine's word on the checkpoints chosen and the name, asked a moment after the last change. */
function useAbout(models: string[], kind: 'checkpoints' | 'loras', name: string): MergeAbout | null {
  const [about, setAbout] = useState<MergeAbout | null>(null)
  const key = JSON.stringify([models.filter(Boolean), kind, name])
  // A file written since changes the answer: whether the name is taken, and the room.
  const saved = useStore((state) => state.jobs.filter((job) => (job.kind === 'merge_save' || job.kind === 'lora_extract') && job.state === 'done').length)
  useEffect(() => {
    let gone = false
    const [asked] = JSON.parse(key) as [string[]]
    const timer = window.setTimeout(() => {
      api
        .mergeAbout(asked, kind, name)
        .then((answer) => !gone && setAbout(answer))
        .catch(() => !gone && setAbout(null))
    }, 250)
    return () => {
      gone = true
      window.clearTimeout(timer)
    }
  }, [key, kind, name, saved])
  return about
}

/** What the file will be, before it is written: rows of a name and a value, and what is wrong with it. */
function Summary({ rows, warnings }: { rows: [string, string][]; warnings: string[] }) {
  return (
    <div className="flex flex-col gap-1.5 rounded-md border bg-background p-3 text-xs">
      <dl aria-label={t('The file')} className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {rows.filter(([, value]) => value).map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 break-words">{value}</dd>
          </div>
        ))}
      </dl>
      {warnings.map((text) => (
        <p key={text} role="note" className="flex items-start gap-1.5 text-warning">
          <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
          {text}
        </p>
      ))}
    </div>
  )
}

/** The two sides of a merge as one bar in two colours, each with its name and its share. */
function ShareBar({ first, second, share }: { first: string; second: string; share: number }) {
  return (
    <div aria-hidden className="flex flex-col gap-1 text-xs">
      <div className="flex justify-between gap-3">
        <span className="min-w-0 truncate" title={first}>{shortName(first)} <b className="tabular-nums">{100 - share}%</b></span>
        <span className="min-w-0 truncate text-right" title={second}>{shortName(second)} <b className="tabular-nums">{share}%</b></span>
      </div>
      <div className="flex h-2 overflow-hidden rounded-full">
        <span className="bg-chosen" style={{ width: `${100 - share}%` }} />
        <span className="flex-1 bg-muted-foreground" />
      </div>
    </div>
  )
}

function MixForm({ choices, baking }: { choices: string[]; baking: boolean }) {
  const { recipe: kept, off, name, change, set } = useMerge()
  // On the baking tab the rest of the recipe waits untouched for the other tab.
  const recipe = baking ? { ...kept, b: '', c: '', method: 'sum' as const, blocks: {} } : kept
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
  const sent = asked(kept, off, baking)
  const ready = !!recipe.a && (baking ? sent.loras.length > 0 : difference ? !!recipe.b && !!recipe.c : !!recipe.b)
  const checkpoints = useStore((state) => state.models.checkpoints)
  const suggested = recipe.a ? [recipe.a, recipe.b].filter(Boolean).map(shortName).join('-') + (baking ? '-baked' : '') : ''
  const about = useAbout([recipe.a, recipe.b, recipe.c], 'checkpoints', name.trim() || suggested)
  const kindOf = (model: string) => (model && entryOfCheckpoint(model, checkpoints ?? [])?.base) || ''
  const kinds = [...new Set([recipe.a, recipe.b, difference ? recipe.c : ''].map(kindOf).filter(Boolean))]
  const file = about?.files[recipe.a]
  const warnings = [
    kinds.length > 1 && t('These checkpoints are of different kinds ({0}): their weights do not fit each other.', kinds.join(', ')),
    !!about?.taken && t('A file with this name is there already: give another name.'),
    !!file && about?.free != null && about.free < file.size && t('Not enough room on the disk for this file.'),
  ].filter((one): one is string => !!one)
  const shareOf = (value: number) => Math.round(value * 100)
  const setGroup = (test: (block: string) => boolean, value: number) =>
    change({ blocks: { ...recipe.blocks, ...Object.fromEntries(blocks.filter(test).map((block) => [block, value / 100])) } })

  const save = async (called: string) => {
    try {
      const answer = await api.mergeSave(sent, called)
      useStore.setState({ error: '', notice: t('Saving {0}: it takes a minute or two.', answer.file), noticeUndo: null, jobs: [...useStore.getState().jobs, answer.job] })
      void useStore.getState().reloadOptions()
    } catch (error) {
      useStore.setState({ error: said(error), notice: '' })
    }
  }

  return (
    <section aria-label={baking ? t('Bake LoRA') : t('Checkpoint merge')} className="flex flex-col gap-3">
      {!baking && (
        <ToggleGroup
          value={recipe.method}
          onValueChange={(method) => change({ method })}
          items={[
            { value: 'sum', label: t('Weighted sum'), hint: t('Some of the first and some of the second') },
            { value: 'difference', label: t('Add difference'), hint: t('What the second model learned beyond the third, added to the first') },
          ]}
        />
      )}
      <ModelChoice label={baking ? t('Checkpoint') : 'A'} value={recipe.a} choices={choices.filter((one) => one !== recipe.b && one !== recipe.c)} onChange={(a) => change({ a, blocks: {} })} />
      {!baking && <ModelChoice
        label={difference ? t('B: the model to borrow training from') : 'B'}
        value={recipe.b}
        choices={choices.filter((one) => one !== recipe.a && one !== recipe.c)}
        onChange={(b) => change({ b })}
      />}
      {difference && (
        <ModelChoice
          label={t('C: what B was trained from')}
          hint={t('Subtracts its weights from the second model\'s, adding only the second model\'s learned difference')}
          value={recipe.c}
          choices={choices.filter((one) => one !== recipe.a && one !== recipe.b)}
          onChange={(c) => change({ c })}
        />
      )}
      {difference && recipe.a && recipe.b && recipe.c && (
        <p data-formula className="break-words rounded-md bg-sunken px-2.5 py-1.5 font-mono text-xs">
          {shortName(recipe.a)} + ({shortName(recipe.b)} − {shortName(recipe.c)}) × {shareOf(recipe.ratio)}%
        </p>
      )}
      {!baking && !difference && !byBlocks && recipe.a && recipe.b && <ShareBar first={recipe.a} second={recipe.b} share={shareOf(recipe.ratio)} />}
      {!baking && !byBlocks && (
        <SliderField
          label={difference ? t('How much of the difference') : t('Share of B')}
          value={shareOf(recipe.ratio)}
          min={0}
          max={100}
          step={1}
          format={percent}
          onChange={(value) => change({ ratio: value / 100 })}
        />
      )}
      {baking ? null : blocks.length > 0 ? (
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
      {!baking && <SliderField
        label={difference ? t('The text encoder\'s difference') : t('Text encoder: share of B')}
        hint={t('How the prompt is read. 0 keeps the text encoder of A as it is')}
        value={shareOf(recipe.clip)}
        min={0}
        max={100}
        step={1}
        format={percent}
        onChange={(value) => change({ clip: value / 100 })}
      />}
      <Field label={baking ? t('LoRAs') : t('LoRAs baked in')} hint={t('Put into the merged checkpoint for good, at these weights')}>
        <div className="flex flex-col gap-2">
          {recipe.loras.map((one, index) => (
            <div key={one.name} role="group" aria-label={one.name} className="flex items-center gap-2">
              <LoraPicture name={one.name} />
              <div className={cn('min-w-0 flex-1', off.includes(one.name) && 'opacity-50')}>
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
              <Switch
                aria-label={t('Use {0}', one.name)}
                checked={!off.includes(one.name)}
                onCheckedChange={(on) => set({ off: on ? off.filter((entry) => entry !== one.name) : [...off, one.name] })}
              />
              <button
                type="button"
                aria-label={t('Remove {0}', one.name)}
                className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
                onClick={() => {
                  change({ loras: recipe.loras.filter((_, at) => at !== index) })
                  set({ off: off.filter((entry) => entry !== one.name) })
                }}
              >
                <X className="size-3.5" />
              </button>
            </div>
          ))}
          {recipe.loras.length < most && (
            <Select
              label={t('Bake in a LoRA')}
              // A choice is an action: the field goes back to "Add a LoRA…".
              value=""
              onValueChange={(name) => name && change({ loras: [...recipe.loras, { name, weight: 1 }] })}
              items={[
                { value: '', label: t('Add a LoRA…') },
                ...loras.filter((lora) => !recipe.loras.some((one) => one.name === lora)).map((lora) => ({ value: lora, label: lora })),
              ]}
            />
          )}
        </div>
      </Field>
      <div className="flex flex-col gap-2.5 border-t pt-3">
        <Field label={t('Save as a checkpoint')}>
          <div className="flex gap-2">
            <Input
              aria-label={t('The new checkpoint\'s name')}
              placeholder={suggested || t('Its name')}
              value={name}
              onChange={(event) => set({ name: event.target.value })}
              className="h-9"
            />
            <Button
              className="h-9 shrink-0"
              disabled={!ready || busy || warnings.length > 0}
              onClick={() => {
                void save(name.trim() || suggested)
              }}
            >
              {busy ? t('Saving…') : t('Save')}
            </Button>
          </div>
        </Field>
        {recipe.a && (
          <Summary
            rows={[
              [t('Architecture'), kindOf(recipe.a)],
              [t('Precision'), file?.precision ? PRECISIONS[file.precision] ?? file.precision : ''],
              [t('Size'), file?.size ? t('about {0}', shortSize(file.size)) : ''],
              [t('Free on the disk'), about?.free != null ? shortSize(about.free) : ''],
              [t('Folder'), about?.folder ?? ''],
            ]}
            warnings={warnings}
          />
        )}
      </div>
    </section>
  )
}

function ExtractForm({ choices }: { choices: string[] }) {
  const { tuned, base, rank, loraName, set } = useMerge()
  const options = useStore((state) => state.options)
  const busy = useStore((state) => state.jobs.some((job) => job.kind === 'lora_extract' && (job.state === 'waiting' || job.state === 'running')))
  const [low, high] = options?.merge?.ranks ?? [4, 256]
  const chosenRank = rank || options?.merge?.rank || 32
  const ranks = [4, 8, 16, 32, 64, 128, 256].filter((value) => value >= low && value <= high)
  const fallback = tuned ? `${shortName(tuned)}-extracted` : ''
  const about = useAbout([tuned, base], 'loras', loraName.trim() || fallback)
  const size = about?.files[tuned]?.loraSizes[String(chosenRank)]
  const checkpoints = useStore((state) => state.models.checkpoints)
  const kindOf = (model: string) => (model && entryOfCheckpoint(model, checkpoints ?? [])?.base) || ''
  const warnings = [
    !!kindOf(tuned) && !!kindOf(base) && kindOf(tuned) !== kindOf(base) && t('These checkpoints are of different kinds ({0}): their weights do not fit each other.', [kindOf(tuned), kindOf(base)].join(', ')),
    !!about?.taken && t('A file with this name is there already: give another name.'),
    !!size && about?.free != null && about.free < size && t('Not enough room on the disk for this file.'),
  ].filter((one): one is string => !!one)

  const take = async () => {
    try {
      const answer = await api.mergeExtract(tuned, base, chosenRank, loraName.trim() || fallback)
      useStore.setState({ error: '', notice: t('Extracting {0}: it takes a few minutes.', answer.file), noticeUndo: null, jobs: [...useStore.getState().jobs, answer.job] })
      void useStore.getState().reloadOptions()
    } catch (error) {
      useStore.setState({ error: said(error), notice: '' })
    }
  }

  return (
    <section aria-label={t('Extract LoRA')} className="flex flex-col gap-3">
      <ModelChoice label={t('The checkpoint that was trained')} value={tuned} choices={choices.filter((one) => one !== base)} onChange={(value) => set({ tuned: value })} />
      <ModelChoice label={t('The checkpoint it was trained from')} value={base} choices={choices.filter((one) => one !== tuned)} onChange={(value) => set({ base: value })} />
      <Field label={t('Rank')} value={size ? t('about {0}', shortSize(size)) : undefined}>
        <ToggleGroup value={String(chosenRank)} onValueChange={(value) => set({ rank: Number(value) })} items={ranks.map((value) => ({ value: String(value), label: String(value) }))} />
        <p className="text-xs text-muted-foreground">{t('16–32 suits a style or a character; 64 and more only when details get lost.')}</p>
      </Field>
      <Field label={t('Its name')}>
        <div className="flex gap-2">
          <Input aria-label={t('The LoRA\'s name')} placeholder={fallback || t('Its name')} value={loraName} onChange={(event) => set({ loraName: event.target.value })} className="h-9" />
          <Button className="h-9 shrink-0" disabled={!tuned || !base || busy || warnings.length > 0} onClick={() => void take()}>
            {busy ? t('Extracting…') : t('Extract')}
          </Button>
        </div>
      </Field>
      {tuned && <Summary rows={[[t('Size'), size ? t('about {0}', shortSize(size)) : ''], [t('Free on the disk'), about?.free != null ? shortSize(about.free) : ''], [t('Folder'), about?.folder ?? '']]} warnings={warnings} />}
    </section>
  )
}

/** The picture of a LoRA, when it has one. */
function LoraPicture({ name }: { name: string }) {
  const entry = useStore((state) => state.models.loras?.find((one) => one.name === name || one.file.replace(/\\/g, '/').replace(/\.[^./]+$/, '').split('/').pop() === name))
  return (
    <span className="size-10 shrink-0 overflow-hidden rounded bg-secondary" aria-hidden>
      {entry?.picture && <img src={api.modelPictureUrl('loras', entry.file)} alt="" loading="lazy" decoding="async" className="size-full object-cover" />}
    </span>
  )
}

/** The results of a tab: rows of pictures on one seed, the newest row first. */
function Trials({ tab, children }: { tab: Tab; children: ReactNode }) {
  const trials = useMerge((state) => state.trials)
  const sheets = useStore((state) => state.sheets)
  const jobs = useStore((state) => state.jobs)
  const prompt = useStore((state) => state.request?.prompt ?? '')
  const styles = useStore((state) => state.request?.cards.length ?? 0)
  const rows = trials.filter((one) => one.tab === tab)
  return (
    <section aria-label={t('Comparison on one seed')} className="scroll-thin flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
      <div className="flex flex-wrap items-center gap-2">
        {children}
        <span className="text-xs text-muted-foreground">{t('With the prompt and settings of Generate; nothing is saved.')}</span>
      </div>
      <label className="flex flex-col gap-1">
        <span className="text-xs text-muted-foreground">
          {t('Prompt')}
          {styles > 0 && ` · ${t('and {0} {0|style|styles} chosen in Generate', styles)}`}
        </span>
        <WordsField rows={2} className={TEXTAREA} value={prompt} placeholder={t('What the comparison pictures show, e.g. {0}', '1girl, city street')} onChange={(text) => useStore.getState().setRequest({ prompt: text })} />
      </label>
      {rows.length === 0 && <p className="m-auto max-w-sm text-center text-sm text-muted-foreground">{t('The results stand here side by side, on one seed.')}</p>}
      {rows.map((row) => {
        const ids = row.items.map((item) => sheets.find((sheet) => sheet.id === item.sheet)?.pictures[0]?.id)
        const made = ids.filter((id): id is string => !!id)
        return (
          <div key={row.items[0].sheet} role="group" aria-label={row.items.map((item) => item.label).join(' · ')} className="grid gap-3" style={{ gridTemplateColumns: `repeat(${row.items.length}, minmax(0, 1fr))` }}>
            {row.items.map((item, at) => {
              const id = ids[at]
              const job = jobs.find((one) => one.sheet === item.sheet)
              return (
                <figure key={item.sheet} className="flex min-w-0 flex-col gap-1.5">
                  {id ? (
                    <button
                      type="button"
                      aria-label={t('Open {0}', item.label)}
                      className="overflow-hidden rounded-lg bg-secondary outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
                      onClick={() => useStore.getState().view({ ids: made, index: made.indexOf(id), beside: null })}
                    >
                      <img src={api.imageUrl(id, 'full')} alt="" className="block h-auto w-full" />
                    </button>
                  ) : (
                    <div className="flex aspect-square items-center justify-center rounded-lg bg-secondary text-xs text-muted-foreground">
                      {job?.state === 'failed' ? t('Failed') : job?.state === 'running' ? `${Math.round(job.progress * 100)}%` : job?.state === 'cancelled' ? t('cancelled') : t('waiting')}
                    </div>
                  )}
                  <figcaption className="truncate text-center text-xs font-semibold" title={item.label}>{item.label}</figcaption>
                </figure>
              )
            })}
          </div>
        )
      })}
    </section>
  )
}

/** Ask for the pictures of a row, and put it first among the results. */
async function tryRow(tab: Tab, asked: { label: string; of: MergeRecipe | string }[]) {
  const sheets = await useStore.getState().tryBeside(asked.map((one) => one.of))
  if (!sheets.length) return
  const { trials, set } = useMerge.getState()
  set({ trials: [{ tab, items: sheets.map((sheet, at) => ({ label: asked[at].label, sheet })) }, ...trials].slice(0, 12) })
}

const RATIOS = [0.25, 0.5, 0.75]

export function MergeView() {
  const options = useStore((state) => state.options)
  const jobs = useStore((state) => state.jobs)
  const { tab, recipe, off, tuned, base, set } = useMerge()
  useEffect(() => {
    const { readModels } = useStore.getState()
    for (const kind of ['checkpoints', 'loras'] as const) void readModels(kind).catch(() => undefined)
  }, [])
  // Checkpoints of the A1111 family's kind: the families loaded in parts are not merged.
  const choices = useMemo(() => (options?.models ?? []).filter((name) => !options?.modelDefaults?.[name]?.family), [options])
  if (!options?.merge?.can) {
    return <p className="m-auto max-w-md text-center text-sm text-muted-foreground">{t('Checkpoints are merged in ComfyUI and in the app.')}</p>
  }
  const alone = choices.length < 2
  const mix = asked(recipe, off, tab === 'bake')
  const mixReady = tab === 'bake' ? !!mix.a && mix.loras.length > 0 : !!mix.a && !!mix.b && (mix.method === 'sum' || !!mix.c)
  // The LoRA taken out last of these two, tried on what it was taken out against.
  const taken = jobs.filter((job) => job.kind === 'lora_extract' && job.state === 'done' && job.notes?.file).at(-1)?.notes?.file
  const lora = taken && (options.loras ?? []).find((name) => name.replace(/\\/g, '/').split('/').pop() === taken.replace(/\\/g, '/').split('/').pop()?.replace(/\.safetensors$/i, ''))
  const tabs: { id: Tab; label: string }[] = [
    { id: 'mix', label: t('Checkpoint merge') },
    { id: 'bake', label: t('Bake LoRA') },
    { id: 'extract', label: t('Extract LoRA') },
  ]
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div role="tablist" aria-label={t('Merge')} className="flex h-10 shrink-0 items-end gap-1 border-b px-3">
        {tabs.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => set({ tab: id })}
            className={cn(
              '-mb-px flex h-9 items-center border-b-2 px-3 text-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
              tab === id ? 'border-chosen font-semibold' : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="flex min-h-0 flex-1">
        <aside className="scroll-thin w-[400px] shrink-0 overflow-y-auto border-r p-4">
          {alone && tab !== 'bake' ? (
            <div className="flex flex-col items-start gap-3 text-sm">
              <p>{choices.length ? t('Only one checkpoint is here: two are needed.') : t('No checkpoint that can be merged is here.')}</p>
              <Button variant="outline" onClick={() => useStore.getState().goTo('civitai')}>{t('Open the Catalog')}</Button>
              {choices.length > 0 && <p className="text-xs text-muted-foreground">{t('Baking a LoRA into one checkpoint works already.')}</p>}
            </div>
          ) : tab === 'extract' ? (
            <ExtractForm choices={choices} />
          ) : (
            <MixForm key={tab} choices={choices} baking={tab === 'bake'} />
          )}
        </aside>
        <Trials tab={tab}>
          {tab === 'extract' ? (
            <Button
              disabled={!lora || !tuned || !base}
              title={t('The starting checkpoint, the same with the extracted LoRA, and the trained one')}
              onClick={() =>
                void tryRow('extract', [
                  { label: shortName(base), of: base },
                  { label: `+ ${lora}`, of: { a: base, b: '', c: '', method: 'sum', ratio: 0.5, blocks: {}, clip: 0, loras: [{ name: lora!, weight: 1 }] } },
                  { label: shortName(tuned), of: tuned },
                ])
              }
            >
              {t('Compare the extracted LoRA')}</Button>
          ) : (
            <>
              <Button
                disabled={!mixReady}
                onClick={() =>
                  void tryRow(tab, [
                    { label: shortName(mix.a), of: mix.a },
                    { label: tab === 'bake' ? t('With the LoRAs') : t('Merge'), of: mix },
                    ...(mix.b ? [{ label: shortName(mix.b), of: mix.b }] : []),
                  ])
                }
              >
                {tab === 'bake' ? t('Compare before and after') : t('Compare A · merge · B')}</Button>
              {tab === 'mix' && (
                <Button
                  variant="outline"
                  disabled={!mixReady || Object.keys(mix.blocks).length > 0}
                  title={Object.keys(mix.blocks).length > 0 ? t('Not by blocks: each has a share of its own') : undefined}
                  onClick={() => void tryRow('mix', RATIOS.map((ratio) => ({ label: `${ratio * 100}%`, of: { ...mix, ratio } })))}
                >
                  {t('Compare 25 · 50 · 75%')}</Button>
              )}
              <Button variant="outline" disabled={!mixReady} title={t('Hires fix of these pictures uses the same merge.')} onClick={() => void useStore.getState().trySheet(mix)}>
                {t('Generate with it')}</Button>
            </>
          )}
        </Trials>
      </div>
    </div>
  )
}
