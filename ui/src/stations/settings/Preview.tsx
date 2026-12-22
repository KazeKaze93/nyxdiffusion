import { Image as Picture } from 'lucide-react'
import type { CSSProperties } from 'react'

import { FIX_TOOLS, TOOL_GROUPS } from '@/components/FixPalette'
import { STATIONS } from '@/components/Rail'
import { REQUEST_GROUP, REQUEST_GROUPS, REQUEST_HALF, STATION_GROUP, TOOL_GROUP, columnsOf, shown, type PlaceName, type StationId, type ToolId } from '@/lib/layout'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Setup } from '@/types'

import { names } from './names'

/* Drawings of the page beside its settings: what is shown, in its order, with its names. They are
 * drawings, not the page: nothing in them is pressed. */

/** The page, small: its rail, its settings, its pictures and its panel. */
export function MiniWindow({ setup = null, className, style }: { setup?: Setup | null; className?: string; style?: CSSProperties }) {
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
      <span className="grid flex-1 grid-cols-2 content-start gap-1 p-1.5">
        {[0, 1, 2, 3].map((index) => (
          <span key={index} className={cn('h-[34px] rounded-sm bg-secondary', index === 1 && 'ring-1 ring-chosen')} />
        ))}
      </span>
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
export function PlacePreview({ place }: { place: PlaceName }) {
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
      <div className="flex w-[84px] flex-col items-center gap-1 rounded-lg border bg-rail py-2">
        {(['path', 'beside', 'side'] as const).map((group, index) => (
          <div key={group} className="flex flex-col items-center gap-1">
            {index > 0 && <span className="my-1 h-px w-8 bg-divider" />}
            {here.filter((id) => STATION_GROUP[id] === group).map((id) => {
              const { icon: Icon } = STATIONS[id]
              return (
                <span key={id} data-preview={id} className="flex w-[78px] flex-col items-center gap-0.5 text-center text-2xs text-muted-foreground">
                  <Icon className="size-4" aria-hidden />
                  {label(id)}
                </span>
              )
            })}
          </div>
        ))}
      </div>
    )
  }
  if (place === 'fixTools')
    return (
      <div className="flex h-fit w-full overflow-hidden rounded-lg border">
        <div className="flex w-[148px] shrink-0 flex-col gap-2 border-r bg-card p-2">
          {TOOL_GROUPS.map(([group, caption]) => {
            const tools = ids.filter((id) => TOOL_GROUP[id as ToolId] === group) as ToolId[]
            return tools.length === 0 ? null : (
              <div key={group} className="flex flex-col gap-1">
                <span className="text-2xs text-faint">{caption}</span>
                {tools.map((id) => {
                  const { icon: Icon } = FIX_TOOLS[id]
                  return (
                    <span key={id} data-preview={id} className="flex h-6 items-center gap-2 text-xs text-muted-foreground">
                      <Icon className="size-3.5" aria-hidden />
                      <span className="truncate">{label(id)}</span>
                    </span>
                  )
                })}
              </div>
            )
          })}
        </div>
        <span className="flex flex-1 items-center justify-center bg-canvas">
          <Picture className="size-8 text-faint" strokeWidth={1.25} aria-hidden />
        </span>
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
                <span key={id} data-preview={id} className={cn(two && !REQUEST_HALF.includes(id) && 'col-span-2')}>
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
        <span key={id} data-preview={id}>
          <Row label={label(id)} />
        </span>
      ))}
    </div>
  )
}
