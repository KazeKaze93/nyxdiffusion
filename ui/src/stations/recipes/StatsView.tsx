import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Copy } from 'lucide-react'

import { api } from '@/api'
import { CardName, useCardMarks } from '@/components/CardMark'
import { useStore } from '@/store'
import type { Disk, Stats, Tally } from '@/types'
import { t } from '@/lib/i18n'

/** A size as people read it: whole megabytes, gigabytes with one decimal from 1,000 MB. */
const size = (bytes: number) => {
  const mb = bytes / (1024 * 1024)
  return mb >= 1000 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`
}

/** Where the pictures are and how much room they take, counted when the page is opened. */
function OnDisk({ disk }: { disk: Disk }) {
  const path = useRef<HTMLSpanElement>(null)
  const copy = () => {
    // Over plain http from another machine the page is not a secure context and has no
    // clipboard: the path is selected instead, for Ctrl+C.
    if (window.isSecureContext && navigator.clipboard) {
      void navigator.clipboard.writeText(disk.folder).catch(() => select())
    } else select()
  }
  const select = () => {
    const range = document.createRange()
    if (path.current) range.selectNodeContents(path.current)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    useStore.setState({ error: '', notice: t('Press Ctrl+C to copy.') })
  }
  const open = () => {
    api.openFolder().catch(() => useStore.setState({ notice: '', error: t('The folder could not be opened.') }))
  }
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-bold">{t('On disk')}</h2>
      <dl className="grid grid-cols-[96px_1fr] items-start gap-x-3 gap-y-1.5 rounded-[6px] bg-card px-3.5 py-3 text-[13px]">
        <dt className="text-xs leading-5 text-muted-foreground">{t('Pictures')}</dt>
        <dd className="tabular-nums">
          {t('{0} {0|file|files}', disk.files)} · {size(disk.bytes)}
        </dd>
        <dt className="text-xs leading-5 text-muted-foreground">{t('Folder')}</dt>
        <dd className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span ref={path} className="min-w-0 break-all text-xs leading-5">
            {disk.folder}
          </span>
          <button
            type="button"
            aria-label={t('Copy the folder path')}
            title={t('Copy the folder path')}
            onClick={copy}
            className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            <Copy className="size-3.5" aria-hidden />
          </button>
          {disk.open && (
            <button
              type="button"
              onClick={open}
              className="h-7 shrink-0 rounded-md border border-input px-2 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              {t('Open folder')}</button>
          )}
        </dd>
        {disk.gone > 0 && (
          <>
            <dt className="text-xs leading-5 text-muted-foreground">{t('Deleted so far')}</dt>
            <dd className="tabular-nums">
              {t('{0} older {0|draft|drafts}', disk.gone)}
            </dd>
          </>
        )}
      </dl>
      <p className="text-xs leading-snug text-muted-foreground">
        {t('Drafts of batches older than the')}{' '}{disk.keep} {' '}{t('newest are deleted automatically.')}{disk.inside && t(' To keep the pictures when the extension is removed, keep the folder outside it (NYXDIFFUSION_DATA).')}
      </p>
    </section>
  )
}

const SETTINGS: [string, string][] = [
  ['model', t('Checkpoint')],
  ['size', t('Size')],
  ['steps', t('Steps')],
  ['cfg', 'CFG'],
  ['sampler', t('Sampler')],
  ['scheduler', t('Schedule')],
]

/** A value as the page writes it: a size the core keeps as `768x1024` reads `768 × 1024`. */
const shown = (key: string, value: unknown) => (key === 'size' ? String(value).replace(/^(\d+)\s*[x×]\s*(\d+)$/, '$1 × $2') : String(value))

/** One line of a table: what it is, how often it was made, and how much of that was picked. */
function Row({ label, hint, tally, name }: { label: string; hint?: string; tally: Tally; name?: ReactNode }) {
  const share = Math.round((tally.made ? tally.picked / tally.made : 0) * 100)
  return (
    <tr className="h-[30px] border-t border-border/50">
      <td className="max-w-0 truncate pr-3" title={hint ? `${label} · ${hint}` : label}>
        {name ?? label}
        {hint && <span className="ml-2 text-xs text-muted-foreground">{hint}</span>}
      </td>
      <td className="text-right tabular-nums text-muted-foreground">{tally.made}</td>
      <td className="text-right tabular-nums">{tally.picked}</td>
      <td className="text-right tabular-nums text-muted-foreground">{tally.rejected || ''}</td>
      <td className="pl-4">
        <span role="img" aria-label={t('{0}% picked', share)} className="block h-1.5 overflow-hidden rounded-[3px] bg-secondary">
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
            <th className="text-right font-normal">{t('Made')}</th>
            <th className="text-right font-normal">{t('Picked')}</th>
            <th className="text-right font-normal">{t('Rejected')}</th>
            <th className="pl-4 font-normal" colSpan={2}>
              {t('Pick rate')}</th>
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
  // The cards' pictures: a name with one is underlined with dots and shows it on resting.
  const markOf = useCardMarks(stats?.cards ?? [])

  if (failed) return <p className="m-auto text-sm text-destructive">{failed}</p>
  if (!stats) return <p className="m-auto text-sm text-muted-foreground">{t('Counting…')}</p>
  if (stats.pictures === 0) {
    return (
      <div className="m-auto flex max-w-md flex-col gap-6 p-8">
        <p className="text-center text-sm text-muted-foreground">
          {t('Nothing to count yet. Generate pictures and pick from them: this page then says which styles and settings you take and which you never do.')}</p>
        {stats.disk && <OnDisk disk={stats.disk} />}
      </div>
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
            <b className="tabular-nums">{stats.pictures}</b> {' '}{t('pictures in the results,')}{' '}<b className="tabular-nums">{stats.picked}</b> {' '}{t('picked')}{stats.rejected ? (
              <>
                , <b className="tabular-nums">{stats.rejected}</b> {' '}{t('rejected')}</>
            ) : null}
            .
          </p>
          <p className="text-[13px] text-muted-foreground">{t('Pictures taken in from outside are not counted.')}</p>
        </div>
        {never.length > 0 && (
          <p className="rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-xs leading-relaxed">
            {t('Made four times or more and never picked:')}{' '}
            {never.map((card, index) => (
              <span key={`${card.source}
${card.name}`}>
                {index > 0 && ' · '}
                <CardName card={markOf(card)}>{card.title}</CardName>
              </span>
            ))}
          </p>
        )}
        {/* Two columns of equal width from a window of 1200 pixels on; one column under that. */}
        <div className="grid grid-cols-1 items-start gap-x-10 gap-y-6 min-[1200px]:grid-cols-2">
          {stats.cards.length > 0 ? (
            <Table title={t('Styles')} first={t('Style')}>
              {stats.cards.map((card) => (
                <Row
                  key={`${card.source}\n${card.name}`}
                  label={card.title}
                  name={<CardName card={markOf(card)}>{card.title}</CardName>}
                  hint={`${card.category}${card.category ? ' · ' : ''}${card.source.replace(/\.csv$/i, '').replace(/^styles[_-]?/i, '')}`}
                  tally={card}
                />
              ))}
            </Table>
          ) : (
            <section className="flex flex-col gap-1">
              <h2 className="text-sm font-bold">{t('Styles')}</h2>
              <p className="text-xs text-muted-foreground">{t('No picture in the results was made with styles.')}</p>
            </section>
          )}
          <div className="flex flex-col gap-6">
            {single.length > 0 && (
              <section className="flex flex-col gap-2">
                <h2 className="text-sm font-bold">{t('Settings')}</h2>
                <dl className="grid grid-cols-[96px_1fr] gap-x-3 gap-y-1.5 rounded-[6px] bg-card px-3.5 py-3 text-[13px]">
                  {single.map(([key, title]) => (
                    <div key={key} className="contents">
                      <dt className="text-xs leading-5 text-muted-foreground">{title}</dt>
                      <dd className="min-w-0 break-words tabular-nums">{shown(key, stats.settings[key][0].value)}</dd>
                    </div>
                  ))}
                </dl>
                <p className="text-xs leading-snug text-muted-foreground">
                  {t('The same on all')}{' '}{stats.pictures} {' '}{t('pictures, so there is nothing to compare yet. A setting gets a table of its own, like Styles, when the results have more than one value of it.')}</p>
              </section>
            )}
            {several.map(([key, title]) => (
              <Table key={key} title={title} first={t('Value')}>
                {stats.settings[key].map((row) => (
                  <Row key={String(row.value)} label={shown(key, row.value)} tally={row} />
                ))}
              </Table>
            ))}
            <p className="text-xs text-muted-foreground">{t('Hires fix or fixing a picture does not count as a second pick.')}</p>
            {stats.disk && <OnDisk disk={stats.disk} />}
          </div>
        </div>
      </div>
    </div>
  )
}
