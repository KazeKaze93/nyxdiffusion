import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { ArrowLeft, ChevronDown, Columns2, Plus, Rows2 } from 'lucide-react'

import { HintScope, HintStrip, Hinted } from '@/components/Hint'
import { SliderField } from '@/components/ui/controls'
import {
  DIT,
  FLOOR,
  MAX_WORDS,
  MOST_PARTS,
  equalShares,
  familyName,
  isEqual,
  newRegions,
  partNames,
  partProblem,
  percents,
  regionColor,
  splitLine,
} from '@/lib/regions'
import { cn } from '@/lib/utils'
import { GOING_ON, familyOf, useStore } from '@/store'
import type { Regions } from '@/types'

/* Regions on Compose (handoff 15a §4): the `Regions` block of the request panel, and the
 * editor that opens over the card grid as a guide does. Everything applies at once. */

const QUIET =
  'inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-md border border-input px-2 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-50'
const CHIP =
  'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-50'
const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/60'

/** A part's number in a round badge of its colour. */
function Badge({ index, size = 20 }: { index: number; size?: number }) {
  return (
    <span
      aria-hidden
      className="flex shrink-0 items-center justify-center rounded-full font-bold leading-none tabular-nums text-[hsl(var(--canvas))]"
      style={{ width: size, height: size, background: regionColor(index), fontSize: size >= 20 ? 12 : 9 }}
    >
      {index + 1}
    </span>
  )
}

/** The split as a small picture: one band per part in its colour. */
function SplitPicture({ regions }: { regions: Regions }) {
  const shares = percents(regions.ratios)
  return (
    <span
      aria-hidden
      className={cn('flex h-[34px] w-[44px] shrink-0 gap-[2px] overflow-hidden rounded-[4px] border border-border', !regions.across && 'flex-col')}
    >
      {shares.map((share, index) => (
        <span
          key={index}
          style={{
            flexGrow: share,
            flexBasis: 0,
            background: regionColor(index, 0.35),
            [regions.across ? 'borderTop' : 'borderLeft']: `2px solid ${regionColor(index)}`,
          }}
        />
      ))}
    </span>
  )
}

/** Whether the request holds a reference that does not go with regions. */
const otherRefs = (refs: { kind: string }[]) => refs.some((pick) => pick.kind !== 'pose')

/** The `Regions` block of the request panel, after the guides. */
export function RegionsBlock({ open, onOpen }: { open: boolean; onOpen: () => void }) {
  const regions = useStore((state) => state.request?.regions)
  const refs = useStore((state) => state.request?.refs ?? [])
  const goingOn = useStore((state) => !!state.request?.switch)
  const { setRegions, takeRegionsOff } = useStore.getState()
  if (!regions) {
    const blocked = otherRefs(refs) || goingOn
    return (
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>
            Regions <span className="ml-0.5">off</span>
          </span>
          <button
            type="button"
            className={cn(QUIET, 'ml-auto text-foreground')}
            disabled={blocked}
            onClick={() => {
              setRegions(newRegions())
              onOpen()
            }}
          >
            <Columns2 className="size-3.5" aria-hidden />
            Split the frame
          </button>
        </div>
        <p className="text-xs leading-snug text-muted-foreground">
          {goingOn
            ? GOING_ON
            : blocked
            ? 'Regions go with a Pose reference only. Take out the Character or Style reference first.'
            : 'One set of words for the whole frame. Split it to give two to four characters words of their own.'}
        </p>
      </div>
    )
  }
  const count = regions.prompts.length
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs text-muted-foreground">
        Regions{' '}
        <span className="tabular-nums text-foreground">
          {count} of {MOST_PARTS}
        </span>
      </span>
      <div className={cn('flex items-center gap-2 rounded-lg border bg-background p-1.5', open ? 'border-foreground/60' : 'border-border')}>
        <button
          type="button"
          onClick={onOpen}
          aria-label={`Open the regions: ${splitLine(regions)}`}
          className="flex min-w-0 flex-1 items-center gap-2 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <SplitPicture regions={regions} />
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-[13px] font-semibold tabular-nums">{splitLine(regions)}</span>
            <span className="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap text-xs text-muted-foreground">
              {regions.prompts.map((words, index) => (
                <span key={index} className="flex min-w-0 shrink items-center gap-1">
                  <Badge index={index} size={14} />
                  <span className="truncate">{words.trim() || 'no words'}</span>
                </span>
              ))}
            </span>
          </span>
        </button>
        <button
          type="button"
          aria-label="Take the regions off"
          title="Take the regions off: one set of words for the whole frame"
          onClick={takeRegionsOff}
          className="size-7 shrink-0 rounded text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          ×
        </button>
        <button
          type="button"
          aria-label="Open the regions"
          onClick={onOpen}
          className="flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <ChevronDown className="size-4" aria-hidden />
        </button>
      </div>
    </div>
  )
}

/** The size of an element, followed as it changes. */
function useBox<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [box, setBox] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => setBox({ width: entry.contentRect.width, height: entry.contentRect.height }))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return [ref, box] as const
}

/** The regions open in the middle column: the frame with its parts at the left, each part's
 * words in a column at the right. Every change applies at once; there is no Apply. */
export function RegionEditor({ onBack }: { onBack: () => void }) {
  const regions = useStore((state) => state.request?.regions)
  const width = useStore((state) => state.request?.width ?? 1)
  const height = useStore((state) => state.request?.height ?? 1)
  const family = useStore((state) => familyOf(state))
  const sampling = useStore((state) => state.request?.sampling)
  const fields = useStore((state) => state.options?.descriptions?.fields)
  const { setRegions } = useStore.getState()
  const [area, box] = useBox<HTMLDivElement>()
  const frame = useRef<HTMLDivElement>(null)
  const words = useRef<(HTMLTextAreaElement | null)[]>([])
  const [dragging, setDragging] = useState<number | null>(null)
  // The grip being dragged, read by the pointer's moves before the page has drawn it.
  const drag = useRef<number | null>(null)
  const [againstOpen, setAgainstOpen] = useState<boolean[]>([])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return target.blur()
      onBack()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onBack])

  // The regions taken off while open (`Clear`, `×`): the cards come back.
  useEffect(() => {
    if (!regions) onBack()
  }, [regions, onBack])

  if (!regions) return null
  const count = regions.prompts.length
  const shares = percents(regions.ratios)
  const names = partNames(count, regions.across)
  const dit = DIT.has(family)
  const change = (changes: Partial<Regions>) => setRegions({ ...regions, ratios: shares, ...changes })
  const setPart = (index: number, key: 'prompts' | 'negatives', text: string) =>
    change({ [key]: regions[key].map((value, place) => (place === index ? text : value)) })

  const setCount = (next: number) => {
    if (next === count) return
    if (next > count) {
      const added = next - count
      return change({
        prompts: [...regions.prompts, ...Array(added).fill('')],
        negatives: [...regions.negatives, ...Array(added).fill('')],
        ratios: equalShares(next),
      })
    }
    const before = regions
    const gone = Array.from({ length: count - next }, (_, offset) => next + offset).filter(
      (index) => regions.prompts[index]?.trim() || regions.negatives[index]?.trim(),
    )
    // As going up: the parts that stay share the frame equally.
    change({ prompts: regions.prompts.slice(0, next), negatives: regions.negatives.slice(0, next), ratios: equalShares(next) })
    if (gone.length) {
      const notice = gone.length === 1 ? `Part ${gone[0] + 1} taken out.` : `Parts ${gone.map((index) => index + 1).join(' and ')} taken out.`
      useStore.setState({
        error: '',
        notice,
        noticeUndo: { notice, run: () => useStore.setState({ request: { ...useStore.getState().request!, regions: before }, notice: '', noticeUndo: null }) },
      })
    }
  }

  // The frame: the request's shape, as large as the room allows.
  const ratio = width / height
  const frameWidth = Math.max(0, Math.min(box.width, box.height * ratio))
  const frameHeight = frameWidth / ratio

  /** A grip dragged: the share between the two parts beside it moves, in whole percents, none under the floor. */
  const onGripDown = (index: number) => (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = index
    setDragging(index)
  }
  const onGripMove = (index: number) => (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current !== index || !frame.current) return
    const rect = frame.current.getBoundingClientRect()
    const along = regions.across ? (event.clientX - rect.left) / rect.width : (event.clientY - rect.top) / rect.height
    const start = shares.slice(0, index).reduce((sum, value) => sum + value, 0)
    const pair = shares[index] + shares[index + 1]
    const first = Math.min(pair - FLOOR, Math.max(FLOOR, Math.round(along * 100) - start))
    if (first === shares[index]) return
    const next = [...shares]
    next[index] = first
    next[index + 1] = pair - first
    change({ ratios: next })
  }
  const onGripUp = () => {
    drag.current = null
    setDragging(null)
  }

  let offset = 0
  const bands = shares.map((share, index) => {
    const from = offset
    offset += share
    return { index, from, share }
  })

  const strength = regions.strength ?? 0
  const bound = regions.bound ?? 0
  const until = regions.until ?? 0.4

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex h-[30px] shrink-0 items-center gap-3 px-4 pt-[10px]">
        <button type="button" onClick={onBack} className={QUIET}>
          <ArrowLeft className="size-3.5" aria-hidden />
          Back to the cards
        </button>
        <span className="shrink-0 text-sm font-bold tabular-nums">Regions · {count} parts</span>
        <span className="min-w-0 truncate text-xs text-muted-foreground">
          your own words and the cards speak for the whole frame; each part adds words of its own · everything applies at once
        </span>
      </div>
      <div className="flex min-h-0 flex-1 gap-4 p-4">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-[10px]">
          <div role="toolbar" aria-label="How the frame is split" className="flex shrink-0 flex-wrap items-center gap-2">
            {([true, false] as const).map((across) => {
              const on = regions.across === across
              const Icon = across ? Columns2 : Rows2
              return (
                <button
                  key={String(across)}
                  type="button"
                  aria-pressed={on}
                  onClick={() => change({ across })}
                  className={cn(CHIP, on ? 'border-foreground/60 bg-secondary font-semibold text-foreground' : 'border-input text-muted-foreground hover:bg-accent hover:text-foreground')}
                >
                  <Icon className="size-3.5" aria-hidden />
                  {across ? 'Side by side' : 'One above the other'}
                </button>
              )
            })}
            <span aria-hidden className="mx-1 h-5 w-px bg-border" />
            <span className="text-xs text-muted-foreground">Parts</span>
            {[2, 3, 4].map((number) => (
              <button
                key={number}
                type="button"
                aria-pressed={count === number}
                aria-label={`${number} parts`}
                onClick={() => setCount(number)}
                className={cn(
                  CHIP,
                  'w-7 justify-center px-0 tabular-nums',
                  count === number ? 'border-foreground/60 bg-secondary font-semibold text-foreground' : 'border-input text-muted-foreground hover:bg-accent hover:text-foreground',
                )}
              >
                {number}
              </button>
            ))}
            <span aria-hidden className="mx-1 h-5 w-px bg-border" />
            <button
              type="button"
              disabled={isEqual(shares)}
              onClick={() => change({ ratios: equalShares(count) })}
              className={cn(CHIP, 'border-input text-foreground hover:bg-accent')}
            >
              Make them equal
            </button>
          </div>
          <div ref={area} className="min-h-0 flex-1">
            <div
              ref={frame}
              className={cn('relative overflow-hidden rounded-[6px] border border-border bg-canvas', dragging !== null && (regions.across ? 'cursor-ew-resize' : 'cursor-ns-resize'))}
              style={{ width: frameWidth, height: frameHeight }}
            >
              {bands.map(({ index, from, share }) => (
                <button
                  key={index}
                  type="button"
                  tabIndex={-1}
                  aria-label={`${names[index]} part: write its words`}
                  onClick={() => words.current[index]?.focus()}
                  className="absolute flex items-center justify-center overflow-hidden outline-none"
                  style={{
                    ...(regions.across
                      ? { left: `${from}%`, width: `${share}%`, top: 0, bottom: 0, borderTop: `3px solid ${regionColor(index)}` }
                      : { top: `${from}%`, height: `${share}%`, left: 0, right: 0, borderLeft: `3px solid ${regionColor(index)}` }),
                    background: regionColor(index, 0.1),
                  }}
                >
                  <span className="absolute left-[10px] top-[10px]">
                    <Badge index={index} />
                  </span>
                  <span className="line-clamp-6 max-h-full overflow-hidden px-6 text-center text-[13px] leading-snug text-foreground/55">
                    {regions.prompts[index]}
                  </span>
                </button>
              ))}
              {bands.slice(1).map(({ index, from }) => {
                const grip = index - 1
                return (
                  <div
                    key={`grip-${grip}`}
                    role="separator"
                    aria-orientation={regions.across ? 'vertical' : 'horizontal'}
                    aria-valuenow={shares[grip]}
                    aria-label={`Between part ${grip + 1} and part ${grip + 2}`}
                    onPointerDown={onGripDown(grip)}
                    onPointerMove={onGripMove(grip)}
                    onPointerUp={onGripUp}
                    onPointerCancel={onGripUp}
                    className={cn('absolute z-10 flex touch-none items-center justify-center', regions.across ? 'cursor-ew-resize' : 'cursor-ns-resize')}
                    style={
                      regions.across
                        ? { left: `calc(${from}% - 6px)`, width: 12, top: 0, bottom: 0 }
                        : { top: `calc(${from}% - 6px)`, height: 12, left: 0, right: 0 }
                    }
                  >
                    <span aria-hidden className={cn('absolute bg-foreground/70', regions.across ? 'inset-y-0 left-[5px] w-[2px]' : 'inset-x-0 top-[5px] h-[2px]')} />
                    <span
                      aria-hidden
                      className="relative rounded-[3px] bg-foreground ring-2 ring-[hsl(var(--canvas))]"
                      style={regions.across ? { width: 10, height: 44 } : { width: 44, height: 10 }}
                    />
                    <span
                      className={cn(
                        'pointer-events-none absolute whitespace-nowrap rounded bg-[hsl(var(--canvas)/0.85)] px-1.5 py-0.5 text-xs tabular-nums',
                        regions.across ? 'top-[calc(50%-48px)] -translate-y-full' : 'left-[calc(50%+30px)]',
                      )}
                    >
                      {shares[grip]} : {shares[grip + 1]}
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
          <p className="shrink-0 text-xs text-muted-foreground">
            Drag the line between the parts to change their shares. The frame has the request’s shape, {width} × {height}.
          </p>
        </div>
        <HintScope>
        <div className="flex w-[300px] shrink-0 flex-col">
        <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
          {regions.prompts.map((text, index) => {
            const problem = partProblem(regions, index, family, sampling)
            const against = regions.negatives[index] ?? ''
            const showAgainst = againstOpen[index] || !!against
            return (
              <div
                key={index}
                className={cn('relative flex flex-col gap-1.5 overflow-hidden rounded-lg border bg-background p-2 pl-3', !text.trim() ? 'border-destructive' : 'border-border')}
              >
                <span aria-hidden className="absolute inset-y-0 left-0 w-[3px]" style={{ background: regionColor(index) }} />
                <div className="flex items-center gap-2">
                  <Badge index={index} />
                  <span className="text-[13px] font-bold">{names[index]}</span>
                  <span className="text-xs tabular-nums text-muted-foreground">{shares[index]}%</span>
                </div>
                <Hinted hint={{ name: `${names[index]}: its words`, entry: /<lora:/i.test(text) ? fields?.region_lora : fields?.regions }}>
                <textarea
                  ref={(element) => {
                    words.current[index] = element
                  }}
                  rows={3}
                  aria-label={`Words of part ${index + 1}, ${names[index]}`}
                  maxLength={MAX_WORDS}
                  className={AREA}
                  value={text}
                  spellCheck={false}
                  placeholder="Who is here: hair, eyes, clothes"
                  onChange={(event) => setPart(index, 'prompts', event.target.value)}
                />
                </Hinted>
                {problem && <p className="text-xs leading-snug text-destructive">{problem}</p>}
                {showAgainst ? (
                  <Hinted hint={{ name: 'Not in this part', entry: fields?.region_negative }}>
                  <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                    Not in this part
                    <textarea
                      rows={1}
                      maxLength={MAX_WORDS}
                      className={AREA}
                      value={against}
                      spellCheck={false}
                      onChange={(event) => setPart(index, 'negatives', event.target.value)}
                    />
                  </label>
                  </Hinted>
                ) : (
                  <button
                    type="button"
                    onClick={() => setAgainstOpen((now) => Object.assign([...now], { [index]: true }))}
                    className="inline-flex items-center gap-1 self-start rounded text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
                  >
                    <Plus className="size-3.5" aria-hidden />
                    Words this part must not have
                  </button>
                )}
              </div>
            )
          })}
          <hr className="border-border" />
          <Hinted className="flex flex-col gap-1" hint={{ name: 'How firmly each part holds', value: strength.toFixed(2), entry: fields?.region_strength }}>
            <SliderField
              label="How firmly each part holds"
              value={strength}
              min={0}
              max={2}
              step={0.05}
              format={(value) => value.toFixed(2)}
              onChange={(value) => change({ strength: value })}
            />
            <p className="text-xs leading-snug text-muted-foreground">Against the whole frame’s words inside it. 0 is usually right.</p>
          </Hinted>
          {dit ? (
            <p className="text-xs leading-snug text-muted-foreground">Keeping the parts apart is not used with {familyName(family)} models.</p>
          ) : (
            <>
              <Hinted className="flex flex-col gap-1" hint={{ name: 'Keep the parts apart', value: bound.toFixed(1), entry: fields?.region_bound }}>
                <SliderField
                  label="Keep the parts apart"
                  value={bound}
                  min={0}
                  max={10}
                  step={0.5}
                  format={(value) => value.toFixed(1)}
                  onChange={(value) => change({ bound: value })}
                />
                <p className="text-xs leading-snug text-muted-foreground">
                  {bound > 0 ? 'Above about 2 it can make panels and extra people.' : 'Off. Strong values made panels and extra people.'}
                </p>
              </Hinted>
              {bound > 0 && (
                <Hinted hint={{ name: 'For how much of the steps', value: `${Math.round(until * 100)}%`, entry: fields?.region_bound }}>
                <SliderField
                  label="For how much of the steps"
                  value={until}
                  min={0}
                  max={1}
                  step={0.05}
                  format={(value) => `${Math.round(value * 100)}%`}
                  onChange={(value) => change({ until: value })}
                />
                </Hinted>
              )}
            </>
          )}
        </div>
        <HintStrip />
        </div>
        </HintScope>
      </div>
    </div>
  )
}
