import { Box, Brush, Copy, Eye, Hand, Layers, Move, ScanEye, Scissors, Smile, Spline, Trash2, Waypoints } from 'lucide-react'

import { api } from '@/stations/fix/api'
import { Button } from '@/components/ui/button'
import { ToggleGroup, Tooltip } from '@/components/ui/controls'
import { cn } from '@/lib/utils'
import { arrive } from '@/lib/motion'
import {
  clearMarks,
  goOn,
  setShowing,
  setTool,
  showVariant,
  undoImage,
  useStore,
} from '@/stations/fix/store'
import type { Showing, ToolId } from '@/stations/fix/types'
import { t } from '@/lib/i18n'

export const TOOLS: { id: ToolId; label: string; key: string; icon: React.ReactNode }[] = [
  { id: 'mask', label: t('Mask: paint over the bad area'), key: 'KeyM', icon: <Brush /> },
  { id: 'bones', label: t('Bones: one stroke per finger, base to tip'), key: 'KeyB', icon: <Spline /> },
  { id: 'fan', label: t('Fan of five: a whole hand or foot from one line'), key: 'KeyF', icon: <Hand /> },
  { id: 'split', label: t('Split: part two fused fingers'), key: 'KeyS', icon: <Scissors /> },
  { id: 'donor', label: t('Donor: copy a good fragment over a bad one'), key: 'KeyD', icon: <Copy /> },
  { id: 'eye', label: t('Eye: redraw an eye from its corners and iris'), key: 'KeyE', icon: <ScanEye /> },
  { id: 'teeth', label: t('Teeth: redraw the teeth of an open mouth'), key: 'KeyT', icon: <Smile /> },
  { id: 'model', label: t('3D: a posed hand or foot laid over the picture'), key: 'KeyR', icon: <Box /> },
  { id: 'move', label: t('Move: drag handles, select or pan'), key: 'KeyV', icon: <Move /> },
]

export function ToolRail() {
  const tool = useStore((s) => s.tool)
  return (
    <nav className="flex w-12 shrink-0 flex-col items-center gap-1 border-r bg-background py-2">
      {TOOLS.map((item) => (
        <Tooltip key={item.id} content={`${item.label} (${item.key.slice(3)})`} side="right">
          <button
            type="button"
            onClick={() => setTool(item.id)}
            className={cn(
              'flex size-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground [&_svg]:size-[18px]',
              tool === item.id && 'bg-secondary text-foreground ring-1 ring-primary/60',
            )}
          >
            {item.icon}
          </button>
        </Tooltip>
      ))}
    </nav>
  )
}

export function TopBar() {
  const session = useStore((s) => s.session)
  const draft = useStore((s) => s.draft)
  const showing = useStore((s) => s.showing)
  const past = useStore((s) => s.past)
  const embedded = useStore((s) => s.embedded)
  const seed = useStore((s) => s.seed)

  const views: { value: Showing; label: React.ReactNode; hint: string }[] = [
    { value: 'image', label: <><Eye /> {' '}{t('Image')}</>, hint: t('The picture as it is') },
    { value: 'draft', label: <><Brush /> {' '}{t('Draft')}</>, hint: t('What the model gets: the picture with the tools applied') },
    { value: 'levels', label: <><Layers /> {' '}{t('Strength')}</>, hint: t('How strongly each place may be repainted (white: most)') },
  ]
  if (draft?.guide) views.push({ value: 'guide', label: <><Waypoints /> {' '}{t('ControlNet')}</>, hint: t('What the ControlNet follows') })
  if (seed !== null) views.push({ value: 'variant', label: t('Variant {0}', seed), hint: t('The variant chosen below') })

  return (
    // In NyxDiffusion the name, the seed, undo and redo, Keep and Close are in the top bar of the page.
    <header className="flex h-10 shrink-0 items-center gap-2 border-b bg-background px-3">
      {session && (
        <ToggleGroup<Showing>
          value={showing === 'draft' && !draft ? 'image' : showing}
          onValueChange={(value) => (value === 'variant' && seed !== null ? showVariant(seed) : setShowing(value))}
          items={views}
        />
      )}
      <div className="flex-1" />
      <Tooltip content="Clear all marks">
        <Button size="icon-sm" variant="ghost" disabled={!past.length && !session} onClick={clearMarks}><Trash2 /></Button>
      </Tooltip>
      {session && session.history > 0 && (
        <Button size="sm" variant="ghost" onClick={() => void undoImage()}>{t('Undo image')}</Button>
      )}
      {!embedded && seed !== null && (
        <Button size="sm" variant="secondary" onClick={() => void goOn()}>{t('Continue here')}</Button>
      )}
    </header>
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
              seed === variant.seed && 'border-primary',
            )}
          >
            <img
              src={api.imageUrl(session.session, `variant-${variant.seed}`, variant.seed)}
              alt=""
              onLoad={(event) => arrive(event.currentTarget, `variant:${session.session}:${variant.seed}`)}
              className="h-full w-auto"
            />
            <span className="absolute left-1 top-1 rounded bg-background/85 px-1.5 text-[11px] tabular-nums">{variant.seed}</span>
            {variant.asymmetry !== null && (
              <span
                className={cn(
                  'absolute bottom-1 left-1 rounded px-1.5 text-[11px] font-medium tabular-nums',
                  variant.asymmetry === bestShape ? 'bg-chosen text-black' : 'bg-background/85',
                )}
                title={t('How unlike the two eyes, or a copy and its fragment, are (0: alike). A hint, not a judge.')}
              >
                {variant.asymmetry.toFixed(2)}
              </span>
            )}
            {variant.tips !== null && (
              <span
                className={cn('absolute bottom-1 left-1 rounded px-1.5 text-[11px] font-medium', right ? 'bg-chosen text-black' : 'bg-warning text-black')}
                title={t('Tips counted in the fixed area: a hint, not a judge')}
              >
                {t('{0} {0|tip|tips}', variant.tips)}
              </span>
            )}
          </button>
        )
      })}
      {!run.done &&
        Array.from({ length: waiting }).map((_, i) => (
          <div key={i} className="flex aspect-square h-full shrink-0 items-center justify-center rounded-md border border-dashed text-xs text-muted-foreground">
            {i === 0 ? 'working…' : ''}
          </div>
        ))}
      {run.done && seed !== null && (
        <div className="flex shrink-0 flex-col justify-center gap-2 pl-2">
          <Button size="sm" variant="secondary" onClick={() => void goOn()}>{t('Continue here')}</Button>
          <p className="max-w-48 text-[11px] text-muted-foreground">{t('Continue fixing the chosen variant as the current picture.')}</p>
        </div>
      )}
    </div>
  )
}
