import { useEffect, useState } from 'react'

import { FittedPicture } from '@/components/FittedPicture'
import { api } from '@/api'
import { DISABLED } from '@/components/Shell'
import { Button } from '@/components/ui/button'
import { Field, Select, SliderField, Textarea } from '@/components/ui/controls'
import { useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import { t } from '@/lib/i18n'
import { useHoldKey } from '@/lib/holdKey'

const THUMB = 'relative h-20 w-[62px] shrink-0 overflow-hidden rounded-[5px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60'
const LABEL = 'absolute left-1 top-1 rounded bg-[hsl(var(--canvas)/0.85)] px-1 text-xs tabular-nums'
const QUIET =
  'h-8 rounded-md border border-input text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:text-muted-foreground disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground'

function typing(target: EventTarget | null) {
  const element = target as HTMLElement | null
  return !!element && (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.tagName === 'SELECT')
}

/** A model's name without its folder and kind: "flux-2-klein-4b". */
const plain = (name: string) => name.split(/[\\/]/).pop()!.replace(/\.(safetensors|gguf|ckpt|pt)$/i, '')

/** The Change tool of the Fix station: the picture changed as words say, as to a person ("make
 * it night"), by an edit model (FLUX.2 Klein, Qwen-Image-Edit, FLUX.1 Kontext) that reads the picture and draws it anew. A few
 * variants; the one kept takes the place of the picture in the tray, as Redraw's does. */
export function InstructStation() {
  const fixing = useStore((state) => state.fixing)
  const picture = useStore((state) => state.tray.find((entry) => entry.id === state.fixing))
  const limits = useStore((state) => state.options?.instruct)
  const jobs = useStore((state) => state.jobs)
  const tray = useStore((state) => state.tray)
  const source = picture ? picture.final || picture.id : null
  const models = limits?.models ?? []
  // What one may ask for, as examples under the field.
  const examples = [t('make it night, with the street lamps on'), t('turn her head to the left'), t('give him a red coat'), t('make it a watercolour painting')]

  const [words, setWords] = useState('')
  const [model, setModel] = useState('')
  const [count, setCount] = useState(limits?.count ?? 4)
  const [jobId, setJobId] = useState<string | null>(null)
  const [asked, setAsked] = useState(0)
  const [shown, setShown] = useState<string | null>(null)
  const [original, setOriginal] = useState(false)
  // Other pictures of the tray read beside the picture: picture 2 and 3 of the words.
  const [others, setOthers] = useState<string[]>([])
  const most = limits?.references ?? 0
  const besides = tray.filter((entry) => entry.id !== fixing)
  const chosenOthers = others.filter((id) => besides.some((entry) => entry.id === id))
  // A character sheet: one variant for each view (the words the app's server gives), then the
  // views laid side by side as a picture of its own.
  const [views, setViews] = useState<{ key: string; label: string; words: string }[]>([])
  const [sheetJob, setSheetJob] = useState<string | null>(null)
  const [laying, setLaying] = useState(false)
  useEffect(() => {
    api.characterViews().then((answer) => setViews(answer.views)).catch(() => setViews([]))
  }, [])

  const job = jobs.find((entry) => entry.id === jobId)
  const running = job?.state === 'waiting' || job?.state === 'running'
  const variants = job?.pictures ?? []
  const chosen = models.includes(model) ? model : (models[0] ?? '')

  // Another picture sent here, or a variant kept: nothing of the last one is shown.
  useEffect(() => {
    setShown(null)
    setJobId(null)
    setAsked(0)
  }, [source])

  // The first variant made is put on show.
  useEffect(() => {
    if (variants.length && shown === null) setShown(variants[0])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [variants.length])

  const ready = !!source && words.trim().length > 0 && !!chosen && !running
  const sheetDone = !!sheetJob && sheetJob === jobId && job?.state === 'done' && variants.length >= 2

  const makeSheet = async () => {
    if (!source || !chosen || running || !views.length) return
    setShown(null)
    setAsked(views.length)
    const started = await useStore.getState().instruct(views[0].words, chosen, views.length, chosenOthers, views.map((one) => one.words))
    setJobId(started)
    setSheetJob(started)
    if (started === null) setAsked(0)
  }

  const laySheet = async () => {
    setLaying(true)
    try {
      const made = await api.characterSheet(variants)
      useStore.setState({ tray: made.tray, notice: t('The character sheet is a picture of its own, in the tray.') })
      setSheetJob(null)
    } catch (error) {
      useStore.setState({ error: error instanceof Error ? error.message : String(error) })
    } finally {
      setLaying(false)
    }
  }

  const run = async () => {
    if (!ready) return
    // The server throws away the variants not kept: the strip starts again.
    setShown(null)
    setAsked(count)
    const started = await useStore.getState().instruct(words.trim(), chosen, count, chosenOthers)
    setJobId(started)
    setSheetJob(null)
    if (started === null) setAsked(0) // it could not be asked for: the page says why
  }

  const keep = async () => {
    if (shown) await useStore.getState().promote(shown, 'changed')
  }

  useUnkept(t('Change has variants you have not kept'), variants.length ? `${jobId}:${shown ?? ''}` : '')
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
  }, [ready, words, chosen, count, chosenOthers.join()])

  // `\` held shows the picture, as the button under it does.
  useHoldKey(setOriginal, !!shown)
  if (!fixing || !source) {
    return <p className="m-auto text-sm text-muted-foreground">{t('Pick a picture and send it here from the tray.')}</p>
  }
  const onShow = shown && !original ? shown : source
  const coming = running ? Math.max(0, (job?.total ?? asked) - variants.length) : 0

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="relative flex min-h-0 flex-1 items-center justify-center bg-canvas p-3">
          <FittedPicture src={api.imageUrl(onShow, 'full')} />
        </div>
        {asked > 0 && (
          <div className="flex h-[100px] shrink-0 items-center gap-2 overflow-x-auto border-t bg-background px-3">
            <button type="button" onClick={() => setShown(null)} className={cn(THUMB, shown === null && 'ring-2 ring-foreground')} title={t('The picture as it is')}>
              <img src={api.imageUrl(source, 'thumb')} alt="" className="h-full w-full object-cover" />
              <span className={LABEL}>{t('Picture')}</span>
            </button>
            {variants.map((id, index) => (
              <button
                key={id}
                type="button"
                aria-label={t('Variant {0}', index + 1)}
                aria-pressed={shown === id}
                onClick={() => setShown(id)}
                className={cn(THUMB, shown === id && 'ring-2 ring-foreground')}
              >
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
      <aside aria-label={t('Change')} className="scroll-thin flex w-80 shrink-0 flex-col gap-3 overflow-y-auto border-l bg-card p-3.5">
        <Field label={t('What to change')} hint={t('Say it as you would to a person: what should be different, not the whole picture')}>
          <Textarea
            aria-label={t('What to change')}
            rows={4}
            value={words}
            spellCheck={false}
            placeholder={t('make it night, with the street lamps on')}
            onChange={(event) => setWords(event.target.value)}
          />
        </Field>
        <div className="flex flex-wrap gap-1">
          {examples.map((example) => (
            <button
              key={example}
              type="button"
              onClick={() => setWords(example)}
              className="rounded-full border border-input px-2 py-0.5 text-[11px] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              {example}</button>
          ))}
        </div>
        {most > 0 && besides.length > 0 && models.length > 0 && (
          <Field
            label={t('Other pictures')}
            hint={t('The picture itself is picture 1. Pick up to {0} more from the tray and say in the words what to take from them: "put her in the room of picture 2".', most)}
          >
            <div role="group" aria-label={t('Other pictures')} className="flex flex-wrap gap-1.5">
              {besides.map((entry, index) => {
                const place = chosenOthers.indexOf(entry.id)
                const full = place < 0 && chosenOthers.length >= most
                return (
                  <button
                    key={entry.id}
                    type="button"
                    aria-label={t('Tray picture {0}', index + 1)}
                    aria-pressed={place >= 0}
                    disabled={full}
                    onClick={() => setOthers(place >= 0 ? chosenOthers.filter((id) => id !== entry.id) : [...chosenOthers, entry.id])}
                    className={cn(THUMB, 'h-14 w-11 disabled:opacity-40', place >= 0 && 'ring-2 ring-foreground')}
                  >
                    <img src={api.imageUrl(entry.final || entry.id, 'thumb')} alt="" className="h-full w-full object-cover" />
                    {place >= 0 && <span className={LABEL}>{place + 2}</span>}
                  </button>
                )
              })}
            </div>
          </Field>
        )}
        {models.length > 1 ? (
          <Field label={t('Edit model')}>
            <Select label={t('Edit model')} value={chosen} onValueChange={setModel} options={models} renderOption={plain} />
          </Field>
        ) : models.length === 1 ? (
          <p className="text-[11px] text-muted-foreground">{t('Edit model: {0}', plain(models[0]))}</p>
        ) : (
          <p role="note" className="text-xs leading-snug text-muted-foreground">
            {t('No edit model is on disk. Put FLUX.2 Klein, Qwen-Image-Edit or FLUX.1 Kontext with its text encoder and VAE into the model folders: the README lists the files.')}
          </p>
        )}
        <SliderField
          label={t('Variants')}
          hint={t('How many tries to choose from')}
          value={count}
          min={limits?.limits.count[0] ?? 1}
          max={limits?.limits.count[1] ?? 8}
          step={1}
          onChange={setCount}
        />
        <p className="text-[11px] leading-snug text-muted-foreground">
          {t('The model draws the whole picture anew from it, at about a million pixels; what you did not ask to change should stay, but small details may shift.')}
        </p>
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
          <Button variant={variants.length ? 'secondary' : 'default'} className={cn('h-9 w-full shrink-0', DISABLED)} onClick={() => void run()} disabled={!ready} title="Ctrl+Enter">
            {t('Change · {0} {0|variant|variants}', count)}
          </Button>
          {!words.trim() && models.length > 0 && <p className="text-[11px] text-muted-foreground">{t('Write what to change.')}</p>}
          {views.length > 0 && models.length > 0 && (
            <Button variant="outline" className="h-9 w-full shrink-0" onClick={() => void makeSheet()} disabled={!source || !chosen || running}
              title={t('The same character drawn from each side, one variant a side, then laid out side by side as one picture')}>
              {t('Character sheet · {0} views', views.length)}
            </Button>
          )}
          {sheetDone && (
            <Button className="h-9 w-full shrink-0" onClick={() => void laySheet()} disabled={laying}>
              {laying ? t('Laying out…') : t('Lay the views out as one sheet')}
            </Button>
          )}
        </div>
      </aside>
    </div>
  )
}
