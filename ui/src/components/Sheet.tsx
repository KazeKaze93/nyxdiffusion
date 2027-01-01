import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Download, Check, ChevronDown, CopyPlus, Eraser, History, Images, Loader2, Maximize2, Pin, PinOff, SlidersHorizontal, TriangleAlert, Undo2, Wand2, X } from 'lucide-react'

import { create } from 'zustand'

import { api } from '@/api'
import { LiveFinish, LiveTile } from '@/components/LiveTile'
import { BatchMenu } from '@/components/BatchMenu'
import { CutRuns, FinishButton } from '@/components/pipelines/FinishPanel'
import { RunMark, TakeButton } from '@/components/pipelines/Take'
import { PinnedPipelines } from '@/components/pipelines/Saved'
import { keptWidth, PullEdge } from '@/components/PullEdge'
import { menuOf } from '@/components/PictureMenu'
import { RegionChip, checkTitle } from '@/components/RegionMark'
import { ofGenerate, nameOf, ownJob, waitingOf } from '@/components/Queue'
import { active, DISABLED, jobLine } from '@/components/Shell'
import { Progress } from '@/components/ui/progress'
import { Button, FOCUS, ICON_GHOST, QUIET_LINK, SMALL_OUTLINE } from '@/components/ui/button'
import { NumberStepper, SeedField } from '@/components/ui/number'
import { BatchStepper } from '@/components/BatchFields'
import { countOf, sizeOf } from '@/lib/batches'
import { lastSeedOf } from '@/lib/numbers'
import type { Seed } from '@/lib/seeds'
import { EmptyState } from '@/components/ui/empty'
import { Kbd } from '@/components/ui/kbd'
import { ownSeed } from '@/lib/captions'
import { useClosing } from '@/lib/closing'
import { lastFrame } from '@/lib/livePicture'
import { arrive, seenEarly } from '@/lib/motion'
import { GAP, fitTiles } from '@/lib/tiles'
import { ModelPart } from '@/components/ModelPart'
import { itemOf, runOf, takeAndFinish, usePipelines } from '@/lib/pipelines'
import { pinNames, type Pin as PinKey } from '@/lib/pins'
import { SizeTools } from '@/components/SizeTools'
import { HintScope, HintNote, ListDetail, useHintTarget, useInHintScope, type Hint } from '@/components/Hint'
import { SamplingOptions } from '@/components/SamplingOptions'
import { Select, Slider, Switch, TileSizes, ToggleGroup } from '@/components/ui/controls'
import { cardTitle } from '@/lib/tokens'
import { ControlChip } from '@/components/ControlMark'
import { pointAt, pointAway } from '@/lib/pointedKeys'
import { keyOf } from '@/lib/keyOf'
import { newestOf, savePictures } from '@/lib/saving'
import { percent, standing } from '@/lib/stage'
import { cn } from '@/lib/utils'
import { TourHint, TourOffer } from '@/components/Tour'
import { useTour, writePrompt } from '@/lib/tour'
import { batchBlock, clearable, familyOf, hiddenInUse, modelOf, requestBlock, resetHidden, sendable, useStore, type TileSize } from '@/store'
import { shortName } from '@/lib/loras'
import { REQUEST_GROUP, REQUEST_GROUPS, REQUEST_HALF, arranged, columnsOf, type RequestGroup } from '@/lib/layout'
import { alongside } from '@/lib/sizes'
import type { Job, Matrix, Picture, Sheet as SheetData, SheetRequest, TurboState } from '@/types'
import { headingOf, lasting, plotName } from '@/lib/axes'
import { storedLanguage, t } from '@/lib/i18n'
import { placeIn } from '@/lib/toolJob'

export const FIELD =
  'h-8 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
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
    <Labeled label={t('Show pictures at halfway')} describe={{ name: t('Show pictures at halfway'), value: early ? t('on') : t('off'), entry }}>
      {(id) => (
        <span className="flex min-h-[26px] items-center gap-2">
          <Switch id={id} checked={early} onCheckedChange={setEarly} />
          {early && !can && (
            <span className="text-2xs leading-snug text-muted-foreground">
              {deepCache ? t('Not with DeepCache') : t('Not with this sampler')}{t(': its pictures are made whole at once.')}</span>
          )}
        </span>
      )}
    </Labeled>
  )
}

/** Batch count and batch size, the same two as over the button (BatchFields). */
function BatchField({ of }: { of: 'count' | 'batch' }) {
  const entry = useField(of)
  const value = useStore((state) => (!state.request ? '' : String(of === 'count' ? countOf(state.request, state.options) : sizeOf(state.request, state.options))))
  const label = of === 'count' ? t('Batch count') : t('Batch size')
  return <Labeled label={label} describe={{ name: label, value, entry }}>{(id) => <BatchStepper of={of} id={id} />}</Labeled>
}

/** Why the sheet goes one picture at a time though more at once are asked for. */
function BatchNote() {
  const why = useStore(batchBlock)
  if (!why) return null
  return <p className="-mt-1 text-2xs leading-snug text-muted-foreground">{why}</p>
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
      hint={t('Pictures have transparent backgrounds and are saved as PNGs: LayerDiffuse, with SDXL checkpoints only. Not with TensorRT.')}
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
      hint={t('Tile: the picture tiles with no seam, its left edge meeting its right and its top its bottom, for textures and patterns. 360° panorama: only its left and right edges meet, for a picture to look round in (make it twice as wide as high). SD 1.5 and SDXL checkpoints. Not with TensorRT.')}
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
  // Not for the model or the request as it stands: that is said, and nothing is offered to download.
  const not = !state.installed && !installing && said?.state === 'off' ? said.why : ''
  const note = !said
    ? ''
    : said.state === 'ready'
      ? t('Built for this checkpoint, LoRAs and size.')
      : said.state === 'build'
        ? t('Built after the next generation, once for this checkpoint, LoRAs and size: about two minutes.')
        : said.state === 'building'
          ? t('Being built for this set.')
          : said.state === 'failed'
            ? t('Could not be built: {0}', said.why)
            : t('{0} Pictures are made without it.', said.why)
  return (
    <Labeled label={t('TensorRT engine')} hint={t('A separate engine that makes each step faster. It is not a Turbo LoRA, and no LoRA or recipe needs it. Each combination of checkpoint, LoRAs and size is built once and saved. A step then takes about 45% less time. The same build handles Hires fix at up to twice the size.')}>
      {(id) =>
        state.installed ? (
          <span className="flex min-h-[26px] items-center gap-2">
            <Switch id={id} checked={turbo} onCheckedChange={setTurbo} />
            {turbo && note && <span className="text-2xs leading-snug text-muted-foreground">{note}</span>}
          </span>
        ) : not ? (
          <span id={id} className="flex min-h-[26px] items-center text-2xs leading-snug text-muted-foreground">{not}</span>
        ) : (
          <span className="flex min-h-[26px] flex-wrap items-center gap-2">
            <Button id={id} variant="outline" size="sm" onClick={install} disabled={installing}>
              {installing ? t('Installing…') : t('Install TensorRT')}
            </Button>
            <span className="text-2xs leading-snug text-muted-foreground">
              {t('For speed only: no LoRA or recipe needs it. Downloads {0} once ({1} on disk).', state.download ?? '', state.disk ?? '')}</span>
            {error && <span className="text-2xs leading-snug text-destructive">{error}</span>}
          </span>
        )
      }
    </Labeled>
  )
}

/** GGUF models found that wait for their loader: said under the model, with the loader installed
 * when asked for (NyxDiffusion's own engine; in ComfyUI it is ComfyUI-GGUF). */
export function GgufNote({ video }: { video?: boolean }) {
  const gguf = useStore((state) => state.options?.gguf)
  const installing = useStore((state) => state.jobs.some((job) => job.kind === 'gguf_install' && /^(waiting|running|paused)$/.test(job.state)))
  const [error, setError] = useState('')
  const waiting = (video ? gguf?.waiting_video : gguf?.waiting) ?? []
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
    <div className="flex flex-wrap items-center gap-2 text-2xs leading-snug text-muted-foreground">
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
      
      title={t('Clear all but negative and settings')}
      disabled={!can}
      onClick={() => useStore.getState().clearRequest()}
      className="flex h-[26px] items-center gap-1 rounded px-1.5 text-xs text-muted-foreground outline-none hover:text-destructive focus-visible:text-destructive focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:text-disabled-foreground"
    >
      <Eraser className="size-3.5" aria-hidden />
      {t('Clear the prompt')}</button>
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
        <NumberStepper
          id={id}
          label={label}
          value={value}
          min={limits?.[0]}
          max={limits?.[1]}
          step={step}
          whole={step >= 1}
          onChange={(parsed) => {
            const { heldSize, request, options } = useStore.getState()
            // The shape held: the other side goes with this one.
            if (heldSize && request && parsed > 0 && (name === 'width' || name === 'height')) {
              const next = alongside(heldSize, request, name, parsed, options?.limits)
              useStore.setState({ heldSize: next })
              setRequest({ width: next.width, height: next.height })
            } else setRequest({ [name]: parsed })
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

/** The schedule, for the models that take one; FLUX.2 and Ideogram have their own. */
function ScheduleField() {
  const choices = useStore((state) => state.options?.schedulers) ?? []
  const own = useStore((state) => !!state.options?.sampledAs?.ownSchedule?.includes(familyOf(state)))
  const label = t('Schedule type')
  if (!own) return <ListField name="scheduler" label={label} choices={choices} />
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="truncate text-xs text-muted-foreground">{label}</span>
      <p className="flex min-h-8 items-center text-xs leading-snug text-muted-foreground">{t('This model has a schedule of its own.')}</p>
    </div>
  )
}

/** What the model in the form is: its family ('' a checkpoint) and the shift it has of its own,
 * where a request can set one (options.sampledAs), its own guidance likewise. */
function useSampledAs() {
  const model = useStore((state) => state.request?.model || state.options?.model || '')
  const options = useStore((state) => state.options)
  const family = options?.modelDefaults?.[model]?.family ?? ''
  return { family, own: options?.sampledAs?.shifts[family], captioned: !!options?.sampledAs?.captioned?.includes(family), guidance: options?.sampledAs?.guided?.includes(family) ? options.modelDefaults[model]?.guidance : undefined, prediction: !family && !!options?.sampledAs?.prediction }
}

/** Clip skip, for the models that have one: the A1111 family's. */
function ClipSkipField() {
  const { family } = useSampledAs()
  return family ? null : <NumberField name="clipSkip" label={t('Clip skip (0: the model’s)')} field="clipSkip" />
}

/** Whether the fields of the variation are opened, and a seed written there while the strength is still empty. */
const useVariation = create<{ open: boolean; seed: Seed }>(() => ({ open: false, seed: -1 }))

/** The seed: random, or a number; the last picture's own is one press away. */
function SeedOf() {
  const value = useStore((state) => state.request?.seed) ?? -1
  const last = useStore((state) => lastSeedOf(state.sheets))
  const setRequest = useStore((state) => state.setRequest)
  const share = useStore((state) => state.request?.variation)
  const open = useVariation((state) => state.open)
  const entry = useField('seed')
  return (
    <Labeled
      label={t('Seed')}
      describe={{ name: t('Seed'), value: String(value), entry }}
      aside={!share && (
        <button type="button" aria-expanded={open} onClick={() => useVariation.setState({ open: !open })} title={t('Variation seed and its strength: the same picture, a little different')} className={cn(QUIET_LINK, 'mr-7 rounded')}>
          {t('Variation')}</button>
      )}
    >
      {(id) => <SeedField id={id} value={value} last={last} onChange={(seed) => setRequest({ seed })} />}
    </Labeled>
  )
}

/** A1111's variation seed and its strength, opened beside the seed or brought by a picture's settings. With the
 * strength empty there is none: opening them changes nothing. */
function VariationFields() {
  const share = useStore((state) => state.request?.variation)
  const { open, seed: written } = useVariation()
  const seed = useStore((state) => state.request?.subseed) ?? written
  const setRequest = useStore((state) => state.setRequest)
  const entry = useField('subseed')
  if (!share && !open) return null
  const none = () => {
    useVariation.setState({ open: true, seed })
    setRequest({ variation: undefined, subseed: undefined })
  }
  const [name, strength] = [t('Variation seed'), t('Variation strength (empty: none)')]
  return (
    <>
      <Labeled label={name} describe={{ name, value: String(seed), entry }}>
        {(id) => <SeedField id={id} label={name} value={seed} onChange={(to) => (share ? setRequest({ subseed: to }) : useVariation.setState({ seed: to }))} />}
      </Labeled>
      <Labeled label={strength} describe={{ name: strength, value: share ? String(share) : '', entry }}>
        {(id) => (
          <NumberStepper id={id} label={strength} value={share} min={0} max={1} step={0.05} onClear={none}
            onChange={(to) => (to > 0 ? setRequest({ variation: to, subseed: seed }) : none())} />
        )}
      </Labeled>
    </>
  )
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
        <NumberStepper id={id} label={label} value={value ?? undefined} start={own} placeholder={String(own)} min={0} max={20} step={0.25}
          onClear={() => setRequest({ shift: undefined })} onChange={(shift) => setRequest({ shift: Math.max(0.01, shift) })} />
      )}
    </Labeled>
  )
}

/** The guidance of FLUX.1 dev, which stands in place of CFG: empty is the model's own, shown in the
 * field. Forge calls it Distilled CFG, ComfyUI FluxGuidance. */
function GuidanceField() {
  const value = useStore((state) => state.request?.guidance)
  const setRequest = useStore((state) => state.setRequest)
  const entry = useField('guidance')
  const { guidance: own } = useSampledAs()
  if (own === undefined) return null
  const label = 'Distilled CFG'
  return (
    <Labeled label={label} describe={{ name: 'Distilled CFG', value: String(value ?? own), entry }}>
      {(id) => (
        <NumberStepper id={id} label={label} value={value ?? undefined} start={own} placeholder={String(own)} min={0} max={30} step={0.5}
          onClear={() => setRequest({ guidance: undefined })} onChange={(guidance) => setRequest({ guidance: Math.max(0.1, guidance) })} />
      )}
    </Labeled>
  )
}

/** The prompt left as it is written, for a model whose text encoder writes a caption of it otherwise (Ideogram 4). */
function AsWrittenField() {
  const on = useStore((state) => !!state.request?.asWritten)
  const setRequest = useStore((state) => state.setRequest)
  const entry = useField('asWritten')
  const { captioned } = useSampledAs()
  if (!captioned) return null
  const label = t('Prompt as written')
  return (
    <Labeled label={label} describe={{ name: label, value: on ? t('on') : t('off'), entry }}>
      {(id) => (
        <span className="flex min-h-[26px] items-center gap-2">
          <Switch id={id} checked={on} onCheckedChange={(value) => setRequest({ asWritten: value || undefined })} />
        </span>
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
  const other = useStore(familyOf) === 'other' // its VAE is chosen under the model
  if (!vaes.length || other) return null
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

/** What each key does: [what, a word before the keys, the keys]. */
const KEYS: { title: string; rows: [string, string, string[]][] }[] = [
  {
    title: t('Picture under the pointer'),
    rows: [
      [t('Pick'), t('a click or'), ['Space']],
      [t('Reject'), '', ['X']],
      [t('Open large'), '', ['V']],
      [t('Make more like it'), '', ['M']],
      [t('Take and finish'), '', ['T']],
      [t('Send to Fix'), '', ['F']],
      [t('Go to the next one'), '', ['←', '→']],
      [t('All actions'), t('right button'), []],
    ],
  },
  {
    title: t('In the large view'),
    rows: [
      [t('Pick, reject'), '', ['P', 'X']],
      [t('Go to the next one'), '', ['←', '→']],
      [t('Fit the window'), '', ['0']],
      [t('The version before, beside it'), '', ['B']],
      [t('Pin to compare'), '', ['C']],
      [t('The picture alone'), '', ['H']],
      [t('Close'), '', ['Esc']],
    ],
  },
]

function KeyRow({ does, word, keys }: { does: string; word: string; keys: string[] }) {
  return (
    <div className="flex min-h-8 items-center gap-2">
      <dt className="min-w-0 flex-1">{does}</dt>
      <dd className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
        {word}
        {keys.map((key) => <Kbd key={key}>{key}</Kbd>)}
      </dd>
    </div>
  )
}

/** The least width of a tile; Auto's is for the batches it does not show large. */
const TILE_WIDTH: Record<TileSize, number> = { Auto: 150, S: 150, M: 180, L: 240 }

export const GROUP_NAMES: Record<RequestGroup, string> = {
  model: t('Model'),
  picture: t('Image'),
  sampling: t('Sampling'),
  more: t('Advanced'),
  speed: t('Performance'),
}
const FOLDED_KEY = 'nyxdiffusion.settingsFolded'
const foldedGroups = (): string[] => {
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(FOLDED_KEY) ?? '[]')
    return Array.isArray(kept) ? kept.filter((one): one is string => REQUEST_GROUPS.includes(one as RequestGroup)) : []
  } catch {
    return []
  }
}

/** The field whose pin stands on it: one for both sides of the size, on the last of them. */
const PIN_AT: Record<string, PinKey> = { model: 'model', width: 'size', height: 'size', steps: 'steps', cfg: 'cfg', sampler: 'sampler', scheduler: 'scheduler', seed: 'seed', count: 'count' }

/** Pins a field in the corner over it: seen when the field is pointed at or has the focus, always
 * while it is pinned. It lies on the line of the label and moves nothing. Tab goes from field to
 * field past it: by the keyboard a field is pinned from inside itself, with Alt+P. */
function PinField({ pin }: { pin: PinKey }) {
  const on = useStore((state) => state.pins.includes(pin))
  const name = pinNames([pin])
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-pressed={on}
      aria-label={t('Pin: {0}', name)}
      aria-keyshortcuts="Alt+P"
      title={on ? t('Pinned: a recipe, the settings of a picture and another model leave it alone. Press it, or Alt+P in the field, to unpin.') : t('Pin it: a recipe, the settings of a picture and another model will leave it alone. In the field: Alt+P')}
      onClick={() => useStore.getState().togglePin(pin)}
      className={cn(
        'absolute -top-1 right-0 flex size-6 items-center justify-center rounded-md bg-card text-muted-foreground hover:bg-accent hover:text-foreground',
        FOCUS,
        on ? 'text-chosen hover:text-chosen' : 'opacity-0 group-hover/field:opacity-100 group-focus-within/field:opacity-100',
      )}
    >
      <Pin className={cn('size-3.5', on && 'fill-current')} aria-hidden />
    </button>
  )
}

/** How many of these fields are not as they are at first; each sampling option that is on is one. */
const changedOf = (ids: string[], request: SheetRequest, usual: SheetRequest) =>
  ids.reduce((sum, id) => {
    if (id === 'sampling') return sum + Object.keys(request.sampling ?? {}).length
    if (!['vae', 'shift', 'guidance', 'prediction', 'clipSkip', 'batch', 'transparent', 'seamless', 'asWritten', 'sampler', 'scheduler', 'steps', 'cfg', 'width', 'height', 'count'].includes(id)) return sum
    const [now, was] = [request[id as keyof SheetRequest], usual[id as keyof SheetRequest]]
    // Off, absent and "the model's own" are one and the same.
    return sum + ((now || '') === (was || '') || (id === 'batch' && (now ?? 1) === (was ?? 1)) ? 0 : 1)
  }, 0)

/** The generation settings, in the place of the request over the button that says them in one
 * line: five groups, each folded as it was left. */
export function RequestForm({ onClose }: { onClose: () => void }) {
  const options = useStore((state) => state.options)
  const request = useStore((state) => state.request)
  const likeness = useStore((state) => state.likeness)
  const all = useStore((state) => state.formAll)
  const { setLikeness, setFormAll } = useStore.getState()
  const [folded, setFolded] = useState(foldedGroups)
  const fold = (group: RequestGroup) => {
    const next = folded.includes(group) ? folded.filter((one) => one !== group) : [...folded, group]
    setFolded(next)
    try {
      window.localStorage.setItem(FOLDED_KEY, JSON.stringify(next))
    } catch {
      // Without storage the choice lasts until the panel closes.
    }
  }
  // What was asked for by name is shown, folded or not: the sampling options, the hidden fields.
  const samplingOpen = useStore((state) => state.samplingOpen)
  const shut = (group: RequestGroup) => folded.includes(group) && !all && !(group === 'more' && samplingOpen)
  // The hidden fields are hidden again when the form closes.
  useEffect(() => () => useStore.getState().setFormAll(false), [])
  if (!options || !request) return null
  // The fields in the setup's order; those in the grid of numbers and lists that stand next to
  // each other are drawn together (lib/layout.ts).
  const parts = arranged('request', options.setup)
  const hidden = parts.filter((part) => part.hidden).length
  const columns = columnsOf('request', options.setup)
  const field: Record<string, ReactNode> = {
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
    guidance: <GuidanceField />,
    shift: <ShiftField />,
    prediction: <PredictionField />,
    sampler: <ListField name="sampler" label={t('Sampler')} choices={options.samplers} />,
    scheduler: <ScheduleField />,
    seed: (
      <>
        <SeedOf />
        <VariationFields />
      </>
    ),
    clipSkip: <ClipSkipField />,
    count: <BatchField of="count" />,
    batch: <BatchField of="batch" />,
    early: <EarlyField />,
    turbo: <TurboField />,
    transparent: <TransparentField />,
    seamless: <SeamlessField />,
    asWritten: <AsWrittenField />,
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
  const visible = parts.filter((part) => all || !part.hidden).map((part) => part.id)
  return (
    <HintScope>
      <section aria-label={t('Generation settings')} className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-11 shrink-0 items-center gap-2 border-b px-4">
          <h2 className="text-sm font-semibold">{t('Generation settings')}</h2>
          <button
            type="button"
            aria-label={t('Close the settings')}
            title={t('Back to the prompt (Esc)')}
            onClick={onClose}
            className={cn(ICON_GHOST, 'ml-auto')}
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>
        <div className="scroll-thin flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-3">
          {REQUEST_GROUPS.map((group) => {
            const ids = visible.filter((id) => REQUEST_GROUP[id] === group)
            if (!ids.length) return null
            const side = ids.filter((id) => id === 'width' || id === 'height').at(-1)
            return (
              <div key={group} role="group" aria-label={GROUP_NAMES[group]} className="border-b py-2 last-of-type:border-b-0">
                <button
                  type="button"
                  aria-expanded={!shut(group)}
                  onClick={() => fold(group)}
                  className="flex h-7 w-full items-center gap-2 rounded-md text-left text-sm font-semibold outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
                >
                  {GROUP_NAMES[group]}
                  {shut(group) && changedOf(ids, request, options.defaults) > 0 && (
                    <span className="text-xs font-normal text-muted-foreground">{t('{0} changed', changedOf(ids, request, options.defaults))}</span>
                  )}
                  <ChevronDown className={cn('ml-auto size-4 text-muted-foreground', shut(group) && '-rotate-90')} aria-hidden />
                </button>
                {!shut(group) && (
                  <div className={cn('mt-1 grid gap-x-2 gap-y-3 pb-1', columns === 1 ? 'grid-cols-1' : 'grid-cols-2')}>
                    {ids.map((id) => (
                      <Fragment key={id}>
                        {/* A field this host or model does not have draws nothing and takes no room. */}
                        <div data-field={id} onKeyDown={(event) => {
                          const pin = PIN_AT[id]
                          if (!pin || event.code !== 'KeyP' || !event.altKey || event.ctrlKey || event.metaKey || (pin === 'model' && !options.models.length)) return
                          event.preventDefault()
                          if (!event.repeat) useStore.getState().togglePin(pin)
                        }} className={cn('group/field relative flex min-w-0 flex-col gap-3 empty:hidden', !REQUEST_HALF.includes(id) && 'col-span-full')}>
                          {field[id]}
                          {PIN_AT[id] && (PIN_AT[id] !== 'size' || id === side) && (id !== 'model' || options.models.length > 0) && <PinField pin={PIN_AT[id]} />}
                        </div>
                        {id === side && (
                          <div className="col-span-full">
                            <SizeTools />
                          </div>
                        )}
                        {id === 'batch' && (
                          <div className="col-span-full empty:hidden">
                            <BatchNote />
                          </div>
                        )}
                      </Fragment>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
          {hidden > 0 && (
            <button
              type="button"
              className={cn(QUIET_LINK, 'mt-2 self-start')}
              onClick={() => setFormAll(!all)}
            >
              {all ? t('Hide the fields hidden in Settings') : t('Show the {0} {0|field|fields} hidden in Settings', hidden)}
            </button>
          )}
          <p className="mt-2 text-xs leading-snug text-muted-foreground">{t('Drop a PNG on the page to take it in: its settings fill this form.')}</p>
        </div>
        <HintNote />
      </section>
    </HintScope>
  )
}

/** The names of the hidden fields the line of settings can say are in use. */
const HIDDEN_NAMES = (): Record<string, string> => ({
  vae: 'VAE',
  transparent: t('Transparent background'),
  scheduler: t('Schedule type'),
  seed: t('Seed'),
  shift: t('Shift'),
  guidance: 'Distilled CFG',
  prediction: t('Prediction'),
  clipSkip: t('Clip skip'),
  sampling: t('Sampling options'),
  batch: t('Batch size'),
  early: t('Show pictures at halfway'),
  turbo: t('TensorRT engine'),
  seamless: t('Seamless tile'),
  asWritten: t('Prompt as written'),
  likeness: t('More like this: how different'),
})

const SMALL_BUTTON =
  SMALL_OUTLINE

/** The request in one line above the sheets: its words (a button that opens the whole form),
 * its settings as a sentence, the size of the tiles, and the button that asks for a sheet.
 * While a job runs, how far it has got stands in place of that button. */
/** How many of the newest batches Results show (library.KEEP_SHEETS). */
const SHOWN_BATCHES = 12

type Kept = { sheets: SheetData[]; keep: number }
/** The batch the next generation deletes drafts of: the last of the kept. Batches brought in from
 * outside take no place among them; plots and comparisons are counted apart (oldestTrial). */
const oldestKept = ({ sheets, keep }: Kept) => (keep > 0 ? sheets.filter((sheet) => !sheet.taken && !sheet.trial)[keep - 1] : undefined)
/** The X/Y/Z plot or comparison of Merge the next one deletes drafts of. */
export const oldestTrial = ({ sheets, keep }: Kept) => (keep > 0 ? sheets.filter((sheet) => sheet.trial)[keep - 1] : undefined)
/** What the next one of its kind deletes of a batch that is the last of the kept. */
export const goingWords = (sheet: SheetData) =>
  !sheet.deletable
    ? t('nothing here will be deleted')
    : sheet.trial
      ? t('the next plot or comparison deletes {0} {0|draft|drafts}', sheet.deletable)
      : t('the next generation deletes {0} {0|draft|drafts}', sheet.deletable)

/** How many batches there are of those kept, and at the limit what the next one deletes; a press explains. */
function BatchHistory() {
  const keep = useStore((state) => state.keep)
  // One older than they are is there by its pin alone: it takes no place of theirs.
  const count = useStore((state) => Math.min(state.sheets.filter((sheet) => !sheet.taken && !sheet.trial).length, SHOWN_BATCHES))
  const some = useStore((state) => state.sheets.length > 0)
  const cleared = useStore((state) => state.sheets.filter((sheet) => state.clearedSheets.includes(sheet.id)).length)
  const oldest = useStore(oldestKept)
  const going = oldest?.deletable ?? 0
  const [open, setOpen] = useState(false)
  const inside = useRef<HTMLDivElement>(null)
  useClosing(open, () => setOpen(false), inside)
  if (!some) return null
  // The very drafts the next batch deletes, so that what is worth keeping is seen in time.
  const leaving = oldest && going > 0 ? oldest.pictures.filter((picture) => oldest.deletes?.includes(picture.id)) : []
  // Results show the newest batches; where more are kept, the count says nothing of a limit.
  const limited = keep > 0 && keep <= SHOWN_BATCHES
  const said = `${limited ? t('Batch history · {0}/{1}', count, keep) : t('Batch history · {0}', count)}${going > 0 ? ` · ${t('the next generation deletes {0} {0|draft|drafts}', going)}` : ''}`
  return (
    <div ref={inside} className="nx-roomy-shrink relative flex min-w-0">
      <button
        type="button"
        aria-label={said}
        title={said}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cn(
          'nx-roomy-shrink h-7 min-w-0 truncate rounded-md px-2 text-xs tabular-nums outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
          going ? 'text-warning' : 'text-muted-foreground hover:text-foreground',
          open && 'bg-accent',
        )}
      >
        {/* No room for the words beside the tabs: the sign and the numbers (index.css, nx-tight). */}
        <span className="nx-tight flex items-center gap-1">
          <History className="size-3.5 shrink-0" aria-hidden />
          {limited ? `${count}/${keep}` : count}
        </span>
        {/* The full sentence is the name of the button and the first line of what it opens: here it
            is short, so that the bar stays one line. */}
        <span className="nx-roomy">
          {limited ? t('Batch history · {0}/{1}', count, keep) : t('Batch history · {0}', count)}
          {going > 0 && (
            <span className="ml-1.5 inline-flex items-center gap-0.5 align-text-bottom">
              <TriangleAlert className="size-3.5" aria-hidden />
              {going}
            </span>
          )}
        </span>
      </button>
      {open && (
        <div role="dialog" aria-label={t('Batch history')} className="absolute right-0 top-full z-30 mt-1 w-[320px] rounded-lg border bg-card p-3 text-xs leading-snug text-muted-foreground shadow-lg">
          {limited
            ? t('Results keep the {0} newest batches. When a new one starts, unpicked drafts of the oldest are deleted from disk. Picked pictures and their versions stay.', keep)
            : keep > 0
              ? t('The Results tab shows the {0} newest batches; older ones are in Library. Automatic cleanup keeps the drafts of the {1} newest.', SHOWN_BATCHES, keep)
              : t('The Results tab shows the {0} newest batches; older ones are in Library. Automatic cleanup of drafts is off.', SHOWN_BATCHES)}
          {keep > 0 && ` ${t('X/Y/Z plots and comparisons of Merge are counted apart, as many of them.')}`}
          {leaving.length > 0 && (
            <div data-leaving className="mt-3 flex flex-col gap-2">
              <span className="text-warning">{t('The next generation deletes {0} {0|draft|drafts}:', leaving.length)}</span>
              <ul className="scroll-thin grid max-h-44 grid-cols-5 gap-1.5 overflow-y-auto p-0.5">
                {leaving.map((picture, index) => (
                  <li key={picture.id}>
                    <button
                      type="button"
                      aria-label={t('Seed {0}: view large', String(picture.params.seed ?? ''))}
                      onClick={() => useStore.getState().view({ ids: leaving.map((one) => one.id), index, beside: null })}
                      className="block w-full overflow-hidden rounded bg-muted outline-none hover:ring-2 hover:ring-input focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <img src={api.imageUrl(picture.id, 'thumb')} alt="" className="aspect-square w-full object-cover" />
                    </button>
                  </li>
                ))}
              </ul>
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                title={t('Add them to the tray and protect them from automatic cleanup')}
                onClick={() => void Promise.all(leaving.map((picture) => useStore.getState().mark(picture.id, { picked: true })))}
              >
                {t('Keep them')}</Button>
            </div>
          )}
          <button
            type="button"
            onClick={() => {
              setOpen(false)
              useStore.getState().showSettings('storage')
            }}
            className="mt-2 block rounded text-foreground underline underline-offset-2 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
          >
            {t('How many to keep')}
          </button>
          {cleared > 0 && (
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                useStore.getState().showCleared()
              }}
              className="mt-2 block rounded text-foreground underline underline-offset-2 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
            >
              {t('Show the {0} cleared {0|batch|batches} again', cleared)}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** Cancel beside Generate, of what was asked for there, whatever the middle shows: never what
 * another station makes. That one is stopped in the list of the queue. */
export function CancelJob() {
  const jobs = useStore((state) => state.jobs)
  const job = ownJob(jobs, ofGenerate)
  if (!job) return null
  return (
    <Button variant="outline" className="h-9 shrink-0" title={job.state === 'waiting' ? t('Takes out of the queue: {0}', job.words || nameOf(job)) : t('Stops: {0}', jobLine(job, jobs))} onClick={() => void (job.state === 'waiting' ? useStore.getState().dropWaiting([job.id]) : useStore.getState().cancel(job.id))}>
      {t('Cancel')}</Button>
  )
}

/** The bar over the results: how far the job at work is, the size of the tiles, the keys. */
export function ResultsBar() {
  const jobs = useStore((state) => state.jobs)
  const tileSize = useStore((state) => state.tileSize)
  const shown = useShownSheets()
  const { clearResults, setTileSize } = useStore.getState()
  const [keys, setKeys] = useState(false)
  const keysInside = useRef<HTMLDivElement>(null)
  useClosing(keys, () => setKeys(false), keysInside)
  const running = active(jobs)
  const job = running[0]
  const waiting = waitingOf(running).filter((one) => one !== job).length
  return (
    <>
      {job && (
        // It takes only the room that is left: nothing beside it moves when a job starts or ends.
        <span className="min-w-8 flex-1 basis-0 truncate text-right text-xs tabular-nums text-foreground" title={jobLine(job, jobs)}>
            {/* A batch says how far it is on its own tile: here only its share, for when it is scrolled away. */}
            {onTiles(job) ? `${Math.round(job.progress * 100)}%` : jobLine(job, jobs)}
            {waiting > 0 && <span className="text-muted-foreground"> · {t('{0} waiting', waiting)}</span>}
        </span>
      )}
      {shown.length > 0 && (
        <button
          type="button"
          onClick={clearResults}
          aria-label={t('Clear results')}
          title={t('Clear results, files stay')}
          className={cn(SMALL_BUTTON, 'gap-1.5 px-2 text-muted-foreground hover:text-foreground')}
        >
          <Eraser className="size-3.5" aria-hidden />
          <span className="nx-roomy">{t('Clear results')}</span>
        </button>
      )}
      <BatchHistory />
      <TileSizes label={t('Size of the tiles')} value={tileSize} sizes={['Auto', 'S', 'M', 'L'] as TileSize[]} onChange={setTileSize} title={(size) => (size === 'Auto' ? t('The newest batch as large as it fits, the older ones small') : t('Tiles at least {0} pixels wide', TILE_WIDTH[size]))} />
      <div ref={keysInside} className="relative flex shrink-0">
        <button type="button" aria-label={t('Keys')} aria-expanded={keys} title={t('Keyboard shortcuts')} onClick={() => setKeys(!keys)} className={cn(SMALL_BUTTON, 'w-7 text-muted-foreground', keys && 'bg-accent')}>
          ?
        </button>
        {keys && (
          <div role="dialog" aria-label={t('Keys')} className="absolute right-0 top-full z-30 mt-1 w-[600px] max-w-[calc(100vw-120px)] rounded-lg border bg-popover p-4 text-sm text-popover-foreground shadow-elevation-3">
            <div className="grid grid-cols-2 gap-x-8">
              {KEYS.map(({ title, rows }) => (
                <section key={title} aria-label={title}>
                  <h3 className="mb-1.5 text-xs font-semibold text-muted-foreground">{title}</h3>
                  <dl className="flex flex-col">
                    {rows.map(([does, word, keys]) => <KeyRow key={does} does={does} word={word} keys={keys} />)}
                  </dl>
                </section>
              ))}
            </div>
            <dl className="mt-2.5 border-t pt-2.5">
              <KeyRow does={t('Generate, from the prompt and its settings')} word="" keys={['Ctrl', 'Enter']} />
            </dl>
          </div>
        )}
      </div>
    </>
  )
}

/** Fields hidden in Settings that change the pictures all the same: said, and opened with the form. */
export function HiddenInUse({ onOpen }: { onOpen: () => void }) {
  const inUse = useStore(hiddenInUse)
  if (!inUse) return null
  const ids = inUse.split(',')
  const named = ids.map((id) => HIDDEN_NAMES()[id] ?? id).join(', ')
  return (
    <div className="flex min-w-0 items-center gap-2">
    <button
      type="button"
      title={t('Hidden in Settings: {0}. Open to view these fields.', named)}
      onClick={() => {
        useStore.getState().setFormAll(true)
        onOpen()
      }}
      aria-label={t('{0} hidden {0|setting|settings} in use', ids.length)}
      className="h-6 min-w-0 truncate rounded-full border border-warning px-2 text-xs text-warning outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
    >
      {t('Hidden, in use: {0}', named)}
    </button>
      <button type="button" onClick={resetHidden} title={t('Put these fields back to their usual values')} className={cn(QUIET_LINK, 'shrink-0 rounded')}>
        {t('Reset')}</button>
    </div>
  )
}

const CORNER =
  'flex size-[26px] items-center justify-center rounded-md bg-overlay/70 text-on-overlay backdrop-blur-sm outline-none hover:bg-overlay/90 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

/** What was done to a picture last, on its tile. */
const MADE_WORDS = { draft: t('Draft'), finished: t('Hires fix'), fixed: t('Fixed'), lettered: t('Lettered') }

/** A quick action over a picture: glass, readable whatever the picture. */
const GLASS =
  'flex h-7 min-w-7 items-center justify-center gap-1.5 rounded-md bg-overlay/70 px-1.5 text-xs font-medium text-on-overlay backdrop-blur-sm outline-none hover:bg-overlay/90 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

/** One picture of a sheet. Click or Space picks it; X rejects, V opens it large, T takes and finishes it, M asks for
 * more like it, for the tile under the mouse or else the one with the focus; the arrows go to the pictures beside it. On a plot A (`onApply`) puts what the
 * axes changed for it into the form. */
export function Tile({ picture, sheet, large, flat, onApply }: { picture: Picture; sheet: SheetData; large?: boolean; /** Close beside others: square, and its rings inside its own place. */ flat?: boolean; onApply?: () => void }) {
  const { mark, moreLike, sendTo, view } = useStore.getState()
  const seed = String(ownSeed(picture.params) ?? '')
  // What was made of it stands for it: Hires fix and Fix are seen where the picture was. In a
  // plot the cells are compared, so each shows what its own values gave.
  const working = useStore((state) => state.tray.find((entry) => entry.id === picture.id))
  const newest = { id: picture.id, final: working?.final || picture.final }
  const last = working?.final ? working.last : picture.last
  // A cell of a plot is there to be compared with its neighbours: it keeps the picture it was made as.
  const shown = flat || picture.params.matrix ? picture.id : newestOf(newest)
  const early = shown === picture.id && picture.early
  const waits = usePipelines((state) => itemOf(runOf(state.told, sheet.id), picture.id)?.state === 'waits')
  const open = () => {
    const { tray } = useStore.getState()
    const ids = sheet.pictures.map((entry) => newestOf(tray.find((one) => one.id === entry.id) ?? entry))
    view({ ids, index: sheet.pictures.indexOf(picture), beside: null })
  }
  const act = (key: string, held = false) => {
    // Held down, a key marks, opens or asks once.
    if (key === 'x') {
      if (!held) void mark(picture.id, { rejected: !picture.rejected })
    } else if (key === 'v') {
      if (!held) open()
    } else if (key === 'm') {
      if (!held) void moreLike(picture.id)
    }
    else if (key === 't') {
      if (!held) void takeAndFinish(picture, sheet.id)
    } else if (key === 'f') void sendTo(picture.id, 'fix')
    else if (key === 'a' && onApply) onApply()
    else return false
    return true
  }
  // The last frame it was seen as while it was made, under the file until that is there.
  const [guess] = useState(() => lastFrame(picture.id))
  const under = [large && api.imageUrl(shown, 'thumb', early), shown === picture.id && guess].filter(Boolean)
  // The newest `act`, for the keys pressed while the mouse is over the tile.
  const acts = useRef(act)
  acts.current = act
  const onKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const key = keyOf(event)
    if (act(key, event.repeat)) return event.preventDefault()
    if (key === 'arrowright' || key === 'arrowleft') {
      // The tiles of every sheet, in the order they are on the page.
      const tiles = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-tile]'))
      const next = tiles[tiles.indexOf(event.currentTarget) + (key === 'arrowright' ? 1 : -1)]
      if (next) next.focus()
    } else return
    event.preventDefault()
  }
  const checked = checkTitle(picture)
  // The newcomer's tour points at its Download: the actions stand on it without the pointer.
  const toured = useTour((state) => state.phase === 'on' && state.at === 'save' && state.picture === picture.id)
  return (
    <div
      data-tour-tile={picture.id}
      className="tile-box group relative"
      onContextMenu={menuOf(picture.id)}
      onPointerMove={(event) => {
        if (event.pointerType === 'mouse') pointAt(event.currentTarget, acts, event.clientX, event.clientY)
      }}
      onPointerLeave={(event) => pointAway(event.currentTarget)}
    >
      <button
        type="button"
        data-tile
        title={checked || undefined}
        data-seed={seed}
        aria-pressed={picture.picked}
        aria-label={t('Seed {0}: {1}', seed, picture.picked ? t('picked, press to put back') : picture.rejected ? t('rejected, press to pick') : t('press to pick'))}
        onClick={() => void mark(picture.id, { picked: !picture.picked })}
        onDoubleClick={open}
        onKeyDown={onKey}
        onFocus={() => useStore.setState({ pointedPicture: picture.id })}
        // The keyboard cursor: a line of the text color, clear of the ring of a picked tile.
        className={cn(
          'block w-full overflow-hidden bg-canvas outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-foreground',
          flat ? 'focus-visible:-outline-offset-[6px]' : 'rounded-panel shadow-elevation-1 transition-shadow duration-quick group-hover:shadow-elevation-2 focus-visible:outline-offset-[5px]',
          picture.picked && 'ring-2 ring-chosen',
        )}
      >
        <img
          src={api.imageUrl(shown, large ? 'full' : 'thumb', early)}
          alt=""
          loading="lazy"
          // Arrives once in its kept place; the whole picture after the half-way one, softly.
          // One seen while it was made takes the place of its last frame at once.
          onLoad={(event) => arrive(event.currentTarget, `${shown}${early ? ':early' : ''}`, 'quick', guess ? 1 : picture.early ? 0 : seenEarly(picture.id) ? 0.85 : 0)}
          className={cn('block w-full object-cover transition-opacity duration-instant', picture.rejected && 'opacity-35 saturate-[.3]')}
          // Large: the small picture stands in until the whole one is there.
          style={{ aspectRatio: `${picture.width} / ${picture.height}`, ...(under.length ? { backgroundImage: under.map((url) => `url("${url}")`).join(', '), backgroundSize: 'cover' } : {}) }}
        />
      </button>
      {/* The check of a picture made with regions; the corner buttons are at the top right. */}
      {/* Under the actions' bar while the tile is pointed at. */}
      {!picture.early && (
        <div className={cn('pointer-events-none absolute inset-x-2 bottom-2 flex flex-col items-start gap-1 group-focus-within:opacity-0 group-hover:opacity-0', toured && 'opacity-0')}>
          <ControlChip picture={picture} className="max-w-full" />
          <RegionChip picture={picture} fit />
        </div>
      )}
      {picture.early && (
        <span
          title={t('Shown at half of its steps. It is being completed, and is whole before Hires fix or fixing.')}
          className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-overlay/70 px-2 py-1.5 text-xs font-medium text-on-overlay group-focus-within:opacity-0 group-hover:opacity-0"
        >
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
          {t('Not finished yet')}</span>
      )}
      {picture.picked && (
        <span className="pointer-events-none absolute left-2 top-2 flex size-5 items-center justify-center rounded-full bg-chosen text-chosen-foreground shadow-elevation-1">
          <Check className="size-3" strokeWidth={3} aria-hidden />
        </span>
      )}
      {newest.final && last && (
        <span data-made={last} className={cn('pointer-events-none absolute top-2 rounded bg-overlay/70 px-1.5 py-1 text-2xs font-medium leading-none text-on-overlay', picture.picked ? 'left-9' : 'left-2')}>
          {MADE_WORDS[last]}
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
      ) : waits ? null : (
        // The three quick actions on glass along the foot, each with its key.
        <div data-acts className={cn('absolute inset-x-2 bottom-2 items-center gap-1 group-focus-within:flex group-hover:flex', toured ? 'flex' : 'hidden')}>
          <TakeButton picture={picture} sheet={sheet.id} className={GLASS} />
          <button type="button" aria-label={t('Seed {0}: view large', seed)} title={t('View large (V)')} onClick={open} className={GLASS}>
            <Maximize2 className="size-3.5" aria-hidden />
            <span className="glass-label whitespace-nowrap">{t('Large')}</span>
            <Kbd glass>V</Kbd>
          </button>
          {onApply && (
            <button type="button" aria-label={t('Seed {0}: apply its settings', seed)} title={t('Apply its settings (A)')} onClick={onApply} className={GLASS}>
              <SlidersHorizontal className="size-3.5" aria-hidden />
              <span className="glass-label whitespace-nowrap">{t('Apply')}</span>
              <Kbd glass>A</Kbd>
            </button>
          )}
          <button type="button" aria-label={t('Seed {0}: send to Fix', seed)} title={t('Send to Fix (F)')} onClick={() => void sendTo(picture.id, 'fix')} className={GLASS}>
            <Wand2 className="size-3.5" aria-hidden />
            <span className="glass-label whitespace-nowrap">{t('Fix')}</span>
            <Kbd glass>F</Kbd>
          </button>
          <button type="button" aria-label={t('Seed {0}: more like this', seed)} title={t('More like this (M)')} onClick={() => void moreLike(picture.id)} className={GLASS}>
            <CopyPlus className="size-3.5" aria-hidden />
            <span className="glass-label whitespace-nowrap">{t('More like it')}</span>
            <Kbd glass>M</Kbd>
          </button>
          {!early && (
            <button type="button" data-tour-save aria-label={t('Seed {0}: download', seed)} title={t('Download')} onClick={() => void savePictures([{ ...picture, final: newest.final }])} className={GLASS}>
              <Download className="size-3.5" aria-hidden />
              <span className="glass-label whitespace-nowrap">{t('Download')}</span>
            </button>
          )}
          <button type="button" aria-label={t('Seed {0}: reject', seed)} title={t('Reject (X)')} onClick={() => void mark(picture.id, { rejected: true })} className={cn(GLASS, 'ml-auto')}>
            <X className="size-3.5" aria-hidden />
          </button>
        </div>
      )}
      <LiveFinish id={picture.id} />
      <RunMark picture={picture} sheet={sheet.id} />
      {!!picture.took && !picture.rejected && (
        <span data-took className="pointer-events-none absolute right-2 top-2 hidden rounded bg-overlay/70 px-1.5 py-1 text-2xs font-medium leading-none tabular-nums text-on-overlay group-focus-within:block group-hover:block">
          {lasting(picture.took)}
        </span>
      )}
    </div>
  )
}

/** Under a picture of a plot or of a comparison: what it is there. */
const placeOf = ({ params: { matrix, compare } }: Picture) => (matrix ? placeName(matrix) : (compare?.labels[compare.at] ?? ''))

/** What tells a sheet from its neighbours: the user's own words, its axes, or what it is like. */
function naming(sheet: SheetData): { what: string; more: string } {
  const first = sheet.pictures[0]
  const matrix = first?.params.matrix
  if (matrix) return { what: plotName(matrix), more: t('X/Y/Z plot · seed {0}', String(first.params.seed ?? '')) }
  const compare = first?.params.compare
  if (compare) return { what: compare.labels.join(' · '), more: t('Compare · seed {0}', String(first.params.seed ?? '')) }
  if (first?.parent) return { what: t('Like seed {0}', String(first.params.seed ?? '')), more: '' }
  if (first?.found) return { what: t('Brought back from the disk'), more: '' }
  if (first?.params.imported !== undefined) return { what: t('Taken in: {0}', first.params.imported || t('a picture')), more: '' }
  // The words as written, apart from what the cards added, when the picture keeps them apart.
  const own = first?.params.own?.prompt ?? first?.params.prompt ?? ''
  if (own.trim()) return { what: own, more: '' }
  // Put together from styles alone: they are its name.
  const styles = [...(first?.params.cards ?? []), ...(first?.params.drawn ?? [])].map((card) => cardTitle(card.name))
  return styles.length ? { what: [...new Set(styles)].join(', '), more: '' } : { what: '', more: t('empty prompt') }
}

/** When it was made: the time alone for today, the day beside it for any other. */
const time = (seconds: number) => {
  const at = new Date(seconds * 1000)
  const today = at.toDateString() === new Date().toDateString()
  return at.toLocaleString(storedLanguage(), { ...(today ? {} : { day: 'numeric', month: 'short' }), hour: '2-digit', minute: '2-digit' })
}

/** The jobs that make a batch: how far they are is said on the tile being made. */
export const onTiles = (job: Job) => !!job.sheet && (job.kind === 'sheet' || job.kind === 'like' || job.kind === 'matrix')

/** How far a job at work has got, as a bar. */
export function JobBar({ job, className }: { job: Job; className?: string }) {
  return <Progress label={t('Generating')} share={standing(job).share} className={className} />
}

/** How far a batch has got, on the tile being made: which picture, the step, the share of it all. */
function Making({ job }: { job: Job }) {
  if (job.state !== 'running') return <>{t('Waiting')}</>
  const now = standing(job)
  const said = [
    t('{0} of {1}', placeIn(job), job.total),
    job.steps ? t('step {0} of {1}', job.step ?? 0, job.steps) : '',
    now.doing,
    percent(now.share),
  ]
  return (
    <>
      <span className="text-foreground">{said.filter(Boolean).join(' · ')}</span>
      <JobBar job={job} className="w-full max-w-60" />
    </>
  )
}

/** A plot's pictures in reading order: layer by layer, row by row. */
const inPlaces = (pictures: Picture[]) =>
  [...pictures].sort((a, b) => {
    const [one, two] = [a.params.matrix, b.params.matrix]
    return (one?.z ?? 0) - (two?.z ?? 0) || (one?.y ?? 0) - (two?.y ?? 0) || (one?.x ?? 0) - (two?.x ?? 0)
  })

/** The values of the axes a picture of a plot stands at. */
const placeName = (plot: Matrix) =>
  [headingOf(plot.xname, plot.xs[plot.x] ?? ''), plot.yname && headingOf(plot.yname, plot.ys[plot.y] ?? ''), plot.zname && headingOf(plot.zname, plot.zs?.[plot.z ?? 0] ?? '')].filter(Boolean).join(' · ')

/** The longer side of the small pictures the server keeps (library.py's THUMB_SIDE). */
const THUMB_SIDE = 448
/** The room for the batch shown large: the inside of the list. */
interface Room {
  width: number
  height: number
}

/** A sheet: one line that says which it is, then its tiles. While it is being made, the
 * pictures still to come stand in their places as dashed tiles. */
function SheetBlock({ sheet, waiting, oldest, room }: { sheet: SheetData; waiting?: { what: string }; oldest?: boolean; room?: Room }) {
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
  const took = sheet.pictures.reduce((sum, picture) => sum + (picture.took ?? 0), 0)
  // Finishing is offered where there is something to finish: on the newest batch always, on another once a picture is picked or a run is there.
  const newest = useStore((state) => state.sheets[0]?.id === sheet.id)
  const finishing = usePipelines((state) => !!runOf(state.told, sheet.id))
  const finishes = !job && sheet.pictures.some((picture) => picture.kind === 'draft' && !picture.params.page) && (newest || finishing || picked > 0)
  const coming = job ? Math.max(0, job.total - sheet.pictures.length) : 0
  // Not made yet: the size it was asked for in, whatever the form says since.
  const [wide, high] = job?.width && job.height ? [job.width, job.height] : [request?.width ?? 1, request?.height ?? 1]
  const shape = first ? `${first.width} / ${first.height}` : `${wide} / ${high}`
  const ratio = first ? first.width / first.height : wide / high
  // A plot keeps its rows and columns: as many tiles across as its first axis has values.
  const plot = first?.params.matrix
  const across = plot && plot.xs.length > 1 && plot.ys.length > 1 ? plot.xs.length : 0
  const fit = room && !across ? fitTiles(sheet.pictures.length + coming, ratio, room.width, room.height) : null
  // Wider than the small pictures are: the whole ones are shown.
  const large = !!fit && Math.max(fit.width, fit.width / ratio) * window.devicePixelRatio > THUMB_SIDE
  const counts = job
    ? ''
    : [
        t('{0} {0|picture|pictures}', sheet.pictures.length),
        picked ? t('{0} picked', picked) : '',
        rejected ? t('{0} rejected', rejected) : '',
        took ? t('made in {0}', lasting(took)) : '',
        // The oldest of the kept sheets: what the next sheet deletes of it, by the server's count.
        oldest ? goingWords(sheet) : '',
      ]
        .filter(Boolean)
        .join(' · ')
  return (
    <section
      data-sheet={sheet.id}
      className="flex flex-col gap-1"
      onFocus={(event) => {
        const tile = event.target as HTMLElement
        setCursor(tile.matches('[data-tile]:focus-visible') ? (tile.dataset.seed ?? '') : '')
      }}
      onBlur={() => setCursor('')}
    >
      <div className="nx-batch-line">
      <header className="flex min-h-7 items-center gap-x-3" title={prompt || undefined}>
        <span className="shrink-0 text-sm font-semibold tabular-nums">{waiting && !first ? t('now') : time(sheet.created)}</span>
        <h2 className="min-w-0 max-w-[560px] shrink-[99] truncate text-sm">
          {what}
          {more && <span className={cn('text-xs text-muted-foreground', what && 'ml-2')}>{more}</span>}
        </h2>
        {cards > 0 && (
          <span className="shrink-0 text-xs text-muted-foreground">
            {t('{0} {0|style|styles}', cards)}
          </span>
        )}
        {/* After the words the counts give way, never the menu at the end. */}
        <span className="ml-auto min-w-0 truncate text-xs tabular-nums text-muted-foreground" title={counts || undefined}>
          {cursor && t('cursor on seed {0} · ', cursor)}
          {counts}
        </span>
        {finishes && (
          <span data-batch-acts className="flex min-w-0 shrink-0 items-center gap-1.5">
            <PinnedPipelines sheet={sheet} />
            <FinishButton sheet={sheet} />
          </span>
        )}
        {!job && first && <PinButton sheet={sheet.id} />}
        {!job && <BatchMenu sheet={sheet} name={what || more} />}
        {job?.state === 'waiting' && (
          <button
            type="button"
            aria-label={t('Remove from the queue: {0}', what || nameOf(job))}
            title={t('Remove from the queue')}
            onClick={() => void useStore.getState().dropWaiting([job.id])}
            className={cn(ICON_GHOST, 'size-7 shrink-0')}
          >
            <X className="size-4" aria-hidden />
          </button>
        )}
      </header>
      </div>
      <div
        className="grid"
        data-fit={fit ? fit.columns : undefined}
        style={{ gap: GAP, justifyContent: fit ? 'center' : undefined, gridTemplateColumns: across ? `repeat(${across}, minmax(0, ${Math.max(size, room ? Math.min(room.width / across, (room.height / 2) * ratio) : size)}px))` : fit ? `repeat(${fit.columns}, ${fit.width}px)` : `repeat(auto-fill, minmax(min(100%, ${size}px), 1fr))` }}
      >
        {(across ? inPlaces(sheet.pictures) : sheet.pictures).map((picture) =>
          picture.params.matrix || picture.params.compare ? (
            <figure
              key={picture.id}
              className="flex min-w-0 flex-col gap-1"
              // In its own cell, so that a picture missing or still to come leaves its place empty.
              style={across && picture.params.matrix ? { gridColumn: picture.params.matrix.x + 1, gridRow: (picture.params.matrix.z ?? 0) * picture.params.matrix.ys.length + picture.params.matrix.y + 1 } : undefined}
            >
              <Tile picture={picture} sheet={sheet} large={large} />
              <figcaption className="truncate text-xs tabular-nums text-muted-foreground" title={placeOf(picture)}>
                {placeOf(picture)}
              </figcaption>
            </figure>
          ) : (
            <Tile key={picture.id} picture={picture} sheet={sheet} large={large} />
          ),
        )}
        {Array.from({ length: coming }, (_, place) => {
          const number = sheet.pictures.length + place + 1
          return <LiveTile key={`coming-${number}`} job={job} place={place} number={number} shape={shape} said={job && <Making job={job} />} />
        })}
      </div>
    </section>
  )
}

/** The pin of a batch, on its line. */
export function PinButton({ sheet }: { sheet: string }) {
  const pinned = useStore((state) => state.pinned === sheet)
  const label = pinned ? t('Unpin') : t('Pin beside the new ones')
  return (
    <button
      type="button"
      aria-pressed={pinned}
      aria-label={label}
      title={pinned ? label : t('Pin: the batch stays in sight, large, while new ones are made, and its drafts are not deleted')}
      onClick={() => void useStore.getState().pinSheet(pinned ? '' : sheet)}
      className={cn(ICON_GHOST, '-mr-2 size-7 shrink-0', pinned && 'text-chosen-text')}
    >
      {pinned ? <PinOff className="size-4" aria-hidden /> : <Pin className="size-4" aria-hidden />}
    </button>
  )
}

/** Neighbouring batches of one picture put together, three and more; every other batch alone. */
export function gathered(sheets: SheetData[], may: (sheet: SheetData) => boolean): SheetData[][] {
  const groups: SheetData[][] = []
  let run: SheetData[] = []
  const close = () => {
    if (run.length > 2) groups.push(run)
    else for (const one of run) groups.push([one])
    run = []
  }
  for (const sheet of sheets) {
    if (sheet.pictures.length === 1 && !sheet.trial && may(sheet)) run.push(sheet)
    else {
      close()
      groups.push([sheet])
    }
  }
  close()
  return groups
}

/** Earlier batches of one picture each: one grid instead of a line for every picture. */
function Singles({ sheets }: { sheets: SheetData[] }) {
  const size = useStore((state) => TILE_WIDTH[state.tileSize])
  const from = time(sheets[sheets.length - 1].created)
  const to = time(sheets[0].created)
  return (
    <section className="flex flex-col gap-1">
      <header className="flex h-7 items-center gap-3">
        <span className="shrink-0 text-sm font-semibold tabular-nums">{from === to ? to : `${from} – ${to}`}</span>
        <h2 className="min-w-0 shrink-[99] truncate text-sm">{t('Single pictures')}</h2>
        <span className="ml-auto min-w-0 truncate text-xs tabular-nums text-muted-foreground">{t('{0} {0|picture|pictures}', sheets.length)}</span>
      </header>
      <div className="grid" style={{ gap: GAP, gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${size}px), 1fr))` }}>
        {sheets.map((sheet) => (
          <figure key={sheet.id} data-sheet={sheet.id} className="flex min-w-0 flex-col gap-1">
            <Tile picture={sheet.pictures[0]} sheet={sheet} />
            <figcaption className="flex items-center gap-1 text-xs text-muted-foreground">
              <span className="min-w-0 flex-1 truncate" title={String(sheet.pictures[0].params.prompt ?? '')}>
                {naming(sheet).what || naming(sheet).more}
              </span>
              <BatchMenu sheet={sheet} name={naming(sheet).what || naming(sheet).more} />
            </figcaption>
          </figure>
        ))}
      </div>
    </section>
  )
}

/** The sheets, newest first. A sheet that was asked for stands at the top at once, with a
 * dashed tile for every picture to come, so nothing moves when its pictures arrive. */
/** The results before the first picture. With nothing to generate yet, the two ways to begin; once
 * there is a prompt or a style, what will be made and the button that makes it. */
function NothingYet() {
  const request = useStore((state) => state.request)
  const model = useStore(modelOf)
  const blocked = useStore(requestBlock)
  const { setMiddle, makeSheet } = useStore.getState()
  const cleared = useStore((state) => state.sheets.length)
  const none = useStore((state) => state.options?.models.length === 0)
  if (!request) return null
  // Taken off the screen by hand is another thing than nothing made: the batches are there.
  if (cleared > 0)
    return (
      <EmptyState
        icon={Images}
        title={t('Results are cleared')}
        action={
          <Button variant="outline" onClick={() => useStore.getState().showCleared()}>
            {t('Show the {0} cleared {0|batch|batches} again', cleared)}
          </Button>
        }
      >
        {t('The files are kept. New pictures will appear here.')}
      </EmptyState>
    )
  // Without a model neither a prompt nor a style makes anything: the models to start with come first.
  if (none)
    return (
      <EmptyState
        icon={Images}
        title={t('There is no model yet')}
        action={
          <div className="flex flex-col items-center gap-1.5">
            <Button data-tour="model" onClick={() => useStore.getState().openCatalog('start')}>{t('Choose a model')}</Button>
            <TourHint steps={['model']} />
            <TourOffer quiet />
          </div>
        }
      >
        {t('Pictures are made by a model. Download one to start with, or')}{' '}
        <button type="button" className={QUIET_LINK} onClick={() => useStore.getState().showSettings('modelFolders')}>{t('add the folder where yours are')}</button>.
      </EmptyState>
    )
  const words = request.prompt.trim()
  const styles = request.cards.map((card) => cardTitle(card.name))
  const ready = !!words || styles.length > 0
  const toStyles = (
    <Button variant="outline" onClick={() => setMiddle('styles')}>
      {t('Choose styles')}
    </Button>
  )
  return (
    <EmptyState
      icon={Images}
      title={ready ? t('Ready to generate') : t('No pictures yet')}
      action={
        <div className="flex flex-col items-center gap-6">
        <div className="flex flex-wrap justify-center gap-2">
          {ready ? (
            <Button className={DISABLED} disabled={!!blocked} onClick={() => void makeSheet()} title={t('Generate (Ctrl+Enter)')}>
              {t('Generate {0}', request.count)}
            </Button>
          ) : (
            // The prompt has one field, in the panel at the right: the way there.
            <Button onClick={writePrompt}>{t('Write a prompt')}</Button>
          )}
          {toStyles}
        </div>
        <TourOffer />
        </div>
      }
    >
      {ready ? (
        <>
          <span className="line-clamp-3 break-words text-foreground">{words || styles.join(', ')}</span>
          <span className="mt-1 block tabular-nums">
            {[shortName(model), `${request.width} × ${request.height}`, words && styles.length > 0 && t('{0} {0|style|styles}', styles.length)].filter(Boolean).join(' · ')}
          </span>
          {blocked && <span className="mt-1 block text-warning">{blocked}</span>}
        </>
      ) : (
        t('Describe the picture in the panel on the right, or put it together from styles.')
      )}
    </EmptyState>
  )
}

/** The batches on the results: all but those taken off by hand, and the pinned one, which has a place of its own. */
export function useShownSheets() {
  const sheets = useStore((state) => state.sheets)
  const cleared = useStore((state) => state.clearedSheets)
  const pinned = useStore((state) => state.pinned)
  return useMemo(() => (cleared.length || pinned ? sheets.filter((sheet) => !cleared.includes(sheet.id) && sheet.id !== pinned) : sheets), [sheets, cleared, pinned])
}

/** Where the list of results was left, and its newest sheet then. */
const leftAt = { newest: '', top: 0 }

/** The room of a list, its padding left out, measured anew as it changes. */
function useRoom(list: React.RefObject<HTMLDivElement | null>, there: boolean) {
  const [room, setRoom] = useState<Room>()
  useLayoutEffect(() => {
    const box = list.current
    if (!box) return
    const measure = () => {
      const style = getComputedStyle(box)
      const width = box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      setRoom((was) => (was && was.width === width && was.height === box.clientHeight ? was : { width, height: box.clientHeight }))
    }
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(box)
    return () => watch.disconnect()
  }, [list, there])
  return room
}

const PINNED = keptWidth('nyxdiffusion.pinnedWidth', { least: 240, usual: 420, most: 1400 })

/** The pinned batch, as large as its place takes it: beside the others, or over them where the
 * middle is narrow (index.css, nx-pinned). */
function Pinned({ sheet }: { sheet: SheetData }) {
  const list = useRef<HTMLDivElement>(null)
  const room = useRoom(list, true)
  const width = PINNED.useWidth((state) => state.width)
  return (
    <section aria-label={t('Pinned batch')} className="nx-pinned relative flex shrink-0 border-border bg-card" style={{ '--nx-pinned': `${width}px` } as React.CSSProperties}>
      <div ref={list} className="scroll-thin min-w-0 flex-1 overflow-y-auto px-4 pb-4 pt-2">
        <SheetBlock sheet={sheet} room={room} />
      </div>
      <div className="nx-pinned-edge">
        <PullEdge side="right" label={t('Width of the pinned batch')} width={width} kept={PINNED} />
      </div>
    </section>
  )
}

export function Sheets() {
  const pinned = useStore((state) => (state.pinned ? state.sheets.find((sheet) => sheet.id === state.pinned) : undefined))
  return (
    <div className="nx-pins flex min-h-0 flex-1">
      <div className="nx-pins-row flex min-h-0 min-w-0 flex-1">
        {pinned && <Pinned key={pinned.id} sheet={pinned} />}
        <SheetList alone={!pinned} />
      </div>
    </div>
  )
}

/** `alone`: no batch is pinned beside it. */
function SheetList({ alone }: { alone: boolean }) {
  const sheets = useShownSheets()
  const jobs = useStore((state) => state.jobs)
  const words = useStore((state) => state.request?.prompt ?? '')
  // What the next batch deletes: the last of the kept, counted with those off the screen.
  const oldest = useStore((state) => oldestKept(state)?.id ?? '')
  const oldTrial = useStore((state) => oldestTrial(state)?.id ?? '')
  const plots = useStore((state) => state.matrixAsked)
  const known = new Set(sheets.map((sheet) => sheet.id))
  // Asked for and not begun: no picture of it is in the library yet. A film, a sound or a 3D model
  // being made has a sheet too, and its place is on its own station.
  const asked = active(jobs)
    .filter((job) => job.sheet && !known.has(job.sheet) && job.sheet !== useStore.getState().pinned && onTiles(job))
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

  // Auto: the batch shown large is the newest one. One that came from elsewhere takes that place
  // only when it is gone to: what is under the pointer keeps its size as it keeps its place.
  const auto = useStore((state) => state.tileSize === 'Auto')
  const [chosen, setLead] = useState(order[0] ?? '')
  const lead = order.includes(chosen) ? chosen : (order[0] ?? '')
  const room = useRoom(list, order.length > 0)

  // A sheet asked for on this page is what the person waits for: the list goes to it at once, even
  // from far below, and stays on it while its tiles grow and its pictures come, until it is
  // scrolled away from. Scrolled away from while it is made, it is said to be above once it is ready.
  const toSheet = useStore((state) => state.toSheet)
  const awaited = useRef('')
  const followed = useRef('')
  /** Where the list was last put by the page itself: a scroll that ends elsewhere is the person's. */
  const putAt = useRef(0)

  /** Where the list was left, while it is being put there again (below). */
  const newest = order[0] ?? ''
  const back = useRef(leftAt.newest === newest ? { top: leftAt.top, put: 0 } : null)

  // The sheets put above the window that way, not seen yet: once one is ready (its job is over)
  // and still above, a quiet "New pictures above ↑" says where it went. A sheet counts as seen as
  // soon as its top is in the window.
  const unseen = useRef<string[]>([])
  const [above, setAbove] = useState<string[]>([])
  const running = new Set(active(jobs).map((job) => job.sheet))
  const blockOf = (box: HTMLElement, key: string) => box.querySelector<HTMLElement>(`[data-sheet="${CSS.escape(key)}"]`)
  const topOf = (box: HTMLElement, key: string) => {
    const block = blockOf(box, key)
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
    order.forEach((key) => {
      const block = blockOf(box, key)
      if (block) now.set(key, block.offsetTop)
    })
    const before = placed.current
    // Held in its place: the batch at the top of the window, or the first one that stayed.
    const seen = order.filter((key) => before.has(key))
    const stayed = seen.filter((key) => before.get(key)! <= box.scrollTop + box.offsetTop + 1).at(-1) ?? seen[0]
    // While the list is put back where it was left, its sheets only change size: that is no scroll
    // of the person's, and the place is not moved by it.
    if (order.length !== before.size || order.some((key) => !before.has(key))) back.current = before.size ? null : back.current
    const following = toSheet || followed.current || back.current
    if (stayed !== undefined && !following && (inside.current || box.scrollTop > 0)) {
      const moved = (now.get(stayed) ?? 0) - (before.get(stayed) ?? 0)
      if (moved < 0) box.scrollTop += moved
      if (moved > 0) {
        const wanted = box.scrollTop + moved
        // The spacer reaches as far as the window must, once scrolled.
        setExtra(Math.max(extra.current, wanted + box.clientHeight - endOf(box)))
        box.scrollTop = wanted
        // The one waited for is told of once it is ready, below: not twice.
        const put = order.slice(0, order.indexOf(stayed)).filter((key) => !before.has(key) && key !== awaited.current)
        unseen.current = [...put, ...unseen.current.filter((key) => !put.includes(key))]
      }
    }
    placed.current = now
    if (toSheet && order.includes(toSheet) && lead !== toSheet) {
      // Its size first, the way to it after: tiles changing size underway would stop the scrolling.
      setLead(toSheet)
    } else if (toSheet && order.includes(toSheet)) {
      unseen.current = unseen.current.filter((key) => key !== toSheet)
      awaited.current = followed.current = toSheet
      useStore.setState({ toSheet: '' })
    }
    // Between its job's end and its pictures' place in the library it is in neither list for a
    // moment: the list then waits where it is.
    if (followed.current && order.includes(followed.current)) {
      const top = topOf(box, followed.current)
      if (top !== null) {
        box.scrollTop = Math.max(0, top - 8)
        putAt.current = box.scrollTop
      }
      // A sheet from elsewhere came above it: it is said to be there.
      const put = order.slice(0, order.indexOf(followed.current)).filter((key) => before.size > 0 && !before.has(key))
      unseen.current = [...put, ...unseen.current.filter((key) => !put.includes(key))]
    }
    if (awaited.current && known.has(awaited.current) && !running.has(awaited.current)) {
      const ready = awaited.current
      unseen.current = [ready, ...unseen.current.filter((key) => key !== ready)]
      awaited.current = ''
    }
    // Nothing is looked at below the top: the newest is simply shown large.
    if (order[0] && lead !== order[0] && !inside.current && box.scrollTop === 0) setLead(order[0])
    look(box)
  })

  // The styles looked at and back again: the list stands where it was, while its newest sheet is
  // still the same one.
  // The panels beside it come a few frames later, and the batch shown large changes its height with
  // the room: put there anew each time, until the list is scrolled by the person.
  useLayoutEffect(() => {
    const box = list.current
    if (!box || !room || !back.current) return
    if (awaited.current || followed.current) {
      back.current = null
      return
    }
    box.scrollTop = back.current.top
    back.current.put = box.scrollTop
  }, [room])

  /** To the newest of the sheets above, in one jump; the note goes once its top is in the window. */
  const toNewest = () => {
    const box = list.current
    const top = box && above.length ? topOf(box, above[0]) : null
    if (box && top !== null) {
      box.scrollTo({ top: Math.max(0, top - 8), behavior: 'instant' })
      setLead(above[0])
    }
  }

  if (!sheets.length && !asked.length) {
    return alone ? <NothingYet /> : <p className="min-w-0 flex-1 p-8 text-center text-sm text-muted-foreground">{t('New batches will appear here, beside the pinned one.')}</p>
  }
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <TourHint steps={['making', 'save', 'end']} />
      <CutRuns />
      {above.length > 0 && (
        <button
          type="button"
          onClick={toNewest}
          className="absolute left-1/2 top-2 z-10 h-7 -translate-x-1/2 rounded-md border border-input bg-card px-3 text-xs text-foreground shadow-md outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
        >
          {above.length === 1 ? t('New pictures above ↑') : t('{0} new {0|batch|batches} above ↑', above.length)}
        </button>
      )}
    <div
      ref={list}
      className="scroll-thin flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4 pt-2 [overflow-anchor:none]"
      onPointerEnter={() => (inside.current = true)}
      onPointerLeave={() => (inside.current = false)}
      onScroll={(event) => {
        const box = event.currentTarget
        if (back.current && Math.abs(box.scrollTop - back.current.put) > 1) back.current = null
        leftAt.newest = newest
        // Not yet as far down as it was left: that place still holds.
        leftAt.top = back.current?.top ?? box.scrollTop
        if (Math.abs(box.scrollTop - putAt.current) > 1) followed.current = ''
        // Once the window no longer reaches past the sheets, the spacer can go without moving them.
        if (extra.current > 0 && box.scrollTop + box.clientHeight <= endOf(box)) setExtra(0)
        look(box)
      }}
    >
      {asked.map((job) => (
        <SheetBlock
          key={job.sheet}
          room={auto && lead === job.sheet ? room : undefined}
          sheet={{ id: job.sheet, created: 0, pictures: [] }}
          waiting={{ what: job.kind === 'like' ? t('More like one of the pictures') : job.kind === 'matrix' ? (plots[job.sheet] ? t('X/Y/Z plot') : t('Compare')) : (job.words ?? words) }}
        />
      ))}
      {gathered(sheets, (sheet) => !running.has(sheet.id) && sheet.id !== lead && sheet.id !== order[0]).map((group) =>
        group.length > 1 ? (
          <Singles key={`singles-${group[group.length - 1].id}`} sheets={group} />
        ) : (
          <SheetBlock key={group[0].id} sheet={group[0]} room={auto && lead === group[0].id ? room : undefined} oldest={group[0].id === oldest || group[0].id === oldTrial} />
        ),
      )}
      <div ref={spacer} aria-hidden className="-mt-4 shrink-0" style={{ height: extra.current }} />
    </div>
    </div>
  )
}
