import { useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Folder, Pin, Puzzle } from 'lucide-react'
import { Popover } from 'radix-ui'

import { ADDON_ICONS } from '@/components/FixPalette'
import { asked, FIND_FROM, type StationRow, type Unavailable } from '@/lib/addonStations'
import { SearchField } from '@/components/ui/search'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'

/** Why a station cannot be opened, in the words of its row. */
export const UNAVAILABLE_WORDS: Record<Unavailable, string> = {
  off: t('Switched off'),
  trust: t('Needs trust again'),
  problem: t('Unavailable'),
  missing: t('Not installed'),
}

/** The pin of a station of an add-on: pins it to the rail, or takes the pin away. */
export function PinButton({ row, size = 'row' }: { row: StationRow; size?: 'row' | 'bar' }) {
  const words = row.pinned ? t('Unpin {0} from the rail', row.label) : t('Pin {0} to the rail', row.label)
  return (
    <button
      type="button"
      aria-pressed={row.pinned}
      aria-label={words}
      title={words}
      data-pin={row.key}
      onClick={() => void useStore.getState().pinStation(row, !row.pinned)}
      className={cn(
        'flex shrink-0 items-center justify-center rounded-md outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
        size === 'row' ? 'size-8' : 'size-7',
        row.pinned ? 'text-foreground' : 'text-muted-foreground',
      )}
    >
      <Pin className="size-4" fill={row.pinned ? 'currentColor' : 'none'} aria-hidden />
    </button>
  )
}

/** The sign of a station of an add-on, with the small piece of a puzzle on it. */
export function StationSign({ icon, className }: { icon: string; className?: string }) {
  const Icon = ADDON_ICONS[icon] ?? Puzzle
  return <Icon className={className} aria-hidden />
}

interface Props {
  rows: { pinned: StationRow[]; other: StationRow[]; unavailable: StationRow[] }
  /** How many of the pinned ones the rail has room for; the rest are said to be in the folder. */
  fit: number
  /** The station on the page is in the folder (no shortcut of its own shows). */
  here: boolean
  className: string
  hereClass: string
  awayClass: string
}

/** The folder of the stations of add-ons in the rail: one item that opens a list of them all,
 * the pinned first, then the others by name, then those that cannot be opened. */
export function AddonFolder({ rows, fit, here, className, hereClass, awayClass }: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const station = useStore((state) => state.station)
  const list = useRef<HTMLDivElement>(null)
  const available = rows.pinned.length + rows.other.length
  const all = available + rows.unavailable.length
  const finding = all >= FIND_FROM
  const shown = useMemo(
    () => {
      const found = asked([...rows.pinned, ...rows.other, ...rows.unavailable], query)
      return {
        pinned: rows.pinned.filter((row) => found.has(row)),
        other: rows.other.filter((row) => found.has(row)),
        unavailable: rows.unavailable.filter((row) => found.has(row)),
      }
    },
    [rows, query],
  )
  const hereLabel = [...rows.pinned, ...rows.other, ...rows.unavailable].find((row) => row.key === station)?.label

  const close = () => {
    setOpen(false)
    setQuery('')
  }
  // Up and Down, Home and End go from one row to the next; the pins are reached with Tab.
  const keys = (event: KeyboardEvent) => {
    const rowsOpen = [...(list.current?.querySelectorAll<HTMLElement>('[data-row-open]') ?? [])]
    if (!rowsOpen.length) return
    const at = rowsOpen.indexOf(document.activeElement as HTMLElement)
    const go = (index: number) => {
      event.preventDefault()
      rowsOpen[Math.max(0, Math.min(rowsOpen.length - 1, index))].focus()
    }
    if (event.key === 'ArrowDown') go(at < 0 ? 0 : at + 1)
    else if (event.key === 'ArrowUp') go(at < 0 ? 0 : at - 1)
    else if (event.key === 'Home' && at >= 0) go(0)
    else if (event.key === 'End' && at >= 0) go(rowsOpen.length - 1)
  }

  const folded = new Set(rows.pinned.slice(fit).map((entry) => entry.key))
  const row = (entry: StationRow) => {
    const current = entry.key === station
    const status = entry.unavailable ? UNAVAILABLE_WORDS[entry.unavailable] : folded.has(entry.key) ? t('In folder') : ''
    return (
      <div key={entry.key} className={cn('flex items-start gap-1 rounded-md pr-1', current && 'bg-selected')}>
        <button
          type="button"
          data-row-open
          aria-current={current ? 'page' : undefined}
          aria-label={entry.unavailable ? t('Manage the add-on for {0}', entry.label) : t('Open {0}', entry.label)}
          title={entry.unavailable ? undefined : t('{0} (from the add-on “{1}”)', entry.description || entry.label, entry.addonName)}
          onClick={() => {
            close()
            useStore.getState().goTo(entry.unavailable && !current ? 'addons' : entry.key)
          }}
          className="flex min-w-0 flex-1 items-start gap-2.5 rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
        >
          <StationSign icon={entry.icon} className={cn('mt-0.5 size-4 shrink-0', entry.unavailable ? 'text-muted-foreground/60' : 'text-muted-foreground')} />
          <span className="min-w-0">
            <span className={cn('line-clamp-2 block text-sm font-medium', entry.unavailable && 'text-muted-foreground')}>{entry.label}</span>
            {entry.description && <span className="line-clamp-2 block text-xs text-muted-foreground">{entry.description}</span>}
            <span className="block text-2xs text-muted-foreground">
              {t('From {0}', entry.addonName)}
              {status && <span className="ml-1.5 rounded bg-muted px-1 py-px text-muted-foreground">{status}</span>}
            </span>
          </span>
        </button>
        <span className="pt-1">
          <PinButton row={entry} />
        </span>
      </div>
    )
  }
  const section = (title: string, entries: StationRow[]) =>
    entries.length > 0 && (
      <div role="group" aria-label={title} className="flex flex-col gap-0.5">
        <p className="px-2 pb-0.5 pt-1.5 text-2xs font-medium text-muted-foreground">{title}</p>
        {entries.map(row)}
      </div>
    )

  return (
    <Popover.Root open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-current={here ? 'page' : undefined}
          aria-label={t('Add-on stations')}
          title={here && hereLabel ? t('{0} is open. Open add-on stations.', hereLabel) : t('Open stations from add-ons.')}
          className={cn(className, here ? hereClass : awayClass, open && !here && 'bg-accent text-foreground')}
        >
          <Folder className="size-[18px] shrink-0" aria-hidden />
          <span className="w-full break-words hyphens-auto leading-[13px]">{t('Add-on stations')}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          role="dialog"
          aria-label={t('Add-on stations')}
          side="right"
          align="start"
          sideOffset={8}
          collisionPadding={8}
          onKeyDown={keys}
          className="z-50 flex max-h-[calc(var(--radix-popover-content-available-height)-8px)] w-[344px] flex-col rounded-panel border bg-popover shadow-elevation-3 outline-none"
        >
          <div className="flex shrink-0 items-baseline justify-between gap-2 px-3 pb-1 pt-2.5">
            <h2 className="text-sm font-medium">{t('Add-on stations')}</h2>
            <span className="text-xs text-muted-foreground">{t('{0} available', available)}</span>
          </div>
          {finding && (
            <SearchField aria-label={t('Find a station')} placeholder={t('Find a station')} value={query} onChange={setQuery} wrapClass="mx-2 mb-1 shrink-0" autoFocus />
          )}
          <div ref={list} className="scroll-thin min-h-0 flex-1 overflow-y-auto px-1 pb-1">
            {available === 0 && <p className="px-2 py-2 text-xs text-muted-foreground">{t('No add-on stations are available.')}</p>}
            {section(t('Pinned'), shown.pinned)}
            {section(t('Other stations'), shown.other)}
            {section(t('Unavailable'), shown.unavailable)}
            {query && shown.pinned.length + shown.other.length + shown.unavailable.length === 0 && (
              <p className="px-2 py-2 text-xs text-muted-foreground">{t('No stations match.')}</p>
            )}
          </div>
          <div className="shrink-0 border-t p-1">
            <button
              type="button"
              onClick={() => {
                close()
                useStore.getState().goTo('addons')
              }}
              className="w-full rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
            >
              {t('Manage add-ons')}
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
