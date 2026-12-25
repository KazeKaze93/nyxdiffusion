import { LayoutDashboard } from 'lucide-react'
import type { CSSProperties } from 'react'

import { FIX_TOOLS, TOOL_GROUPS } from '@/components/FixPalette'
import { STATIONS } from '@/components/Rail'
import { REQUEST_GROUP, REQUEST_GROUPS, REQUEST_HALF, STATION_GROUP, TOOL_GROUP, columnsOf, shown, type LayoutName, type PlaceName, type StationId, type ToolId } from '@/lib/layout'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Setup } from '@/types'

import { names } from './names'

/* Drawings of the page beside its settings: what is shown, in its order, with its names. They are
 * drawings, not the page: nothing in them is pressed. */

const CELL = 'rounded-sm bg-secondary'

/** What the middle of the page is about in a layout: a batch, one picture, the frames of a comic
 * page, a plot with its axes, or a film over its line. */
function MiniWork({ kind }: { kind: LayoutName }) {
  const box = 'min-w-0 flex-1 p-1.5'
  if (kind === 'minimal') return <span className={cn(box, 'flex')}><span className={cn(CELL, 'flex-1 ring-1 ring-chosen')} /></span>
  if (kind === 'comics')
    return (
      <span className={cn(box, 'flex justify-center')}>
        <span className="grid w-[58px] grid-cols-2 grid-rows-[3fr_2fr_3fr] gap-[3px] rounded-sm bg-foreground/80 p-[3px]">
          <span className={cn(CELL, 'relative col-span-2')}><span className="absolute right-1 top-1 h-2 w-3.5 rounded-full bg-foreground/80" /></span>
          <span className={CELL} />
          <span className={CELL} />
          <span className={cn(CELL, 'relative col-span-2')}><span className="absolute bottom-1 left-1 h-2 w-4 rounded-full bg-foreground/80" /></span>
        </span>
      </span>
    )
  if (kind === 'research')
    return (
      <span className={cn(box, 'grid grid-cols-[6px_1fr_1fr_1fr] grid-rows-[4px_1fr_1fr_1fr] gap-[3px]')}>
        {Array.from({ length: 16 }, (_, index) => (
          <span key={index} className={cn(index === 0 ? '' : index < 4 || index % 4 === 0 ? 'rounded-sm bg-chosen/60' : CELL)} />
        ))}
      </span>
    )
  if (kind === 'video')
    return (
      <span className={cn(box, 'flex flex-col gap-1')}>
        <span className={cn(CELL, 'flex flex-1 items-center justify-center')}>
          <span className="border-y-[6px] border-l-[10px] border-y-transparent border-l-foreground/70" />
        </span>
        <span className="flex h-2.5 gap-[2px]">
          {Array.from({ length: 8 }, (_, index) => <span key={index} className={cn(CELL, 'flex-1', index === 2 && 'ring-1 ring-chosen')} />)}
        </span>
        <span className="h-[3px] rounded-sm bg-muted-foreground/40" />
      </span>
    )
  return (
    <span className={cn(box, 'grid grid-cols-2 content-start gap-1')}>
      {[0, 1, 2, 3].map((index) => (
        <span key={index} className={cn('h-[34px]', CELL, index === 1 && 'ring-1 ring-chosen')} />
      ))}
    </span>
  )
}

/** The page, small: its rail, its settings, its pictures and its panel. */
export function MiniWindow({ setup = null, kind = 'standard', className, style }: { setup?: Setup | null; kind?: LayoutName; className?: string; style?: CSSProperties }) {
  const stations = shown('stations', setup).length
  const fields = shown('request', setup).length
  const blocks = shown('compose', setup).length
  return (
    <span aria-hidden className={cn('flex h-24 w-full overflow-hidden rounded-md border bg-background', className)} style={style}>
      <span className="flex w-[13%] shrink-0 flex-col items-center gap-[3px] border-r bg-rail py-1.5">
        <span className="mb-0.5 size-1.5 rounded-full bg-primary" />
        {Array.from({ length: stations }, (_, index) => (
          <span key={index} className={cn('h-[3px] w-2.5 rounded-sm', index === 0 ? 'bg-foreground' : 'bg-faint')} />
        ))}
      </span>
      <MiniWork kind={kind} />
      <span className="flex w-[36%] shrink-0 flex-col gap-1 border-l bg-card p-1.5">
        {Array.from({ length: Math.min(4, Math.ceil(blocks / 2)) }, (_, index) => (
          <span key={index} className="h-1.5 rounded-sm bg-muted-foreground/40" />
        ))}
        <span className="mt-auto grid grid-cols-2 gap-[3px]">
          {Array.from({ length: Math.min(10, Math.ceil(fields / 2)) }, (_, index) => (
            <span key={index} className="h-1 rounded-sm bg-input/60" />
          ))}
        </span>
        <span className="h-2.5 rounded-sm bg-primary" />
      </span>
    </span>
  )
}

const BOX = 'rounded-lg border bg-card p-3 text-xs'
const Row = ({ label }: { label: string }) => <span className="flex h-7 items-center rounded-md border px-2 text-muted-foreground"><span className="truncate">{label}</span></span>

/** One place of the page as its settings leave it now. */
export function PlacePreview({ place, lit = '' }: { place: PlaceName; /** The part pointed at in the list. */ lit?: string }) {
  const LIT = 'rounded-[5px] bg-chosen-soft text-foreground'
  const setup = useStore((state) => state.options?.setup)
  const canMerge = useStore((state) => !!state.options?.merge?.can)
  const hasSounds = useStore((state) => (state.options?.audio?.models.length ?? 0) > 0)
  const hasShapes = useStore((state) => (state.options?.mesh?.models.length ?? 0) > 0)
  const named = names()
  const ids = shown(place, setup)
  const label = (id: string) => named[id]?.[0] ?? id
  if (place === 'stations') {
    const here = ids.filter((id) => (id !== 'merge' || canMerge) && (id !== 'audio' || hasSounds) && (id !== 'mesh' || hasShapes)) as StationId[]
    return (
      <div className="flex min-h-[620px] w-[84px] flex-col items-center gap-1 rounded-lg border bg-rail py-2">
        {(['path', 'beside', 'side'] as const).map((group, index) => (
          <div key={group} className={cn('flex flex-col items-center gap-1', group === 'side' && 'mt-auto')}>
            {index > 0 && group !== 'side' && <span className="my-1 h-px w-8 bg-divider" />}
            {here.filter((id) => STATION_GROUP[id] === group).map((id) => {
              const { icon: Icon } = STATIONS[id]
              return (
                <span key={id} data-preview={id} className={cn('flex w-[78px] flex-col items-center gap-0.5 text-center text-2xs text-muted-foreground', lit === id && LIT)}>
                  <Icon className="size-4" aria-hidden />
                  {label(id)}
                </span>
              )
            })}
          </div>
        ))}
        <span className="my-1 h-px w-8 bg-divider" />
        {[{ icon: LayoutDashboard, label: t('Layout') }, STATIONS.settings].map(({ icon: Icon, label: said }) => (
          <span key={said} className="flex w-[78px] flex-col items-center gap-0.5 text-center text-2xs text-muted-foreground">
            <Icon className="size-4" aria-hidden />
            {said}
          </span>
        ))}
      </div>
    )
  }
  if (place === 'fixTools')
    return (
      <div className="flex h-fit w-[180px] flex-col gap-2 rounded-lg border bg-card p-2">
          {TOOL_GROUPS.map(([group, caption]) => {
            const tools = ids.filter((id) => TOOL_GROUP[id as ToolId] === group) as ToolId[]
            return tools.length === 0 ? null : (
              <div key={group} className="flex flex-col gap-1">
                <span className="text-2xs text-faint">{caption}</span>
                {tools.map((id) => {
                  const { icon: Icon } = FIX_TOOLS[id]
                  return (
                    <span key={id} data-preview={id} className={cn('flex h-6 items-center gap-2 px-1 text-xs text-muted-foreground', lit === id && LIT)}>
                      <Icon className="size-3.5" aria-hidden />
                      <span className="truncate">{label(id)}</span>
                    </span>
                  )
                })}
              </div>
            )
          })}
      </div>
    )
  if (place === 'request') {
    const two = columnsOf('request', setup) === 2
    return (
      <div className={cn(BOX, 'flex flex-col gap-3')}>
        {REQUEST_GROUPS.map((group) => {
          const fields = ids.filter((id) => REQUEST_GROUP[id] === group)
          return fields.length === 0 ? null : (
            <div key={group} className={cn('grid gap-1.5', two && 'grid-cols-2')}>
              {fields.map((id) => (
                <span key={id} data-preview={id} className={cn(two && !REQUEST_HALF.includes(id) && 'col-span-2', lit === id && LIT)}>
                  <Row label={label(id)} />
                </span>
              ))}
            </div>
          )
        })}
      </div>
    )
  }
  return (
    <div className={cn(BOX, 'flex flex-col gap-1.5')}>
      {ids.map((id) => (
        <span key={id} data-preview={id} className={cn(lit === id && LIT)}>
          <Row label={label(id)} />
        </span>
      ))}
    </div>
  )
}
