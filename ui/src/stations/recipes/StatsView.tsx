import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useFamilies } from '@/lib/families'
import { ChartNoAxesColumn } from 'lucide-react'

import { api } from '@/api'
import { CardName, useCardMarks } from '@/components/CardMark'
import { Button, FOCUS, FOCUS_OUT } from '@/components/ui/button'
import { ToggleGroup, TooltipProvider } from '@/components/ui/controls'
import { EmptyState } from '@/components/ui/empty'
import { DateRangeChip, dayKey, FilterChip } from '@/components/ui/filter'
import { modelFile } from '@/lib/captions'
import { categoryName } from '@/lib/category'
import { fileSize } from '@/lib/fileSize'
import { inEnglish, storedLanguage, t } from '@/lib/i18n'
import { packName } from '@/lib/packName'
import { spread, type Stretch, type Unit } from '@/lib/statsDays'
import { cn } from '@/lib/utils'
import { useWork } from '@/lib/work'
import { useStore } from '@/store'
import type { LibraryQuery, Stats, Tally } from '@/types'
import { dayOf, SOURCE_WORDS, TIMES } from './LibraryView'
import { Bars, inWords, percent, PICKED, rateSaid, REST, share, type Bar, type Rate } from './StatsBars'

type SettingKey = 'model' | 'size' | 'steps' | 'cfg' | 'sampler' | 'scheduler'
const SETTINGS: [SettingKey, string][] = [
  ['model', t('Checkpoint')],
  ['size', t('Size')],
  ['steps', t('Steps')],
  ['cfg', 'CFG'],
  ['sampler', t('Sampler')],
  ['scheduler', t('Schedule type')],
]
/** What the list shows, one at a time. */
type Tab = 'cards' | 'model' | 'lora' | 'sampler' | 'scheduler'
const TABS: { value: Tab; label: string; none: string }[] = [
  { value: 'cards', label: t('Styles'), none: t('None of these pictures was made with styles.') },
  { value: 'model', label: t('Checkpoints'), none: t('None of these pictures says it.') },
  { value: 'lora', label: 'LoRA', none: t('None of these pictures was made with a LoRA.') },
  { value: 'sampler', label: t('Sampler'), none: t('None of these pictures says it.') },
  { value: 'scheduler', label: t('Schedule type'), none: t('None of these pictures says it.') },
]
/** The settings with bars of their own, and how many of their values have room side by side. */
type ChartKey = 'steps' | 'cfg' | 'size' | 'time'
const CHARTS: { key: ChartKey; title: string; room: number }[] = [
  { key: 'steps', title: t('Steps'), room: 7 },
  { key: 'cfg', title: 'CFG', room: 7 },
  { key: 'size', title: t('Size'), room: 4 },
  { key: 'time', title: t('Time of day'), room: 4 },
]
const SPREAD: Record<Unit, string> = { day: t('By day'), week: t('By week'), month: t('By month'), year: t('By year') }
/** The hours of each time of day, as the server counts them (library.rs part_of_day). */
const HOURS: Record<string, string> = { morning: '6:00–12:00', day: '12:00–18:00', evening: '18:00–24:00', night: '0:00–6:00' }
/** So many rows before `Show all`. */
const ROWS = 8

/** A value as the page writes it: a size the core keeps as `768x1024` reads `768 × 1024`. */
const shown = (key: string, value: unknown) =>
  key === 'size' ? String(value).replace(/^(\d+)\s*[x×]\s*(\d+)$/, '$1 × $2') : key === 'model' ? modelFile(value) : key === 'time' ? (TIMES[String(value)] ?? String(value)) : String(value)
/** What a value sorts by: its number, a size its area, a time of day its place in it. */
const worth = (key: ChartKey, value: string | number) => {
  if (key === 'size') return String(value).split('x').reduce((area, side) => area * Number(side), 1)
  return key === 'time' ? Object.keys(TIMES).indexOf(String(value)) : Number(value)
}

/** A stretch of days in words, `short` for the line under the bars. */
function stretchName({ from, to }: Stretch, unit: Unit, short: boolean) {
  const language = inEnglish() ? 'en-GB' : storedLanguage()
  const [start, end] = [from, to].map((day) => new Date(`${day}T00:00:00`))
  if (unit === 'year') return String(start.getFullYear())
  if (unit === 'month') return start.toLocaleDateString(language, { month: short ? 'short' : 'long', year: 'numeric' })
  if (short) return start.toLocaleDateString(language, { day: 'numeric', month: 'short' })
  const whole = new Intl.DateTimeFormat(language, { day: 'numeric', month: 'long', year: 'numeric' })
  return from === to ? whole.format(start) : whole.formatRange(start, end)
}

/** A part of the page. */
function Part({ title, aside, className, children }: { title?: string; aside?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className={cn('flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-4', className)}>
      {(title || aside) && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          {title && <h2 className="text-sm font-bold">{title}</h2>}
          {aside}
        </div>
      )}
      {children}
    </section>
  )
}

/** One of the four numbers at the top. */
function Figure({ title, value, note, small }: { title: ReactNode; value: ReactNode; note?: ReactNode; small?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col rounded-lg border bg-card px-4 py-3">
      <dt className="text-xs text-muted-foreground">{title}</dt>
      <dd className="flex min-w-0 flex-col">
        <span className={cn('flex h-9 min-w-0 items-center font-semibold tabular-nums', small ? 'text-lg' : 'text-3xl')}>{value}</span>
        {note && <span className="text-xs text-muted-foreground">{note}</span>}
      </dd>
    </div>
  )
}

interface Line {
  key: string
  label: string
  hint?: string
  name?: ReactNode
  tally: Tally
  query: LibraryQuery
}

/** One line of the list: its name, a bar as long as what was made of it, and its numbers. */
function Row({ line, most, rate, narrow, onOpen }: { line: Line; most: number; rate: Rate; /** In a small part: the bar and the picked alone, the rest said on resting. */ narrow?: boolean; onOpen: (query: LibraryQuery) => void }) {
  const { label, hint, name, tally } = line
  const part = (count: number, className: string) => count > 0 && <span className={cn('min-w-[2px]', className)} style={{ width: `${(count / most) * 100}%` }} />
  const open = () => onOpen(line.query)
  const said = `${inWords(tally)}. ${rateSaid(tally, rate)}`
  return (
    <tr onClick={open} title={said} className="h-8 cursor-pointer hover:bg-accent/50">
      <td className="max-w-0 truncate pr-3">
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            open()
          }}
          aria-label={t('Show in the library: {0}', label)}
          className={cn('max-w-full truncate align-middle', FOCUS)}
        >
          {name ?? label}
          {hint && <span className="ml-2 text-xs text-muted-foreground">{hint}</span>}
        </button>
      </td>
      <td className="pr-3">
        <span role="img" aria-label={said} className="flex h-3.5 gap-0.5">
          {part(tally.picked, PICKED)}
          {part(tally.made - tally.picked, cn('rounded-r-[3px]', REST))}
        </span>
      </td>
      <td className="whitespace-nowrap text-right tabular-nums text-muted-foreground">
        <b className="font-semibold text-foreground">{tally.picked}</b> {t('of {0}', tally.made)}
      </td>
      {!narrow && (
        <>
          <td className="pl-3 text-right tabular-nums text-muted-foreground">{tally.rejected}</td>
          <td className={cn('whitespace-nowrap pl-3 text-right tabular-nums', share(tally, rate) === null && 'text-xs text-muted-foreground')}>{percent(share(tally, rate))}</td>
        </>
      )}
    </tr>
  )
}

function Table({ label, lines, rate, narrow, onOpen }: { label: string; lines: Line[]; rate: Rate; narrow?: boolean; onOpen: (query: LibraryQuery) => void }) {
  const most = Math.max(...lines.map((line) => line.tally.made))
  return (
    <table aria-label={label} className={cn('w-full table-fixed', narrow ? 'text-xs' : 'text-sm')}>
      <colgroup>
        <col className={narrow ? 'w-[34%]' : 'w-[36%]'} />
        <col />
        <col className={narrow ? 'w-[76px]' : 'w-[104px]'} />
        {!narrow && <col className="w-[84px]" />}
        {!narrow && <col className="w-[72px]" />}
      </colgroup>
      <thead className={narrow ? 'sr-only' : undefined}>
        <tr className="h-7 whitespace-nowrap text-left text-xs text-muted-foreground">
          <th className="font-normal">{t('Name')}</th>
          <th aria-label={t('Shares')} />
          <th className="text-right font-normal">{t('Picked')}</th>
          {!narrow && <th className="pl-3 text-right font-normal">{t('Rejected')}</th>}
          {!narrow && <th className="pl-3 text-right font-normal">{t('Rate')}</th>}
        </tr>
      </thead>
      <tbody>{lines.map((line) => <Row key={line.key} line={line} most={most} rate={rate} narrow={narrow} onOpen={onOpen} />)}</tbody>
    </table>
  )
}

const MORE_LINK = cn('self-start rounded text-xs text-muted-foreground underline underline-offset-[3px] hover:text-foreground', FOCUS)

/** The values of one setting side by side: the most used where there is no room for each, and all of
 * them as a list on asking. */
function Chart({ name, title, room, rows, rate, onOpen }: { name: ChartKey; title: string; room: number; rows: Stats['settings'][string]; rate: Rate; onOpen: (query: LibraryQuery) => void }) {
  const [all, setAll] = useWork(`stats:all:${name}`, '', false)
  const inOrder = (list: typeof rows) => [...list].sort((a, b) => worth(name, a.value) - worth(name, b.value))
  const query = (value: string | number): LibraryQuery => ({ [name]: String(value) })
  const more = rows.length > room
  // The server lists the most picked first.
  const best = rows[0].picked > 0 ? rows[0] : null
  const bars = inOrder([...rows].sort((a, b) => b.made - a.made).slice(0, room)).map(
    (row): Bar => ({
      key: String(row.value),
      label: shown(name, row.value),
      name: name === 'time' ? `${shown(name, row.value)}, ${HOURS[String(row.value)]}` : `${title} ${shown(name, row.value)}`,
      tally: row,
      onOpen: () => onOpen(query(row.value)),
    }),
  )
  return (
    <Part title={title}>
      <p className="-mt-2.5 text-xs text-muted-foreground">{best ? t('Picked most: {0}', shown(name, best.value)) : t('Nothing picked yet')}</p>
      {more && all ? (
        <Table narrow label={title} rate={rate} onOpen={onOpen} lines={inOrder(rows).map((row) => ({ key: String(row.value), label: shown(name, row.value), tally: row, query: query(row.value) }))} />
      ) : (
        <div className="mt-auto">
          <Bars label={title} bars={bars} rate={rate} height={110} wrap={name === 'size'} />
        </div>
      )}
      {more && (
        <button type="button" aria-expanded={all} className={MORE_LINK} onClick={() => setAll(!all)}>
          {all ? t('Show fewer') : t('Show all {0}', rows.length)}
        </button>
      )}
    </Part>
  )
}

const DAYS = { today: 0, week: 6, month: 29 }
/** So many styles never picked before `Show all`. */
const NEVER = 12
type Span = keyof typeof DAYS | 'all'

/** Statistics: what gets picked and what never does, of all the pictures or of a time, a checkpoint
 * or one way of making them. A row, a bar or a picture opens it in the library. */
export function StatsView() {
  const [stats, setStats] = useState<Stats | null>(null)
  const [failed, setFailed] = useState('')
  const [from, setFrom] = useWork('stats:from', '', '')
  const [to, setTo] = useWork('stats:to', '', '')
  const [model, setModel] = useWork('stats:model', '', '')
  const [family, setFamily] = useWork<{ base: string; models: string[] } | null>('stats:family', '', null)
  const [source, setSource] = useWork('stats:source', '', '')
  const [rate, setRate] = useWork<Rate>('stats:rate', '', 'all')
  const [tab, setTab] = useWork<Tab>('stats:tab', '', 'cards')
  const [by, setBy] = useWork<'picked' | 'made'>('stats:by', '', 'picked')
  const [all, setAll] = useWork('stats:all', '', false)
  const [allNever, setAllNever] = useWork('stats:never', '', false)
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
  // The server gives the most picked first.
  const ranked = <Row extends Tally>(rows: Row[]) => (by === 'picked' ? rows : [...rows].sort((a, b) => b.made - a.made || b.picked - a.picked))
  const cards = ranked(stats?.cards ?? [])
  const cut = <One,>(list: One[], whole: boolean, room: number) => (whole ? list : list.slice(0, room))
  const never = (stats?.cards ?? []).filter((card) => card.picked === 0 && card.made >= 4)
  const neverShown = cut(never, allNever, NEVER)
  // The pictures of the styles in sight: a name with one is underlined with dots and shows it on resting.
  const markOf = useCardMarks(tab === 'cards' ? [...cut(cards, all, ROWS), ...neverShown] : [])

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

  const settings = stats.settings
  const single = SETTINGS.filter(([key]) => (settings[key]?.length ?? 0) === 1)
  const charts = CHARTS.filter(({ key }) => (settings[key]?.length ?? 0) > 1)
  const whole: Tally = { made: stats.pictures, picked: stats.picked, rejected: stats.rejected }
  const { unit, bars } = spread(stats.days ?? [], from, to)
  // A name under every so many bars, so that they do not run into one another.
  const step = Math.ceil(bars.length / (unit === 'month' ? 7 : 8))
  const styleLine = (card: Stats['cards'][number]): Line => ({
    key: `${card.source}\n${card.name}`,
    label: card.title,
    name: <CardName card={markOf(card)}>{card.title}</CardName>,
    hint: `${categoryName(card.category)}${card.category ? ' · ' : ''}${packName(card.source)}`,
    tally: card,
    query: { card: { source: card.source, name: card.name } },
  })
  const settingLine = (key: Exclude<Tab, 'cards'>, row: Stats['settings'][string][number]): Line => ({ key: String(row.value), label: shown(key, row.value), tally: row, query: { [key]: String(row.value) } })
  const count = tab === 'cards' ? cards.length : (settings[tab]?.length ?? 0)
  const lines = tab === 'cards' ? cut(cards, all, ROWS).map(styleLine) : cut(ranked(settings[tab] ?? []), all, ROWS).map((row) => settingLine(tab, row))
  // What is picked most: a style, without one a checkpoint.
  const favourite = stats.cards[0]?.picked > 0 ? { line: styleLine(stats.cards[0]), note: t('Style, {0} of {1}', stats.cards[0].picked, stats.cards[0].made) } : settings.model?.[0]?.picked > 0 ? { line: settingLine('model', settings.model[0]), note: t('Checkpoint, {0} of {1}', settings.model[0].picked, settings.model[0].made) } : null
  const last = stats.last ?? []
  const openPicture = (index: number) => {
    open({ mark: 'picked' })
    useStore.getState().view({ ids: last.map((one) => one.final || one.id), index, beside: null })
  }
  const side = charts.length + (single.length ? 1 : 0)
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
      <main className="scroll-thin min-h-0 flex-1 overflow-y-auto p-4 max-xl:p-3">
        <TooltipProvider delayDuration={150}>
          <div className="mx-auto grid max-w-[1700px] grid-cols-12 gap-3">
            <dl aria-label={t('In all')} className="col-span-12 grid grid-cols-4 gap-3 max-lg:grid-cols-2">
              <Figure title={t('Made')} value={stats.pictures} note={t('{0} rejected, {1} not rated', stats.rejected, stats.pictures - stats.picked - stats.rejected)} />
              <Figure title={t('Picked')} value={stats.picked} note={share(whole, rate) === null ? t('No data') : rate === 'all' ? t('{0} of all', percent(share(whole, rate))) : t('{0} of rated', percent(share(whole, rate)))} />
              <Figure
                small
                title={t('Picked most')}
                value={
                  favourite ? (
                    <button type="button" title={favourite.line.label} aria-label={t('Show in the library: {0}', favourite.line.label)} onClick={() => open(favourite.line.query)} className={cn('min-w-0 truncate rounded hover:underline', FOCUS)}>
                      {favourite.line.label}
                    </button>
                  ) : (
                    <span className="text-sm font-normal text-muted-foreground">{t('Nothing picked yet')}</span>
                  )
                }
                note={favourite?.note}
              />
              {stats.disk && (
                <Figure
                  title={
                    <button type="button" onClick={() => showSettings('storage')} title={t('The folder and what is deleted by itself: in Settings')} className={cn('underline underline-offset-2 hover:text-foreground', FOCUS)}>
                      {t('On disk')}</button>
                  }
                  value={fileSize(stats.disk.bytes)}
                />
              )}
            </dl>
            {stats.pictures === 0 ? (
              <p className="col-span-12 text-sm text-muted-foreground">{t('No pictures were made like that.')}</p>
            ) : (
              <>
                {bars.filter((one) => one.made > 0).length > 1 && (
                  <Part
                    title={SPREAD[unit]}
                    className="col-span-12"
                    aside={
                      <p aria-hidden className="flex gap-4 text-xs text-muted-foreground">
                        <span className="flex items-center gap-1.5"><span className={cn('size-2.5 rounded-[2px]', PICKED)} />{t('Picked')}</span>
                        <span className="flex items-center gap-1.5"><span className={cn('size-2.5 rounded-[2px]', REST)} />{t('The rest')}</span>
                      </p>
                    }
                  >
                    <Bars
                      label={SPREAD[unit]}
                      rate={rate}
                      height={132}
                      bars={bars.map((one, index) => ({
                        key: one.from,
                        label: index % step === 0 ? stretchName(one, unit, true) : '',
                        name: stretchName(one, unit, false),
                        tally: one,
                        onOpen: () => open({ since: dayOf(one.from), until: dayOf(one.to, true) }),
                      }))}
                    />
                  </Part>
                )}
                <Part className={cn('col-span-12', side > 0 && 'xl:col-span-7')}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <ToggleGroup label={t('What is listed')} value={tab} onValueChange={(next) => (setTab(next), setAll(false))} items={TABS} />
                    <ToggleGroup label={t('Order')} value={by} onValueChange={setBy} items={[{ value: 'picked', label: t('Most picked') }, { value: 'made', label: t('Most made') }]} />
                  </div>
                  {lines.length > 0 ? (
                    <Table label={TABS.find((one) => one.value === tab)!.label} lines={lines} rate={rate} onOpen={open} />
                  ) : (
                    <p className="text-sm text-muted-foreground">{TABS.find((one) => one.value === tab)!.none}</p>
                  )}
                  {count > ROWS && (
                    <button type="button" aria-expanded={all} className={MORE_LINK} onClick={() => setAll(!all)}>
                      {all ? t('Show fewer') : t('Show all {0}', count)}
                    </button>
                  )}
                  {tab === 'cards' && never.length > 0 && (
                    <section aria-label={t('Never picked')} className="flex flex-col gap-2 pt-1">
                      <div>
                        <h2 className="text-sm font-bold">{t('Never picked')}</h2>
                        <p className="text-xs text-muted-foreground">{t('Made four times or more.')}</p>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {neverShown.map((card) => (
                          <button
                            key={`${card.source}\n${card.name}`}
                            type="button"
                            title={t('Show these pictures in the library')}
                            aria-label={t('Show in the library: {0}', card.title)}
                            onClick={() => open({ card: { source: card.source, name: card.name } })}
                            className={cn('flex h-7 max-w-full items-center gap-1.5 rounded-md border border-input bg-raised px-2 text-xs hover:border-foreground/40 hover:bg-accent active:bg-selected', FOCUS)}
                          >
                            <span className="min-w-0 truncate"><CardName card={markOf(card)}>{card.title}</CardName></span>
                            <span className="tabular-nums text-muted-foreground">{card.made}</span>
                          </button>
                        ))}
                      </div>
                      {never.length > NEVER && (
                        <button type="button" aria-expanded={allNever} className={MORE_LINK} onClick={() => setAllNever(!allNever)}>
                          {allNever ? t('Show fewer') : t('Show all {0}', never.length)}
                        </button>
                      )}
                    </section>
                  )}
                </Part>
                {side > 0 && (
                  <div className="col-span-12 grid grid-cols-2 content-start gap-3 xl:col-span-5">
                    {charts.map(({ key, title, room }) => <Chart key={key} name={key} title={title} room={room} rows={settings[key]} rate={rate} onOpen={open} />)}
                    {single.length > 0 && (
                      <Part title={t('The same on all of them')} className={side % 2 ? 'col-span-2' : undefined}>
                        <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
                          {single.map(([key, title]) => (
                            <div key={key} className="min-w-0">
                              <dt className="text-xs text-muted-foreground">{title}</dt>
                              <dd className="break-words tabular-nums">{shown(key, settings[key][0].value)}</dd>
                            </div>
                          ))}
                        </dl>
                      </Part>
                    )}
                  </div>
                )}
                {last.length > 0 && (
                  <Part title={t('Last picked')} className="col-span-12">
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-2.5">
                      {last.map((one, index) => (
                        <button key={one.id} type="button" title={one.prompt || t('No prompt')} aria-label={t('Open in the library: {0}', one.prompt || t('No prompt'))} onClick={() => openPicture(index)} className={cn('h-[150px] overflow-hidden rounded-md bg-sunken hover:opacity-90', FOCUS_OUT)}>
                          <img src={api.imageUrl(one.final || one.id, 'thumb')} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
                        </button>
                      ))}
                    </div>
                  </Part>
                )}
              </>
            )}
            <p className="col-span-12 text-xs text-muted-foreground">{t('Deleted pictures are counted too. Imported ones are not, and hires fix or an edit is not a second pick.')}</p>
          </div>
        </TooltipProvider>
      </main>
    </div>
  )
}
