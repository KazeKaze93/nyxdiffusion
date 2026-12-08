import { Square } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { DISABLED } from '@/components/Shell'
import { cn } from '@/lib/utils'
import { Field, Input, Section, Select, SliderField, SwitchField, Textarea, ToggleGroup } from '@/components/ui/controls'
import { POSES, copyAgain, isEmpty, modelFor, setModelItem, setPose, runVariants, setEye, setGaze, setGuide, setLevels, setLook, setModel, setMouth, setPrompts, setTools, stopRun, useStore } from '@/stations/fix/store'
import type { GuideKind } from '@/stations/fix/types'
import { HintScope, HintStrip, Hinted, ListDetail } from '@/components/Hint'
import { useStore as usePage } from '@/store'
import type { Preset } from '@/stations/fix/types'

const pct = (value: number) => `${Math.round(value * 100)}%`

function ToolSection() {
  const tool = useStore((s) => s.tool)
  const tools = useStore((s) => s.tools)
  if (tool === 'mask') {
    return (
      <Section title="Mask">
        <SliderField label="Brush" value={tools.brush} min={4} max={400} step={1} format={(v) => `${v} px`} onChange={(brush) => setTools({ brush })} />
        <SwitchField label="Eraser (or hold Alt)" checked={tools.erase} onChange={(erase) => setTools({ erase })} />
        <Button size="sm" variant="secondary" onClick={() => setLevels({ erased: 1 })}>Large area: erase fully</Button>
        <p className="text-xs text-muted-foreground">For an extra arm or leg: the painted place is repainted at full strength. Name what is behind it in Background below (a wall, the sky, a sleeve).</p>
        <p className="text-xs text-muted-foreground">
          Paint over what is wrong. With bones placed, the painted area is painted over before the fingers are drawn; alone, it is just erased and repainted.
        </p>
      </Section>
    )
  }
  if (tool === 'bones' || tool === 'split') {
    return (
      <Section title={tool === 'bones' ? 'Bones' : 'Split'}>
        {tool === 'bones' && (
          <Field label="Preset">
            <ToggleGroup<Preset>
              value={tools.preset}
              onValueChange={(preset) => setTools({ preset })}
              items={[
                { value: 'finger', label: 'Finger' },
                { value: 'toe', label: 'Toe' },
                { value: 'limb', label: 'Limb', hint: 'An arm or a leg in two parts, with a joint' },
              ]}
            />
          </Field>
        )}
        <SliderField
          label={tools.preset === 'limb' && tool === 'bones' ? 'Limb width' : 'Finger width'}
          hint="Thickness at the base, in image pixels. Match a good finger (or the other arm) nearby."
          value={tools.width}
          min={3}
          max={tools.preset === 'limb' ? 400 : 200}
          step={1}
          format={(v) => `${v} px`}
          onChange={(width) => setTools({ width })}
        />
      </Section>
    )
  }
  if (tool === 'fan') {
    return (
      <Section title="Fan of five">
        <Field label="Kind">
          <ToggleGroup
            value={tools.fanKind}
            onValueChange={(fanKind) => setTools({ fanKind })}
            items={[
              { value: 'hand', label: 'Hand' },
              { value: 'foot', label: 'Foot' },
            ]}
          />
        </Field>
        <Field label="Thumb side" hint="Seen from the start of the line towards its end.">
          <ToggleGroup
            value={tools.thumb}
            onValueChange={(thumb) => setTools({ thumb })}
            items={[
              { value: 'left', label: 'Left' },
              { value: 'right', label: 'Right' },
            ]}
          />
        </Field>
        <SliderField label="Spread" value={tools.spread} min={0} max={2.5} step={0.05} format={(v) => v.toFixed(2)} onChange={(spread) => setTools({ spread })} />
        <p className="text-xs text-muted-foreground">Five bones are laid out; adjust each with the Move tool.</p>
      </Section>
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
      <Section title="Donor">
        <SwitchField label="Mirror" hint="Flip the copy across its own line: the other eye, the other earring." checked={tools.mirror} onChange={(mirror) => setTools({ mirror })} />
        <p className="text-xs text-muted-foreground">Three drags: outline the good fragment, drag along it base to tip, then drag where the copy goes.</p>
        <DonorCopies />
      </Section>
    )
  }
  return (
    <Section title="Move">
      <p className="text-xs text-muted-foreground">Drag the round handles. Click a mark to select it; Delete removes it. Drag empty space to pan.</p>
    </Section>
  )
}

function DonorCopies() {
  const donors = useStore((s) => s.marks.donors)
  const selected = useStore((s) => s.selected)
  const donor = donors.find((d) => d.id === selected) ?? donors[donors.length - 1]
  if (!donor || !donor.from || !donor.to) return null
  return (
    <div className="space-y-1.5">
      <Button size="sm" variant="secondary" onClick={() => copyAgain(donor.id)}>Copy again</Button>
      <p className="text-xs text-muted-foreground">The same fragment to one more place: then drag where it goes. For a row of buttons, a pair of earrings or straps.</p>
    </div>
  )
}

const CURL_LABELS: Record<'hand' | 'foot', string[]> = {
  hand: ['Thumb', 'Index', 'Middle', 'Ring', 'Little'],
  foot: ['Big toe', 'Second', 'Third', 'Fourth', 'Little'],
}

function ModelSection() {
  const tools = useStore((s) => s.tools)
  const models = useStore((s) => s.marks.models)
  const selected = useStore((s) => s.selected)
  const model = models.find((m) => m.id === selected) ?? models[models.length - 1]
  return (
    <Section title="3D model">
      <Field label="New model">
        <ToggleGroup
          value={tools.fanKind}
          onValueChange={(fanKind) => setTools({ fanKind })}
          items={[
            { value: 'hand', label: 'Hand' },
            { value: 'foot', label: 'Foot' },
          ]}
        />
      </Field>
      {!model && <p className="text-xs text-muted-foreground">Drag from the wrist to the tip of the middle finger (heel to the second toe). Paint the bad hand with Mask first: it is painted over under the model.</p>}
      {model && (
        <>
          <PoseField model={model} />
          <Field label="Thumb side" hint="Seen from the start of the line towards its end.">
            <ToggleGroup
              value={model.thumb}
              onValueChange={(thumb) => setModelItem(model.id, { thumb })}
              items={[
                { value: 'left', label: 'Left' },
                { value: 'right', label: 'Right' },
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
              onChange={(v) => setModelItem(model.id, { curl: model.curl.map((c, k) => (k === i ? v : c)) })}
            />
          ))}
          <SliderField label="Spread" value={model.spread} min={0} max={2.5} step={0.05} format={(v) => v.toFixed(2)} onChange={(spread) => setModelItem(model.id, { spread })} />
          <SliderField label="Turn (yaw)" hint="Turns the model about the line: the hand seen from its side." value={model.yaw} min={-80} max={80} step={1} format={(v) => `${v}°`} onChange={(yaw) => setModelItem(model.id, { yaw })} />
          <SliderField label="Tilt (pitch)" hint="Tilts the model towards or away from the viewer." value={model.pitch} min={-80} max={80} step={1} format={(v) => `${v}°`} onChange={(pitch) => setModelItem(model.id, { pitch })} />
        </>
      )}
      <p className="text-xs text-muted-foreground">The model is drawn as the draft in the skin's colour. With a Guide (depth, skeleton, outline) it is followed by a ControlNet too.</p>
    </Section>
  )
}

function TeethSection() {
  const mouths = useStore((s) => s.marks.mouths)
  const selected = useStore((s) => s.selected)
  const mouth = mouths.find((m) => m.id === selected) ?? mouths[mouths.length - 1]
  return (
    <Section title="Teeth">
      {!mouth && <p className="text-xs text-muted-foreground">Drag from one corner of the open mouth to the other.</p>}
      {mouth && (
        <>
          <SliderField label="Upper teeth" hint="How much of the opening the upper row fills, from the upper lip down." value={mouth.top} min={0} max={1} step={0.05} format={pct} onChange={(top) => setMouth(mouth.id, { top })} />
          <SliderField label="Lower teeth" hint="0 hides the lower row." value={mouth.bottom} min={0} max={1} step={0.05} format={pct} onChange={(bottom) => setMouth(mouth.id, { bottom })} />
          <SliderField label="Single teeth" hint="0 draws the row as one white band, as drawn pictures do; otherwise how many teeth show." value={mouth.gaps} min={0} max={16} step={1} format={(v) => (v ? String(v) : 'band')} onChange={(gaps) => setMouth(mouth.id, { gaps })} />
        </>
      )}
    </Section>
  )
}

function EyeSection() {
  const eyes = useStore((s) => s.marks.eyes)
  const selected = useStore((s) => s.selected)
  const gaze = useStore((s) => s.gaze)
  const eye = eyes.find((e) => e.id === selected)
  const redrawn = eyes.filter((e) => e.redraw).length
  return (
    <Section title="Eye">
      {!eyes.length && (
        <p className="text-xs text-muted-foreground">
          Drag from the inner corner of the bad eye (by the nose) to its outer corner, then do the same over the healthy eye: its colours are used, and the two are compared to rank the variants.
        </p>
      )}
      {eyes.map((e, i) => (
        <div key={e.id} className={`flex items-center justify-between gap-2 rounded-md px-2 py-1 text-xs ${e.id === selected ? 'bg-secondary' : ''}`}>
          <button type="button" className="text-left" onClick={() => useStore.setState({ selected: e.id })}>
            Eye {i + 1}
          </button>
          <ToggleGroup
            value={e.redraw ? 'redraw' : 'healthy'}
            onValueChange={(v) => setEye(e.id, { redraw: v === 'redraw' })}
            items={[
              { value: 'redraw', label: 'Redraw', hint: 'Drawn anew from the Template' },
              { value: 'healthy', label: 'Healthy', hint: 'Left as it is; its colours are used for the redrawn one' },
            ]}
          />
        </div>
      ))}
      {eye && (
        <>
          <SliderField label="Iris size" value={eye.radius} min={1} max={150} step={0.5} format={(v) => `${v} px`} onChange={(radius) => setEye(eye.id, { radius })} />
          <SliderField label="Upper lid over the iris" hint="How much of the iris the upper lid hides." value={eye.cover} min={0} max={0.9} step={0.05} format={pct} onChange={(cover) => setEye(eye.id, { cover })} />
          <SliderField label="Lower lid over the iris" value={eye.lower} min={0} max={0.9} step={0.05} format={pct} onChange={(lower) => setEye(eye.id, { lower })} />
        </>
      )}
      {redrawn > 0 && (
        <>
          <SliderField label="Gaze left / right" hint="Moves the iris of every redrawn eye together, in iris radii. Redraw both eyes to turn the gaze of a face." value={gaze[0]} min={-1.5} max={1.5} step={0.05} format={(v) => v.toFixed(2)} onChange={(x) => setGaze([x, gaze[1]])} />
          <SliderField label="Gaze up / down" value={gaze[1]} min={-1.5} max={1.5} step={0.05} format={(v) => v.toFixed(2)} onChange={(y) => setGaze([gaze[0], y])} />
          {(gaze[0] !== 0 || gaze[1] !== 0) && (
            <Button size="sm" variant="ghost" onClick={() => setGaze([0, 0])}>Reset gaze</Button>
          )}
        </>
      )}
      <p className="text-xs text-muted-foreground">Mirror copies of a healthy eye: use Donor with Mirror on, lines from inner to outer corner. Works for faces seen from the front; in three-quarter view use the Template.</p>
    </Section>
  )
}

function RunSection() {
  const options = useStore((s) => s.options)
  const model = useStore((s) => s.model)
  const prompts = useStore((s) => s.prompts)
  const draft = useStore((s) => s.draft)
  const limits = options?.limits ?? {}
  const hasBackground = draft?.plan.some((p) => p.role === 'background')
  const node = useStore((s) => s.node)

  if (node) {
    // ComfyUI: the prompts, the seed and the sampler are the node's own widgets.
    return (
      <Section title="Pass of the model">
        {draft && (
          <div className="rounded-md border px-2.5 py-2 text-xs text-muted-foreground">
            {draft.plan.map((p, i) => (
              <div key={i}>
                {i + 1}. {p.role === 'background' ? 'Background' : 'Fix'} at {pct(p.strength)}
              </div>
            ))}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Anatomy Fix runs these passes with the workflow's model, its words, background and sampler settings; Anatomy Fix Draft gives the draft, the mask and the strength map to a pass of your own. Close the editor and queue the workflow: what you set here is kept in the node.
        </p>
      </Section>
    )
  }

  return (
    <Section title="Pass of the model">
      <Field label="Words">
        <Textarea value={prompts.prompt} onChange={(e) => setPrompts({ prompt: e.target.value })} rows={3} />
      </Field>
      <Field label="Background" hint="What lies behind the erased place, and nothing else: sky, a wall, a sleeve. Name it, above all for a large area. Empty: a plain background prompt; hands, people and bare skin are kept out either way.">
        <Input value={prompts.background} placeholder={hasBackground ? 'e.g. sky, clouds' : 'used when something is erased'} onChange={(e) => setPrompts({ background: e.target.value })} />
      </Field>
      <Field label="Negative">
        <Textarea value={prompts.negative} onChange={(e) => setPrompts({ negative: e.target.value })} rows={2} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Variants">
          <Input type="number" value={model.count} min={limits.count?.[0] ?? 1} max={limits.count?.[1] ?? 12} onChange={(e) => setModel({ count: Number(e.target.value) || 1 })} />
        </Field>
        <Field label="Seed" hint="-1: a random one; the variants take the seeds after it.">
          <Input type="number" value={model.seed} onChange={(e) => setModel({ seed: Number(e.target.value) })} />
        </Field>
        <Field label="Steps">
          <Input type="number" value={model.steps} onChange={(e) => setModel({ steps: Number(e.target.value) || 1 })} />
        </Field>
        <Field label="CFG">
          <Input type="number" step={0.5} value={model.cfg} onChange={(e) => setModel({ cfg: Number(e.target.value) || 1 })} />
        </Field>
      </div>
      {options && options.samplers.length > 0 && <SamplerField value={model.sampler} samplers={options.samplers} onChange={(sampler) => setModel({ sampler })} />}
      <SliderField label="Resolution" hint="The side of the square the model works on around the mask." value={model.resolution} min={512} max={1536} step={64} format={(v) => `${v} px`} onChange={(resolution) => setModel({ resolution })} />
      {options?.canSoften && (
        <SwitchField label="Soft edges" hint="Repaint each pixel as strongly as the Strength view shows, with the host's soft inpainting, so the drawn parts fade into the picture at their edges." checked={!!model.soft} onChange={(soft) => setModel({ soft })} />
      )}

      {draft && (
        <div className="rounded-md border px-2.5 py-2 text-xs text-muted-foreground">
          {draft.plan.map((p, i) => (
            <div key={i}>
              {i + 1}. {p.role === 'background' ? 'Background' : 'Fix'} at {pct(p.strength)}
            </div>
          ))}
          {draft.expected !== null && <div>Variants are sorted by tip count; {draft.expected} expected.</div>}
          {draft.judge === 'symmetry' && <div>Variants are sorted by how alike the two eyes are.</div>}
          {draft.judge === 'likeness' && <div>Variants are sorted by how alike the copies stay to their fragment.</div>}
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
  if (node) return null
  const running = !!run?.run && !run.done
  const canRun = !!options?.canInpaint && !isEmpty(marks) && !busy
  const reason = !options?.canInpaint
    ? options?.host === 'comfyui'
      ? "In ComfyUI the node runs the passes with the workflow's model: close the editor and queue the workflow. What you set here is kept in the node."
      : 'The pass of the model is not available in this host.'
    : isEmpty(marks)
      ? 'Mark what to fix on the picture first.'
      : busy
        ? 'Waiting for the draft.'
        : ''
  return (
    <div className="flex flex-col gap-1.5 border-t p-3">
      {running ? (
        <Button className="h-9 w-full" variant="secondary" onClick={() => void stopRun()}>
          <Square /> Stop ({run?.made ?? 0}/{run?.count ?? 0})
        </Button>
      ) : (
        <Button className={cn('h-9 w-full', DISABLED)} disabled={!canRun} onClick={() => void runVariants()}>
          Fix · {model.count} {model.count === 1 ? 'variant' : 'variants'}
        </Button>
      )}
      {reason && !running && <p className="text-[11px] leading-snug text-muted-foreground">{reason}</p>}
    </div>
  )
}

const GUIDE_LABELS: Record<GuideKind, string> = { depth: 'Depth', skeleton: 'Skeleton', outline: 'Outline' }

function GuideSection() {
  const options = useStore((s) => s.options)
  const guide = useStore((s) => s.guide)
  const draft = useStore((s) => s.draft)
  const models = options?.controlnets ?? []
  if (!models.length) {
    return (
      <Section title="Guide" defaultOpen={false}>
        <p className="text-xs text-muted-foreground">
          Not available: this host has no ControlNet models. The Guide uses the ControlNet built into Forge and reForge, with an SDXL ControlNet model in models/ControlNet: a union model (xinsir promax) covers depth, skeleton and outline; an OpenPose model the skeleton.
        </p>
      </Section>
    )
  }
  const offered = draft?.guides ?? []
  const kind = guide.kind
  const model = kind !== 'none' ? modelFor(kind, guide.model, models) : ''
  const guideWords = usePage.getState().options?.descriptions?.tools.anatomy?.guide
  return (
    <Section title="Guide" defaultOpen={false}>
      <p className="text-xs text-muted-foreground">Drawn from the same marks: no need to draw anything again.</p>
      <Hinted hint={{ name: 'Guide', value: kind === 'none' ? 'Off' : GUIDE_LABELS[kind], entry: kind === 'none' ? null : guideWords?.[kind] }}>
      <ToggleGroup
        value={kind}
        onValueChange={(value) => setGuide({ kind: value as GuideKind | 'none' })}
        items={[
          { value: 'none', label: 'Off' },
          ...(['depth', 'skeleton', 'outline'] as GuideKind[]).map((k) => ({
            value: k,
            label: GUIDE_LABELS[k],
            hint: offered.includes(k) ? undefined : k === 'outline' ? 'Needs bones, eyes or a mouth' : 'Needs bones',
          })),
        ]}
      />
      </Hinted>
      {kind !== 'none' && !offered.includes(kind) && draft && (
        <p className="text-xs text-warning">{kind === 'outline' ? 'Place bones, eyes or a mouth for an outline.' : 'Place bones for this guide.'}</p>
      )}
      {kind === 'skeleton' && <p className="text-xs text-muted-foreground">A skeleton is a hand: the first bone is taken for the thumb (the fan places them so).</p>}
      {kind !== 'none' && (
        <>
          <Field label="Model">
            <Select value={model || models[0]} options={models} onValueChange={(value) => setGuide({ model: value })} />
          </Field>
          {!model && <p className="text-xs text-warning">No model fits this guide by its name: pick one.</p>}
          <SliderField label="Weight" value={guide.weight} min={0.1} max={1.5} step={0.05} format={(v) => v.toFixed(2)} onChange={(weight) => setGuide({ weight })} />
          <SliderField label="Until" hint="Followed for this share of the steps; the model finishes the details on its own." value={guide.end} min={0.1} max={1} step={0.05} format={pct} onChange={(end) => setGuide({ end })} />
        </>
      )}
    </Section>
  )
}

function LookSection() {
  const look = useStore((s) => s.look)
  const levels = useStore((s) => s.levels)
  return (
    <>
      <Section title="Draft" defaultOpen={false}>
        <Field label="Colour" hint="The drawn fingers' or limb's colour. Sampled next to the bones, or picked: a sleeve and a bare arm are not one colour.">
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
              <Button size="sm" variant="ghost" onClick={() => setLook({ color: null })}>Sample instead</Button>
            ) : (
              <span className="text-xs text-muted-foreground">sampled</span>
            )}
          </div>
        </Field>
        <SliderField label="Outline" hint="A drawn line around the fingers, in pixels: for anime and other line art. 0 for none." value={look.outline} min={0} max={6} step={0.25} format={(v) => (v ? `${v} px` : 'none')} onChange={(outline) => setLook({ outline })} />
        <SliderField label="Roundness" value={look.shading} min={0} max={1} step={0.05} format={pct} onChange={(shading) => setLook({ shading })} />
        <SliderField label="Surface light" hint="How much of the hand's own light and shadow shows on the drawn fingers." value={look.surface} min={0} max={1} step={0.05} format={pct} onChange={(surface) => setLook({ surface })} />
        <SliderField label="Crease depth" hint="How dark the Split crease is." value={look.depth} min={0} max={1} step={0.05} format={pct} onChange={(depth) => setLook({ depth })} />
        <SliderField label="Lashes" hint="Width of the lash line of a drawn eye, in iris radii. 0 for none." value={look.lash} min={0} max={0.6} step={0.02} format={(v) => (v ? v.toFixed(2) : 'none')} onChange={(lash) => setLook({ lash })} />
      </Section>
      <Section title="Strength" defaultOpen={false}>
        <SliderField label="Drawn fingers" hint="Low keeps the count and place you drew; high lets the model redraw more." value={levels.drawn} min={0.1} max={0.9} step={0.05} format={pct} onChange={(drawn) => setLevels({ drawn })} />
        <SliderField label="Erased place" hint="High, so the shape of what was erased does not come back." value={levels.erased} min={0.3} max={1} step={0.05} format={pct} onChange={(erased) => setLevels({ erased })} />
        <SliderField label="Split" value={levels.split} min={0.1} max={0.9} step={0.05} format={pct} onChange={(split) => setLevels({ split })} />
        <SliderField label="Copy" value={levels.copy} min={0.1} max={0.9} step={0.05} format={pct} onChange={(copy) => setLevels({ copy })} />
        <SliderField label="Eyes" hint="Low keeps the drawn eye's shape and gaze." value={levels.eye} min={0.1} max={0.9} step={0.05} format={pct} onChange={(eye) => setLevels({ eye })} />
        <SliderField label="Teeth" value={levels.teeth} min={0.1} max={0.9} step={0.05} format={pct} onChange={(teeth) => setLevels({ teeth })} />
      </Section>
    </>
  )
}

/** The pose of a 3D model, its values described in the open list (handoff 15c §4). */
function PoseField({ model }: { model: { id: string; kind: 'hand' | 'foot'; pose: string } }) {
  const words = usePage((state) => state.options?.descriptions?.tools.anatomy?.[model.kind])
  const poses = Object.keys(POSES[model.kind])
  const value = model.pose in POSES[model.kind] ? model.pose : poses[0]
  return (
    <Hinted hint={{ name: 'Pose', value, entry: words?.[value] }}>
      <Field label="Pose">
        <Select value={value} options={poses} onValueChange={(pose) => setPose(model.id, pose)} detail={(pose) => <ListDetail entry={words?.[pose]} />} />
      </Field>
    </Hinted>
  )
}

/** A sampler list with what each sampler is, as the request form has it. */
export function SamplerField({ value, samplers, onChange }: { value: string; samplers: string[]; onChange: (sampler: string) => void }) {
  const words = usePage((state) => state.options?.descriptions?.samplers)
  return (
    <Hinted hint={{ name: 'Sampler', value, entry: words?.[value] }}>
      <Field label="Sampler">
        <Select value={value} options={samplers} onValueChange={onChange} detail={(name) => <ListDetail entry={words?.[name]} />} />
      </Field>
    </Hinted>
  )
}

export function SidePanel() {
  return (
    <HintScope>
      <aside className="flex w-80 shrink-0 flex-col border-l bg-background">
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
          <ToolSection />
          <GuideSection />
          <LookSection />
          <RunSection />
        </div>
        <RunButton />
        <HintStrip className="mx-3 mb-2" />
      </aside>
    </HintScope>
  )
}
