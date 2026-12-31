import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Popover } from 'radix-ui'
import { ChevronRight, ImageOff, TriangleAlert, X } from 'lucide-react'
import { create } from 'zustand'

import { api } from '@/api'
import { BatchMenu } from '@/components/BatchMenu'
import { goingWords, oldestTrial, PinButton } from '@/components/Sheet'
import { WordsField } from '@/components/WordsField'
import { Button, FOCUS } from '@/components/ui/button'
import { Field, Input, Select, Slider, SliderField, Switch, TEXTAREA, ToggleGroup } from '@/components/ui/controls'
import { SearchField } from '@/components/ui/search'
import { shortSize } from '@/lib/civitai'
import { holding } from '@/lib/found'
import { t } from '@/lib/i18n'
import { ANIMA_KINDS, animaNote, entryOfCheckpoint, loraNameOf, shortName } from '@/lib/loras'
import { predictionWords } from '@/lib/sampling'
import { cn } from '@/lib/utils'
import { placeIn } from '@/lib/toolJob'
import { useStore } from '@/store'
import type { BakedLora, MergeAbout, MergeRecipe, ModelEntry, Options } from '@/types'

/* The Merge station (nyxdiffusion/merging.py): checkpoints mixed into one by a share for the whole
 * model or for each block, LoRAs baked into one, a LoRA taken out of the difference of two. First
 * the task, then the models as tiles with the share between them, then pictures of what comes out
 * on one seed; at the right the file that is saved. ComfyUI and the app only (options.merge.can). */

const said = (error: unknown) => (error instanceof Error ? error.message : String(error))
const percent = (value: number) => `${value}%`
const shareOf = (value: number) => Math.round(value * 100)

const GROUPS: [string, string, (block: string) => boolean][] = [
  [t('Base'), t('The time and class embeddings and the last layers'), (block) => block === 'BASE'],
  [t('In'), t('The blocks that read the picture: its layout and composition'), (block) => block.startsWith('IN')],
  [t('Middle'), t('The middle block: the whole picture at its smallest'), (block) => block === 'M00'],
  [t('Out'), t('The blocks that draw it again: its look, lines, colour and detail'), (block) => block.startsWith('OUT')],
]

type Tab = 'mix' | 'bake' | 'extract'
/** Results on one seed: what each is, the share it was made at; they are one batch. */
interface Trial {
  tab: Tab
  sheet: string
  items: { label: string; ratio?: number }[]
}

interface MergeState {
  tab: Tab
  recipe: MergeRecipe
  /** The Anima model LoRAs are baked into, and those LoRAs: it is no part of a mix, so it is kept
   * apart; '' when the checkpoint of the recipe is baked into. */
  anima: string
  animaLoras: BakedLora[]
  /** That model when its file is of packed numbers: nothing is baked into it. */
  packed: string
  /** LoRAs left out for now, by name: they stay in the list with their weights. */
  off: string[]
  trials: Trial[]
  name: string
  /** Where the file goes in the models folder, and in what precision ('' the usual one). */
  folder: string
  precision: string
  tuned: string
  base: string
  rank: number
  loraName: string
  loraFolder: string
  /** The folded parts of the form that are open. */
  opened: string[]
  set: (changes: Partial<Omit<MergeState, 'set' | 'change'>>) => void
  change: (changes: Partial<MergeRecipe>) => void
}

const OWN_FOLDER = 'NyxDiffusion'
/** Kept while the page is open, so going to the results and back loses nothing. */
const useMerge = create<MergeState>((set, get) => ({
  tab: 'mix',
  off: [],
  trials: [],
  recipe: { a: '', b: '', c: '', method: 'sum', ratio: 0.5, blocks: {}, clip: 0, loras: [] },
  anima: '',
  animaLoras: [],
  packed: '',
  name: '',
  folder: OWN_FOLDER,
  precision: '',
  tuned: '',
  base: '',
  rank: 0,
  loraName: '',
  loraFolder: OWN_FOLDER,
  opened: [],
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

/** What is really merged: without the LoRAs that are off, on the baking tab of one checkpoint alone. */
const asked = ({ recipe, anima, animaLoras, off }: Pick<MergeState, 'recipe' | 'anima' | 'animaLoras' | 'off'>, baking: boolean): MergeRecipe => ({
  ...recipe,
  ...(baking ? { a: anima || recipe.a, b: '', c: '', method: 'sum' as const, blocks: {}, clip: 0 } : {}),
  loras: (baking && anima ? animaLoras : recipe.loras).filter((one) => !off.includes(one.name)),
})

const isAnima = (options: Options | null, model: string) => options?.modelDefaults?.[model]?.family === 'anima'
/** A file of packed numbers alone: nothing is baked into it. */
const isGguf = (model: string) => /\.gguf$/i.test(model)
/** The precisions a file can be baked into, as its header names them. */
const PLAIN = ['f16', 'bf16', 'f32', 'f64']
const PACKED = t('LoRAs are baked into a file in bf16, fp16 or fp32. This one is packed smaller: take the full file of the same model.')

/** The precisions a file is saved in, and the bytes a number takes in each. */
const PRECISIONS = [
  { value: 'fp16', label: 'fp16', hint: t('The usual one: half the size, the same pictures') },
  { value: 'bf16', label: 'bf16', hint: t('As large as fp16; the newer models are trained in it') },
  { value: 'fp32', label: 'fp32', hint: t('Twice the size, and no better pictures; for further training') },
]
const BYTES: Record<string, number> = { f16: 2, bf16: 2, f32: 4, f64: 8, fp16: 2, fp32: 4 }

/** The engine's word on the checkpoints chosen and the name, asked a moment after the last change. */
function useAbout(models: string[], kind: 'checkpoints' | 'loras', name: string, folder: string, loras: string[] = []): MergeAbout | null {
  const [about, setAbout] = useState<MergeAbout | null>(null)
  const key = JSON.stringify([models.filter(Boolean), loras, kind, name, folder])
  // A file written since changes the answer: whether the name is taken, and the room.
  const saved = useStore((state) => state.jobs.filter((job) => (job.kind === 'merge_save' || job.kind === 'lora_extract') && job.state === 'done').length)
  useEffect(() => {
    let gone = false
    const [asked, baked] = JSON.parse(key) as [string[], string[]]
    const timer = window.setTimeout(() => {
      api
        .mergeAbout(asked, kind, name, folder, baked)
        .then((answer) => !gone && setAbout(answer))
        .catch(() => !gone && setAbout(null))
    }, 250)
    return () => {
      gone = true
      window.clearTimeout(timer)
    }
  }, [key, kind, name, folder, saved])
  return about
}

/** The picture of a checkpoint, or a sign that it has none. */
function Preview({ name, small }: { name: string; small?: boolean }) {
  const entry = useStore((state) => (name ? entryOfCheckpoint(name, state.models.checkpoints ?? []) : undefined))
  if (entry?.picture) return <img src={api.modelPictureUrl('checkpoints', entry.file)} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
  return (
    <span className="flex size-full items-center justify-center text-faint">
      <ImageOff className={small ? 'size-4' : 'size-6'} aria-hidden />
    </span>
  )
}

/** A checkpoint of the merge as a tile: its picture, name, family and size. Pressed, it opens the
 * list to choose from. `sign`: A, B or C. */
function ModelTile({ label, sign, value, choices, onChange, hint }: { label: string; sign?: string; value: string; choices: string[]; onChange: (value: string) => void; hint?: string }) {
  const entries = useStore((state) => state.models.checkpoints)
  const [open, setOpen] = useState(false)
  const [find, setFind] = useState('')
  const factsOf = (name: string) => {
    const entry = entryOfCheckpoint(name, entries ?? [])
    return [entry?.base, entry?.size ? shortSize(entry.size) : ''].filter(Boolean).join(' · ')
  }
  const missing = !!value && !choices.includes(value)
  const shown = holding(choices, find, (name) => `${name} ${factsOf(name)}`)
  return (
    <Popover.Root open={open} onOpenChange={(next) => (setOpen(next), next && setFind(''))}>
      <Popover.Trigger
        aria-label={`${label}: ${value ? shortName(value) : t('Choose…')}`}
        title={hint ?? (value || undefined)}
        className={cn('relative flex w-full min-w-0 flex-col overflow-hidden rounded-panel border bg-raised text-left shadow-elevation-1 hover:border-foreground/40 hover:bg-accent', !value && 'border-dashed', FOCUS)}
      >
        <span className="relative block aspect-[16/10] w-full overflow-hidden bg-secondary">
          {value ? <Preview name={value} /> : <span className="flex size-full items-center justify-center px-3 text-center text-sm font-semibold">{t('Choose a checkpoint')}</span>}
          {sign && <span aria-hidden className="absolute left-1.5 top-1.5 flex size-6 items-center justify-center rounded bg-[hsl(var(--canvas)/0.85)] text-xs font-semibold">{sign}</span>}
        </span>
        <span className="flex min-w-0 flex-col gap-0.5 px-2.5 py-2">
          <span className={cn('text-sm', value ? 'truncate font-semibold' : 'line-clamp-2 text-muted-foreground')}>{value ? shortName(value) : label}</span>
          <span className={cn('min-h-[1lh] text-2xs', value ? 'truncate' : 'line-clamp-3', missing ? 'text-warning' : 'text-muted-foreground')}>
            {missing ? t('(not here)') : [value && factsOf(value), value && t('change')].filter(Boolean).join(' · ') || hint}
          </span>
        </span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={4} aria-label={label} className="z-50 flex w-80 flex-col gap-1.5 rounded-lg border bg-popover p-2 text-popover-foreground shadow-elevation-3 outline-none">
          <SearchField autoFocus value={find} onChange={setFind} aria-label={t('Find a checkpoint')} placeholder={t('Find a checkpoint')} />
          {!shown.length && <p className="px-2 py-1.5 text-xs text-muted-foreground">{t('Nothing matches.')}</p>}
          <ul aria-label={label} className="scroll-thin flex max-h-[min(400px,50vh)] flex-col overflow-y-auto">
            {shown.map((name) => (
              <li key={name}>
                <button
                  type="button"
                  aria-label={name}
                  aria-pressed={name === value}
                  title={name}
                  onClick={() => {
                    onChange(name)
                    setOpen(false)
                  }}
                  className={cn('flex w-full items-center gap-2.5 rounded px-2 py-1.5 text-left hover:bg-accent', name === value && 'bg-chosen-soft', FOCUS)}
                >
                  <span className="size-10 shrink-0 overflow-hidden rounded bg-secondary"><Preview name={name} small /></span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm">{shortName(name)}</span>
                    <span className="truncate text-2xs text-muted-foreground">{factsOf(name)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** A part of the form that is folded until it is wanted; its state is said beside its name. */
function Part({ id, title, state, children }: { id: string; title: string; state: string; children: ReactNode }) {
  const opened = useMerge((all) => all.opened)
  const open = opened.includes(id)
  return (
    <section aria-label={title}>
      <button type="button" aria-expanded={open} onClick={() => useMerge.getState().set({ opened: open ? opened.filter((one) => one !== id) : [...opened, id] })} className={cn('-mx-1.5 flex min-h-8 w-[calc(100%+12px)] items-center gap-2 rounded px-1.5 text-left text-sm hover:bg-accent', FOCUS)}>
        <ChevronRight className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} aria-hidden />
        <span className="min-w-0 flex-1">{title}</span>
        <span className="truncate text-xs text-muted-foreground">{state}</span>
      </button>
      {open && <div className="flex flex-col gap-2.5 pb-2 pt-1.5">{children}</div>}
    </section>
  )
}

/** A line of the file: its name at the left, its value or a choice at the right. */
const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex min-h-8 items-center justify-between gap-3 text-sm">
    <span className="shrink-0 text-muted-foreground">{label}</span>
    <span className="min-w-0 text-right">{children}</span>
  </div>
)

function FolderChoice({ folders, value, where, onChange }: { folders: string[]; value: string; where: string; onChange: (value: string) => void }) {
  return (
    <Row label={t('Folder')}>
      <span title={where}>
        <Select label={t('Folder')} small className="max-w-52" value={value || '/'} onValueChange={(next) => onChange(next === '/' ? '' : next)} items={[...new Set([...folders, value])].map((one) => ({ value: one || '/', label: one || t('The models folder itself') }))} />
      </span>
    </Row>
  )
}

/** What the file takes on the disk and what is wrong with it, over its button. */
function Room({ size, free, warnings }: { size: number; free: number | null; warnings: string[] }) {
  return (
    <>
      <Row label={t('Takes')}>
        <span className="tabular-nums">{[size > 0 && t('about {0}', shortSize(size)), free != null && t('{0} free', shortSize(free))].filter(Boolean).join(', ') || '—'}</span>
      </Row>
      {warnings.map((text) => (
        <p key={text} role="note" className="flex items-start gap-1.5 text-xs text-warning">
          <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
          {text}
        </p>
      ))}
    </>
  )
}

const useKind = () => {
  const checkpoints = useStore((state) => state.models.checkpoints)
  return (model: string) => (model && entryOfCheckpoint(model, checkpoints ?? [])?.base) || ''
}
const mixed = (kinds: string[]) => t('These checkpoints are of different kinds ({0}): their weights do not fit each other.', kinds.join(', '))

/** What is said of eps and v-prediction checkpoints put into one: '' where all are of one kind, or it cannot be read. */
function predictions(about: MergeAbout | null, models: string[]): string {
  const known = models.filter((model) => typeof about?.files[model]?.v === 'boolean')
  const v = known.find((model) => about!.files[model].v)
  const eps = known.find((model) => !about!.files[model].v)
  return v && eps ? t('{0} is a v-prediction checkpoint and {1} is not marked as one: their merge usually gives washed-out or broken pictures. Compare before you save.', shortName(v), shortName(eps)) : ''
}

/** The two models and the share between them. */
function MixModels({ choices }: { choices: string[] }) {
  const { recipe, change } = useMerge()
  const difference = recipe.method === 'difference'
  const byBlocks = Object.keys(recipe.blocks).length > 0
  const share = shareOf(recipe.ratio)
  // C is no part of a weighted sum: it hides nothing there, and is let go of when A or B takes it.
  const third = difference ? recipe.c : ''
  const free = (name: string) => (name === recipe.c ? { c: '' } : {})
  const without = (...others: string[]) => choices.filter((one) => !others.includes(one))
  return (
    <section aria-label={t('The models')} className="grid shrink-0 grid-cols-[minmax(150px,220px)_minmax(200px,1fr)_minmax(150px,220px)] items-center gap-5 rounded-panel border bg-card p-4">
      <ModelTile label="A" sign="A" value={recipe.a} choices={without(recipe.b, third)} onChange={(a) => change({ a, blocks: {}, ...free(a) })} hint={t('The first model')} />
      <div className="flex min-w-0 flex-col items-center gap-3 text-center">
        {byBlocks ? (
          <p className="text-sm">{t('Each block has a share of its own: see “By blocks”.')}</p>
        ) : (
          <>
            <p data-share className="text-lg font-semibold tabular-nums">
              {difference ? (
                <>A + {share}% <span className="text-sm text-muted-foreground">(B − C)</span></>
              ) : (
                <>{100 - share}% <span className="text-sm text-muted-foreground">A</span> · {share}% <span className="text-sm text-muted-foreground">B</span></>
              )}
            </p>
            <Slider label={difference ? t('How much of the difference') : t('Share of B')} min={0} max={100} step={1} value={[share]} onValueChange={([value]) => change({ ratio: value / 100 })} />
            <div role="group" aria-label={t('Shares')} className="flex gap-1.5">
              {[25, 50, 75].map((value) => (
                <Button key={value} variant="outline" size="sm" aria-pressed={share === value} onClick={() => change({ ratio: value / 100 })}>{percent(value)}</Button>
              ))}
            </div>
            {!difference && <p className="text-xs text-muted-foreground">{share === 50 ? t('Of each alike') : share < 50 ? t('The new model is nearer to A') : t('The new model is nearer to B')}</p>}
          </>
        )}
        {difference && (
          <div className="mt-1 w-full max-w-60">
            <ModelTile label={t('C: what B was trained from')} sign="C" value={recipe.c} choices={without(recipe.a, recipe.b)} onChange={(c) => change({ c })} hint={t('Taken away from B, so that only what B learned is added')} />
          </div>
        )}
        {difference && recipe.a && recipe.b && recipe.c && (
          <p data-formula className="w-full break-words rounded-md bg-sunken px-2.5 py-1.5 font-mono text-xs">
            {shortName(recipe.a)} + ({shortName(recipe.b)} − {shortName(recipe.c)}) × {share}%
          </p>
        )}
      </div>
      <ModelTile label="B" sign="B" value={recipe.b} choices={without(recipe.a, third)} onChange={(b) => change({ b, ...free(b) })} hint={difference ? t('The model to borrow training from') : t('The second model')} />
    </section>
  )
}

const entryOfLora = (name: string, entries: ModelEntry[] | undefined) =>
  entries?.find((one) => one.name === name) ?? entries?.find((one) => one.file.replace(/\\/g, '/').replace(/\.[^./]+$/, '').split('/').pop() === name)

/** The LoRAs that are baked in, each with its weight. `anima`: the Anima model they go into. */
function Loras({ anima = '' }: { anima?: string }) {
  const { recipe, animaLoras, off, change, set } = useMerge()
  const options = useStore((state) => state.options)
  const entries = useStore((state) => state.models.loras)
  const chosen = anima ? animaLoras : recipe.loras
  const put = (loras: BakedLora[]) => (anima ? set({ animaLoras: loras }) : change({ loras }))
  // For Anima only what is made for it, or does not say.
  const loras = (options?.loras ?? []).filter((name) => !anima || ['', 'Anima'].includes(entryOfLora(name, entries)?.base ?? ''))
  const most = options?.merge?.mostLoras ?? 8
  const [low, high] = options?.merge?.loraWeights ?? [-2, 2]
  return (
    <div className="flex flex-col gap-2">
      {chosen.map((one, index) => (
        <div key={one.name} role="group" aria-label={one.name} className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <LoraPicture name={one.name} />
          <div className={cn('min-w-0 flex-1', off.includes(one.name) && 'opacity-50')}>
            <SliderField
              label={one.name}
              value={one.weight}
              min={low}
              max={high}
              step={0.05}
              format={(value) => value.toFixed(2)}
              onChange={(weight) => put(chosen.map((entry, at) => (at === index ? { ...entry, weight } : entry)))}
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
              put(chosen.filter((_, at) => at !== index))
              set({ off: off.filter((entry) => entry !== one.name) })
            }}
          >
            <X className="size-3.5" />
          </button>
        </div>
        {anima && <MadeFor lora={one} model={anima} onChange={(made) => put(chosen.map((entry, at) => (at === index ? { name: entry.name, weight: entry.weight, ...(made && { made }) } : entry)))} />}
        </div>
      ))}
      {chosen.length < most && (
        <Select
          label={t('Bake in a LoRA')}
          // A choice is an action: the field goes back to "Add a LoRA…".
          value=""
          onValueChange={(name) => name && put([...chosen, { name, weight: 1 }])}
          items={[
            { value: '', label: t('Add a LoRA…') },
            ...loras.filter((lora) => !chosen.some((one) => one.name === lora)).map((lora) => ({ value: lora, label: lora })),
          ]}
        />
      )}
    </div>
  )
}

/** Which Anima a LoRA was made for, said where it matters, and asked where its file does not say (as in Generate). */
function MadeFor({ lora, model, onChange }: { lora: BakedLora; model: string; onChange: (made: string) => void }) {
  const options = useStore((state) => state.options)
  const entry = useStore((state) => entryOfLora(lora.name, state.models.loras))
  const { note, choice } = animaNote(entry, options, model, lora.made)
  if (!note && !choice) return null
  return (
    <div className="flex flex-col gap-1.5 pb-1 pl-12 text-xs text-muted-foreground">
      {note && <p data-anima className="leading-snug">{note}</p>}
      {choice && (
        <div className="flex items-center gap-2">
        <span aria-hidden>{t('Made for')}</span>
        <Select
          label={t('Made for')}
          small
          className="w-48"
          value={lora.made ?? 'file'}
          onValueChange={(next) => onChange(next === 'file' ? '' : next)}
          items={[{ value: 'file', label: t('As its file says') }, ...ANIMA_KINDS.map((kind) => ({ value: kind, label: `Anima ${kind}` }))]}
        />
        </div>
      )}
    </div>
  )
}

/** The blocks of the first checkpoint's UNet that take shares of their own; null while they are read. */
function useBlocks(model: string) {
  const [found, setFound] = useState<{ model: string; blocks: string[] } | null>(null)
  useEffect(() => {
    if (!model) return
    let gone = false
    api
      .mergeBlocks(model)
      .then((answer) => !gone && setFound({ model, blocks: answer.blocks }))
      .catch(() => !gone && setFound({ model, blocks: [] }))
    return () => {
      gone = true
    }
  }, [model])
  return found?.model === model ? found.blocks : null
}

function Blocks() {
  const { recipe, change } = useMerge()
  const [each, setEach] = useState(false)
  const read = useBlocks(recipe.a)
  const blocks = read ?? []
  const byBlocks = Object.keys(recipe.blocks).length > 0
  const setGroup = (test: (block: string) => boolean, value: number) =>
    change({ blocks: { ...recipe.blocks, ...Object.fromEntries(blocks.filter(test).map((block) => [block, value / 100])) } })
  return (
    <Part id="blocks" title={t('By blocks')} state={byBlocks ? t('each its own') : t('all alike')}>
      {!recipe.a ? (
        <p className="text-xs text-muted-foreground">{t('Choose A first.')}</p>
      ) : read && !read.length ? (
        <p className="text-xs text-muted-foreground">{t('This checkpoint is mixed as a whole: its blocks cannot be told apart.')}</p>
      ) : (
        <>
          <label className="flex items-center justify-between gap-2 text-xs">
            <span>{t('A share of its own for each part of the model')}</span>
            <Switch aria-label={t('By blocks')} disabled={!read} checked={byBlocks} onCheckedChange={(on) => change({ blocks: on ? preset(blocks, recipe.ratio, 'even') : {} })} />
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
                  <Button key={kind} variant="outline" className="h-auto min-h-7 whitespace-normal px-2 py-1 text-left text-xs" onClick={() => change({ blocks: preset(blocks, recipe.ratio, kind) })}>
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
        </>
      )}
    </Part>
  )
}

/** The file that is saved, and what is changed more seldom. */
function SaveModel({ baking }: { baking: boolean }) {
  const { recipe: kept, anima, animaLoras, off, name, folder, precision, change, set } = useMerge()
  const busy = useStore((state) => state.jobs.some((job) => job.kind === 'merge_save' && (job.state === 'waiting' || job.state === 'running')))
  const kindOf = useKind()
  const prediction = useStore((state) => state.request?.prediction)
  const recipe = asked({ recipe: kept, anima, animaLoras, off }, baking)
  const intoAnima = baking && !!anima
  const difference = recipe.method === 'difference'
  const ready = !!recipe.a && (baking ? recipe.loras.length > 0 : !!recipe.b && (!difference || !!recipe.c))
  const share = shareOf(recipe.ratio)
  const suggested = !recipe.a ? '' : baking ? `${shortName(recipe.a).slice(0, 70).trim()}-baked` : [recipe.a, recipe.b].filter(Boolean).map((one) => shortName(one).slice(0, 36).trim()).join('-') + (recipe.b && !Object.keys(recipe.blocks).length ? `-${share}` : '')
  const about = useAbout([recipe.a, recipe.b, recipe.c], 'checkpoints', name.trim() || suggested, folder, recipe.loras.map((one) => one.name))
  const kinds = [...new Set([recipe.a, recipe.b, difference ? recipe.c : ''].map(kindOf).filter(Boolean))]
  const file = about?.files[recipe.a]
  const packed = intoAnima && !!file && !PLAIN.includes(file.precision)
  useEffect(() => set({ packed: packed ? anima : '' }), [packed, anima, set])
  const chosen = precision || (file?.precision === 'bf16' ? 'bf16' : 'fp16')
  const size = file ? Math.round((file.size * BYTES[chosen]) / (BYTES[file.precision] ?? BYTES[chosen])) : 0
  const warnings = [
    kinds.length > 1 && mixed(kinds),
    packed && PACKED,
    !!about?.taken && t('A file with this name is there already: give another name.'),
    !!size && about?.free != null && about.free < size && t('Not enough room on the disk for this file.'),
  ].filter((one): one is string => !!one)
  // Said, and not in the way: a mix of the two can be wanted.
  const cautions = [predictions(about, [recipe.a, recipe.b, difference ? recipe.c : '']), about?.words?.length ? t('The text encoder layers of {0} are left out: Anima\'s text encoder stays as it is. Compare shows it so too.', about.words.join(', ')) : '', ready && prediction && !intoAnima ? t('The prediction type set in Generate ({0}) is used in the trials only: the file keeps the one of the first checkpoint.', predictionWords(prediction)) : ''].filter(Boolean)
  const save = async () => {
    try {
      const answer = await api.mergeSave(recipe, name.trim() || suggested, folder, chosen)
      useStore.setState({ error: '', notice: t('Saving {0}: it takes a minute or two.', answer.file), noticeUndo: null, jobs: [...useStore.getState().jobs, answer.job] })
      void useStore.getState().reloadOptions()
    } catch (error) {
      useStore.setState({ error: said(error), notice: '' })
    }
  }
  const inside = kept.loras.filter((one) => !off.includes(one.name)).length
  return (
    <section aria-label={t('Save the model')} className="flex flex-col gap-1.5">
      <h2 className="text-base font-semibold">{t('Save the model')}</h2>
      <Field label={t('Name')}>
        <Input aria-label={t('The new checkpoint\'s name')} placeholder={suggested || t('Its name')} maxLength={80} value={name} onChange={(event) => set({ name: event.target.value })} className="h-9" />
      </Field>
      <FolderChoice folders={about?.folders ?? []} value={folder} where={about?.folder ?? ''} onChange={(next) => set({ folder: next })} />
      <Row label={t('Precision')}>
        <Select label={t('Precision')} small value={chosen} onValueChange={(next) => set({ precision: next })} items={PRECISIONS} />
      </Row>
      <Room size={size} free={about?.free ?? null} warnings={[...warnings, ...cautions]} />
      <Button className="mt-1 h-10" busy={busy} disabled={!ready || busy || warnings.length > 0} title={ready ? undefined : baking ? t('Choose a checkpoint and a LoRA first') : t('Choose the models first')} onClick={() => void save()}>
        {busy ? t('Saving…') : t('Save the checkpoint')}
      </Button>
      {!baking && (
        <div className="mt-3 flex flex-col border-t pt-2">
          <Blocks />
          <Part id="clip" title={t('Text encoder')} state={kept.clip ? (difference ? percent(shareOf(kept.clip)) : t('{0}% B', shareOf(kept.clip))) : t('from A')}>
            <SliderField
              label={difference ? t('The text encoder\'s difference') : t('Text encoder: share of B')}
              hint={t('How the prompt is read. 0 keeps the text encoder of A as it is')}
              value={shareOf(kept.clip)}
              min={0}
              max={100}
              step={1}
              format={percent}
              onChange={(value) => change({ clip: value / 100 })}
            />
          </Part>
          <Part id="loras" title={t('LoRAs baked in')} state={inside ? String(inside) : t('none')}>
            <Loras />
          </Part>
          <Part id="method" title={t('Method')} state={difference ? t('Add difference') : t('Weighted sum')}>
            <ToggleGroup
              label={t('Method')}
              value={kept.method}
              onValueChange={(method) => change({ method })}
              items={[
                { value: 'sum', label: t('Weighted sum'), hint: t('Some of the first and some of the second') },
                { value: 'difference', label: t('Add difference'), hint: t('What the second model learned beyond the third, added to the first') },
              ]}
            />
            <p className="text-xs text-muted-foreground">{difference ? t('What the second model learned beyond the third, added to the first') : t('Some of the first and some of the second')}</p>
          </Part>
        </div>
      )}
    </section>
  )
}

/** The two checkpoints a LoRA is taken out of. */
function ExtractModels({ choices }: { choices: string[] }) {
  const { tuned, base, set } = useMerge()
  return (
    <section aria-label={t('The models')} className="grid shrink-0 grid-cols-[minmax(150px,220px)_minmax(120px,1fr)_minmax(150px,220px)] items-center gap-5 rounded-panel border bg-card p-4">
      <ModelTile label={t('The checkpoint that was trained')} value={tuned} choices={choices.filter((one) => one !== base)} onChange={(value) => set({ tuned: value })} />
      <p className="text-center text-sm text-muted-foreground">{t('What the trained model can do and the one it began from cannot becomes a small LoRA.')}</p>
      <ModelTile label={t('The checkpoint it was trained from')} value={base} choices={choices.filter((one) => one !== tuned)} onChange={(value) => set({ base: value })} />
    </section>
  )
}

function SaveLora() {
  const { tuned, base, rank, loraName, loraFolder, set } = useMerge()
  const options = useStore((state) => state.options)
  const busy = useStore((state) => state.jobs.some((job) => job.kind === 'lora_extract' && (job.state === 'waiting' || job.state === 'running')))
  const kindOf = useKind()
  const [low, high] = options?.merge?.ranks ?? [4, 256]
  const chosenRank = rank || options?.merge?.rank || 32
  const ranks = [4, 8, 16, 32, 64, 128, 256].filter((value) => value >= low && value <= high)
  const fallback = tuned ? `${shortName(tuned).slice(0, 70).trim()}-extracted` : ''
  const about = useAbout([tuned, base], 'loras', loraName.trim() || fallback, loraFolder)
  const size = about?.files[tuned]?.loraSizes[String(chosenRank)] ?? 0
  const kinds = [...new Set([tuned, base].map(kindOf).filter(Boolean))]
  const warnings = [
    kinds.length > 1 && mixed(kinds),
    !!about?.taken && t('A file with this name is there already: give another name.'),
    !!size && about?.free != null && about.free < size && t('Not enough room on the disk for this file.'),
  ].filter((one): one is string => !!one)
  const take = async () => {
    try {
      const answer = await api.mergeExtract(tuned, base, chosenRank, loraName.trim() || fallback, loraFolder)
      useStore.setState({ error: '', notice: t('Extracting {0}: it takes a few minutes.', answer.file), noticeUndo: null, jobs: [...useStore.getState().jobs, answer.job] })
      void useStore.getState().reloadOptions()
    } catch (error) {
      useStore.setState({ error: said(error), notice: '' })
    }
  }
  return (
    <section aria-label={t('Save the LoRA')} className="flex flex-col gap-1.5">
      <h2 className="text-base font-semibold">{t('Save the LoRA')}</h2>
      <Field label={t('Name')}>
        <Input aria-label={t('The LoRA\'s name')} placeholder={fallback || t('Its name')} value={loraName} onChange={(event) => set({ loraName: event.target.value })} className="h-9" />
      </Field>
      <Field label={t('Rank')}>
        <Select label={t('Rank')} value={String(chosenRank)} onValueChange={(value) => set({ rank: Number(value) })} items={ranks.map((value) => ({ value: String(value), label: String(value) }))} />
        <p className="text-xs text-muted-foreground">{t('16–32 suits a style or a character; 64 and more only when details get lost.')}</p>
      </Field>
      <FolderChoice folders={about?.folders ?? []} value={loraFolder} where={about?.folder ?? ''} onChange={(next) => set({ loraFolder: next })} />
      <Room size={size} free={about?.free ?? null} warnings={warnings} />
      <Button className="mt-1 h-10" busy={busy} disabled={!tuned || !base || busy || warnings.length > 0} title={tuned && base ? undefined : t('Choose the models first')} onClick={() => void take()}>
        {busy ? t('Extracting…') : t('Extract the LoRA')}
      </Button>
    </section>
  )
}

/** The picture of a LoRA, when it has one. */
function LoraPicture({ name }: { name: string }) {
  const entry = useStore((state) => entryOfLora(name, state.models.loras))
  return (
    <span className="size-10 shrink-0 overflow-hidden rounded bg-secondary" aria-hidden>
      {entry?.picture && <img src={api.modelPictureUrl('loras', entry.file)} alt="" loading="lazy" decoding="async" className="size-full object-cover" />}
    </span>
  )
}

/** What comes out: rows of pictures on one seed, the newest row first. */
function Trials({ tab, note, children }: { tab: Tab; note?: string; children: ReactNode }) {
  const trials = useMerge((state) => state.trials)
  const ratio = useMerge((state) => state.recipe.ratio)
  const sheets = useStore((state) => state.sheets)
  const jobs = useStore((state) => state.jobs)
  const prompt = useStore((state) => state.request?.prompt ?? '')
  const styles = useStore((state) => state.request?.cards.length ?? 0)
  const cleared = useStore((state) => state.clearedSheets)
  const mine = trials.filter((one) => one.tab === tab)
  const rows = mine.filter((one) => !cleared.includes(one.sheet))
  const off = mine.map((one) => one.sheet).filter((id) => cleared.includes(id))
  const oldest = useStore((state) => oldestTrial(state)?.id ?? '')
  const [lost, setLost] = useState<string[]>([]) // whose file does not open any more
  return (
    <section aria-label={t('What comes out')} className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold">{t('What comes out')}</h2>
        <span className="min-w-0 flex-1 text-xs text-muted-foreground">{t('One prompt, one seed, the settings of Generate; no file is saved yet')}</span>
        {children}
      </div>
      <WordsField rows={2} aria-label={t('Prompt')} className={TEXTAREA} value={prompt} placeholder={t('What the comparison pictures show, e.g. {0}', '1girl, city street')} onChange={(text) => useStore.getState().setRequest({ prompt: text })} />
      {styles > 0 && <p className="-mt-1.5 text-2xs text-muted-foreground">{t('and {0} {0|style|styles} chosen in Generate', styles)}</p>}
      {note && <p role="note" className="flex items-start gap-1.5 text-xs text-warning"><TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />{note}</p>}
      {rows.map((row) => {
        const sheet = sheets.find((one) => one.id === row.sheet)
        const ids = row.items.map((_, at) => sheet?.pictures.find((picture) => picture.params.compare?.at === at)?.id)
        const made = ids.filter((id): id is string => !!id && !lost.includes(id))
        const job = jobs.find((one) => one.sheet === row.sheet)
        const working = job?.state === 'waiting' || job?.state === 'running'
        const name = row.items.map((item) => item.label).join(' · ')
        // They are made in their order: the first with no picture yet is at work, those that failed left behind.
        const lacking = ids.flatMap((id, at) => (id ? [] : [at]))
        const next = lacking[(job?.notes?.skipped ?? 0) + (job?.notes?.failed ?? 0)] ?? row.items.length
        return (
          <div key={row.sheet} className="flex flex-col gap-1">
          {sheet && !working && (
            <div className="flex h-7 items-center justify-end gap-2 text-xs text-muted-foreground">
              {oldest === sheet.id && <span data-going className={cn('min-w-0 truncate', sheet.deletable && 'text-warning')}>{goingWords(sheet)}</span>}
              <PinButton sheet={sheet.id} />
              <BatchMenu sheet={sheet} name={name} />
            </div>
          )}
          <div role="group" aria-label={name} className="grid gap-3" style={{ gridTemplateColumns: `repeat(${Math.max(3, row.items.length)}, minmax(0, 1fr))` }}>
            {row.items.map((item, at) => {
              const id = ids[at] && !lost.includes(ids[at]) ? ids[at] : undefined
              const deleted = !!ids[at] || sheet?.gone?.some((place) => place[0] === at)
              const share = job ? Math.max(0, Math.min(99, Math.round((job.progress * job.total - (placeIn(job) - 1)) * 100))) : 0
              const said = working
                ? at < next ? t('Failed') : job.state === 'running' && at === next ? `${share}%` : t('waiting')
                : deleted ? t('No longer here') : job?.state === 'failed' ? t('Failed') : job?.state === 'cancelled' ? t('cancelled') : t('No longer here')
              const now = item.ratio !== undefined && shareOf(item.ratio) === shareOf(ratio)
              return (
                <figure key={at} className={cn('flex min-w-0 flex-col overflow-hidden rounded-panel border bg-raised', now && 'border-chosen shadow-[inset_0_0_0_1px_hsl(var(--chosen))]')}>
                  {id ? (
                    <button type="button" aria-label={t('Open {0}', item.label)} className={cn('relative z-[1] bg-secondary', FOCUS)} onClick={() => useStore.getState().view({ ids: made, index: made.indexOf(id), beside: null })}>
                      <img src={api.imageUrl(id, 'full')} alt="" className="block h-auto w-full" onError={() => setLost((were) => [...were, id])} />
                    </button>
                  ) : (
                    <div className="flex aspect-square items-center justify-center bg-secondary text-xs text-muted-foreground">
                      {said}
                    </div>
                  )}
                  <figcaption className="flex min-h-9 items-center gap-2 px-2.5 text-xs" title={item.label}>
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {now ? (
                      <span className="shrink-0 text-chosen-text">{t('chosen')}</span>
                    ) : (
                      item.ratio !== undefined && (
                        <button type="button" aria-label={t('Take {0}', item.label)} title={t('Set this share')} className={cn('shrink-0 text-muted-foreground underline-offset-2 hover:text-foreground hover:underline', FOCUS)} onClick={() => useMerge.getState().change({ ratio: item.ratio! })}>{t('Take')}</button>
                      )
                    )}
                  </figcaption>
                </figure>
              )
            })}
          </div>
          </div>
        )
      })}
      {off.length > 0 && (
        <button type="button" className={cn('self-center text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground', FOCUS)} onClick={() => useStore.getState().showCleared(off)}>
          {t('Show the {0} cleared {0|batch|batches} again', off.length)}
        </button>
      )}
    </section>
  )
}

/** Ask for the pictures of a row, and put it first among the results. */
async function tryRow(tab: Tab, asked: { label: string; of: MergeRecipe | string; ratio?: number }[]) {
  const sheet = await useStore.getState().tryBeside(asked.map(({ label, of }) => ({ label, of })))
  if (!sheet) return
  const { trials, set } = useMerge.getState()
  set({ trials: [{ tab, sheet, items: asked.map(({ label, ratio }) => ({ label, ratio })) }, ...trials].slice(0, 12) })
}

/** What a mix is compared at: A alone, two shares of the usual ones with the chosen one among them, B alone. */
function rowOf(mix: MergeRecipe): { label: string; of: MergeRecipe | string; ratio?: number }[] {
  const ends = (inside: { label: string; of: MergeRecipe | string; ratio?: number }[]) => [{ label: t('A alone'), of: mix.a }, ...inside, { label: t('B alone'), of: mix.b }]
  // By blocks there is no one share to vary.
  if (Object.keys(mix.blocks).length) return ends([{ label: t('Merge'), of: mix }])
  const now = shareOf(mix.ratio)
  const usual = [25, 50, 75].filter((one) => one !== now)
  // At 0 or 100 the chosen one is an end, or nearly: the three usual ones stand between them.
  const shares = now <= 0 || now >= 100 ? [25, 50, 75] : [now, ...usual.slice(0, 2)].sort((a, b) => a - b)
  return ends(shares.map((share) => ({ label: mix.method === 'sum' ? t('{0}% B', share) : `A + ${share}%`, of: { ...mix, ratio: share / 100 }, ratio: share / 100 })))
}

export function MergeView() {
  const options = useStore((state) => state.options)
  const jobs = useStore((state) => state.jobs)
  const { tab, recipe, anima, animaLoras, packed, off, tuned, base, set, change } = useMerge()
  const generates = useStore((state) => state.request?.model ?? '')
  useEffect(() => {
    const { readModels } = useStore.getState()
    for (const kind of ['checkpoints', 'loras'] as const) void readModels(kind).catch(() => undefined)
  }, [])
  // Checkpoints of the A1111 family's kind: the families loaded in parts are not merged.
  const choices = useMemo(() => (options?.models ?? []).filter((name) => !options?.modelDefaults?.[name]?.family), [options])
  // Into an Anima model LoRAs are baked, and nothing else is done with it here.
  const animas = useMemo(() => (options?.models ?? []).filter((name) => isAnima(options, name)), [options])
  const bakes = useMemo(() => (options?.models ?? []).filter((name) => choices.includes(name) || (animas.includes(name) && !isGguf(name))), [options, choices, animas])
  if (!options?.merge?.can) {
    return <p className="m-auto max-w-md text-center text-sm text-muted-foreground">{t('Checkpoints are merged in ComfyUI and in the app.')}</p>
  }
  const alone = choices.length < 2 && tab !== 'bake'
  const mix = asked({ recipe, anima, animaLoras, off }, tab === 'bake')
  const blocked = tab === 'bake' && !!anima && packed === anima
  const ready = tab === 'bake' ? !!mix.a && mix.loras.length > 0 && !blocked : !!mix.a && !!mix.b && (mix.method === 'sum' || !!mix.c)
  // The LoRA taken out last of these two, tried on what it was taken out against.
  const taken = jobs.filter((job) => job.kind === 'lora_extract' && job.state === 'done' && job.notes?.file).at(-1)?.notes?.file
  const lora = taken && (options.loras ?? []).find((name) => name === loraNameOf(options)(taken.includes('/') || taken.includes('\\') ? taken : `./${taken}`))
  const tabs: { id: Tab; label: string; about: string }[] = [
    { id: 'mix', label: t('Mix two models'), about: t('The new model takes something from each') },
    { id: 'bake', label: t('Bake a LoRA into a checkpoint'), about: t('The LoRA becomes a part of the model and need not be added') },
    { id: 'extract', label: t('Extract a LoRA'), about: t('The difference of two models as a small file') },
  ]
  return (
    <div className="scroll-thin flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
      <div role="tablist" aria-label={t('Merge')} className="grid shrink-0 grid-cols-3 gap-3">
        {tabs.map(({ id, label, about }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-label={label}
            aria-selected={tab === id}
            onClick={() => set({ tab: id })}
            className={cn('flex flex-col gap-0.5 rounded-panel border px-4 py-3 text-left', tab === id ? 'border-chosen bg-chosen-soft' : 'hover:bg-accent', FOCUS)}
          >
            <span className="text-sm font-semibold">{label}</span>
            <span className="text-xs text-muted-foreground">{about}</span>
          </button>
        ))}
      </div>
      {tab !== 'bake' && animas.length > 0 && <p data-anima-only className="text-xs text-muted-foreground">{t('Anima models are not in this list: LoRAs can be baked into them, but mixing two of them or extracting a LoRA is not possible yet.')}</p>}
      {alone ? (
        <div className="flex flex-col items-start gap-3 text-sm">
          <p>{choices.length ? t('Only one checkpoint is here: two are needed.') : t('No checkpoint that can be merged is here.')}</p>
          <Button variant="outline" onClick={() => useStore.getState().goTo('civitai')}>{t('Open the Catalog')}</Button>
          {choices.length > 0 && <p className="text-xs text-muted-foreground">{t('Baking a LoRA into one checkpoint works already.')}</p>}
        </div>
      ) : (
        <div className="flex min-w-0 items-start gap-4">
          <div className="flex min-w-0 flex-1 flex-col gap-4">
            {tab === 'mix' ? (
              <MixModels choices={choices} />
            ) : tab === 'extract' ? (
              <ExtractModels choices={choices} />
            ) : (
              <section aria-label={t('The models')} className="grid shrink-0 grid-cols-[minmax(150px,220px)_minmax(220px,1fr)] items-start gap-5 rounded-panel border bg-card p-4">
                <ModelTile
                  label={t('Checkpoint')}
                  value={mix.a}
                  choices={bakes}
                  onChange={(a) => {
                    if (animas.includes(a)) return set({ anima: a })
                    set({ anima: '' })
                    change({ a, blocks: {}, ...(a === recipe.b && { b: '' }), ...(a === recipe.c && { c: '' }) })
                  }}
                />
                <div className="flex min-w-0 flex-col gap-2">
                  <h2 className="text-sm font-semibold">{t('LoRAs')}</h2>
                  <p className="text-xs text-muted-foreground">{t('Put into the merged checkpoint for good, at these weights')}</p>
                  <Loras anima={anima} />
                  {animas.some(isGguf) && <p className="text-xs text-muted-foreground">{t('GGUF files are not in the list: nothing can be baked into them.')}</p>}
                </div>
              </section>
            )}
            <Trials tab={tab} note={tab === 'bake' && anima && !isAnima(options, generates) ? t('Generate is set up for another kind of model. Choose an Anima model there first, so that these pictures get its size, steps and CFG.') : ''}>
              {tab === 'extract' ? (
                <Button
                  variant="outline"
                  disabled={!lora || !tuned || !base}
                  title={lora ? t('The starting checkpoint, the same with the extracted LoRA, and the trained one') : t('Extract the LoRA first')}
                  onClick={() =>
                    void tryRow('extract', [
                      { label: shortName(base), of: base },
                      { label: `+ ${lora}`, of: { a: base, b: '', c: '', method: 'sum', ratio: 0.5, blocks: {}, clip: 0, loras: [{ name: lora!, weight: 1 }] } },
                      { label: shortName(tuned), of: tuned },
                    ])
                  }
                >
                  {t('Compare')}</Button>
              ) : (
                <>
                  <Button variant="ghost" disabled={!ready} title={t('Hires fix of these pictures uses the same merge.')} onClick={() => void useStore.getState().trySheet(mix)}>
                    {t('Generate with it')}</Button>
                  <Button
                    variant="outline"
                    disabled={!ready}
                    title={ready ? undefined : blocked ? PACKED : tab === 'bake' ? t('Choose a checkpoint and a LoRA first') : t('Choose the models first')}
                    onClick={() => void tryRow(tab, tab === 'bake' ? [{ label: shortName(mix.a), of: mix.a }, { label: t('With the LoRAs'), of: mix }] : rowOf(mix))}
                  >
                    {t('Compare')}</Button>
                </>
              )}
            </Trials>
          </div>
          <aside className="w-[clamp(270px,26vw,340px)] shrink-0 rounded-panel border bg-card p-4">{tab === 'extract' ? <SaveLora /> : <SaveModel key={tab} baking={tab === 'bake'} />}</aside>
        </div>
      )}
    </div>
  )
}
