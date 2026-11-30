import { useId, useState, type KeyboardEvent, type ReactNode } from 'react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Job, Picture, Sheet as SheetData, SheetRequest } from '@/types'

export const FIELD =
  'h-8 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60'
const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/60'

export function Labeled({ label, hint, children }: { label: string; hint?: string; children: (id: string) => ReactNode }) {
  const id = useId()
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="truncate text-xs text-muted-foreground" title={hint ?? label}>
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

/** The checkpoint to make the next sheet with: the one that is loaded, or another of the host's. */
function ModelField() {
  const options = useStore((state) => state.options)
  const model = useStore((state) => state.request?.model ?? '')
  const setRequest = useStore((state) => state.setRequest)
  if (!options || !options.models.length) return null
  return (
    <Labeled label="Model" hint="The checkpoint the next sheet is made with. Another one is loaded when the sheet starts.">
      {(id) => (
        <select
          id={id}
          className={FIELD}
          value={model}
          onChange={(event) => {
            // A model of another kind than the one before it is not made for the same steps,
            // CFG, sampler and size: the form takes the values it is made for, or goes back to
            // the usual ones when a checkpoint follows such a model.
            const next = event.target.value
            const mine = options.modelDefaults?.[next]
            const was = options.modelDefaults?.[model]
            if (mine) {
              const { family: _family, ...values } = mine
              setRequest({ model: next, ...values })
            } else if (was) {
              const { steps, cfg, sampler, scheduler, width, height } = options.defaults
              setRequest({ model: next, steps, cfg, sampler, scheduler, width, height })
            } else setRequest({ model: next })
          }}
        >
          <option value="">Loaded now: {options.model || 'none'}</option>
          {options.models.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      )}
    </Labeled>
  )
}

/** Type a part of a LoRA's name, pick it, and its tag goes to the end of the prompt. */
function LoraField() {
  const loras = useStore((state) => state.options?.loras ?? [])
  const prompt = useStore((state) => state.request?.prompt ?? '')
  const setRequest = useStore((state) => state.setRequest)
  const [name, setName] = useState('')
  const listId = useId()
  if (!loras.length) return null
  const known = loras.includes(name)
  const add = () => {
    if (!known) return
    const tag = `<lora:${name}:1>`
    if (!prompt.includes(`<lora:${name}:`)) setRequest({ prompt: prompt.trim() ? `${prompt.trimEnd()}, ${tag}` : tag })
    setName('')
  }
  return (
    <Labeled label={`LoRA (${loras.length})`} hint="Adds <lora:name:1> to the end of the prompt">
      {(id) => (
        <div className="flex gap-2">
          <input
            id={id}
            className={FIELD}
            list={listId}
            value={name}
            placeholder="Type to find one"
            spellCheck={false}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') add()
            }}
          />
          <datalist id={listId}>
            {loras.map((entry) => (
              <option key={entry} value={entry} />
            ))}
          </datalist>
          <Button variant="outline" onClick={add} disabled={!known}>
            Add
          </Button>
        </div>
      )}
    </Labeled>
  )
}

/** What to make: the plain generation settings and the button that asks for a sheet. */
export function RequestPanel() {
  const options = useStore((state) => state.options)
  const request = useStore((state) => state.request)
  const likeness = useStore((state) => state.likeness)
  const { setRequest, makeSheet, setLikeness, goTo } = useStore.getState()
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
      {request.cards.length + request.refs.length > 0 && (
        <p className="flex items-baseline gap-2 rounded-md border border-chosen/50 bg-chosen/10 px-2 py-1.5 text-xs">
          <span className="min-w-0 flex-1">
            Plus{' '}
            {[
              request.cards.length ? `${request.cards.length} ${request.cards.length === 1 ? 'card' : 'cards'}` : '',
              request.refs.length ? `${request.refs.length} reference ${request.refs.length === 1 ? 'picture' : 'pictures'}` : '',
            ]
              .filter(Boolean)
              .join(' and ')}{' '}
            from Compose
          </span>
          <button type="button" className="shrink-0 text-muted-foreground hover:text-foreground hover:underline" onClick={() => goTo('compose')}>
            Show
          </button>
          <button
            type="button"
            className="shrink-0 text-muted-foreground hover:text-foreground hover:underline"
            onClick={() => setRequest({ cards: [], refs: [] })}
          >
            Take out
          </button>
        </p>
      )}
      <LoraField />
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
      <ModelField />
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
      <Button onClick={() => void makeSheet()} disabled={!request.prompt.trim() && !request.cards.length} title="Ctrl+Enter">
        Make a sheet
      </Button>
      <Labeled label="More like this: how different" hint="How far the pictures of “More like this” may go from the one they are like">
        {(id) => (
          <div className="flex items-center gap-2">
            <input
              id={id}
              type="range"
              className="h-4 min-w-0 flex-1 accent-[hsl(var(--primary))]"
              min={options.variation.min}
              max={options.variation.max}
              step={0.01}
              value={likeness}
              onChange={(event) => setLikeness(Number(event.target.value))}
            />
            <span className="w-9 text-right text-xs tabular-nums text-muted-foreground">{likeness.toFixed(2)}</span>
          </div>
        )}
      </Labeled>
      <p className="text-[11px] leading-snug text-muted-foreground">
        Drop a PNG on the page to take it in: its settings fill this form.
      </p>
    </aside>
  )
}

const JOB_WORDS: Record<Job['kind'], string> = {
  sheet: 'Picture',
  like: 'Like this',
  finish: 'Finishing',
  repaint: 'Repainting',
  matrix: 'Cell',
}

/** The jobs that are waiting or running, each with how far it got and a way to stop it. */
export function QueueBar() {
  const jobs = useStore((state) => state.jobs)
  const cancel = useStore((state) => state.cancel)
  const active = jobs.filter((job) => job.state === 'waiting' || job.state === 'running')
  const failed = jobs[jobs.length - 1]?.state === 'failed' ? jobs[jobs.length - 1] : undefined
  if (!active.length && !failed) return null
  const line = (job: Job) => (
    <div key={job.id} className="flex items-center gap-3">
      <span className="w-40 shrink-0 text-xs text-muted-foreground tabular-nums">
        {job.state === 'waiting' ? 'Waiting' : `${JOB_WORDS[job.kind] ?? 'Picture'} ${Math.min(job.done + 1, job.total)} of ${job.total}`}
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
      {!active.length && failed && <p className="text-xs text-destructive">The last job failed. {failed.error}</p>}
    </div>
  )
}

const CORNER = 'size-6 items-center justify-center rounded bg-background/90 text-xs leading-none ring-1 ring-border hover:bg-accent'

/** One picture of a sheet. Click or Space picks it; X rejects, V opens it large, M asks for
 * more like it; the arrows go to the pictures beside it. */
export function Tile({ picture, sheet }: { picture: Picture; sheet: SheetData }) {
  const { mark, moreLike, view } = useStore.getState()
  const seed = String(picture.params.subseed ?? picture.params.seed ?? '')
  const open = () => view({ ids: sheet.pictures.map((entry) => entry.id), index: sheet.pictures.indexOf(picture), beside: null })
  const onKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const key = event.key.toLowerCase()
    if (key === 'x') void mark(picture.id, { rejected: !picture.rejected })
    else if (key === 'v') open()
    else if (key === 'm') void moreLike(picture.id)
    else if (key === 'arrowright' || key === 'arrowleft') {
      // The tiles of every sheet, in the order they are on the page.
      const tiles = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-tile]'))
      const next = tiles[tiles.indexOf(event.currentTarget) + (key === 'arrowright' ? 1 : -1)]
      if (next) next.focus()
    } else return
    event.preventDefault()
  }
  return (
    <div className="group relative">
      <button
        type="button"
        data-tile
        aria-pressed={picture.picked}
        aria-label={`Seed ${seed}: ${picture.picked ? 'picked, press to put back' : 'press to pick'}`}
        onClick={() => void mark(picture.id, { picked: !picture.picked })}
        onDoubleClick={open}
        onKeyDown={onKey}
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
      <div className={cn('absolute right-1.5 top-1.5 gap-1', picture.rejected ? 'flex' : 'hidden group-focus-within:flex group-hover:flex')}>
        {!picture.rejected && (
          <>
            <button type="button" aria-label={`Seed ${seed}: view large`} title="View large (V)" onClick={open} className={cn(CORNER, 'flex')}>
              ⤢
            </button>
            <button
              type="button"
              aria-label={`Seed ${seed}: more like this`}
              title="More like this (M)"
              onClick={() => void moreLike(picture.id)}
              className={cn(CORNER, 'flex')}
            >
              ≈
            </button>
          </>
        )}
        <button
          type="button"
          aria-label={picture.rejected ? `Seed ${seed}: bring back` : `Seed ${seed}: reject`}
          title={picture.rejected ? 'Bring back (X)' : 'Reject (X)'}
          onClick={() => void mark(picture.id, { rejected: !picture.rejected })}
          className={cn(CORNER, 'flex')}
        >
          {picture.rejected ? '↺' : '×'}
        </button>
      </div>
      <span className="pointer-events-none absolute bottom-1.5 left-1.5 rounded bg-background/80 px-1 text-[11px] tabular-nums text-muted-foreground">
        {seed}
      </span>
    </div>
  )
}

/** What a sheet is, in a few words: like another picture, taken in from outside, or its prompt. */
function title(sheet: SheetData) {
  const first = sheet.pictures[0]
  const matrix = first?.params.matrix
  if (matrix) return `Axes: ${matrix.xname}${matrix.yname ? ` × ${matrix.yname}` : ''} · ${String(first.params.seed ?? '')}`
  if (first?.parent) return `Like seed ${String(first.params.seed ?? '')}`
  if (first?.params.imported !== undefined) return `Taken in: ${first.params.imported || 'a picture'}`
  return String(first?.params.prompt ?? '') || 'Sheet'
}

function SheetBlock({ sheet }: { sheet: SheetData }) {
  const chosen = sheet.pictures.filter((picture) => picture.picked).length
  const prompt = String(sheet.pictures[0]?.params.prompt ?? '')
  return (
    <section className="flex flex-col gap-2">
      <header className="flex items-baseline gap-3">
        <h2 className="min-w-0 truncate text-sm font-medium" title={prompt}>
          {title(sheet)}
        </h2>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {new Date(sheet.created * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · {sheet.pictures.length}{' '}
          {sheet.pictures.length === 1 ? 'picture' : 'pictures'}
          {chosen ? ` · ${chosen} picked` : ''}
        </span>
      </header>
      <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))' }}>
        {sheet.pictures.map((picture) => (
          <Tile key={picture.id} picture={picture} sheet={sheet} />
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
      <p className="text-[11px] text-muted-foreground">
        Click or Space picks · X rejects · V or a double click opens large · M makes more like it · arrows move
      </p>
      {sheets.map((sheet) => (
        <SheetBlock key={sheet.id} sheet={sheet} />
      ))}
    </div>
  )
}
