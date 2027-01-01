import { useEffect, useMemo, useRef, useState } from 'react'
import { CircleStop, Columns2, FileOutput, FileSearch, FolderClock, ImagePlus, Images, LayoutPanelTop, MessageSquareWarning, Moon, Puzzle, ScanFace, Scissors, Search, Settings, Settings2, Shapes, SlidersHorizontal, Spline, Sun, Wand2 } from 'lucide-react'
import { Dialog } from 'radix-ui'

import { StationSign } from '@/components/AddonFolder'
import { openExport } from '@/components/ExportDialog'
import { FIX_TOOLS } from '@/components/FixPalette'
import { STATIONS } from '@/components/Rail'
import { active, jobLine } from '@/components/Shell'
import { ICON_GHOST } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { Row } from '@/components/ui/row'
import { folderRows } from '@/lib/addonStations'
import { reportProblem } from '@/lib/desktop'
import { foundOf } from '@/lib/found'
import { arranged, shown, withPlace, type PlaceName, type StationId, type ToolId } from '@/lib/layout'
import { newestOf } from '@/lib/saving'
import { choosePictures, windowOpen } from '@/lib/openPictures'
import { otherNames, type OtherName } from '@/lib/otherNames'
import { openWatching } from '@/lib/watching'
import { pageable } from '@/lib/pages'
import { chooseTheme, currentBase } from '@/lib/theme'
import { cn } from '@/lib/utils'
import { sectionGroups, settingRows } from '@/stations/settings/rows'
import { fail, useStore } from '@/store'
import { SearchField } from '@/components/ui/search'
import { t } from '@/lib/i18n'

interface Entry {
  id: string
  kind: 'station' | 'tool' | 'action' | 'setting'
  label: string
  /** Where it is, or what it does. */
  note: string
  icon: React.ReactNode
  /** What other programs call it. */
  also?: OtherName[]
  /** Why it cannot be done now, in words. */
  off?: string
  /** The layout hides it: it is found only by its words, and a press shows it first. */
  hidden?: boolean
  run: () => void
}

const KIND_WORDS: Record<Entry['kind'], string> = { station: t('Stations'), tool: t('Fix tools'), action: t('Actions'), setting: t('Settings') }
const KINDS = Object.keys(KIND_WORDS) as Entry['kind'][]
const LAST_KEY = 'nyxdiffusion.found'
/** How many of the last things found stand first before anything is typed. */
const LAST = 5

const lastFound = (): string[] => {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(LAST_KEY) ?? '[]')
    return Array.isArray(kept) ? kept.filter((id) => typeof id === 'string') : []
  } catch {
    return []
  }
}

/** Everything that can be gone to or done from the page, as it is now. */
function entriesNow(): Entry[] {
  const state = useStore.getState()
  const { options, tray, allStations, station, jobs, goTo } = state
  const setup = options?.setup
  const noPicture = tray.length ? undefined : t('Pick a picture first')
  const stations = [...(shown('stations', setup) as StationId[]), 'settings' as const].filter(
    (id) => id !== 'merge' || options?.merge?.can,
  )
  const rows = folderRows(allStations, setup?.addonPins ?? [], station)
  const running = active(jobs).find((job) => job.state === 'running')
  const report = reportProblem()
  const light = currentBase() === 'light'
  const sections = new Map(sectionGroups().flatMap(([, list]) => list))
  /** Something the layout hides, put back into it and then opened; said so before the press. */
  const behind = (place: PlaceName, id: string, entry: Entry): Entry => ({
    ...entry,
    hidden: true,
    note: `${t('Hidden in this layout: show and open')} · ${entry.note}`,
    run: () => {
      void state.setSetup(withPlace(setup, place, arranged(place, setup).map((part) => (part.id === id ? { ...part, hidden: false } : part))))
      entry.run()
    },
  })
  const hides = (place: PlaceName) => arranged(place, setup).filter((part) => part.hidden).map((part) => part.id)
  const stationOf = (id: StationId | 'settings'): Entry => {
    const { label, hint, icon: Icon } = STATIONS[id]
    return { id: `station:${id}`, kind: 'station', label, note: hint, icon: <Icon />, off: id === 'fix' ? noPicture : undefined, run: () => goTo(id) }
  }
  const toolOf = (id: ToolId): Entry => {
    const { label, hint, icon: Icon } = FIX_TOOLS[id]
    return { id: `tool:${id}`, kind: 'tool', label, note: hint, icon: <Icon />, off: noPicture, run: () => (goTo('fix'), state.setFixTool(id)) }
  }
  /** A block of Generate, brought into sight there. */
  const blockOf = (id: 'guides' | 'regions', entry: Omit<Entry, 'id' | 'kind' | 'run'>): Entry => {
    const whole: Entry = { ...entry, id, kind: 'action', run: () => state.showBlock(id) }
    return hides('compose').includes(id) ? behind('compose', id, whole) : whole
  }
  const openHires = () => (['video', 'audio', 'mesh'].includes(station) && goTo('compose'), state.setOpenPanel('finish', true))
  const entries: Entry[] = [
    ...stations.map(stationOf),
    ...(hides('stations') as StationId[]).filter((id) => id !== 'merge' || options?.merge?.can).map((id) => behind('stations', id, stationOf(id))),
    ...[...rows.pinned, ...rows.other].map((row): Entry => ({ id: row.key, kind: 'station', label: row.label, note: t('From {0}', row.addonName), icon: <StationSign icon={row.icon} />, run: () => goTo(row.key) })),
    ...(shown('fixTools', setup) as ToolId[]).map(toolOf),
    ...(hides('fixTools') as ToolId[]).map((id) => behind('fixTools', id, toolOf(id))),
    ...(options?.fixAddons ?? []).map((tool): Entry => ({ id: tool.tool, kind: 'tool', label: tool.label, note: t('From {0}', tool.addon), icon: <Puzzle />, off: noPicture, run: () => (goTo('fix'), state.setFixTool(tool.tool)) })),
    ...(running ? [{ id: 'stop', kind: 'action', label: t('Stop what is being made'), note: jobLine(running), icon: <CircleStop />, run: () => void state.cancel(running.id) } satisfies Entry] : []),
    { id: 'results', kind: 'action', label: t('Show the results'), note: STATIONS.compose.label, icon: <Images />, run: state.showResults },
    { id: 'form', kind: 'action', label: t('Generation settings'), note: t('Checkpoint, size, steps, CFG, sampler and the rest'), icon: <Settings2 />, run: () => (goTo('compose'), state.setOpenPanel('form', true)) },
    { id: 'finish', kind: 'action', label: t('Hires fix settings'), note: t('Upscaler, scale, strength and ADetailer for the pictures of the tray'), icon: <Wand2 />, off: noPicture, run: openHires },
    { id: 'details', kind: 'action', label: t('ADetailer: face and hands'), note: t('Details of Hires fix: found by itself and redrawn after enlarging'), icon: <ScanFace />, off: noPicture, run: openHires },
    blockOf('guides', { label: t('ControlNet'), note: t('Pose, depth, outline and the rest the pictures follow'), icon: <Spline /> }),
    blockOf('regions', { label: t('Regional Prompter'), note: t('The frame split into regions, each with its own prompt'), icon: <Columns2 /> }),
    { id: 'export', kind: 'action', label: t('Export…'), note: t('The pictures of the tray: format, size, watermark, file names'), icon: <FileOutput />, off: noPicture, run: () => openExport(tray.map(newestOf)) },
    { id: 'read', kind: 'action', label: t('Read a picture file…'), note: t('Its prompt and settings, to take whole or line by line'), icon: <FileSearch />, run: () => choosePictures((files) => void state.readFiles(files)) },
    { id: 'open', kind: 'action', label: t('Open a picture…'), note: t('From the disk into the tray (Ctrl+O)'), icon: <ImagePlus />, run: () => choosePictures() },
    { id: 'references', kind: 'action', label: t('Reference images'), note: t('The same character, face or style as in a picture of yours'), icon: <ScanFace />, run: state.showReferences },
    options?.repaint?.mask?.cutout
      ? { id: 'cutout', kind: 'action', label: t('Remove the background'), note: t('In the large view of a picture, under “…”'), icon: <Scissors />, off: noPicture, run: () => state.view({ ids: tray.map((picture) => picture.final || picture.id), index: 0, beside: null }) }
      : { id: 'cutout', kind: 'action', label: t('Remove the background'), note: t('Needs an optional model: opens where it is installed'), icon: <Scissors />, run: () => state.showSettings('models', '[data-kit="cutout"]') },
    { id: 'watched', kind: 'action', label: t('Watched folder…'), note: t('Hires fix or a preset for new pictures as they arrive'), icon: <FolderClock />, run: () => openWatching() },
    { id: 'theme', kind: 'action', label: light ? t('Switch to the dark theme') : t('Switch to the light theme'), note: t('Appearance'), icon: light ? <Moon /> : <Sun />, run: () => chooseTheme(light ? 'dark' : 'light') },
    { id: 'comic', kind: 'action', label: t('Make a comic page…'), note: t('From the tray pictures'), icon: <LayoutPanelTop />, off: tray.some(pageable) ? undefined : t('No tray pictures to place on a page'), run: () => state.setComicOpen(true) },
    { id: 'collage', kind: 'action', label: t('Make a collage…'), note: t('From the tray pictures'), icon: <Shapes />, off: tray.length ? undefined : t('No tray pictures to place on a canvas'), run: () => state.setCollageOpen(true) },
    ...(report ? [{ id: 'report', kind: 'action', label: t('Report a problem…'), note: t('With what the program runs on and its last log lines, to be sent on GitHub'), icon: <MessageSquareWarning />, run: () => void report().catch(fail) } satisfies Entry] : []),
    ...[...sections].map(([id, label]): Entry => ({ id: `section:${id}`, kind: 'setting', label, note: STATIONS.settings.label, icon: <Settings />, run: () => state.showSettings(id) })),
    ...settingRows(setup).map(([section, label, hint, at]): Entry => ({
      id: `setting:${section}:${at || label}`,
      kind: 'setting',
      // The place of a part in the layout, not the part itself.
      label: at.startsWith('[data-part') ? t('{0}: place in the layout', label) : label,
      note: [sections.get(section), hint].filter(Boolean).join(' · '),
      icon: <SlidersHorizontal />,
      run: () => state.showSettings(section, at),
    })),
  ]
  return entries.map((entry) => ({ ...entry, also: otherNames(entry.id) }))
}

/** The window that finds a station, a tool, an action or a setting by a few letters of its name
 * and goes there: Ctrl+K from any place, or the button of the top bar. */
export function QuickFind() {
  const open = useStore((state) => state.finding)
  const setOpen = (finding: boolean) => useStore.setState({ finding })
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.code !== 'KeyK' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.repeat) return
      event.preventDefault()
      const { finding } = useStore.getState()
      // Another window is open over the page: what is done there comes first.
      if (!finding && windowOpen()) return
      useStore.setState({ finding: !finding })
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.6)]" />
        <Dialog.Content
          aria-describedby={undefined}
          // Keys pressed here are not the page's.
          onKeyDown={(event) => event.stopPropagation()}
          className="fixed left-1/2 top-[12vh] z-50 flex max-h-[min(560px,76vh)] w-[600px] max-w-[calc(100vw-32px)] -translate-x-1/2 flex-col overflow-hidden rounded-panel border bg-popover text-popover-foreground shadow-elevation-3 outline-none"
        >
          <Dialog.Title className="sr-only">{t('Quick find')}</Dialog.Title>
          <Finder close={() => setOpen(false)} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function Finder({ close }: { close: () => void }) {
  const [words, setWords] = useState('')
  const [at, setAt] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const jobs = useStore((state) => state.jobs)
  // A job that ends takes its "Stop" away; nothing else changes while the window is open.
  const entries = useMemo(entriesNow, [jobs])
  const last = useMemo(lastFound, [])
  const groups = useMemo((): [string, Entry[]][] => {
    if (!words.trim()) {
      const recent = last.map((id) => entries.find((entry) => entry.id === id)).filter((entry): entry is Entry => !!entry)
      const rest = entries.filter((entry) => entry.kind !== 'setting' && !entry.hidden && !recent.includes(entry))
      return [[t('Used lately'), recent], ...KINDS.map((kind): [string, Entry[]] => [KIND_WORDS[kind], rest.filter((entry) => entry.kind === kind)])]
    }
    const found = foundOf(entries, words)
    // The kind with the best match stands first.
    return [...new Set(found.map((entry) => entry.kind))].map((kind) => [KIND_WORDS[kind], found.filter((entry) => entry.kind === kind)])
  }, [entries, last, words])
  const flat = groups.flatMap(([, found]) => found)
  const here = Math.min(at, flat.length - 1)

  useEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [here, words])

  const take = (entry: Entry | undefined) => {
    if (!entry || entry.off) return
    try {
      localStorage.setItem(LAST_KEY, JSON.stringify([entry.id, ...last.filter((id) => id !== entry.id)].slice(0, LAST)))
    } catch {
      // Not kept: the list of the last ones only stays as it was.
    }
    close()
    entry.run()
  }

  return (
    <>
      <div className="shrink-0 border-b p-2">
        <SearchField
          type="text"
          autoFocus
          role="combobox"
          aria-expanded
          aria-controls="quick-find"
          aria-activedescendant={flat.length ? `quick-find-${here}` : undefined}
          aria-label={t('Station, tool, action or setting')}
          placeholder={t('Station, tool, action or setting')}
          value={words}
          onChange={(next) => {
            setWords(next)
            setAt(0)
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[event.key]
            if (step && flat.length) {
              event.preventDefault()
              // One step goes round the ends; a page stops at them.
              setAt(Math.abs(step) === 1 ? (here + step + flat.length) % flat.length : Math.max(0, Math.min(flat.length - 1, here + step)))
            } else if (event.key === 'Enter') {
              event.preventDefault()
              take(flat[here])
            }
          }}
          className="h-9"
        />
      </div>
      <div ref={list} id="quick-find" role="listbox" aria-label={t('Found')} className="scroll-thin min-h-0 flex-1 overflow-y-auto p-1.5">
        {flat.length === 0 && <p role="status" className="px-2 py-3 text-sm text-muted-foreground">{t('Nothing found.')}</p>}
        {groups.map(([caption, found]) =>
          found.length === 0 ? null : (
            <div key={caption} role="group" aria-label={caption} className="pb-1.5">
              <div className="px-2 pb-1 pt-1.5 text-xs text-muted-foreground">{caption}</div>
              {found.map((entry) => {
                const index = flat.indexOf(entry)
                return (
                  <Row
                    key={entry.id}
                    id={`quick-find-${index}`}
                    role="option"
                    tabIndex={-1}
                    aria-selected={index === here}
                    aria-disabled={!!entry.off || undefined}
                    icon={<span className="flex text-muted-foreground">{entry.icon}</span>}
                    label={entry.label}
                    note={entry.off ?? entry.note}
                    title={`${entry.label}\n${entry.off ?? entry.note}`}
                    className={cn(index === here && 'bg-accent hover:bg-accent', entry.off && 'cursor-not-allowed text-muted-foreground')}
                    onPointerMove={() => index !== here && setAt(index)}
                    onClick={() => take(entry)}
                  />
                )
              })}
            </div>
          ),
        )}
      </div>
      <div aria-hidden className="flex shrink-0 items-center gap-1.5 border-t px-3 py-1.5 text-xs text-muted-foreground">
        <Kbd>↑</Kbd><Kbd>↓</Kbd> {t('choose')} <Kbd className="ml-2">Enter</Kbd> {t('open')} <Kbd className="ml-2">Esc</Kbd> {t('close')}
      </div>
    </>
  )
}

/** The button of the top bar that opens it. */
export function QuickFindButton() {
  return (
    <button type="button" aria-label={t('Quick find')} title={t('Quick find: station, tool, action or setting (Ctrl+K)')} onClick={() => useStore.setState({ finding: true })} className={cn(ICON_GHOST, 'size-[30px]')}>
      <Search className="size-4" aria-hidden />
    </button>
  )
}
