import { useEffect, useState } from 'react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { FIELD, Labeled, QueueBar, Tile } from '@/components/Sheet'
import { useStore } from '@/store'
import type { AxisForm, Composed, Sheet } from '@/types'

const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/60'

const HINTS: Record<string, string> = {
  text: 'One piece of prompt on each line. A line with only - adds nothing: the picture to compare the others with.',
  cfg: 'One CFG value on each line.',
  steps: 'One number of steps on each line.',
  sampler: 'One sampler on each line, by its name.',
}
const SAMPLES: Record<string, string> = {
  text: 'from above\nfrom below\nfrom side\n-',
  cfg: '3\n5\n7',
  steps: '15\n25\n40',
}

/** How many values the form of an axis holds, as far as the page can tell. */
function countOf(form: AxisForm, inCategory: (category: string) => number) {
  if (form.kind === 'none') return 0
  if (form.kind.startsWith('cards:')) return inCategory(form.kind.slice('cards:'.length))
  return new Set(form.values.split('\n').map((line) => line.trim().toLowerCase()).filter(Boolean)).size
}

function AxisField({
  which,
  label,
  optional,
  categories,
  cardTitles,
}: {
  which: 'axisX' | 'axisY'
  label: string
  optional?: boolean
  categories: { name: string; count: number }[]
  cardTitles: (category: string) => string[]
}) {
  const form = useStore((state) => state[which])
  const samplers = useStore((state) => state.options?.samplers ?? [])
  const setAxis = useStore((state) => state.setAxis)
  const category = form.kind.startsWith('cards:') ? form.kind.slice('cards:'.length) : null
  return (
    <Labeled label={label}>
      {(id) => (
        <div className="flex flex-col gap-1.5">
          <select id={id} className={FIELD} value={form.kind} onChange={(event) => setAxis(which, { kind: event.target.value, values: '' })}>
            {optional && <option value="none">None: one row</option>}
            <option value="text">Text added to the prompt</option>
            {categories.map((entry) => (
              <option key={entry.name} value={`cards:${entry.name}`}>
                Chosen cards: {entry.name} ({entry.count}), one at a time
              </option>
            ))}
            <option value="cfg">CFG</option>
            <option value="steps">Steps</option>
            <option value="sampler">Sampler</option>
          </select>
          {category !== null ? (
            <p className="text-xs leading-snug text-muted-foreground">
              {cardTitles(category).join(' · ') || 'No chosen card is of this category any more.'}
            </p>
          ) : (
            form.kind !== 'none' && (
              <>
                <textarea
                  aria-label={`${label}: values`}
                  rows={4}
                  className={AREA}
                  value={form.values}
                  spellCheck={false}
                  placeholder={form.kind === 'sampler' ? samplers.slice(0, 3).join('\n') : SAMPLES[form.kind]}
                  onChange={(event) => setAxis(which, { values: event.target.value })}
                />
                <p className="text-[11px] leading-snug text-muted-foreground">{HINTS[form.kind]}</p>
              </>
            )
          )}
        </div>
      )}
    </Labeled>
  )
}

/** A sheet with axes as a table: the first axis across, the second down. */
function MatrixBlock({ sheet }: { sheet: Sheet }) {
  const matrix = sheet.pictures[0]?.params.matrix
  if (!matrix) return null
  const first = sheet.pictures[0]
  const rows = matrix.ys.length ? matrix.ys : ['']
  const at = (x: number, y: number) => sheet.pictures.find((picture) => picture.params.matrix?.x === x && picture.params.matrix?.y === y)
  const chosen = sheet.pictures.filter((picture) => picture.picked).length
  return (
    <section className="flex flex-col gap-2">
      <header className="flex items-baseline gap-3">
        <h2 className="shrink-0 text-sm font-medium">
          {matrix.xname}
          {matrix.yname ? ` × ${matrix.yname}` : ''}
        </h2>
        <span className="min-w-0 truncate text-xs text-muted-foreground" title={String(first.params.prompt ?? '')}>
          seed {String(first.params.seed ?? '')} · {sheet.pictures.length} of {matrix.xs.length * rows.length}
          {chosen ? ` · ${chosen} picked` : ''}
        </span>
      </header>
      <div
        role="table"
        aria-label={`${matrix.xname}${matrix.yname ? ` by ${matrix.yname}` : ''}`}
        className="grid items-stretch gap-2"
        style={{ gridTemplateColumns: `${matrix.yname ? 'minmax(64px, max-content) ' : ''}repeat(${matrix.xs.length}, minmax(110px, 1fr))` }}
      >
        <div role="row" className="contents">
          {matrix.yname && <span role="columnheader" className="self-end text-[11px] text-muted-foreground" />}
          {matrix.xs.map((name, x) => (
            <span role="columnheader" key={x} className="line-clamp-2 self-end break-words text-xs font-medium" title={name}>
              {name}
            </span>
          ))}
        </div>
        {rows.map((name, y) => (
          <div role="row" key={y} className="contents">
            {matrix.yname && (
              <span role="rowheader" className="line-clamp-4 max-w-[160px] self-center break-words text-xs font-medium" title={name}>
                {name}
              </span>
            )}
            {matrix.xs.map((_, x) => {
              const picture = at(x, y)
              return (
                <div role="cell" key={x}>
                  {picture ? (
                    <Tile picture={picture} sheet={sheet} />
                  ) : (
                    <div
                      className="rounded-md border border-dashed"
                      style={{ aspectRatio: `${first.width} / ${first.height}` }}
                      title="Not made yet, or given up"
                    />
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
  const axisX = useStore((state) => state.axisX)
  const axisY = useStore((state) => state.axisY)
  const { makeMatrix, goTo } = useStore.getState()
  const [composed, setComposed] = useState<Composed | null>(null)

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
  const across = countOf(axisX, inCategory)
  const down = countOf(axisY, inCategory)
  const total = across * (axisY.kind === 'none' ? 1 : down)
  const same = axisX.kind === axisY.kind
  const problem = !composed?.prompt.trim()
    ? 'The request is empty: write a prompt on Pick or choose cards on Compose.'
    : across === 0
      ? 'Give the first axis at least one value.'
      : axisY.kind !== 'none' && down === 0
        ? 'Give the second axis a value, or set it to None.'
        : same
          ? 'The two axes are the same thing. Change one of them.'
          : across > options.axes.values || down > options.axes.values
            ? `An axis has ${options.axes.values} values at most.`
            : total > options.axes.cells
              ? `That is ${total} pictures; a sheet with axes has ${options.axes.cells} at most.`
              : ''
  const matrices = sheets.filter((sheet) => sheet.pictures[0]?.params.matrix)

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <aside className="scroll-thin flex w-80 shrink-0 flex-col gap-3 overflow-y-auto border-r bg-card p-3">
        <div className="flex flex-col gap-1">
          <div className="flex items-baseline gap-2 text-xs text-muted-foreground">
            <span>The request</span>
            <button type="button" className="ml-auto hover:text-foreground hover:underline" onClick={() => goTo('compose')}>
              Cards
            </button>
            <button type="button" className="hover:text-foreground hover:underline" onClick={() => goTo('pick')}>
              Settings
            </button>
          </div>
          <p className="scroll-thin max-h-28 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-secondary px-2 py-1.5 text-xs leading-snug">
            {composed?.prompt || <span className="text-muted-foreground">Nothing yet.</span>}
          </p>
        </div>
        <AxisField which="axisX" label="Across" categories={categories} cardTitles={cardTitles} />
        <AxisField which="axisY" label="Down" optional categories={categories} cardTitles={cardTitles} />
        <Button disabled={!!problem} onClick={() => void makeMatrix()} title={problem || 'Every picture is made with the same seed'}>
          {problem ? 'Make the sheet' : `Make the sheet: ${across}${axisY.kind === 'none' ? '' : ` × ${down}`} = ${total} ${total === 1 ? 'picture' : 'pictures'}`}
        </Button>
        <p className="text-[11px] leading-snug text-muted-foreground">
          {problem ||
            'Every picture has the same seed and the same settings, so two of them differ only by what the axes say. The seed is the one on Pick; -1 takes a new one for the whole sheet.'}
        </p>
      </aside>
      <main className="flex min-w-0 flex-1 flex-col">
        <QueueBar />
        {matrices.length === 0 ? (
          <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-muted-foreground">
            <p className="max-w-md">
              No sheets with axes yet. Say on the left what changes across and what changes down, and press{' '}
              <span className="text-foreground">Make the sheet</span>.
            </p>
          </div>
        ) : (
          <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-8 overflow-y-auto p-4">
            <p className="text-[11px] text-muted-foreground">
              Click or Space picks · X rejects · V or a double click opens large, and C there keeps a picture beside the next
            </p>
            {matrices.map((sheet) => (
              <MatrixBlock key={sheet.id} sheet={sheet} />
            ))}
          </div>
        )}
      </main>
    </div>
  )
}
