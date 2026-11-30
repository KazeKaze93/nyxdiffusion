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

/** One line of a table: what it is, how often it was made, and how much of that was picked. */
function Row({ label, hint, tally }: { label: string; hint?: string; tally: Tally }) {
  const share = Math.round((tally.made ? tally.picked / tally.made : 0) * 100)
  return (
    <tr className="h-[30px] border-t border-border/50">
      <td className="max-w-0 truncate pr-3" title={hint ? `${label} · ${hint}` : label}>
        {label}
        {hint && <span className="ml-2 text-xs text-muted-foreground">{hint}</span>}
      </td>
      <td className="text-right tabular-nums text-muted-foreground">{tally.made}</td>
      <td className="text-right tabular-nums">{tally.picked}</td>
      <td className="text-right tabular-nums text-muted-foreground">{tally.rejected || ''}</td>
      <td className="pl-4">
        <span role="img" aria-label={`${share}% picked`} className="block h-1.5 overflow-hidden rounded-[3px] bg-secondary">
          <span className="block h-full bg-chosen" style={{ width: `${share}%` }} />
        </span>
      </td>
      <td className="text-right text-xs tabular-nums text-muted-foreground">{share}%</td>
    </tr>
  )
}

function Table({ title, first, children }: { title: string; first: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <h2 className="text-sm font-bold">{title}</h2>
      <table className="w-full table-fixed text-[13px]">
        <colgroup>
          <col />
          <col className="w-14" />
          <col className="w-14" />
          <col className="w-16" />
          <col className="w-[136px]" />
          <col className="w-11" />
        </colgroup>
        <thead>
          <tr className="h-7 border-b text-left text-xs text-muted-foreground">
            <th className="font-normal">{first}</th>
            <th className="text-right font-normal">Made</th>
            <th className="text-right font-normal">Picked</th>
            <th className="text-right font-normal">Rejected</th>
            <th className="pl-4 font-normal" colSpan={2}>
              Share picked
            </th>
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </section>
  )
}

/** Statistics: what gets picked and what never does, counted over the pictures of the sheets.
 * The cards at the left, the settings at the right; in a narrow window one under the other. */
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
  // A setting gets a table of its own when the sheets have more than one value of it; the
  // ones with a single value are said in one box, so that they are not silently absent.
  const several = SETTINGS.filter(([key]) => (stats.settings[key]?.length ?? 0) > 1)
  const single = SETTINGS.filter(([key]) => (stats.settings[key]?.length ?? 0) === 1)
  return (
    <div className="scroll-thin min-h-0 min-w-0 flex-1 overflow-y-auto">
      <div className="flex flex-col gap-4 px-6 pb-6 pt-4">
        <div>
          <p className="text-[15px]">
            <b className="tabular-nums">{stats.pictures}</b> pictures on the sheets, <b className="tabular-nums">{stats.picked}</b> picked
            {stats.rejected ? (
              <>
                , <b className="tabular-nums">{stats.rejected}</b> rejected
              </>
            ) : null}
            .
          </p>
          <p className="text-[13px] text-muted-foreground">Pictures taken in from outside are not counted.</p>
        </div>
        {never.length > 0 && (
          <p className="rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-xs leading-relaxed">
            Made four times or more and never picked: {never.map((card) => card.title).join(' · ')}
          </p>
        )}
        {/* Two columns of equal width from a window of 1200 pixels on; one column under that. */}
        <div className="grid grid-cols-1 items-start gap-x-10 gap-y-6 min-[1200px]:grid-cols-2">
          {stats.cards.length > 0 ? (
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
          ) : (
            <section className="flex flex-col gap-1">
              <h2 className="text-sm font-bold">Cards</h2>
              <p className="text-xs text-muted-foreground">No picture on the sheets was made with cards.</p>
            </section>
          )}
          <div className="flex flex-col gap-6">
            {single.length > 0 && (
              <section className="flex flex-col gap-2">
                <h2 className="text-sm font-bold">Settings</h2>
                <dl className="grid grid-cols-[96px_1fr] gap-x-3 gap-y-1.5 rounded-[6px] bg-card px-3.5 py-3 text-[13px]">
                  {single.map(([key, title]) => (
                    <div key={key} className="contents">
                      <dt className="text-xs leading-5 text-muted-foreground">{title}</dt>
                      <dd className="min-w-0 break-words tabular-nums">{String(stats.settings[key][0].value)}</dd>
                    </div>
                  ))}
                </dl>
                <p className="text-xs leading-snug text-muted-foreground">
                  The same on all {stats.pictures} pictures, so there is nothing to compare yet. A setting gets a table of its own, like Cards,
                  when the sheets have more than one value of it.
                </p>
              </section>
            )}
            {several.map(([key, title]) => (
              <Table key={key} title={title} first="Value">
                {stats.settings[key].map((row) => (
                  <Row key={String(row.value)} label={String(row.value)} tally={row} />
                ))}
              </Table>
            ))}
            <p className="text-xs text-muted-foreground">Finishing or fixing a picture is not a second choice and is not counted.</p>
          </div>
        </div>
      </div>
    </div>
  )
}
