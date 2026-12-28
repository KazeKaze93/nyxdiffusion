import { useEffect, useState } from 'react'
import { Eraser, Eye, EyeOff, ImagePlus, Paintbrush, X } from 'lucide-react'

import { api } from '@/api'
import { CanvasFrame, Compared } from '@/components/CanvasFrame'
import { EditModel } from '@/components/EditModel'
import { KitInstall } from '@/components/KitInstall'
import { latest, PicturePicker } from '@/components/PicturePicker'
import { DISABLED } from '@/components/Shell'
import { MOST_POINTS, MOST_STROKES, StrokeLayer, type PaintedLine } from '@/components/StrokeLayer'
import { ToolPanel } from '@/components/ToolPanel'
import { Button } from '@/components/ui/button'
import { Field, Select, SliderField, SwitchField, TEXTAREA, ToggleGroup } from '@/components/ui/controls'
import { useVariants, VariantsField } from '@/components/Variants'
import { VariantStrip } from '@/components/VariantStrip'
import { WordsField } from '@/components/WordsField'
import { useCanvasView } from '@/lib/canvasView'
import { useCompare } from '@/lib/compare'
import { useHistory } from '@/lib/history'
import { t } from '@/lib/i18n'
import { useLivePreview } from '@/lib/livePreview'
import { usePictureSize } from '@/lib/pictureSize'
import { useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { useWork } from '@/lib/work'
import { cn } from '@/lib/utils'
import { keptAs, useStore } from '@/store'
import type { Picture } from '@/types'

/* Colorize, a tool of Fix. Three ways to colour a picture:
 * - a model guesses the colours of a black and white photo (nyxdiffusion/colour.py);
 * - strokes: a few strokes of colour fill the areas of a line drawing they are in (lineart.rs);
 * - like a picture: an edit model colours the drawing as another picture is coloured (Change's own
 *   job), and its colours go under the drawing's own lines.
 * The server mixes each with the picture by the strength (colour.rs). Keep makes a new version. */

type Way = 'model' | 'strokes' | 'picture'
/** A stroke of colour; null leaves its area as it is. */
export type Scribble = PaintedLine & { colour: string | null }
export interface ColourSettings {
  way: Way
  model: string
  strength: number
  strokes: Scribble[]
  /** The widest break of a line closed, and how faint a line counts (lineart.rs). */
  gap: number
  lines: number
  ownLines: boolean
}
const COMIC_PAGE = t('A comic page is coloured panel by panel: change its pictures, then open the page again.')
/** What the edit model is told: words for the model, not for the page. */
export const LIKE_WORDS =
  'Color image 1 with the colors of image 2. Same hair color, eye color, skin tone and clothes colors as the character in image 2. Keep all lines and the composition of image 1.'
const PALETTE = ['#f6cdb4', '#c98d6b', '#e2574c', '#f29f3d', '#f7d154', '#69b45e', '#4aa7c9', '#4263c4', '#8c5bc0', '#e889b0', '#6b4a35', '#3a3d47', '#a9afba', '#ffffff']
const SWATCH = 'size-7 rounded-full border border-input outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

/** A file's name as the list shows it: without its ending. */
const named = (file: string) => file.replace(/\.(pth|pt|safetensors)$/i, '')

function Refusal({ picture, words }: { picture: Picture | undefined; words: string }) {
  useToolBar({ seed: String(picture?.params.seed ?? ''), size: useVersionSize(picture, picture?.final), keep: () => undefined, canKeep: false, close: () => useStore.getState().closeFix() })
  return <p className="m-auto max-w-md text-center text-sm text-muted-foreground">{words}</p>
}

export function ColourStation() {
  const fixing = useStore((state) => state.fixing)
  const picture = useStore((state) => state.tray.find((entry) => entry.id === state.fixing))
  if (!fixing || !picture) return <Refusal picture={picture} words={t('Pick a picture and send it here from the tray.')} />
  if (picture.params.page) return <Refusal picture={picture} words={COMIC_PAGE} />
  return <Colouring key={`${picture.id}|${picture.final || picture.id}`} picture={picture} />
}

function Colouring({ picture }: { picture: Picture }) {
  const source = picture.final || picture.id
  const files = useStore((state) => state.options?.colour_models)
  const limits = useStore((state) => state.options?.instruct)
  const jobs = useStore((state) => state.jobs)
  const tray = useStore((state) => state.tray)
  const [settings, setSettings] = useWork<ColourSettings>('colour.settings', source, { way: 'model', model: '', strength: 1, strokes: [], gap: 8, lines: 50, ownLines: false })
  const { way, strokes } = settings
  const change = (next: Partial<ColourSettings>) => setSettings((now) => ({ ...now, ...next }))
  const size = usePictureSize(source)

  // The strokes: the colour and the brush in hand. They stand over the picture unless hidden.
  const [colour, setColour] = useState<string | null>(PALETTE[2])
  const [brush, setBrush] = useState(0.008)
  const [erase, setErase] = useState(false)
  const [seen, setSeen] = useState(true)
  const full = strokes.length >= MOST_STROKES || strokes.reduce((sum, one) => sum + one.points.length, 0) >= MOST_POINTS

  // Like a picture: the picture followed, the edit model and its variants.
  const models = limits?.models ?? []
  const [wantedModel, setWantedModel] = useState('')
  const editModel = models.includes(wantedModel) ? wantedModel : (models[0] ?? '')
  const [like, setLike] = useWork<string | null>('colour.like', source, null)
  const [extra, setExtra] = useWork('colour.extra', '', '')
  const [count, setCount] = useVariants('colour-like')
  const [jobId, setJobId] = useWork<string | null>('colour.job', source, null)
  const [asked, setAsked] = useWork('colour.asked', source, 0)
  const [shown, setShown] = useWork<string | null>('colour.shown', source, null)
  const job = jobs.find((entry) => entry.id === jobId)
  const running = job?.state === 'waiting' || job?.state === 'running'
  const variants = job?.pictures ?? []
  const first = variants[0]
  useEffect(() => {
    if (first) setShown((now) => now ?? first)
  }, [first])
  const pickLike = (id: string) => setLike(tray.find((entry) => latest(entry) === id)?.id ?? id)
  const run = async () => {
    if (!like || !editModel || running) return
    setShown(null)
    setAsked(count)
    const started = await useStore.getState().instruct([LIKE_WORDS, extra.trim()].filter(Boolean).join(' '), editModel, count, [like], undefined, undefined, 'colour')
    setJobId(started)
    if (started === null) setAsked(0) // it could not be asked for: the page says why
  }

  // What the server is asked for; null while there is nothing to show yet.
  const model = settings.model || files?.[0] || ''
  const painted = strokes.some((one) => one.colour)
  const strength = settings.strength
  const wire = way === 'model' ? (model ? { model, strength } : null)
    : way === 'strokes' ? (painted ? { way, strokes, gap: settings.gap, lines: settings.lines, strength } : null)
    : shown ? { way, variant: shown, own_lines: settings.ownLines, strength } : null
  const { preview, working } = useLivePreview(wire, (colour, signal) => api.colourPreview(picture.id, source, colour, signal))

  const canKeep = !!preview && !!wire && !working && !running
  const keep = async () => {
    if (!canKeep) return
    try {
      const { tray } = await api.colourKeep(picture.id, source, wire)
      useStore.setState(keptAs(picture, tray))
    } catch (error) {
      useStore.setState({ error: error instanceof Error ? error.message : String(error) })
    }
  }
  const history = useHistory(settings, setSettings, { of: source })
  useUnkept(t('Colorize has unsaved changes'), painted || shown || running ? JSON.stringify([settings, shown, running && jobId]) : '', { job: painted || shown ? null : jobId })
  useToolBar({
    seed: String(picture.params.seed ?? ''),
    size: useVersionSize(picture, picture?.final),
    undo: history.undo,
    redo: history.redo,
    canUndo: history.canUndo,
    canRedo: history.canRedo,
    keep: () => void keep(),
    canKeep,
    keepHint: t('Keep this: it takes the place of this picture in the tray'),
    close: () => useStore.getState().closeFix(),
  })

  const compare = useCompare(!!preview)
  const painting = way === 'strokes'
  const view = useCanvasView(size, { columns: compare.columns, grab: !painting })
  const hint = !painting ? undefined
    : full ? t('Stroke limit reached: undo one to paint more.')
    : erase ? t('Click a stroke to take it away.')
    : t('Put a stroke of colour in each area. The colour fills it up to the lines.')
  const own = colour !== null && !PALETTE.includes(colour)
  const strengthField = (
    <SliderField
      label={t('Strength')}
      hint={t('Colour strength: 0 keeps the original photo. Above 100% makes colours more vivid than the model output.')}
      value={Math.round(settings.strength * 100)}
      usual={100}
      min={0}
      max={150}
      step={5}
      format={(value) => `${value}%`}
      onChange={(value) => change({ strength: value / 100 })}
    />
  )
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <CanvasFrame view={view} size={size} compare={compare} hint={hint} className={painting ? undefined : 'cursor-grab'}
        strip={way === 'picture' ? <VariantStrip source={source} job={job} asked={asked} shown={shown} onShow={setShown} /> : undefined}>
        {size ? (
          <Compared view={view} compare={compare} before={api.imageUrl(source, 'full')} after={preview || null}
            alt={{ before: t('The picture as it was'), after: t('The picture coloured') }}>
            {painting && (
              <StrokeLayer
                label={t('Paint colours here')}
                size={size}
                lines={seen || erase ? strokes.map((line) => ({ line, paint: line.colour ?? '#808080' })) : []}
                paint={colour ?? '#808080'}
                brush={brush}
                erase={erase}
                full={full}
                onStroke={(line) => change({ strokes: [...strokes, { ...line, colour }] })}
                onErase={(index) => change({ strokes: strokes.filter((_, at) => at !== index) })}
              />
            )}
          </Compared>
        ) : (
          <p className="text-sm text-muted-foreground">{t('Opening the picture…')}</p>
        )}
        {working && <span role="status" className="absolute right-2 top-2 rounded bg-card/80 px-1.5 py-0.5 text-2xs text-muted-foreground">{t('Working…')}</span>}
      </CanvasFrame>
      <ToolPanel className="gap-4 overflow-y-auto px-3.5 py-3">
        <ToggleGroup
          label={t('Where the colours come from')}
          columns={3}
          value={way}
          onValueChange={(next) => change({ way: next })}
          items={[
            { value: 'model', label: t('Auto'), hint: t('A model guesses the colours of a black-and-white photo') },
            { value: 'strokes', label: t('Strokes'), hint: t('Line art: your strokes fill the areas they are in') },
            { value: 'picture', label: t('Reference'), hint: t('Line art: coloured like another picture') },
          ]}
        />
        {way === 'model' && (files?.length ? (
          <>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t('A model colours a black-and-white photo, guessing the colours of skin, sky, leaves and more. It keeps the original light and shade.')}</p>
            {files.length > 1 && (
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-semibold">{t('Model')}</span>
                <Select label={t('Model')} value={model} options={files} renderOption={named} onValueChange={(model) => change({ model })} />
              </label>
            )}
            {strengthField}
          </>
        ) : files && <KitInstall id="colour" />)}
        {way === 'strokes' && (
          <>
            <Field label={t('Colour')}>
              <div className="flex flex-wrap items-center gap-1.5">
                {PALETTE.map((one) => (
                  <button key={one} type="button" aria-label={one} title={one} aria-pressed={!erase && colour === one} onClick={() => { setColour(one); setErase(false) }}
                    className={cn(SWATCH, !erase && colour === one && 'ring-2 ring-chosen')} style={{ background: one }} />
                ))}
                <label title={t('Another colour')} className={cn('relative cursor-pointer overflow-hidden focus-within:border-ring focus-within:ring-1 focus-within:ring-ring', SWATCH, !erase && own && 'ring-2 ring-chosen')}
                  style={{ background: own ? colour : 'conic-gradient(red, yellow, lime, aqua, blue, magenta, red)' }}>
                  <input type="color" aria-label={t('Another colour')} value={colour ?? '#808080'} onChange={(event) => { setColour(event.target.value); setErase(false) }} className="absolute inset-0 size-full cursor-pointer opacity-0" />
                </label>
                <button type="button" aria-label={t('No colour: leave the area as it is')} title={t('No colour: leave the area as it is')} aria-pressed={!erase && colour === null} onClick={() => { setColour(null); setErase(false) }}
                  className={cn('grid place-items-center text-muted-foreground', SWATCH, !erase && colour === null && 'ring-2 ring-chosen')}>
                  <X className="size-3.5" aria-hidden />
                </button>
              </div>
            </Field>
            <div className="flex gap-1.5">
              <ToggleGroup label={t('Tool in hand')} columns={2} className="flex-1" value={erase ? 'erase' : 'paint'} onValueChange={(next) => setErase(next === 'erase')}
                items={[
                  { value: 'paint', label: <span className="flex items-center justify-center gap-1.5"><Paintbrush className="size-3.5" aria-hidden />{t('Brush')}</span> },
                  { value: 'erase', label: <span className="flex items-center justify-center gap-1.5"><Eraser className="size-3.5" aria-hidden />{t('Eraser')}</span> },
                ]} />
              <Button variant="outline" size="icon-sm" aria-pressed={seen} aria-label={seen ? t('Hide the strokes') : t('Show the strokes')} title={seen ? t('Hide the strokes') : t('Show the strokes')} onClick={() => setSeen(!seen)}>
                {seen ? <Eye aria-hidden /> : <EyeOff aria-hidden />}
              </Button>
            </div>
            <SliderField label={t('Brush size')} value={Math.round(brush * 1000)} usual={8} min={2} max={60} step={1} onChange={(value) => setBrush(value / 1000)} />
            <SliderField label={t('Close gaps')} hint={t('How wide a break in a line may be before the colour runs out through it')} value={settings.gap} usual={8} min={0} max={40} step={1} onChange={(gap) => change({ gap })} />
            <SliderField label={t('Faint lines')} hint={t('Higher: pale and thin lines stop the colour too')} value={settings.lines} usual={50} min={0} max={100} step={5} onChange={(lines) => change({ lines })} />
            {strengthField}
            <Button variant="outline" disabled={!strokes.length} onClick={() => change({ strokes: [] })}>{t('Clear the strokes')}</Button>
          </>
        )}
        {way === 'picture' && (
          <>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t('An edit model colours the drawing after another picture, such as a finished picture of the same character.')}</p>
            <Field label={t('Picture to follow')}>
              <div className="flex items-center gap-2">
                {like && <img src={api.imageUrl(like, 'thumb')} alt={t('The picture to follow')} className="h-20 w-[62px] rounded-md object-cover" />}
                <PicturePicker label={t('Picture to follow')} onPick={pickLike}>
                  <Button variant="outline"><ImagePlus aria-hidden /> {like ? t('Choose another') : t('Choose a picture')}</Button>
                </PicturePicker>
              </div>
            </Field>
            {like === picture.id && <p className="text-xs text-destructive">{t('Pick another picture: this is the one being coloured.')}</p>}
            <Field label={t('Colours in words')} hint={t('Optional: colours the model gets wrong, such as hair under coloured light')}>
              <WordsField className={TEXTAREA} aria-label={t('Colours in words')} rows={2} value={extra} spellCheck={false} placeholder={t('optional: silver hair, blue eyes')} onChange={setExtra} />
            </Field>
            {shown && (
              <>
                <SwitchField label={t('Keep my lines')} hint={t('On: your own lines over the colours, for when the model moved or redrew them')} checked={settings.ownLines} onChange={(ownLines) => change({ ownLines })} />
                {strengthField}
              </>
            )}
            <div className="mt-auto flex flex-col gap-2 border-t pt-3">
              <EditModel models={models} value={editModel} onChange={setWantedModel} />
              {models.length > 0 && <VariantsField className="justify-between" value={count} onChange={setCount} />}
              {running && job ? (
                <Button variant="outline" onClick={() => void useStore.getState().cancel(job.id)}>{t('Cancel')}</Button>
              ) : (
                <Button className={cn('h-9 w-full', DISABLED)} disabled={!like || like === picture.id || !editModel} onClick={() => void run()}>{t('Colour it')}</Button>
              )}
            </div>
          </>
        )}
      </ToolPanel>
    </div>
  )
}
