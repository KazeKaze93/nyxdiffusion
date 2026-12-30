import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useFamilies } from '@/lib/families'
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
import { useWork } from '@/lib/work'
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
        <span role="img" aria-label={said} className="flex h-3 overflow-hidden rounded-[3px] bg-input/40">
          {part(tally.picked, 'bg-chosen')}
          {part(tally.rejected, 'bg-destructive/50')}
        </span>
      </td>
      <td className="pr-4 text-right tabular-nums">{tally.picked}</td>
      <td className="pr-4 text-right tabular-nums text-muted-foreground">{tally.rejected}</td>
      <td className="pr-4 text-right tabular-nums text-muted-foreground">{rest}</td>
      <td className="pr-4 text-right tabular-nums text-muted-foreground">{tally.made}</td>
      <td className={cn('text-right font-semibold tabular-nums', share(tally, rate) === null && 'text-xs font-normal text-faint')}>{percent(share(tally, rate))}</td>
    </tr>
  )
}

/** `named`: the columns are named over it; the tables under the first have the same ones. */
function Table({ title, first, named, children }: { title: string; first: string; named?: boolean; children: ReactNode }) {
  const head = 'pr-4 text-right font-normal'
  return (
    <section className="flex flex-col gap-1">
      <h2 className="text-sm font-bold">{title}</h2>
      <table className="relative w-full table-fixed text-sm">
        <colgroup>
          <col />
          <col className="w-[26%] max-xl:w-[14%]" />
          <col className="w-[96px] max-xl:w-[76px]" />
          <col className="w-[96px] max-xl:w-[76px]" />
          <col className="w-[104px] max-xl:w-[80px]" />
          <col className="w-[80px] max-xl:w-[64px]" />
          <col className="w-[80px] max-xl:w-[64px]" />
        </colgroup>
        <thead className={named ? undefined : 'sr-only'}>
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
  const [from, setFrom] = useWork('stats:from', '', '')
  const [to, setTo] = useWork('stats:to', '', '')
  const [model, setModel] = useWork('stats:model', '', '')
  const [family, setFamily] = useWork<{ base: string; models: string[] } | null>('stats:family', '', null)
  const [source, setSource] = useWork('stats:source', '', '')
  const [rate, setRate] = useWork<Rate>('stats:rate', '', 'all')
  const asking = useRef(0)
  const [again, setAgain] = useState(0)
  const filters = { since: dayOf(from), until: dayOf(to, true), model, source, ...(family ?? {}) }

  useEffect(() => {
    const number = ++asking.current
    setFailed('')
    api
      .stats(filters)
      .then((answer) => number === asking.current && setStats(answer))
      .catch((error: Error) => number === asking.current && setFailed(error.message))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to, model, source, family, again])
  const families = useFamilies(stats?.all?.models)
  // The cards' pictures: a name with one is underlined with dots and shows it on resting.
  const markOf = useCardMarks(stats?.cards ?? [])

  if (failed) {
    return (
      <div className="m-auto flex flex-col items-center gap-3">
        <p role="alert" className="text-sm text-destructive">{failed}</p>
        <Button variant="outline" size="sm" onClick={() => setAgain(again + 1)}>{t('Try again')}</Button>
      </div>
    )
  }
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
  // What the page counts, with the row's own value: the library then shows just those, so no
  // imported picture of the same value.
  const open = (query: LibraryQuery) => showInLibrary({ ...filters, source: source || 'here', ...query })

  const never = stats.cards.filter((card) => card.picked === 0 && card.made >= 4)
  // A setting gets a table of its own when the pictures have more than one value of it.
  const several = SETTINGS.filter(([key]) => (stats.settings[key]?.length ?? 0) > 1)
  const single = SETTINGS.filter(([key]) => (stats.settings[key]?.length ?? 0) === 1)
  const whole: Tally = { made: stats.pictures, picked: stats.picked, rejected: stats.rejected }
  const numbers: [string, string, string?][] = [
    [t('Made'), String(stats.pictures)],
    [t('Picked'), String(stats.picked), 'bg-chosen'],
    [t('Rejected'), String(stats.rejected), 'bg-destructive/50'],
    [t('Not rated'), String(stats.pictures - stats.picked - stats.rejected), 'bg-input/40'],
  ]
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div role="group" aria-label={t('What is counted')} className="flex flex-wrap items-center gap-2 border-b border-divider px-4 py-2">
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
        {(families.options.length > 1 || family) && (
          <FilterChip name={t('Model family')} value={family?.base ?? ''} options={families.options}
            onChange={(base) => {
              setFamily(base ? { base, models: families.names(base) } : null)
              if (base && !families.names(base).includes(model)) setModel('')
            }} />
        )}
        <FilterChip name={t('Checkpoint')} value={model} onChange={setModel} options={(stats.all?.models ?? []).filter((one) => !family || family.models.includes(one.name)).map((one) => ({ value: one.name, label: one.name, count: one.count }))} />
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
      <div className="flex min-h-0 flex-1">
        <aside aria-label={t('In all')} className="scroll-thin flex w-72 shrink-0 flex-col gap-5 overflow-y-auto border-r border-divider p-4 max-xl:w-56 max-xl:p-3">
          <div>
            <p className="text-3xl font-semibold tabular-nums">{percent(share(whole, rate))}</p>
            <p className="text-sm text-muted-foreground">{rate === 'all' ? t('Picked of all') : t('Picked of rated')}</p>
            <span aria-hidden className="mt-3 flex h-3 overflow-hidden rounded-[3px] bg-input/40">
              <span className="bg-chosen" style={{ width: `${(whole.picked / (whole.made || 1)) * 100}%` }} />
              <span className="bg-destructive/50" style={{ width: `${(whole.rejected / (whole.made || 1)) * 100}%` }} />
            </span>
          </div>
          <dl className="flex flex-col text-sm">
            {numbers.map(([label, value, colour]) => (
              <div key={label} className="flex min-h-9 items-center gap-2 border-t border-border/50">
                {colour && <span aria-hidden className={cn('size-2.5 shrink-0 rounded-[2px]', colour)} />}
                <dt className="flex-1 text-muted-foreground">{label}</dt>
                <dd className="font-semibold tabular-nums">{value}</dd>
              </div>
            ))}
            {stats.disk && (
              <div className="flex min-h-9 items-center gap-2 border-t border-border/50">
                <dt className="flex-1 text-muted-foreground">
                  <button type="button" onClick={() => showSettings('storage')} title={t('The folder and what is deleted by itself: in Settings')} className="underline underline-offset-2 outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
                    {t('On disk')}</button>
                </dt>
                <dd className="font-semibold tabular-nums">{fileSize(stats.disk.bytes)}</dd>
              </div>
            )}
          </dl>
          {never.length > 0 && (
            <p className="rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-xs leading-relaxed">
              {t('Made four times or more and never picked:')}{' '}
              {never.map((card, index) => (
                <span key={`${card.source}\n${card.name}`}>
                  {index > 0 && ' · '}
                  <CardName card={markOf(card)}>{card.title}</CardName>
                </span>
              ))}
            </p>
          )}
          {single.length > 0 && (
            <section className="flex flex-col gap-2">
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
          <p className="mt-auto text-xs text-muted-foreground">{t('Deleted pictures are counted too. Imported ones are not, and hires fix or an edit is not a second pick.')}</p>
        </aside>
        <main className="scroll-thin flex min-w-0 flex-1 flex-col gap-5 overflow-y-auto p-4">
          {stats.pictures === 0 ? (
            <p className="text-sm text-muted-foreground">{t('No pictures were made like that.')}</p>
          ) : (
            <>
              {stats.cards.length > 0 ? (
                <Table named title={t('Styles')} first={t('Name')}>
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
              {several.map(([key, title], index) => (
                <Table key={key} named={!stats.cards.length && index === 0} title={title} first={t('Value')}>
                  {[...stats.settings[key]]
                    .sort((a, b) => (worth(key, a.value) ?? 0) - (worth(key, b.value) ?? 0))
                    .map((row) => (
                      <Row key={String(row.value)} label={shown(key, row.value)} tally={row} rate={rate} onOpen={() => open({ [key]: String(row.value) })} />
                    ))}
                </Table>
              ))}
            </>
          )}
        </main>
      </div>
    </div>
  )
}
