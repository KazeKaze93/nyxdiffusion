import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

import { api } from '@/api'
import { CardMark, useCardMarks } from '@/components/CardMark'
import { Button } from '@/components/ui/button'
import { FIELD, Labeled, Tile } from '@/components/Sheet'
import { HintScope, HintStrip } from '@/components/Hint'
import { ToggleGroup } from '@/components/ui/controls'
import { axisChoice, listedOptions, numberSettings, samplingAxisName, samplingAxisProblem } from '@/lib/sampling'
import { DISABLED, ProgressLine, TRAY_EMPTY, TRAY_FULL, active, jobLine } from '@/components/Shell'
import { useClosing } from '@/lib/closing'
import { cn } from '@/lib/utils'
import { familyOf, sendable, useStore, type MatrixAsked } from '@/store'
import type { AxisForm, CardRef, Composed, SamplingOption, Sheet } from '@/types'
import { t } from '@/lib/i18n'

const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/60'

const HINTS: Record<string, string> = {
  text: t('Words for one column on each line. A line with only - adds nothing: the picture to compare the others with.'),
  emotions: t('One emotion on each line. Those it knows are put into the words with what draws them; any other line goes in as written. The seed, the words and the cards keep the character.'),
  cfg: t('One CFG value on each line.'),
  steps: t('One number of steps on each line.'),
  sampler: t('One sampler on each line, by its name.'),
  lora: t('From −2 to 3. 0 is the picture without it. 12 at most.'),
  lora_blocks:
    t('ALL is all of it, NOSTYLE without its style, STYLE its style only, NONE the picture without it; or block weights as sd-webui-lora-block-weight writes them.'),
}
const SAMPLES: Record<string, string> = {
  text: 'from above\nfrom below\nfrom side\n-',
  emotions: 'happy\nsad\nangry\nsurprised',
  cfg: '3\n5\n7',
  steps: '15\n25\n40',
  lora: '0\n0.4\n0.8\n1.2',
  lora_blocks: t('ALL\nNOSTYLE\nSTYLE'),
}

/** No names: one array, so a selector gives the same thing each time. */
const NO_NAMES: string[] = []
const NO_OPTIONS: SamplingOption[] = []

const KIND_LABELS: Record<string, string> = {
  none: t('None: one row'),
  text: t('Words added'),
  without: t('Each card left out in turn'),
  emotions: t('Emotions of one character'),
  cfg: 'CFG',
  steps: t('Steps'),
  sampler: t('Sampler'),
  lora: t('LoRA weight'),
  lora_blocks: t('LoRA blocks'),
  sampling: t('Sampling option'),
}

/** The sampling options this model and host can take. */
function useListed() {
  const options = useStore((state) => state.options)
  const family = useStore(familyOf)
  return listedOptions(options, family)
}

/** The fields of a sampling axis (handoff 15c §5): one option at several values, or several options side by side. */
function SamplingAxis({ which, label }: { which: 'axisX' | 'axisY'; label: string }) {
  const form = useStore((state) => state[which])
  const all = useStore((state) => state.options?.sampling) ?? NO_OPTIONS
  const setAxis = useStore((state) => state.setAxis)
  const listed = useListed()
  const several = form.which === 'several'
  const { option, setting } = axisChoice(listed, form.option, form.setting)
  const numbers = numberSettings(option)
  const problem = samplingAxisProblem(form, all, listed)
  const small = 'text-xs text-muted-foreground'
  return (
    <div className="flex flex-col gap-1.5">
      <span className={small}>{t('Which')}</span>
      <ToggleGroup<'one' | 'several'>
        value={several ? 'several' : 'one'}
        onValueChange={(value) => setAxis(which, { which: value })}
        items={[
          { value: 'one', label: t('One option') },
          { value: 'several', label: t('Several options') },
        ]}
        className="self-start"
      />
      {!several && (
        <>
          <label className={cn(small, 'flex flex-col gap-1')}>
            {t('Option')}<select aria-label={t('Option')} className={cn(FIELD, 'text-foreground')} value={option?.name ?? ''} onChange={(event) => setAxis(which, { option: event.target.value, setting: '' })}>
              {listed.map((entry) => (
                <option key={entry.name} value={entry.name}>
                  {entry.label}
                </option>
              ))}
            </select>
          </label>
          {numbers.length > 0 && (
            <label className={cn(small, 'flex flex-col gap-1')}>
              {t('Setting')}<select aria-label={t('Setting')} className={cn(FIELD, 'text-foreground')} value={setting?.key ?? ''} onChange={(event) => setAxis(which, { setting: event.target.value })}>
                {numbers.map((entry) => (
                  <option key={entry.key} value={entry.key}>
                    {entry.label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </>
      )}
      <span className={small}>{several ? t('Options, one per line') : t('Values, one per line')}</span>
      <textarea
        aria-label={several ? t('{0}: options, one per line', label) : t('{0}: values, one per line', label)}
        rows={4}
        className={cn(AREA, problem && 'border-destructive')}
        value={form.values}
        spellCheck={false}
        placeholder={several ? t('-\nFreeU\nPAG') : setting ? `off\n${setting.default}\n${setting.max}` : 'off\non'}
        onChange={(event) => setAxis(which, { values: event.target.value })}
      />
      <p className="text-xs leading-snug text-muted-foreground">
        {several
          ? t('Each is turned on beside the request’s own. - is the request as it is.')
          : setting
            ? t('From {0} to {1}, or off and on. off is the picture without it.', setting.min, setting.max)
            : t('off and on only.')}
      </p>
      {problem && <p className="text-xs leading-snug text-destructive">{problem}</p>}
    </div>
  )
}

/** `Which LoRA` of a LoRA axis: the host's LoRAs, found by typing (the list is long). */
function WhichLora({ which }: { which: 'axisX' | 'axisY' }) {
  const form = useStore((state) => state[which])
  const loras = useStore((state) => state.options?.loras) ?? NO_NAMES
  // The words as they are sent, the chips' tags in them.
  const words = useStore((state) => (state.request ? sendable(state, state.request).prompt : ''))
  const setAxis = useStore((state) => state.setAxis)
  const [typed, setTyped] = useState(form.lora ?? '')
  useEffect(() => setTyped(form.lora ?? ''), [form.lora])
  const listId = useId()
  const name = form.lora ?? ''
  const inWords = !!name && words.toLowerCase().includes(`<lora:${name.toLowerCase()}:`)
  return (
    <div className="flex flex-col gap-1">
      <label className="text-xs text-muted-foreground" htmlFor={`${listId}-field`}>
        {t('Which LoRA')}</label>
      <input
        id={`${listId}-field`}
        className={FIELD}
        list={listId}
        value={typed}
        placeholder={t('Type to find one')}
        spellCheck={false}
        onChange={(event) => {
          setTyped(event.target.value)
          const found = loras.find((entry) => entry.toLowerCase() === event.target.value.trim().toLowerCase())
          setAxis(which, { lora: found ?? '' })
        }}
      />
      <datalist id={listId}>
        {loras.map((entry) => (
          <option key={entry} value={entry} />
        ))}
      </datalist>
      {name && (
        <p className="text-xs leading-snug text-muted-foreground">
          {form.kind === 'lora_blocks'
            ? inWords
              ? t('In the words already: its weight stays, its blocks change on each picture.')
              : t('Not in the words: it is added at the end, at weight 1.')
            : inWords
              ? t('In the words already: its weight there is changed on each picture.')
              : t('Not in the words: it is added at the end, at each weight.')}
        </p>
      )}
    </div>
  )
}

/** How many values the form of an axis holds, as far as the page can tell. */
function countOf(form: AxisForm, inCategory: (category: string) => number, cards: number) {
  if (form.kind === 'none') return 0
  if (form.kind === 'without') return cards > 1 ? cards + 1 : 0
  if (form.kind.startsWith('cards:')) return inCategory(form.kind.slice('cards:'.length))
  return new Set(form.values.split('\n').map((line) => line.trim().toLowerCase()).filter(Boolean)).size
}

function AxisField({
  which,
  label,
  optional,
  categories,
  cardTitles,
  allTitles,
}: {
  which: 'axisX' | 'axisY'
  label: string
  optional?: boolean
  categories: { name: string; count: number }[]
  cardTitles: (category: string) => string[]
  /** Every chosen card's title, in the request's order. */
  allTitles: string[]
}) {
  const form = useStore((state) => state[which])
  const samplers = useStore((state) => state.options?.samplers ?? [])
  const axes = useStore((state) => state.options?.descriptions?.axes)
  const sampling = useStore((state) => state.options?.descriptions?.sampling)
  const setAxis = useStore((state) => state.setAxis)
  const listed = useListed()
  const category = form.kind.startsWith('cards:') ? form.kind.slice('cards:'.length) : null
  const base = category !== null ? 'cards' : form.kind
  const chosen = form.kind === 'sampling' && form.which !== 'several' ? axisChoice(listed, form.option, form.setting).option : undefined
  const blocksCan = useStore((state) => !!state.options?.loraBlocks?.can)
  const emotions = useStore((state) => state.options?.axes.emotions ?? NO_NAMES)
  return (
    <Labeled
      label={label}
      describe={{
        name: label,
        value: category !== null ? t('Chosen cards: {0}', category) : chosen ? `${KIND_LABELS.sampling}: ${chosen.label}` : KIND_LABELS[form.kind] ?? form.kind,
        entry: chosen ? (sampling?.[chosen.name] ?? axes?.sampling) : axes?.[base],
      }}
    >
      {(id) => (
        <div className="flex flex-col gap-1.5">
          <select id={id} className={FIELD} value={form.kind} onChange={(event) => setAxis(which, { kind: event.target.value, values: event.target.value === 'emotions' ? emotions.join('\n') : '' })}>
            {optional && <option value="none">{t('None: one row')}</option>}
            <option value="text">{t('Words added')}</option>
            {categories.map((entry) => (
              <option key={entry.name} value={`cards:${entry.name}`}>
                {t('Chosen cards:')}{' '}{entry.name} ({entry.count}{t('), one at a time')}</option>
            ))}
            {allTitles.length > 1 && <option value="without">{t('Each card left out in turn ({0} pictures)', allTitles.length + 1)}</option>}
            <option value="emotions">{t('Emotions of one character')}</option>
            <option value="cfg">{t('CFG')}</option>
            <option value="steps">{t('Steps')}</option>
            <option value="sampler">{t('Sampler')}</option>
            <option value="lora">{t('LoRA weight')}</option>
            {blocksCan && <option value="lora_blocks">{t('LoRA blocks: its style, the rest')}</option>}
            {listed.length > 0 && <option value="sampling">{t('Sampling option')}</option>}
          </select>
          {(form.kind === 'lora' || form.kind === 'lora_blocks') && <WhichLora which={which} />}
          {form.kind === 'sampling' ? (
            <SamplingAxis which={which} label={label} />
          ) : form.kind === 'without' ? (
            <p className="text-xs leading-snug text-muted-foreground">
              {allTitles.length > 1
                ? t('All cards, then without {0}.', allTitles.join(', without '))
                : t('Choose two cards or more on Compose: each is left out in turn.')}
            </p>
          ) : category !== null ? (
            <p className="text-xs leading-snug text-muted-foreground">
              {cardTitles(category).join(' · ') || t('No chosen card is of this category any more.')}
            </p>
          ) : (
            form.kind !== 'none' && (
              <>
                {form.kind === 'lora' && <span className="text-xs text-muted-foreground">{t('Weights, one per line')}</span>}
                {form.kind === 'lora_blocks' && <span className="text-xs text-muted-foreground">{t('Blocks, one per line')}</span>}
                <textarea
                  aria-label={form.kind === 'lora' ? t('{0}: weights, one per line', label) : form.kind === 'lora_blocks' ? t('{0}: blocks, one per line', label) : t('{0}: values', label)}
                  rows={4}
                  className={AREA}
                  value={form.values}
                  spellCheck={false}
                  placeholder={form.kind === 'sampler' ? samplers.slice(0, 3).join('\n') : SAMPLES[form.kind]}
                  onChange={(event) => setAxis(which, { values: event.target.value })}
                />
                <p className="text-xs leading-snug text-muted-foreground">{HINTS[form.kind]}</p>
              </>
            )
          )}
        </div>
      )}
    </Labeled>
  )
}

type Size = 'whole' | 'large'
const SIZE_KEY = 'nyxdiffusion.compare.tiles'
const storedSize = (): Size => {
  try {
    return window.localStorage.getItem(SIZE_KEY) === 'large' ? 'large' : 'whole'
  } catch {
    return 'whole'
  }
}

/** The column of the row headings, the gap between cells, and the narrowest a tile may get. */
const ROW_HEAD = 150
const GAP = 8
const FLOOR = 120
/** Above the tiles of a sheet: its heading and the headings of its columns. */
const HEADING = 28
const COLUMN_HEAD = 24

/** A value of an axis as its heading: the one that adds nothing is said in words. */
const named = (name: string) => (name === '—' || name === '-' ? t('nothing added') : name)

/** A sheet with axes as a table: the first axis across, the second down.
 *
 * `shape` is given for a sheet that was asked for and has no picture yet: only how many cells
 * it has is known then. `room` is the size of the area the sheets are in; with `size` 'whole'
 * the tiles are made so small that every row and column of the sheet is in view at once. */
function MatrixBlock({
  sheet,
  shape,
  room,
  size,
  tools,
}: {
  sheet: Sheet
  shape?: MatrixAsked
  room: { width: number; height: number }
  size: Size
  tools?: ReactNode
}) {
  const job = useStore((state) => active(state.jobs).find((entry) => entry.sheet === sheet.id))
  const request = useStore((state) => state.request)
  const first = sheet.pictures[0]
  const matrix = first?.params.matrix
  // A card axis of a sheet made since it names its cards: their marks go in the headings.
  // Older sheets name them by title only, and keep their headings as they were.
  const markOf = useCardMarks([...(matrix?.xcards ?? []), ...(matrix?.ycards ?? [])].filter((card): card is CardRef => !!card))
  // The picture shows under a column's mark and left of a row's, so it never covers the heading's name.
  const markFor = (card: CardRef | null | undefined, side: 'bottom' | 'left') =>
    card ? <CardMark card={markOf(card) ?? card} category={markOf(card)?.category ?? ''} focusable side={side} /> : null
  if (!matrix && !shape) return null
  // Before the first picture the headings are the ones the form that asked for the sheet had.
  const columns = matrix ? matrix.xs.map(named) : Array.from({ length: shape?.across ?? 1 }, (_, x) => named(shape?.xs[x] ?? ''))
  const rows = matrix
    ? matrix.ys.length
      ? matrix.ys.map(named)
      : ['']
    : Array.from({ length: Math.max(1, shape?.down ?? 0) }, (_, y) => named(shape?.ys[y] ?? ''))
  const axes = matrix
    ? `${matrix.xname}${matrix.yname ? ` × ${matrix.yname}` : ''}`
    : shape?.xname
      ? `${shape.xname}${shape.yname ? ` × ${shape.yname}` : ''}`
      : t('A sheet with axes')
  // A sheet of one row has no headings of rows, so it spends no column on them.
  const headed = matrix ? !!matrix.yname : (shape?.down ?? 0) > 0
  const width = first?.width ?? request?.width ?? 1
  const height = first?.height ?? request?.height ?? 1
  const at = (x: number, y: number) => sheet.pictures.find((picture) => picture.params.matrix?.x === x && picture.params.matrix?.y === y)
  const picked = sheet.pictures.filter((picture) => picture.picked).length
  const rejected = sheet.pictures.filter((picture) => picture.rejected).length
  const total = columns.length * rows.length
  // The first cell with no picture yet is the one being made: cells are made row by row.
  const cells = rows.flatMap((_, y) => columns.map((__, x) => ({ x, y })))
  const next = job?.state === 'running' ? cells.findIndex((cell) => !at(cell.x, cell.y)) : -1

  // Whole sheet: the largest tile with which every row and column is in view, never under the floor.
  const across = room.width - 32 - (headed ? ROW_HEAD + GAP : 0) - GAP * (columns.length - 1)
  const down = room.height - GAP - HEADING - COLUMN_HEAD - GAP * rows.length
  const tile = Math.max(FLOOR, Math.floor(Math.min(across / columns.length, ((down / rows.length) * width) / height)))
  const template =
    (headed ? `${ROW_HEAD}px ` : '') + (size === 'whole' ? `repeat(${columns.length}, ${tile}px)` : `repeat(${columns.length}, minmax(110px, 1fr))`)

  return (
    <section className="flex flex-col">
      <header className="flex h-7 shrink-0 items-center gap-3" title={first ? String(first.params.prompt ?? '') : undefined}>
        <span className="shrink-0 text-[13px] font-semibold tabular-nums">
          {first ? new Date(sheet.created * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'now'}
        </span>
        <h2 className="shrink-0 text-[13px]">{axes}</h2>
        <span className="min-w-0 truncate text-xs tabular-nums text-muted-foreground">
          {[
            first ? t('seed {0}', String(first.params.seed ?? '')) : '',
            job ? t('{0} of {1} arrived', sheet.pictures.length, total) : t('{0} {0|picture|pictures}', sheet.pictures.length),
            picked ? t('{0} picked', picked) : '',
            rejected ? t('{0} rejected', rejected) : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        {tools && <span className="ml-auto flex shrink-0 items-center gap-2">{tools}</span>}
      </header>
      <div
        role="table"
        aria-label={matrix ? `${matrix.xname}${matrix.yname ? ` by ${matrix.yname}` : ''}` : t('A sheet with axes')}
        className="grid gap-2"
        style={{ gridTemplateColumns: template, justifyContent: size === 'whole' ? 'start' : 'stretch' }}
      >
        {/* In the large size the headings of the columns stay at the top while the sheet is scrolled. */}
        <div role="row" className="contents">
          {headed && <span role="columnheader" className={cn('h-6 bg-background', size === 'large' && 'sticky top-0 z-10')} />}
          {columns.map((name, x) => (
            <span
              role="columnheader"
              key={x}
              className={cn('flex h-6 min-w-0 items-center bg-background text-[13px] font-semibold', size === 'large' && 'sticky top-0 z-10')}
              title={name}
            >
              {matrix?.xcards && <span className="mr-1.5 flex shrink-0">{markFor(matrix.xcards[x], 'bottom')}</span>}
              <span className="truncate">{name}</span>
            </span>
          ))}
        </div>
        {rows.map((name, y) => (
          <div role="row" key={y} className="contents">
            {headed && (
              <div
                role="rowheader"
                title={name}
                className={cn('flex justify-end rounded-[6px] bg-card p-3 text-right text-[13px] font-semibold', size === 'whole' ? 'items-center' : 'items-start')}
              >
                {/* Large: the words stay in view for as long as any part of their row is. */}
                <span className={cn('flex min-w-0 items-center gap-1.5 break-words', size === 'large' && 'sticky top-8')}>
                  {matrix?.ycards && markFor(matrix.ycards[y], 'left')}
                  <span className="min-w-0">{name}</span>
                </span>
              </div>
            )}
            {columns.map((_, x) => {
              const picture = at(x, y)
              const number = y * columns.length + x + 1
              return (
                <div role="cell" key={x} className="min-w-0">
                  {picture ? (
                    <Tile picture={picture} sheet={sheet} />
                  ) : (
                    <div
                      className="flex items-center justify-center rounded-[6px] border border-dashed border-input text-xs tabular-nums text-muted-foreground"
                      style={{ aspectRatio: `${width} / ${height}` }}
                      title={job ? undefined : t('Not made, or given up')}
                    >
                      {job ? `${number}${number - 1 === next ? t(' · being made') : ''}` : ''}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        ))}
      </div>
    </section>
  )
}

/** The Compare station: sheets where every picture has the same seed and differs from the
 * others only by its place on one or two named axes. */
export function CompareStation() {
  const request = useStore((state) => state.request)
  const options = useStore((state) => state.options)
  const sheets = useStore((state) => state.sheets)
  const jobs = useStore((state) => state.jobs)
  const asked = useStore((state) => state.matrixAsked)
  const axisX = useStore((state) => state.axisX)
  const axisY = useStore((state) => state.axisY)
  const { makeMatrix, goTo, cancel } = useStore.getState()
  const [composed, setComposed] = useState<Composed | null>(null)
  const [size, setSize] = useState<Size>(storedSize)
  const [keys, setKeys] = useState(false)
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

  // The request is the one of Compose and Pick; here it is only shown, with the cards' categories.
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
  const categories = Array.from(new Set(used.map((card) => card.category))).map((name) => ({
    name,
    count: used.filter((card) => card.category === name).length,
  }))
  const cardTitles = (category: string) => used.filter((card) => card.category === category).map((card) => card.title)
  const inCategory = (category: string) => cardTitles(category).length
  const allTitles = used.map((card) => card.title)
  const across = countOf(axisX, inCategory, used.length)
  const down = countOf(axisY, inCategory, used.length)
  const total = across * (axisY.kind === 'none' ? 1 : down)
  const same =
    axisX.kind === axisY.kind &&
    ((axisX.kind !== 'lora' && axisX.kind !== 'lora_blocks') || (axisX.lora ?? '') === (axisY.lora ?? '')) &&
    (axisX.kind !== 'sampling' || ((axisX.which ?? 'one') === (axisY.which ?? 'one') && (axisX.which === 'several' || axisX.option === axisY.option)))
  const noLora = [axisX, axisY].some((form) => (form.kind === 'lora' || form.kind === 'lora_blocks') && !form.lora)
  const listed = listedOptions(options, familyOf({ request, options }))
  const samplingProblem = [axisX, axisY]
    .filter((form) => form.kind === 'sampling')
    .map((form) => samplingAxisProblem(form, options.sampling ?? [], listed))
    .find(Boolean)
  const problem = !composed?.prompt.trim()
    ? t('The request is empty: write its words on Pick or choose cards on Compose.')
    : noLora
      ? [axisX, axisY].some((form) => form.kind === 'lora' && !form.lora)
        ? t('Choose which LoRA’s weight changes.')
        : t('Choose which LoRA’s blocks change.')
      : samplingProblem
      ? samplingProblem
      : across === 0
      ? t('Give the first axis at least one value.')
      : axisY.kind !== 'none' && down === 0
        ? t('Give the second axis a value, or set it to None.')
        : same
          ? t('The two axes are the same thing. Change one of them.')
          : across > options.axes.values || down > options.axes.values
            ? t('An axis has {0} values at most.', options.axes.values)
            : total > options.axes.cells
              ? t('That is {0} pictures; a sheet with axes has {1} at most.', total, options.axes.cells)
              : ''
  const matrices = sheets.filter((sheet) => sheet.pictures[0]?.params.matrix)
  const known = new Set(sheets.map((sheet) => sheet.id))
  // Asked for and not begun: the sheet stands at the top at once, with a dashed cell for every picture.
  const coming = active(jobs)
    .filter((job) => job.kind === 'matrix' && job.sheet && !known.has(job.sheet) && asked[job.sheet])
    .reverse()
  const job = active(jobs)[0]
  const waiting = active(jobs).length - 1
  /** The sheet as the form holds it now: its cells and the headings they will have. */
  const asking = (): MatrixAsked => {
    const of = (form: AxisForm) => {
      if (form.kind === 'none') return { name: '', values: [] as string[] }
      if (form.kind.startsWith('cards:')) {
        const category = form.kind.slice('cards:'.length)
        return { name: category, values: cardTitles(category) }
      }
      if (form.kind === 'without') return { name: t('Cards left out'), values: [t('All cards'), ...allTitles.map((title) => t('Without {0}', title))] }
      const seen = new Set<string>()
      const values = form.values
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line && !seen.has(line.toLowerCase()) && !!seen.add(line.toLowerCase()))
        // A preset is headed in the page's words, as the sheet will be.
        .map((line) => (form.kind === 'lora_blocks' ? (options.loraBlocks?.presets.find((preset) => preset.value === line.toUpperCase())?.label ?? line) : line))
      const name =
        form.kind === 'lora'
          ? `LoRA ${form.lora ?? ''}`
          : form.kind === 'lora_blocks'
            ? t('Blocks of {0}', form.lora ?? '')
          : form.kind === 'sampling'
            ? samplingAxisName(form, listed)
            : ({ text: t('Text'), emotions: t('Emotion'), cfg: 'CFG', steps: t('Steps'), sampler: t('Sampler') }[form.kind] ?? '')
      return { name, values }
    }
    const x = of(axisX)
    const y = of(axisY)
    return { across, down: axisY.kind === 'none' ? 0 : down, xname: x.name, xs: x.values, yname: y.name, ys: y.values }
  }
  const choose = (next: Size) => {
    try {
      window.localStorage.setItem(SIZE_KEY, next)
    } catch {
      // Without storage the choice lasts until the page is loaded anew.
    }
    setSize(next)
  }
  /** At the right of the newest sheet's heading: the size of the tiles, and the keys. */
  const tools = (
    <>
      <span className="text-xs text-muted-foreground">{t('Tiles')}</span>
      <span role="group" aria-label={t('Size of the tiles')} className="flex rounded-md bg-secondary p-0.5">
        {(['whole', 'large'] as Size[]).map((entry) => (
          <button
            key={entry}
            type="button"
            aria-pressed={size === entry}
            title={entry === 'whole' ? t('Every row and column of the sheet in view at once') : t('Tiles as wide as the columns allow; the sheet scrolls')}
            onClick={() => choose(entry)}
            className={cn(
              'h-6 rounded px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
              size === entry ? 'bg-background text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {entry === 'whole' ? t('Whole sheet') : t('Large')}
          </button>
        ))}
      </span>
      <span ref={keysInside} className="relative flex">
        <button
          type="button"
          aria-label={t('Keys')}
          aria-expanded={keys}
          title={t('The keys of this page')}
          onClick={() => setKeys(!keys)}
          className={cn(
            'flex size-7 items-center justify-center rounded-md border border-input text-xs text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60',
            keys && 'bg-accent',
          )}
        >
          ?
        </button>
        {keys && (
          <p role="dialog" aria-label={t('Keys')} className="absolute right-0 top-full z-30 mt-1 w-[340px] rounded-lg border bg-card p-3 text-xs leading-relaxed text-muted-foreground shadow-lg">
            {t('Click or Space picks · X rejects · V or a double click opens large, and C there keeps a picture beside the next')}</p>
        )}
      </span>
    </>
  )

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <HintScope>
      <aside className="flex w-80 shrink-0 flex-col border-r bg-card">
      <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        <div className="flex flex-col gap-1">
          <div className="flex items-baseline gap-2 text-xs text-muted-foreground">
            <span>{t('The request')}</span>
            <button type="button" className="ml-auto hover:text-foreground hover:underline" onClick={() => goTo('compose')}>
              {t('Cards')}</button>
            <button type="button" className="hover:text-foreground hover:underline" onClick={() => goTo('pick')}>
              {t('Settings')}</button>
          </div>
          <p className="scroll-thin max-h-28 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-secondary px-2 py-1.5 text-xs leading-snug">
            {composed?.prompt || <span className="text-muted-foreground">{t('Nothing yet.')}</span>}
          </p>
        </div>
        <AxisField which="axisX" label={t('Across')} categories={categories} cardTitles={cardTitles} allTitles={allTitles} />
        <AxisField which="axisY" label={t('Down')} optional categories={categories} cardTitles={cardTitles} allTitles={allTitles} />
        {/* A sheet can be asked for while a job runs: it waits its turn. */}
        <Button
          className={cn('shrink-0', DISABLED)}
          disabled={!!problem}
          onClick={() => void makeMatrix(asking())}
          title={problem || t('Every picture is made with the same seed')}
        >
          {problem ? t('Make a sheet') : t('Make a sheet of {0}{1}', total, axisY.kind === 'none' ? '' : ` · ${across} × ${down}`)}
        </Button>
        {/* Under the button, so that the button stays under the pointer that pressed it. */}
        {job && (
          <div className="flex h-9 shrink-0 items-center justify-between gap-2 rounded-[6px] border border-input pl-3 pr-1.5 text-[13px] tabular-nums">
            <span className="min-w-0 truncate">
              {jobLine(job, jobs)}
              {waiting > 0 && <span className="text-muted-foreground"> · {waiting} {' '}{t('waiting')}</span>}
            </span>
            <button
              type="button"
              onClick={() => void cancel(job.id)}
              className="h-[26px] shrink-0 rounded-md bg-secondary px-2.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              {t('Cancel')}</button>
          </div>
        )}
        <p className="text-xs leading-snug text-muted-foreground">
          {problem ||
            t('Every picture has the same seed and the same settings, so two of them differ only by what the axes say. The seed is the one on Pick; -1 takes a new one for the whole sheet.')}
        </p>
      </div>
      <HintStrip className="mx-3 mb-2" />
      </aside>
      </HintScope>
      <main className="relative flex min-w-0 flex-1 flex-col">
        <ProgressLine className="top-0 z-20" />
        <div ref={area} className="flex min-h-0 flex-1 flex-col">
          {matrices.length + coming.length === 0 ? (
            <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-muted-foreground">
              <p className="max-w-md">
                {t('No sheets with axes yet. Say on the left what changes across and what changes down, and press')}{' '}
                <span className="text-foreground">{t('Make a sheet')}</span>.
              </p>
            </div>
          ) : (
            <div className="scroll-thin flex min-h-0 flex-1 flex-col overflow-y-auto px-4 [&>section+section]:mt-4">
              {/* Room above the first sheet that scrolls away, so the headings that stick reach the very top. */}
              <div aria-hidden className="h-2 shrink-0" />
              {coming.map((entry, index) => (
                <MatrixBlock
                  key={entry.sheet}
                  sheet={{ id: entry.sheet, created: 0, pictures: [] }}
                  shape={asked[entry.sheet]}
                  room={room}
                  size={size}
                  tools={index === 0 ? tools : undefined}
                />
              ))}
              {matrices.map((sheet, index) => (
                <MatrixBlock key={sheet.id} sheet={sheet} room={room} size={size} tools={coming.length === 0 && index === 0 ? tools : undefined} />
              ))}
            </div>
          )}
        </div>
      </main>
    </div>
  )
}
