import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Dialog } from 'radix-ui'
import { FlipHorizontal2, Plus, Trash2, Undo2 } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { keyOf } from '@/lib/keyOf'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { PoseFigure, PosePoint, ReferenceCard } from '@/types'
import { t } from '@/lib/i18n'

/** OpenPose's body (COCO order) as controlnet_aux draws it (nyxdiffusion/pose_edit.py): its bones by
 * point, and their colours. These are the colours the model was taught on, shown as they are. */
export const LIMBS: [number, number][] = [
  [1, 2], [1, 5], [2, 3], [3, 4], [5, 6], [6, 7], [1, 8], [8, 9], [9, 10], [1, 11], [11, 12], [12, 13], [1, 0], [0, 14], [14, 16], [0, 15], [15, 17],
]
export const COLOURS = [
  '255,0,0', '255,85,0', '255,170,0', '255,255,0', '170,255,0', '85,255,0', '0,255,0', '0,255,85', '0,255,170', '0,255,255', '0,170,255',
  '0,85,255', '0,0,255', '85,0,255', '170,0,255', '255,0,255', '255,0,170', '255,0,85',
]
const NAMES = [
  t('nose'), t('neck'), t('right shoulder'), t('right elbow'), t('right wrist'), t('left shoulder'), t('left elbow'), t('left wrist'), t('right hip'), t('right knee'),
  t('right ankle'), t('left hip'), t('left knee'), t('left ankle'), t('right eye'), t('left eye'), t('right ear'), t('left ear'),
]
/** The figure's left and right points, swapped when it is mirrored. */
const PAIRS: [number, number][] = [[2, 5], [3, 6], [4, 7], [8, 11], [9, 12], [10, 13], [14, 15], [16, 17]]
const HAND_EDGES: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [0, 9], [9, 10], [10, 11], [11, 12], [0, 13], [13, 14], [14, 15], [15, 16], [0, 17], [17, 18], [18, 19], [19, 20],
]
/** A figure standing, facing the viewer, in shares of a square frame. */
const STANDING: [number, number][] = [
  [0.5, 0.18], [0.5, 0.26], [0.43, 0.27], [0.41, 0.4], [0.4, 0.52], [0.57, 0.27], [0.59, 0.4], [0.6, 0.52], [0.46, 0.54], [0.46, 0.71],
  [0.46, 0.88], [0.54, 0.54], [0.54, 0.71], [0.54, 0.88], [0.485, 0.165], [0.515, 0.165], [0.47, 0.175], [0.53, 0.175],
]
const MOST = 4
const WRISTS: Record<number, 'left' | 'right'> = { 4: 'right', 7: 'left' }

const clamp = (value: number) => Math.min(1, Math.max(0, value))
const copy = (figures: PoseFigure[]): PoseFigure[] =>
  figures.map((figure) => ({
    body: figure.body.map((point) => (point ? [...point] : null)),
    left: figure.left.map((point) => (point ? [...point] : null)),
    right: figure.right.map((point) => (point ? [...point] : null)),
    face: figure.face.map((point) => [...point]),
  }))
/** A shift as far as the frame lets the points go together: each held by itself would squash them. */
const within = (points: PosePoint[], axis: 0 | 1, by: number) => {
  const at = points.flatMap((point) => (point ? [point[axis]] : []))
  return at.length ? Math.min(Math.max(0, 1 - Math.max(...at)), Math.max(Math.min(0, -Math.min(...at)), by)) : by
}
const shifted = (points: PosePoint[], dx: number, dy: number): PosePoint[] =>
  points.map((point) => (point ? [clamp(point[0] + dx), clamp(point[1] + dy)] : null))

/** A standing figure for a frame of this shape, its middle at `x`. */
function standing(x: number, width: number, height: number): PoseFigure {
  const squeeze = height / width
  return { body: STANDING.map(([px, py]) => [clamp(x + (px - 0.5) * squeeze), py]), left: [], right: [], face: [] }
}

/** The hidden points of a figure put back where a standing figure of its size has them. */
function withAll(figure: PoseFigure, width: number, height: number): PoseFigure {
  const neck = figure.body[1] ?? figure.body.find(Boolean) ?? [0.5, 0.26]
  const from = figure.body[1] ? 1 : figure.body.findIndex(Boolean)
  const hip = figure.body[8] ?? figure.body[11]
  const size = hip && figure.body[1] ? Math.abs(hip[1] - figure.body[1][1]) / 0.28 : 1
  const squeeze = height / width
  const base = STANDING[Math.max(0, from)]
  return {
    ...figure,
    body: figure.body.map(
      (point, number) =>
        point ?? [clamp(neck[0] + (STANDING[number][0] - base[0]) * squeeze * size), clamp(neck[1] + (STANDING[number][1] - base[1]) * size)],
    ),
  }
}

/** The figure turned the other way round about its own middle: its left points become its right ones. */
function mirrored(figure: PoseFigure): PoseFigure {
  const all = [...figure.body, ...figure.left, ...figure.right, ...figure.face].filter((point): point is [number, number] => !!point)
  const middle = all.reduce((sum, point) => sum + point[0], 0) / Math.max(1, all.length)
  const flip = (point: PosePoint): PosePoint => (point ? [clamp(2 * middle - point[0]), point[1]] : null)
  const body = figure.body.map(flip)
  for (const [a, b] of PAIRS) [body[a], body[b]] = [body[b], body[a]]
  return { body, left: figure.right.map(flip), right: figure.left.map(flip), face: figure.face.map((point) => flip(point) as [number, number]) }
}

type Drag = { figure: number; joint: number | null; from: [number, number]; start: PoseFigure; moved: boolean }

/** Whether the dialog is open still, asked once an answer has come. */
export function useOpen() {
  const open = useRef(true)
  useEffect(() => {
    open.current = true
    return () => void (open.current = false)
  }, [])
  return open
}

/** The pose of a Pose reference set by hand, over its picture: joints moved, a figure mirrored,
 * hidden joints, a second figure. Kept as a reference card of its own, which takes the old one's
 * place in the request; the old card stays as it was. */
export function PoseEditor({
  cardId,
  name,
  onClose,
  onSaved = (id, cards) => useStore.getState().replaceRef(cardId, id, cards),
}: {
  cardId: string
  name: string
  onClose: () => void
  /** The pose kept as a picture of its own: in place of the reference, unless said otherwise. */
  onSaved?: (id: string, cards: ReferenceCard[]) => void
}) {
  const width = useStore((state) => state.request?.width ?? 512)
  const height = useStore((state) => state.request?.height ?? 512)
  const [figures, setFigures] = useState<PoseFigure[] | null>(null)
  const [history, setHistory] = useState<PoseFigure[][]>([])
  const [chosen, setChosen] = useState(0)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const open = useOpen()
  const svg = useRef<SVGSVGElement>(null)
  const drag = useRef<Drag | null>(null)

  useEffect(() => {
    let gone = false
    api
      .poseRead(cardId, width, height)
      .then((answer) => {
        if (gone) return
        setFigures(answer.figures)
        setNote(answer.note ?? '')
      })
      .catch((failed) => !gone && setError(failed instanceof Error ? failed.message : String(failed)))
    return () => {
      gone = true
    }
  }, [cardId, width, height])

  const change = (next: PoseFigure[]) => {
    if (figures) setHistory((before) => [...before.slice(-49), copy(figures)])
    setFigures(next)
  }
  const undo = () => {
    if (!history.length) return
    setFigures(history[history.length - 1])
    setHistory((before) => before.slice(0, -1))
    setChosen(0)
  }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && keyOf(event) === 'z') {
        event.preventDefault()
        undo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  /** Where the pointer is, in shares of the frame. */
  const at = (event: ReactPointerEvent): [number, number] => {
    const box = svg.current!.getBoundingClientRect()
    return [(event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height]
  }
  const begin = (event: ReactPointerEvent, figure: number, joint: number | null) => {
    if (!figures || event.button !== 0) return
    event.stopPropagation()
    ;(event.target as Element).setPointerCapture(event.pointerId)
    setChosen(figure)
    drag.current = { figure, joint, from: at(event), start: copy(figures)[figure], moved: false }
  }
  const move = (event: ReactPointerEvent) => {
    const now = drag.current
    if (!now || !figures) return
    const [x, y] = at(event)
    const dx = x - now.from[0]
    const dy = y - now.from[1]
    if (!now.moved) {
      // A press alone moves nothing and is no step to take back.
      if (!dx && !dy) return
      now.moved = true
      setHistory((before) => [...before.slice(-49), copy(figures)])
    }
    const start = now.start
    let figure: PoseFigure
    if (now.joint === null) {
      // A bone moves the whole figure.
      const all = [...start.body, ...start.left, ...start.right, ...start.face]
      const [x, y] = [within(all, 0, dx), within(all, 1, dy)]
      figure = { body: shifted(start.body, x, y), left: shifted(start.left, x, y), right: shifted(start.right, x, y), face: shifted(start.face, x, y) as [number, number][] }
    } else {
      const body = [...start.body]
      body[now.joint] = [clamp(x), clamp(y)]
      figure = { ...start, body }
      // A wrist takes its hand along, the nose its face.
      const side = WRISTS[now.joint]
      if (side) figure[side] = shifted(start[side], dx, dy)
      if (now.joint === 0) figure.face = shifted(start.face, dx, dy) as [number, number][]
    }
    setFigures(figures.map((one, number) => (number === now.figure ? figure : one)))
  }
  const end = () => {
    drag.current = null
  }
  const hide = (figure: number, joint: number) => {
    if (!figures) return
    change(figures.map((one, number) => (number === figure ? { ...one, body: one.body.map((point, which) => (which === joint ? null : point)) } : one)))
  }
  const act = (what: (figure: PoseFigure) => PoseFigure) => {
    if (!figures?.[chosen]) return
    change(figures.map((one, number) => (number === chosen ? what(one) : one)))
  }
  const add = () => {
    if (!figures || figures.length >= MOST) return
    const taken = figures.map((figure) => {
      const xs = figure.body.filter(Boolean).map((point) => point![0])
      return xs.reduce((sum, x) => sum + x, 0) / Math.max(1, xs.length)
    })
    // The free place farthest from the figures there are.
    const places = [0.2, 0.35, 0.5, 0.65, 0.8]
    const x = places.reduce((best, place) => {
      const far = (spot: number) => Math.min(1, ...taken.map((one) => Math.abs(one - spot)))
      return far(place) > far(best) ? place : best
    }, 0.5)
    change([...figures, standing(x, width, height)])
    setChosen(figures.length)
  }
  const save = async () => {
    if (!figures) return
    setSaving(true)
    setError('')
    try {
      const answer = await api.poseSave(figures, width, height, t('{0}, set by hand', name || t('Pose')))
      // Cancelled meanwhile: the pose is among the reference images, and nothing follows it.
      if (!open.current) return useStore.setState({ refCards: answer.cards })
      onSaved(answer.card.id, answer.cards)
      onClose()
    } catch (failed) {
      setError(failed instanceof Error ? failed.message : String(failed))
    } finally {
      setSaving(false)
    }
  }

  const hidden = figures?.[chosen]?.body.filter((point) => !point).length ?? 0
  const r = Math.max(4, Math.min(width, height) / 90)
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-background/80" />
        <Dialog.Content
          aria-describedby={undefined}
          // A pose set by hand is not lost by a click beside the window or by Escape.
          onInteractOutside={(event) => history.length > 0 && event.preventDefault()}
          onEscapeKeyDown={(event) => history.length > 0 && event.preventDefault()}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-32px)] w-[min(1100px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-lg border bg-card p-4 shadow-lg outline-none"
        >
          <Dialog.Title className="text-sm font-semibold">{t('Set the pose by hand')}</Dialog.Title>
          <div className="flex min-h-0 flex-1 gap-4">
            <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center">
              <div className="relative max-h-[calc(100vh-150px)] max-w-full" style={{ aspectRatio: `${width} / ${height}`, height: 'calc(100vh - 150px)' }}>
                <img src={api.referenceUrl(cardId, 'full')} alt="" className="absolute inset-0 size-full rounded object-cover opacity-40" />
                <svg
                  ref={svg}
                  role="img"
                  aria-label={t('The pose')}
                  viewBox={`0 0 ${width} ${height}`}
                  preserveAspectRatio="none"
                  className="absolute inset-0 size-full touch-none rounded bg-black/40"
                  onPointerMove={move}
                  onPointerUp={end}
                  onPointerCancel={end}
                >
                  {figures?.map((figure, number) => {
                    const p = (point: PosePoint) => (point ? [point[0] * width, point[1] * height] : null)
                    return (
                      <g key={number} opacity={number === chosen ? 1 : 0.7} data-figure={number}>
                        {LIMBS.map(([a, b], bone) => {
                          const one = p(figure.body[a])
                          const two = p(figure.body[b])
                          if (!one || !two) return null
                          return (
                            <line
                              key={bone}
                              x1={one[0]}
                              y1={one[1]}
                              x2={two[0]}
                              y2={two[1]}
                              stroke={`rgb(${COLOURS[bone]})`}
                              strokeOpacity={0.75}
                              strokeWidth={r * 1.6}
                              strokeLinecap="round"
                              className="cursor-move"
                              onPointerDown={(event) => begin(event, number, null)}
                            />
                          )
                        })}
                        {(['left', 'right'] as const).map((side) =>
                          HAND_EDGES.map(([a, b], edge) => {
                            const one = p(figure[side][a])
                            const two = p(figure[side][b])
                            return one && two ? (
                              <line key={`${side}${edge}`} x1={one[0]} y1={one[1]} x2={two[0]} y2={two[1]} stroke={`hsl(${(edge / HAND_EDGES.length) * 360} 100% 50%)`} strokeWidth={r / 3} pointerEvents="none" />
                            ) : null
                          }),
                        )}
                        {figure.face.map((point, dot) => (
                          <circle key={`f${dot}`} cx={point[0] * width} cy={point[1] * height} r={r / 4} fill="white" pointerEvents="none" />
                        ))}
                        {figure.body.map((point, joint) =>
                          point ? (
                            <circle
                              key={joint}
                              data-joint={joint}
                              cx={point[0] * width}
                              cy={point[1] * height}
                              r={r}
                              fill={`rgb(${COLOURS[joint]})`}
                              stroke={number === chosen ? 'white' : 'black'}
                              strokeWidth={r / 4}
                              className="cursor-grab"
                              onPointerDown={(event) => begin(event, number, joint)}
                              onDoubleClick={() => hide(number, joint)}
                            >
                              <title>{t('Figure {0}, {1}: drag to move, double-click to hide', number + 1, NAMES[joint])}</title>
                            </circle>
                          ) : null,
                        )}
                      </g>
                    )
                  })}
                </svg>
                {!figures && !error && <p className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">{t('Reading the pose…')}</p>}
              </div>
            </div>
            <div className="flex w-[240px] shrink-0 flex-col gap-3 text-xs">
              <p className="leading-snug text-muted-foreground">
                {t('Drag a joint to move it or a bone to move the whole figure. The wrist moves the hand; the nose moves the face. Double-click a joint to hide it if it is out of frame or hidden behind the body.')}</p>
              {note && <p className="leading-snug text-warning">{note}</p>}
              {!!figures?.length && (
                <div className="flex flex-col gap-1.5">
                  <span className="text-muted-foreground">{t('Figure')}</span>
                  <div className="flex flex-wrap gap-1">
                    {figures.map((_, number) => (
                      <button
                        key={number}
                        type="button"
                        aria-pressed={number === chosen}
                        onClick={() => setChosen(number)}
                        className={cn(
                          'h-7 min-w-7 rounded-md border px-2 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
                          number === chosen ? 'border-chosen bg-chosen-soft' : 'border-input hover:bg-accent',
                        )}
                      >
                        {number + 1}
                      </button>
                    ))}
                  </div>
                  <Button variant="outline" size="sm" onClick={() => act(mirrored)}>
                    <FlipHorizontal2 className="size-3.5" aria-hidden />
                    {t('Mirror figure')}{' '}{chosen + 1}
                  </Button>
                  {hidden > 0 && (
                    <Button variant="outline" size="sm" onClick={() => act((figure) => withAll(figure, width, height))}>
                      {t('Show its {0} hidden {0|joint|joints}', hidden)}
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      change(figures.filter((_, number) => number !== chosen))
                      setChosen(0)
                    }}
                  >
                    <Trash2 className="size-3.5" aria-hidden />
                    {t('Remove figure')}{' '}{chosen + 1}
                  </Button>
                </div>
              )}
              <Button variant="outline" size="sm" disabled={!figures || figures.length >= MOST} onClick={add} title={figures && figures.length >= MOST ? t('{0} figures at most', MOST) : undefined}>
                <Plus className="size-3.5" aria-hidden />
                {t('Add a figure')}</Button>
              <Button variant="outline" size="sm" disabled={!history.length} onClick={undo} title="Ctrl+Z">
                <Undo2 className="size-3.5" aria-hidden />
                {t('Undo')}</Button>
              {error && <p className="leading-snug text-destructive">{error}</p>}
              <div className="mt-auto flex flex-col gap-1.5">
                <p className="leading-snug text-muted-foreground">{t('Kept as a new reference image in place of this one. This one stays as it is.')}</p>
                <Button disabled={!figures?.length || saving} onClick={() => void save()}>
                  {saving ? t('Keeping…') : t('Keep this pose')}
                </Button>
                <Button variant="secondary" onClick={onClose}>
                  {t('Cancel')}</Button>
              </div>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
