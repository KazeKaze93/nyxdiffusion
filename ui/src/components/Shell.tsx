import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Picture } from '@/types'

/** The stations a picture goes through, in their usual order. Only Pick is built so far. */
const STATIONS: { id: string; label: string; hint: string; built: boolean }[] = [
  { id: 'compose', label: 'Compose', hint: 'What to make: style, character and scene cards', built: false },
  { id: 'pick', label: 'Pick', hint: 'Make a sheet and keep the best', built: true },
  { id: 'fix', label: 'Fix', hint: 'Anatomy, text in the picture, any spot', built: false },
  { id: 'letter', label: 'Letter', hint: 'Bubbles, captions, sound effects', built: false },
  { id: 'compare', label: 'Compare', hint: 'The same sheet with named axes', built: false },
]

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

const SMALL = 'h-7 rounded-md border border-input bg-background px-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/60'

/** How the picked pictures are finished, and the button that does it. */
function FinishControls({ waiting }: { waiting: number }) {
  const upscalers = useStore((state) => state.options?.upscalers ?? [])
  const finish = useStore((state) => state.finish)
  const { setFinish, finishPicked } = useStore.getState()
  if (!finish) return null
  const number = (key: 'scale' | 'denoise', label: string, min: number, max: number, step: number) => (
    <label className="flex items-center gap-1 text-xs text-muted-foreground" title={label}>
      {key === 'scale' ? '×' : 'Strength'}
      <input
        type="number"
        aria-label={label}
        className={cn(SMALL, 'w-14 tabular-nums')}
        min={min}
        max={max}
        step={step}
        value={finish[key]}
        onChange={(event) => {
          const parsed = Number(event.target.value)
          if (event.target.value !== '' && !Number.isNaN(parsed)) setFinish({ [key]: Math.min(max, Math.max(min, parsed)) })
        }}
      />
    </label>
  )
  return (
    <div className="flex shrink-0 items-center gap-2">
      {upscalers.length > 0 && (
        <select
          aria-label="Upscaler"
          title="What enlarges the picture before the model goes over it"
          className={cn(SMALL, 'max-w-[150px]')}
          value={finish.upscaler}
          onChange={(event) => setFinish({ upscaler: event.target.value })}
        >
          {upscalers.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      )}
      {number('scale', 'How many times larger', 1, 4, 0.25)}
      {number('denoise', 'How strongly the model goes over the enlarged picture', 0.05, 1, 0.05)}
      <Button size="sm" disabled={!waiting} onClick={() => void finishPicked()} title="Enlarge the picked pictures and go over them with the model">
        Finish {waiting || ''}
      </Button>
    </div>
  )
}

function TrayItem({ picture }: { picture: Picture }) {
  const { mark, view } = useStore.getState()
  const shown = picture.final || picture.id
  return (
    <div className="group relative shrink-0">
      <button
        type="button"
        aria-label={`Seed ${String(picture.params.seed ?? '')}: ${picture.final ? 'finished, compare with the draft' : 'view large'}`}
        title={picture.final ? 'Finished. Open to compare with the draft.' : 'Picked. Not finished yet.'}
        // A finished picture opens beside the draft it came from.
        onClick={() => view({ ids: [shown], index: 0, beside: picture.final ? picture.id : null })}
        className="block rounded outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
      >
        <img
          src={api.imageUrl(shown, 'thumb')}
          alt=""
          className={cn('h-14 w-11 rounded border object-cover', picture.final ? 'border-primary' : 'border-chosen/70')}
        />
      </button>
      {picture.final && (
        <span className="pointer-events-none absolute bottom-0 left-0 right-0 rounded-b bg-primary/90 text-center text-[9px] leading-[12px] text-primary-foreground">
          finished
        </span>
      )}
      <button
        type="button"
        aria-label="Take out of work"
        title="Take out of work"
        onClick={() => void mark(picture.id, { picked: false })}
        className="absolute -right-1 -top-1 hidden size-4 items-center justify-center rounded-full bg-background text-[10px] leading-none text-foreground ring-1 ring-border group-focus-within:flex group-hover:flex"
      >
        ×
      </button>
    </div>
  )
}

/** The pictures taken into work: always in view, whatever the station. */
export function Tray() {
  const tray = useStore((state) => state.tray)
  const waiting = tray.filter((picture) => !picture.final).length
  return (
    <footer className="flex h-[76px] shrink-0 items-center gap-3 border-t bg-card px-4">
      <span className="shrink-0 text-xs text-muted-foreground">
        In work
        <span className="ml-1 tabular-nums text-foreground">{tray.length}</span>
      </span>
      {tray.length === 0 ? (
        <span className="text-xs text-muted-foreground">Pick pictures on a sheet: they stay here, also after a restart.</span>
      ) : (
        <>
          <div className="scroll-thin flex min-w-0 flex-1 gap-2 overflow-x-auto py-1">
            {tray.map((picture) => (
              <TrayItem key={picture.id} picture={picture} />
            ))}
          </div>
          <FinishControls waiting={waiting} />
        </>
      )}
    </footer>
  )
}
