import { useRef, useState, type ReactNode } from 'react'
import { useAssetStyles } from '../assetStyles'
import { lineFates } from '../lines'
import { useStore } from '../store'
import { BUBBLE_SHAPES, BUBBLE_TAILS, textless } from '../geometry'
import { BubblesField } from './BubblesField'
import { MarksBar } from './MarksBar'
import { firstLook, inked, KINDS, LOOKS, painted, STRENGTH } from '../regionKinds'
import type { BubbleShape, BubbleTail, Region, RegionKind, RegionLook, SectionId, Tool } from '../types'
import { Button, ColorField, Icon, IconButton, Section, Segmented, Select, Slider, Toggle, shown } from './controls'
import { PageSection } from './PageSection'
import { HintScope, HintStrip, Hinted, ListDetail } from '@/components/Hint'
import { useStore as usePage } from '@/store'
import { t } from '@/lib/i18n'

/** What the lettering tool's lists mean, from NyxDiffusion's descriptions. */
const useWords = (list: string) => usePage((state) => state.options?.descriptions?.tools.lettering?.[list])

type FieldName = 'text' | 'caption' | 'sfx'

interface SliderSpec {
  key: string
  label: string
  hint: string
  min: number
  max: number
  step: number
}

// A label is short enough for one line; the hint says the same in full, on hover.
const ALL_TEXT: SliderSpec[] = [
  { key: 'soften', label: t('Soften edges, px'), hint: t('Blur the letter edges, in pixels'), min: 0, max: 3, step: 0.1 },
  { key: 'grain', label: t('Uneven ink'), hint: t('Ink that is thinner in places, like a worn stamp'), min: 0, max: 1, step: 0.05 },
  { key: 'arc', label: t('Bend into an arc'), hint: t('Curve the lines up or down'), min: -1, max: 1, step: 0.05 },
  { key: 'rotation', label: t('Tilt, °'), hint: t('Tilt all text, degrees'), min: -45, max: 45, step: 0.5 },
  { key: 'opacity', label: t('Opacity'), hint: t('How solid all text is'), min: 0.1, max: 1, step: 0.05 },
  { key: 'gradient_angle', label: t('Gradient angle, °'), hint: t('Which way every gradient runs: 0 top to bottom, 90 left to right'), min: -180, max: 180, step: 5 },
  { key: 'drip', label: t('Drips'), hint: t('Drips run down from the letters: none to many and long'), min: 0, max: 1, step: 0.05 },
]
const BUBBLE_GLOW: SliderSpec = {
  key: 'caption_bubble_glow',
  label: t('Bubble glow'),
  hint: t('A glow of the outline\'s colour round the caption\'s bubble: none to strong'),
  min: 0,
  max: 1,
  step: 0.05,
}
const TAIL_ANGLE: SliderSpec = {
  key: 'caption_tail_angle',
  label: t('Tail direction, °'),
  hint: t('Where the tail points, degrees: 0 right, 90 down, 180 left, 270 up'),
  min: 0,
  max: 360,
  step: 5,
}
const BUBBLES: SliderSpec[] = [
  { key: 'bubble_size', label: t('Largest font, %'), hint: t('Largest font in a bubble, % of image height'), min: 1, max: 30, step: 0.5 },
  {
    key: 'bubble_min_size',
    label: t('Smallest font, %'),
    hint: t('Smallest font still readable, % of image height; longer text goes elsewhere'),
    min: 0.5,
    max: 10,
    step: 0.1,
  },
  { key: 'margin', label: t('Gap to the edge'), hint: t('Space between the text and the bubble\'s edge'), min: 0, max: 0.3, step: 0.01 },
  { key: 'white_threshold', label: t('Darkest bubble fill'), hint: t('The darkest fill still taken for a bubble (0-255)'), min: 40, max: 255, step: 1 },
  {
    key: 'bubble_stroke_width',
    label: t('Outline width'),
    hint: 'Outline around text on a bubble, as a share of the font size. 0 = none. Also used in your own bubbles and in a caption put in a bubble.',
    min: 0,
    max: 0.3,
    step: 0.01,
  },
  { key: 'bubble_glow', label: t('Glow of drawn bubbles'), hint: t('A glow round the bubbles you draw yourself (areas with a bubble fill): none to strong'), min: 0, max: 1, step: 0.05 },
]
const CAPTION: SliderSpec[] = [
  { key: 'free_size', label: t('Font size, %'), hint: t('Caption font size, % of image height'), min: 1, max: 30, step: 0.5 },
  { key: 'stroke_width', label: t('Outline width'), hint: t('Caption outline width'), min: 0, max: 0.5, step: 0.01 },
  { key: 'shadow', label: t('Shadow'), hint: t('Caption shadow strength'), min: 0, max: 1, step: 0.05 },
]
const EFFECTS: SliderSpec[] = [
  { key: 'sfx_size', label: t('Font size, %'), hint: t('Effect font size, % of image height'), min: 1, max: 30, step: 0.5 },
  { key: 'sfx_tilt', label: t('Largest tilt, °'), hint: t('Effects tilt at random up to this many degrees'), min: 0, max: 45, step: 1 },
  { key: 'sfx_opacity', label: t('Opacity'), hint: t('How solid the effects are'), min: 0.1, max: 1, step: 0.05 },
  { key: 'sfx_glow', label: t('Glow'), hint: t('A glow round the letters of an effect: none to strong'), min: 0, max: 1, step: 0.05 },
]
const CUSTOM_MOOD: SliderSpec[] = [
  { key: 'jitter', label: t('Letters wobble'), hint: t('Letters move off the line'), min: 0, max: 1, step: 0.05 },
  { key: 'size_jitter', label: t('Letter sizes vary'), hint: t('Letters differ in size'), min: 0, max: 1, step: 0.05 },
  { key: 'rough', label: t('Ragged edges'), hint: t('Letter edges are torn'), min: 0, max: 1, step: 0.05 },
  { key: 'line_tilt', label: t('Lines tilt, °'), hint: t('Each line tilts a little, degrees'), min: 0, max: 15, step: 0.5 },
  { key: 'line_shift', label: t('Lines shift'), hint: t('Lines move sideways'), min: 0, max: 1, step: 0.05 },
  { key: 'line_spacing', label: t('Line spacing'), hint: t('Space between lines'), min: 0.7, max: 1.6, step: 0.02 },
]

const FILLS: { value: Region['fill']; label: string }[] = [
  { value: 'none', label: t('On the art') },
  { value: 'light', label: t('Light bubble') },
  { value: 'dark', label: t('Dark bubble') },
  { value: 'black', label: t('Black') },
  { value: 'gray', label: t('Grey message') },
  { value: 'blue', label: t('Blue message') },
  { value: 'soft', label: t('Soft patch') },
]
const FILL_LABELS = FILLS.map((entry) => entry.label)

/** What the area's text sits on, from a list: there are too many to lay out in a row. */
function FillSelect({ value, onChange }: { value: Region['fill']; onChange: (fill: Region['fill']) => void }) {
  const words = useWords('fill')
  const label = FILLS.find((entry) => entry.value === value)?.label ?? FILL_LABELS[0]
  const of = (name: string) => words?.[FILLS.find((entry) => entry.label === name)?.value ?? '']
  return (
    <Hinted hint={{ name: t('What the text sits on'), value: label, entry: of(label) }}>
      <Select
        ariaLabel={t('What the text sits on')}
        value={label}
        options={FILL_LABELS}
        onChange={(chosen) => onChange(FILLS.find((entry) => entry.label === chosen)?.value ?? value)}
        detail={(name) => <ListDetail entry={of(name)} />}
      />
    </Hinted>
  )
}

const kindLabel = (kind: RegionKind) => KINDS.find((entry) => entry.value === kind)?.label ?? kind
const KIND_LABELS = KINDS.map((entry) => entry.label)

/** What an area is for, from a list: there are too many to lay out in a row. */
function KindSelect({ value, onChange }: { value: RegionKind; onChange: (kind: RegionKind) => void }) {
  const words = useWords('area')
  const of = (name: string) => words?.[KINDS.find((entry) => entry.label === name)?.value ?? '']
  return (
    <Hinted hint={{ name: t('What the area is for'), value: kindLabel(value), entry: words?.[value] }}>
      <Select
        ariaLabel={t('What the area is for')}
        value={kindLabel(value)}
        options={KIND_LABELS}
        onChange={(label) => onChange(KINDS.find((entry) => entry.label === label)?.value ?? value)}
        detail={(name) => <ListDetail entry={of(name)} />}
      />
    </Hinted>
  )
}

/** How the kind looks, where it has looks to choose from. */
function LookRow({ kind, value, onChange }: { kind: RegionKind; value: RegionLook | undefined; onChange: (look: RegionLook) => void }) {
  const looks = LOOKS[kind]
  if (!looks) return null
  return <Segmented<RegionLook> compact value={value ?? looks[0].value} options={looks} onChange={onChange} />
}

/** The shape of a bubble template, from a list. */
function ShapeSelect({ value, onChange }: { value: BubbleShape; onChange: (shape: BubbleShape) => void }) {
  const label = (shape: string) => shape[0].toUpperCase() + shape.slice(1)
  return (
    <Select
      ariaLabel={t('Bubble shape')}
      value={label(value)}
      options={BUBBLE_SHAPES.map(label)}
      onChange={(next) => onChange((BUBBLE_SHAPES.find((shape) => label(shape) === next) ?? value) as BubbleShape)}
    />
  )
}

/** What to do with the tool in hand, in a line; shown while no area is picked. */
const TOOL_HINTS: Record<Tool, string> = {
  off: t('Pick a drawing tool on the left, or click an area to change it.'),
  bubble: t('Drag on the image where the bubble goes, or just click.'),
  brush: t('Paint where it goes: the words, a mark, or a cover. A field opens beside it for the text or the mark.'),
  eraser: t('Rub out what was painted.'),
  panels: t('The panels tool works on the page: pick the arrow or a drawing tool for areas.'),
  voice: t('Drag out a box for a speaker outside the panel; type what they say.'),
  card: t('Drag out a form; type its header, then one LABEL: value per line.'),
}

/** The areas drawn by hand. The picked one shows its settings (its text is typed on the image);
 * the others are a line each. What the tool in hand will draw next shows only while no area is
 * picked, so a bubble's shape and tail are never on the panel twice. */
function AreasPanel() {
  const tool = useStore((state) => state.tool)
  const brush = useStore((state) => state.brush)
  const pickedId = useStore((state) => state.region)
  const regions = useStore((state) => state.slots[state.source]?.regions)
  const stamp = useStore((state) => state.stamp)
  const paint = useStore((state) => state.paint)
  const { setBrush, pickRegion, changeRegion, removeRegion, undoShape, render, setStamp, setPaint, reshape } = useStore.getState()
  if (!regions) return null
  const picked = regions.some((region) => region.id === pickedId) ? pickedId : null
  return (
    <>
      {picked === null && tool === 'bubble' && (
        <>
          <ShapeSelect value={stamp.shape} onChange={(shape) => setStamp({ shape })} />
          <div className="grid grid-cols-2 gap-2">
            <Select label={t('Tail')} value={stamp.tail} options={BUBBLE_TAILS} onChange={(tail) => setStamp({ tail: tail as BubbleTail })} />
            <Select label={t('Bubble colour')} value={stamp.fill} options={['light', 'dark', 'black', 'gray', 'blue', 'soft']} onChange={(fill) => setStamp({ fill: fill as Exclude<Region['fill'], 'none'> })} />
          </div>
        </>
      )}
      {picked === null && tool === 'brush' && (
        <>
          <KindSelect value={paint.kind} onChange={(kind) => setPaint({ kind })} />
          <LookRow kind={paint.kind} value={paint.look} onChange={(look) => setPaint({ look })} />
        </>
      )}
      {picked === null && (tool === 'brush' || tool === 'eraser') && (
        <Slider
          label={tool === 'eraser' ? t('Eraser width, %') : t('Brush width, %')}
          hint={t('Width, % of the image\'s shorter side')}
          value={Math.round(brush * 100)}
          min={1}
          max={30}
          step={1}
          onChange={(value) => setBrush(value / 100)}
          onCommit={() => undefined}
        />
      )}
      {picked === null && <p className="text-[11px] leading-snug text-cl-muted">{TOOL_HINTS[tool]}</p>}
      {regions.map((region, index) =>
        region.id !== picked ? (
          <div key={region.id} className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => pickRegion(region.id)}
              className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded border border-cl-border px-2 text-left hover:border-cl-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-cl-accent"
            >
              <span className={`h-2.5 w-2.5 shrink-0 rounded-sm ${region.kind === 'keepout' ? 'bg-cl-danger' : 'bg-cl-hand'}`} aria-hidden="true" />
              <span className="shrink-0 text-xs font-medium text-cl-text">{t('Area')}{' '}{index + 1}</span>
              <span className="shrink-0 text-[11px] text-cl-muted">{kindLabel(region.kind).toLowerCase()}</span>
              <span className="min-w-0 flex-1 truncate text-[11px] text-cl-muted">
                {LOOKS[region.kind]
                  ? (LOOKS[region.kind]?.find((look) => look.value === (region.look ?? firstLook(region.kind)))?.label ?? '—')
                  : !textless(region) && region.text.trim()
                    ? region.text.trim().replace(/\s+/g, ' ')
                    : '—'}
              </span>
            </button>
            <IconButton label={t('Delete area {0}', index + 1)} onClick={() => removeRegion(region.id)}>
              <Icon>
                <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 8.5h5.6l.7-8.5" />
              </Icon>
            </IconButton>
          </div>
        ) : (
          <div key={region.id} className="flex flex-col gap-1.5 rounded border border-cl-accent p-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-cl-text">{t('Area')}{' '}{index + 1}</span>
              <span className="flex items-center">
                <Button variant="quiet" onClick={() => undoShape(region.id)} title={t('Take back the last thing drawn in this area')}>
                  {t('Undo stroke')}</Button>
                <Button variant="quiet" onClick={() => removeRegion(region.id)}>
                  {t('Delete')}</Button>
                <Button
                  variant="quiet"
                  onClick={() => {
                    void render()
                    pickRegion(null)
                  }}
                >
                  {t('Done')}</Button>
              </span>
            </div>
            <KindSelect
              value={region.kind}
              onChange={(kind) => changeRegion(region.id, { kind, look: firstLook(kind), ...(inked(kind) ? {} : { color: undefined }) })}
            />
            <LookRow kind={region.kind} value={region.look} onChange={(look) => changeRegion(region.id, { look })} />
            {painted(region.kind) && STRENGTH[region.kind] && (region.kind !== 'censor' || region.look === 'mosaic' || region.look === 'blur') && (
              <Slider
                label={STRENGTH[region.kind]?.label ?? t('Strength, %')}
                hint={STRENGTH[region.kind]?.hint ?? ''}
                value={Math.round((region.scale ?? 1) * 100)}
                min={30}
                max={400}
                step={10}
                onChange={(value) => changeRegion(region.id, { scale: value / 100 }, false)}
                onCommit={() => void render()}
              />
            )}
            {inked(region.kind) && (
              <ColorField
                label={region.kind === 'mark' ? t('Mark colour') : t('Colour')}
                hint={region.kind === 'mark' ? t('auto: white with a dark outline') : t('auto: black')}
                value={region.color ?? 'auto'}
                onDraft={(next) => changeRegion(region.id, { color: next === 'auto' ? undefined : next }, false)}
                onCommit={(next) => changeRegion(region.id, { color: next === 'auto' ? undefined : next })}
              />
            )}
            {(region.kind === 'tone' || (region.kind === 'lines' && region.look === 'speed') || (region.kind === 'censor' && region.look === 'ghost')) && (
              <Slider
                label={t('Angle, °')}
                hint={region.kind === 'censor' ? t('Which way the copies trail: 0 to the right, 90 down') : t('Which way the pattern runs')}
                value={region.rotation ?? 0}
                min={-90}
                max={90}
                step={5}
                onChange={(value) => changeRegion(region.id, { rotation: value }, false)}
                onCommit={() => void render()}
              />
            )}
            {region.template && (
              <>
                <ShapeSelect value={region.template.shape} onChange={(shape) => reshape(region.id, { shape })} />
                <Select label={t('Tail')} value={region.template.tail} options={BUBBLE_TAILS} onChange={(tail) => reshape(region.id, { tail: tail as BubbleTail })} />
              </>
            )}
            {region.kind === 'text' && <FillSelect value={region.fill} onChange={(fill) => changeRegion(region.id, { fill })} />}
            {(region.kind === 'text' || region.kind === 'sfx') && region.shapes.some((shape) => shape.type === 'stroke') && (
              <Toggle checked={region.follow === true} onChange={(follow) => changeRegion(region.id, { follow })} label={t('Write along the brush stroke')} />
            )}
            {(region.kind === 'text' || region.kind === 'sfx') && region.follow === true && (
              <Toggle checked={region.flip === true} onChange={(flip) => changeRegion(region.id, { flip })} label={t('Turn the text round')} />
            )}
            {(region.kind === 'text' || region.kind === 'sfx' || region.kind === 'mark') && (
              <>
                <Slider
                  label={t('Size, %')}
                  hint={t('Text size, % of what the area gives')}
                  value={Math.round((region.scale ?? 1) * 100)}
                  min={30}
                  max={300}
                  step={5}
                  onChange={(value) => changeRegion(region.id, { scale: value / 100 }, false)}
                  onCommit={() => void render()}
                />
                {region.follow !== true && (
                  <Slider
                    label={region.rotation === undefined && region.kind === 'sfx' ? t('Tilt, ° (random now)') : t('Tilt, °')}
                    hint={t('Tilt of the text, degrees')}
                    value={region.rotation ?? 0}
                    min={-90}
                    max={90}
                    step={1}
                    onChange={(value) => changeRegion(region.id, { rotation: value }, false)}
                    onCommit={() => void render()}
                  />
                )}
                {region.follow !== true && region.rotation !== undefined && (
                  <Button variant="quiet" onClick={() => changeRegion(region.id, { rotation: undefined })}>
                    {region.kind === 'sfx' ? t('Back to a random tilt') : t('Back to no tilt of its own')}
                  </Button>
                )}
              </>
            )}
          </div>
        ),
      )}
    </>
  )
}

/** A small heading inside a section. */
function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="mt-1 text-[11px] uppercase tracking-wide text-cl-muted">{title}</div>
      {children}
    </div>
  )
}

function Sliders({ specs }: { specs: SliderSpec[] }) {
  const settings = useStore((state) => state.settings)
  const setSetting = useStore((state) => state.setSetting)
  const render = useStore((state) => state.render)
  return (
    <>
      {specs.map((spec) => (
        <Slider
          key={spec.key}
          label={spec.label}
          hint={spec.hint}
          value={Number(settings[spec.key] ?? 0)}
          min={spec.min}
          max={spec.max}
          step={spec.step}
          onChange={(value) => setSetting(spec.key, value, false)}
          onCommit={() => void render()}
        />
      ))}
    </>
  )
}

function Check({ name, label }: { name: string; label: string }) {
  const value = useStore((state) => Boolean(state.settings[name]))
  const setSetting = useStore((state) => state.setSetting)
  return <Toggle checked={value} onChange={(next) => setSetting(name, next)} label={label} />
}

const GRADIENT_HINT = t('The colour the letters fade to, top to bottom (bubbles and caption share it). auto: one colour, no gradient')

function Color({ name, label, hint }: { name: string; label: string; hint?: string }) {
  const value = useStore((state) => String(state.settings[name] ?? 'auto'))
  const setSetting = useStore((state) => state.setSetting)
  return (
    <ColorField
      label={label}
      hint={hint ?? t('{0}: left to the script, or a colour of your own', label)}
      value={value}
      onDraft={(next) => setSetting(name, next, false)}
      onCommit={(next) => setSetting(name, next, true)}
    />
  )
}

/** The sliders behind the mood "custom". There is one set of them: every text set to custom follows it. */
function CustomMood() {
  return (
    <Group title={t('Custom mood (shared by all text)')}>
      <Sliders specs={CUSTOM_MOOD} />
    </Group>
  )
}

/** What a folded section says of its text: the first line that has something in it, cut short. */
function firstLine(text: string) {
  const line = text.split('\n').find((entry) => entry.trim()) ?? ''
  const short = line.trim()
  if (!short) return t('empty')
  return short.length > 24 ? `${short.slice(0, 23)}…` : short
}

export function SidePanel() {
  const options = useStore((state) => state.options)
  const settings = useStore((state) => state.settings)
  const fields = {
    text: useStore((state) => state.text),
    caption: useStore((state) => state.caption),
    sfx: useStore((state) => state.sfx),
  }
  const auto = useStore((state) => state.auto)
  const embedded = useStore((state) => state.embedded)
  const comfy = useStore((state) => state.comfy)
  const open = useStore((state) => state.open)
  const areaCount = useStore((state) => state.slots[state.source]?.regions.length ?? 0)
  const slot = useStore((state) => state.slots[state.source])
  const onPage = useStore((state) => state.source === 'page')
  const { setField, setSetting, setAuto, setOpen, moveEffects, resetLook, render } = useStore.getState()

  const areas = useRef<Record<FieldName, HTMLTextAreaElement | null>>({ text: null, caption: null, sfx: null })
  const [more, setMore] = useState<Record<FieldName, boolean>>({ text: false, caption: false, sfx: false })
  const [keepFonts, setKeepFonts] = useState(true)
  // The fonts and the shapes of the marks, for the lists and the buttons to draw with.
  const fontOf = useAssetStyles(options)
  const moods = useWords('mood')

  if (!options) return null
  const list =(key: string, label: string, choices: string[], fonts = false) => {
    const value = String(settings[key] ?? '')
    // A mood is described; the other lists say what they are in their own words.
    const words = key.endsWith('_mood') ? moods : undefined
    const select = (
      <Select
        key={key}
        label={label}
        value={value}
        options={choices}
        onChange={(chosen) => setSetting(key, chosen)}
        fontOf={fonts ? fontOf : undefined}
        detail={words ? (name) => <ListDetail entry={words[name]} /> : undefined}
      />
    )
    return words ? (
      <Hinted key={key} hint={{ name: label, value, entry: words[value] }}>
        {select}
      </Hinted>
    ) : (
      select
    )
  }

  /** The bar over a text field: bigger words, marks, and emptying the field. */
  const bar = (name: FieldName, label: string) => (
    <MarksBar
      label={label}
      target={() => areas.current[name]}
      value={fields[name]}
      onChange={(next) => setField(name, next)}
      onClear={() => {
        setField(name, '')
        void render()
      }}
    />
  )
  const field = (name: FieldName, label: string, hint: string, rows: number) => (
    <div>
      {bar(name, label)}
      <textarea
        ref={(element) => {
          areas.current[name] = element
        }}
        value={fields[name]}
        rows={rows}
        placeholder={hint}
        spellCheck={false}
        onChange={(event) => setField(name, event.target.value)}
        onBlur={() => void render()}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void render()
        }}
        className="block w-full resize-y rounded-b border border-cl-border bg-cl-raised px-2 py-1.5 text-sm placeholder:text-cl-muted"
      />
    </div>
  )
  /** The button that shows the rest of a kind's settings, and those settings. */
  const rest = (name: FieldName, children: ReactNode) => (
    <>
      <div>
        <Button variant="quiet" onClick={() => setMore({ ...more, [name]: !more[name] })}>
          {more[name] ? t('Less') : t('More…')}
        </Button>
      </div>
      {more[name] && children}
    </>
  )
  const drawn = settings.caption_bubble !== 'none'
  const fold = (id: SectionId) => (value: boolean) => setOpen(id, value)

  return (
    <HintScope>
    <aside className="relative flex w-80 shrink-0 flex-col border-l border-cl-border bg-cl-surface">
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      {onPage && <PageSection />}
      <Section
        id="cl-bubbles"
        title={t('Bubbles')}
        summary={`${firstLine(fields.text)} · ${String(settings.font ?? '')}`}
        open={open.bubbles}
        onToggle={fold('bubbles')}
      >
        <div>
          {bar('text', t('Bubbles'))}
          <BubblesField
            value={fields.text}
            fates={lineFates(fields.text, slot?.applied || null, slot?.items ?? [], slot?.bubbles.length ?? 0, Boolean(settings.spill))}
            onChange={(value) => setField('text', value)}
            onBlurCommit={() => void render()}
            onCtrlEnter={() => void render()}
            placeholder={t('One line per bubble. An empty line leaves a bubble empty.')}
            rows={3}
            flatTop
            textareaRef={(element) => {
              areas.current.text = element
            }}
          />
          <p className="mt-1 text-[11px] leading-snug text-cl-muted">
            <code>|</code> {' '}{t('starts a new line inside a bubble.')}{' '}<code>[6]</code> {' '}{t('at the start of a line sets the largest font for that bubble, % of image height.')}</p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {list('font', t('Font'), options.fonts, true)}
          {list('bubble_colors', t('Colours'), options.palettes)}
          {list('bubble_mood', t('Mood'), options.moods)}
        </div>
        {settings.bubble_mood === 'custom' && <CustomMood />}
        {rest(
          'text',
          <>
            <Check name="erase" label={t('Erase the letters the model drew')} />
            <Check name="spill" label={t('Text too long for a bubble goes to the caption')} />
            <Sliders specs={BUBBLES} />
            {/* The outline's color goes with any Colors preset, so it does not wait for "custom". */}
            {Number(settings.bubble_stroke_width) > 0 && (
              <Color name="bubble_stroke_color" label={t('Outline colour')} hint={t('auto: black on a light bubble, white on a dark one')} />
            )}
            {Number(settings.bubble_glow) > 0 && (
              <Color name="bubble_glow_color" label={t('Glow colour')} hint={t('auto: white, or the bubble\'s own colour for grey and blue')} />
            )}
            {settings.bubble_colors === 'custom' && (
              <>
                <Color name="text_color" label={t('Text colour (shared with Caption)')} />
                <Color name="text_color2" label={t('Gradient to')} hint={GRADIENT_HINT} />
              </>
            )}
          </>,
        )}
      </Section>

      <Section
        id="cl-caption"
        title={t('Caption')}
        summary={`${firstLine(fields.caption)} · ${shown(String(settings.placement ?? ''))}`}
        open={open.caption}
        onToggle={fold('caption')}
      >
        {field('caption', t('Caption'), t('Text on the art, outside the bubbles.'), 2)}
        <div className="grid grid-cols-2 gap-2">
          {list('caption_font', t('Font'), [options.sameFont, ...options.fonts], true)}
          {list('caption_colors', t('Colours'), options.palettes)}
          {list('caption_mood', t('Mood'), options.moods)}
          {list('caption_extras', t('Marks around'), options.extras)}
          {list('placement', t('Position'), options.placements)}
          {list('caption_bubble', t('Put in a bubble'), options.shapes)}
          {drawn && list('caption_bubble_theme', t('Bubble colour'), options.themes)}
          {drawn && list('caption_tail', t('Tail'), options.tails)}
        </div>
        {settings.caption_mood === 'custom' && <CustomMood />}
        {rest(
          'caption',
          <>
            {drawn && (
              <p className="text-[11px] leading-snug text-cl-muted">{t('In a bubble, the caption uses the bubble text outline (Bubbles › More).')}</p>
            )}
            <Sliders specs={CAPTION} />
            {drawn && settings.caption_tail === 'custom' && <Sliders specs={[TAIL_ANGLE]} />}
            {drawn && (
              <>
                <Sliders specs={[BUBBLE_GLOW]} />
                <Color name="caption_bubble_color" label={t('Bubble fill')} hint={t('auto: the bubble colour above')} />
                <Color name="caption_bubble_color2" label={t('Fill gradient to')} hint={t('The colour the bubble\'s fill fades to. auto: one colour')} />
              </>
            )}
            {settings.caption_colors === 'custom' && (
              <>
                <Color name="text_color" label={t('Text colour (shared with Bubbles)')} />
                <Color name="text_color2" label={t('Gradient to')} hint={GRADIENT_HINT} />
                <Color name="stroke_color" label={t('Outline colour')} />
              </>
            )}
          </>,
        )}
      </Section>

      <Section
        id="cl-sfx"
        title={t('Sound effects')}
        summary={`${firstLine(fields.sfx)} · ${String(settings.sfx_font ?? '')}`}
        open={open.sfx}
        onToggle={fold('sfx')}
        actions={
          <Button variant="quiet" onClick={moveEffects} title={t('Put the effects somewhere else')}>
            {t('Shuffle')}</Button>
        }
      >
        {field('sfx', t('Sound effects'), t('One per line: SLAP, THUD x3.'), 2)}
        <div className="grid grid-cols-2 gap-2">
          {list('sfx_font', t('Font'), options.fonts, true)}
          {list('sfx_colors', t('Colours'), options.palettes)}
          {list('sfx_mood', t('Mood'), options.moods)}
          {list('sfx_extras', t('Marks around'), options.extras)}
        </div>
        {settings.sfx_mood === 'custom' && <CustomMood />}
        {rest(
          'sfx',
          <>
            <Sliders specs={EFFECTS} />
            <Color name="sfx_glow_color" label={t('Glow colour')} hint={t('auto: the letters\' own colour')} />
            {settings.sfx_colors === 'custom' && (
              <>
                <Color name="sfx_color" label={t('Colour')} />
                <Color name="sfx_color2" label={t('Gradient to')} hint={GRADIENT_HINT} />
              </>
            )}
          </>,
        )}
      </Section>

      <Section
        id="cl-areas"
        title={t('Areas drawn by hand')}
        summary={areaCount ? t('{0} {0|area|areas}', areaCount) : t('none')}
        open={open.areas}
        onToggle={fold('areas')}
      >
        <AreasPanel />
      </Section>

      <Section
        id="cl-all"
        title={t('All text')}
        summary={settings.uppercase ? t('capitals on · opacity {0}', String(settings.opacity ?? '')) : t('capitals off · opacity {0}', String(settings.opacity ?? ''))}
        open={open.all}
        onToggle={fold('all')}
      >
        <Check name="uppercase" label={t('Capital letters')} />
        <Sliders specs={ALL_TEXT} />
        <Color name="extras_color" label={t('Marks colour')} hint={t('The colour of the marks around a caption or an effect. auto: the text\'s own')} />
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_48px] items-center gap-2">
          <span className="truncate text-xs text-cl-text" title={t('One number picks the wobble pattern, the marks around and the drawn caption bubble')}>
            {t('Pattern')}</span>
          <Button onClick={() => setSetting('seed', (Number(settings.seed) || 0) + 1)}>
            <Icon>
              <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
              <circle cx="5.5" cy="5.5" r="0.6" />
              <circle cx="8" cy="8" r="0.6" />
              <circle cx="10.5" cy="10.5" r="0.6" />
            </Icon>
            {t('Try another')}</Button>
          <span className="text-right text-[11px] text-cl-muted">#{Number(settings.seed) || 0}</span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <Button onClick={() => resetLook(keepFonts)}>{t('Reset the look')}</Button>
          <Toggle checked={keepFonts} onChange={setKeepFonts} label={t('Keep the fonts')} />
        </div>
      </Section>

      {embedded && !comfy && (
        <Section id="cl-auto" title={t('Automatic mode')} summary={auto ? t('on') : t('off')} open={open.auto} onToggle={fold('auto')}>
          <div>
            <Toggle id="cl-auto-toggle" checked={auto} onChange={setAuto} label={t('Letter every new image while it is generated')} />
            <p className="mt-1 text-[11px] leading-snug text-cl-muted">
              {t('Uses the three texts above and this look for each image a generation makes.')}</p>
          </div>
        </Section>
      )}
    </div>
    <HintStrip className="mx-3 mb-2" />
    </aside>
    </HintScope>
  )
}
