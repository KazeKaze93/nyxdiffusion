import { useEffect, useState } from 'react'

import { FittedPicture } from '@/components/FittedPicture'
import { api } from '@/api'
import { Labeled } from '@/components/Sheet'
import { DISABLED } from '@/components/Shell'
import { Button } from '@/components/ui/button'
import { Slider } from '@/components/ui/controls'
import { cardTitle, tokensOf } from '@/lib/tokens'
import { useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Picture } from '@/types'
import { t } from '@/lib/i18n'
import { useHoldKey } from '@/lib/holdKey'

const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/60'
const THUMB = 'relative h-20 w-[62px] shrink-0 overflow-hidden rounded-[5px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60'
const LABEL = 'absolute left-1 top-1 rounded bg-[hsl(var(--canvas)/0.85)] px-1 text-xs tabular-nums'
const QUIET =
  'h-8 rounded-md border border-input text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:text-muted-foreground disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground'

function typing(target: EventTarget | null) {
  const element = target as HTMLElement | null
  return !!element && (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.tagName === 'SELECT')
}

/** The words a picture was made with as they were written: apart from its cards when the form
 * said so, else the whole prompt; LoRA tags included either way. */
const ownWords = (picture: Picture | undefined) => picture?.params.own?.prompt ?? picture?.params.prompt ?? ''

/** Whether its own words hold a {sg:...} or {sgd:...} token: Redraw goes over this picture, so its
 * field then starts from the words as drawn for it (the prompt, tokens already resolved). */
const drewCards = (picture: Picture | undefined) => tokensOf(ownWords(picture)).length > 0

/** The words Redraw's field starts from, and goes back to. */
const startWords = (picture: Picture | undefined) => (drewCards(picture) ? (picture?.params.prompt ?? '') : ownWords(picture))

/** The cards drawn for a picture in one line: up to three, then how many more. */
function drawnLine(picture: Picture | undefined) {
  const drawn = picture?.params.drawn ?? []
  const named = drawn.slice(0, 3).map((card) => `${card.category} → ${cardTitle(card.name)}`)
  return t('Its cards as drawn for it: {0}{1}.', named.join(', '), drawn.length > 3 ? ` and ${drawn.length - 3} more` : '')
}

function Range({
  label,
  hint,
  value,
  min,
  max,
  step,
  show,
  onChange,
}: {
  label: string
  hint: string
  value: number
  min: number
  max: number
  step: number
  show: string
  onChange: (value: number) => void
}) {
  return (
    <Labeled label={label} hint={hint}>
      {(id) => (
        <div className="flex items-center gap-2">
          <Slider
            id={id}
            label={label}
            className="min-w-0 flex-1"
            min={min}
            max={max}
            step={step}
            value={[value]}
            onValueChange={([next]) => onChange(next)}
          />
          <span className="w-12 text-right text-xs tabular-nums text-muted-foreground">{show}</span>
        </div>
      )}
    </Labeled>
  )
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

  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [prompt, setPrompt] = useState(own)
  const [strength, setStrength] = useState(limits?.strength ?? 0.5)
  const [count, setCount] = useState(limits?.count ?? 4)
  const [jobId, setJobId] = useState<string | null>(null)
  // How many variants the last press asked for; 0 before the first. The strip stands from then on.
  const [asked, setAsked] = useState(0)
  const [shown, setShown] = useState<string | null>(null) // a variant on show, or null for the picture
  const [original, setOriginal] = useState(false) // held: the picture instead of the variant

  const job = jobs.find((entry) => entry.id === jobId)
  const running = job?.state === 'waiting' || job?.state === 'running'
  const variants = job?.pictures ?? []

  // Another picture sent here, or a variant kept: its own size and words, nothing of the last one.
  useEffect(() => {
    setSize(null)
    setShown(null)
    setJobId(null)
    setAsked(0)
    setPrompt(startWords(useStore.getState().tray.find((entry) => entry.id === useStore.getState().fixing)))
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

  const run = async () => {
    if (!ready) return
    // The server throws away the variants not kept: the strip starts again.
    setShown(null)
    setAsked(count)
    const started = await useStore.getState().redraw(prompt, strength, count)
    setJobId(started)
    if (started === null) setAsked(0) // it could not be asked for: the page says why
  }

  const keep = async () => {
    if (shown) await useStore.getState().promote(shown, 'redrawn')
  }

  // Variants made and none kept yet: leaving the page asks first.
  useUnkept(t('Redraw has variants you have not kept'), variants.length ? `${jobId}:${shown ?? ''}` : '')
  useToolBar({
    seed: String(picture?.params.seed ?? ''),
    size: useVersionSize(picture, picture?.final),
    keep: () => void keep(),
    canKeep: !!shown && !running,
    keepHint: t('Keep the variant on show: it takes the place of this picture in the tray'),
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
  }, [ready, prompt, strength, count])

  // `\` held shows the picture, as the button under it does.
  useHoldKey(setOriginal, !!shown)
  if (!fixing || !source) {
    return <p className="m-auto text-sm text-muted-foreground">{t('Pick a picture and send it here from the tray.')}</p>
  }
  const onShow = shown && !original ? shown : source
  // The places of the variants still to come, while the job runs.
  const coming = running ? Math.max(0, (job?.total ?? asked) - variants.length) : 0

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="relative flex min-h-0 flex-1 items-center justify-center bg-canvas p-3">
          {size ? (
            <FittedPicture src={api.imageUrl(onShow, 'full')} />
          ) : (
            <p className="text-sm text-muted-foreground">{t('Opening the picture…')}</p>
          )}
        </div>
        {asked > 0 && (
          <div className="flex h-[100px] shrink-0 items-center gap-2 overflow-x-auto border-t bg-background px-3">
            <button type="button" onClick={() => setShown(null)} className={cn(THUMB, shown === null && 'ring-2 ring-foreground')} title={t('The picture as it is')}>
              <img src={api.imageUrl(source, 'thumb')} alt="" className="h-full w-full object-cover" />
              <span className={LABEL}>{t('Picture')}</span>
            </button>
            {variants.map((id, index) => (
              <button key={id} type="button" onClick={() => setShown(id)} className={cn(THUMB, shown === id && 'ring-2 ring-foreground')}>
                <img src={api.imageUrl(id, 'thumb')} alt="" className="h-full w-full object-cover" />
                <span className={LABEL}>{index + 1}</span>
              </button>
            ))}
            {Array.from({ length: coming }, (_, place) => (
              <div
                key={`coming-${place}`}
                className="flex h-20 w-[62px] shrink-0 items-center justify-center rounded-[5px] border border-dashed border-input text-xs tabular-nums text-muted-foreground"
              >
                {variants.length + place + 1}
              </div>
            ))}
            <button
              type="button"
              disabled={!shown}
              title={t('Or hold the \\ key')}
              onPointerDown={() => setOriginal(true)}
              onPointerUp={() => setOriginal(false)}
              onPointerLeave={() => setOriginal(false)}
              className={cn(QUIET, 'ml-2 shrink-0 px-3')}
            >
              {t('Hold to see the picture')}</button>
          </div>
        )}
      </div>
      <aside className="scroll-thin flex w-80 shrink-0 flex-col gap-3 overflow-y-auto border-l bg-card p-3.5">
        <Labeled label={t('What the picture should show')} hint={t('The words of the whole picture: change the light, the colours, or the scene')}>
          {(id) => (
            <div className="flex flex-col gap-1">
              <textarea id={id} rows={4} className={AREA} value={prompt} spellCheck={false} onChange={(event) => setPrompt(event.target.value)} />
              {token && <p className="text-xs leading-snug text-destructive">{t('Redraw does not draw cards: write the card’s words in place of')}{' '}{token}.</p>}
              <p className="flex flex-wrap items-baseline justify-between gap-x-2 text-[11px] text-muted-foreground">
                <span className="break-words">{fromDrawn && picture?.params.drawn?.length ? drawnLine(picture) : t('Starts as the picture’s own words.')}</span>
                {prompt !== own && (
                  <button type="button" onClick={() => setPrompt(own)} className="underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
                    {t('Back to its own words')}</button>
                )}
              </p>
            </div>
          )}
        </Labeled>
        <div className="flex flex-col gap-1">
          <Range
            label={t('Strength')}
            hint={t('Low keeps the picture and changes its light and colours; high draws the scene anew by the words')}
            value={strength}
            min={limits?.limits.strength[0] ?? 0.1}
            max={limits?.limits.strength[1] ?? 1}
            step={0.05}
            show={strength.toFixed(2)}
            onChange={setStrength}
          />
          <p className="text-[11px] leading-snug text-muted-foreground">{t('0.4 keeps the picture with new light and colours; 0.75 redraws the scene by the words.')}</p>
        </div>
        <Range
          label={t('Variants')}
          hint={t('How many tries to choose from')}
          value={count}
          min={limits?.limits.count[0] ?? 1}
          max={limits?.limits.count[1] ?? 8}
          step={1}
          show={String(count)}
          onChange={setCount}
        />
        <p className="text-[11px] leading-snug text-muted-foreground">{t('Its regions, references and guides are left out; its sampling options and checkpoint mix go on.')}</p>
        <div className="sticky -bottom-3.5 -mx-3.5 -mb-3.5 mt-auto flex flex-col gap-1.5 border-t bg-card p-3.5">
          {running && job && (
            <div className="flex h-9 shrink-0 items-center justify-between gap-2 rounded-[6px] border border-input pl-3 pr-1.5 text-[13px] tabular-nums">
              <span className="min-w-0 truncate">{job.state === 'waiting' ? t('Waiting') : t('Variant {0} of {1}', Math.min(job.done + 1, job.total), job.total)}</span>
              <button
                type="button"
                onClick={() => void useStore.getState().cancel(job.id)}
                className="h-[26px] shrink-0 rounded-md bg-secondary px-2.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
              >
                {t('Cancel')}</button>
            </div>
          )}
          {/* One main button at a time: this one until there are variants, Keep in the top bar after. */}
          <Button variant={variants.length ? 'secondary' : 'default'} className={cn('h-9 w-full shrink-0', DISABLED)} onClick={() => void run()} disabled={!ready} title="Ctrl+Enter">
            {t('Redraw · {0} {0|variant|variants}', count)}
          </Button>
          {!prompt.trim() ? (
            <p className="text-[11px] text-muted-foreground">{t('Write what the picture should show.')}</p>
          ) : (
            token && <p className="text-[11px] text-muted-foreground">{t('Redraw does not draw cards.')}</p>
          )}
        </div>
      </aside>
    </div>
  )
}
