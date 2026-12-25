import { Blend, Brush, ChevronDown, ChevronRight, Eraser, Eye, EyeOff, Layers, SunMedium, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type PointerEvent } from 'react'

import { api } from '@/api'
import { Slider as PageSlider } from '@/components/ui/controls'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'

import { LINK, Muted, useBound, useWords } from './controls'
import { BrushMap, mapFrom, mapSize, meanOf, plane, lumaOf } from './masks'
import { GREY_RAMP, Slider } from './Slider'
import { MAX_PARTS, PART_SLIDERS, partId, type DepthMask, type LuminanceMask, type Mask, type MaskKind, type Part, type PartSlider, type Stack } from './stack'
import { useAdjust } from './store'
import { t } from '@/lib/i18n'

/* Parts (handoff 18 §4.5): local changes, each with its own mask and its own seven sliders. */

export const KIND_ICONS = { brush: Brush, gradient: Blend, luminance: SunMedium, depth: Layers } as const
export const KIND_NAMES: Record<MaskKind, string> = { brush: 'brush', gradient: 'gradient', luminance: t('by brightness'), depth: t('by depth') }

const SLIDER_NAMES: Record<PartSlider, string> = {
  brightness: t('Brightness'),
  contrast: t('Contrast'),
  temperature: t('Temperature'),
  tint: t('Tint'),
  saturation: t('Saturation'),
  clarity: t('Clarity'),
  sharpen: t('Sharpen'),
  fine_detail: t('Fine detail'),
}

export const withPart = (stack: Stack, id: string, change: (part: Part) => Part): Stack => ({
  ...stack,
  parts: stack.parts.map((part) => (part.id === id ? change(part) : part)),
})

export const withMask = (stack: Stack, id: string, changes: Partial<Mask>): Stack => withPart(stack, id, (part) => ({ ...part, mask: { ...part.mask, ...changes } as Mask }))

// ------------------------------------------------------------ brush maps

/** The brush maps of the parts, by part id, each with the map text it was last read from. */
const maps = new Map<string, { map: BrushMap; from: string }>()

/** The brush map of a part, read again when its map changed under it (an Undo). */
export async function mapOf(part: Part, width: number, height: number) {
  if (part.mask.kind !== 'brush') return null
  const size = mapSize(width, height)
  let held = maps.get(part.id)
  if (!held || held.map.canvas.width !== size.width || held.map.canvas.height !== size.height) {
    held = { map: new BrushMap(size.width, size.height), from: '\u0000' }
    maps.set(part.id, held)
  }
  if (held.from !== part.mask.map) {
    await held.map.load(part.mask.map)
    held.from = part.mask.map
  }
  return held.map
}

/** The map as painted now: sent, and remembered as what the part holds. */
export function mapPainted(id: string) {
  const held = maps.get(id)
  if (!held) return ''
  held.from = held.map.encode()
  return held.from
}

export const forgetMaps = () => maps.clear()

// ------------------------------------------------------------ coverage

/** How much of the picture the chosen part covers, 0..1; null until known. */
export function useCoverage(part: Part | undefined, size: { width: number; height: number } | null) {
  const pixels = useAdjust((state) => state.sourcePixels)
  const depth = useAdjust((state) => (state.depth?.state === 'ready' && state.depth.source === state.source ? state.depth : null))
  const [coverage, setCoverage] = useState<number | null>(null)
  const mask = part?.mask
  const key = mask ? JSON.stringify(mask) : ''
  useEffect(() => {
    if (!part || !mask || !size) return setCoverage(null)
    let live = true
    if (mask.kind === 'brush') {
      void mapOf(part, size.width, size.height).then((map) => {
        if (!live || !map) return
        const found = map.coverage()
        setCoverage(mask.invert ? 1 - found : found)
      })
    } else if (mask.kind === 'depth') {
      setCoverage(depth ? meanOf(plane(mask, depth.width, depth.height, depth.values)) : null)
    } else if (pixels) {
      setCoverage(meanOf(plane(mask, pixels.width, pixels.height, mask.kind === 'luminance' ? lumaOf(pixels) : null)))
    }
    return () => {
      live = false
    }
    // the mask as text is what matters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, part?.id, pixels, depth, size?.width, size?.height])
  return coverage
}

// ------------------------------------------------------------ the panel

function newPart(kind: MaskKind, parts: Part[]): Part {
  let number = parts.length + 1
  while (parts.some((part) => part.name === `Part ${number}`)) number += 1
  const mask: Mask =
    kind === 'brush'
      ? { kind, invert: false, map: '' }
      : kind === 'gradient'
        ? { kind, invert: false, from: [0.5, 0.1], to: [0.5, 0.45] }
        : kind === 'depth'
          ? { kind, invert: false, from: 50, to: 100, soft: 10 }
          : { kind, invert: false, from: 0, to: 35, soft: 10 }
  return { id: partId(), name: t('Part {0}', number), on: true, mask, adjust: {} }
}

const ICON_BUTTON =
  'grid size-6 shrink-0 place-items-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

function PartRow({ part, chosen }: { part: Part; chosen: boolean }) {
  const Icon = KIND_ICONS[part.mask.kind]
  const remove = () => {
    const state = useAdjust.getState()
    const index = state.stack.parts.findIndex((entry) => entry.id === part.id)
    state.apply({ ...state.stack, parts: state.stack.parts.filter((entry) => entry.id !== part.id) })
    if (state.chosen === part.id) state.choose(null)
    const notice = t('The part {0} is deleted.', part.name)
    const run = () => {
      const now = useAdjust.getState()
      if (now.stack.parts.some((entry) => entry.id === part.id) || now.stack.parts.length >= MAX_PARTS) return
      const parts = [...now.stack.parts]
      parts.splice(Math.min(index, parts.length), 0, part)
      now.apply({ ...now.stack, parts })
      now.choose(part.id)
      useStore.setState({ notice: '', noticeUndo: null })
    }
    useStore.setState({ error: '', notice, noticeUndo: { notice, run } })
  }
  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={chosen}
      onClick={() => useAdjust.getState().choose(chosen ? null : part.id)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          useAdjust.getState().choose(chosen ? null : part.id)
        }
      }}
      className={cn(
        'flex h-[34px] cursor-pointer items-center gap-2 rounded-[7px] border px-2 text-xs outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
        chosen ? 'border-foreground/70 bg-secondary' : 'border-border bg-background hover:bg-accent',
        !part.on && 'text-muted-foreground',
      )}
    >
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <b className="min-w-0 truncate font-semibold">{part.name}</b>
      <span className="shrink-0 text-2xs text-muted-foreground">{KIND_NAMES[part.mask.kind]}</span>
      <span className="ml-auto flex shrink-0 items-center">
        <button
          type="button"
          className={ICON_BUTTON}
          aria-label={part.on ? t('Turn {0} off', part.name) : t('Turn {0} on', part.name)}
          title={part.on ? t('Show the picture without this part') : t('Turn this part on again')}
          onClick={(event) => {
            event.stopPropagation()
            const state = useAdjust.getState()
            state.apply(withPart(state.stack, part.id, (entry) => ({ ...entry, on: !entry.on })))
          }}
        >
          {part.on ? <Eye className="size-3.5" aria-hidden /> : <EyeOff className="size-3.5" aria-hidden />}
        </button>
        <button
          type="button"
          className={cn(ICON_BUTTON, 'hover:text-destructive')}
          aria-label={t('Delete {0}', part.name)}
          title={t('Delete this region')}
          onClick={(event) => {
            event.stopPropagation()
            remove()
          }}
        >
          <Trash2 className="size-3.5" aria-hidden />
        </button>
      </span>
    </div>
  )
}

function PartSliderRow({ part, field }: { part: Part; field: PartSlider }) {
  const entry = useWords('part', field)
  const bound = useBound((stack, value) => withPart(stack, part.id, (entry) => ({ ...entry, adjust: { ...entry.adjust, [field]: value } })))
  return (
    <Slider
      label={SLIDER_NAMES[field]}
      value={part.adjust[field] ?? 0}
      min={field === 'sharpen' ? 0 : -100}
      max={100}
      neutral={0}
      track={field === 'temperature' || field === 'tint' ? field : undefined}
      entry={entry}
      {...bound}
    />
  )
}

/** The black-to-white bar of a brightness (or depth: far to near) part with its range on it,
 * dragged by its ends. */
function RangeBar({ part, mask }: { part: Part; mask: LuminanceMask | DepthMask }) {
  const bar = useRef<HTMLDivElement | null>(null)
  const held = useRef<'from' | 'to' | null>(null)
  const valueAt = (event: PointerEvent) => {
    const box = bar.current!.getBoundingClientRect()
    return Math.round(Math.min(100, Math.max(0, ((event.clientX - box.left) / box.width) * 100)))
  }
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const value = valueAt(event)
    held.current = Math.abs(value - mask.from) <= Math.abs(value - mask.to) ? 'from' : 'to'
    const state = useAdjust.getState()
    state.begin()
    state.setMasking(true)
    move(event)
  }
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const end = held.current
    if (!end) return
    const value = valueAt(event)
    const state = useAdjust.getState()
    const now = state.stack.parts.find((entry) => entry.id === part.id)?.mask as LuminanceMask | undefined
    if (!now) return
    const changes = end === 'from' ? { from: Math.min(value, now.to) } : { to: Math.max(value, now.from) }
    state.live(withMask(state.stack, part.id, changes))
  }
  const up = () => {
    if (!held.current) return
    held.current = null
    const state = useAdjust.getState()
    state.end()
    state.setMasking(false)
  }
  return (
    <div ref={bar} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} className="relative h-5 cursor-ew-resize touch-none rounded" style={{ background: GREY_RAMP }}>
      <span className="absolute inset-y-0 rounded border-2 border-chosen" style={{ left: `${mask.from}%`, width: `${Math.max(0, mask.to - mask.from)}%` }} />
    </div>
  )
}

function MaskSlider({ part, field, label, min, max }: { part: Part; field: 'from' | 'to' | 'soft'; label: string; min: number; max: number }) {
  const mask = part.mask as LuminanceMask | DepthMask
  const entry = useWords('mask', `${mask.kind}_${field}`)
  const bound = useBound((stack, value) => withMask(stack, part.id, { [field]: value } as Partial<Mask>))
  const neutral = field === 'from' ? (mask.kind === 'depth' ? 50 : 0) : field === 'to' ? (mask.kind === 'depth' ? 100 : 35) : 10
  return (
    <Slider
      label={label}
      value={mask[field]}
      min={min}
      max={max}
      neutral={neutral}
      entry={entry}
      onStart={() => {
        useAdjust.getState().setMasking(true)
        bound.onStart()
      }}
      onEnd={() => {
        bound.onEnd()
        useAdjust.getState().setMasking(false)
      }}
      onChange={bound.onChange}
    />
  )
}

function Rename({ part, onDone }: { part: Part; onDone: () => void }) {
  const [name, setName] = useState(part.name)
  const done = (keep: boolean) => {
    const clean = name.trim().slice(0, 40)
    if (keep && clean && clean !== part.name) {
      const state = useAdjust.getState()
      state.apply(withPart(state.stack, part.id, (entry) => ({ ...entry, name: clean })))
    }
    onDone()
  }
  return (
    <input
      autoFocus
      value={name}
      maxLength={40}
      aria-label={t('The part\'s name')}
      onChange={(event) => setName(event.target.value)}
      onBlur={() => done(true)}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Enter') done(true)
        else if (event.key === 'Escape') done(false)
      }}
      className="h-6 min-w-0 flex-1 rounded border border-input bg-background px-1.5 text-xs outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
    />
  )
}

/** What a depth part goes by: 0 the farthest, 100 the nearest; and the depth being worked out. */
function DepthNote() {
  const depth = useAdjust((state) => (state.depth?.source === state.source ? state.depth : null))
  if (depth?.state === 'failed') return <Muted className="text-destructive">{depth.why}</Muted>
  if (depth?.state === 'working') return <Muted>{t('Working out the depth… The first time takes a while.')}</Muted>
  return <Muted>{t('0 is the farthest thing in the picture, 100 the nearest.')}</Muted>
}

function PartCard({ part, size }: { part: Part; size: { width: number; height: number } | null }) {
  const [renaming, setRenaming] = useState(false)
  const coverage = useCoverage(part, size)
  const invertWords = useWords('mask', 'invert')
  const invert = () => {
    const state = useAdjust.getState()
    state.apply(withMask(state.stack, part.id, { invert: !part.mask.invert }))
  }
  return (
    <div className="flex flex-col gap-2 rounded-lg border bg-background p-2.5">
      <div className="flex min-w-0 items-center gap-1.5">
        {renaming ? (
          <Rename part={part} onDone={() => setRenaming(false)} />
        ) : (
          <>
            <b className="min-w-0 truncate text-xs">{part.name}</b>
            <span className="shrink-0 text-2xs text-muted-foreground">
              · {KIND_NAMES[part.mask.kind]}
              {coverage !== null && t(' · {0}% of the picture', Math.round(coverage * 100))}
            </span>
            <button type="button" className={cn(LINK, 'ml-auto shrink-0 text-2xs')} onClick={() => setRenaming(true)}>
              {t('Rename')}</button>
          </>
        )}
      </div>
      {(part.mask.kind === 'luminance' || part.mask.kind === 'depth') && (
        <>
          <RangeBar part={part} mask={part.mask} />
          <MaskSlider part={part} field="from" label={t('From')} min={0} max={100} />
          <MaskSlider part={part} field="to" label={t('To')} min={0} max={100} />
          <MaskSlider part={part} field="soft" label={t('Soft')} min={0} max={50} />
        </>
      )}
      {part.mask.kind !== 'brush' && (
        <label className="flex items-center gap-2 text-xs" title={invertWords?.summary}>
          <input type="checkbox" checked={!!part.mask.invert} onChange={invert} className="accent-[hsl(var(--foreground))]" />
          {t('Invert')}</label>
      )}
      {part.mask.kind === 'gradient' && <Muted>{t('Drag on the picture: full strength at the start, zero at the end.')}</Muted>}
      {part.mask.kind === 'brush' && <Muted>{t('Paint on the picture; the brush is under it.')}</Muted>}
      {part.mask.kind === 'depth' && <DepthNote />}
      <div className="h-px bg-border" />
      {PART_SLIDERS.map((field) => (
        <PartSliderRow key={field} part={part} field={field} />
      ))}
    </div>
  )
}

/** The Parts section of the panel. */
export function Parts({ size }: { size: { width: number; height: number } | null }) {
  const parts = useAdjust((state) => state.stack.parts)
  const chosen = useAdjust((state) => state.chosen)
  const open = useAdjust((state) => state.sections.parts ?? true)
  const part = parts.find((entry) => entry.id === chosen)
  const full = parts.length >= MAX_PARTS
  const words = { brush: useWords('mask', 'brush'), gradient: useWords('mask', 'gradient'), luminance: useWords('mask', 'luminance'), depth: useWords('mask', 'depth') }
  const add = (kind: MaskKind) => {
    const state = useAdjust.getState()
    if (state.stack.parts.length >= MAX_PARTS) return
    const made = newPart(kind, state.stack.parts)
    state.apply({ ...state.stack, parts: [...state.stack.parts, made] })
    state.choose(made.id)
  }
  // A part on the figure or on the background, its brush map made by the host's background removal model.
  const cutout = useStore((state) => state.options?.repaint?.mask?.cutout ?? '')
  const [finding, setFinding] = useState(false)
  const addFound = async (what: 'figure' | 'background') => {
    const source = useAdjust.getState().source
    if (!size || !source || full) return
    setFinding(true)
    try {
      const found = await api.mask({ id: source, find: what })
      if (!found.mask) {
        useStore.setState({ notice: t('No figure found on the picture.'), noticeUndo: null })
        return
      }
      const map = await mapFrom(found.mask, size.width, size.height)
      const state = useAdjust.getState()
      if (state.stack.parts.length >= MAX_PARTS) return
      const made: Part = { ...newPart('brush', state.stack.parts), name: what === 'figure' ? t('Figure') : t('Background'), mask: { kind: 'brush', invert: false, map } }
      state.apply({ ...state.stack, parts: [...state.stack.parts, made] })
      state.choose(made.id)
    } catch (error) {
      useStore.setState({ error: error instanceof Error ? error.message : String(error) })
    } finally {
      setFinding(false)
    }
  }
  const allOff = parts.length > 0 && parts.every((entry) => !entry.on)
  const Chevron = open ? ChevronDown : ChevronRight

  return (
    <section className="flex flex-col gap-2 border-t pb-2.5 pt-2">
      <div className="flex h-[22px] items-center gap-1.5 text-sm font-semibold">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => useAdjust.getState().toggleSection('parts')}
          className={cn('flex items-center gap-1.5 rounded outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring', allOff && 'text-muted-foreground')}
        >
          <Chevron className="size-3.5" aria-hidden />
          {t('Parts')}</button>
        <span className="text-2xs font-normal text-muted-foreground">
          {parts.length} {' '}{t('of')}{' '}{MAX_PARTS}
        </span>
        <span className="ml-auto flex items-center gap-2 font-normal">
          {parts.length > 0 && <i className="size-1.5 rounded-full bg-foreground" title={t('changed')} />}
          <button
            type="button"
            className={ICON_BUTTON}
            disabled={!parts.length}
            aria-label={allOff ? t('Turn the parts on') : t('Turn the parts off')}
            title={allOff ? t('Turn the parts on again') : t('Show the picture without the parts')}
            onClick={() => {
              const state = useAdjust.getState()
              state.apply({ ...state.stack, parts: state.stack.parts.map((entry) => ({ ...entry, on: allOff })) })
            }}
          >
            {allOff ? <EyeOff className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
          </button>
          {parts.length > 0 && (
            <button
              type="button"
              className={cn(LINK, 'text-2xs')}
              onClick={() => {
                const state = useAdjust.getState()
                state.apply({ ...state.stack, parts: [] })
                state.choose(null)
              }}
            >
              {t('Reset')}</button>
          )}
        </span>
      </div>
      {open && (
        <>
          {parts.map((entry) => (
            <PartRow key={entry.id} part={entry} chosen={entry.id === chosen} />
          ))}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted-foreground">{t('Add a part')}</span>
            {(['brush', 'gradient', 'luminance', 'depth'] as MaskKind[]).map((kind) => {
              const Icon = KIND_ICONS[kind]
              return (
                <button
                  key={kind}
                  type="button"
                  disabled={full}
                  title={full ? t('Up to 8 parts') : words[kind]?.summary}
                  onClick={() => add(kind)}
                  className="inline-flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-md border border-input px-2 text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground"
                >
                  <Icon className="size-3.5" aria-hidden />
                  {kind === 'brush' ? t('Brush') : kind === 'gradient' ? t('Gradient') : kind === 'luminance' ? t('By brightness') : t('By depth')}
                </button>
              )
            })}
            {cutout &&
              (['figure', 'background'] as const).map((what) => (
                <button
                  key={what}
                  type="button"
                  disabled={full || finding || !size}
                  title={full ? t('Up to 8 parts') : t('A part on the {0}, found by {1}; paint on it to change it like a brush part', what, cutout)}
                  onClick={() => void addFound(what)}
                  className="inline-flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-md border border-input px-2 text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground"
                >
                  <Brush className="size-3.5" aria-hidden />
                  {what === 'figure' ? t('Figure') : t('Background')}
                </button>
              ))}
          </div>
          {part && <PartCard key={part.id} part={part} size={size} />}
        </>
      )}
    </section>
  )
}

/** The bar under the picture while a brush part is chosen. */
export function BrushBar({ part, onClear }: { part: Part; onClear: () => void }) {
  const tool = useAdjust((state) => state.tool)
  const size = useAdjust((state) => state.size)
  const soft = useAdjust((state) => state.soft)
  const show = useAdjust((state) => state.showMask)
  const state = useAdjust.getState
  const toolButton = (which: 'brush' | 'erase', label: string, Icon: typeof Brush) => (
    <button
      type="button"
      aria-pressed={tool === which}
      title={label}
      aria-label={label}
      onClick={() => state().setTool(which)}
      className={cn('grid size-7 place-items-center rounded-md border border-input outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring', tool === which && 'border-foreground/60 bg-secondary')}
    >
      <Icon className="size-3.5" aria-hidden />
    </button>
  )
  return (
    <div className="flex flex-col items-center gap-1">
      <div className="flex flex-wrap items-center gap-2 rounded-lg bg-card px-2.5 py-1.5 text-xs">
        {toolButton('brush', t('Brush (B)'), Brush)}
        {toolButton('erase', t('Erase (E)'), Eraser)}
        <label className="ml-1 flex items-center gap-2 text-muted-foreground">
          {t('Size')}<PageSlider label={t('Size')} min={4} max={300} value={[size]} onValueChange={([next]) => state().setSize(next)} className="w-[90px]" />
          <span className="w-12 tabular-nums">{size} {' '}{t('px')}</span>
        </label>
        <label className="flex items-center gap-2 text-muted-foreground">
          {t('Soft edge')}<PageSlider label={t('Soft edge')} min={0} max={100} value={[soft]} onValueChange={([next]) => state().setSoft(next)} className="w-[70px]" />
          <span className="w-6 tabular-nums">{soft}</span>
        </label>
        <label className="ml-1 flex items-center gap-1.5">
          <input type="checkbox" checked={show} onChange={(event) => state().setShowMask(event.target.checked)} className="accent-[hsl(var(--foreground))]" />
          {t('Show the mask')}</label>
        <button
          type="button"
          className={LINK}
          onClick={() => {
            const now = state()
            now.apply(withMask(now.stack, part.id, { invert: !part.mask.invert }))
          }}
        >
          {part.mask.invert ? t('Inverted') : t('Invert')}
        </button>
        <button type="button" className={LINK} onClick={onClear}>
          {t('Clear')}</button>
      </div>
      <span className="text-2xs text-muted-foreground">{t('Keys: B brush, E erase, [ ] size, M show mask, Ctrl+Z undo stroke.')}</span>
    </div>
  )
}
