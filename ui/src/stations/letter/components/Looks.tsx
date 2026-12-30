import { useState, type ReactNode } from 'react'
import { useAssetStyles } from '../assetStyles'
import { useStore } from '../store'
import type { Options } from '../types'
import { word } from '../words'
import { Hinted, ListDetail } from '@/components/Hint'
import { useStore as useAppStore } from '@/store'
import { t } from '@/lib/i18n'
import { useWords } from './choices'
import { Button, ColorField, Icon, Select, Slider, Toggle, type Unit } from './controls'

/** The look of all bubbles, of the caption, of all effects and of all text: the settings the
 * tool keeps, as everywhere they are shown. */

interface SliderSpec {
  key: string
  label: string
  hint: string
  min: number
  max: number
  step: number
  unit?: Unit
  /** Kept as a share (0.08), shown as percent (8%): the ends and the step are in percent. */
  share?: boolean
}

const percent = { unit: 'percent' as const, share: true, step: 5 }

const ALL_TEXT: SliderSpec[] = [
  { key: 'soften', label: t('Soften edges'), hint: t('Blur the letter edges, in pixels'), min: 0, max: 3, step: 0.1, unit: 'pixels' },
  { key: 'grain', label: t('Uneven ink'), hint: t('Ink that is thinner in places, like a worn stamp'), min: 0, max: 100, ...percent },
  { key: 'arc', label: t('Bend into an arc'), hint: t('Curve the lines up or down'), min: -100, max: 100, ...percent },
  { key: 'rotation', label: t('Tilt'), hint: t('Tilt all text, degrees'), min: -45, max: 45, step: 0.5, unit: 'degrees' },
  { key: 'opacity', label: t('Opacity'), hint: t('How solid all text is'), min: 10, max: 100, ...percent },
  { key: 'gradient_angle', label: t('Gradient angle'), hint: t('Which way every gradient runs: 0 top to bottom, 90 left to right'), min: -180, max: 180, step: 5, unit: 'degrees' },
  { key: 'drip', label: t('Drips'), hint: t('Drips run down from the letters, from none to many long drips'), min: 0, max: 100, ...percent },
]
const BUBBLES: SliderSpec[] = [
  { key: 'bubble_size', label: t('Largest font'), hint: t('Maximum font size in a bubble, % of image height'), min: 1, max: 30, step: 0.5, unit: 'height' },
  { key: 'bubble_min_size', label: t('Smallest font'), hint: t('Smallest font still readable, % of image height; longer text goes elsewhere'), min: 0.5, max: 10, step: 0.1, unit: 'height' },
  { key: 'margin', label: t('Gap to the edge'), hint: t('Space between the text and the bubble\'s edge'), min: 0, max: 30, ...percent, step: 1 },
  { key: 'white_threshold', label: t('Darkest bubble fill'), hint: t('The darkest fill still taken for a bubble (0-255)'), min: 40, max: 255, step: 1 },
  { key: 'bubble_stroke_width', label: t('Text outline'), hint: t('Outline around the letters on a bubble, % of the font size. 0 for none. Also used in your own bubbles and in a caption put in a bubble.'), min: 0, max: 30, ...percent, step: 1 },
  { key: 'bubble_glow', label: t('Glow of drawn bubbles'), hint: t('A glow round the bubbles you draw yourself (areas with a bubble fill): none to strong'), min: 0, max: 100, ...percent },
]
const CAPTION: SliderSpec[] = [
  { key: 'free_size', label: t('Font size'), hint: t('Caption font size, % of image height'), min: 1, max: 30, step: 0.5, unit: 'height' },
  { key: 'stroke_width', label: t('Outline width'), hint: t('Caption outline width'), min: 0, max: 50, ...percent, step: 1 },
  { key: 'shadow', label: t('Shadow'), hint: t('Caption shadow strength'), min: 0, max: 100, ...percent },
]
const CAPTION_BUBBLE: SliderSpec[] = [
  { key: 'caption_bubble_glow', label: t('Bubble glow'), hint: t('A glow of the outline\'s colour round the caption\'s bubble: none to strong'), min: 0, max: 100, ...percent },
]
const TAIL_ANGLE: SliderSpec[] = [
  { key: 'caption_tail_angle', label: t('Tail direction'), hint: t('Where the tail points, degrees: 0 right, 90 down, 180 left, 270 up'), min: 0, max: 360, step: 5, unit: 'degrees' },
]
const EFFECTS: SliderSpec[] = [
  { key: 'sfx_size', label: t('Font size'), hint: t('Effect font size, % of image height'), min: 1, max: 30, step: 0.5, unit: 'height' },
  { key: 'sfx_tilt', label: t('Largest tilt'), hint: t('Effects tilt at random up to this many degrees'), min: 0, max: 45, step: 1, unit: 'degrees' },
  { key: 'sfx_opacity', label: t('Opacity'), hint: t('How solid the effects are'), min: 10, max: 100, ...percent },
  { key: 'sfx_glow', label: t('Glow'), hint: t('A glow round the letters of an effect: none to strong'), min: 0, max: 100, ...percent },
]
const CUSTOM_MOOD: SliderSpec[] = [
  { key: 'jitter', label: t('Letters wobble'), hint: t('Letters move off the line'), min: 0, max: 100, ...percent },
  { key: 'size_jitter', label: t('Letter sizes vary'), hint: t('Letters differ in size'), min: 0, max: 100, ...percent },
  { key: 'rough', label: t('Ragged edges'), hint: t('Letter edges are torn'), min: 0, max: 100, ...percent },
  { key: 'line_tilt', label: t('Lines tilt'), hint: t('Each line tilts slightly, in degrees'), min: 0, max: 15, step: 0.5, unit: 'degrees' },
  { key: 'line_shift', label: t('Lines shift'), hint: t('Lines move sideways'), min: 0, max: 100, ...percent },
  { key: 'line_spacing', label: t('Line spacing'), hint: t('Space between lines'), min: 70, max: 160, ...percent, step: 2 },
]

/** A share as percent, without the tail a binary fraction leaves. */
const shown = (value: number) => Number((value * 100).toFixed(2))

function Sliders({ specs }: { specs: SliderSpec[] }) {
  const settings = useStore((state) => state.settings)
  const defaults = useStore((state) => state.options?.defaults)
  const { setSetting, render } = useStore.getState()
  return (
    <>
      {specs.map(({ key, share, ...spec }) => {
        const of = (value: unknown) => (share ? shown(Number(value ?? 0)) : Number(value ?? 0))
        return (
          <Slider
            key={key}
            {...spec}
            value={of(settings[key])}
            usual={defaults && key in defaults ? of(defaults[key]) : undefined}
            onChange={(value) => setSetting(key, share ? Number((value / 100).toFixed(4)) : value, false)}
            onCommit={() => void render()}
          />
        )
      })}
    </>
  )
}

function Check({ name, label }: { name: string; label: string }) {
  const value = useStore((state) => Boolean(state.settings[name]))
  return <Toggle checked={value} onChange={(next) => useStore.getState().setSetting(name, next)} label={label} />
}

const GRADIENT_HINT = t('The colour the letters fade to, top to bottom (bubbles and caption share it). Auto: one colour, no gradient')

function Color({ name, label, hint }: { name: string; label: string; hint?: string }) {
  const value = useStore((state) => String(state.settings[name] ?? 'auto'))
  const { setSetting } = useStore.getState()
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
    <div className="flex flex-col gap-2">
      <div className="mt-1 text-sm font-semibold text-cl-text">{t('Custom mood (shared by all text)')}</div>
      <Sliders specs={CUSTOM_MOOD} />
    </div>
  )
}

/** One of the tool's lists as a field. */
function List({ name, label, choices, fonts }: { name: string; label: string; choices: (options: Options) => string[]; fonts?: boolean }) {
  const options = useStore((state) => state.options)
  const value = useStore((state) => String(state.settings[name] ?? ''))
  const fontOf = useAssetStyles(options)
  const moods = useWords('mood')
  if (!options) return null
  // A mood is described; the other lists say what they are in their own words.
  const words = name.endsWith('_mood') ? moods : undefined
  const select = (
    <Select
      label={label}
      value={value}
      options={choices(options)}
      onChange={(chosen) => useStore.getState().setSetting(name, chosen)}
      fontOf={fonts ? fontOf : undefined}
      nameOf={fonts ? (font) => (font === options.sameFont ? t('Same as bubbles') : font) : word}
      detail={words ? (option) => <ListDetail entry={words[option]} /> : undefined}
    />
  )
  if (name === 'font')
    return (
      <div className="flex flex-col gap-1">
        {select}
        <button type="button" className="w-fit self-end rounded text-2xs text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring" onClick={() => useAppStore.getState().showSettings('fonts')}>
          {t('More fonts…')}</button>
      </div>
    )
  return words ? <Hinted hint={{ name: label, value: word(value), entry: words[value] }}>{select}</Hinted> : select
}

/** The button that shows the rest of the settings, and those settings. */
function Rest({ children }: { children: ReactNode }) {
  const [more, setMore] = useState(false)
  return (
    <>
      <div>
        <Button variant="quiet" onClick={() => setMore(!more)}>
          {more ? t('Show less') : t('More…')}
        </Button>
      </div>
      {more && children}
    </>
  )
}

const GRID = 'grid grid-cols-2 gap-2'

export function BubblesLook() {
  const settings = useStore((state) => state.settings)
  return (
    <>
      <div className={GRID}>
        <List name="font" label={t('Font')} choices={(options) => options.fonts} fonts />
        <List name="bubble_colors" label={t('Colours')} choices={(options) => options.palettes} />
        <List name="bubble_mood" label={t('Mood')} choices={(options) => options.moods} />
      </div>
      {settings.bubble_mood === 'custom' && <CustomMood />}
      <Rest>
        <Check name="erase" label={t('Erase the letters the model drew')} />
        <Check name="spill" label={t('Text too long for a bubble goes to the caption')} />
        <Sliders specs={BUBBLES} />
        {/* The outline's color goes with any Colors preset, so it does not wait for "custom". */}
        {Number(settings.bubble_stroke_width) > 0 && <Color name="bubble_stroke_color" label={t('Outline colour')} hint={t('Auto: black on a light bubble, white on a dark one')} />}
        {Number(settings.bubble_glow) > 0 && <Color name="bubble_glow_color" label={t('Glow colour')} hint={t('Auto: white, or the bubble\'s own colour for grey and blue')} />}
        {settings.bubble_colors === 'custom' && (
          <>
            <Color name="text_color" label={t('Text colour (shared with Caption)')} />
            <Color name="text_color2" label={t('Gradient to')} hint={GRADIENT_HINT} />
          </>
        )}
      </Rest>
    </>
  )
}

export function CaptionLook() {
  const settings = useStore((state) => state.settings)
  const drawn = settings.caption_bubble !== 'none'
  return (
    <>
      <div className={GRID}>
        <List name="caption_font" label={t('Font')} choices={(options) => [options.sameFont, ...options.fonts]} fonts />
        <List name="caption_colors" label={t('Colours')} choices={(options) => options.palettes} />
        <List name="caption_mood" label={t('Mood')} choices={(options) => options.moods} />
        <List name="caption_extras" label={t('Marks around')} choices={(options) => options.extras} />
        <List name="placement" label={t('Position')} choices={(options) => options.placements} />
        <List name="caption_bubble" label={t('Put in a bubble')} choices={(options) => options.shapes} />
        {drawn && <List name="caption_bubble_theme" label={t('Bubble colour')} choices={(options) => options.themes} />}
        {drawn && <List name="caption_tail" label={t('Tail')} choices={(options) => options.tails} />}
      </div>
      {settings.caption_mood === 'custom' && <CustomMood />}
      <Rest>
        {drawn && <p className="text-2xs leading-snug text-cl-muted">{t('In a bubble, the caption uses the bubble text outline (Bubbles › More).')}</p>}
        <Sliders specs={CAPTION} />
        {drawn && settings.caption_tail === 'custom' && <Sliders specs={TAIL_ANGLE} />}
        {drawn && (
          <>
            <Sliders specs={CAPTION_BUBBLE} />
            <Color name="caption_bubble_color" label={t('Bubble fill')} hint={t('Auto: the bubble colour above')} />
            <Color name="caption_bubble_color2" label={t('Fill gradient to')} hint={t('The colour the bubble\'s fill fades to. Auto: one colour')} />
          </>
        )}
        {settings.caption_colors === 'custom' && (
          <>
            <Color name="text_color" label={t('Text colour (shared with Bubbles)')} />
            <Color name="text_color2" label={t('Gradient to')} hint={GRADIENT_HINT} />
            <Color name="stroke_color" label={t('Outline colour')} />
          </>
        )}
      </Rest>
    </>
  )
}

export function EffectsLook() {
  const settings = useStore((state) => state.settings)
  return (
    <>
      <div className={GRID}>
        <List name="sfx_font" label={t('Font')} choices={(options) => options.fonts} fonts />
        <List name="sfx_colors" label={t('Colours')} choices={(options) => options.palettes} />
        <List name="sfx_mood" label={t('Mood')} choices={(options) => options.moods} />
        <List name="sfx_extras" label={t('Marks around')} choices={(options) => options.extras} />
      </div>
      {settings.sfx_mood === 'custom' && <CustomMood />}
      <Rest>
        <Sliders specs={EFFECTS} />
        <Color name="sfx_glow_color" label={t('Glow colour')} hint={t('Auto: the letters\' own colour')} />
        {settings.sfx_colors === 'custom' && (
          <>
            <Color name="sfx_color" label={t('Colour')} />
            <Color name="sfx_color2" label={t('Gradient to')} hint={GRADIENT_HINT} />
          </>
        )}
      </Rest>
    </>
  )
}

export function AllTextLook() {
  const seed = useStore((state) => Number(state.settings.seed) || 0)
  const { setSetting, resetLook } = useStore.getState()
  const [keepFonts, setKeepFonts] = useState(true)
  return (
    <>
      <Check name="uppercase" label={t('Capital letters')} />
      <Sliders specs={ALL_TEXT} />
      <Color name="extras_color" label={t('Marks colour')} hint={t('The colour of the marks around a caption or an effect. Auto: the text\'s own')} />
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2">
        <span className="truncate text-xs text-cl-text" title={t('One number picks the wobble pattern, the marks around and the drawn caption bubble')}>
          {t('Pattern')}
        </span>
        <Button onClick={() => setSetting('seed', seed + 1)}>
          <Icon>
            <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
            <circle cx="5.5" cy="5.5" r="0.6" />
            <circle cx="8" cy="8" r="0.6" />
            <circle cx="10.5" cy="10.5" r="0.6" />
          </Icon>
          {t('Try another')}
        </Button>
        <span className="text-right text-2xs text-cl-muted">#{seed}</span>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button onClick={() => resetLook(keepFonts)}>{t('Reset the look')}</Button>
        <Toggle checked={keepFonts} onChange={setKeepFonts} label={t('Keep the fonts')} />
      </div>
    </>
  )
}
