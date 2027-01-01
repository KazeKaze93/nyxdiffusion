import { Fragment, useEffect, useState } from 'react'
import { Square } from 'lucide-react'

import { ToolPanel } from '@/components/ToolPanel'
import { Button, QUIET_LINK } from '@/components/ui/button'
import { NumberStepper, SeedField } from '@/components/ui/number'
import { KitInstall, KitOffer } from '@/components/KitInstall'
import { DISABLED } from '@/components/Shell'
import { cn } from '@/lib/utils'
import { WordsField } from '@/components/WordsField'
import { keepVariants, VariantsField } from '@/components/Variants'
import { Field, Input, Section, Select, SliderField, SwitchField, ToggleGroup, TEXTAREA } from '@/components/ui/controls'
import { POSES, leftOut, mendsHand, paintPart, setHandFit, setHandRoom, setTagsBack, clearMarks, copyAgain, endSlide, isEmpty, levelsChanged, modelFor, resetLevels, setModelItem, setPose, runVariants, setEye, setGaze, setGuide, setLevels, setLook, setModel, setMouth, setPaint, paintWhole, setPrompts, setTool, setTools, setUnder, setUnderComing, standIn, stopRun, undoImage, useStore } from '@/stations/fix/store'
import type { GuideKind } from '@/stations/fix/types'
import { HintScope, HintNote, Hinted, ListDetail } from '@/components/Hint'
import { useStore as usePage } from '@/store'
import type { Paint, PlannedPass, Preset } from '@/stations/fix/types'
import { t } from '@/lib/i18n'
import { TOOLS } from '@/stations/fix/components/Bars'
import { arranged } from '@/lib/layout'
import { NoHands, SpotHint, StandIn } from '@/components/SpotHint'
import { keepsHand, onlyPainted, useUnder } from '@/lib/places'
import { PictureLoras } from '@/components/PictureLoras'
import { RepairCheckpoint } from '@/components/RepairCheckpoint'
import { setAnatomyCheckpoint, setAnatomyLoras, useAnatomyCheckpoint, useAnatomyLoras } from '@/stations/fix/checkpoint'

const pct = (value: number) => `${Math.round(value * 100)}%`

const PASS_NAMES: Record<PlannedPass['role'], string> = { background: t('Erase into the background'), whole: t('Paint the drawn part and what is behind it'), mend: t('Fix what is there'), subject: t('Blend in what is drawn') }

/** Nothing but erasing is left to do: no words of the prompt go into it. */
const erasesOnly = (s: ReturnType<typeof useStore.getState>) => !!s.draft?.plan.length && s.draft.plan.every((p) => p.role === 'background')

/** The tags of the picture left out of the place of a hand, with their way back. */
function useLeftOut() {
  const tags = useStore(leftOut)
  const back = useStore((s) => s.tagsBack)
  return { tags: tags ? tags.split(', ') : [], back, onBack: setTagsBack }
}

/** What the mask does. Under bones, a 3D hand or a copy it always makes room for them. */
function PaintField() {
  const paint = useStore((s) => s.paint)
  const marks = useStore((s) => s.marks)
  const under = useStore((s) => s.under)
  const prompt = useStore((s) => s.prompts.prompt)
  const instead = useStore(standIn)
  const left = useLeftOut()
  const room = useStore((s) => s.handRoom)
  const picture = usePage((state) => state.tray.find((entry) => entry.id === state.fixing))
  const checkpoint = useAnatomyCheckpoint(picture)
  const keeps = usePage((state) => keepsHand(state.options, checkpoint || String(picture?.params.model ?? '')))
  const lama = usePage((state) => state.options?.repaint?.take?.lama ?? '')
  if (marks.bones.length || marks.models.length || marks.donors.length)
    return (
      <>
        <p className="text-xs text-muted-foreground">{t('What you paint over makes room for what you placed: the background is painted there, and the bones, the 3D model or the copy go on top.')}</p>
        {!lama && marks.mask.length > 0 && <KitOffer id="erase" />}
      </>
    )
  return (
    <>
      <Field label={t('The painted area')}>
        <ToggleGroup<Paint>
          value={paint}
          onValueChange={setPaint}
          items={[
            { value: 'mend', label: t('Fix it') },
            { value: 'erase', label: t('Erase it') },
          ]}
        />
      </Field>
      {paint === 'mend' ? (
        <>
          <p className="text-xs text-muted-foreground">{t('What is there is painted anew by the prompt in Model pass below.')}</p>
          <SpotHint under={under} words={prompt} instead={instead} left={left} ways={{ whole: onlyPainted(marks.mask, under) ? true : under?.part ? false : null, onWhole: (whole) => (whole ? paintWhole() : paintPart()), room, onRoom: setHandRoom, keeps }} />
          <NoHands painted={marks.mask.length > 0} />
          {under?.what === 'hand' && (
            <div className="flex flex-col gap-1.5" data-hand-model>
              <p className="text-xs leading-snug text-muted-foreground">{t('Still the wrong number of fingers? Lay a 3D hand over it: the model then keeps to its fingers.')}</p>
              <Button size="sm" variant="outline" className="self-start" onClick={() => setTool('model')}>{t('Take the 3D hand')}</Button>
            </div>
          )}
        </>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">{t('What is there is taken away and the background is painted in its place. The prompt is not used: name what is behind it in Background below (a wall, the sky, a sleeve).')}</p>
          {!lama && <KitOffer id="erase" />}
        </>
      )}
    </>
  )
}

/** The tool in hand by name, with its line and key, over its settings. */
function ToolSection() {
  const id = useStore((s) => s.tool)
  const tool = TOOLS.find((one) => one.id === id)!
  return (
    <>
      <div data-tool-in-hand className="flex items-baseline gap-2 px-3 pt-3">
        <h2 className="text-md font-semibold">{tool.name}</h2>
        <span className="min-w-0 flex-1 text-xs text-muted-foreground">{tool.about}</span>
        <kbd className="rounded border px-1 text-2xs text-muted-foreground">{tool.key.slice(3)}</kbd>
      </div>
      <ToolSettings />
    </>
  )
}

const ToolBody = ({ children }: { children: React.ReactNode }) => <div className="space-y-3 px-3 pb-3 pt-2">{children}</div>

function ToolSettings() {
  const tool = useStore((s) => s.tool)
  const tools = useStore((s) => s.tools)
  if (tool === 'mask') {
    return (
      <ToolBody>
        <SliderField label={t('Brush')} value={tools.brush} min={4} max={400} step={1} format={(v) => `${v} px`} onChange={(brush) => setTools({ brush })} />
        <SwitchField label={t('Eraser (or hold Alt)')} checked={tools.erase} onChange={(erase) => setTools({ erase })} />
        <PaintField />
      </ToolBody>
    )
  }
  if (tool === 'bones' || tool === 'split') {
    return (
      <ToolBody>
        {tool === 'bones' && (
          <Field label={t('Preset')}>
            <ToggleGroup<Preset>
              value={tools.preset}
              onValueChange={(preset) => setTools({ preset })}
              items={[
                { value: 'finger', label: t('Finger') },
                { value: 'toe', label: t('Toe') },
                { value: 'limb', label: t('Limb'), hint: t('An arm or a leg in two parts, with a joint') },
              ]}
            />
          </Field>
        )}
        <SliderField
          label={tools.preset === 'limb' && tool === 'bones' ? t('Limb width') : t('Finger width')}
          hint={t('Thickness at the base, in image pixels. Match a good finger (or the other arm) nearby.')}
          value={tools.width}
          min={3}
          max={tools.preset === 'limb' ? 400 : 200}
          step={1}
          format={(v) => `${v} px`}
          onChange={(width) => setTools({ width })}
        />
      </ToolBody>
    )
  }
  if (tool === 'fan') {
    return (
      <ToolBody>
        <Field label={t('Kind')}>
          <ToggleGroup
            value={tools.fanKind}
            onValueChange={(fanKind) => setTools({ fanKind })}
            items={[
              { value: 'hand', label: t('Hand') },
              { value: 'foot', label: t('Foot') },
            ]}
          />
        </Field>
        <Field label={t('Thumb side')} hint={t('Seen from the start of the line towards its end.')}>
          <ToggleGroup
            value={tools.thumb}
            onValueChange={(thumb) => setTools({ thumb })}
            items={[
              { value: 'left', label: t('Left') },
              { value: 'right', label: t('Right') },
            ]}
          />
        </Field>
        <SliderField label={t('Spread')} value={tools.spread} min={0} max={2.5} step={0.05} format={(v) => v.toFixed(2)} onChange={(spread) => setTools({ spread })} />
        <p className="text-xs text-muted-foreground">{t('Five bones are laid out; adjust each with the Move tool.')}</p>
      </ToolBody>
    )
  }
  if (tool === 'eye') {
    return <EyeSection />
  }
  if (tool === 'teeth') {
    return <TeethSection />
  }
  if (tool === 'model') {
    return <ModelSection />
  }
  if (tool === 'donor') {
    return (
      <ToolBody>
        <SwitchField label={t('Mirror')} hint={t('Flip the copy across its own line: the other eye, the other earring.')} checked={tools.mirror} onChange={(mirror) => setTools({ mirror })} />
        <p className="text-xs text-muted-foreground">{t('Three drags: outline the source fragment, drag along it from base to tip, then drag where the copy goes.')}</p>
        <DonorCopies />
      </ToolBody>
    )
  }
  return (
    <ToolBody>
      <p className="text-xs text-muted-foreground">{t('Drag the round handles. Click a mark to select it; Delete removes it. Drag empty space to pan.')}</p>
    </ToolBody>
  )
}

function DonorCopies() {
  const donors = useStore((s) => s.marks.donors)
  const selected = useStore((s) => s.selected)
  const donor = donors.find((d) => d.id === selected) ?? donors[donors.length - 1]
  if (!donor || !donor.from || !donor.to) return null
  return (
    <div className="space-y-1.5">
      <Button size="sm" variant="secondary" onClick={() => copyAgain(donor.id)}>{t('Copy again')}</Button>
      <p className="text-xs text-muted-foreground">{t('Copy the same fragment to another place and drag it into position. For a row of buttons, a pair of earrings or straps.')}</p>
    </div>
  )
}

const CURL_LABELS: Record<'hand' | 'foot', string[]> = {
  hand: [t('Thumb'), t('Index'), t('Middle finger'), t('Ring'), t('Little')],
  foot: [t('Big toe'), t('Second'), t('Third'), t('Fourth'), t('Little')],
}

function ModelSection() {
  const tools = useStore((s) => s.tools)
  const models = useStore((s) => s.marks.models)
  const selected = useStore((s) => s.selected)
  const model = models.find((m) => m.id === selected) ?? models[models.length - 1]
  return (
    <ToolBody>
      <Field label={t('New model')}>
        <ToggleGroup
          value={tools.fanKind}
          onValueChange={(fanKind) => setTools({ fanKind })}
          items={[
            { value: 'hand', label: t('Hand') },
            { value: 'foot', label: t('Foot') },
          ]}
        />
      </Field>
      {!model && <p className="text-xs text-muted-foreground">{t('Drag from the wrist to the middle fingertip (heel to second toe). First cover the flawed hand with Mask; this area is filled beneath the new model.')}</p>}
      {model && (
        <>
          <PoseField model={model} />
          <Field label={t('Thumb side')} hint={t('Seen from the start of the line towards its end.')}>
            <ToggleGroup
              value={model.thumb}
              onValueChange={(thumb) => setModelItem(model.id, { thumb })}
              items={[
                { value: 'left', label: t('Left') },
                { value: 'right', label: t('Right') },
              ]}
            />
          </Field>
          {CURL_LABELS[model.kind].map((label, i) => (
            <SliderField
              key={label}
              label={label}
              value={model.curl[i] ?? 0}
              min={0}
              max={1}
              step={0.05}
              format={pct}
              onChange={(v) => setModelItem(model.id, { curl: model.curl.map((c, k) => (k === i ? v : c)) }, true)} onCommit={endSlide}
            />
          ))}
          <SliderField label={t('Spread')} value={model.spread} min={0} max={2.5} step={0.05} format={(v) => v.toFixed(2)} onChange={(spread) => setModelItem(model.id, { spread }, true)} onCommit={endSlide} />
          <SliderField label={t('Turn (yaw)')} hint={t('Turns the model about the line: the hand seen from its side.')} value={model.yaw} min={-80} max={80} step={1} format={(v) => `${v}°`} onChange={(yaw) => setModelItem(model.id, { yaw }, true)} onCommit={endSlide} />
          <SliderField label={t('Tilt (pitch)')} hint={t('Tilts the model towards or away from the viewer.')} value={model.pitch} min={-80} max={80} step={1} format={(v) => `${v}°`} onChange={(pitch) => setModelItem(model.id, { pitch }, true)} onCommit={endSlide} />
        </>
      )}
      <p className="text-xs text-muted-foreground">{t('The model is drawn as the draft in the skin\'s colour. With ControlNet (depth, skeleton, outline) it is followed by that too.')}</p>
    </ToolBody>
  )
}

function TeethSection() {
  const mouths = useStore((s) => s.marks.mouths)
  const selected = useStore((s) => s.selected)
  const mouth = mouths.find((m) => m.id === selected) ?? mouths[mouths.length - 1]
  return (
    <ToolBody>
      {!mouth && <p className="text-xs text-muted-foreground">{t('Drag from one corner of the open mouth to the other.')}</p>}
      {mouth && (
        <>
          <SliderField label={t('Upper teeth')} hint={t('How much of the opening the upper row fills, from the upper lip down.')} value={mouth.top} min={0} max={1} step={0.05} format={pct} onChange={(top) => setMouth(mouth.id, { top }, true)} onCommit={endSlide} />
          <SliderField label={t('Lower teeth')} hint={t('0 hides the lower row.')} value={mouth.bottom} min={0} max={1} step={0.05} format={pct} onChange={(bottom) => setMouth(mouth.id, { bottom }, true)} onCommit={endSlide} />
          <SliderField label={t('Single teeth')} hint={t('0 draws the row as one white band, as drawn pictures do; otherwise how many teeth show.')} value={mouth.gaps} min={0} max={16} step={1} format={(v) => (v ? String(v) : t('band'))} onChange={(gaps) => setMouth(mouth.id, { gaps }, true)} onCommit={endSlide} />
        </>
      )}
    </ToolBody>
  )
}

function EyeSection() {
  const eyes = useStore((s) => s.marks.eyes)
  const selected = useStore((s) => s.selected)
  const gaze = useStore((s) => s.gaze)
  const eye = eyes.find((e) => e.id === selected)
  const redrawn = eyes.filter((e) => e.redraw).length
  return (
    <ToolBody>
      {!eyes.length && (
        <p className="text-xs text-muted-foreground">
          {t('Drag from the inner corner of the bad eye (by the nose) to its outer corner, then do the same over the healthy eye: its colours are used, and the two are compared to rank the variants.')}</p>
      )}
      {eyes.map((e, i) => (
        <div key={e.id} className={`flex items-center justify-between gap-2 rounded-md px-2 py-1 text-xs ${e.id === selected ? 'bg-secondary' : ''}`}>
          <button type="button" className="text-left" onClick={() => useStore.setState({ selected: e.id })}>
            {t('Eye')}{' '}{i + 1}
          </button>
          <ToggleGroup
            value={e.redraw ? 'redraw' : 'healthy'}
            onValueChange={(v) => setEye(e.id, { redraw: v === 'redraw' })}
            items={[
              { value: 'redraw', label: t('Redraw'), hint: t('Drawn anew from the Template') },
              { value: 'healthy', label: t('Healthy'), hint: t('Left as it is; its colours are used for the redrawn one') },
            ]}
          />
        </div>
      ))}
      {eye && (
        <>
          <SliderField label={t('Iris size')} value={eye.radius} min={1} max={150} step={0.5} format={(v) => `${v} px`} onChange={(radius) => setEye(eye.id, { radius }, true)} onCommit={endSlide} />
          <SliderField label={t('Upper lid over the iris')} hint={t('How much of the iris the upper lid hides.')} value={eye.cover} min={0} max={0.9} step={0.05} format={pct} onChange={(cover) => setEye(eye.id, { cover }, true)} onCommit={endSlide} />
          <SliderField label={t('Lower lid over the iris')} value={eye.lower} min={0} max={0.9} step={0.05} format={pct} onChange={(lower) => setEye(eye.id, { lower }, true)} onCommit={endSlide} />
        </>
      )}
      {redrawn > 0 && (
        <>
          <SliderField label={t('Gaze left / right')} hint={t('Moves the iris of every redrawn eye together, in iris radii. Redraw both eyes to turn the gaze of a face.')} value={gaze[0]} min={-1.5} max={1.5} step={0.05} format={(v) => v.toFixed(2)} onChange={(x) => setGaze([x, gaze[1]])} />
          <SliderField label={t('Gaze up / down')} value={gaze[1]} min={-1.5} max={1.5} step={0.05} format={(v) => v.toFixed(2)} onChange={(y) => setGaze([gaze[0], y])} />
          {(gaze[0] !== 0 || gaze[1] !== 0) && (
            <Button size="sm" variant="ghost" onClick={() => setGaze([0, 0])}>{t('Reset gaze')}</Button>
          )}
        </>
      )}
      <p className="text-xs text-muted-foreground">{t('Mirror copies of a healthy eye: use Donor with Mirror on, lines from inner to outer corner. Works for faces seen from the front; in three-quarter view use the Template.')}</p>
    </ToolBody>
  )
}

/** Which checkpoint goes over the marks, as in Inpaint. */
function AnatomyCheckpoint() {
  const picture = usePage((state) => state.tray.find((entry) => entry.id === state.fixing))
  const chosen = useAnatomyCheckpoint(picture)
  return <RepairCheckpoint own={String(picture?.params.model ?? '')} value={chosen} onChange={setAnatomyCheckpoint} />
}

function AnatomyLoras() {
  const picture = usePage((state) => state.tray.find((entry) => entry.id === state.fixing))
  const chosen = useAnatomyCheckpoint(picture)
  const on = useAnatomyLoras()
  return picture ? <PictureLoras picture={picture} model={chosen} checked={on} onChange={setAnatomyLoras} /> : null
}

function RunSection() {
  const options = useStore((s) => s.options)
  const picture = usePage((state) => state.tray.find((entry) => entry.id === state.fixing))
  const drawsWith = useAnatomyCheckpoint(picture) || String(picture?.params.model ?? '')
  const model = useStore((s) => s.model)
  const prompts = useStore((s) => s.prompts)
  const draft = useStore((s) => s.draft)
  const hasBackground = draft?.plan.some((p) => p.role === 'background' || p.role === 'whole')
  const node = useStore((s) => s.node)
  // Set after something is marked: until then only the number of variants is in sight, below.
  const started = useStore((s) => !isEmpty(s.marks))
  const erases = useStore(erasesOnly)
  const instead = useStore(standIn)
  const left = useLeftOut()
  const hand = useStore(mendsHand)
  const fit = useStore((s) => s.handFit)
  const picture = usePage((state) => state.tray.find((entry) => entry.id === state.fixing))
  const checkpoint = useAnatomyCheckpoint(picture)
  const anima = usePage((state) => keepsHand(state.options, checkpoint || String(picture?.params.model ?? '')))
  // The mask's own settings say it already.
  const told = useStore((s) => s.tool === 'mask' && !!s.under && !s.marks.bones.length && !s.marks.models.length && !s.marks.donors.length)

  if (node) {
    // ComfyUI: the prompts, the seed and the sampler are the node's own widgets.
    return (
      <Section title={t('Model pass')}>
        {draft && (
          <div className="rounded-md border px-2.5 py-2 text-xs text-muted-foreground">
            {draft.plan.map((p, i) => (
              <div key={i}>
                {i + 1}. {PASS_NAMES[p.role]} {' '}{t('at')}{' '}{pct(p.strength)}
              </div>
            ))}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          {t('Anatomy Fix runs these passes with the workflow\'s model, words, background and sampler settings. Anatomy Fix Draft outputs the draft, mask and strength map for your own pass. Close the editor and queue the workflow. Settings are saved in the node.')}</p>
      </Section>
    )
  }

  return (
    <Section title={t('Model pass')} defaultOpen={started}>
      <AnatomyCheckpoint />
      <Field label={t('Prompt')} hint={t('What should be in the marked place, not in the whole picture')}>
        <WordsField model={drawsWith} className={TEXTAREA} value={prompts.prompt} placeholder={t('e.g. {0}', t('an open hand, five fingers'))} onChange={(text) => setPrompts({ prompt: text })} rows={3} />
      </Field>
      {started && !erases && !told && !prompts.prompt.trim() && !!instead && <StandIn words={instead} left={left} />}
      <AnatomyLoras />
      <Field label={t('Background')} hint={t('Describe only what is behind the drawn part or the erased area: sky, a wall, a sleeve, especially for a large area. When only erasing, hands, people and bare skin are excluded.')}>
        <Input value={prompts.background} placeholder={hasBackground ? t('e.g. sky, clouds') : t('used when an area is painted over')} onChange={(e) => setPrompts({ background: e.target.value })} />
      </Field>
      <Field label={t('Negative prompt')}>
        <WordsField model={drawsWith} className={TEXTAREA} value={prompts.negative} onChange={(text) => setPrompts({ negative: text })} rows={2} />
      </Field>
      <div className="grid grid-cols-1 gap-3">
        <Field label={t('Seed')} hint={t('-1: a random one; the variants take the seeds after it.')}>
          <SeedField value={model.seed} onChange={(seed) => setModel({ seed })} />
        </Field>
        <Field label={t('Steps')}>
          <NumberStepper whole label={t('Steps')} min={1} max={150} value={model.steps} onChange={(steps) => setModel({ steps })} />
        </Field>
        <Field label="CFG">
          <NumberStepper label="CFG" min={1} max={30} step={0.5} value={model.cfg} onChange={(cfg) => setModel({ cfg })} />
        </Field>
      </div>
      {options && options.samplers.length > 0 && <SamplerField value={model.sampler} samplers={options.samplers} onChange={(sampler) => setModel({ sampler })} />}
      <SliderField label={t('Resolution')} hint={t('The side of the square the model works on around the mask.')} value={model.resolution} min={512} max={1536} step={64} format={(v) => `${v} px`} onChange={(resolution) => setModel({ resolution })} />
      {options?.canSoften && (
        <SwitchField label={t('Soft edges')} hint={t('Repaint each pixel as strongly as shown in Strength, using the engine\'s soft inpainting so the painted areas blend into the picture.')} checked={!!model.soft} onChange={(soft) => setModel({ soft })} />
      )}
      {hand && anima && <SwitchField label={t('Fit what is around')} hint={t('A new thing takes the light and the lines around it. It takes two to four times as long.')} checked={fit} onChange={setHandFit} />}

      {draft && (
        <div className="rounded-md border px-2.5 py-2 text-xs text-muted-foreground">
          {draft.plan.map((p, i) => (
            <div key={i}>
              {i + 1}. {PASS_NAMES[p.role]} {' '}{t('at')}{' '}{pct(p.strength)}
            </div>
          ))}
          {draft.expected !== null && <div>{t('Variants are sorted by tip count;')}{' '}{draft.expected} {' '}{t('expected.')}</div>}
          {draft.judge === 'symmetry' && <div>{t('Variants are sorted by how alike the two eyes are.')}</div>}
          {draft.judge === 'likeness' && <div>{t('Variants are sorted by how closely the copies match the source fragment.')}</div>}
        </div>
      )}
    </Section>
  )
}

/** The run button, at the bottom of the panel as in every tool, with its reason under it. */
function RunButton() {
  const options = useStore((s) => s.options)
  const model = useStore((s) => s.model)
  const run = useStore((s) => s.run)
  const marks = useStore((s) => s.marks)
  const busy = useStore((s) => s.busy)
  const node = useStore((s) => s.node)
  // The button says what will be done with the marks there are.
  const erases = useStore(erasesOnly)
  if (node) return null
  const running = !!run?.run && !run.done
  const looking = useStore((s) => s.looking)
  const canRun = !!options?.canInpaint && !isEmpty(marks) && !busy && !looking
  const reason = !options?.canInpaint
    ? t('The model pass is not available on this engine.')
    : isEmpty(marks)
      ? t('Mark what to fix on the picture first.')
      : busy
        ? t('Waiting for the draft.')
        : looking
          ? t('Looking for a hand or face in the painted area…')
          : ''
  return (
    <div className="flex flex-col gap-1.5 border-t p-3">
      {running ? (
        <Button className="h-9 w-full" variant="secondary" onClick={() => void stopRun()}>
          <Square /> {' '}{t('Stop (')}{run?.made ?? 0}/{run?.count ?? 0})
        </Button>
      ) : (
        <div className="flex flex-col gap-1.5">
          <VariantsField className="justify-between"
            value={model.count}
            most={options?.limits?.count?.[1] ?? 64}
            onChange={(count) => {
              setModel({ count })
              keepVariants('anatomy', count)
            }}
          />
          <Button className={cn('h-9 w-full', DISABLED)} disabled={!canRun} onClick={() => void runVariants()}>
            {erases ? t('Erase · {0} {0|variant|variants}', model.count) : t('Fix · {0} {0|variant|variants}', model.count)}
          </Button>
        </div>
      )}
      {reason && !running && <p className="text-2xs leading-snug text-muted-foreground">{reason}</p>}
    </div>
  )
}

const GUIDE_LABELS: Record<GuideKind, string> = { depth: t('Depth'), skeleton: t('Skeleton'), outline: t('Outline') }

function GuideSection() {
  const options = useStore((s) => s.options)
  const guide = useStore((s) => s.guide)
  const draft = useStore((s) => s.draft)
  const models = options?.controlnets ?? []
  if (!models.length) {
    return (
      <Section title={t('ControlNet')} defaultOpen={false}>
        <KitInstall id="control" />
      </Section>
    )
  }
  const offered = draft?.guides ?? []
  const kind = guide.kind
  const model = kind !== 'none' ? modelFor(kind, guide.model, models) : ''
  const guideWords = usePage.getState().options?.descriptions?.tools.anatomy?.guide
  return (
    <Section title={t('ControlNet')} defaultOpen={false}>
      <p className="text-xs text-muted-foreground">{t('Drawn from the same marks: no need to draw anything again.')}</p>
      <Hinted hint={{ name: t('ControlNet'), value: kind === 'none' ? t('Off') : GUIDE_LABELS[kind], entry: kind === 'none' ? null : guideWords?.[kind] }}>
      <ToggleGroup
        value={kind}
        onValueChange={(value) => setGuide({ kind: value as GuideKind | 'none' })}
        items={[
          { value: 'none', label: t('Off') },
          ...(['depth', 'skeleton', 'outline'] as GuideKind[]).map((k) => ({
            value: k,
            label: GUIDE_LABELS[k],
            hint: offered.includes(k) ? undefined : k === 'outline' ? t('Needs bones, eyes or a mouth') : t('Needs bones'),
          })),
        ]}
      />
      </Hinted>
      {kind !== 'none' && !offered.includes(kind) && draft && (
        <p className="text-xs text-warning">{kind === 'outline' ? t('Place bones, eyes or a mouth for an outline.') : t('Place bones for this ControlNet.')}</p>
      )}
      {kind === 'skeleton' && <p className="text-xs text-muted-foreground">{t('A skeleton is a hand: the first bone is taken for the thumb (the fan places them so).')}</p>}
      {kind !== 'none' && (
        <>
          <Field label={t('Model')}>
            <Select value={model || models[0]} options={models} onValueChange={(value) => setGuide({ model: value })} />
          </Field>
          {!model && <p className="text-xs text-warning">{t('No ControlNet model name matches this kind. Choose a model.')}</p>}
          <SliderField label={t('Weight')} value={guide.weight} min={0.1} max={1.5} step={0.05} format={(v) => v.toFixed(2)} onChange={(weight) => setGuide({ weight })} />
          <SliderField label={t('Until')} hint={t('Followed for this share of the steps. The model adds the remaining details on its own.')} value={guide.end} min={0.1} max={1} step={0.05} format={pct} onChange={(end) => setGuide({ end })} />
        </>
      )}
    </Section>
  )
}

function LookSection({ only }: { only: 'draft' | 'strength' }) {
  const look = useStore((s) => s.look)
  const levels = useStore((s) => s.levels)
  const changed = useStore(levelsChanged)
  return (
    <>
      {only === 'draft' && (
      <Section title={t('Draft')} defaultOpen={false}>
        <Field label={t('Colour')} hint={t('The drawn fingers\' or limb\'s colour. Sampled next to the bones, or picked: a sleeve and a bare arm are not one colour.')}>
          <div className="flex items-center gap-2">
            <input
              type="color"
              className="h-7 w-10 cursor-pointer rounded border border-input bg-transparent"
              value={look.color ? '#' + look.color.map((v) => v.toString(16).padStart(2, '0')).join('') : '#e6b8a0'}
              onChange={(e) => {
                const hex = e.target.value
                setLook({ color: [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number] })
              }}
            />
            {look.color ? (
              <Button size="sm" variant="ghost" onClick={() => setLook({ color: null })}>{t('Sample instead')}</Button>
            ) : (
              <span className="text-xs text-muted-foreground">{t('sampled')}</span>
            )}
          </div>
        </Field>
        <SliderField label={t('Outline')} hint={t('A drawn line around the fingers, in pixels: for anime and other line art. 0 for none.')} value={look.outline} min={0} max={6} step={0.25} format={(v) => (v ? `${v} px` : t('none'))} onChange={(outline) => setLook({ outline })} />
        <SliderField label={t('Roundness')} value={look.shading} min={0} max={1} step={0.05} format={pct} onChange={(shading) => setLook({ shading })} />
        <SliderField label={t('Surface light')} hint={t('How much of the hand\'s own light and shadow shows on the drawn fingers.')} value={look.surface} min={0} max={1} step={0.05} format={pct} onChange={(surface) => setLook({ surface })} />
        <SliderField label={t('Crease depth')} hint={t('How dark the crease between the fingers is.')} value={look.depth} min={0} max={1} step={0.05} format={pct} onChange={(depth) => setLook({ depth })} />
        <SliderField label={t('Lashes')} hint={t('Width of the lash line of a drawn eye, in iris radii. 0 for none.')} value={look.lash} min={0} max={0.6} step={0.02} format={(v) => (v ? v.toFixed(2) : t('none'))} onChange={(lash) => setLook({ lash })} />
      </Section>
      )}
      {only === 'strength' && (
      <Section
        title={t('Strength')}
        defaultOpen={false}
        aside={changed && (
          <>
            <span className="text-xs text-muted-foreground">{t('not the usual values')}</span>
            <button type="button" onClick={resetLevels} title={t('Put these fields back to their usual values')} className={cn(QUIET_LINK, 'shrink-0 rounded')}>{t('Reset')}</button>
          </>
        )}
      >
        <SliderField label={t('Drawn fingers')} hint={t('Used where nothing is painted over. Low keeps the count and place you drew; high lets the model redraw more.')} value={levels.drawn} min={0.1} max={0.9} step={0.05} format={pct} onChange={(drawn) => setLevels({ drawn })} />
        <SliderField label={t('Fixed place')} hint={t('Around 75% the pose is kept. Lower leaves the mistake, near 100% the model paints something else.')} value={levels.mended} min={0.1} max={1} step={0.05} format={pct} onChange={(mended) => setLevels({ mended })} />
        <SliderField label={t('Erased place')} hint={t('Higher hides more of what was erased, but the model may draw something of its own there.')} value={levels.erased} min={0.3} max={1} step={0.05} format={pct} onChange={(erased) => setLevels({ erased })} />
        <SliderField label={t('Drawn over a painted area')} hint={t('Bones or a 3D hand over an area painted with the mask: the part and what is behind it are painted together. Lower keeps the drawn shape but may leave a blot around it. Higher paints a better background but may move the hand or add a finger.')} value={levels.behind} min={0.3} max={1} step={0.05} format={pct} onChange={(behind) => setLevels({ behind })} />
        <SliderField label={t('Separate fingers')} value={levels.split} min={0.1} max={0.9} step={0.05} format={pct} onChange={(split) => setLevels({ split })} />
        <SliderField label={t('Copy')} value={levels.copy} min={0.1} max={0.9} step={0.05} format={pct} onChange={(copy) => setLevels({ copy })} />
        <SliderField label={t('Eyes')} hint={t('Low keeps the drawn eye\'s shape and gaze.')} value={levels.eye} min={0.1} max={0.9} step={0.05} format={pct} onChange={(eye) => setLevels({ eye })} />
        <SliderField label={t('Teeth')} value={levels.teeth} min={0.1} max={0.9} step={0.05} format={pct} onChange={(teeth) => setLevels({ teeth })} />
      </Section>
      )}
    </>
  )
}

const POSE_NAMES: Record<string, string> = {
  open: t('Open hand'), relaxed: t('Relaxed'), fist: t('Fist'), point: t('Pointing'), peace: t('Peace sign'), thumbs_up: t('Thumbs up'), grip: t('Grip'),
  flat: t('Flat'), curled: t('Curled toes'), spread: t('Spread toes'),
}

/** The pose of a 3D model, its values described in the open list. */
function PoseField({ model }: { model: { id: string; kind: 'hand' | 'foot'; pose: string } }) {
  const words = usePage((state) => state.options?.descriptions?.tools.anatomy?.[model.kind])
  const poses = Object.keys(POSES[model.kind])
  const value = model.pose in POSES[model.kind] ? model.pose : poses[0]
  return (
    <Hinted hint={{ name: t('Pose'), value: POSE_NAMES[value] ?? value, entry: words?.[value] }}>
      <Field label={t('Pose')}>
        <Select value={value} options={poses} renderOption={(pose) => POSE_NAMES[pose] ?? pose} onValueChange={(pose) => setPose(model.id, pose)} detail={(pose) => <ListDetail entry={words?.[pose]} />} />
      </Field>
    </Hinted>
  )
}

/** A sampler list with what each sampler is, as the request form has it. */
export function SamplerField({ value, samplers, onChange }: { value: string; samplers: string[]; onChange: (sampler: string) => void }) {
  const words = usePage((state) => state.options?.descriptions?.samplers)
  return (
    <Hinted hint={{ name: t('Sampler'), value, entry: words?.[value] }}>
      <Field label={t('Sampler')}>
        <Select value={value} options={samplers} onValueChange={onChange} detail={(name) => <ListDetail entry={words?.[name]} />} />
      </Field>
    </Hinted>
  )
}

/** The sections of the panel, in the setup's order (lib/layout.ts); a hidden one keeps its
 * values, and the fix is run with them. */
const SECTIONS: Record<string, () => React.ReactNode> = {
  tool: () => <ToolSection />,
  guide: () => <GuideSection />,
  draft: () => <LookSection only="draft" />,
  strength: () => <LookSection only="strength" />,
  run: () => <RunSection />,
}

/** What takes back more than a step: every mark, or the last variant gone on from. */
function MarksRow() {
  const marks = useStore((s) => s.marks)
  const history = useStore((s) => s.session?.history ?? 0)
  return (
    <div className="flex flex-wrap gap-1.5 px-3 pb-3">
      <Button size="sm" variant="outline" disabled={isEmpty(marks)} onClick={clearMarks}>{t('Clear all marks')}</Button>
      {history > 0 && <Button size="sm" variant="outline" onClick={() => void undoImage()} title={t('Back to the picture before the last “Continue here”')}>{t('Undo image')}</Button>}
    </div>
  )
}

/** What the painted place lies on, looked for where the engine has detectors. */
function useUnderMask() {
  const session = useStore((s) => s.session)
  const strokes = useStore((s) => s.marks.mask)
  const picture = usePage((state) => state.fixing)
  const can = usePage((state) => !!state.options?.repaint?.mask?.finds.some((what) => what === 'hand' || what === 'face'))
  const found = useUnder(session && picture ? { id: picture, version: `${session.session}:${session.version}`, session: session.session } : null, session, strokes, null, can, setUnderComing)
  useEffect(() => setUnder(found), [found])
}

export function SidePanel() {
  useUnderMask()
  const setup = usePage((state) => state.options?.setup)
  const [all, setAll] = useState(false)
  const parts = arranged('fixPanel', setup)
  const hidden = parts.filter((part) => part.hidden).length
  return (
    <HintScope>
      <ToolPanel className="bg-background">
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
          {parts
            .filter((part) => all || !part.hidden)
            .map((part) => (
              <Fragment key={part.id}>
                {SECTIONS[part.id]()}
                {part.id === 'tool' && <MarksRow />}
              </Fragment>
            ))}
          {hidden > 0 && (
            <button
              type="button"
              className="mx-3 my-2 text-xs text-muted-foreground outline-none hover:text-foreground hover:underline focus-visible:underline"
              onClick={() => setAll(!all)}
            >
              {all ? t('Hide the sections hidden in Settings') : t('Show the {0} {0|section|sections} hidden in Settings', hidden)}</button>
          )}
        </div>
        <RunButton />
        <HintNote />
      </ToolPanel>
    </HintScope>
  )
}
