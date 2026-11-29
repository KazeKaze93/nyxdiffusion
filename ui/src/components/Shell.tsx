import { api } from '@/api'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Station } from '@/types'

/** The stations a picture goes through, in their usual order. Only Pick is built so far. */
const STATIONS: { id: string; label: string; hint: string; built: boolean }[] = [
  { id: 'compose', label: 'Compose', hint: 'What to make: style, character and scene cards', built: false },
  { id: 'pick', label: 'Pick', hint: 'Make a sheet and keep the best', built: true },
  { id: 'fix', label: 'Fix', hint: 'Anatomy, text in the picture, any spot', built: false },
  { id: 'letter', label: 'Letter', hint: 'Bubbles, captions, sound effects', built: false },
  { id: 'compare', label: 'Compare', hint: 'The same sheet with named axes', built: false },
]

const STATION_NAMES: Record<Station, string> = { pick: 'picked', fix: 'fixing', letter: 'lettering', done: 'done' }

export function TopBar() {
  const options = useStore((state) => state.options)
  return (
    <header className="flex h-11 shrink-0 items-center gap-3 border-b bg-card px-4">
      <span className="text-sm font-semibold tracking-tight">NyxxWorks</span>
      {options && (
        <span className="ml-auto flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <span className="truncate" title="The checkpoint the host has loaded">
            {options.model || 'no model loaded'}
          </span>
          <span className="shrink-0 rounded bg-secondary px-1.5 py-0.5 text-secondary-foreground">{options.host}</span>
        </span>
      )}
    </header>
  )
}

export function StationRail() {
  return (
    <nav aria-label="Stations" className="flex shrink-0 gap-1 border-b bg-card px-3 py-2">
      {STATIONS.map((station) => (
        <button
          key={station.id}
          type="button"
          disabled={!station.built}
          aria-current={station.id === 'pick' ? 'page' : undefined}
          title={station.built ? station.hint : `${station.hint}. Not built yet.`}
          className={cn(
            'rounded-md px-3 py-1.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
            station.id === 'pick' ? 'bg-primary/15 text-foreground ring-1 ring-primary/50' : 'text-muted-foreground',
            !station.built && 'cursor-not-allowed opacity-50',
          )}
        >
          {station.label}
        </button>
      ))}
    </nav>
  )
}

/** The pictures taken into work: always in view, whatever the station. */
export function Tray() {
  const tray = useStore((state) => state.tray)
  const mark = useStore((state) => state.mark)
  return (
    <footer className="flex h-[76px] shrink-0 items-center gap-3 border-t bg-card px-4">
      <span className="shrink-0 text-xs text-muted-foreground">
        In work
        <span className="ml-1 tabular-nums text-foreground">{tray.length}</span>
      </span>
      {tray.length === 0 ? (
        <span className="text-xs text-muted-foreground">Pick pictures on a sheet: they stay here, also after a restart.</span>
      ) : (
        <div className="scroll-thin flex min-w-0 flex-1 gap-2 overflow-x-auto py-1">
          {tray.map((picture) => (
            <div key={picture.id} className="group relative shrink-0">
              <img
                src={api.imageUrl(picture.id, 'thumb')}
                alt=""
                className="h-14 w-11 rounded border border-chosen/70 object-cover"
                title={`Seed ${String(picture.params.seed ?? '')} · ${STATION_NAMES[picture.station]}`}
              />
              <button
                type="button"
                aria-label="Take out of work"
                title="Take out of work"
                onClick={() => void mark(picture.id, { picked: false })}
                className="absolute -right-1 -top-1 hidden size-4 items-center justify-center rounded-full bg-background text-[10px] leading-none text-foreground ring-1 ring-border group-hover:flex"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
    </footer>
  )
}
