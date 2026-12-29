import { PersonStanding } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { ToolPanel } from '@/components/ToolPanel'
import { CanvasFrame, Compared } from '@/components/CanvasFrame'
import { LABEL, THUMB, VariantStrip } from '@/components/VariantStrip'
import { api } from '@/api'
import { EditModel } from '@/components/EditModel'
import { DISABLED } from '@/components/Shell'
import { Button } from '@/components/ui/button'
import { Field, SwitchField, TEXTAREA, ToggleGroup } from '@/components/ui/controls'
import { useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { useWork } from '@/lib/work'
import { cn } from '@/lib/utils'
import { WordsField } from '@/components/WordsField'
import { useVariants, VariantsField } from '@/components/Variants'
import { useStore } from '@/store'
import { t } from '@/lib/i18n'
import { useCanvasView } from '@/lib/canvasView'
import { useCompare } from '@/lib/compare'
import { usePictureSize } from '@/lib/pictureSize'
import { PoseShelf } from '@/stations/compose/PoseShelf'
import type { Picture } from '@/types'


function typing(target: EventTarget | null) {
  const element = target as HTMLElement | null
  return !!element && (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.tagName === 'SELECT')
}

/** Pictures of the tray to press; `badge` is the number of one that is chosen. */
function TrayThumbs({ label, pictures, badge, full, onPress }: { label: string; pictures: Picture[]; badge: (id: string) => number | '✓' | null; full?: boolean; onPress: (id: string) => void }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {pictures.map((entry, index) => {
        const number = badge(entry.id)
        return (
          <button
            key={entry.id}
            type="button"
            aria-label={t('Tray picture {0}', index + 1)}
            aria-pressed={number !== null}
            disabled={full && number === null}
            onClick={() => onPress(entry.id)}
            className={cn(THUMB, 'h-14 w-11 disabled:opacity-40', number !== null && 'ring-2 ring-chosen')}
          >
            <img src={api.imageUrl(entry.final || entry.id, 'thumb')} alt="" className="h-full w-full object-cover" />
            {number !== null && <span className={LABEL}>{number}</span>}
          </button>
        )
      })}
    </div>
  )
}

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
  // What one may ask for: each puts a line in the field, to be changed to what is wanted.
  const examples: [string, string][] = [
    [t('Lighting'), t('make it night, with the street lamps on')],
    [t('Background'), t('put the background on a beach at sunset')],
    [t('Clothes'), t('change the clothes to a red coat')],
    [t('Material'), t('make the floor polished marble')],
    [t('Style'), t('make it a watercolour painting')],
  ]
  const field = useRef<HTMLDivElement>(null)
  const insert = (line: string) => {
    setWords((now) => (now.trim() ? `${now.trimEnd()}\n${line}` : line))
    field.current?.querySelector('textarea')?.focus()
  }

  const [words, setWords] = useWork('instruct.words', '', '')
  const [model, setModel] = useState('')
  const [count, setCount] = useVariants('instruct')
  const [jobId, setJobId] = useWork<string | null>('instruct.job', source, null)
  const [asked, setAsked] = useWork('instruct.asked', source, 0)
  const [shown, setShown] = useWork<string | null>('instruct.shown', source, null)
  // Other pictures of the tray read beside the picture: picture 2 and 3 of the words.
  const [others, setOthers] = useWork<string[]>('instruct.others', fixing, [])
  const most = limits?.references ?? 0
  const besides = tray.filter((entry) => entry.id !== fixing)
  const chosenOthers = others.filter((id) => besides.some((entry) => entry.id === id))
  // A character sheet: one variant for each view (the words the app's server gives), then the
  // views laid side by side as a picture of its own.
  const [views, setViews] = useState<{ key: string; label: string; words: string }[]>([])
  const [sheetJob, setSheetJob] = useWork<string | null>('instruct.sheet', source, null)
  const [laying, setLaying] = useState(false)
  // The views left out of it, and whether the character's colours are laid under them.
  const [left, setLeft] = useState<string[]>([])
  const [palette, setPalette] = useState(true)
  const names: Record<string, string> = { front: t('From the front'), three_quarter: t('Three-quarter'), side: t('From the side'), back: t('From behind'), clothes: t('Clothes laid out') }
  const wanted = views.filter((one) => !left.includes(one.key))
  // The person of this picture in the clothes of one of the tray and the pose of another.
  const [clothes, setClothes] = useWork<string | null>('instruct.clothes', fixing, null)
  const [pose, setPose] = useWork<string | null>('instruct.pose', fixing, null)
  const [more, setMore] = useWork('instruct.more', '', '')
  const there = (id: string | null) => (besides.some((entry) => entry.id === id) ? id : null)
  // A ready pose, a reference card, in place of a picture's.
  const [readyPose, setReadyPose] = useWork<string | null>('instruct.ready', fixing, null)
  const [posing, setPosing] = useState(false)
  const poseCard = useStore((state) => state.refCards.find((card) => card.id === readyPose))
  const outfit = {
    ...(there(clothes) ? { clothes: clothes! } : {}),
    ...(there(pose) ? { pose: pose! } : poseCard ? { pose_ref: poseCard.id } : {}),
  }
  const dressable = Object.keys(outfit).length > 0
  // What is made: the picture changed by words, the person dressed and posed, or the character from each side.
  const [mode, setMode] = useWork<'change' | 'outfit' | 'sheet'>('instruct.mode', '', 'change')
  useEffect(() => {
    api.characterViews().then((answer) => setViews(answer.views)).catch(() => setViews([]))
  }, [])

  const job = jobs.find((entry) => entry.id === jobId)
  const running = job?.state === 'waiting' || job?.state === 'running'
  const variants = job?.pictures ?? []
  const chosen = models.includes(model) ? model : (models[0] ?? '')

  // The first variant made is put on show.
  useEffect(() => {
    if (variants.length && shown === null) setShown(variants[0])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [variants.length])

  const dressing = mode === 'outfit'
  const ready = !!source && (dressing ? dressable : words.trim().length > 0) && !!chosen && !running
  const sheetDone = !!sheetJob && sheetJob === jobId && job?.state === 'done' && variants.length >= 2

  const makeSheet = async () => {
    if (!source || !chosen || running || wanted.length < 2) return
    setShown(null)
    setAsked(wanted.length)
    const started = await useStore.getState().instruct(wanted[0].words, chosen, wanted.length, [], wanted.map((one) => one.words))
    setJobId(started)
    setSheetJob(started)
    if (started === null) setAsked(0)
  }

  const laySheet = async () => {
    setLaying(true)
    try {
      const made = await api.characterSheet(variants, palette)
      const colours = made.picture.params.palette
      useStore.setState({ tray: made.tray, notice: `${t('The character sheet is a picture of its own, in the tray.')}${colours?.length ? ` ${t('Its colours: {0}', colours.join(', '))}` : ''}` })
      setSheetJob(null)
    } catch (error) {
      useStore.setState({ error: error instanceof Error ? error.message : String(error) })
    } finally {
      setLaying(false)
    }
  }

  const sheet = mode === 'sheet' && views.length > 0
  const asking = useRef(false)
  const run = async () => {
    if (asking.current || !(sheet || ready)) return
    asking.current = true
    await (sheet ? makeSheet() : ask()).finally(() => (asking.current = false))
  }
  const ask = async () => {
    // The server throws away the variants not kept: the strip starts again.
    setShown(null)
    setAsked(count)
    const started = dressing
      ? await useStore.getState().instruct(more.trim(), chosen, count, undefined, undefined, outfit)
      : await useStore.getState().instruct(words.trim(), chosen, count, chosenOthers)
    setJobId(started)
    setSheetJob(null)
    if (started === null) setAsked(0) // it could not be asked for: the page says why
  }

  const keep = async () => {
    if (shown) await useStore.getState().promote(shown, t('changed'))
  }

  useUnkept(t('Change has unsaved variants'), variants.length || running ? `${jobId}:${shown ?? ''}` : '', { job: variants.length ? null : jobId })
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
    // `run` reads the state of this render: the listener is set anew with each.
  })

  const compare = useCompare(!!shown)
  // An edit model draws at a size of its own: the canvas takes that of what is shown.
  const size = usePictureSize(shown ?? source)
  const frame: [number, number] | undefined = size ? [size.width, size.height] : undefined
  const view = useCanvasView(size, { columns: compare.columns, grab: true })
  if (!fixing || !source) {
    return <p className="m-auto text-sm text-muted-foreground">{t('Pick a picture and send it here from the tray.')}</p>
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <CanvasFrame view={view} size={size} compare={compare} className="cursor-grab"
        strip={<VariantStrip source={source} job={job} asked={asked} shown={shown} onShow={setShown} />}>
        <Compared view={view} compare={compare} before={api.imageUrl(source, 'full')} after={shown && api.imageUrl(shown, 'full')} />
      </CanvasFrame>
      <ToolPanel aria-label={t('Change')} className="gap-3 overflow-y-auto p-3.5">
        <ToggleGroup
          label={t('What is made')}
          value={mode}
          onValueChange={setMode}
          columns={3}
          items={[
            { value: 'change', label: t('By words'), hint: t('Change the picture') },
            { value: 'outfit', label: t('Clothes, pose'), hint: t('The person of this picture in the clothes of one picture of the tray and the pose of another') },
            { value: 'sheet', label: t('Character sheet'), hint: t('The same character from each side, one variant per side, laid out side by side as one picture') },
          ]}
        />
        {sheet ? (
          <>
            <Field label={t('Views')} hint={t('Each is drawn as a variant of its own; then they are laid out as one picture.')}>
              <div role="group" aria-label={t('Views')} className="flex flex-wrap gap-1">
                {views.map((view) => (
                  <Button key={view.key} type="button" size="sm" variant="outline" aria-pressed={!left.includes(view.key)}
                    disabled={running} onClick={() => setLeft(left.includes(view.key) ? left.filter((one) => one !== view.key) : [...left, view.key])}>
                    {names[view.key] ?? view.label}
                  </Button>
                ))}
              </div>
            </Field>
            <SwitchField label={t('Colours of the character')} hint={t('Up to five main colours in a row under the views')} checked={palette} onChange={setPalette} />
          </>
        ) : dressing ? (
            <>
              <p className="text-xs leading-snug text-muted-foreground">{t('The face, the hair and the background stay those of this picture.')}</p>
              <Field label={t('Clothes from')}>
                <TrayThumbs label={t('Clothes from')} pictures={besides} badge={(id) => (id === clothes ? '✓' : null)} onPress={(id) => setClothes(id === clothes ? null : id)} />
                {!besides.length && <p className="text-xs leading-snug text-muted-foreground">{t('Put a picture with the clothes into the tray first: it is chosen here.')}</p>}
              </Field>
              <Field label={t('Pose from')} hint={t('Only the pose is read from the picture, as a skeleton: nobody else gets into yours.')}>
                <TrayThumbs label={t('Pose from')} pictures={besides} badge={(id) => (id === pose ? '✓' : null)} onPress={(id) => { setPose(id === pose ? null : id); setReadyPose(null) }} />
                <div className="flex items-center gap-2">
                  {poseCard && !there(pose) && <img src={api.referenceUrl(poseCard.id, 'thumb')} alt={poseCard.name} title={poseCard.name} className="h-14 w-11 rounded-md bg-black object-contain ring-2 ring-chosen" />}
                  <Button size="sm" variant="outline" onClick={() => setPosing(true)}><PersonStanding aria-hidden />{t('Ready poses')}</Button>
                </div>
              </Field>
              <Field label={t('Also')}>
                <WordsField className={TEXTAREA} aria-label={t('Also')} rows={2} value={more} spellCheck={false} placeholder={t('For example: without the hat')} onChange={setMore} />
              </Field>
              {posing && <PoseShelf skeleton size={frame} onClose={() => setPosing(false)} onMade={(id) => { setReadyPose(id); setPose(null) }} />}
            </>
        ) : (
          <div ref={field} className="flex flex-col gap-1.5">
            <Field label={t('What to change')} hint={t('Say it as you would to a person: what should be different, not the whole picture')}>
              <WordsField className={TEXTAREA}
                aria-label={t('What to change')}
                rows={4}
                value={words}
                spellCheck={false}
                placeholder={t('What should be different')}
                onChange={(text) => setWords(text)}
              />
            </Field>
            <div role="group" aria-label={t('Examples')} className="flex flex-wrap gap-1">
              {examples.map(([name, line]) => (
                <button
                  key={name}
                  type="button"
                  title={line}
                  onClick={() => insert(line)}
                  className="rounded-full border border-input px-2 py-0.5 text-2xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
                >
                  {name}</button>
              ))}
            </div>
          </div>
        )}
        {mode === 'change' && most > 0 && besides.length > 0 && models.length > 0 && (
          <Field
            label={t('Other pictures')}
            hint={t('The picture itself is picture 1. Pick up to {0} more from the tray and say in the prompt what to take from them: "put her in the room of picture 2".', most)}
          >
            <TrayThumbs label={t('Other pictures')} pictures={besides} full={chosenOthers.length >= most}
              badge={(id) => (chosenOthers.includes(id) ? chosenOthers.indexOf(id) + 2 : null)}
              onPress={(id) => setOthers(chosenOthers.includes(id) ? chosenOthers.filter((one) => one !== id) : [...chosenOthers, id])} />
          </Field>
        )}
        <EditModel models={models} value={chosen} onChange={setModel} />
        {dressing && !!chosen && !/klein.*9b/i.test(chosen) && <p className="text-2xs leading-snug text-warning">{t('FLUX.2 Klein 9B does this best. With other models the pose or the clothes are often missed.')}</p>}
        <p className="text-2xs leading-snug text-muted-foreground">
          {t('The model redraws the whole picture at about a million pixels. Areas you didn\'t ask to change should stay the same, but small details may shift.')}
        </p>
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
          {sheet ? (
            <Button variant={variants.length ? 'secondary' : 'default'} className={cn('h-9 w-full', DISABLED)} onClick={() => void makeSheet()} disabled={!source || !chosen || running || wanted.length < 2} title="Ctrl+Enter">
              {t('Character sheet · {0} views', wanted.length)}
            </Button>
          ) : (
            <div className="flex flex-col gap-1.5">
              <VariantsField className="justify-between" value={count} onChange={setCount} />
              <Button variant={variants.length ? 'secondary' : 'default'} className={cn('h-9 w-full', DISABLED)} onClick={() => void run()} disabled={!ready} title="Ctrl+Enter">
                {t('Change · {0} {0|variant|variants}', count)}
              </Button>
            </div>
          )}
          {sheet && wanted.length < 2 && <p className="text-2xs text-muted-foreground">{t('A sheet needs two views at least.')}</p>}
          {dressing && !dressable && <p className="text-2xs text-muted-foreground">{t('Choose a picture for the clothes, for the pose or for both.')}</p>}
          {mode === 'change' && !words.trim() && models.length > 0 && <p className="text-2xs text-muted-foreground">{t('Write what to change.')}</p>}
          {sheetDone && (
            <Button className="h-9 w-full shrink-0" onClick={() => void laySheet()} disabled={laying}>
              {laying ? t('Laying out…') : t('Lay the views out as one sheet')}
            </Button>
          )}
        </div>
      </ToolPanel>
    </div>
  )
}
