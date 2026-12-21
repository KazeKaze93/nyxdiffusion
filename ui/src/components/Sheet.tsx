import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Check, ChevronDown, CopyPlus, Eraser, Images, Maximize2, Undo2, X } from 'lucide-react'

import { api } from '@/api'
import { shortModel } from '@/components/CardMark'
import { RegionChip, checkTitle } from '@/components/RegionMark'
import { DISABLED, ProgressLine, active, jobLine } from '@/components/Shell'
import { TagDrop } from '@/components/TagDrop'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty'
import { Kbd } from '@/components/ui/kbd'
import { useClosing } from '@/lib/closing'
import { arrive, seenEarly } from '@/lib/motion'
import { ModelPart } from '@/components/ModelPart'
import { secondModelWords } from '@/lib/loras'
import { ChipList } from '@/stations/compose/LoraChips'
import { HintScope, HintStrip, ListDetail, useHintTarget, useInHintScope, type Hint } from '@/components/Hint'
import { SamplingOptions } from '@/components/SamplingOptions'
import { Select, Slider, Switch, TileSizes, ToggleGroup } from '@/components/ui/controls'
import { onLabels, predictionWords } from '@/lib/sampling'
import { cardTitle } from '@/lib/tokens'
import { regionsWords } from '@/lib/regions'
import { cn } from '@/lib/utils'
import { WordsField } from '@/components/WordsField'
import { batchBlock, clearable, hiddenInUse, requestBlock, sendable, useStore, type TileSize } from '@/store'
import { REQUEST_GRID, arranged, columnsOf } from '@/lib/layout'
import type { Picture, Sheet as SheetData, SheetRequest, TurboState } from '@/types'
import { t } from '@/lib/i18n'

export const FIELD =
  'h-8 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60'
const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60'

/** A field with its name above it. In a panel with a hint strip, `describe` (or else `hint`) is
 * what the strip says of it; elsewhere `hint` is the name's `title`. */
/** Whether sheets are shown at half of their steps: only where the host can, and said so for a sampler it cannot do it with. */
const NO_SAMPLERS: string[] = []

function EarlyField() {
  // One empty list for "none": a new one each time would have the page drawn again for ever.
  const samplers = useStore((state) => state.options?.early ?? NO_SAMPLERS)
  const sampler = useStore((state) => state.request?.sampler ?? '')
  const deepCache = useStore((state) => !!state.request?.sampling?.deepcache)
  const early = useStore((state) => state.early)
  const setEarly = useStore((state) => state.setEarly)
  const entry = useStore((state) => state.options?.descriptions?.fields.early)
  if (!samplers.length) return null
  const can = samplers.includes(sampler) && !deepCache
  return (
    <Labeled label={t('Show sheet at halfway')} describe={{ name: t('Show sheet at halfway'), value: early ? 'on' : 'off', entry }}>
      {(id) => (
        <span className="flex min-h-[26px] items-center gap-2">
          <Switch id={id} checked={early} onCheckedChange={setEarly} />
          {early && !can && (
            <span className="text-[11px] leading-snug text-muted-foreground">
              {deepCache ? t('Not with DeepCache') : t('Not with this sampler')}{t(': its pictures are made whole at once.')}</span>
          )}
        </span>
      )}
    </Labeled>
  )
}

/** How many pictures of the sheet are made together in one pass, where the host can. */
function BatchField() {
  const can = useStore((state) => !!state.options?.batch?.can)
  if (!can) return null
  return <NumberField name="batch" label={t('Pictures at once')} field="batch" fallback={1} />
}

/** Why the sheet goes one picture at a time though more at once are asked for. */
function BatchNote() {
  const why = useStore(batchBlock)
  if (!why) return null
  return <p className="-mt-1 text-[11px] leading-snug text-muted-foreground">{why}</p>
}

/** A transparent background from the start (LayerDiffuse on SDXL), where its files are on disk. */
function TransparentField() {
  const can = useStore((state) => !!state.options?.transparent)
  const on = useStore((state) => !!state.request?.transparent)
  const setRequest = useStore((state) => state.setRequest)
  if (!can) return null
  return (
    <Labeled
      label={t('Transparent background')}
      hint={t('Pictures have transparent backgrounds and are saved as PNGs: LayerDiffuse, with SDXL checkpoints only. Not with Turbo.')}
    >
      {(id) => (
        <span className="flex min-h-[26px] items-center gap-2">
          <Switch id={id} checked={on} onCheckedChange={(value) => setRequest({ transparent: value || undefined })} />
        </span>
      )}
    </Labeled>
  )
}

/** A picture that tiles (a texture, a pattern): the model draws the edges as each other's
 * neighbours. SD 1.5 and SDXL checkpoints; the engine says so for others. */
function SeamlessField() {
  const seamless = useStore((state) => state.request?.seamless)
  const setRequest = useStore((state) => state.setRequest)
  const value = seamless === 'across' ? 'across' : seamless ? 'tile' : 'off'
  return (
    <Labeled
      label={t('Seamless tile')}
      hint={t('Tile: the picture tiles with no seam, its left edge meeting its right and its top its bottom, for textures and patterns. 360° panorama: only its left and right edges meet, for a picture to look round in (make it twice as wide as high). SD 1.5 and SDXL checkpoints. Not with Turbo.')}
    >
      {() => (
        <span className="flex min-h-[26px] items-center gap-2">
          <ToggleGroup
            value={value}
            onValueChange={(next) => setRequest({ seamless: next === 'tile' ? true : next === 'across' ? 'across' : undefined })}
            items={[
              { value: 'off', label: t('Off') },
              { value: 'tile', label: t('Tile') },
              { value: 'across', label: t('360° panorama') },
            ]}
          />
        </span>
      )}
    </Labeled>
  )
}

/** Turbo (TensorRT): a switch where the engine has it; installed when asked for, and said for the
 * request as it stands whether this set is built, will be built after the next sheet, or why not. */
function TurboField() {
  const turbo = useStore((state) => state.turbo)
  const setTurbo = useStore((state) => state.setTurbo)
  const request = useStore((state) => state.request)
  const options = useStore((state) => state.options)
  const turboJobs = useStore((state) => state.jobs.filter((job) => job.kind === 'turbo' || job.kind === 'turbo_install').map((job) => job.id + job.state).join())
  const [state, setState] = useState<TurboState | null>(null)
  const [error, setError] = useState('')
  const asked = request && options ? JSON.stringify(sendable({ request, options }, request)) : ''
  useEffect(() => {
    let gone = false
    const timer = window.setTimeout(() => {
      api
        .turbo(asked ? (JSON.parse(asked) as SheetRequest) : null)
        .then((found) => !gone && setState(found))
        .catch(() => !gone && setState(null))
    }, 400)
    return () => {
      gone = true
      window.clearTimeout(timer)
    }
  }, [asked, turboJobs])
  if (!state?.can) return null
  const installing = turboJobs.includes('turbo_install') && /(waiting|running|paused)/.test(turboJobs)
  const install = () => {
    setError('')
    api
      .turboInstall()
      .then((answer) => {
        if (answer.job) useStore.getState().track(answer.job)
      })
      .catch((failed: unknown) => setError(failed instanceof Error ? failed.message : String(failed)))
  }
  const said = state.for
  const note = !said
    ? ''
    : said.state === 'ready'
      ? t('Built for this checkpoint, LoRAs and size.')
      : said.state === 'build'
        ? t('Built after the next sheet, once for this checkpoint, LoRAs and size: about two minutes.')
        : said.state === 'building'
          ? t('Being built for this set.')
          : said.state === 'failed'
            ? t('Could not be built: {0}', said.why)
            : t('{0} Pictures are made without it.', said.why)
  return (
    <Labeled label={t('Turbo (TensorRT)')} hint={t('Each combination of checkpoint, LoRAs and size is built once and saved. A step then takes about 45% less time. The same build handles finishing at up to twice the size.')}>
      {(id) =>
        state.installed ? (
          <span className="flex min-h-[26px] items-center gap-2">
            <Switch id={id} checked={turbo} onCheckedChange={setTurbo} />
            {turbo && note && <span className="text-[11px] leading-snug text-muted-foreground">{note}</span>}
          </span>
        ) : (
          <span className="flex min-h-[26px] flex-wrap items-center gap-2">
            <Button id={id} variant="outline" size="sm" onClick={install} disabled={installing}>
              {installing ? t('Installing…') : t('Install turbo')}
            </Button>
            <span className="text-[11px] leading-snug text-muted-foreground">
              {t('Downloads')}{' '}{state.download} {' '}{t('once (')}{state.disk} {' '}{t('on disk).')}</span>
            {error && <span className="text-[11px] leading-snug text-destructive">{error}</span>}
          </span>
        )
      }
    </Labeled>
  )
}

/** GGUF models found that wait for their loader: said under the model, with the loader installed
 * when asked for (NyxDiffusion's own engine; in ComfyUI it is ComfyUI-GGUF). */
function GgufNote() {
  const gguf = useStore((state) => state.options?.gguf)
  const installing = useStore((state) => state.jobs.some((job) => job.kind === 'gguf_install' && /^(waiting|running|paused)$/.test(job.state)))
  const [error, setError] = useState('')
  const waiting = gguf?.waiting ?? []
  if (!gguf || gguf.installed || !waiting.length) return null
  const install = () => {
    setError('')
    api
      .ggufInstall()
      .then((answer) => {
        if (answer.job) useStore.getState().track(answer.job)
        else if (answer.installed) void useStore.getState().reloadOptions()
      })
      .catch((failed: unknown) => setError(failed instanceof Error ? failed.message : String(failed)))
  }
  const named = waiting.length === 1 ? waiting[0] : t('{0} GGUF models', waiting.length)
  return (
    <div className="flex flex-wrap items-center gap-2 text-[11px] leading-snug text-muted-foreground">
      <span className="min-w-0 flex-1" title={waiting.join(', ')}>
        {gguf.can
          ? t('{0} can be used once the GGUF loader is installed.', named)
          : t('{0} can be used once ComfyUI-GGUF is installed in ComfyUI.', named)}
      </span>
      {gguf.can && (
        <Button variant="outline" size="sm" onClick={install} disabled={installing}>
          {installing ? t('Installing…') : t('Install it ({0})', gguf.download)}
        </Button>
      )}
      {error && <span className="w-full text-destructive">{error}</span>}
    </div>
  )
}

export function Labeled({
  label,
  hint,
  aside,
  describe,
  children,
}: {
  label: string
  hint?: string
  aside?: ReactNode
  describe?: Hint
  children: (id: string) => ReactNode
}) {
  const id = useId()
  const strip = useInHintScope()
  const target = useHintTarget(describe ?? (hint ? { name: label, entry: { summary: hint, source: 'named' } } : null))
  const name = (
    <label htmlFor={id} className="truncate text-xs text-muted-foreground" title={strip ? undefined : (hint ?? label)}>
      {label}
    </label>
  )
  return (
    <div className="flex min-w-0 flex-col gap-1" {...target}>
      {aside ? (
        <div className="flex min-w-0 items-center gap-2">
          {name}
          <span className="ml-auto shrink-0">{aside}</span>
        </div>
      ) : (
        name
      )}
      {children(id)}
    </div>
  )
}

/** Empty the request of its cards, its own words and its references, with `Undo` in the notice. */
export function ClearButton() {
  const can = useStore((state) => clearable(state.request))
  return (
    <button
      type="button"
      aria-label={t('Clear the request')}
      disabled={!can}
      onClick={() => useStore.getState().clearRequest()}
      className="flex h-[26px] items-center gap-1 rounded px-1.5 text-xs text-muted-foreground outline-none hover:text-destructive focus-visible:text-destructive focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:text-disabled-foreground"
    >
      <Eraser className="size-3.5" aria-hidden />
      {t('Clear')}</button>
  )
}

/** What the catalog says of a field of the form. */
const useField = (key: string) => useStore((state) => state.options?.descriptions?.fields[key])

function NumberField({
  name,
  label,
  step = 1,
  field,
  fallback,
}: {
  name: keyof SheetRequest
  label: string
  step?: number
  field: string
  /** What an absent value means. */
  fallback?: number
}) {
  const value = useStore((state) => (state.request?.[name] as number | undefined) ?? fallback)
  const limits = useStore((state) => state.options?.limits[name])
  const setRequest = useStore((state) => state.setRequest)
  const entry = useField(field)
  return (
    <Labeled label={label} describe={{ name: label.replace(/ \(.*\)$/, ''), value: value === undefined ? '' : String(value), entry }}>
      {(id) => (
        <input
          id={id}
          type="number"
          className={FIELD}
          value={value ?? ''}
          min={limits?.[0]}
          max={limits?.[1]}
          step={step}
          onChange={(event) => {
            const parsed = Number(event.target.value)
            if (event.target.value !== '' && !Number.isNaN(parsed)) setRequest({ [name]: parsed })
          }}
        />
      )}
    </Labeled>
  )
}

function ListField({ name, label, choices }: { name: 'sampler' | 'scheduler'; label: string; choices: string[] }) {
  const value = useStore((state) => state.request?.[name])
  const setRequest = useStore((state) => state.setRequest)
  const list = useStore((state) => state.options?.descriptions?.[name === 'sampler' ? 'samplers' : 'schedulers'])
  const entry = useField(name)
  if (!choices.length) return null
  const now = list?.[value ?? '']
  // The field says what the list is; the value chosen says the rest.
  const said = now ? { ...now, summary: [entry?.summary, now.summary].filter(Boolean).join(' ') } : entry
  return (
    <Labeled label={label} describe={{ name: label, value: value ?? '', entry: said }}>
      {(id) => (
        <Select
          id={id}
          className="h-8 bg-background px-2"
          value={value ?? ''}
          options={choices}
          onValueChange={(choice) => setRequest({ [name]: choice })}
          detail={(choice) => <ListDetail entry={list?.[choice]} />}
        />
      )}
    </Labeled>
  )
}

/** What the model in the form is: its family ('' a checkpoint) and the shift it has of its own,
 * where a request can set one (options.sampledAs). */
function useSampledAs() {
  const model = useStore((state) => state.request?.model || state.options?.model || '')
  const options = useStore((state) => state.options)
  const family = options?.modelDefaults?.[model]?.family ?? ''
  return { family, own: options?.sampledAs?.shifts[family], prediction: !family && !!options?.sampledAs?.prediction }
}

/** The shift of a flow model that takes one: empty is the model's own, shown in the field. */
function ShiftField() {
  const value = useStore((state) => state.request?.shift)
  const setRequest = useStore((state) => state.setRequest)
  const entry = useField('shift')
  const { own } = useSampledAs()
  if (own === undefined) return null
  const label = t('Shift (empty: the model’s)')
  return (
    <Labeled label={label} describe={{ name: t('Shift'), value: value === undefined ? String(own) : String(value), entry }}>
      {(id) => (
        <input
          id={id}
          type="number"
          className={FIELD}
          value={value ?? ''}
          placeholder={String(own)}
          min={0.01}
          max={20}
          step={0.25}
          onChange={(event) => {
            const parsed = Number(event.target.value)
            if (event.target.value === '') setRequest({ shift: undefined })
            else if (!Number.isNaN(parsed) && parsed > 0) setRequest({ shift: parsed })
          }}
        />
      )}
    </Labeled>
  )
}

const FROM_FILE = 'file'
/** What an SD 1.x or SDXL checkpoint was trained to predict, where its file does not say. */
function PredictionField() {
  const value = useStore((state) => state.request?.prediction)
  const setRequest = useStore((state) => state.setRequest)
  const entry = useField('prediction')
  const { prediction } = useSampledAs()
  if (!prediction) return null
  const items = [
    { value: FROM_FILE, label: t('As its file says') },
    { value: 'eps', label: 'eps' },
    { value: 'v', label: 'v-pred' },
    { value: 'vz', label: t('v-pred, zero terminal SNR') },
  ]
  const now = items.find((item) => item.value === (value ?? FROM_FILE))
  return (
    <Labeled label={t('Prediction')} describe={{ name: t('Prediction'), value: String(now?.label ?? ''), entry }}>
      {(id) => (
        <Select
          id={id}
          className="h-8 bg-background px-2"
          value={value ?? FROM_FILE}
          items={items}
          onValueChange={(choice) => setRequest({ prediction: choice === FROM_FILE ? undefined : (choice as SheetRequest['prediction']) })}
        />
      )}
    </Labeled>
  )
}

const OWN_VAE = t('The model’s own')

/** The VAE the pictures are made with: the checkpoint's own, or a file of the host's. */
function VaeField() {
  const vaes = useStore((state) => state.options?.vaes ?? [])
  const value = useStore((state) => state.request?.vae ?? '')
  const setRequest = useStore((state) => state.setRequest)
  const entry = useField('vae')
  if (!vaes.length) return null
  return (
    <Labeled label="VAE" describe={{ name: 'VAE', value: value || OWN_VAE, entry }}>
      {(id) => (
        <Select
          id={id}
          className="h-8 bg-background px-2"
          value={value || OWN_VAE}
          options={[OWN_VAE, ...vaes]}
          onValueChange={(choice) => setRequest({ vae: choice === OWN_VAE ? '' : choice })}
        />
      )}
    </Labeled>
  )
}

/** Type a part of a LoRA's name, pick it, and it goes into the request as a chip. */
function LoraField() {
  const loras = useStore((state) => state.options?.loras ?? [])
  const [name, setName] = useState('')
  const listId = useId()
  if (!loras.length) return null
  const known = loras.includes(name)
  const add = () => {
    if (!known) return
    useStore.getState().addChip(name)
    setName('')
  }
  return (
    <Labeled label={t('LoRA ({0})', loras.length)} describe={{ name: 'LoRA', entry: useStore.getState().options?.descriptions?.fields.lora }}>
      {(id) => (
        <div className="flex gap-2">
          <input
            id={id}
            className={FIELD}
            list={listId}
            value={name}
            placeholder={t('Type to find one')}
            spellCheck={false}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') add()
            }}
          />
          <datalist id={listId}>
            {loras.map((entry) => (
              <option key={entry} value={entry} />
            ))}
          </datalist>
          <Button variant="outline" onClick={add} disabled={!known}>
            {t('Add')}</Button>
        </div>
      )}
    </Labeled>
  )
}

const KEYS: [string, string][] = [
  [t('Click or Space'), t('picks a picture, or puts it back')],
  ['X', t('rejects it or undoes the rejection')],
  [t('V or a double-click'), t('opens it large')],
  ['M', t('makes more like it')],
  [t('Left and right arrows'), t('go from picture to picture')],
  [t('Ctrl+Enter in the words'), 'makes a sheet'],
]

const TILE_WIDTH: Record<TileSize, number> = { S: 150, M: 180, L: 240 }

/** The fields of a request, as a panel under the request strip. */
export function RequestForm({ place = 'left-4 top-full mt-1' }: { place?: string }) {
  const options = useStore((state) => state.options)
  const request = useStore((state) => state.request)
  const likeness = useStore((state) => state.likeness)
  const all = useStore((state) => state.formAll)
  const { setRequest, makeSheet, setLikeness, goTo, setFormAll } = useStore.getState()
  // The hidden fields are hidden again when the form closes.
  useEffect(() => () => useStore.getState().setFormAll(false), [])
  if (!options || !request) return null
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      void makeSheet()
    }
  }
  // The fields in the setup's order; those in the grid of numbers and lists that stand next to
  // each other are drawn together (lib/layout.ts).
  const parts = arranged('request', options.setup)
  const hidden = parts.filter((part) => part.hidden).length
  const columns = columnsOf('request', options.setup)
  const field: Record<string, ReactNode> = {
    words: (
      <>
        <Labeled label={t('Words')} aside={<ClearButton />}>
          {(id) => (
            <TagDrop>
              <WordsField
                id={id}
                rows={6}
                autoFocus
                className={AREA}
                value={request.prompt}
                spellCheck={false}
                placeholder={t('What the pictures should show')}
                onChange={(text) => setRequest({ prompt: text })}
                // A LoRA tag typed or pasted here becomes a chip when the field is left.
                onBlur={() => useStore.getState().takeTags()}
                onKeyDown={onKey}
              />
            </TagDrop>
          )}
        </Labeled>
        {request.cards.length + request.refs.length > 0 && (
          <p className="flex items-baseline gap-2 rounded-md border border-chosen/50 bg-chosen/10 px-2 py-1.5 text-xs">
            <span className="min-w-0 flex-1">{t('Plus')}{' '}{fromCompose(request)} {' '}{t('from Compose')}</span>
            <button type="button" className="shrink-0 text-muted-foreground hover:text-foreground hover:underline" onClick={() => goTo('compose')}>
              {t('Show')}</button>
            <button
              type="button"
              className="shrink-0 text-muted-foreground hover:text-foreground hover:underline"
              onClick={() => setRequest({ cards: [], refs: [] })}
            >
              {t('Remove')}</button>
          </p>
        )}
      </>
    ),
    loras: (
      <>
        <LoraField />
        <ChipList />
      </>
    ),
    negative: (
      <Labeled label={t('Negative')}>
        {(id) => (
          <WordsField
            id={id}
            rows={3}
            className={AREA}
            value={request.negative}
            spellCheck={false}
            onChange={(text) => setRequest({ negative: text })}
            onKeyDown={onKey}
          />
        )}
      </Labeled>
    ),
    model: (
      <>
        <ModelPart />
        <GgufNote />
      </>
    ),
    vae: <VaeField />,
    width: <NumberField name="width" label={t('Width')} step={8} field="size" />,
    height: <NumberField name="height" label={t('Height')} step={8} field="size" />,
    steps: <NumberField name="steps" label={t('Steps')} field="steps" />,
    cfg: <NumberField name="cfg" label="CFG" step={0.5} field="cfg" />,
    shift: <ShiftField />,
    prediction: <PredictionField />,
    sampler: <ListField name="sampler" label={t('Sampler')} choices={options.samplers} />,
    scheduler: <ListField name="scheduler" label={t('Schedule')} choices={options.schedulers} />,
    seed: <NumberField name="seed" label={t('Seed (-1: random)')} field="seed" />,
    clipSkip: <NumberField name="clipSkip" label={t('Clip skip (0: the model’s)')} field="clipSkip" />,
    count: <NumberField name="count" label={t('Pictures')} field="count" />,
    batch: <BatchField />,
    early: <EarlyField />,
    turbo: <TurboField />,
    transparent: <TransparentField />,
    seamless: <SeamlessField />,
    likeness: (
      <Labeled
        label={t('More like this: how different')}
        describe={{ name: t('More like this'), value: likeness.toFixed(2), entry: options.descriptions?.fields.variation }}
      >
        {(id) => (
          <div className="flex items-center gap-2">
            <Slider
              id={id}
              label={t('More like this: how different')}
              className="min-w-0 flex-1"
              min={options.variation.min}
              max={options.variation.max}
              step={0.01}
              value={[likeness]}
              onValueChange={([value]) => setLikeness(value)}
            />
            <span className="w-9 text-right text-xs tabular-nums text-muted-foreground">{likeness.toFixed(2)}</span>
          </div>
        )}
      </Labeled>
    ),
    sampling: <SamplingOptions />,
  }
  const runs: string[][] = []
  for (const part of parts) {
    if (part.hidden && !all) continue
    const last = runs[runs.length - 1]
    if (last && REQUEST_GRID.includes(part.id) && REQUEST_GRID.includes(last[0])) last.push(part.id)
    else runs.push([part.id])
  }
  return (
    <HintScope>
    <div
      role="dialog"
      aria-label={t('The request')}
      className={cn(
        'absolute z-30 flex max-h-[calc(100vh-190px)] w-[360px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-lg border bg-card text-left shadow-lg',
        place,
      )}
    >
      <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      {runs.map((run) =>
        REQUEST_GRID.includes(run[0]) ? (
          <div key={run[0]} className="flex flex-col gap-3">
            <div className={cn('grid gap-2', columns === 1 ? 'grid-cols-1' : 'grid-cols-2')}>
              {run.map((id) => (
                <span key={id} className="contents" data-field={id}>
                  {field[id]}
                </span>
              ))}
            </div>
            {run.includes('batch') && <BatchNote />}
          </div>
        ) : (
          <div key={run[0]} className="contents" data-field={run[0]}>
            {field[run[0]]}
          </div>
        ),
      )}
      {hidden > 0 && (
        <button
          type="button"
          className="self-start text-xs text-muted-foreground outline-none hover:text-foreground hover:underline focus-visible:underline"
          onClick={() => setFormAll(!all)}
        >
          {all ? t('Hide the fields hidden in Settings') : t('Show the {0} {0|field|fields} hidden in Settings', hidden)}</button>
      )}
      <p className="text-xs leading-snug text-muted-foreground">{t('Drop a PNG on the page to take it in: its settings fill this form.')}</p>
      </div>
      <HintStrip className="mx-3 mb-2" />
    </div>
    </HintScope>
  )
}

/** What of Compose a request has beside its words: "7 cards and 1 reference picture". */
function fromCompose(request: SheetRequest) {
  const loras = request.loras?.length ?? 0
  return [
    request.cards.length ? t('{0} {0|card|cards}', request.cards.length) : '',
    request.refs.length ? t('{0} reference {0|picture|pictures}', request.refs.length) : '',
    loras ? `${loras} ${loras === 1 ? 'LoRA' : 'LoRAs'}` : '',
  ]
    .filter(Boolean)
    .join(' and ')
}

/** The names of the hidden fields the line of settings can say are in use. */
const HIDDEN_NAMES = (): Record<string, string> => ({
  negative: t('Negative'),
  batch: t('Pictures at once'),
  early: t('Show sheet at halfway'),
  turbo: t('Turbo (TensorRT)'),
  seamless: t('Seamless tile'),
  likeness: t('More like this: how different'),
})

const SMALL_BUTTON =
  'flex h-7 shrink-0 items-center justify-center rounded-md border border-input text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60'

/** The request in one line above the sheets: its words (a button that opens the whole form),
 * its settings as a sentence, the size of the tiles, and the button that asks for a sheet.
 * While a job runs, how far it has got stands in place of that button. */
export function RequestStrip() {
  const options = useStore((state) => state.options)
  const request = useStore((state) => state.request)
  const jobs = useStore((state) => state.jobs)
  const tileSize = useStore((state) => state.tileSize)
  const blocked = useStore(requestBlock)
  const inUse = useStore(hiddenInUse)
  const { setRequest, makeSheet, cancel, goTo, setTileSize, setSamplingOpen, setFormAll } = useStore.getState()
  const [form, setForm] = useState(false)
  const [keys, setKeys] = useState(false)
  const formInside = useRef<HTMLDivElement>(null)
  const keysInside = useRef<HTMLDivElement>(null)
  useClosing(form, () => setForm(false), formInside)
  useClosing(keys, () => setKeys(false), keysInside)
  if (!options || !request) return null
  const running = active(jobs)
  const job = running[0]
  const limits = options.limits.count
  const model = request.model || options.model
  const settings = [
    model ? shortModel(model) : '',
    `${request.width} × ${request.height}`,
    t('{0} {0|step|steps}', request.steps),
    `CFG ${request.cfg}`,
    request.clipSkip ? t('clip skip {0}', request.clipSkip) : '',
    request.shift ? t('shift {0}', request.shift) : '',
    request.prediction ? predictionWords(request.prediction) : '',
    request.vae ? `VAE ${shortModel(request.vae)}` : '',
    request.transparent && options.transparent ? 'transparent' : '',
    request.seamless === 'across' ? t('360° panorama') : request.seamless ? t('seamless') : '',
    request.sampler,
    request.scheduler,
    request.seed < 0 ? t('new seed') : t('seed {0}', request.seed),
    request.regions ? regionsWords(request.regions) : '',
    secondModelWords(request),
  ]
    .filter(Boolean)
    .join(' · ')
  const labels = onLabels(options, request)
  return (
    // The request as one card floating over the sheets (the Composer of the redesign).
    <div className="relative mx-4 mt-3 flex h-11 shrink-0 items-center gap-3 rounded-panel border bg-popover px-3 shadow-elevation-2">
      <div ref={formInside} className="flex min-w-0 shrink items-center">
        <button
          type="button"
          aria-expanded={form}
          aria-label={t('The request: {0}. Press to change it.', request.prompt || 'no words yet')}
          title={t('The words and the settings of the next sheet')}
          onClick={() => setForm(!form)}
          className={cn(SMALL_BUTTON, 'min-w-[140px] max-w-[440px] shrink justify-start gap-1.5 px-2 text-[13px]', form && 'bg-accent')}
        >
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className={cn('min-w-0 truncate', !request.prompt.trim() && 'text-muted-foreground')}>
            {request.prompt.trim() || t('Write what the pictures should show')}
          </span>
        </button>
        {form && <RequestForm />}
      </div>
      {request.cards.length + request.refs.length + (request.loras?.length ?? 0) > 0 && (
        <button
          type="button"
          title={t('Chosen on Compose. Press to see them.')}
          onClick={() => goTo('compose')}
          className="h-6 shrink-0 rounded-full border border-chosen/50 px-2 text-xs text-chosen outline-none hover:bg-chosen/10 focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          + {fromCompose(request)}
        </button>
      )}
      <span className="min-w-0 flex-1 truncate text-xs tabular-nums text-muted-foreground" title={settings}>
        {settings}
        {labels && (
          <button
            type="button"
            className="outline-none hover:text-foreground hover:underline focus-visible:underline"
            onClick={() => {
              setSamplingOpen(true)
              setForm(true)
            }}
          >
            {' '}
            · {labels}
          </button>
        )}
      </span>
      {inUse && (
        // A field hidden in Settings that changes the pictures: said here, and opened with the form.
        <button
          type="button"
          title={t('Hidden in Settings: {0}. Open to view these fields.', inUse.split(',').map((id) => HIDDEN_NAMES()[id] ?? id).join(', '))}
          onClick={() => {
            setFormAll(true)
            setForm(true)
          }}
          className="h-6 shrink-0 rounded-full border border-warning px-2 text-xs text-warning outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          {t('{0} hidden {0|setting|settings} in use', inUse.split(',').length)}
        </button>
      )}
      <TileSizes label={t('Size of the tiles')} value={tileSize} sizes={['S', 'M', 'L'] as TileSize[]} onChange={setTileSize} title={(size) => t('Tiles at least {0} pixels wide', TILE_WIDTH[size])} />
      <span aria-hidden className="h-5 w-px shrink-0 bg-border" />
      {job && (
        <>
          <span className="shrink-0 text-xs tabular-nums text-foreground">
            {jobLine(job, jobs)}
            {running.length > 1 && <span className="text-muted-foreground"> · {running.length - 1} {' '}{t('waiting')}</span>}
          </span>
          <Button variant="outline" size="sm" onClick={() => void cancel(job.id)}>
            {t('Cancel')}</Button>
        </>
      )}
      {/* A sheet can be asked for while a job runs: it waits its turn. */}
      <label className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            {t('Pictures')}<input
              type="number"
              className="h-7 w-10 rounded-md border border-input bg-background text-center text-[13px] tabular-nums text-foreground outline-none [appearance:textfield] focus-visible:ring-2 focus-visible:ring-ring/60 [&::-webkit-inner-spin-button]:appearance-none"
              min={limits?.[0]}
              max={limits?.[1]}
              value={request.count}
              onChange={(event) => {
                const parsed = Number(event.target.value)
                if (event.target.value !== '' && !Number.isNaN(parsed)) setRequest({ count: parsed })
              }}
            />
          </label>
          <Button
            size="sm"
            className={DISABLED}
            onClick={() => void makeSheet()}
            disabled={(!request.prompt.trim() && !request.cards.length) || !!blocked}
            title={blocked || t('Ctrl+Enter in the words')}
          >
            {t('Make a sheet of')}{' '}{request.count}
          </Button>
      <div ref={keysInside} className="flex shrink-0">
        <button type="button" aria-label={t('Keys')} aria-expanded={keys} title={t('Keyboard shortcuts')} onClick={() => setKeys(!keys)} className={cn(SMALL_BUTTON, 'w-7 text-muted-foreground', keys && 'bg-accent')}>
          ?
        </button>
        {keys && (
          <dl role="dialog" aria-label={t('Keys')} className="absolute right-4 top-full z-30 mt-1 grid w-[340px] grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 rounded-lg border bg-card p-3 text-xs shadow-lg">
            {KEYS.map(([key, does]) => [
              <dt key={key} className="text-foreground">
                {key}
              </dt>,
              <dd key={`${key}-does`} className="text-muted-foreground">
                {does}
              </dd>,
            ])}
          </dl>
        )}
      </div>
      <ProgressLine className="bottom-0" />
    </div>
  )
}

const CORNER =
  'flex size-[26px] items-center justify-center rounded-md bg-overlay/70 text-on-overlay backdrop-blur-sm outline-none hover:bg-overlay/90 focus-visible:ring-2 focus-visible:ring-ring/60'

/** A quick action over a picture: glass, readable whatever the picture. */
const GLASS =
  'flex h-7 min-w-7 items-center justify-center gap-1.5 rounded-md bg-overlay/70 px-1.5 text-xs font-medium text-on-overlay backdrop-blur-sm outline-none hover:bg-overlay/90 focus-visible:ring-2 focus-visible:ring-ring/60'

/** One picture of a sheet. Click or Space picks it; X rejects, V opens it large, M asks for
 * more like it; the arrows go to the pictures beside it. */
export function Tile({ picture, sheet }: { picture: Picture; sheet: SheetData }) {
  const { mark, moreLike, view } = useStore.getState()
  const seed = String(picture.params.subseed ?? picture.params.seed ?? '')
  const open = () => view({ ids: sheet.pictures.map((entry) => entry.id), index: sheet.pictures.indexOf(picture), beside: null })
  const onKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const key = event.key.toLowerCase()
    if (key === 'x') void mark(picture.id, { rejected: !picture.rejected })
    else if (key === 'v') open()
    else if (key === 'm') void moreLike(picture.id)
    else if (key === 'arrowright' || key === 'arrowleft') {
      // The tiles of every sheet, in the order they are on the page.
      const tiles = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-tile]'))
      const next = tiles[tiles.indexOf(event.currentTarget) + (key === 'arrowright' ? 1 : -1)]
      if (next) next.focus()
    } else return
    event.preventDefault()
  }
  const checked = checkTitle(picture)
  // The cards its {sg:...} tokens drew, on one line.
  const drawn = picture.params.drawn?.length ? t('Drawn: {0}', picture.params.drawn.map((card) => cardTitle(card.name)).join(', ')) : ''
  return (
    <div className="tile-box group relative">
      <button
        type="button"
        data-tile
        title={[checked, drawn].filter(Boolean).join('\n') || undefined}
        data-seed={seed}
        aria-pressed={picture.picked}
        aria-label={t('Seed {0}: {1}', seed, picture.picked ? 'picked, press to put back' : picture.rejected ? 'rejected, press to pick' : 'press to pick')}
        onClick={() => void mark(picture.id, { picked: !picture.picked })}
        onDoubleClick={open}
        onKeyDown={onKey}
        // The keyboard cursor: a line of the text color, clear of the ring of a picked tile.
        className={cn(
          'block w-full overflow-hidden rounded-panel bg-canvas shadow-elevation-1 outline-none transition-shadow duration-quick group-hover:shadow-elevation-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[5px] focus-visible:outline-foreground',
          picture.picked && 'ring-2 ring-chosen',
        )}
      >
        <img
          src={api.imageUrl(picture.id, 'thumb', picture.early)}
          alt=""
          loading="lazy"
          // Arrives once in its kept place; the whole picture after the half-way one, softly.
          onLoad={(event) => arrive(event.currentTarget, `${picture.id}${picture.early ? ':early' : ''}`, 'quick', picture.early ? 0 : seenEarly(picture.id) ? 0.85 : 0)}
          className={cn('block w-full transition-opacity duration-instant', picture.rejected && 'opacity-35 saturate-[.3]')}
          style={{ aspectRatio: `${picture.width} / ${picture.height}` }}
        />
      </button>
      {/* The check of a picture made with regions; the corner buttons are at the top right. */}
      {/* Under the actions' bar while the tile is pointed at. */}
      <RegionChip picture={picture} fit className="pointer-events-none absolute bottom-2 left-2 group-focus-within:opacity-0 group-hover:opacity-0" />
      {picture.early && (
        <span
          title={t('Shown at half of its steps. It is being carried on to the end, and is whole before it is finished or fixed.')}
          className="pointer-events-none absolute bottom-2 right-2 rounded-full bg-overlay/70 px-1.5 py-0.5 text-2xs font-medium leading-none text-on-overlay backdrop-blur-sm group-focus-within:opacity-0 group-hover:opacity-0"
        >
          {t('Half-way')}</span>
      )}
      {picture.picked && (
        <span className="pointer-events-none absolute left-2 top-2 flex size-5 items-center justify-center rounded-full bg-chosen text-background shadow-elevation-1">
          <Check className="size-3" strokeWidth={3} aria-hidden />
        </span>
      )}
      {picture.rejected ? (
        <button
          type="button"
          aria-label={t('Undo rejection')}
          title={t('Undo rejection (X)')}
          onClick={() => void mark(picture.id, { rejected: false })}
          className={cn(CORNER, 'absolute right-1.5 top-1.5')}
        >
          <Undo2 className="size-3.5" aria-hidden />
        </button>
      ) : (
        // The three quick actions on glass along the foot, each with its key.
        <div className="absolute inset-x-2 bottom-2 hidden items-center gap-1 group-focus-within:flex group-hover:flex">
          <button type="button" aria-label={t('Seed {0}: view large', seed)} title={t('View large (V)')} onClick={open} className={GLASS}>
            <Maximize2 className="size-3.5" aria-hidden />
            <span className="glass-label whitespace-nowrap">{t('Large')}</span>
            <Kbd glass>V</Kbd>
          </button>
          <button type="button" aria-label={t('Seed {0}: more like this', seed)} title={t('More like this (M)')} onClick={() => void moreLike(picture.id)} className={GLASS}>
            <CopyPlus className="size-3.5" aria-hidden />
            <span className="glass-label whitespace-nowrap">{t('More like it')}</span>
            <Kbd glass>M</Kbd>
          </button>
          <button type="button" aria-label={t('Seed {0}: reject', seed)} title={t('Reject (X)')} onClick={() => void mark(picture.id, { rejected: true })} className={cn(GLASS, 'ml-auto')}>
            <X className="size-3.5" aria-hidden />
          </button>
        </div>
      )}
    </div>
  )
}

/** What tells a sheet from its neighbours: the user's own words, its axes, or what it is like. */
function naming(sheet: SheetData): { what: string; more: string } {
  const first = sheet.pictures[0]
  const matrix = first?.params.matrix
  if (matrix) return { what: `${matrix.xname}${matrix.yname ? ` × ${matrix.yname}` : ''}`, more: t('from Compare · seed {0}', String(first.params.seed ?? '')) }
  if (first?.parent) return { what: t('Like seed {0}', String(first.params.seed ?? '')), more: '' }
  if (first?.params.imported !== undefined) return { what: t('Taken in: {0}', first.params.imported || 'a picture'), more: '' }
  // The words as written, apart from what the cards added, when the picture keeps them apart.
  const own = first?.params.own?.prompt ?? first?.params.prompt ?? ''
  return own.trim() ? { what: own, more: '' } : { what: '', more: t('no words of your own') }
}

const time = (seconds: number) => new Date(seconds * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** A sheet: one line that says which it is, then its tiles. While it is being made, the
 * pictures still to come stand in their places as dashed tiles. */
function SheetBlock({ sheet, waiting, oldest }: { sheet: SheetData; waiting?: { what: string }; oldest?: boolean }) {
  const job = useStore((state) => active(state.jobs).find((entry) => entry.sheet === sheet.id))
  const size = useStore((state) => TILE_WIDTH[state.tileSize])
  const request = useStore((state) => state.request)
  const [cursor, setCursor] = useState('') // the seed the keyboard cursor is on, in this sheet
  const first = sheet.pictures[0]
  const prompt = String(first?.params.prompt ?? '')
  const { what, more } = waiting ? { what: waiting.what, more: '' } : naming(sheet)
  const cards = first?.params.cards?.length ?? 0
  const picked = sheet.pictures.filter((picture) => picture.picked).length
  const rejected = sheet.pictures.filter((picture) => picture.rejected).length
  const coming = job ? Math.max(0, job.total - sheet.pictures.length) : 0
  const shape = first ? `${first.width} / ${first.height}` : `${request?.width ?? 1} / ${request?.height ?? 1}`
  const counts = job
    ? t('{0} of {1} arrived', sheet.pictures.length, job.total)
    : [
        t('{0} {0|picture|pictures}', sheet.pictures.length),
        picked ? t('{0} picked', picked) : '',
        rejected ? t('{0} rejected', rejected) : '',
        // The oldest of the kept sheets: what the next sheet deletes of it, by the server's count.
        oldest ? (sheet.deletable ? t('the next sheet deletes {0} {0|draft|drafts}', sheet.deletable) : t('nothing here will be deleted')) : '',
      ]
        .filter(Boolean)
        .join(' · ')
  return (
    <section
      className="flex flex-col gap-1"
      onFocus={(event) => {
        const tile = event.target as HTMLElement
        setCursor(tile.matches('[data-tile]:focus-visible') ? (tile.dataset.seed ?? '') : '')
      }}
      onBlur={() => setCursor('')}
    >
      <header className="flex h-7 items-center gap-3" title={prompt || undefined}>
        <span className="shrink-0 text-[13px] font-semibold tabular-nums">{waiting && !first ? 'now' : time(sheet.created)}</span>
        <h2 className="min-w-0 max-w-[560px] truncate text-[13px]">
          {what}
          {more && <span className={cn('text-xs text-muted-foreground', what && 'ml-2')}>{more}</span>}
        </h2>
        {cards > 0 && (
          <span className="shrink-0 text-xs text-muted-foreground">
            {t('{0} {0|card|cards}', cards)}
          </span>
        )}
        <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
          {cursor && t('cursor on seed {0} · ', cursor)}
          {counts}
        </span>
      </header>
      <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${size}px, 1fr))` }}>
        {sheet.pictures.map((picture) => (
          <Tile key={picture.id} picture={picture} sheet={sheet} />
        ))}
        {Array.from({ length: coming }, (_, place) => {
          const number = sheet.pictures.length + place + 1
          return (
            <div
              key={`coming-${number}`}
              className="flex items-center justify-center rounded-panel border border-dashed border-input text-xs tabular-nums text-muted-foreground"
              style={{ aspectRatio: shape }}
            >
              {number}
              {place === 0 && job?.state === 'running' ? t(' · being made') : ''}
            </div>
          )
        })}
      </div>
    </section>
  )
}

/** The sheets, newest first. A sheet that was asked for stands at the top at once, with a
 * dashed tile for every picture to come, so nothing moves when its pictures arrive. */
export function Sheets() {
  const sheets = useStore((state) => state.sheets)
  const keep = useStore((state) => state.keep)
  const jobs = useStore((state) => state.jobs)
  const words = useStore((state) => state.request?.prompt ?? '')
  const count = useStore((state) => state.request?.count ?? 4)
  const known = new Set(sheets.map((sheet) => sheet.id))
  // Asked for and not begun: no picture of it is in the library yet.
  const asked = active(jobs)
    .filter((job) => job.sheet && !known.has(job.sheet) && job.kind !== 'finish' && job.kind !== 'repaint' && job.kind !== 'extend' && job.kind !== 'redraw' && job.kind !== 'instruct' && job.kind !== 'adjust' && job.kind !== 'addon_tool')
    .reverse()

  // A sheet put above the ones on show ("More like this", a sheet asked for from elsewhere)
  // must not move what is under the pointer: the list is scrolled down by as much as the
  // sheets it had moved down. Not while the list is at its top with the pointer away from
  // it: then the new sheet is simply shown. The browser's own scroll anchoring is off, so the
  // list is not moved twice.
  const list = useRef<HTMLDivElement>(null)
  const inside = useRef(false)
  const placed = useRef(new Map<string, number>())
  // Room below the sheets for that scroll when the list is shorter than its window: a spacer
  // at the end, dropped as soon as the list is scrolled up past it.
  const spacer = useRef<HTMLDivElement>(null)
  const extra = useRef(0)
  const setExtra = (px: number) => {
    extra.current = Math.max(0, Math.ceil(px))
    if (spacer.current) spacer.current.style.height = `${extra.current}px`
  }
  /** Where the sheets end inside the list, in its own scrolled coordinates: the spacer's top. */
  const endOf = (box: HTMLElement) =>
    spacer.current ? spacer.current.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop : box.scrollHeight
  const order = [...asked.map((job) => job.sheet), ...sheets.map((sheet) => sheet.id)]

  // The sheets put above the window that way, not seen yet: once one is ready (its job is over)
  // and still above, a quiet "New sheet above ↑" says where it went. A sheet counts as seen as
  // soon as its top is in the window.
  const unseen = useRef<string[]>([])
  const [above, setAbove] = useState<string[]>([])
  const running = new Set(active(jobs).map((job) => job.sheet))
  const topOf = (box: HTMLElement, key: string) => {
    const block = box.children[order.indexOf(key)] as HTMLElement | undefined
    return block ? block.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop : null
  }
  const look = (box: HTMLElement) => {
    unseen.current = unseen.current.filter((key) => {
      const top = topOf(box, key)
      return top !== null && top < box.scrollTop // gone, or its top is in the window: seen
    })
    const now = unseen.current.filter((key) => known.has(key) && !running.has(key))
    setAbove((was) => (was.join() === now.join() ? was : now))
  }

  useLayoutEffect(() => {
    const box = list.current
    if (!box) {
      placed.current = new Map()
      return
    }
    const now = new Map<string, number>()
    order.forEach((key, place) => {
      const block = box.children[place] as HTMLElement | undefined
      if (block) now.set(key, block.offsetTop)
    })
    const before = placed.current
    const stayed = order.find((key) => before.has(key))
    if (stayed !== undefined && (inside.current || box.scrollTop > 0)) {
      const moved = (now.get(stayed) ?? 0) - (before.get(stayed) ?? 0)
      if (moved > 0) {
        const wanted = box.scrollTop + moved
        // The spacer reaches as far as the window must, once scrolled.
        setExtra(Math.max(extra.current, wanted + box.clientHeight - endOf(box)))
        box.scrollTop = wanted
        const put = order.slice(0, order.indexOf(stayed)).filter((key) => !before.has(key))
        unseen.current = [...put, ...unseen.current.filter((key) => !put.includes(key))]
      }
    }
    placed.current = now
    look(box)
  })

  /** To the newest of the sheets above, in one jump; the note goes once its top is in the window. */
  const toNewest = () => {
    const box = list.current
    const top = box && above.length ? topOf(box, above[0]) : null
    if (box && top !== null) box.scrollTo({ top: Math.max(0, top - 8), behavior: 'instant' })
  }

  if (!sheets.length && !asked.length) {
    return (
      <EmptyState icon={Images} title={t('Nothing to pick yet')}>
        {t('No sheets yet. Write what the pictures should show and press')}{' '}<span className="text-foreground">{t('Make a sheet of')}{' '}{count}</span>.
      </EmptyState>
    )
  }
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {above.length > 0 && (
        <button
          type="button"
          onClick={toNewest}
          className="absolute left-1/2 top-2 z-10 h-7 -translate-x-1/2 rounded-md border border-input bg-card px-3 text-xs text-foreground shadow-md outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          {above.length === 1 ? t('New sheet above ↑') : t('{0} new {0|sheet|sheets} above ↑', above.length)}
        </button>
      )}
    <div
      ref={list}
      className="scroll-thin flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4 pt-2 [overflow-anchor:none]"
      onPointerEnter={() => (inside.current = true)}
      onPointerLeave={() => (inside.current = false)}
      onScroll={(event) => {
        const box = event.currentTarget
        // Once the window no longer reaches past the sheets, the spacer can go without moving them.
        if (extra.current > 0 && box.scrollTop + box.clientHeight <= endOf(box)) setExtra(0)
        look(box)
      }}
    >
      {asked.map((job) => (
        <SheetBlock
          key={job.sheet}
          sheet={{ id: job.sheet, created: 0, pictures: [] }}
          waiting={{ what: job.kind === 'like' ? t('More like one of the pictures') : job.kind === 'matrix' ? t('A sheet from Compare') : words }}
        />
      ))}
      {sheets.map((sheet, place) => (
        <SheetBlock key={sheet.id} sheet={sheet} oldest={keep > 0 && sheets.length >= keep && place === sheets.length - 1} />
      ))}
      {sheets.length > 0 && keep > 0 && (
        <p className="text-xs text-muted-foreground">
          {t('Pick keeps the')}{' '}{keep} {' '}{t('newest sheets. When a new sheet starts, unpicked drafts from the oldest are deleted from disk. Picked pictures and their versions stay.')}</p>
      )}
      <div ref={spacer} aria-hidden className="-mt-4 shrink-0" style={{ height: extra.current }} />
    </div>
    </div>
  )
}
