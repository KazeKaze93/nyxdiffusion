import { useEffect, useRef, useState } from 'react'

import { SMALL_OUTLINE } from '@/components/ui/button'
import { useHintTarget, useInHintScope } from '@/components/Hint'
import { Select, SliderField, type SelectItem } from '@/components/ui/controls'
import { useClosing } from '@/lib/closing'
import { NotForPictures, OtherModelPart } from '@/components/OtherModel'
import { FamilyChoice, FamilyWhy, hasFamily } from '@/components/FamilyChoice'
import { entryOfCheckpoint, finishingSentence, ownSettingsLine, shortName } from '@/lib/loras'
import { cn } from '@/lib/utils'
import { goOnBlock, mixBlock, modelOf, useStore } from '@/store'
import type { CheckpointDefaults, Options, SheetRequest } from '@/types'
import { t } from '@/lib/i18n'

/* The model part of the form panel: `Model` with the checkpoint's
 * own settings under it, keeping the form's settings as its own, and a second model. */


/** Video, Audio and 3D name their models for the pill in the top bar while they are open. */
export function useStationChoice(station: string, names: string[], pick: (name: string) => void) {
  const latest = useRef(pick)
  latest.current = pick
  const key = names.join('\n')
  useEffect(() => {
    if (!key) return
    const mine = { station, names: key.split('\n'), pick: (name: string) => latest.current(name) }
    useStore.setState({ stationChoice: mine })
    return () => useStore.setState((state) => (state.stationChoice === mine ? { stationChoice: null } : state))
  }, [station, key])
}

/** The checkpoints, each once, with the loaded one marked. `model`: the one chosen; one that is not
 * among them (none at all, or a file deleted since) stands first and cannot be pressed. */
export const modelItems = (options: Options, model: string): SelectItem[] => [
  ...(options.models.includes(model) ? [] : [{ value: '', label: model || t('no model loaded'), disabled: true }]),
  ...options.models.map((name) => ({ value: name, label: name, note: name === options.model ? t('loaded') : undefined })),
]

/** The checkpoint to make the next sheet with: the one that is loaded, or another of the host's.
 * A request that names none ('') is made with the loaded one, so that one is shown as chosen.
 * Picking one takes its own settings, or its family's, over the form's (`pickModel`). */
function ModelSelect() {
  const options = useStore((state) => state.options)
  const model = useStore(modelOf)
  const strip = useInHintScope()
  const target = useHintTarget({ name: t('Model'), value: shortName(model), entry: options?.descriptions?.fields.model })
  if (!options || !options.models.length) return null
  return (
    <label className="flex min-w-0 flex-col gap-1" {...target}>
      <span className="text-xs text-muted-foreground" title={strip ? undefined : t('The checkpoint to generate with. Another one is loaded when the generation starts.')}>
        {t('Model')}</span>
      <Select
        label={t('Model')}
        value={options.models.includes(model) ? model : ''}
        onValueChange={(value) => useStore.getState().pickModel(value)}
        items={modelItems(options, model)}
        after={!!model && model === options.model && <span className="ml-auto shrink-0 text-xs text-muted-foreground">{t('loaded')}</span>}
      />
    </label>
  )
}

/** The text encoders and the VAE chosen for a model, which its settings are kept beside. */
const partsOf = (own: CheckpointDefaults | undefined): CheckpointDefaults => ({ ...(own?.encoders ? { encoders: own.encoders } : {}), ...(own?.vae ? { vae: own.vae } : {}) })

type Box = { key: string; label: string; problem: string; values: CheckpointDefaults }

/** What of the form can be kept as a checkpoint's own, each with the limit it is out of ('' when within). */
function boxesOf(request: SheetRequest, finish: { scale: number; denoise: number; upscaler: string } | null): Box[] {
  const within = (value: number, low: number, high: number) => value >= low && value <= high
  const boxes: Box[] = [
    { key: 'steps', label: t('Steps {0}', request.steps), problem: within(request.steps, 1, 150) ? '' : t('Steps go from 1 to 150.'), values: { steps: request.steps } },
    { key: 'cfg', label: `CFG ${request.cfg}`, problem: within(request.cfg, 1, 30) ? '' : t('CFG goes from 1 to 30.'), values: { cfg: request.cfg } },
    ...(request.guidance ? [{ key: 'guidance', label: `Distilled CFG ${request.guidance}`, problem: '', values: { guidance: request.guidance } }] : []),
    { key: 'sampler', label: t('Sampler {0}', request.sampler), problem: '', values: { sampler: request.sampler } },
    { key: 'scheduler', label: t('Schedule type {0}', request.scheduler), problem: '', values: { scheduler: request.scheduler } },
    {
      key: 'size',
      label: t('Size {0} × {1}', request.width, request.height),
      problem:
        within(request.width, 256, 2048) && within(request.height, 256, 2048) && request.width % 8 === 0 && request.height % 8 === 0
          ? ''
          : t('A side goes from 256 to 2048, in steps of 8.'),
      values: { width: request.width, height: request.height },
    },
  ]
  if (finish) {
    boxes.push({
      key: 'finish',
      label: t('Hires fix {0}', finishingSentence({ upscaler: finish.upscaler, scale: finish.scale, denoise: finish.denoise })),
      problem: within(finish.scale, 1, 4) && within(finish.denoise, 0.05, 1) ? '' : t('Upscale goes from 1 to 4, denoising strength from 0.05 to 1.'),
      values: { scale: finish.scale, denoise: finish.denoise, ...(finish.upscaler ? { upscaler: finish.upscaler } : {}) },
    })
  }
  return boxes
}

/** `Keep the form's settings as X's own…` and its popover (§5.3). */
function KeepOwn({ model, own }: { model: string; own: CheckpointDefaults | undefined }) {
  const request = useStore((state) => state.request)
  const finish = useStore((state) => state.finish)
  const fileLine = useStore((state) => entryOfCheckpoint(model, state.models.checkpoints ?? [])?.line ?? '')
  const base = useStore((state) => (state.options?.modelDefaults?.[model]?.family ? 'other' : entryOfCheckpoint(model, state.models.checkpoints ?? [])?.base))
  const lineEntry = useStore((state) => state.options?.descriptions?.fields.checkpoint_line)
  const [open, setOpen] = useState(false)
  const inside = useRef<HTMLDivElement>(null)
  useClosing(open, () => setOpen(false), inside)
  const [off, setOff] = useState<Set<string>>(new Set())
  const [line, setLine] = useState('')
  const lineTarget = useHintTarget({ name: t('Family'), value: line || fileLine || t('not set'), entry: lineEntry })
  if (!request) return null
  const name = shortName(model)
  const boxes = boxesOf(request, finish)
  const ticked = (box: Box) => !box.problem && !off.has(box.key)
  const keep = useStore.getState().keepOwnSettings
  return (
    <div ref={inside} className="relative">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          setOff(new Set())
          setLine(own?.line ?? '')
          void useStore
            .getState()
            .readModels('checkpoints')
            .catch(() => undefined)
          setOpen(!open)
        }}
        className="text-left text-xs text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
      >
        {t('Save current settings as {0}’s own…', name)}</button>
      {open && (
        <div
          role="dialog"
          aria-label={t('Save current settings as {0}’s own', name)}
          className="absolute left-0 top-full z-40 mt-1 flex w-[320px] max-w-[calc(100vw-32px)] flex-col gap-2 rounded-lg border bg-card p-3 shadow-lg"
        >
          {boxes.map((box) => (
            <label key={box.key} className={cn('flex items-start gap-2 text-xs', box.problem && 'text-muted-foreground')}>
              <input
                type="checkbox"
                className="mt-0.5 accent-[hsl(var(--foreground))]"
                checked={ticked(box)}
                disabled={!!box.problem}
                onChange={(event) =>
                  setOff((now) => {
                    const next = new Set(now)
                    if (event.target.checked) next.delete(box.key)
                    else next.add(box.key)
                    return next
                  })
                }
              />
              <span className="flex min-w-0 flex-col">
                <span className="break-words">{box.label}</span>
                {box.problem && <span>{box.problem}</span>}
              </span>
            </label>
          ))}
          {hasFamily(base) && (
            <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2 text-xs text-muted-foreground" {...lineTarget}>
              <span className="shrink-0">{t('Family')}</span>
              <FamilyChoice name={name} value={line} fileLine={fileLine} onChange={setLine} />
            </div>
            <FamilyWhy set={!!(line || fileLine)} />
            </div>
          )}
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              className={cn(SMALL_OUTLINE, 'h-8 px-3 text-sm')}
              onClick={() => {
                const defaults: CheckpointDefaults = Object.assign({}, partsOf(own), ...boxes.filter(ticked).map((box) => box.values), line ? { line } : {})
                void keep(model, Object.keys(defaults).length ? defaults : null, t('Saved as {0}’s own.', name)).then((done) => {
                  if (done) setOpen(false)
                })
              }}
            >
              {t('Keep')}</button>
            <button type="button" className="h-8 rounded-md px-3 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring" onClick={() => setOpen(false)}>
              {t('Cancel')}</button>
            {own && (
              <button
                type="button"
                className="ml-auto text-xs text-muted-foreground hover:text-foreground hover:underline"
                // Its line and its parts are not settings of the form: they stay.
                onClick={() =>
                  void keep(model, own.line || own.encoders || own.vae ? { ...partsOf(own), ...(own.line ? { line: own.line } : {}) } : null, t('{0} has no settings of its own now.', name)).then((done) => {
                    if (done) setOpen(false)
                  })
                }
              >
                {t('Forget its own settings')}</button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

/** `A second model`: none, going on with one from a share of the steps, or one mixed in (§5.4). */
function SecondModel() {
  const options = useStore((state) => state.options)
  const request = useStore((state) => state.request)
  const model = useStore(modelOf)
  const goOn = useStore(goOnBlock)
  const mixNo = useStore(mixBlock)
  const setRequest = useStore((state) => state.setRequest)
  const fields = options?.descriptions?.fields
  const target = useHintTarget({
    name: t('A second model'),
    value: request?.switch ? t('Go on with {0}', shortName(request.switch.model)) : request?.mix ? t('Mix in {0}', shortName(request.mix.model)) : t('None'),
    entry: request?.mix ? fields?.second_mix : fields?.second_switch,
  })
  if (!options || !request) return null
  // Not the model of the sheet itself, and on ComfyUI no diffusion transformer.
  const choices = options.models.filter((name) => name !== model && !options.modelDefaults?.[name]?.family)
  const mode = request.switch ? 'switch' : request.mix ? 'mix' : 'none'
  const second = request.switch?.model ?? request.mix?.model ?? ''
  // With no other checkpoint of the same kind there is nothing to choose.
  const none = choices.length ? '' : t('The engine has no other checkpoint of this kind to use as the second.')
  const goOnWhy = none || goOn
  const mixWhy = none || mixNo
  const why = mode !== 'switch' && goOnWhy ? goOnWhy : mode !== 'mix' && mixWhy ? mixWhy : ''
  const segment = (value: 'none' | 'switch' | 'mix', label: string, blocked: string) => (
    <button
      key={value}
      type="button"
      aria-pressed={mode === value}
      disabled={!!blocked && mode !== value}
      title={blocked || undefined}
      onClick={() => {
        const first = choices.includes(second) ? second : (choices[0] ?? '')
        if (value === 'none') setRequest({ switch: undefined, mix: undefined })
        else if (value === 'switch') setRequest({ switch: { model: first, at: request.switch?.at ?? 0.5 }, mix: undefined })
        else setRequest({ mix: { model: first, ratio: request.mix?.ratio ?? 0.5 }, switch: undefined })
      }}
      className={cn(
        'inline-flex h-7 flex-1 items-center justify-center rounded-[5px] px-2 text-xs font-medium outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
        mode === value ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground',
        blocked && mode !== value && 'cursor-not-allowed bg-secondary/60 text-muted-foreground/60 hover:text-muted-foreground/60',
      )}
    >
      {label}
    </button>
  )
  return (
    <div className="mt-[10px] flex flex-col gap-1.5" {...target}>
      <span className="text-xs text-muted-foreground">{t('A second model')}</span>
      <div role="group" aria-label={t('A second model')} className="flex rounded-md border border-input p-0.5">
        {segment('none', t('None'), '')}
        {segment('switch', t('Go on with'), goOnWhy)}
        {segment('mix', t('Mix in'), mixWhy)}
      </div>
      {why && <p className="text-xs leading-snug text-muted-foreground">{why}</p>}
      {mode !== 'none' && (
        <>
          <Select
            label={t('The second model')}
            value={second}
            onValueChange={(value) =>
              setRequest(
                mode === 'switch'
                  ? { switch: { model: value, at: request.switch?.at ?? 0.5 } }
                  : { mix: { model: value, ratio: request.mix?.ratio ?? 0.5 } },
              )
            }
            items={[...(!choices.includes(second) ? [{ value: second, label: second || t('none') }] : []), ...choices.map((name) => ({ value: name, label: name }))]}
          />
          {mode === 'switch' && request.switch ? (
            <>
              <SliderField
                label={t('From this share of the steps')}
                value={Math.round(request.switch.at * 100)}
                min={10}
                max={90}
                step={5}
                format={(value) => `${value}%`}
                onChange={(value) => setRequest({ switch: { model: second, at: value / 100 } })}
              />
              <p className="text-xs leading-snug text-muted-foreground">{fields?.second_switch?.use}</p>
            </>
          ) : (
            request.mix && (
              <>
                <SliderField
                  label={t('Its share')}
                  value={Math.round(request.mix.ratio * 100)}
                  min={5}
                  max={95}
                  step={5}
                  format={(value) => `${value}%`}
                  onChange={(value) => setRequest({ mix: { model: second, ratio: value / 100 } })}
                />
                <p className="text-xs leading-snug text-muted-foreground">{fields?.second_mix?.use}</p>
              </>
            )
          )}
        </>
      )}
    </div>
  )
}

/** The form panel's model part: `Model`, its own settings, keeping them, and a second model. */
export function ModelPart() {
  const options = useStore((state) => state.options)
  const model = useStore(modelOf)
  if (!options || !options.models.length) return null
  const own = options.checkpointDefaults?.[model]
  const said = own ? ownSettingsLine(own, options) : null
  return (
    <div className="flex flex-col gap-1">
      <ModelSelect />
      <NotForPictures />
      <OtherModelPart />
      {said?.line && <p className="text-xs leading-snug text-muted-foreground">{t('Its own settings:')}{' '}{said.line}.</p>}
      {said?.missing.map((line) => (
        <p key={line} className="text-xs leading-snug text-muted-foreground">
          {line}
        </p>
      ))}
      {model && <KeepOwn model={model} own={own} />}
      <SecondModel />
    </div>
  )
}
