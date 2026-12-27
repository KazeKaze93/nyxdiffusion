import { useEffect, useMemo, useRef, useState } from 'react'
import { Dialog } from 'radix-ui'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { SliderField, SwitchField, ToggleGroup } from '@/components/ui/controls'
import { Tile } from '@/components/ui/tile'
import { t } from '@/lib/i18n'
import { depthPicture, paintDepth, POSES, seen, VIEWS, type Look, type ReadyPose, type Seen } from '@/lib/poses'
import { useStore } from '@/store'
import type { PoseFigure } from '@/types'

import { COLOURS, LIMBS, useOpen } from './PoseEditor'

/** What is taken of a ready pose: its skeleton, or its map of near and far. */
export type PoseAs = 'pose' | 'depth'

const [THUMB_WIDTH, THUMB_HEIGHT] = [96, 120]

/** A figure's skeleton, as a pose ControlNet sees it. */
function Skeleton({ figure, width, height, className }: { figure: PoseFigure; width: number; height: number; className?: string }) {
  const r = Math.max(1.5, Math.min(width, height) / 90)
  const at = (number: number) => {
    const point = figure.body[number]
    return point && [point[0] * width, point[1] * height]
  }
  return (
    <svg aria-hidden viewBox={`0 0 ${width} ${height}`} className={className}>
      {LIMBS.map(([a, b], bone) => {
        const [one, two] = [at(a), at(b)]
        return one && two && <line key={bone} x1={one[0]} y1={one[1]} x2={two[0]} y2={two[1]} stroke={`rgb(${COLOURS[bone]})`} strokeOpacity={0.75} strokeWidth={r * 1.6} strokeLinecap="round" />
      })}
      {figure.body.map((_, joint) => {
        const point = at(joint)
        return point && <circle key={joint} cx={point[0]} cy={point[1]} r={r} fill={`rgb(${COLOURS[joint]})`} />
      })}
    </svg>
  )
}

function Depth({ look, width, height, className }: { look: Seen; width: number; height: number; className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (canvas.current) paintDepth(canvas.current, look)
  }, [look, width, height])
  return <canvas ref={canvas} width={width} height={height} aria-hidden className={className} />
}

/** The ready poses: one chosen, turned to any side, and kept as a reference picture in the shape
 * of the frame, as a skeleton or as a map of depth. */
export function PoseShelf({ onClose, onMade, size, skeleton }: { onClose: () => void; onMade: (id: string, as: PoseAs) => void; /** The frame, that of the request without it. */ size?: [number, number]; /** Only as a skeleton. */ skeleton?: boolean }) {
  const asked = useStore((state) => state.request?.width ?? 832)
  const tall = useStore((state) => state.request?.height ?? 1216)
  const [width, height] = size ?? [asked, tall]
  const [chosen, setChosen] = useState<ReadyPose>(POSES[0])
  const [look, setLook] = useState<Required<Look>>({ turn: 0, above: 0, mirror: false })
  const [as, setAs] = useState<PoseAs>('pose')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const open = useOpen()
  // The preview is small enough to follow the sliders; what is kept is drawn at the size of the frame.
  const share = Math.min(1, 480 / Math.max(width, height))
  const [w, h] = [Math.round(width * share), Math.round(height * share)]
  const now = useMemo(() => seen(chosen, look, w, h), [chosen, look, w, h])
  const thumbs = useMemo(() => POSES.map((pose) => ({ pose, look: seen(pose, look, THUMB_WIDTH, THUMB_HEIGHT) })), [look])
  const view = VIEWS.find((one) => one.turn === look.turn && one.above === look.above)

  const keep = async () => {
    setSaving(true)
    setError('')
    try {
      const made = seen(chosen, look, width, height)
      const name = `${chosen.name}, ${view ? view.name.toLowerCase() : `${look.turn}°`}`
      let id = ''
      if (as === 'pose') {
        const { card, cards } = await api.poseSave([made.figure], width, height, name)
        useStore.setState({ refCards: cards, error: '' })
        id = card.id
      } else {
        const picture = await depthPicture(made, width, height)
        if (!picture) throw new Error(t('The map of depth could not be drawn.'))
        const { card, cards } = await api.addReference(picture, `${name}, ${t('depth')}.png`)
        useStore.setState({ refCards: cards, error: '' })
        id = card.id
      }
      if (!open.current) return // cancelled meanwhile: the picture is kept, and nothing follows it
      onMade(id, as)
      onClose()
    } catch (failed) {
      setError(failed instanceof Error ? failed.message : String(failed))
      setSaving(false)
    }
  }

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-background/80" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-50 flex h-[min(760px,calc(100vh-32px))] w-[min(1100px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-lg border bg-card p-4 shadow-lg outline-none"
        >
          <Dialog.Title className="text-sm font-semibold">{t('Ready poses')}</Dialog.Title>
          <div className="flex min-h-0 flex-1 gap-4">
            <div role="group" aria-label={t('Poses')} className="scroll-thin grid min-w-0 flex-1 auto-rows-max content-start gap-2 overflow-y-auto p-0.5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(112px, 1fr))' }}>
              {thumbs.map(({ pose, look: one }) => (
                <Tile key={pose.key} label={pose.name} picked={pose.key === chosen.key} onClick={() => setChosen(pose)}>
                  {/* Black in both themes: it is the picture the model is given. */}
                  {as === 'pose'
                    ? <Skeleton figure={one.figure} width={THUMB_WIDTH} height={THUMB_HEIGHT} className="aspect-[4/5] w-full bg-black" />
                    : <Depth look={one} width={THUMB_WIDTH} height={THUMB_HEIGHT} className="aspect-[4/5] w-full bg-black" />}
                </Tile>
              ))}
            </div>
            <div className="scroll-thin flex w-[300px] shrink-0 flex-col gap-3 overflow-y-auto">
              <div role="img" aria-label={`${chosen.name}: ${as === 'pose' ? t('Skeleton') : t('Map of depth')}`} className="flex h-[260px] shrink-0 items-center justify-center rounded-md border bg-sunken p-2">
                <div className="max-h-full max-w-full bg-black" style={{ aspectRatio: `${w} / ${h}`, ...(w > h ? { width: '100%' } : { height: '100%' }) }}>
                  {as === 'pose' ? <Skeleton figure={now.figure} width={w} height={h} className="size-full" /> : <Depth look={now} width={w} height={h} className="size-full" />}
                </div>
              </div>
              {!skeleton && <ToggleGroup label={t('What is taken')} value={as} onValueChange={setAs} columns={2}
                items={[
                  { value: 'pose', label: t('Skeleton'), hint: t('Only how the body is placed. For a ControlNet of kind Pose and for a Pose reference.') },
                  { value: 'depth', label: t('Map of depth'), hint: t('Also what is nearer: holds a turned or foreshortened body better. For a ControlNet of kind Depth.') },
                ]} />}
              <div role="group" aria-label={t('Seen from')} className="flex flex-wrap gap-1">
                {VIEWS.map((one) => (
                  <Button key={one.key} size="sm" variant={one === view ? 'secondary' : 'outline'} aria-pressed={one === view} onClick={() => setLook({ ...look, turn: one.turn, above: one.above })}>{one.name}</Button>
                ))}
              </div>
              <SliderField label={t('Turn')} value={look.turn} min={-180} max={180} step={5} format={(value) => `${value}°`} onChange={(turn) => setLook({ ...look, turn })} />
              <SliderField label={t('Seen from above')} hint={t('Below zero: from below.')} value={look.above} min={-60} max={85} step={5} format={(value) => `${value}°`} onChange={(above) => setLook({ ...look, above })} />
              <SwitchField label={t('Mirrored')} checked={look.mirror} onChange={(mirror) => setLook({ ...look, mirror })} />
            </div>
          </div>
          <div className="flex items-center justify-end gap-2">
            {error ? <p role="alert" className="mr-auto text-xs text-destructive">{error}</p> : (
              <p className="mr-auto min-w-0 text-xs text-muted-foreground">{as === 'pose' ? t('Kept as a reference image of {0}. Its joints can be moved afterwards.', `${width}×${height}`) : t('Kept as a reference image of {0}.', `${width}×${height}`)}</p>
            )}
            <Button variant="outline" onClick={onClose}>{t('Cancel')}</Button>
            <Button disabled={saving} onClick={() => void keep()}>{saving ? t('Keeping…') : t('Use this pose')}</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
