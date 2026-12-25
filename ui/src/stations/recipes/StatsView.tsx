import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChartNoAxesColumn } from 'lucide-react'

import { api } from '@/api'
import { CardName, useCardMarks } from '@/components/CardMark'
import { Button } from '@/components/ui/button'
import { ToggleGroup } from '@/components/ui/controls'
import { EmptyState } from '@/components/ui/empty'
import { DateRangeChip, dayKey, FilterChip } from '@/components/ui/filter'
import { modelFile } from '@/lib/captions'
import { categoryName } from '@/lib/category'
import { fileSize } from '@/lib/fileSize'
import { t } from '@/lib/i18n'
import { packName } from '@/lib/packName'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { LibraryQuery, Stats, Tally } from '@/types'
import { dayOf, SOURCE_WORDS } from './LibraryView'

type SettingKey = 'model' | 'size' | 'steps' | 'cfg' | 'sampler' | 'scheduler'
const SETTINGS: [SettingKey, string][] = [
  ['model', t('Checkpoint')],
  ['size', t('Size')],
  ['steps', t('Steps')],
  ['cfg', 'CFG'],
  ['sampler', t('Sampler')],
  ['scheduler', t('Schedule type')],
]
type Rate = 'all' | 'rated'

/** A value as the page writes it: a size the core keeps as `768x1024` reads `768 × 1024`. */
const shown = (key: string, value: unknown) => (key === 'size' ? String(value).replace(/^(\d+)\s*[x×]\s*(\d+)$/, '$1 × $2') : key === 'model' ? modelFile(value) : String(value))
/** What a numeric value sorts by: its number, a size its area; null for words, kept as they came. */
const worth = (key: SettingKey, value: string | number) => {
  if (key === 'size') return String(value).split('x').reduce((area, side) => area * Number(side), 1)
  return key === 'steps' || key === 'cfg' ? Number(value) : null
}

/** The picked of all, or of those marked either way; null when none was. */
const share = (tally: Tally, rate: Rate) => {
  const of = rate === 'all' ? tally.made : tally.picked + tally.rejected
  return of ? Math.round((tally.picked / of) * 1000) / 10 : null
}
const percent = (value: number | null) => (value === null ? t('No data') : `${value} %`)

/** One line of a table: what it is, the picked, the rejected and the rest as one bar with their counts. */
function Row({ label, hint, tally, name, rate, onOpen }: { label: string; hint?: string; tally: Tally; name?: ReactNode; rate: Rate; onOpen: () => void }) {
  const rest = tally.made - tally.picked - tally.rejected
  const said = t('{0} made, {1} picked, {2} rejected, {3} not rated', tally.made, tally.picked, tally.rejected, rest)
  const part = (count: number, className: string) => count > 0 && <span className={className} style={{ width: `${(count / tally.made) * 100}%` }} />
  return (
    <tr onClick={onOpen} className="h-8 cursor-pointer border-t border-border/50 hover:bg-accent/50" title={t('Show these pictures in the library')}>
      <td className="max-w-0 truncate pr-4">
        <button type="button" onClick={onOpen} aria-label={t('Show in the library: {0}', label)} className="max-w-full truncate align-middle outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
          {name ?? label}
          {hint && <span className="ml-2 text-xs text-muted-foreground">{hint}</span>}
        </button>
      </td>
      <td className="pr-4">
        <span role="img" aria-label={said} className="flex h-3 overflow-hidden rounded-[3px] bg-secondary">
          {part(tally.picked, 'bg-chosen')}
          {part(tally.rejected, 'bg-destructive/50')}
        </span>
      </td>
      <td className="pr-4 text-right tabular-nums">{tally.picked}</td>
      <td className="pr-4 text-right tabular-nums text-muted-foreground">{tally.rejected}</td>
      <td className="pr-4 text-right tabular-nums text-muted-foreground">{rest}</td>
      <td className="pr-4 text-right tabular-nums text-muted-foreground">{tally.made}</td>
      <td className={cn('text-right tabular-nums', share(tally, rate) === null && 'text-xs text-faint')}>{percent(share(tally, rate))}</td>
    </tr>
  )
}

function Table({ title, first, children }: { title: string; first: string; children: ReactNode }) {
  const head = 'pr-4 text-right font-normal'
  return (
    <section className="flex max-w-[960px] flex-col gap-1">
      <h2 className="text-sm font-bold">{title}</h2>
      <table className="w-full table-fixed text-sm">
        <colgroup>
          <col />
          <col className="w-[28%]" />
          <col className="w-[84px]" />
          <col className="w-[84px]" />
          <col className="w-[92px]" />
          <col className="w-[72px]" />
          <col className="w-[72px]" />
        </colgroup>
        <thead>
          <tr className="h-7 whitespace-nowrap border-b text-left text-xs text-muted-foreground">
            <th className="font-normal">{first}</th>
            <th aria-label={t('Shares')} />
            <th className={head}>{t('Picked')}</th>
            <th className={head}>{t('Rejected')}</th>
            <th className={head}>{t('Not rated')}</th>
            <th className={head}>{t('Made')}</th>
            <th className="text-right font-normal">{t('Rate')}</th>
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </section>
  )
}

const DAYS = { today: 0, week: 6, month: 29 }
type Span = keyof typeof DAYS | 'all'

/** Statistics: what gets picked and what never does, of all the pictures or of a time, a checkpoint
 * or one way of making them. A row opens its pictures in the library. */
export function StatsView() {
  const [stats, setStats] = useState<Stats | null>(null)
  const [failed, setFailed] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [model, setModel] = useState('')
  const [source, setSource] = useState('')
  const [rate, setRate] = useState<Rate>('all')
  const asking = useRef(0)
  const filters = { since: dayOf(from), until: dayOf(to, true), model, source }

  useEffect(() => {
    const number = ++asking.current
    setFailed('')
    api
      .stats(filters)
      .then((answer) => number === asking.current && setStats(answer))
      .catch((error: Error) => number === asking.current && setFailed(error.message))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to, model, source])
  // The cards' pictures: a name with one is underlined with dots and shows it on resting.
  const markOf = useCardMarks(stats?.cards ?? [])

  if (failed) return <p className="m-auto text-sm text-destructive">{failed}</p>
  if (!stats) return <p className="m-auto text-sm text-muted-foreground">{t('Counting…')}</p>
  const every = stats.all?.pictures ?? stats.pictures
  if (every === 0) {
    return (
      <EmptyState
        className="m-auto"
        icon={ChartNoAxesColumn}
        title={t('Nothing to count yet')}
        action={
          <Button variant="secondary" onClick={() => useStore.getState().goTo('compose')}>
            {t('Go to Generate')}</Button>
        }
      >
        {t('Generate pictures and pick from them: this page then says which styles and settings you take and which you never do.')}
      </EmptyState>
    )
  }

  const today = new Date()
  const daysAgo = (days: number) => dayKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() - days))
  const span: Span | '' = !from && !to ? 'all' : to === dayKey(today) ? ((Object.keys(DAYS) as (keyof typeof DAYS)[]).find((key) => from === daysAgo(DAYS[key])) ?? '') : ''
  const setSpan = (next: Span | '') => {
    setFrom(next && next !== 'all' ? daysAgo(DAYS[next]) : '')
    setTo(next && next !== 'all' ? dayKey(today) : '')
  }
  const { showInLibrary, showSettings } = useStore.getState()
  // What the page counts, with the row's own value: the library then shows just those.
  const open = (query: LibraryQuery) => showInLibrary({ ...filters, ...query })

  const never = stats.cards.filter((card) => card.picked === 0 && card.made >= 4)
  // A setting gets a table of its own when the pictures have more than one value of it.
  const several = SETTINGS.filter(([key]) => (stats.settings[key]?.length ?? 0) > 1)
  const single = SETTINGS.filter(([key]) => (stats.settings[key]?.length ?? 0) === 1)
  const whole: Tally = { made: stats.pictures, picked: stats.picked, rejected: stats.rejected }
  const numbers: [string, string][] = [
    [t('Made'), String(stats.pictures)],
    [t('Picked'), String(stats.picked)],
    [t('Rejected'), String(stats.rejected)],
    [t('Not rated'), String(stats.pictures - stats.picked - stats.rejected)],
    [rate === 'all' ? t('Picked of all') : t('Picked of rated'), percent(share(whole, rate))],
  ]
  return (
    <div className="scroll-thin min-h-0 min-w-0 flex-1 overflow-y-auto">
      <div role="group" aria-label={t('What is counted')} className="flex flex-wrap items-center gap-2 border-b border-divider px-6 py-3">
        <ToggleGroup
          value={span}
          onValueChange={setSpan}
          items={[
            { value: 'today', label: t('Today') },
            { value: 'week', label: t('7 days') },
            { value: 'month', label: t('30 days') },
            { value: 'all', label: t('All time') },
          ]}
        />
        <DateRangeChip
          name={t('Dates')}
          from={from}
          to={to}
          onChange={(start, end) => {
            setFrom(start)
            setTo(end)
          }}
        />
        <FilterChip name={t('Checkpoint')} value={model} onChange={setModel} options={(stats.all?.models ?? []).map((one) => ({ value: one.name, label: one.name, count: one.count }))} />
        <FilterChip name={t('Made with')} value={source} onChange={setSource} options={(stats.all?.sources ?? []).map((name) => ({ value: name, label: SOURCE_WORDS[name] ?? name }))} />
        <ToggleGroup
          className="ml-auto"
          value={rate}
          onValueChange={setRate}
          items={[
            { value: 'all', label: t('Picked of all'), hint: t('The picked, of all the pictures made') },
            { value: 'rated', label: t('Picked of rated'), hint: t('The picked, of those you picked or rejected: big plots do not lower it') },
          ]}
        />
      </div>
      <div className="flex flex-col gap-6 px-6 pb-6 pt-4">
        <dl className="flex flex-wrap gap-x-10 gap-y-3">
          {numbers.map(([label, value]) => (
            <div key={label} className="flex flex-col-reverse">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="text-xl font-semibold tabular-nums">{value}</dd>
            </div>
          ))}
          {stats.disk && (
            <div className="flex flex-col-reverse">
              <dt className="text-xs text-muted-foreground">
                <button type="button" onClick={() => showSettings('storage')} title={t('The folder and what is deleted by itself: in Settings')} className="underline underline-offset-2 outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
                  {t('On disk')}</button>
              </dt>
              <dd className="text-xl font-semibold tabular-nums">{fileSize(stats.disk.bytes)}</dd>
            </div>
          )}
        </dl>
        {stats.pictures === 0 ? (
          <p className="text-sm text-muted-foreground">{t('No pictures were made like that.')}</p>
        ) : (
          <>
            {never.length > 0 && (
              <p className="max-w-[960px] rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-xs leading-relaxed">
                {t('Made four times or more and never picked:')}{' '}
                {never.map((card, index) => (
                  <span key={`${card.source}\n${card.name}`}>
                    {index > 0 && ' · '}
                    <CardName card={markOf(card)}>{card.title}</CardName>
                  </span>
                ))}
              </p>
            )}
            {stats.cards.length > 0 ? (
              <Table title={t('Styles')} first={t('Style')}>
                {stats.cards.map((card) => (
                  <Row
                    key={`${card.source}\n${card.name}`}
                    label={card.title}
                    name={<CardName card={markOf(card)}>{card.title}</CardName>}
                    hint={`${categoryName(card.category)}${card.category ? ' · ' : ''}${packName(card.source)}`}
                    tally={card}
                    rate={rate}
                    onOpen={() => open({ card: { source: card.source, name: card.name } })}
                  />
                ))}
              </Table>
            ) : (
              <section className="flex flex-col gap-1">
                <h2 className="text-sm font-bold">{t('Styles')}</h2>
                <p className="text-xs text-muted-foreground">{t('None of these pictures was made with styles.')}</p>
              </section>
            )}
            {several.map(([key, title]) => (
              <Table key={key} title={title} first={t('Value')}>
                {[...stats.settings[key]]
                  .sort((a, b) => (worth(key, a.value) ?? 0) - (worth(key, b.value) ?? 0))
                  .map((row) => (
                    <Row key={String(row.value)} label={shown(key, row.value)} tally={row} rate={rate} onOpen={() => open({ [key]: String(row.value) })} />
                  ))}
              </Table>
            ))}
            {single.length > 0 && (
              <section className="flex max-w-[960px] flex-col gap-2">
                <h2 className="text-sm font-bold">{t('The same on all of them')}</h2>
                <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
                  {single.map(([key, title]) => (
                    <div key={key}>
                      <dt className="text-xs text-muted-foreground">{title}</dt>
                      <dd className="tabular-nums">{shown(key, stats.settings[key][0].value)}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}
          </>
        )}
        <p className="text-xs text-muted-foreground">{t('Imported pictures are not counted, and hires fix or an edit is not a second pick.')}</p>
      </div>
    </div>
  )
}
