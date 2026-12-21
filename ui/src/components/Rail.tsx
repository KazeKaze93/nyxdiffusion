import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react'
import {
  Archive, AudioLines, BarChart3, BookOpen, Box, Columns3, Download, Film, Images, Layers, Library, MessageSquare, Merge, Puzzle, Settings, Wand2,
} from 'lucide-react'
import { Popover } from 'radix-ui'

import { AddonFolder, StationSign } from '@/components/AddonFolder'
import { folderRows, type StationRow } from '@/lib/addonStations'
import { shown, STATION_GROUP, type StationId } from '@/lib/layout'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import { t } from '@/lib/i18n'

/** Every station and place of the page: its name, a line of what it does, and its sign in the rail. */
export const STATIONS: Record<StationId | 'settings', { label: string; hint: string; icon: ComponentType<{ className?: string }> }> = {
  compose: { label: t('Compose'), hint: t('What to make: the request put together from cards'), icon: Layers },
  pick: { label: t('Pick'), hint: t('Make a sheet and keep the best'), icon: Images },
  fix: { label: t('Fix'), hint: t('Anatomy, the text in the picture, any spot'), icon: Wand2 },
  compare: { label: t('Compare'), hint: t('A sheet with named axes: one seed, one thing changed at a time'), icon: Columns3 },
  letter: { label: t('Letter'), hint: t('Bubbles, captions, sound effects'), icon: MessageSquare },
  video: { label: t('Video'), hint: t('Short films from words or from a picture, with their sound'), icon: Film },
  audio: { label: t('Audio'), hint: t('Sounds, ambience and songs from words'), icon: AudioLines },
  mesh: { label: t('3D'), hint: t('3D models of objects from a picture'), icon: Box },
  library: { label: t('Library'), hint: t('Every picture kept, found by its words, cards, checkpoint, LoRAs, date and marks'), icon: Library },
  recipes: { label: t('Recipes'), hint: t('The way of working kept as files: use again, hand to others'), icon: BookOpen },
  stats: { label: t('Statistics'), hint: t('Which cards and settings get picked, and which never do'), icon: BarChart3 },
  civitai: { label: t('Civitai'), hint: t('Find models on Civitai, download them, post drafts'), icon: Download },
  merge: { label: t('Merge'), hint: t('Checkpoints mixed into one, LoRAs baked in, a LoRA taken out of two checkpoints'), icon: Merge },
  addons: { label: t('Add-ons'), hint: t('Packs of cards, LUTs, fonts, looks, recipes, sampling options, themes and translations made by others'), icon: Puzzle },
  settings: { label: t('Settings'), hint: t('Language and theme; which stations and tools are shown, and in what order; setups to keep and hand to others'), icon: Settings },
}

/** Below this height of the window the places of what is kept fold into one item. */
export const FOLD_HEIGHT = 860

const ITEM =
  'relative flex w-16 flex-col items-center gap-0.5 rounded-lg px-1 pb-1 pt-1.5 text-center text-2xs outline-none transition-colors duration-instant focus-visible:ring-2 focus-visible:ring-ring/60'
/** The station on the page: a raised pill and a bar at the rail's edge, no accent colour. */
const HERE = "bg-selected text-selected-foreground shadow-elevation-1 before:absolute before:-left-1.5 before:top-1/2 before:h-5 before:w-[3px] before:-translate-y-1/2 before:rounded-r before:bg-foreground before:content-['']"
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
  const pins = setup?.addonPins
  const { goTo } = useStore.getState()
  const low = useLow(FOLD_HEIGHT)
  const [kept, setKept] = useState(false)

  const ids = shown('stations', setup).filter(
    (id) => (id !== 'merge' || canMerge) && (id !== 'audio' || hasSounds) && (id !== 'mesh' || hasShapes),
  ) as StationId[]
  const group = (name: 'path' | 'beside' | 'side') => ids.filter((id) => STATION_GROUP[id] === name)
  const dot = <span aria-label="downloading" className="absolute right-2.5 top-1.5 size-1.5 rounded-full bg-primary" />

  const item = (id: StationId | 'settings') => {
    const { label, hint, icon: Icon } = STATIONS[id]
    // Fix and Letter work on a picked picture: with none picked there is nothing to open.
    const open = (id !== 'fix' && id !== 'letter') || picked > 0
    const here = id === station
    const side = id === 'settings' || STATION_GROUP[id] === 'side'
    return (
      <button
        key={id}
        type="button"
        disabled={!open}
        aria-current={here ? 'page' : undefined}
        title={open ? hint : t('{0}. Pick a picture first.', hint)}
        // A place of what is kept, pressed again, leads back to Pick.
        onClick={() => goTo(here && side ? 'pick' : id)}
        className={cn(ITEM, here ? HERE : AWAY, !open && 'cursor-not-allowed opacity-45 hover:bg-transparent')}
      >
        <Icon className="size-[18px] shrink-0" aria-hidden />
        <span className="w-full break-words hyphens-auto leading-[13px]">{label}</span>
        {id === 'civitai' && downloading && dot}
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
        <span className="line-clamp-2 w-full break-words hyphens-auto leading-[13px]">{entry.label}</span>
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
            // The place on the page stands in for the word "Kept", so that one always sees where one is.
            const Icon = inPlace ? STATIONS[station as StationId].icon : Archive
            return <Icon className="size-[18px] shrink-0" aria-hidden />
          })()}
          <span className="w-full break-words hyphens-auto leading-[13px]">{inPlace ? STATIONS[station as StationId].label : t('Kept')}</span>
          {downloading && dot}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          role="menu"
          aria-label={t('Kept')}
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
                  'flex items-start gap-2.5 rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60',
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
    <nav ref={nav} aria-label={t('Stations')} className="scroll-thin flex w-[var(--rail-width)] shrink-0 flex-col items-center overflow-y-auto overflow-x-hidden border-r bg-rail px-1.5 py-2">
      <span
        aria-label={t('NyxDiffusion')}
        title={t('NyxDiffusion')}
        className="mb-2 flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary font-display text-md font-bold text-primary-foreground"
      >
        N
      </span>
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
      {item('settings')}
    </nav>
  )
}
