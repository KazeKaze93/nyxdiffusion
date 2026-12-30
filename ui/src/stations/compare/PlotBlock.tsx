import { useState, type CSSProperties, type ReactNode } from 'react'
import { Download, RefreshCw, SquareDashed, ZoomIn } from 'lucide-react'

import { SMALL_OUTLINE } from '@/components/ui/button'
import { CardMark, useCardMarks } from '@/components/CardMark'
import { LiveTile } from '@/components/LiveTile'
import { active } from '@/components/Shell'
import { BatchMenu } from '@/components/BatchMenu'
import { goingWords, oldestTrial, PinButton, Tile } from '@/components/Sheet'
import { axisNamed, headingOf, lasting, paceOf, plotName } from '@/lib/axes'
import { t } from '@/lib/i18n'
import { keepSaved } from '@/lib/savedFrom'
import { cn } from '@/lib/utils'
import { useStore, type MatrixAsked } from '@/store'
import type { CardRef, Sheet } from '@/types'

import { useLinkedZoom, WHOLE, zoomedAt } from './linkedZoom'
import { plotPicture } from './plotPicture'

export type Size = 'whole' | 'large'

/** The line between cells (they stand close, so that differences are seen), and the narrowest a tile may get. */
const GAP = 1
const FLOOR = 72
/** Above the tiles of a sheet: its heading; above each value of Z: that value. */
const HEADING = 32
const DEEP_HEAD = 28

const TOOL =
  cn(SMALL_OUTLINE, '[&_svg]:size-3.5')

/** Letters that go on a line of the column of row headings, and its width by the longest of them. */
const headWidth = (rows: string[]) => {
  const longest = Math.max(0, ...rows.map((row) => row.length))
  return longest <= 9 ? 88 : longest <= 14 ? 112 : 160
}

/** A plot as a table: the first axis across, the second down, and such a table for each value
 * of the third, under one another.
 *
 * `shape` is given for a plot that has no picture yet: only how many cells it has and what the
 * form calls them is known then; with `preview` it was not even asked for. `room` is the size of
 * the area the plots are in; with `size` 'whole' the tiles are made so small that every row and
 * column of a table is in view at once. */
export function PlotBlock({ sheet, shape, preview, room, size, tools, seen, onSee }: { sheet: Sheet; shape?: MatrixAsked; preview?: boolean; room: { width: number; height: number }; size: Size; tools?: ReactNode; /** The picture shown at the right, and a cell pressed or come to. */ seen?: string; onSee?: (id: string) => void }) {
  const job = useStore((state) => active(state.jobs).find((entry) => entry.sheet === sheet.id))
  const asked = useStore((state) => state.matrixAsked[sheet.id])
  const sheets = useStore((state) => state.sheets)
  const { applyPlace, repeatMatrix, fillMatrix, setRequest } = useStore.getState()
  const [at, setAt] = useState<{ x: number; y: number; z: number } | null>(null)
  const [saving, setSaving] = useState(false)
  const linked = useLinkedZoom()
  const last = useStore((state) => oldestTrial(state)?.id === sheet.id)
  const first = sheet.pictures[0]
  const matrix = first?.params.matrix
  // A card axis of a sheet names its cards: their marks go in the headings. Older sheets name
  // them by title only.
  const markOf = useCardMarks([...(matrix?.xcards ?? []), ...(matrix?.ycards ?? [])].filter((card): card is CardRef => !!card))
  // The picture shows under a column's mark and left of a row's, so it never covers the heading's name.
  const markFor = (card: CardRef | null | undefined, side: 'bottom' | 'left') =>
    card ? <CardMark card={markOf(card) ?? card} category={markOf(card)?.category ?? ''} focusable side={side} /> : null
  if (!matrix && !shape) return null
  // Before the first picture the headings are the ones the form that asked for the sheet had.
  const names = matrix ?? { xname: shape?.xname ?? '', xs: shape?.xs ?? [], yname: shape?.yname ?? '', ys: shape?.ys ?? [], zname: shape?.zname, zs: shape?.zs }
  const columns = names.xs.map((value) => headingOf(names.xname, value))
  const rows = names.ys.length ? names.ys.map((value) => headingOf(names.yname, value)) : ['']
  const tables = names.zs?.length ? names.zs.map((value) => headingOf(names.zname ?? '', value)) : ['']
  const headed = names.ys.length > 0
  const width = first?.width ?? shape?.width ?? 1
  const height = first?.height ?? shape?.height ?? 1
  const place = (x: number, y: number, z: number) =>
    sheet.pictures.find((picture) => picture.params.matrix?.x === x && picture.params.matrix?.y === y && (picture.params.matrix?.z ?? 0) === z)
  const picked = sheet.pictures.filter((picture) => picture.picked).length
  const rejected = sheet.pictures.filter((picture) => picture.rejected).length
  const total = columns.length * rows.length * tables.length
  // The first cell with no picture yet is the one being made: cells are made row by row. Those
  // skipped or failed on the way stay without one.
  const lacking = tables.flatMap((_, z) => rows.flatMap((__, y) => columns.flatMap((___, x) => (place(x, y, z) ? [] : [[x, y, z]]))))
  const deleted = (x: number, y: number, z: number) => sheet.gone?.some((place) => place[0] === x && place[1] === y && place[2] === z)
  const next = job?.state === 'running' ? lacking[(job.notes?.skipped ?? 0) + (job.notes?.failed ?? 0)] : undefined
  const seedOfPlot = names.xname === 'Seed' || names.yname === 'Seed' || names.zname === 'Seed' ? undefined : first?.params.seed

  // Whole plot: the largest tile with which every row and column is in view, never under the floor.
  const aside = headed ? headWidth(rows) : 0
  const across = room.width - 34 - (headed ? aside + GAP : 0) - GAP * (columns.length - 1)
  const wide = Math.max(...columns.map((name) => name.length)) * 7 > across / columns.length - 12 ? 38 : 24
  const down = room.height - GAP - HEADING - (tables.length > 1 ? DEEP_HEAD : 0) - wide - 10 - GAP * rows.length
  const tile = Math.max(FLOOR, Math.floor(Math.min(across / columns.length, ((down / rows.length) * width) / height)))
  const template = (headed ? `${aside}px ` : '') + (size === 'whole' ? `repeat(${columns.length}, ${tile}px)` : `repeat(${columns.length}, minmax(110px, 1fr))`)
  const steps = Number(first?.params.steps ?? shape?.sent?.request.steps ?? 0)
  // How long the rest takes: by this plot's own pictures, else by the ones made lately.
  const each = job && lacking.length ? (paceOf([sheet]) || paceOf(sheets)) * ((width * height * steps) / 1e6) : 0
  // The row and the column of the picture shown at the right are named in blue.
  const chosen = sheet.pictures.find((picture) => picture.id === seen)?.params.matrix
  const lit = (on: boolean, named: boolean) => (named ? 'text-chosen-text' : on ? 'text-foreground' : at ? 'text-muted-foreground' : '')

  const save = async () => {
    if (!matrix) return
    setSaving(true)
    try {
      const link = document.createElement('a')
      const made = await plotPicture(sheet, matrix)
      link.href = URL.createObjectURL(made)
      link.download = `xyz-${String(first.params.seed ?? '')}-${sheet.id.slice(0, 8)}.png`
      void keepSaved(made, first.id, link.download, 'grid')
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 10000)
    } catch (error) {
      useStore.setState({ error: t('The plot could not be saved: {0}', error instanceof Error ? error.message : String(error)) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <section
      ref={linked.area}
      aria-label={preview ? t('Preview of the plot') : plotName(names)}
      className={cn('flex flex-col', linked.on && 'nx-linked')}
      style={{ '--nx-zoom': linked.zoom.scale, '--nx-left': `${-linked.zoom.left * 100}%`, '--nx-top': `${-linked.zoom.top * 100}%` } as CSSProperties}
    >
      <header className="flex min-h-8 shrink-0 flex-wrap items-center gap-x-3 gap-y-1" title={first ? String(first.params.prompt ?? '') : undefined}>
        <span className="shrink-0 text-sm font-semibold tabular-nums">
          {preview ? t('Preview') : first ? new Date(sheet.created * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : t('now')}
        </span>
        <h2 className="shrink-0 text-sm">{plotName(names)}</h2>
        <span className="min-w-0 truncate text-xs tabular-nums text-muted-foreground">
          {[
            job ? t('{0} of {1} arrived', sheet.pictures.length, total) : t('{0} {0|picture|pictures}', preview ? total : sheet.pictures.length),
            each > 0 ? t('about {0} left', lasting(each * lacking.length)) : '',
            picked ? t('{0} picked', picked) : '',
            rejected ? t('{0} rejected', rejected) : '',
          ]
            .filter(Boolean)
            .join(' · ')}
          {/* The last of the kept: what the next plot deletes of it, while it can still be kept. */}
          {last && !job && <span data-going className={cn(sheet.deletable && 'text-warning')}> · {goingWords(sheet)}</span>}
        </span>
        {seedOfPlot !== undefined && (
          <button type="button" className="shrink-0 rounded text-xs tabular-nums text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring" title={t('Put this seed into the settings')} onClick={() => setRequest({ seed: seedOfPlot })}>
            {t('seed {0}', String(seedOfPlot))}
          </button>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {first && !job && asked?.sent && lacking.length > 0 && (
            <button type="button" className={TOOL} title={sheet.gone?.length ? t('Deleted, or not made at all: make only what is missing') : t('Its run was stopped or failed: make only what is missing')} onClick={() => void fillMatrix(sheet.id, seedOfPlot, lacking)}>
              <SquareDashed aria-hidden />
              {t('Make the missing {0}', lacking.length)}
            </button>
          )}
          {first && !job && asked?.sent && (
            <button type="button" className={TOOL} title={t('The same plot again with a new seed: does the difference hold?')} onClick={() => void repeatMatrix(sheet.id)}>
              <RefreshCw aria-hidden />
              {t('New seed')}
            </button>
          )}
          {first && (
            <button
              type="button"
              className={TOOL}
              aria-pressed={linked.on}
              title={linked.on ? t('Back to the whole pictures') : t('Zoom every picture of the plot at the same place: Ctrl+wheel over a cell, then drag')}
              onClick={() => linked.setZoom(linked.on ? WHOLE : zoomedAt(WHOLE, 2, 0.5, 0.3))}
            >
              <ZoomIn aria-hidden />
              {linked.on ? t('Reset zoom · {0}%', Math.round(linked.zoom.scale * 100)) : t('Zoom all')}
            </button>
          )}
          {matrix && !job && (
            <button type="button" className={TOOL} disabled={saving} title={t('The whole plot with its headings as one PNG')} onClick={() => void save()}>
              <Download aria-hidden />
              {t('Save as PNG')}
            </button>
          )}
          {first && !job && (
            <span className="flex items-center">
              <PinButton sheet={sheet.id} />
              <span className="w-2" />
              <BatchMenu sheet={sheet} name={plotName(names)} />
            </span>
          )}
          {tools}
        </span>
      </header>
      {tables.map((name, z) => (
        <div key={z} className="flex flex-col [&+&]:mt-4">
          {name && (
            <h3 className="flex h-7 items-center justify-center gap-1.5 text-sm font-semibold">
              {names.zname && name === names.zs?.[z] && <span className="font-normal text-muted-foreground">{axisNamed(names.zname)}</span>}
              {name}
            </h3>
          )}
          <div
            role="table"
            aria-label={[plotName(names), name].filter(Boolean).join(' · ')}
            // Close together on lines of one dot: the table is as wide as its tiles.
            className={cn('grid gap-px border border-border bg-border', size === 'whole' && 'mx-auto w-fit')}
            style={{ gridTemplateColumns: template }}
            onMouseLeave={() => setAt(null)}
            {...linked.handlers}
          >
            {/* In the large size the headings of the columns stay at the top while the plot is scrolled. */}
            <div role="row" className="contents">
              {headed && (
                <span role="columnheader" title={axisNamed(names.yname)} className={cn('flex min-w-0 items-center justify-end bg-card px-2 text-xs text-muted-foreground', size === 'large' && 'sticky top-0 z-30')} style={{ height: wide }}>
                  <span className="truncate">{axisNamed(names.yname)}</span>
                </span>
              )}
              {columns.map((heading, x) => (
                <span
                  role="columnheader"
                  key={x}
                  data-lit={at?.x === x && at.z === z ? '' : undefined}
                  className={cn('flex min-w-0 items-center justify-center gap-1.5 bg-card px-1 text-center text-sm font-semibold leading-tight transition-colors', lit(at?.x === x && at.z === z, chosen?.x === x && (chosen.z ?? 0) === z), size === 'large' && 'sticky top-0 z-30')}
                  style={{ height: wide }}
                  title={heading}
                >
                  {matrix?.xcards && <span className="flex shrink-0">{markFor(matrix.xcards[x], 'bottom')}</span>}
                  <span className="line-clamp-2 min-w-0 break-words">{heading}</span>
                </span>
              ))}
            </div>
            {rows.map((heading, y) => (
              <div role="row" key={y} className="contents">
                {headed && (
                  <div role="rowheader" title={heading} data-lit={at?.y === y && at.z === z ? '' : undefined} className={cn('flex min-w-0 justify-end bg-card px-2 text-right text-sm font-semibold leading-tight transition-colors', lit(at?.y === y && at.z === z, chosen?.y === y && (chosen.z ?? 0) === z), size === 'whole' ? 'items-center' : 'items-start')}>
                    {/* Large: the words stay in view for as long as any part of their row is. */}
                    <span className={cn('flex min-w-0 items-center gap-1.5', size === 'large' && 'sticky top-10')}>
                      {matrix?.ycards && markFor(matrix.ycards[y], 'left')}
                      <span className="line-clamp-6 min-w-0 break-words">{heading}</span>
                    </span>
                  </div>
                )}
                {columns.map((_, x) => {
                  const picture = place(x, y, z)
                  const here = next && next[0] === x && next[1] === y && next[2] === z
                  return (
                    <div
                      role="cell"
                      key={x}
                      className={cn('relative min-w-0 bg-card', picture?.picked && 'z-10', at && at.x === x && at.y === y && at.z === z && 'z-20 ring-1 ring-foreground/60', picture && picture.id === seen && 'z-20 ring-2 ring-foreground')}
                      onMouseEnter={() => setAt({ x, y, z })}
                      onFocus={() => {
                        setAt({ x, y, z })
                        if (picture) onSee?.(picture.id)
                      }}
                      onBlur={() => setAt(null)}
                    >
                      {picture ? (
                        <Tile flat picture={picture} sheet={sheet} large={linked.on} onApply={picture.params.matrix?.set ? () => applyPlace(picture) : undefined} />
                      ) : here ? (
                        <LiveTile job={job} place={0} shape={`${width} / ${height}`} said={t('being made')} />
                      ) : (
                        <div
                          className="flex items-center justify-center text-center text-xs tabular-nums text-muted-foreground"
                          style={{ aspectRatio: `${width} / ${height}` }}
                          title={job || preview ? undefined : deleted(x, y, z) ? t('This picture was deleted') : t('Not made or abandoned')}
                        >
                          {!preview && deleted(x, y, z) && t('deleted')}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
        </div>
      ))}
    </section>
  )
}
