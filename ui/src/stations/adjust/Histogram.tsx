import { useRef, type PointerEvent } from 'react'

import { cn } from '@/lib/utils'

import { useWords } from './controls'
import { GREY_RAMP, HISTOGRAM_FILLS as FILLS } from './Slider'
import { levelOf, withStep, type Channel, type Level, type Stack } from './stack'
import { useAdjust } from './store'
import { t } from '@/lib/i18n'

/* The histogram of the preview with the three level handles under it, and the output bar
 * (handoff 18 §4.4, Tone). As wide as the panel, the histogram 70 high. */

const WIDTH = 312
const HEIGHT = 70

/** The stack with one channel's levels changed. */
export function withLevel(stack: Stack, channel: Channel, changes: Partial<Level>): Stack {
  const level = { ...levelOf(stack, channel), ...changes }
  const channels = { ...((stack.steps.find((step) => step.op === 'levels')?.channels as Record<string, Level> | undefined) ?? {}), [channel]: level }
  return withStep(stack, 'levels', { channels })
}

/** Where the mid handle stands for a gamma: black + (white − black) · 0.5^gamma. */
export const midOf = (level: Level) => level.black + (level.white - level.black) * Math.pow(0.5, level.gamma)
const gammaAt = (level: Level, x: number) => {
  const t = Math.min(0.999, Math.max(0.001, (x - level.black) / Math.max(1, level.white - level.black)))
  return Math.round(Math.min(9.99, Math.max(0.1, Math.log(t) / Math.log(0.5))) * 100) / 100
}

function path(bins: Uint32Array, top: number) {
  // 256 bins over 312 px; the tallest at the top, square-rooted so small counts still show.
  const points: string[] = [`M0 ${HEIGHT}`]
  for (let bin = 0; bin < 256; bin += 1) {
    const x = (bin / 255) * WIDTH
    const y = HEIGHT - (Math.sqrt(bins[bin]) / top) * HEIGHT
    points.push(`L${x.toFixed(1)} ${y.toFixed(1)}`)
  }
  points.push(`L${WIDTH} ${HEIGHT}Z`)
  return points.join('')
}

type Handle = 'black' | 'mid' | 'white' | 'out_black' | 'out_white'

/** Drag of a handle along a 0..255 bar. */
function useHandles(channel: Channel) {
  const bar = useRef<HTMLDivElement | null>(null)
  const held = useRef<Handle | null>(null)
  const valueAt = (event: PointerEvent) => {
    const box = bar.current?.getBoundingClientRect()
    if (!box) return 0
    return Math.round(Math.min(255, Math.max(0, ((event.clientX - box.left) / box.width) * 255)))
  }
  const set = (handle: Handle, value: number) => {
    const { stack, live } = useAdjust.getState()
    const level = levelOf(stack, channel)
    let changes: Partial<Level>
    if (handle === 'black') changes = { black: Math.min(value, level.white - 2, 253) }
    else if (handle === 'white') changes = { white: Math.max(value, level.black + 2, 2) }
    else if (handle === 'mid') changes = { gamma: gammaAt(level, value) }
    else changes = { [handle]: value }
    live(withLevel(stack, channel, changes))
  }
  const start = (handle: Handle) => (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    held.current = handle
    bar.current?.setPointerCapture(event.pointerId)
    useAdjust.getState().begin()
  }
  const barEvents = {
    onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
      if (held.current) set(held.current, valueAt(event))
    },
    onPointerUp: () => {
      if (!held.current) return
      held.current = null
      useAdjust.getState().end()
    },
  }
  return { bar, start, barEvents }
}

const Knob = ({ at, shade, onPointerDown, label }: { at: number; shade: 'black' | 'grey' | 'white'; onPointerDown: (event: PointerEvent<HTMLElement>) => void; label: string }) => (
  <button
    type="button"
    aria-label={label}
    title={label}
    onPointerDown={onPointerDown}
    className="absolute top-0 -ml-[6px] h-0 w-0 cursor-ew-resize touch-none border-x-[6px] border-b-[9px] border-x-transparent outline-none"
    style={{
      left: `${(at / 255) * 100}%`,
      borderBottomColor: shade === 'black' ? 'hsl(var(--canvas))' : shade === 'white' ? 'hsl(var(--foreground))' : 'hsl(var(--muted-foreground))',
      filter: 'drop-shadow(0 0 1px hsl(var(--foreground) / .8))',
    }}
  />
)

export function Histogram() {
  const histogram = useAdjust((state) => state.histogram)
  const channel = useAdjust((state) => state.channel)
  const stack = useAdjust((state) => state.stack)
  const level = levelOf(stack, channel)
  const { bar, start, barEvents } = useHandles(channel)
  const words = {
    black: useWords('levels', 'black'),
    gamma: useWords('levels', 'gamma'),
    white: useWords('levels', 'white'),
  }
  const shown = channel === 'all' ? (['r', 'g', 'b'] as const) : ([channel] as const)
  let top = 1
  if (histogram) for (const name of shown) for (let bin = 1; bin < 255; bin += 1) top = Math.max(top, Math.sqrt(histogram[name][bin]))

  return (
    <div className="flex flex-col gap-1">
      <svg height={HEIGHT} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" className="block w-full rounded bg-background" aria-label={t('Histogram of the preview')}>
        {histogram && shown.map((name) => <path key={name} d={path(histogram[name], top)} fill={FILLS[name]} />)}
      </svg>
      <div ref={bar} {...barEvents} className="relative h-[10px] w-full touch-none">
        <Knob at={level.black} shade="black" label={t('Black: {0}', words.black?.summary ?? '')} onPointerDown={start('black')} />
        <Knob at={midOf(level)} shade="grey" label={t('Midtones: {0}', words.gamma?.summary ?? '')} onPointerDown={start('mid')} />
        <Knob at={level.white} shade="white" label={t('White: {0}', words.white?.summary ?? '')} onPointerDown={start('white')} />
      </div>
      <p className="text-2xs tabular-nums text-muted-foreground">
        {t('In')}{' '}{level.black} · {level.gamma.toFixed(2)} · {level.white}
      </p>
    </div>
  )
}

/** `Out`: the black-to-white bar with two handles, and `Auto`. */
export function OutRow({ onAuto, autoBusy }: { onAuto: () => void; autoBusy: boolean }) {
  const channel = useAdjust((state) => state.channel)
  const stack = useAdjust((state) => state.stack)
  const level = levelOf(stack, channel)
  const { bar, start, barEvents } = useHandles(channel)
  const auto = useWords('levels', 'auto')
  const outWords = useWords('levels', 'out_black')
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="w-7 text-muted-foreground" title={outWords?.summary}>
        {t('Out')}</span>
      <span className="w-6 text-right tabular-nums text-muted-foreground">{level.out_black}</span>
      <div ref={bar} {...barEvents} className="relative h-4 min-w-0 flex-1 touch-none">
        <span className="absolute inset-x-0 top-0 h-[5px] rounded-sm" style={{ background: GREY_RAMP }} />
        <span className="absolute inset-x-0 top-[6px]">
          <Knob at={level.out_black} shade="black" label={t('Output black')} onPointerDown={start('out_black')} />
          <Knob at={level.out_white} shade="white" label={t('Output white')} onPointerDown={start('out_white')} />
        </span>
      </div>
      <span className="w-6 tabular-nums text-muted-foreground">{level.out_white}</span>
      <button
        type="button"
        onClick={onAuto}
        disabled={autoBusy}
        title={auto ? [auto.summary, auto.use].filter(Boolean).join(' ') : undefined}
        className={cn('h-[26px] rounded-md border border-input px-2.5 text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground')}
      >
        {t('Auto')}</button>
    </div>
  )
}
