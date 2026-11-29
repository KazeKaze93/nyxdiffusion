import { useId, type KeyboardEvent, type ReactNode } from 'react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Job, Picture, Sheet as SheetData, SheetRequest } from '@/types'

const FIELD = 'h-8 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60'
const AREA = 'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/60'

function Labeled({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId()
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </label>
      {children(id)}
    </div>
  )
}

function NumberField({ name, label, step = 1 }: { name: keyof SheetRequest; label: string; step?: number }) {
  const value = useStore((state) => state.request?.[name] as number | undefined)
  const limits = useStore((state) => state.options?.limits[name])
  const setRequest = useStore((state) => state.setRequest)
  return (
    <Labeled label={label}>
      {(id) => (
        <input
          id={id}
          type="number"
          className={FIELD}
          value={value ?? ''}
          min={limits?.[0]}
          max={limits?.[1]}
          step={step}
          onChange={(event) => {
            const parsed = Number(event.target.value)
            if (event.target.value !== '' && !Number.isNaN(parsed)) setRequest({ [name]: parsed })
          }}
        />
      )}
    </Labeled>
  )
}

function ListField({ name, label, choices }: { name: 'sampler' | 'scheduler'; label: string; choices: string[] }) {
  const value = useStore((state) => state.request?.[name])
  const setRequest = useStore((state) => state.setRequest)
  if (!choices.length) return null
  return (
    <Labeled label={label}>
      {(id) => (
        <select id={id} className={FIELD} value={value ?? ''} onChange={(event) => setRequest({ [name]: event.target.value })}>
          {choices.map((choice) => (
            <option key={choice} value={choice}>
              {choice}
            </option>
          ))}
        </select>
      )}
    </Labeled>
  )
}

/** What to make: the plain generation settings and the button that asks for a sheet. */
export function RequestPanel() {
  const options = useStore((state) => state.options)
  const request = useStore((state) => state.request)
  const setRequest = useStore((state) => state.setRequest)
  const makeSheet = useStore((state) => state.makeSheet)
  if (!options || !request) return null
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      void makeSheet()
    }
  }
  return (
    <aside className="scroll-thin flex w-80 shrink-0 flex-col gap-3 overflow-y-auto border-r bg-card p-3">
      <Labeled label="Prompt">
        {(id) => (
          <textarea
            id={id}
            rows={6}
            className={AREA}
            value={request.prompt}
            spellCheck={false}
            placeholder="What the pictures should show"
            onChange={(event) => setRequest({ prompt: event.target.value })}
            onKeyDown={onKey}
          />
        )}
      </Labeled>
      <Labeled label="Negative prompt">
        {(id) => (
          <textarea
            id={id}
            rows={3}
            className={AREA}
            value={request.negative}
            spellCheck={false}
            onChange={(event) => setRequest({ negative: event.target.value })}
            onKeyDown={onKey}
          />
        )}
      </Labeled>
      <div className="grid grid-cols-2 gap-2">
        <NumberField name="width" label="Width" step={8} />
        <NumberField name="height" label="Height" step={8} />
        <NumberField name="steps" label="Steps" />
        <NumberField name="cfg" label="CFG" step={0.5} />
        <ListField name="sampler" label="Sampler" choices={options.samplers} />
        <ListField name="scheduler" label="Schedule" choices={options.schedulers} />
        <NumberField name="seed" label="Seed (-1: new)" />
        <NumberField name="count" label="Pictures" />
      </div>
      <Button onClick={() => void makeSheet()} disabled={!request.prompt.trim()} title="Ctrl+Enter">
        Make a sheet
      </Button>
    </aside>
  )
}

/** The jobs that are waiting or running, each with how far it got and a way to stop it. */
export function QueueBar() {
  const jobs = useStore((state) => state.jobs)
  const cancel = useStore((state) => state.cancel)
  const active = jobs.filter((job) => job.state === 'waiting' || job.state === 'running')
  const failed = [...jobs].reverse().find((job) => job.state === 'failed')
  if (!active.length && !failed) return null
  const line = (job: Job) => (
    <div key={job.id} className="flex items-center gap-3">
      <span className="w-40 shrink-0 text-xs text-muted-foreground tabular-nums">
        {job.state === 'waiting' ? 'Waiting' : `Picture ${Math.min(job.done + 1, job.total)} of ${job.total}`}
      </span>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(job.progress * 100)}
        className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-secondary"
      >
        <div className="h-full bg-primary transition-[width] duration-300" style={{ width: `${Math.round(job.progress * 100)}%` }} />
      </div>
      <Button variant="ghost" size="sm" onClick={() => void cancel(job.id)}>
        Cancel
      </Button>
    </div>
  )
  return (
    <div className="flex shrink-0 flex-col gap-1.5 border-b px-4 py-2">
      {active.map(line)}
      {!active.length && failed && <p className="text-xs text-destructive">The last sheet failed. {failed.error}</p>}
    </div>
  )
}

function Tile({ picture }: { picture: Picture }) {
  const mark = useStore((state) => state.mark)
  const seed = String(picture.params.seed ?? '')
  return (
    <div className="group relative">
      <button
        type="button"
        aria-pressed={picture.picked}
        aria-label={`Seed ${seed}: ${picture.picked ? 'picked, press to put back' : 'press to pick'}`}
        onClick={() => void mark(picture.id, { picked: !picture.picked })}
        className={cn(
          'block w-full overflow-hidden rounded-md outline-none ring-offset-2 ring-offset-background focus-visible:ring-2 focus-visible:ring-ring/60',
          picture.picked && 'ring-2 ring-chosen',
          picture.rejected && 'opacity-30',
        )}
      >
        <img
          src={api.imageUrl(picture.id, 'thumb')}
          alt=""
          loading="lazy"
          className="block w-full"
          style={{ aspectRatio: `${picture.width} / ${picture.height}` }}
        />
      </button>
      {picture.picked && (
        <span className="pointer-events-none absolute left-1.5 top-1.5 rounded bg-chosen px-1.5 py-0.5 text-[11px] font-medium text-black">
          Picked
        </span>
      )}
      <button
        type="button"
        aria-label={picture.rejected ? `Seed ${seed}: bring back` : `Seed ${seed}: reject`}
        title={picture.rejected ? 'Bring back' : 'Reject'}
        onClick={() => void mark(picture.id, { rejected: !picture.rejected })}
        className={cn(
          'absolute right-1.5 top-1.5 size-6 items-center justify-center rounded bg-background/90 text-sm leading-none ring-1 ring-border',
          picture.rejected ? 'flex' : 'hidden group-focus-within:flex group-hover:flex',
        )}
      >
        {picture.rejected ? '↺' : '×'}
      </button>
      <span className="pointer-events-none absolute bottom-1.5 left-1.5 rounded bg-background/80 px-1 text-[11px] tabular-nums text-muted-foreground">
        {seed}
      </span>
    </div>
  )
}

const picked = (picture: Picture) => picture.picked

function SheetBlock({ sheet }: { sheet: SheetData }) {
  const first = sheet.pictures[0]
  const chosen = sheet.pictures.filter(picked).length
  const prompt = String(first?.params.prompt ?? '')
  return (
    <section className="flex flex-col gap-2">
      <header className="flex items-baseline gap-3">
        <h2 className="min-w-0 truncate text-sm font-medium" title={prompt}>
          {prompt || 'Sheet'}
        </h2>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {new Date(sheet.created * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · {sheet.pictures.length}{' '}
          {sheet.pictures.length === 1 ? 'picture' : 'pictures'}
          {chosen ? ` · ${chosen} picked` : ''}
        </span>
      </header>
      <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))' }}>
        {sheet.pictures.map((picture) => (
          <Tile key={picture.id} picture={picture} />
        ))}
      </div>
    </section>
  )
}

/** The sheets, newest first. */
export function Sheets() {
  const sheets = useStore((state) => state.sheets)
  if (!sheets.length) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-muted-foreground">
        <p>
          No sheets yet. Write a prompt and press <span className="text-foreground">Make a sheet</span>.
        </p>
      </div>
    )
  }
  return (
    <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4">
      {sheets.map((sheet) => (
        <SheetBlock key={sheet.id} sheet={sheet} />
      ))}
    </div>
  )
}
