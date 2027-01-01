import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDownUp, Grid3x3, PanelRight } from 'lucide-react'

import { api } from '@/api'
import { FOLD_WIDTH, useNarrow } from '@/components/FixPalette'
import { HintScope, HintNote } from '@/components/Hint'
import { ownJob } from '@/components/Queue'
import { DISABLED, TRAY_EMPTY, TRAY_FULL, active, jobLine } from '@/components/Shell'
import { TagDrop } from '@/components/TagDrop'
import { Button } from '@/components/ui/button'
import { SeedField } from '@/components/ui/number'
import { EmptyState } from '@/components/ui/empty'
import { WordsField } from '@/components/WordsField'
import { LORA_WEIGHTS, blocksProblem, lasting, numberProblem, paceOf, settingProblem, settingValue, valuesOfAxis } from '@/lib/axes'
import { useClosing } from '@/lib/closing'
import { t } from '@/lib/i18n'
import { settingsSentence } from '@/lib/loras'
import { lastSeedOf } from '@/lib/numbers'
import { listedOptions, samplingAxisName, samplingAxisProblem } from '@/lib/sampling'
import { cn } from '@/lib/utils'
import { useWork } from '@/lib/work'
import { familyOf, useStore, type AxisKey, type MatrixAsked } from '@/store'
import type { AxisForm, Composed, Options } from '@/types'

import { AxisField } from './AxisField'
import { PlotBlock, type Size } from './PlotBlock'
import { SelectedPicture } from './SelectedPicture'

const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-placeholder focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
const LINK = 'rounded text-xs text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
const ICON =
  'flex size-8 shrink-0 items-center justify-center rounded-md border border-input text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:border-input/50 disabled:text-disabled-foreground [&_svg]:size-4'

const SIZE_KEY = 'nyxdiffusion.compare.tiles'
/** Whether the picture last pressed is shown at the right; not chosen yet: where there is room for it. */
const SEEN_KEY = 'nyxdiffusion.compare.selected'
const storedSeen = () => {
  try {
    return window.localStorage.getItem(SEEN_KEY)
  } catch {
    return null
  }
}
const storedSize = (): Size => {
  try {
    return window.localStorage.getItem(SIZE_KEY) === 'large' ? 'large' : 'whole'
  } catch {
    return 'whole'
  }
}

const presetsOf = (options: Options) => (options.loraBlocks?.presets ?? []).map((preset) => preset.value)

/** What is wrong with the values of an axis, in one line; '' for nothing. */
function axisProblem(form: AxisForm, options: Options, family: string, kinds: string[]): string {
  if (form.kind === 'sampling') return samplingAxisProblem(form, options.sampling ?? [], listedOptions(options, family))
  if ((form.kind === 'lora' || form.kind === 'lora_blocks') && !form.lora) return form.kind === 'lora' ? t('Choose which LoRA’s weight changes.') : t('Choose which LoRA’s blocks change.')
  const values = valuesOfAxis(form)
  const kind = form.kind
  // With several checkpoints the server looks at all of them.
  if (kind === 'scheduler' && !kinds.includes('model') && options.sampledAs?.ownSchedule?.includes(family)) return t('This model has a schedule of its own: Schedule type changes nothing.')
  if (kind === 'sampler' || kind === 'scheduler') return values.map((value) => settingProblem(kind, value, options, kinds)).find(Boolean) ?? ''
  if (kind === 'model') return values.filter((value) => !options.models.includes(value)).map((value) => t('“{0}” is not here.', value))[0] ?? ''
  if (form.kind === 'lora_blocks') return values.map((value) => blocksProblem(value, presetsOf(options))).find(Boolean) ?? ''
  if (form.kind === 'replace' && values.length === 1) return t('Prompt S/R: enter the replacement text.')
  if (['cfg', 'guidance', 'steps', 'seed', 'lora'].includes(form.kind)) {
    const limits = form.kind === 'lora' ? LORA_WEIGHTS : (options.limits[form.kind] as [number, number] | undefined)
    return values.map((value) => numberProblem(value, limits, [], form.kind === 'steps' || form.kind === 'seed')).find(Boolean) ?? ''
  }
  return ''
}

/** Whether two axes would change the same thing (axes.py `same`). */
function sameThing(one: AxisForm, other: AxisForm): boolean {
  if (one.kind !== other.kind || one.kind === 'text') return false
  if (one.kind === 'replace') return valuesOfAxis(one)[0] === valuesOfAxis(other)[0]
  if (one.kind === 'lora' || one.kind === 'lora_blocks') return (one.lora ?? '') === (other.lora ?? '')
  if (one.kind === 'sampling') return (one.which ?? 'one') === (other.which ?? 'one') && (one.which === 'several' || ((one.option ?? '') === (other.option ?? '') && (one.setting ?? '') === (other.setting ?? '')))
  return true
}

const AXES: { key: AxisKey; label: string }[] = [
  { key: 'axisX', label: t('X axis') },
  { key: 'axisY', label: t('Y axis') },
  { key: 'axisZ', label: t('Z axis') },
]

/** The X/Y/Z plot: pictures on one seed that differ from each other only by their place on one
 * to three named axes. */
export function CompareStation() {
  const request = useStore((state) => state.request)
  const options = useStore((state) => state.options)
  const sheets = useStore((state) => state.sheets)
  const jobs = useStore((state) => state.jobs)
  const asked = useStore((state) => state.matrixAsked)
  const axisX = useStore((state) => state.axisX)
  const axisY = useStore((state) => state.axisY)
  const axisZ = useStore((state) => state.axisZ)
  const cleared = useStore((state) => state.clearedSheets)
  const { makeMatrix, goTo, cancel, setRequest, swapAxes } = useStore.getState()
  const [composed, setComposed] = useState<Composed | null>(null)
  const [size, setSize] = useState<Size>(storedSize)
  const [keys, setKeys] = useState(false)
  const [seen, setSeen] = useWork('plot:seen', '', '')
  const [seenShown, setSeenShown] = useState(storedSeen)
  const narrow = useNarrow(FOLD_WIDTH)
  const beside = seenShown === null ? !narrow : seenShown === '1'
  // The form as it was when the last plot was asked for: its preview is not shown again.
  const [last, setLast] = useWork('plot:last', '', '')
  const keysInside = useRef<HTMLSpanElement>(null)
  useClosing(keys, () => setKeys(false), keysInside)
  // The room the sheets have, for the size of the tiles.
  const area = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState({ width: 0, height: 0 })
  const ready = !!request && !!options
  useLayoutEffect(() => {
    const element = area.current
    if (!element) return
    // The height is counted as if the tray were full: see TRAY_FULL.
    const measure = () => {
      const tray = document.querySelector('footer')?.getBoundingClientRect().height ?? TRAY_FULL
      setRoom({ width: element.clientWidth, height: element.clientHeight - (tray < TRAY_FULL ? TRAY_FULL - TRAY_EMPTY : 0) })
    }
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(element)
    return () => watch.disconnect()
  }, [ready])

  const prompt = request?.prompt ?? ''
  const negative = request?.negative ?? ''
  const cardsKey = (request?.cards ?? []).map((card) => `${card.source}\n${card.name}`).join('\n\n')
  useEffect(() => {
    let live = true
    void api
      .compose(prompt, negative, request?.cards ?? [])
      .then((answer) => {
        if (live) setComposed(answer)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prompt, negative, cardsKey])

  if (!request || !options) return null
  const used = composed?.used ?? []
  const categories = Array.from(new Set(used.map((card) => card.category))).map((name) => ({ name, count: used.filter((card) => card.category === name).length }))
  const cardTitles = (category: string) => used.filter((card) => card.category === category).map((card) => card.title)
  const allTitles = used.map((card) => card.title)
  const family = familyOf({ request, options })
  const listed = listedOptions(options, family)

  /** An axis as the plot will head it: its name and its values. */
  const headed = (form: AxisForm): { name: string; values: string[] } => {
    if (form.kind.startsWith('cards:')) {
      const category = form.kind.slice('cards:'.length)
      return { name: category, values: cardTitles(category) }
    }
    if (form.kind === 'without') return { name: 'Styles left out', values: allTitles.length > 1 ? ['All styles', ...allTitles.map((title) => `Without ${title}`)] : [] }
    // A preset is headed in the page's words, as the sheet will be.
    // A name of A1111's and the one it has here are one sampler.
    const given = valuesOfAxis(form)
    const made = form.kind === 'sampler' || form.kind === 'scheduler' ? [...new Set(given.map((line) => settingValue(form.kind as 'sampler', line, options)))] : given
    const values = made.map((line) => (form.kind === 'lora_blocks' ? (options.loraBlocks?.presets.find((preset) => preset.value === line.toUpperCase())?.label ?? line) : line))
    const name =
      form.kind === 'lora'
        ? `LoRA ${form.lora ?? ''}`
        : form.kind === 'lora_blocks'
          ? `Blocks of ${form.lora ?? ''}`
          : form.kind === 'sampling'
            ? samplingAxisName(form, listed)
            : ({ text: 'Text', replace: 'Prompt S/R', emotions: 'Emotion', seed: 'Seed', cfg: 'CFG', guidance: 'Distilled CFG', steps: 'Steps', sampler: 'Sampler', scheduler: 'Schedule type', model: 'Checkpoint' }[form.kind] ?? form.kind)
    return { name, values }
  }
  const forms = [axisX, axisY, axisZ].filter((form) => form.kind !== 'none')
  // An axis between two that is set to nothing is passed over, as the server does.
  const [x, y, z] = forms.map(headed)
  const shape: MatrixAsked = {
    across: x?.values.length ?? 0,
    down: y?.values.length ?? 0,
    deep: z?.values.length ?? 0,
    xname: x?.name ?? '',
    xs: x?.values ?? [],
    yname: y?.name ?? '',
    ys: y?.values ?? [],
    zname: z?.name ?? '',
    zs: z?.values ?? [],
    width: request.width,
    height: request.height,
  }
  const counts = forms.map((form) => headed(form).values.length)
  const total = counts.length ? counts.reduce((all, one) => all * one, 1) : 0
  const empty = [axisX, axisY, axisZ].findIndex((form) => form.kind !== 'none' && headed(form).values.length === 0)
  const twice = forms.some((form, index) => forms.slice(index + 1).some((other) => sameThing(form, other)))
  // What is wrong with the axes; the words may still be missing.
  const wrong =
    forms.map((form) => axisProblem(form, options, family, forms.map((one) => one.kind))).find(Boolean) ||
    (total > 0 && twice
      ? t('Two axes use the same setting. Change one.')
      : counts.some((count) => count > options.axes.values)
        ? t('An axis has {0} values at most.', options.axes.values)
        : total > options.axes.cells
          ? t('That is {0} pictures; an X/Y/Z plot has {1} at most.', total, options.axes.cells)
          : '')
  const problem =
    wrong || (!composed?.prompt.trim() && !forms.some((form) => form.kind === 'text') ? t('Write a prompt or choose styles.') : empty >= 0 ? t('{0}: add a value.', AXES[empty].label) : '')
  const every = sheets.filter((sheet) => sheet.pictures[0]?.params.matrix)
  const matrices = every.filter((sheet) => !cleared.includes(sheet.id))
  const off = every.filter((sheet) => cleared.includes(sheet.id)).map((sheet) => sheet.id)
  const seenSheet = matrices.find((sheet) => sheet.pictures.some((picture) => picture.id === seen))
  const seenPicture = seenSheet?.pictures.find((picture) => picture.id === seen)
  const foundPicture = seenSheet && seenPicture ? { sheet: seenSheet, picture: seenPicture } : null
  const known = new Set(sheets.map((sheet) => sheet.id))
  // Asked for and not begun: the sheet stands at the top at once, with a dashed cell for every picture.
  const coming = active(jobs)
    .filter((job) => job.kind === 'matrix' && job.sheet && !known.has(job.sheet) && asked[job.sheet])
    .reverse()
  // This station's own: a film or a batch of another one is in the queue of the top bar.
  const job = ownJob(jobs, (one) => one.kind === 'matrix' && !one.tries)
  const waiting = active(jobs).filter((one) => one.state === 'waiting' && one.id !== job?.id).length
  const form = JSON.stringify([axisX, axisY, axisZ, request.width, request.height])
  const preview = total > 0 && !wrong && form !== last
  // What the run takes, by the pictures made lately. Steps on an axis: the mean of them.
  const stepsAxis = forms.find((one) => one.kind === 'steps')
  const steps = stepsAxis ? valuesOfAxis(stepsAxis).reduce((all, one) => all + Number(one), 0) / Math.max(1, valuesOfAxis(stepsAxis).length) : request.steps
  const seconds = total * paceOf(sheets) * ((request.width * request.height * steps) / 1e6)
  const lastSeed = lastSeedOf(sheets) ?? matrices[0]?.pictures[0]?.params.seed
  const choose = (next: Size) => {
    try {
      window.localStorage.setItem(SIZE_KEY, next)
    } catch {
      // Without storage the choice lasts until the page is loaded anew.
    }
    setSize(next)
  }
  /** At the right of the newest plot's heading: the size of the tiles, and the keys. */
  const tools = (
    <>
      <span role="group" aria-label={t('Size of the tiles')} className="flex rounded-md bg-secondary p-0.5">
        {(['whole', 'large'] as Size[]).map((entry) => (
          <button
            key={entry}
            type="button"
            aria-pressed={size === entry}
            title={entry === 'whole' ? t('The whole plot in view at once') : t('Tiles as wide as the columns allow; the plot scrolls')}
            onClick={() => choose(entry)}
            className={cn('h-6 rounded px-2 text-xs outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring', size === entry ? 'bg-background text-foreground' : 'text-muted-foreground hover:text-foreground')}
          >
            {entry === 'whole' ? t('Whole plot') : t('Large')}
          </button>
        ))}
      </span>
      <button
        type="button"
        aria-label={t('Selected picture')}
        aria-pressed={beside}
        title={t('Show the selected picture and its settings at the right')}
        onClick={() => {
          const next = beside ? '0' : '1'
          try {
            window.localStorage.setItem(SEEN_KEY, next)
          } catch {
            // Without storage the choice lasts until the page is loaded anew.
          }
          setSeenShown(next)
        }}
        className={cn('flex size-7 items-center justify-center rounded-md border border-input text-muted-foreground outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring', beside && 'bg-accent text-foreground')}
      >
        <PanelRight className="size-3.5" aria-hidden />
      </button>
      <span ref={keysInside} className="relative flex">
        <button
          type="button"
          aria-label={t('Keys')}
          aria-expanded={keys}
          title={t('Keyboard shortcuts')}
          onClick={() => setKeys(!keys)}
          className={cn('flex size-7 items-center justify-center rounded-md border border-input text-xs text-muted-foreground outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring', keys && 'bg-accent')}
        >
          ?
        </button>
        {keys && (
          <p role="dialog" aria-label={t('Keys')} className="absolute right-0 top-full z-30 mt-1 w-[340px] rounded-lg border bg-card p-3 text-xs leading-relaxed text-muted-foreground shadow-lg">
            {t('Click or Space picks · A applies its settings · X rejects · V or a double click opens large, and C there keeps a picture beside the next')}
          </p>
        )}
      </span>
    </>
  )
  const shown = [
    ...(preview ? [{ id: 'preview', sheet: { id: 'preview', created: 0, pictures: [] }, shape, preview: true }] : []),
    ...coming.map((entry) => ({ id: entry.sheet, sheet: { id: entry.sheet, created: 0, pictures: [] }, shape: asked[entry.sheet], preview: false })),
    ...matrices.map((sheet) => ({ id: sheet.id, sheet, shape: undefined, preview: false })),
  ]

  const back = off.length > 0 && (
    <button type="button" className={cn(LINK, 'mt-4 self-center underline')} onClick={() => useStore.getState().showCleared(off)}>
      {t('Show the {0} cleared {0|batch|batches} again', off.length)}
    </button>
  )

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <HintScope>
        <aside className="flex w-80 shrink-0 flex-col border-r bg-card">
          <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
            <div className="flex flex-col gap-1">
              <div className="flex items-baseline gap-3">
                <label htmlFor="plot-prompt" className="mr-auto text-sm font-medium">
                  {t('Prompt')}
                </label>
                <button type="button" className={LINK} title={t('Choose styles on Generate')} onClick={() => goTo('compose')}>
                  {used.length ? t('Styles ({0})', used.length) : t('Styles')}
                </button>
                <button type="button" className={LINK} title={settingsSentence(request, options.model ?? '', 0)} onClick={() => useStore.getState().showResults()}>
                  {t('Settings')}
                </button>
              </div>
              <TagDrop>
                <WordsField
                  id="plot-prompt"
                  rows={3}
                  className={AREA}
                  value={request.prompt}
                  side="prompt"
                  cards
                  spellCheck={false}
                  placeholder={t('Tags or a sentence: who, how many, what is happening')}
                  onChange={(text) => setRequest({ prompt: text })}
                  onBlur={() => useStore.getState().takeTags()}
                />
              </TagDrop>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="plot-negative" className="text-sm font-medium">
                {t('Negative prompt')}
              </label>
              <WordsField id="plot-negative" rows={2} className={AREA} side="negative" value={request.negative} spellCheck={false} onChange={(text) => setRequest({ negative: text })} />
            </div>
            {AXES.map(({ key, label }, index) => (
              <div key={key} className="flex flex-col gap-3">
                {index > 0 && (
                  <div className="flex items-center gap-2">
                    <span aria-hidden className="h-px flex-1 bg-border" />
                    <button type="button" aria-label={t('Swap {0} and {1}', AXES[index - 1].label, label)} title={t('Swap {0} and {1}', AXES[index - 1].label, label)} className={cn(ICON, 'size-7')} onClick={() => swapAxes(AXES[index - 1].key, key)}>
                      <ArrowDownUp aria-hidden />
                    </button>
                    <span aria-hidden className="h-px flex-1 bg-border" />
                  </div>
                )}
                <AxisField which={key} label={label} optional={index > 0 || axisX.kind === 'none'} categories={categories} cardTitles={cardTitles} allTitles={allTitles} />
              </div>
            ))}
            <div className="flex flex-col gap-1 border-t pt-3">
              <span className="text-xs text-muted-foreground">{t('Seed')}</span>
              <SeedField value={request.seed} last={lastSeed} onChange={(seed) => setRequest({ seed })} />
            </div>
          </div>
          <div className="flex shrink-0 flex-col gap-2 border-t p-3">
            {total > 0 && !wrong && (
              <p data-estimate className="text-xs tabular-nums text-muted-foreground">
                {[`${counts.join(' × ')}`, t('{0} {0|picture|pictures}', total), `${request.width} × ${request.height}`, seconds > 0 ? t('about {0}', lasting(seconds)) : ''].filter(Boolean).join(' · ')}
              </p>
            )}
            {/* A plot can be asked for while a job runs: it waits its turn. */}
            <Button
              size="run"
              className={cn('shrink-0', DISABLED)}
              disabled={!!problem}
              onClick={() => {
                setLast(form)
                void makeMatrix(shape)
              }}
            >
              {total > 0 && !wrong ? t('Generate {0} {0|picture|pictures}', total) : t('Generate pictures')}
            </Button>
            {problem && <p className="text-xs leading-snug text-muted-foreground">{problem}</p>}
            {job && (
              <div className="flex h-9 shrink-0 items-center justify-between gap-2 rounded-[6px] border border-input pl-3 pr-1.5 text-sm tabular-nums">
                <span className="min-w-0 truncate">
                  {jobLine(job, jobs)}
                  {waiting > 0 && (
                    <span className="text-muted-foreground"> · {t('{0} waiting', waiting)}</span>
                  )}
                </span>
                <button type="button" onClick={() => void (job.state === 'waiting' ? useStore.getState().dropWaiting([job.id]) : cancel(job.id))} className="h-[26px] shrink-0 rounded-md bg-secondary px-2.5 text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
                  {t('Cancel')}
                </button>
              </div>
            )}
          </div>
          <HintNote />
        </aside>
      </HintScope>
      <main className="relative flex min-w-0 flex-1 flex-col">
        <div ref={area} className="flex min-h-0 flex-1 flex-col">
          {shown.length === 0 ? (
            <EmptyState icon={Grid3x3} title={t('Compare settings on one seed')} action={back || undefined}>
              {t('Choose what changes along X and add its values: the plot shows here before it is made.')}
            </EmptyState>
          ) : (
            <div className="scroll-thin flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-4 [&>section+section]:mt-6">
              {/* Room above the first plot that scrolls away, so the headings that stick reach the very top. */}
              <div aria-hidden className="h-2 shrink-0" />
              {shown.map((entry, index) => (
                <PlotBlock key={entry.id} sheet={entry.sheet} shape={entry.shape} preview={entry.preview} room={room} size={size} tools={index === 0 ? tools : undefined} seen={beside ? seen : undefined} onSee={setSeen} />
              ))}
              {back}
            </div>
          )}
        </div>
      </main>
      {beside && shown.length > 0 && <SelectedPicture found={foundPicture} />}
    </div>
  )
}
