import { Box, Brush, Copy, Eye, Hand, Layers, Move, ScanEye, Scissors, Smile, Spline, Waypoints } from 'lucide-react'

import { api } from '@/stations/fix/api'
import { Button } from '@/components/ui/button'
import { ToggleGroup, Tooltip } from '@/components/ui/controls'
import { cn } from '@/lib/utils'
import { arrive } from '@/lib/motion'
import {
  goOn,
  setShowing,
  setTool,
  showVariant,
  useStore,
} from '@/stations/fix/store'
import type { Showing, ToolId } from '@/stations/fix/types'
import { t } from '@/lib/i18n'

type Tool = { id: ToolId; name: string; about: string; key: string; icon: React.ReactNode }
/** The tools by what they are for: marking what is bad, drawing it anew, moving what is drawn. */
export const TOOL_GROUPS: { name: string; tools: Tool[] }[] = [
  { name: t('Mark'), tools: [
    { id: 'mask', name: t('Mask'), about: t('Paint over the bad area'), key: 'KeyM', icon: <Brush /> },
    { id: 'split', name: t('Separate fingers'), about: t('Part two fused fingers'), key: 'KeyS', icon: <Scissors /> },
  ] },
  { name: t('Hands and limbs'), tools: [
    { id: 'bones', name: t('Bones'), about: t('One stroke per finger, base to tip'), key: 'KeyB', icon: <Spline /> },
    { id: 'fan', name: t('Fan of five'), about: t('A whole hand or foot from one line'), key: 'KeyF', icon: <Hand /> },
    { id: 'model', name: t('3D model'), about: t('A posed hand or foot laid over the picture'), key: 'KeyR', icon: <Box /> },
  ] },
  { name: t('Face'), tools: [
    { id: 'eye', name: t('Eye'), about: t('Redraw an eye from its corners and iris'), key: 'KeyE', icon: <ScanEye /> },
    { id: 'teeth', name: t('Teeth'), about: t('Redraw the teeth of an open mouth'), key: 'KeyT', icon: <Smile /> },
  ] },
  { name: t('Copy and move'), tools: [
    { id: 'donor', name: t('Donor'), about: t('Copy a good fragment over a bad one'), key: 'KeyD', icon: <Copy /> },
    { id: 'move', name: t('Move'), about: t('Drag handles, select or pan'), key: 'KeyV', icon: <Move /> },
  ] },
]
export const TOOLS: Tool[] = TOOL_GROUPS.flatMap((group) => group.tools)

export function ToolRail() {
  const tool = useStore((s) => s.tool)
  return (
    <nav aria-label={t('Tools of Anatomy')} className="flex w-12 shrink-0 flex-col items-center gap-1 border-r bg-background py-2">
      {TOOL_GROUPS.map((group, place) => (
        <div key={group.name} role="group" aria-label={group.name} className={cn('flex flex-col items-center gap-1', place > 0 && 'border-t border-divider pt-1')}>
          {group.tools.map((item) => (
            <Tooltip key={item.id} side="right" content={<span className="block max-w-56"><b className="font-semibold">{item.name}</b> <kbd className="ml-1 rounded border px-1 text-2xs">{item.key.slice(3)}</kbd><br />{item.about}</span>}>
              <button
                type="button"
                aria-label={item.name}
                aria-pressed={tool === item.id}
                onClick={() => setTool(item.id)}
                className={cn(
                  'flex size-9 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring [&_svg]:size-[18px]',
                  tool === item.id && 'bg-selected text-selected-foreground shadow-elevation-1',
                )}
              >
                {item.icon}
              </button>
            </Tooltip>
          ))}
        </div>
      ))}
    </nav>
  )
}

/** The tool's own views of the picture, in the canvas bar: apart from the comparison of a result. */
export function Views() {
  const session = useStore((s) => s.session)
  const draft = useStore((s) => s.draft)
  const showing = useStore((s) => s.showing)
  if (!session) return null
  const views: { value: Showing; label: React.ReactNode; hint: string }[] = [
    { value: 'image', label: <><Eye /> {' '}{t('Image')}</>, hint: t('The picture as it is') },
    { value: 'draft', label: <><Brush /> {' '}{t('Draft')}</>, hint: t('What the model gets: the picture with the tools applied') },
    { value: 'levels', label: <><Layers /> {' '}{t('Strength')}</>, hint: t('How strongly each place may be repainted (white: most)') },
  ]
  if (draft?.guide) views.push({ value: 'guide', label: <><Waypoints /> {' '}{t('ControlNet')}</>, hint: t('What the ControlNet follows') })
  return (
    <ToggleGroup<Showing | ''>
      label={t('What the canvas shows')}
      // With a variant on show none of these is: the strip below says which one.
      value={showing === 'variant' ? '' : showing === 'draft' && !draft ? 'image' : showing}
      onValueChange={(value) => value && setShowing(value)}
      items={views}
    />
  )
}

export function VariantStrip() {
  const session = useStore((s) => s.session)
  const run = useStore((s) => s.run)
  const seed = useStore((s) => s.seed)
  if (!session || !run?.run) return null
  const expected = run.expected
  const variants = run.variants ?? []
  const bestShape = variants.reduce<number | null>(
    (best, v) => (v.asymmetry === null ? best : best === null ? v.asymmetry : Math.min(best, v.asymmetry)),
    null,
  )
  const waiting = Math.max(0, (run.count ?? 0) - (run.made ?? 0))
  return (
    <div className="flex h-36 shrink-0 items-stretch gap-2 overflow-x-auto border-t bg-background p-2">
      {(run.variants ?? []).map((variant) => {
        const right = expected !== null && expected !== undefined && variant.tips === expected
        return (
          <button
            key={variant.seed}
            type="button"
            onClick={() => showVariant(variant.seed)}
            className={cn(
              'relative h-full shrink-0 overflow-hidden rounded-md border-2 border-transparent',
              seed === variant.seed && 'border-chosen',
            )}
          >
            <img
              src={api.imageUrl(session.session, `variant-${variant.seed}`, variant.seed)}
              alt=""
              onLoad={(event) => arrive(event.currentTarget, `variant:${session.session}:${variant.seed}`)}
              className="h-full w-auto"
            />
            <span className="absolute left-1 top-1 rounded bg-background/85 px-1.5 text-2xs tabular-nums">{variant.seed}</span>
            {variant.asymmetry !== null && (
              <span
                className={cn(
                  'absolute bottom-1 left-1 rounded px-1.5 text-2xs font-medium tabular-nums',
                  variant.asymmetry === bestShape ? 'bg-chosen text-chosen-foreground' : 'bg-background/85',
                )}
                title={t('How unlike the two eyes, or a copy and its fragment, are (0: alike). A hint, not a judge.')}
              >
                {variant.asymmetry.toFixed(2)}
              </span>
            )}
            {variant.tips !== null && (
              <span
                className={cn('absolute bottom-1 left-1 flex items-center gap-1 rounded bg-background/85 px-1.5 text-2xs font-medium tabular-nums', right ? 'text-chosen' : 'text-muted-foreground')}
                title={expected !== null && expected !== undefined ? t('Fingertips found: {0} of {1}. A hint, not a judge.', variant.tips, expected) : t('Fingertips found: {0}. A hint, not a judge.', variant.tips)}
              >
                <Hand className="size-3" aria-hidden /> {expected ? `${variant.tips}/${expected}` : variant.tips}
              </span>
            )}
          </button>
        )
      })}
      {!run.done &&
        Array.from({ length: waiting }).map((_, i) => (
          <div key={i} className="flex aspect-square h-full shrink-0 items-center justify-center rounded-md border border-dashed text-xs text-muted-foreground">
            {i === 0 ? t('Working…') : ''}
          </div>
        ))}
      {run.done && seed !== null && (
        <div className="flex shrink-0 flex-col justify-center gap-2 pl-2">
          <Button size="sm" variant="secondary" onClick={() => void goOn()}>{t('Continue here')}</Button>
          <p className="max-w-48 text-2xs text-muted-foreground">{t('Continue fixing the chosen variant as the current picture.')}</p>
        </div>
      )}
    </div>
  )
}
