import { useRef, useState } from 'react'

import { useHintTarget, useInHintScope } from '@/components/Hint'
import { SliderField } from '@/components/ui/controls'
import { useClosing } from '@/lib/closing'
import { entryOfCheckpoint, finishingSentence, LINES, ownSettingsLine, shortName } from '@/lib/loras'
import { cn } from '@/lib/utils'
import { goOnBlock, mixBlock, modelOf, useStore } from '@/store'
import type { CheckpointDefaults, SheetRequest } from '@/types'

/* The model part of the form panel (handoff 15b §5, variant F1): `Model` with the checkpoint's
 * own settings under it, keeping the form's settings as its own, and a second model. */

const FIELD =
  'h-8 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60'

/** The checkpoint to make the next sheet with: the one that is loaded, or another of the host's.
 * Picking one takes its own settings, or its family's, over the form's (`pickModel`). */
function ModelSelect() {
  const options = useStore((state) => state.options)
  const model = useStore((state) => state.request?.model ?? '')
  const strip = useInHintScope()
  const target = useHintTarget({ name: 'Model', value: shortName(model || options?.model || ''), entry: options?.descriptions?.fields.model })
  if (!options || !options.models.length) return null
  return (
    <label className="flex min-w-0 flex-col gap-1" {...target}>
      <span className="text-xs text-muted-foreground" title={strip ? undefined : 'The checkpoint the next sheet is made with. Another one is loaded when the sheet starts.'}>
        Model
      </span>
      <select className={FIELD} value={model} onChange={(event) => useStore.getState().pickModel(event.target.value)}>
        <option value="">Loaded now: {options.model || 'none'}</option>
        {options.models.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
    </label>
  )
}

type Box = { key: string; label: string; problem: string; values: CheckpointDefaults }

/** What of the form can be kept as a checkpoint's own, each with the limit it is out of ('' when within). */
function boxesOf(request: SheetRequest, finish: { scale: number; denoise: number; upscaler: string } | null): Box[] {
  const within = (value: number, low: number, high: number) => value >= low && value <= high
  const boxes: Box[] = [
    { key: 'steps', label: `Steps ${request.steps}`, problem: within(request.steps, 1, 150) ? '' : 'Steps go from 1 to 150.', values: { steps: request.steps } },
    { key: 'cfg', label: `CFG ${request.cfg}`, problem: within(request.cfg, 1, 30) ? '' : 'CFG goes from 1 to 30.', values: { cfg: request.cfg } },
    { key: 'sampler', label: `Sampler ${request.sampler}`, problem: '', values: { sampler: request.sampler } },
    { key: 'scheduler', label: `Schedule ${request.scheduler}`, problem: '', values: { scheduler: request.scheduler } },
    {
      key: 'size',
      label: `Size ${request.width} × ${request.height}`,
      problem:
        within(request.width, 256, 2048) && within(request.height, 256, 2048) && request.width % 8 === 0 && request.height % 8 === 0
          ? ''
          : 'A side goes from 256 to 2048, in steps of 8.',
      values: { width: request.width, height: request.height },
    },
  ]
  if (finish) {
    boxes.push({
      key: 'finish',
      label: `Finishing ${finishingSentence({ upscaler: finish.upscaler, scale: finish.scale, denoise: finish.denoise })}`,
      problem: within(finish.scale, 1, 4) && within(finish.denoise, 0.05, 1) ? '' : 'Enlarging goes from 1 to 4, strength from 0.05 to 1.',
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
  const lineEntry = useStore((state) => state.options?.descriptions?.fields.checkpoint_line)
  const [open, setOpen] = useState(false)
  const inside = useRef<HTMLDivElement>(null)
  useClosing(open, () => setOpen(false), inside)
  const [off, setOff] = useState<Set<string>>(new Set())
  const [line, setLine] = useState('')
  const lineTarget = useHintTarget({ name: 'Line', value: line || fileLine || 'not set', entry: lineEntry })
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
        className="text-left text-xs text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/60"
      >
        Keep the form’s settings as {name}’s own…
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={`Keep the form’s settings as ${name}’s own`}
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
          <label className="flex items-center gap-2 text-xs text-muted-foreground" {...lineTarget}>
            <span className="shrink-0">Line</span>
            <select
              aria-label={`The line ${name} belongs to`}
              className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-1.5 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
              value={line}
              onChange={(event) => setLine(event.target.value)}
            >
              <option value="">{fileLine ? `From its files: ${fileLine}` : 'Not set'}</option>
              {LINES.map((entry) => (
                <option key={entry} value={entry}>
                  {entry}
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              className="h-8 rounded-md border border-input px-3 text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
              onClick={() => {
                const defaults: CheckpointDefaults = Object.assign({}, ...boxes.filter(ticked).map((box) => box.values), line ? { line } : {})
                void keep(model, Object.keys(defaults).length ? defaults : null, `Kept as ${name}’s own.`).then((done) => {
                  if (done) setOpen(false)
                })
              }}
            >
              Keep
            </button>
            <button type="button" className="h-8 rounded-md px-3 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60" onClick={() => setOpen(false)}>
              Cancel
            </button>
            {own && (
              <button
                type="button"
                className="ml-auto text-xs text-muted-foreground hover:text-foreground hover:underline"
                // Its line is not a setting of the form: it stays.
                onClick={() =>
                  void keep(model, own.line ? { line: own.line } : null, `${name} has no settings of its own now.`).then((done) => {
                    if (done) setOpen(false)
                  })
                }
              >
                Forget its own settings
              </button>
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
    name: 'A second model',
    value: request?.switch ? `Go on with ${shortName(request.switch.model)}` : request?.mix ? `Mix in ${shortName(request.mix.model)}` : 'None',
    entry: request?.mix ? fields?.second_mix : fields?.second_switch,
  })
  if (!options || !request) return null
  // Not the model of the sheet itself, and on ComfyUI no diffusion transformer.
  const choices = options.models.filter((name) => name !== model && !options.modelDefaults?.[name]?.family)
  const mode = request.switch ? 'switch' : request.mix ? 'mix' : 'none'
  const second = request.switch?.model ?? request.mix?.model ?? ''
  // With no other checkpoint of the same kind there is nothing to choose.
  const none = choices.length ? '' : 'The host has no other checkpoint of this kind to use as the second.'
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
        'inline-flex h-7 flex-1 items-center justify-center rounded-[5px] px-2 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
        mode === value ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground',
        blocked && mode !== value && 'cursor-not-allowed bg-secondary/60 text-muted-foreground/60 hover:text-muted-foreground/60',
      )}
    >
      {label}
    </button>
  )
  return (
    <div className="mt-[10px] flex flex-col gap-1.5" {...target}>
      <span className="text-xs text-muted-foreground">A second model</span>
      <div role="group" aria-label="A second model" className="flex rounded-md border border-input p-0.5">
        {segment('none', 'None', '')}
        {segment('switch', 'Go on with', goOnWhy)}
        {segment('mix', 'Mix in', mixWhy)}
      </div>
      {why && <p className="text-xs leading-snug text-muted-foreground">{why}</p>}
      {mode !== 'none' && (
        <>
          <select
            aria-label="The second model"
            className={FIELD}
            value={second}
            onChange={(event) =>
              setRequest(
                mode === 'switch'
                  ? { switch: { model: event.target.value, at: request.switch?.at ?? 0.5 } }
                  : { mix: { model: event.target.value, ratio: request.mix?.ratio ?? 0.5 } },
              )
            }
          >
            {!choices.includes(second) && <option value={second}>{second || 'none'}</option>}
            {choices.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          {mode === 'switch' && request.switch ? (
            <>
              <SliderField
                label="From this share of the steps"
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
                  label="Its share"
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
  // A diffusion transformer of ComfyUI's own is not a checkpoint with a note.
  const checkpoint = !options.modelDefaults?.[model]?.family
  return (
    <div className="flex flex-col gap-1">
      <ModelSelect />
      {said?.line && <p className="text-xs leading-snug text-muted-foreground">Its own settings: {said.line}.</p>}
      {said?.missing.map((line) => (
        <p key={line} className="text-xs leading-snug text-muted-foreground">
          {line}
        </p>
      ))}
      {checkpoint && model && <KeepOwn model={model} own={own} />}
      <SecondModel />
    </div>
  )
}
