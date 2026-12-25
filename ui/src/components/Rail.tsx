import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react'
import {
  Ellipsis, AudioLines, BarChart3, BookOpen, Box, Columns3, Download, Film, Layers, Library, MessageSquare, Merge, Puzzle, Settings, Wand2,
} from 'lucide-react'
import { Popover } from 'radix-ui'

import { AddonFolder, StationSign } from '@/components/AddonFolder'
import { LayoutSwitch } from '@/components/LayoutSwitch'
import { Mark } from '@/components/Mark'
import { shareAt } from '@/lib/jobPlace'
import { folderRows, type StationRow } from '@/lib/addonStations'
import { shown, STATION_GROUP, type StationId } from '@/lib/layout'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import { t } from '@/lib/i18n'

/** Every station and place of the page: its name, a line of what it does, and its sign in the rail. */
export const STATIONS: Record<StationId | 'settings', { label: string; hint: string; icon: ComponentType<{ className?: string }> }> = {
  compose: { label: t('Generate'), hint: t('Prompt, styles and settings; the results beside them'), icon: Layers },
  fix: { label: t('Fix'), hint: t('Anatomy, the text in the picture, any spot'), icon: Wand2 },
  compare: { label: t('X/Y/Z plot'), hint: t('Compare settings side by side on one seed'), icon: Columns3 },
  letter: { label: t('Letter'), hint: t('Bubbles, captions, sound effects'), icon: MessageSquare },
  video: { label: t('Video'), hint: t('Short videos from words or a picture, with sound'), icon: Film },
  audio: { label: t('Audio'), hint: t('Sounds, ambience and songs from words'), icon: AudioLines },
  mesh: { label: t('3D'), hint: t('3D models of objects from a picture'), icon: Box },
  library: { label: t('Library'), hint: t('Every picture kept, found by its prompt, styles, checkpoint, LoRAs, date and marks'), icon: Library },
  recipes: { label: t('Recipes'), hint: t('Save the current setup as files to reuse or share'), icon: BookOpen },
  stats: { label: t('Statistics'), hint: t('Which styles and settings appear in picks, and which never do'), icon: BarChart3 },
  civitai: { label: t('Catalog'), hint: t('Find models on Civitai and Hugging Face, download them and keep them up to date'), icon: Download },
  merge: { label: t('Merge'), hint: t('Merge checkpoints, bake in LoRAs or extract a LoRA from two checkpoints'), icon: Merge },
  addons: { label: t('Add-ons'), hint: t('Style packs, LUTs, fonts, presets, recipes, sampling options, themes and translations made by others'), icon: Puzzle },
  settings: { label: t('Settings'), hint: t('Language and theme; which stations and tools are shown, and in what order; layouts to save and share'), icon: Settings },
}

/** Below this height of the window the places of what is kept fold into one item. */
export const FOLD_HEIGHT = 860

const ITEM =
  'relative flex w-[78px] flex-col items-center gap-0.5 rounded-lg px-0 pb-1 pt-1.5 text-center text-2xs outline-none transition-colors duration-instant focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
/** The station on the page: a raised pill and a bar at the rail's edge, grey as every place one is at. */
const HERE = "bg-selected text-selected-foreground shadow-elevation-1 before:absolute before:-left-[3px] before:top-1/2 before:h-5 before:w-[3px] before:-translate-y-1/2 before:rounded-r before:bg-muted-foreground before:content-['']"
const AWAY = 'text-muted-foreground hover:bg-accent hover:text-foreground'

/** Whether the window is lower than `height`, followed as it changes. */
function useLow(height: number) {
  const query = `(max-height: ${height - 1}px)`
  const [low, setLow] = useState(() => window.matchMedia?.(query).matches ?? false)
  useEffect(() => {
    const media = window.matchMedia?.(query)
    if (!media) return
    const change = () => setLow(media.matches)
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [query])
  return low
}

/** The rail at the left: the path a picture goes through, the stations beside it, and the places
 * of what is kept, each with its sign and its name; Settings at the foot. Which are shown, and in
 * what order, is the setup's (lib/layout.ts). */
export function Rail() {
  const station = useStore((state) => state.station)
  const picked = useStore((state) => state.tray.length)
  const setup = useStore((state) => state.options?.setup)
  const canMerge = useStore((state) => !!state.options?.merge?.can)
  const hasSounds = useStore((state) => (state.options?.audio?.models.length ?? 0) > 0)
  const hasShapes = useStore((state) => (state.options?.mesh?.models.length ?? 0) > 0)
  const downloading = useStore((state) => state.downloads.some((job) => job.state === 'waiting' || job.state === 'running'))
  const allStations = useStore((state) => state.allStations)
  const jobs = useStore((state) => state.jobs)
  const pins = setup?.addonPins
  const { goTo, showResults } = useStore.getState()
  const low = useLow(FOLD_HEIGHT)
  const [kept, setKept] = useState(false)

  const ids = shown('stations', setup).filter(
    (id) => (id !== 'merge' || canMerge) && (id !== 'audio' || hasSounds) && (id !== 'mesh' || hasShapes),
  ) as StationId[]
  const group = (name: 'path' | 'beside' | 'side') => ids.filter((id) => STATION_GROUP[id] === name)
  const dot = <span aria-label={t('downloading')} className="absolute right-2.5 top-1.5 size-1.5 rounded-full bg-progress" />

  const item = (id: StationId | 'settings') => {
    const { label, hint, icon: Icon } = STATIONS[id]
    // Fix and Letter work on a picked picture: with none picked there is nothing to open.
    const open = (id !== 'fix' && id !== 'letter') || picked > 0
    const here = id === station
    const share = shareAt(id, jobs)
    const side = id === 'settings' || STATION_GROUP[id] === 'side'
    return (
      <button
        key={id}
        type="button"
        disabled={!open}
        aria-current={here ? 'page' : undefined}
        title={!open ? t('{0}. Pick a picture first.', hint) : share !== null ? `${hint} · ${t('{0}% done', share)}` : hint}
        // A place of what is kept, pressed again, leads back to the results.
        onClick={() => (here && side ? showResults() : goTo(id))}
        className={cn(ITEM, here ? HERE : AWAY, !open && 'cursor-not-allowed opacity-45 hover:bg-transparent')}
      >
        <Icon className="size-[18px] shrink-0" aria-hidden />
        <span className="w-full leading-[14px]">{label}</span>
        {id === 'civitai' && downloading && dot}
        {/* Not in the button's name: a name that changes with each step is read out anew. */}
        {share !== null && (
          <span aria-hidden className="absolute right-1 top-0.5 rounded-full bg-chosen px-1 text-2xs font-semibold leading-[14px] tabular-nums text-chosen-foreground">
            {share}%
          </span>
        )}
      </button>
    )
  }

  // The stations of add-ons: one folder of them all, and the pinned ones after it, as many as
  // there is room for under the app's own stations (lib/addonStations.ts).
  const rows = folderRows(allStations, pins ?? [], station)
  const nav = useRef<HTMLElement>(null)
  const [fit, setFit] = useState(rows.pinned.length)
  const [height, setHeight] = useState(() => window.innerHeight)
  useEffect(() => {
    const resized = () => setHeight(window.innerHeight)
    window.addEventListener('resize', resized)
    return () => window.removeEventListener('resize', resized)
  }, [])
  const pinnedWords = rows.pinned.map((row) => `${row.key}\u0000${row.label}`).join('\u0001')
  const everyId = shown('stations', setup).join(',')
  // Measured again whenever what stands in the rail or the room it has changes: all the pins
  // first, then one fewer while the rail runs over.
  useLayoutEffect(() => setFit(rows.pinned.length), [pinnedWords, height, low, everyId, canMerge, hasSounds, hasShapes, rows.pinned.length])
  useLayoutEffect(() => {
    const rail = nav.current
    if (rail && fit > 0 && rail.scrollHeight > rail.clientHeight) setFit(fit - 1)
  }, [fit, pinnedWords, height])
  const visible = rows.pinned.slice(0, fit)
  const inFolder = station.startsWith('station:') && !visible.some((row) => row.key === station)
  const hasFolder = rows.pinned.length + rows.other.length + rows.unavailable.length > 0 || station.startsWith('station:')

  // A pinned station of an add-on stands after the folder, a piece of a puzzle on its sign.
  const fromAddon = (entry: StationRow) => {
    const here = entry.key === station
    return (
      <button
        key={entry.key}
        type="button"
        aria-current={here ? 'page' : undefined}
        title={t('{0} (from the add-on “{1}”)', entry.description || entry.label, entry.addonName)}
        onClick={() => goTo(entry.key)}
        className={cn(ITEM, here ? HERE : AWAY)}
      >
        <StationSign icon={entry.icon} className="size-[18px] shrink-0" />
        <span aria-hidden className="absolute right-2 top-0.5 flex size-3.5 items-center justify-center rounded-full bg-rail">
          <Puzzle className="size-2.5 text-muted-foreground" />
        </span>
        <span className="line-clamp-2 w-full break-words leading-[14px]">{entry.label}</span>
      </button>
    )
  }

  const places = group('side')
  const inPlace = places.includes(station as StationId)
  const folded = (
    <Popover.Root open={kept} onOpenChange={setKept}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-current={inPlace ? 'page' : undefined}
          title={places.map((id) => STATIONS[id].label).join(', ')}
          className={cn(ITEM, inPlace ? HERE : AWAY, kept && !inPlace && 'bg-accent text-foreground')}
        >
          {(() => {
            // The place on the page stands in for the word "More", so that one always sees where one is.
            const Icon = inPlace ? STATIONS[station as StationId].icon : Ellipsis
            return <Icon className="size-[18px] shrink-0" aria-hidden />
          })()}
          <span className="w-full break-words leading-[14px]">{inPlace ? STATIONS[station as StationId].label : t('More')}</span>
          {downloading && dot}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          role="menu"
          aria-label={t('More')}
          side="right"
          align="end"
          sideOffset={8}
          collisionPadding={8}
          className="z-50 flex w-72 flex-col rounded-panel border bg-popover p-1 shadow-elevation-3 outline-none"
        >
          {places.map((id) => {
            const { label, hint, icon: Icon } = STATIONS[id]
            return (
              <button
                key={id}
                type="button"
                role="menuitem"
                aria-current={station === id ? 'page' : undefined}
                onClick={() => {
                  setKept(false)
                  goTo(id)
                }}
                className={cn(
                  'flex items-start gap-2.5 rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
                  station === id && 'bg-selected',
                )}
              >
                <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{label}</span>
                  <span className="block text-xs text-muted-foreground">{hint}</span>
                </span>
              </button>
            )
          })}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )

  const line = <span aria-hidden className="my-1.5 h-px w-8 shrink-0 bg-divider" />
  return (
    <nav ref={nav} aria-label={t('Stations')} className="scroll-thin flex w-[var(--rail-width)] shrink-0 flex-col items-center overflow-y-auto overflow-x-hidden border-r bg-rail px-0.5 py-2">
      <Mark className="mb-2 size-8 shrink-0" />
      <div data-group="path" className="flex flex-col items-center gap-0.5">{group('path').map(item)}</div>
      {group('beside').length > 0 && line}
      <div data-group="beside" className="flex flex-col items-center gap-0.5">{group('beside').map(item)}</div>
      {hasFolder && line}
      {hasFolder && (
        <div data-group="addons" className="flex flex-col items-center gap-0.5">
          <AddonFolder rows={rows} fit={fit} here={inFolder} className={ITEM} hereClass={HERE} awayClass={AWAY} />
          {visible.map(fromAddon)}
        </div>
      )}
      <span aria-hidden className="min-h-2 flex-1" />
      {places.length > 0 && (low ? folded : <div data-group="side" className="flex flex-col items-center gap-0.5">{places.map(item)}</div>)}
      {line}
      <LayoutSwitch className={cn(ITEM, AWAY)} />
      {item('settings')}
    </nav>
  )
}
