import { useEffect, useState, type ReactNode } from 'react'

import { api } from '@/api'
import type { Stats, Tally } from '@/types'

const SETTINGS: [string, string][] = [
  ['model', 'Checkpoint'],
  ['sampler', 'Sampler'],
  ['scheduler', 'Schedule'],
  ['steps', 'Steps'],
  ['cfg', 'CFG'],
  ['size', 'Size'],
]

const shortModel = (value: string | number) =>
  String(value)
    .replace(/\s*\[[0-9a-f]+\]$/, '')
    .replace(/\\/g, '/')
    .split('/')
    .pop() ?? ''

/** One line of a table: what it is, how often it was made, and how much of that was picked. */
function Row({ label, hint, tally }: { label: string; hint?: string; tally: Tally }) {
  const share = tally.made ? tally.picked / tally.made : 0
  return (
    <tr className="border-t">
      <td className="max-w-0 truncate py-1 pr-3" title={hint ?? label}>
        {label}
        {hint && <span className="ml-2 text-[11px] text-muted-foreground">{hint}</span>}
      </td>
      <td className="w-14 py-1 text-right tabular-nums text-muted-foreground">{tally.made}</td>
      <td className="w-14 py-1 text-right tabular-nums">{tally.picked}</td>
      <td className="w-14 py-1 text-right tabular-nums text-muted-foreground">{tally.rejected || ''}</td>
      <td className="w-40 py-1 pl-3">
        <span className="flex items-center gap-2">
          <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-secondary" aria-hidden>
            <span className="block h-full bg-chosen" style={{ width: `${Math.round(share * 100)}%` }} />
          </span>
          <span className="w-9 text-right text-[11px] tabular-nums text-muted-foreground">{Math.round(share * 100)}%</span>
        </span>
      </td>
    </tr>
  )
}

function Table({ title, first, children }: { title: string; first: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <h2 className="text-sm font-medium">{title}</h2>
      <table className="w-full table-fixed text-xs">
        <thead>
          <tr className="text-left text-[11px] text-muted-foreground">
            <th className="py-1 font-normal">{first}</th>
            <th className="w-14 py-1 text-right font-normal">Made</th>
            <th className="w-14 py-1 text-right font-normal">Picked</th>
            <th className="w-14 py-1 text-right font-normal">Rejected</th>
            <th className="w-40 py-1 pl-3 font-normal">Share picked</th>
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </section>
  )
}

/** Statistics: what gets picked and what never does, counted over the pictures of the sheets. */
export function StatsView() {
  const [stats, setStats] = useState<Stats | null>(null)
  const [failed, setFailed] = useState('')

  useEffect(() => {
    api
      .stats()
      .then(setStats)
      .catch((error: Error) => setFailed(error.message))
  }, [])

  if (failed) return <p className="m-auto text-sm text-destructive">{failed}</p>
  if (!stats) return <p className="m-auto text-sm text-muted-foreground">Counting…</p>
  if (stats.pictures === 0) {
    return (
      <p className="m-auto max-w-md p-8 text-center text-sm text-muted-foreground">
        Nothing to count yet. Make sheets and pick from them: this page then says which cards and settings you take and which you never do.
      </p>
    )
  }
  const never = stats.cards.filter((card) => card.picked === 0 && card.made >= 4)
  return (
    <div className="scroll-thin min-h-0 min-w-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-6 p-6">
        <p className="text-sm">
          <span className="tabular-nums">{stats.pictures}</span> pictures on the sheets, <span className="tabular-nums">{stats.picked}</span> picked
          {stats.rejected ? (
            <>
              , <span className="tabular-nums">{stats.rejected}</span> rejected
            </>
          ) : null}
          . <span className="text-muted-foreground">Pictures taken in from outside are not counted.</span>
        </p>
        {never.length > 0 && (
          <p className="rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-xs leading-relaxed">
            Made four times or more and never picked: {never.map((card) => card.title).join(' · ')}
          </p>
        )}
        {stats.cards.length > 0 && (
          <Table title="Cards" first="Card">
            {stats.cards.map((card) => (
              <Row
                key={`${card.source}\n${card.name}`}
                label={card.title}
                hint={`${card.category}${card.category ? ' · ' : ''}${card.source.replace(/\.csv$/i, '').replace(/^styles[_-]?/i, '')}`}
                tally={card}
              />
            ))}
          </Table>
        )}
        {SETTINGS.map(([key, title]) =>
          (stats.settings[key]?.length ?? 0) > 1 ? (
            <Table key={key} title={title} first="Value">
              {stats.settings[key].map((row) => (
                <Row key={String(row.value)} label={key === 'model' ? shortModel(row.value) : String(row.value)} tally={row} />
              ))}
            </Table>
          ) : null,
        )}
        <p className="text-[11px] text-muted-foreground">
          A setting is listed when the sheets have more than one value of it. Finishing or fixing a picture is not a second choice and is not
          counted.
        </p>
      </div>
    </div>
  )
}
