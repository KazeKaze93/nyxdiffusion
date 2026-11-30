import { useState } from 'react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { DetailStep, Picture } from '@/types'

/** The stations a picture goes through, in their usual order. */
const STATIONS: { id: string; label: string; hint: string; built: boolean }[] = [
  { id: 'compose', label: 'Compose', hint: 'What to make: the request put together from cards', built: true },
  { id: 'pick', label: 'Pick', hint: 'Make a sheet and keep the best', built: true },
  { id: 'fix', label: 'Fix', hint: 'Anatomy, the text in the picture, any spot', built: true },
  { id: 'letter', label: 'Letter', hint: 'Bubbles, captions, sound effects', built: true },
  { id: 'compare', label: 'Compare', hint: 'A sheet with named axes: one seed, one thing changed at a time', built: true },
]

export function TopBar() {
  const options = useStore((state) => state.options)
  const station = useStore((state) => state.station)
  const goTo = useStore((state) => state.goTo)
  // Beside the stations a picture goes through: what is kept of the way of working.
  const side = (id: 'recipes' | 'stats', label: string, hint: string) => (
    <button
      type="button"
      aria-current={station === id ? 'page' : undefined}
      title={hint}
      onClick={() => goTo(station === id ? 'pick' : id)}
      className={cn(
        'rounded-md px-2.5 py-1 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
        station === id ? 'bg-primary/15 text-foreground ring-1 ring-primary/50' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
      )}
    >
      {label}
    </button>
  )
  return (
    <header className="flex h-11 shrink-0 items-center gap-3 border-b bg-card px-4">
      <span className="text-sm font-semibold tracking-tight">NyxxWorks</span>
      {options && (
        <span className="ml-4 flex items-center gap-1">
          {side('recipes', 'Recipes', 'The way of working kept as files: use again, hand to others')}
          {side('stats', 'Statistics', 'Which cards and settings get picked, and which never do')}
        </span>
      )}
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
  const current = useStore((state) => state.station)
  const picked = useStore((state) => state.tray.length)
  const goTo = useStore((state) => state.goTo)
  const fixTool = useStore((state) => state.fixTool)
  const setFixTool = useStore((state) => state.setFixTool)
  const tools: { id: 'anatomy' | 'text' | 'repaint'; label: string; hint: string }[] = [
    { id: 'anatomy', label: 'Anatomy', hint: 'Fingers, limbs, eyes, teeth: mark the spot and pick the tool' },
    { id: 'text', label: 'Text', hint: 'Replace the gibberish text on clothes, signs and equipment' },
    { id: 'repaint', label: 'Repaint', hint: 'Any spot: paint over it and say what should be there' },
  ]
  return (
    <nav aria-label="Stations" className="flex shrink-0 items-center gap-1 border-b bg-card px-3 py-2">
      {STATIONS.map((station) => {
        // Fix and Letter work on a picked picture: with none picked there is nothing to open.
        const open = station.built && ((station.id !== 'fix' && station.id !== 'letter') || picked > 0)
        const why = !station.built ? `${station.hint}. Not built yet.` : open ? station.hint : `${station.hint}. Pick a picture first.`
        return (
          <button
            key={station.id}
            type="button"
            disabled={!open}
            aria-current={station.id === current ? 'page' : undefined}
            title={why}
            onClick={() => goTo(station.id as 'compose' | 'pick' | 'fix' | 'letter' | 'compare')}
            className={cn(
              'rounded-md px-3 py-1.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
              station.id === current ? 'bg-primary/15 text-foreground ring-1 ring-primary/50' : 'text-muted-foreground',
              open && station.id !== current && 'hover:bg-accent hover:text-foreground',
              !open && 'cursor-not-allowed opacity-50',
            )}
          >
            {station.label}
          </button>
        )
      })}
      {current === 'fix' && (
        <div role="group" aria-label="Tool of the Fix station" className="ml-auto flex gap-1 rounded-md bg-secondary p-0.5">
          {tools.map((tool) => (
            <button
              key={tool.id}
              type="button"
              aria-pressed={fixTool === tool.id}
              title={tool.hint}
              onClick={() => setFixTool(tool.id)}
              className={cn(
                'rounded px-2.5 py-1 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
                fixTool === tool.id ? 'bg-background text-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {tool.label}
            </button>
          ))}
        </div>
      )}
    </nav>
  )
}

const SMALL = 'h-7 rounded-md border border-input bg-background px-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/60'

/** How the picked pictures are finished, and the button that does it. */
function FinishControls({ waiting }: { waiting: number }) {
  const upscalers = useStore((state) => state.options?.upscalers ?? [])
  const detail = useStore((state) => state.options?.detail ?? [])
  const finish = useStore((state) => state.finish)
  const { setFinish, finishPicked } = useStore.getState()
  const [stepsOpen, setStepsOpen] = useState(false)
  if (!finish) return null
  /** A step as it is set now: what was set by hand, else what the host starts it with. */
  const stepOf = (name: string): DetailStep => {
    const start = detail.find((step) => step.name === name)
    const mine: Partial<DetailStep> = finish.steps?.[name] ?? {}
    return { on: mine.on ?? true, confidence: mine.confidence ?? start?.confidence ?? 0.5, strength: mine.strength ?? start?.strength ?? 0.3 }
  }
  const setStep = (name: string, change: Partial<DetailStep>) => setFinish({ steps: { ...finish.steps, [name]: { ...stepOf(name), ...change } } })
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
      {detail.length > 0 && (
        <label
          className="flex items-center gap-1 text-xs text-muted-foreground"
          title={`After finishing, each of these is found and gone over large: ${detail.map((step) => `${step.name} (${step.model})`).join(', ')}`}
        >
          <input type="checkbox" checked={finish.detail} onChange={(event) => setFinish({ detail: event.target.checked })} />
          Details
        </label>
      )}
      {detail.length > 0 && (
        <div className="relative">
          <button
            type="button"
            aria-label="The steps of going over the details"
            aria-expanded={stepsOpen}
            title="Which details are gone over, how sure the detector must be, and how strongly each place is repainted"
            className={cn(SMALL, 'px-2')}
            onClick={() => setStepsOpen(!stepsOpen)}
          >
            …
          </button>
          {stepsOpen && (
            <div className="absolute bottom-9 right-0 z-20 w-80 rounded-md border bg-card p-3 text-xs shadow-lg">
              <div className="mb-2 grid grid-cols-[1fr_4.5rem_4.5rem] items-center gap-x-2 gap-y-1.5">
                <span className="text-muted-foreground">Step</span>
                <span className="text-muted-foreground" title="How sure the detector must be that it has found the thing, 0 to 1">
                  How sure
                </span>
                <span className="text-muted-foreground" title="How strongly a found place is repainted, 0 to 1">
                  Strength
                </span>
                {detail.map((step) => {
                  const now = stepOf(step.name)
                  const field = (key: 'confidence' | 'strength') => (
                    <input
                      type="number"
                      aria-label={`${step.name}: ${key === 'confidence' ? 'how sure' : 'strength'}`}
                      className={cn(SMALL, 'w-full tabular-nums')}
                      min={step.limits[key][0]}
                      max={step.limits[key][1]}
                      step={0.05}
                      disabled={!now.on}
                      value={now[key]}
                      onChange={(event) => {
                        const parsed = Number(event.target.value)
                        if (event.target.value !== '' && !Number.isNaN(parsed)) {
                          setStep(step.name, { [key]: Math.min(step.limits[key][1], Math.max(step.limits[key][0], parsed)) })
                        }
                      }}
                    />
                  )
                  return [
                    <label key={`${step.name}-on`} className="flex min-w-0 items-center gap-1.5" title={step.model}>
                      <input type="checkbox" checked={now.on} onChange={(event) => setStep(step.name, { on: event.target.checked })} />
                      <span className="truncate">{step.name}</span>
                    </label>,
                    <span key={`${step.name}-confidence`}>{field('confidence')}</span>,
                    <span key={`${step.name}-strength`}>{field('strength')}</span>,
                  ]
                })}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">Done in this order, after finishing.</span>
                <button type="button" className={cn(SMALL, 'px-2')} onClick={() => setFinish({ steps: {} })}>
                  As at first
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      <Button size="sm" disabled={!waiting} onClick={() => void finishPicked()} title="Enlarge the picked pictures and go over them with the model">
        Finish {waiting || ''}
      </Button>
    </div>
  )
}

function TrayItem({ picture }: { picture: Picture }) {
  const { mark, view, openFix, openLetter } = useStore.getState()
  const inFix = useStore((state) => (state.station === 'fix' || state.station === 'letter') && state.fixing === picture.id)
  const shown = picture.final || picture.id
  // What was done to the picture last: finished, fixed or lettered.
  const done = picture.last || 'finished'
  return (
    <div className={cn('group relative shrink-0 rounded', inFix && 'ring-2 ring-primary ring-offset-2 ring-offset-card')}>
      <button
        type="button"
        aria-label={`Seed ${String(picture.params.seed ?? '')}: fix`}
        title="Send to Fix"
        onClick={() => openFix(picture.id)}
        className="absolute -left-1 -top-1 z-10 hidden h-4 items-center justify-center rounded-full bg-background px-1 text-[10px] leading-none text-foreground ring-1 ring-border group-focus-within:flex group-hover:flex"
      >
        Fix
      </button>
      <button
        type="button"
        aria-label={`Seed ${String(picture.params.seed ?? '')}: letter`}
        title="Send to Letter"
        onClick={() => openLetter(picture.id)}
        className="absolute -left-1 top-4 z-10 hidden h-4 items-center justify-center rounded-full bg-background px-1 text-[10px] leading-none text-foreground ring-1 ring-border group-focus-within:flex group-hover:flex"
      >
        Letter
      </button>
      <button
        type="button"
        aria-label={`Seed ${String(picture.params.seed ?? '')}: ${picture.final ? `${done}, compare with the draft` : 'view large'}`}
        title={picture.final ? `${done[0].toUpperCase()}${done.slice(1)}. Open to compare with the draft.` : 'Picked. Nothing done to it yet.'}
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
          {done}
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
