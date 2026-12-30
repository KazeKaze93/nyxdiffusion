import { useEffect, useState } from 'react'
import {
  Brush,
  Combine,
  Eraser,
  Grid3x3,
  LoaderCircle,
  PenTool,
  RotateCcw,
  Save,
  ScanSearch,
  Sparkles,
  Split,
  Trash2,
  X,
} from 'lucide-react'

import { ToolPanel } from '@/components/ToolPanel'
import { useStore } from '@/stations/text/store'
import type { Effect, Search } from '@/stations/text/types'
import { Button } from '@/components/ui/button'
import { KitOffer } from '@/components/KitInstall'
import { DISABLED } from '@/components/Shell'
import { Field, Input, Section, Select, SliderField, SwitchField, Textarea, Tooltip, TEXTAREA } from '@/components/ui/controls'
import { fontFamilyOf } from '@/stations/text/fonts'
import { cn } from '@/lib/utils'
import { WordsField } from '@/components/WordsField'
import { keepVariants, VariantsField } from '@/components/Variants'
import { HintScope, HintNote, Hinted, ListDetail } from '@/components/Hint'
import { useStore as usePage } from '@/store'
import { t } from '@/lib/i18n'

const fixed = (digits: number) => (value: number) => value.toFixed(digits)
const percent = (value: number) => `${Math.round(value * 100)}%`

const OFF = t('Off')

const EFFECTS: { value: Effect; label: string }[] = [
  { value: 'none', label: t('Paint') },
  { value: 'embroidery', label: t('Embroidery') },
  { value: 'stencil', label: t('Worn stencil') },
  { value: 'neon', label: t('Neon') },
  { value: 'engraving', label: t('Engraving') },
]

/** A color swatch with its hex code, as the Letters section shows it. */
function ColorField({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  disabled?: boolean
}) {
  return (
    <Field label={label}>
      <label
        className={cn(
          'flex h-8 w-24 cursor-pointer items-center gap-2 rounded-md border border-input px-2',
          disabled && 'pointer-events-none opacity-50',
        )}
      >
        <input
          type="color"
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          className="size-5 cursor-pointer appearance-none border-0 bg-transparent p-0 [&::-webkit-color-swatch]:rounded [&::-webkit-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0"
        />
        <span className="font-mono text-xs uppercase">{value}</span>
      </label>
    </Field>
  )
}

function Lines() {
  const items = useStore((state) => state.items)
  const active = useStore((state) => state.active)
  const setActive = useStore((state) => state.setActive)
  const setText = useStore((state) => state.setText)
  const setErase = useStore((state) => state.setErase)
  const removeItem = useStore((state) => state.removeItem)
  const clearItems = useStore((state) => state.clearItems)
  const resetShape = useStore((state) => state.resetShape)
  const clearStrokes = useStore((state) => state.clearStrokes)
  const joinItems = useStore((state) => state.joinItems)
  const splitItem = useStore((state) => state.splitItem)
  const clearPath = useStore((state) => state.clearPath)
  const clearWarp = useStore((state) => state.clearWarp)
  const look = useStore((state) => state.look)

  return (
    <Section
      title={t('Text')}
      aside={
        items.length > 0 && (
          <div className="flex items-center gap-1">
            {items.length > 1 && (
              <Tooltip content={t('Take all the selected lines as one block, as in a speech bubble or a sign: one text with line breaks')}>
                <Button variant="ghost" size="sm" onClick={() => void joinItems()} className="h-6 px-2 text-muted-foreground">
                  <Combine className="size-3.5" /> {' '}{t('Join')}</Button>
              </Tooltip>
            )}
            <Button variant="ghost" size="sm" onClick={clearItems} className="h-6 px-2 text-muted-foreground">
              {t('Clear')}</Button>
          </div>
        )
      }
    >
      {items.length === 0 ? (
        <p className="rounded-md border border-dashed px-3 py-4 text-center text-xs leading-relaxed text-muted-foreground">
          {t('Click the text to replace on the image. Each line you pick gets a number here and a field for its new text.')}</p>
      ) : (
        <ol className="space-y-2">
          {items.map((item, index) => {
            const isActive = item.key === active
            const lines = Math.min(6, Math.max(1, item.text.split('\n').length))
            return (
              <li
                key={item.key}
                onPointerDown={() => setActive(item.key)}
                className={cn(
                  'rounded-md border border-transparent p-1.5 transition-colors',
                  isActive && 'border-chosen/50 bg-chosen/5',
                )}
              >
                <div className="flex items-start gap-2">
                  <span
                    className={cn(
                      'mt-1 flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-[#06281a]',
                      item.erase ? 'bg-destructive' : 'bg-chosen',
                    )}
                  >
                    {index + 1}
                  </span>
                  <Textarea
                    autoFocus={index === items.length - 1 && !item.text && !item.erase}
                    value={item.text}
                    rows={lines}
                    disabled={item.erase}
                    onChange={(event) => setText(item.key, event.target.value)}
                    placeholder={item.erase ? t('Erased: nothing is written here') : item.recipe.join ? t('One line per line of the block') : t('New text')}
                    style={{ fontFamily: fontFamilyOf(look.font) }}
                    className="min-h-8 resize-none py-1 text-md leading-snug"
                  />
                  <Tooltip content={t('Old letters: {0}, {1} × {2} px', item.shape.color, item.shape.width, item.shape.height)}>
                    <span
                      className="mt-1.5 size-5 shrink-0 rounded border"
                      style={{ background: look.ownColor ? item.shape.color : look.color }}
                    />
                  </Tooltip>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => removeItem(item.key)}
                    aria-label={t('Remove line {0}', index + 1)}
                  >
                    <X />
                  </Button>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1 pl-8">
                  <Tooltip content={t('Erase the old letters and write nothing in their place')}>
                    <Button
                      variant={item.erase ? 'destructive' : 'ghost'}
                      size="sm"
                      className="h-6 px-2 text-xs"
                      onClick={() => setErase(item.key, !item.erase)}
                    >
                      <Eraser className="size-3" /> {' '}{t('Erase only')}</Button>
                  </Tooltip>
                  {item.recipe.shape && (
                    <Tooltip content={t('Put the place for the new text back where the letters gave it')}>
                      <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => void resetShape(item.key)}>
                        <RotateCcw className="size-3" /> {' '}{t('Reset shape')}</Button>
                    </Tooltip>
                  )}
                  {item.recipe.paint && (
                    <Tooltip content={t('Remove the brush strokes of this line')}>
                      <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => void clearStrokes(item.key)}>
                        <Brush className="size-3" /> {' '}{t('Strokes')}{' '}{item.recipe.paint.length}
                      </Button>
                    </Tooltip>
                  )}
                  {item.recipe.path && (
                    <Tooltip content={t('Write the new text where the old one was again, not along the drawn path')}>
                      <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => void clearPath(item.key)}>
                        <PenTool className="size-3" /> {' '}{t('Path')}</Button>
                    </Tooltip>
                  )}
                  {item.recipe.warp && (
                    <Tooltip content={t('Undo the hand warp of the letters')}>
                      <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => void clearWarp(item.key)}>
                        <Grid3x3 className="size-3" /> {' '}{t('Warp')}</Button>
                    </Tooltip>
                  )}
                  {item.recipe.join && (
                    <Tooltip content={t('Take the block apart into its lines again')}>
                      <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => void splitItem(item.key)}>
                        <Split className="size-3" /> {' '}{t('Split into {0} {0|line|lines}', item.recipe.join.length)}
                      </Button>
                    </Tooltip>
                  )}
                </div>
              </li>
            )
          })}
        </ol>
      )}
    </Section>
  )
}

const SEARCHES: { value: Search; label: string }[] = [
  { value: 'auto', label: t('Detector when it is here') },
  { value: 'light', label: t('Detector, light') },
  { value: 'full', label: t('Detector, full') },
  { value: 'looks', label: t('By looks alone') },
]

/** How the text is found and read: by looks, or with the neural detector, and its models. */
function Finding() {
  const picked = useStore((state) => state.items.length > 0)
  const session = useStore((state) => state.session)
  const dismissed = useStore((state) => state.dismissed)
  const search = useStore((state) => state.search)
  const setSearch = useStore((state) => state.setSearch)
  const readOld = useStore((state) => state.readOld)
  const setReadOld = useStore((state) => state.setReadOld)
  const models = useStore((state) => state.models)
  const label = SEARCHES.find((entry) => entry.value === search)?.label ?? SEARCHES[0].label
  const inUse = models?.inUse ?? 'looks'
  // A detector that has come is used at once.
  const come = usePage((state) => (['text-light', 'text-full'] as const).filter((id) => state.kits?.find((kit) => kit.id === id)?.ready).join())
  const known = models ? (['light', 'full'] as const).filter((choice) => models.ready[choice]).map((choice) => `text-${choice}`).join() : null
  useEffect(() => {
    if (known !== null && come.length > known.length) void useStore.getState().detectorCame()
  }, [come, known])

  const searchWords = usePage((state) => state.options?.descriptions?.tools.textfix?.search)
  return (
    <Section title={t('Finding the text')} defaultOpen={!picked}>
      <Field
        label={t('Search')}
        hint={t('The detector also finds large, heavy, faint and handwritten lettering, and is fooled by hair or eyes less often than visual search.')}
      >
        <Hinted hint={{ name: t('Search'), value: label, entry: searchWords?.[SEARCHES.find((entry) => entry.label === label)?.value ?? ''] }}>
        <Select
          value={label}
          onValueChange={(chosen) => void setSearch(SEARCHES.find((entry) => entry.label === chosen)?.value ?? 'auto')}
          options={SEARCHES.map((entry) => entry.label)}
          detail={(chosen) => <ListDetail entry={searchWords?.[SEARCHES.find((entry) => entry.label === chosen)?.value ?? '']} />}
        />
        </Hinted>
      </Field>
      <p className="text-xs text-muted-foreground">
        {t('Text recognition:')}{' '}<b className="font-medium text-foreground">{inUse === 'looks' ? t('by looks alone') : inUse === 'light' ? t('the light detector') : t('the full detector')}</b>
      </p>
      {session && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-xs" data-found-areas>
          <span>{t('Possible text areas: {0}', session.found.length - (session.held?.length ?? 0) - dismissed.length)}</span>
          {dismissed.length > 0 && (
            <button type="button" onClick={() => useStore.getState().dismiss(null)} className="text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
              {t('Bring back the excluded: {0}', dismissed.length)}
            </button>
          )}
        </div>
      )}
      {models && !models.onnx && (
        <p className="text-xs text-amber-500">{t('This engine\'s Python has no onnxruntime: only visual search works.')}</p>
      )}
      {models?.onnx && (['light', 'full'] as const).map((choice) => (models.ready[choice] ? null : <KitOffer key={choice} id={`text-${choice}`} />))}
      <SwitchField
        label={t('Start with the old text')}
        hint={t('The text field starts with the recognised letters. Correct any nonsense instead of retyping the whole line.')}
        checked={readOld}
        onChange={setReadOld}
        disabled={!models?.ready.light && !models?.ready.full}
      />
    </Section>
  )
}

/** Looks saved under a name: pick one, save the current look, delete one. */
function Presets() {
  const presets = useStore((state) => state.presets)
  const preset = useStore((state) => state.preset)
  const applyPreset = useStore((state) => state.applyPreset)
  const savePreset = useStore((state) => state.savePreset)
  const deletePreset = useStore((state) => state.deletePreset)
  const [naming, setNaming] = useState<string | null>(null)
  const names = Object.keys(presets)

  if (naming !== null) {
    const done = () => {
      void savePreset(naming)
      setNaming(null)
    }
    return (
      <div className="flex gap-2">
        <Input
          autoFocus
          value={naming}
          placeholder={t('A name for this preset')}
          onChange={(event) => setNaming(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') done()
            if (event.key === 'Escape') setNaming(null)
          }}
          className="h-8"
        />
        <Button size="sm" className="h-8" disabled={!naming.trim()} onClick={done}>
          {t('Save')}</Button>
        <Button variant="ghost" size="icon-sm" className="h-8" onClick={() => setNaming(null)} aria-label={t('Cancel')}>
          <X />
        </Button>
      </div>
    )
  }
  return (
    <div className="flex gap-2">
      <div className="min-w-0 flex-1">
        <Select
          value={names.includes(preset) ? preset : ''}
          onValueChange={applyPreset}
          options={names}
          disabled={!names.length}
          placeholder={names.length ? t('Choose a preset') : t('No presets yet')}
        />
      </div>
      <Tooltip content={t('Save the settings as they are now as a preset')}>
        <Button variant="outline" size="sm" className="h-8" onClick={() => setNaming(names.includes(preset) ? preset : '')}>
          <Save /> {' '}{t('Save')}</Button>
      </Tooltip>
      {names.includes(preset) && (
        <Tooltip content={t('Delete “{0}”', preset)}>
          <Button variant="ghost" size="icon-sm" className="h-8" onClick={() => void deletePreset(preset)} aria-label={t('Delete the preset')}>
            <Trash2 />
          </Button>
        </Tooltip>
      )}
    </div>
  )
}

function Letters() {
  const options = useStore((state) => state.options)
  const look = useStore((state) => state.look)
  const setLook = useStore((state) => state.setLook)
  const items = useStore((state) => state.items)
  const active = useStore((state) => state.active)
  const matches = useStore((state) => state.matches)
  const matching = useStore((state) => state.matching)
  const matchFonts = useStore((state) => state.matchFonts)
  const fonts = options?.fonts ?? [look.font]
  const target = items.find((item) => item.key === active) ?? items[items.length - 1]
  const shown = matches && target && matches.key === target.key ? matches.fonts : null

  return (
    <Section title={t('Lettering')} defaultOpen={useStore((state) => state.items.length > 0)}>
      <Field label={t('Preset')} hint={t('The whole look (font, colours, outline, material and the rest) saved under a name')}>
        <Presets />
      </Field>
      <Field label={t('Font')}>
        <div className="flex gap-2">
          <div className="min-w-0 flex-1">
            <Select
              value={look.font}
              onValueChange={(font) => setLook({ font })}
              options={fonts}
              renderOption={(font) => <span style={{ fontFamily: fontFamilyOf(font) }}>{font}</span>}
            />
          </div>
          <Tooltip content={t('Find the fonts most like the old letters of the active line')}>
            <Button
              variant="outline"
              size="sm"
              className="h-8"
              disabled={!target || matching}
              onClick={() => target && void matchFonts(target.key)}
            >
              {matching ? <LoaderCircle className="animate-spin" /> : <ScanSearch />} {' '}{t('Match')}</Button>
          </Tooltip>
        </div>
      </Field>
      {shown && shown.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {shown.map((match, index) => (
            <Button
              key={match.name}
              variant={match.name === look.font ? 'secondary' : 'ghost'}
              size="sm"
              className="h-7 border px-2 text-sm"
              style={{ fontFamily: fontFamilyOf(match.name) }}
              onClick={() => setLook({ font: match.name })}
            >
              {index + 1}. {match.name}
            </Button>
          ))}
        </div>
      )}
      <div className="flex items-end gap-3">
        <Field label={t('Colour')}>
          <label
            className={cn(
              'flex h-8 w-24 cursor-pointer items-center gap-2 rounded-md border border-input px-2',
              look.ownColor && 'opacity-50',
            )}
          >
            <input
              type="color"
              value={look.color}
              onChange={(event) => setLook({ color: event.target.value, ownColor: false })}
              className="size-5 cursor-pointer appearance-none border-0 bg-transparent p-0 [&::-webkit-color-swatch]:rounded [&::-webkit-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0"
            />
            <span className="font-mono text-xs uppercase">{look.color}</span>
          </label>
        </Field>
        <div className="flex-1 pb-1.5">
          <SwitchField
            label={t('Keep the original colour')}
            hint={t('Every line keeps the colour its old letters had. Picking a colour turns this off.')}
            checked={look.ownColor}
            onChange={(ownColor) => setLook({ ownColor })}
          />
        </div>
      </div>
      <SwitchField
        label={t('Second colour')}
        hint={t('The lower part of each line in a second colour, as on signs and logos')}
        checked={look.twoColors}
        onChange={(twoColors) => setLook({ twoColors })}
      />
      {look.twoColors && (
        <div className="grid grid-cols-[auto_1fr] items-end gap-3">
          <ColorField label={t('Lower colour')} value={look.color2} onChange={(color2) => setLook({ color2 })} />
          <SliderField
            label={t('Sharp / smooth')}
            hint={t('0: the two colours meet at the middle of the line; 100%: one runs into the other')}
            value={look.split}
            onChange={(split) => setLook({ split })}
            min={0}
            max={1}
            step={0.05}
            format={percent}
          />
        </div>
      )}
      <SliderField
        label={t('Size')}
        hint={t('1.00 gives letters as tall as the old ones')}
        value={look.size}
        onChange={(size) => setLook({ size })}
        min={0.5}
        max={2}
        step={0.01}
        format={fixed(2)}
      />
      <SliderField
        label={t('Fit to the width')}
        hint={t('Shorter text is stretched to the old width: spacing first, then wider letters')}
        value={look.fill}
        onChange={(fill) => setLook({ fill })}
        min={0}
        max={1}
        step={0.05}
        format={percent}
      />
      <SwitchField
        label={t('Strokes as thick as the old letters\'')}
        checked={look.matchWeight}
        onChange={(matchWeight) => setLook({ matchWeight })}
      />
      <SliderField
        label={t('Thinner / bolder')}
        value={look.weight}
        onChange={(weight) => setLook({ weight })}
        min={-1}
        max={1}
        step={0.05}
        format={fixed(2)}
        disabled={look.matchWeight}
      />
      <div className="grid grid-cols-[1fr_auto] items-end gap-3">
        <SliderField
          label={t('Hand-made unevenness')}
          hint={t('Tilts, shifts and resizes each letter a little, as in hand lettering')}
          value={look.uneven}
          onChange={(uneven) => setLook({ uneven })}
          min={0}
          max={1}
          step={0.05}
          format={percent}
        />
        <Tooltip content={t('Another roll of the dice for the unevenness')}>
          <Button
            variant="outline"
            size="sm"
            disabled={!look.uneven}
            onClick={() => setLook({ seed: (look.seed + 1) % 1000 })}
          >
            <Sparkles /> {look.seed}
          </Button>
        </Tooltip>
      </div>
    </Section>
  )
}

function OutlineAndShadow() {
  const look = useStore((state) => state.look)
  const setLook = useStore((state) => state.setLook)
  return (
    <Section title={t('Outline and shadow')} defaultOpen={useStore((state) => state.items.length > 0) && (look.outline > 0 || look.shadow > 0)}>
      <div className="grid grid-cols-[auto_1fr] items-end gap-3">
        <ColorField label={t('Outline')} value={look.outlineColor} onChange={(outlineColor) => setLook({ outlineColor })} />
        <SliderField
          label={t('Width')}
          hint={t('In letter heights; 0 for no outline')}
          value={look.outline}
          onChange={(outline) => setLook({ outline })}
          min={0}
          max={0.3}
          step={0.005}
          format={fixed(3)}
        />
      </div>
      <div className="grid grid-cols-[auto_1fr] items-end gap-3">
        <ColorField label={t('Shadow')} value={look.shadowColor} onChange={(shadowColor) => setLook({ shadowColor })} />
        <SliderField
          label={t('Strength')}
          hint={t('0 for no shadow')}
          value={look.shadow}
          onChange={(shadow) => setLook({ shadow })}
          min={0}
          max={1}
          step={0.05}
          format={percent}
        />
      </div>
      <div className="grid grid-cols-3 gap-3">
        <SliderField
          label={t('Right')}
          value={look.shadowX}
          onChange={(shadowX) => setLook({ shadowX })}
          min={-0.5}
          max={0.5}
          step={0.01}
          format={fixed(2)}
          disabled={!look.shadow}
        />
        <SliderField
          label={t('Down')}
          value={look.shadowY}
          onChange={(shadowY) => setLook({ shadowY })}
          min={-0.5}
          max={0.5}
          step={0.01}
          format={fixed(2)}
          disabled={!look.shadow}
        />
        <SliderField
          label={t('Blur')}
          value={look.shadowBlur}
          onChange={(shadowBlur) => setLook({ shadowBlur })}
          min={0}
          max={0.5}
          step={0.01}
          format={fixed(2)}
          disabled={!look.shadow}
        />
      </div>
    </Section>
  )
}

function Material() {
  const look = useStore((state) => state.look)
  const setLook = useStore((state) => state.setLook)
  const label = EFFECTS.find((effect) => effect.value === look.effect)?.label ?? t('Paint')
  const materialWords = usePage((state) => state.options?.descriptions?.tools.textfix?.material)
  return (
    <Section title={t('Material')} defaultOpen={useStore((state) => state.items.length > 0) && look.effect !== 'none'}>
      <Field label={t('The letters are')} hint={t('Paint, or a material with a look of its own')}>
        <Hinted hint={{ name: t('The letters are'), value: label, entry: materialWords?.[look.effect] }}>
        <Select
          value={label}
          onValueChange={(chosen) => setLook({ effect: EFFECTS.find((effect) => effect.label === chosen)?.value ?? 'none' })}
          options={EFFECTS.map((effect) => effect.label)}
          detail={(chosen) => <ListDetail entry={materialWords?.[EFFECTS.find((effect) => effect.label === chosen)?.value ?? '']} />}
        />
        </Hinted>
      </Field>
      <SliderField
        label={t('Strength')}
        value={look.effectStrength}
        onChange={(effectStrength) => setLook({ effectStrength })}
        min={0}
        max={1}
        step={0.05}
        format={percent}
        disabled={look.effect === 'none'}
      />
    </Section>
  )
}

function Surface() {
  const look = useStore((state) => state.look)
  const setLook = useStore((state) => state.setLook)
  return (
    <Section
      title={t('On the surface')}
      defaultOpen={useStore((state) => state.items.length > 0)}
      aside={
        (look.shiftX !== 0 || look.shiftY !== 0) && (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-muted-foreground"
            onClick={() => setLook({ shiftX: 0, shiftY: 0 })}
          >
            <RotateCcw className="size-3" /> {' '}{t('Place')}</Button>
        )
      }
    >
      <SliderField
        label={t('Light and shadow of the surface')}
        hint={t('Each letter follows the brightness of the surface under it')}
        value={look.shading}
        onChange={(shading) => setLook({ shading })}
        min={0}
        max={1}
        step={0.05}
        format={percent}
      />
      <SliderField
        label={t('Follow the folds')}
        hint={t('The letters bend with the folds and bumps of the surface, as its light and shadow show them')}
        value={look.relief}
        onChange={(relief) => setLook({ relief })}
        min={0}
        max={1}
        step={0.05}
        format={percent}
      />
      <div className="grid grid-cols-2 gap-3">
        <SliderField
          label={t('Opacity')}
          value={look.opacity}
          onChange={(opacity) => setLook({ opacity })}
          min={0.3}
          max={1}
          step={0.01}
          format={percent}
        />
        <SliderField
          label={t('Soft edges')}
          value={look.soften}
          onChange={(soften) => setLook({ soften })}
          min={0}
          max={3}
          step={0.1}
          format={(value) => `${value.toFixed(1)} px`}
        />
        <SliderField
          label={t('Move right')}
          hint={t('In letter heights')}
          value={look.shiftX}
          onChange={(shiftX) => setLook({ shiftX })}
          min={-2}
          max={2}
          step={0.02}
          format={fixed(2)}
        />
        <SliderField
          label={t('Move down')}
          hint={t('In letter heights')}
          value={look.shiftY}
          onChange={(shiftY) => setLook({ shiftY })}
          min={-2}
          max={2}
          step={0.02}
          format={fixed(2)}
        />
      </div>
    </Section>
  )
}

function ModelPass() {
  const options = useStore((state) => state.options)
  const model = useStore((state) => state.model)
  const setModel = useStore((state) => state.setModel)
  const prompt = useStore((state) => state.prompt)
  const negative = useStore((state) => state.negative)
  const setPrompt = useStore((state) => state.setPrompt)
  const setNegative = useStore((state) => state.setNegative)
  const samplerWords = usePage((state) => state.options?.descriptions?.samplers)
  // Set once there is something to blend in.
  const ready = useStore((state) => state.items.some((item) => item.text.trim() || item.erase))

  if (options && !options.canBlend) {
    return (
      <Section title={t('Model pass')}>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t('In ComfyUI the workflow runs the model pass: feed the node\'s')}{' '}<b>{t('image')}</b> {' '}{t('and')}{' '}<b>{t('mask')}</b> {' '}{t('outputs to an inpainting pass at a denoising strength of 0.25 to 0.35. What you select and type here is kept in the node.')}</p>
      </Section>
    )
  }

  const samplers = options?.samplers.length ? options.samplers : [model.sampler]
  const controlnets = options?.controlnets ?? []
  const guide = model.guide && controlnets.includes(model.guide) ? model.guide : OFF
  return (
    <Section title={t('Model pass')} defaultOpen={ready}>
      <SliderField
        label={t('Denoising strength')}
        hint={t('0.25 to 0.35 keeps the letters readable; higher brings the gibberish back')}
        value={model.strength}
        onChange={(strength) => setModel({ strength })}
        min={0.05}
        max={0.6}
        step={0.01}
        format={fixed(2)}
      />
      {controlnets.length > 0 && (
        <>
          <Field
            label={t('Guide by the letters\' edges')}
            hint={t('A ControlNet model (canny or lineart) holds the shapes of the letters, so the strength can go higher without the model changing them.')}
          >
            <Select
              value={guide}
              onValueChange={(chosen) => setModel({ guide: chosen === OFF ? '' : chosen })}
              options={[OFF, ...controlnets]}
            />
          </Field>
          {model.guide && (
            <SliderField
              label={t('ControlNet weight')}
              hint={t('How firmly the edges hold the letters')}
              value={model.guideWeight}
              onChange={(guideWeight) => setModel({ guideWeight })}
              min={0.1}
              max={1.5}
              step={0.05}
              format={fixed(2)}
            />
          )}
        </>
      )}
      <Field label={t('Prompt')} hint={t('Taken from the image when it carries them. Empty works too.')}>
        <WordsField className={TEXTAREA} value={prompt} onChange={(text) => setPrompt(text)} rows={3} placeholder={t('Empty works too')} />
      </Field>
      <SwitchField
        label={t('Leave out tags that ask for text')}
        hint={t('Tags such as “text on the shirt” or “sign that says …” make the model write letters of its own. They are left out of this pass, and “text, letters, watermark” goes into the negative.')}
        checked={model.cleanPrompt}
        onChange={(cleanPrompt) => setModel({ cleanPrompt })}
      />
      <Field label={t('Negative prompt')}>
        <WordsField className={TEXTAREA} value={negative} onChange={(text) => setNegative(text)} rows={2} />
      </Field>
      <Hinted hint={{ name: t('Sampler'), value: model.sampler, entry: samplerWords?.[model.sampler] }}>
      <Field label={t('Sampler')}>
        <Select
          value={model.sampler}
          onValueChange={(sampler) => setModel({ sampler })}
          options={samplers}
          detail={(name) => <ListDetail entry={samplerWords?.[name]} />}
        />
      </Field>
      </Hinted>
      <div className="grid grid-cols-2 gap-3">
        <SliderField label={t('Steps')} value={model.steps} onChange={(steps) => setModel({ steps })} min={4} max={60} step={1} />
        <SliderField label="CFG" value={model.cfg} onChange={(cfg) => setModel({ cfg })} min={1} max={15} step={0.5} />
        <SliderField
          label={t('Resolution')}
          hint={t('The size the spot is enlarged to: 1024 for SDXL, 512 to 768 for SD 1.5')}
          value={model.resolution}
          onChange={(resolution) => setModel({ resolution })}
          min={512}
          max={1536}
          step={64}
        />
        <SliderField
          label={t('Context')}
          hint={t('How much of the surroundings the model sees, in pixels')}
          value={model.padding}
          onChange={(padding) => setModel({ padding })}
          min={16}
          max={256}
          step={8}
          format={(value) => `${value} px`}
        />
      </div>
    </Section>
  )
}

/** Everything that is set rather than clicked: the texts, the look, the model pass. */
export function SidePanel() {
  const options = useStore((state) => state.options)
  const session = useStore((state) => state.session)
  const items = useStore((state) => state.items)
  const blending = useStore((state) => state.blending)
  const blend = useStore((state) => state.blend)
  const variants = useStore((state) => state.model.variants)
  const ready = !!session && items.some((item) => item.text.trim() || item.erase)

  return (
    <HintScope>
    <ToolPanel>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <Lines />
        <Finding />
        <Letters />
        <OutlineAndShadow />
        <Material />
        <Surface />
        <ModelPass />
      </div>
      {options?.canBlend !== false && (
        <div className="flex flex-col gap-1.5 border-t p-3">
          <div className="flex flex-col gap-1.5">
            <VariantsField className="justify-between"
              value={variants}
              onChange={(count) => {
                useStore.getState().setModel({ variants: count })
                keepVariants('text', count)
              }}
            />
            <Button className={cn('h-9 w-full', DISABLED)} disabled={!ready || blending} onClick={() => void blend()} title="Ctrl+Enter">
              {blending && <LoaderCircle className="animate-spin" />}
              {t('Fit the text in · {0} {0|variant|variants}', variants)}
            </Button>
          </div>
          {!ready && (
            <p className="text-2xs leading-snug text-muted-foreground">
              {session ? t('Type new text for a line, or erase one, first.') : t('Open an image first.')}
            </p>
          )}
        </div>
      )}
      <HintNote />
    </ToolPanel>
    </HintScope>
  )
}
