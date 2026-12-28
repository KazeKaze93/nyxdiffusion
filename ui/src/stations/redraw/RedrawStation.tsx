import { useEffect, useRef, useState } from 'react'

import { ToolPanel } from '@/components/ToolPanel'
import { CanvasFrame, Compared } from '@/components/CanvasFrame'
import { VariantStrip } from '@/components/VariantStrip'
import { api } from '@/api'
import { Labeled } from '@/components/Sheet'
import { DISABLED } from '@/components/Shell'
import { Button, SMALL_OUTLINE } from '@/components/ui/button'
import { SliderField, ToggleGroup } from '@/components/ui/controls'
import { modelSize } from '@/lib/loras'
import { cardTitle, tokensOf } from '@/lib/tokens'
import { categoryName } from '@/lib/category'
import { useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { useWork } from '@/lib/work'
import { cn } from '@/lib/utils'
import { WordsField } from '@/components/WordsField'
import { useVariants, VariantsField } from '@/components/Variants'
import { useStore } from '@/store'
import type { Picture, SheetRequest } from '@/types'
import { t } from '@/lib/i18n'
import { useCanvasView } from '@/lib/canvasView'
import { useCompare } from '@/lib/compare'

const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-faint focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

function typing(target: EventTarget | null) {
  const element = target as HTMLElement | null
  return !!element && (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.tagName === 'SELECT')
}

/** The words a picture was made with as they were written: apart from its cards when the form
 * said so, else the whole prompt; LoRA tags included either way. */
const ownWords = (picture: Picture | undefined) => picture?.params.own?.prompt ?? picture?.params.prompt ?? ''

/** Whether its own words hold a {sg:...} or {sgd:...} token: Redraw goes over this picture, so its
 * field then starts from the words as drawn for it (the prompt, tokens already resolved). */
const drewCards = (picture: Picture | undefined) => picture?.words === undefined && tokensOf(ownWords(picture)).length > 0

/** The words Redraw's field starts from, and goes back to: those its newest version was drawn with. */
const startWords = (picture: Picture | undefined) => picture?.words ?? (drewCards(picture) ? (picture?.params.prompt ?? '') : ownWords(picture))

/** The cards drawn for a picture in one line: up to three, then how many more. */
function drawnLine(picture: Picture | undefined) {
  const drawn = picture?.params.drawn ?? []
  const named = drawn.slice(0, 3).map((card) => `${categoryName(card.category)} → ${cardTitle(card.name)}`)
  return t('Styles drawn for it: {0}{1}.', named.join(', '), drawn.length > 3 ? ` ${t('and {0} more', drawn.length - 3)}` : '')
}

/** The strengths one starts from: from light and colours alone to a scene drawn anew. */
const PRESETS = [0.25, 0.4, 0.6, 0.75]

/** As the server rounds it: to whole eights. */
const near8 = (value: number) => Math.max(64, Math.round(value / 8) * 8)
/** From this many times the model's own area on the choice of a working size stands in the panel, and from the second
 * on the model's is chosen: what Hires fix at 2× makes is still gone over at full size. */
const LARGER = 1.5
const MUCH_LARGER = 4.2

/** What the picture was made with that img2img does not take over: said by what it has. */
function leftOut(picture: Picture | undefined) {
  const { regions, refs, controls } = (picture?.params ?? {}) as Partial<SheetRequest>
  return [
    regions?.prompts?.length ? t('{0} {0|region|regions}', regions.prompts.length) : '',
    refs?.length ? t('{0} {0|reference image|reference images}', refs.length) : '',
    controls?.length ? t('ControlNet: {0}', controls.length) : '',
  ].filter(Boolean)
}

/** The Redraw tool of the Fix station: the whole picture drawn again with new words, as a few
 * variants (image to image at the picture's own size). The one kept takes the place of the
 * picture in the tray, as Repaint's does. Its seed, Keep and Close are in the top bar. */
export function RedrawStation() {
  const fixing = useStore((state) => state.fixing)
  const picture = useStore((state) => state.tray.find((entry) => entry.id === state.fixing))
  const limits = useStore((state) => state.options?.redraw)
  const jobs = useStore((state) => state.jobs)
  // The newest version of the picture: what was finished or fixed last, or the draft.
  const source = picture ? picture.final || picture.id : null
  const own = startWords(picture)
  const fromDrawn = drewCards(picture)
  const left = leftOut(picture)

  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [prompt, setPrompt] = useWork('redraw.prompt', source, own)
  const [strength, setStrength] = useWork('redraw.strength', '', limits?.strength ?? 0.5)
  const [count, setCount] = useVariants('redraw')
  const options = useStore((state) => state.options)
  const usual = options && modelSize(options, String(picture?.params.model ?? ''))
  const times = size && usual ? (size.width * size.height) / (usual.width * usual.height) : 1
  const [chosen, setChosen] = useWork<'' | 'model' | 'full'>('redraw.size', source, '')
  const worked = times <= LARGER ? 'full' : chosen || (times > MUCH_LARGER ? 'model' : 'full')
  const small = size && `${near8(size.width / Math.sqrt(times))} × ${near8(size.height / Math.sqrt(times))}`
  const [jobId, setJobId] = useWork<string | null>('redraw.job', source, null)
  // How many variants the last press asked for; 0 before the first. The strip stands from then on.
  const [asked, setAsked] = useWork('redraw.asked', source, 0)
  const [shown, setShown] = useWork<string | null>('redraw.shown', source, null) // a variant on show, or null for the picture

  const job = jobs.find((entry) => entry.id === jobId)
  const running = job?.state === 'waiting' || job?.state === 'running'
  const variants = job?.pictures ?? []

  // Another picture sent here, or a variant kept: its own size and words, nothing of the last one.
  useEffect(() => {
    setSize(null)
    if (!source) return
    const image = new Image()
    image.onload = () => setSize({ width: image.naturalWidth, height: image.naturalHeight })
    image.src = api.imageUrl(source, 'full')
    return () => {
      image.onload = null
    }
  }, [source])

  // The first variant made is put on show.
  useEffect(() => {
    if (variants.length && shown === null) setShown(variants[0])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [variants.length])

  // /fix/redraw does not draw cards: a token typed into the field would reach the model as written.
  const token = tokensOf(prompt)[0]?.text ?? ''
  const ready = !!size && prompt.trim().length > 0 && !token && !running

  const asking = useRef(false)
  const run = async () => {
    if (!ready || asking.current) return
    asking.current = true
    await ask().finally(() => (asking.current = false))
  }
  const ask = async () => {
    // The server throws away the variants not kept: the strip starts again.
    setShown(null)
    setAsked(count)
    const started = await useStore.getState().redraw(prompt, strength, count, worked)
    setJobId(started)
    if (started === null) setAsked(0) // it could not be asked for: the page says why
  }

  const keep = async () => {
    if (shown) await useStore.getState().promote(shown, t('redrawn'))
  }

  // Variants made and none kept yet: leaving the page asks first.
  useUnkept(t('img2img has unsaved variants'), variants.length || running ? `${jobId}:${shown ?? ''}` : '', { job: variants.length ? null : jobId })
  useToolBar({
    seed: String(picture?.params.seed ?? ''),
    size: useVersionSize(picture, picture?.final),
    keep: () => void keep(),
    canKeep: !!shown && !running,
    keepHint: t('Keep the displayed variant. It replaces the current picture in the tray.'),
    close: () => useStore.getState().closeFix(),
  })

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (typing(event.target)) (event.target as HTMLElement).blur()
        else useStore.getState().closeFix()
      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        void run()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // `run` reads the state of this render: the listener is set anew when that changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, prompt, strength, count, worked])

  const compare = useCompare(!!shown)
  const view = useCanvasView(size, { columns: compare.columns, grab: true })
  if (!fixing || !source) {
    return <p className="m-auto text-sm text-muted-foreground">{t('Pick a picture and send it here from the tray.')}</p>
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <CanvasFrame view={view} size={size} compare={compare} className="cursor-grab"
        strip={<VariantStrip source={source} job={job} asked={asked} shown={shown} onShow={setShown} />}>
        {size ? (
          <Compared view={view} compare={compare} before={api.imageUrl(source, 'full')} after={shown && api.imageUrl(shown, 'full')} />
        ) : (
          <p className="text-sm text-muted-foreground">{t('Opening the picture…')}</p>
        )}
      </CanvasFrame>
      <ToolPanel className="gap-3 overflow-y-auto p-3.5">
        <Labeled label={t('What the picture should show')} hint={t('The prompt of the whole picture: change the light, the colours, or the scene')}>
          {(id) => (
            <div className="flex flex-col gap-1">
              <WordsField id={id} rows={4} className={AREA} value={prompt} spellCheck={false} onChange={(text) => setPrompt(text)} />
              {token && <p className="text-xs leading-snug text-destructive">{t('img2img does not draw random styles: write the style’s text in place of')}{' '}{token}.</p>}
              <p className="flex flex-wrap items-baseline justify-between gap-x-2 text-2xs text-muted-foreground">
                <span className="break-words">{fromDrawn && picture?.params.drawn?.length ? drawnLine(picture) : t('Starts as the picture’s own prompt.')}</span>
                {prompt !== own && (
                  <button type="button" onClick={() => setPrompt(own)} className="underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
                    {t('Back to its own prompt')}</button>
                )}
              </p>
            </div>
          )}
        </Labeled>
        <div className="flex flex-col gap-2">
          <SliderField
            label={t('Denoising strength')}
            hint={t('Low keeps the picture and changes its light and colours; high draws the scene anew by the prompt')}
            value={strength}
            min={limits?.limits.strength[0] ?? 0.1}
            max={limits?.limits.strength[1] ?? 1}
            step={0.05}
            usual={limits?.strength ?? 0.5}
            format={(value) => value.toFixed(2)}
            ends={[t('Keep the details'), t('Change more')]}
            onChange={setStrength}
          />
          <div role="group" aria-label={t('Denoising strength presets')} className="grid grid-cols-4 gap-1">
            {PRESETS.map((value) => (
              <button key={value} type="button" aria-pressed={strength === value} onClick={() => setStrength(value)}
                className={cn(SMALL_OUTLINE, strength === value && 'border-chosen bg-chosen-soft')}>
                {value.toFixed(2)}
              </button>
            ))}
          </div>
        </div>
        {size && times > LARGER && (
          <div data-working-size className="flex flex-col gap-1.5">
            <span className="text-xs text-muted-foreground">{t('Working resolution')}</span>
            <ToggleGroup label={t('Working resolution')} columns={2} value={worked} onValueChange={setChosen}
              items={[{ value: 'model', label: t('The model’s') }, { value: 'full', label: t('Full') }]} />
            <p className={cn('text-2xs leading-snug', worked === 'full' && times > MUCH_LARGER ? 'text-warning' : 'text-muted-foreground')}>
              {worked === 'model'
                ? t('Drawn at {0}, then brought back to {1}: whole and quick, but fine details come out softer.', small, `${size.width} × ${size.height}`)
                : times > MUCH_LARGER
                  ? t('Drawn at {0}, much larger than the model draws whole: things may come out twice, and it takes far more time and memory.', `${size.width} × ${size.height}`)
                  : t('Drawn at {0}, the picture’s own size.', `${size.width} × ${size.height}`)}
            </p>
          </div>
        )}
        {left.length > 0 && <p data-left-out className="text-2xs leading-snug text-warning">{t('Not used here from how the picture was made: {0}.', left.join(', '))}</p>}
        <div className="sticky -bottom-3.5 -mx-3.5 -mb-3.5 mt-auto flex flex-col gap-1.5 border-t bg-card p-3.5">
          {running && job && (
            <div className="flex h-9 shrink-0 items-center justify-between gap-2 rounded-[6px] border border-input pl-3 pr-1.5 text-sm tabular-nums">
              <span className="min-w-0 truncate">{job.state === 'waiting' ? t('Waiting') : t('Variant {0} of {1}', Math.min(job.done + 1, job.total), job.total)}</span>
              <button
                type="button"
                onClick={() => void useStore.getState().cancel(job.id)}
                className="h-[26px] shrink-0 rounded-md bg-secondary px-2.5 text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
              >
                {t('Cancel')}</button>
            </div>
          )}
          {/* One main button at a time: this one until there are variants, Keep in the top bar after. */}
          <div className="flex flex-col gap-1.5">
            <VariantsField className="justify-between" value={count} onChange={setCount} />
            <Button variant={variants.length ? 'secondary' : 'default'} className={cn('h-9 w-full', DISABLED)} onClick={() => void run()} disabled={!ready} title="Ctrl+Enter">
              {t('img2img · {0} {0|variant|variants}', count)}
            </Button>
          </div>
          {!prompt.trim() ? (
            <p className="text-2xs text-muted-foreground">{t('Write what the picture should show.')}</p>
          ) : (
            token && <p className="text-2xs text-muted-foreground">{t('img2img does not draw random styles.')}</p>
          )}
        </div>
      </ToolPanel>
    </div>
  )
}
