import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { Dialog } from 'radix-ui'
import { X } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/controls'
import { DISABLED } from '@/components/Shell'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Picture } from '@/types'
import { t } from '@/lib/i18n'

/* Make a collage: pictures in work laid on a canvas, cut out (when the host has a background
 * removal model) or whole; the canvas becomes a picture of its own, picked, and opens in Redraw,
 * which goes over it at 0.3 to 0.5 so the pieces sit in one light. */

const QUIET =
  'text-xs text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/60'
const VIEW = 480 // the longer side of the canvas on the page, in screen pixels
const MOST = 12

interface Piece {
  key: number
  id: string
  x: number
  y: number
  width: number
  cut: boolean
  flip: boolean
}

const sizeOf = (picture: Picture | undefined) => ({
  width: Number(picture?.params.width) || 1024,
  height: Number(picture?.params.height) || 1024,
})

export function Collage() {
  const open = useStore((state) => state.collageOpen)
  const tray = useStore((state) => state.tray)
  const cutModel = useStore((state) => state.options?.repaint?.mask?.cutout ?? '')
  const [size, setSize] = useState({ width: 1024, height: 1024 })
  const [background, setBackground] = useState<string>('#ffffff') // a colour, or a picture's id
  const [pieces, setPieces] = useState<Piece[]>([])
  const [chosen, setChosen] = useState<number | null>(null)
  const [cutouts, setCutouts] = useState<Record<string, string>>({}) // a picture's id: its cut-out's URL
  const [busy, setBusy] = useState(false)
  const keys = useRef(0)
  const dragging = useRef<{ key: number; dx: number; dy: number } | null>(null)
  const board = useRef<HTMLDivElement>(null)

  // Each opening starts afresh, on the canvas of the first picture in work.
  useEffect(() => {
    if (!open) return
    setSize(sizeOf(useStore.getState().tray[0]))
    setBackground('#ffffff')
    setPieces([])
    setChosen(null)
    setBusy(false)
  }, [open])
  useEffect(
    () => () => {
      Object.values(cutouts).forEach((url) => URL.revokeObjectURL(url))
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  const scale = VIEW / Math.max(size.width, size.height)
  const piece = pieces.find((one) => one.key === chosen)
  const change = (key: number, changes: Partial<Piece>) => setPieces((list) => list.map((one) => (one.key === key ? { ...one, ...changes } : one)))
  const close = () => useStore.getState().setCollageOpen(false)

  const wantCutout = async (id: string) => {
    if (cutouts[id]) return
    try {
      const blob = await api.cutout(id)
      setCutouts((was) => ({ ...was, [id]: URL.createObjectURL(blob) }))
    } catch (error) {
      useStore.setState({ error: error instanceof Error ? error.message : String(error) })
    }
  }

  const add = (picture: Picture) => {
    if (pieces.length >= MOST) return
    const key = ++keys.current
    const cut = !!cutModel
    setPieces((list) => [...list, { key, id: picture.id, x: size.width / 2, y: size.height / 2, width: size.width * 0.5, cut, flip: false }])
    setChosen(key)
    if (cut) void wantCutout(picture.id)
  }

  const down = (event: PointerEvent, one: Piece) => {
    event.preventDefault()
    const box = board.current?.getBoundingClientRect()
    if (!box) return
    setChosen(one.key)
    dragging.current = { key: one.key, dx: (event.clientX - box.left) / scale - one.x, dy: (event.clientY - box.top) / scale - one.y }
    ;(event.target as Element).setPointerCapture(event.pointerId)
  }
  const move = (event: PointerEvent) => {
    const drag = dragging.current
    const box = board.current?.getBoundingClientRect()
    if (!drag || !box) return
    change(drag.key, { x: Math.round((event.clientX - box.left) / scale - drag.dx), y: Math.round((event.clientY - box.top) / scale - drag.dy) })
  }

  const restack = (key: number, by: number) =>
    setPieces((list) => {
      const at = list.findIndex((one) => one.key === key)
      const to = Math.max(0, Math.min(list.length - 1, at + by))
      if (at < 0 || at === to) return list
      const next = list.slice()
      const [one] = next.splice(at, 1)
      next.splice(to, 0, one)
      return next
    })

  const make = async () => {
    setBusy(true)
    try {
      const made = await api.collage({
        width: size.width,
        height: size.height,
        background: background.startsWith('#') ? { colour: background } : { id: background },
        pieces: pieces.map(({ id, x, y, width, cut, flip }) => ({ id, x, y, width, cut, flip })),
      })
      useStore.setState({ tray: made.tray })
      close()
      useStore.getState().setFixTool('redraw')
      useStore.getState().openFix(made.picture.id)
    } catch (error) {
      useStore.setState({ error: error instanceof Error ? error.message : String(error) })
      setBusy(false)
    }
  }

  const heightOf = (one: Piece) => {
    const { width, height } = sizeOf(tray.find((entry) => entry.id === one.id))
    return (one.width * height) / width
  }

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && !busy && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.7)]" />
        <Dialog.Content
          data-keeps-panels
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[94vh] w-[960px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 overflow-y-auto rounded-lg border bg-card p-4 shadow-lg outline-none"
        >
          <div className="flex items-center gap-2">
            <Dialog.Title className="flex-1 text-[15px] font-bold">{t('Make a collage')}</Dialog.Title>
            <Dialog.Close aria-label={t('Close')} className="rounded p-1 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60">
              <X className="size-4" aria-hidden />
            </Dialog.Close>
          </div>
          <div className="flex min-h-0 gap-4">
            <div className="flex w-[200px] shrink-0 flex-col gap-2">
              <span className="text-xs text-muted-foreground">{t('Pictures in work: press one to lay it on')}</span>
              <div role="group" aria-label={t('Pictures in work')} className="scroll-thin grid max-h-[46vh] grid-cols-2 gap-2 overflow-y-auto p-1">
                {tray.map((picture) => (
                  <button
                    key={picture.id}
                    type="button"
                    disabled={pieces.length >= MOST}
                    aria-label={t('Lay seed {0} on the canvas', String(picture.params.seed ?? ''))}
                    onClick={() => add(picture)}
                    className={cn('overflow-hidden rounded-[5px] outline-none hover:ring-2 hover:ring-ring/60 focus-visible:ring-2 focus-visible:ring-ring/60', DISABLED)}
                  >
                    <img src={api.imageUrl(picture.id, 'thumb')} alt="" className="aspect-square w-full object-cover" />
                  </button>
                ))}
              </div>
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                {t('Background')}<select
                  value={background.startsWith('#') ? 'colour' : background}
                  onChange={(event) => setBackground(event.target.value === 'colour' ? '#ffffff' : event.target.value)}
                  className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                >
                  <option value="colour">{t('A colour')}</option>
                  {tray.map((picture) => (
                    <option key={picture.id} value={picture.id}>
                      {t('Seed')}{' '}{String(picture.params.seed ?? '')}
                    </option>
                  ))}
                </select>
              </label>
              {background.startsWith('#') && (
                <input
                  type="color"
                  aria-label={t('The colour of the background')}
                  value={background}
                  onChange={(event) => setBackground(event.target.value)}
                  className="h-8 w-full cursor-pointer rounded-md border border-input bg-background"
                />
              )}
              <div className="flex gap-2">
                {(['width', 'height'] as const).map((side) => (
                  <label key={side} className="flex flex-1 flex-col gap-1 text-xs text-muted-foreground">
                    {side === 'width' ? t('Width') : t('Height')}
                    <input
                      type="number"
                      min={256}
                      max={2048}
                      step={64}
                      value={size[side]}
                      onChange={(event) => setSize({ ...size, [side]: Math.max(256, Math.min(2048, Number(event.target.value) || 256)) })}
                      className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
                    />
                  </label>
                ))}
              </div>
            </div>
            <div className="flex min-w-0 flex-1 flex-col items-center gap-2">
              <div
                ref={board}
                onPointerMove={move}
                onPointerUp={() => (dragging.current = null)}
                onPointerDown={(event) => event.target === event.currentTarget && setChosen(null)}
                className="relative shrink-0 overflow-hidden rounded-[4px] border"
                style={{
                  width: size.width * scale,
                  height: size.height * scale,
                  background: background.startsWith('#') ? background : `center / cover url(${api.imageUrl(background, 'full')})`,
                }}
              >
                {pieces.map((one) => {
                  const url = one.cut && cutouts[one.id] ? cutouts[one.id] : api.imageUrl(one.id, 'full')
                  const height = heightOf(one)
                  return (
                    <img
                      key={one.key}
                      src={url}
                      alt=""
                      draggable={false}
                      onPointerDown={(event) => down(event, one)}
                      className={cn('absolute cursor-move select-none', one.key === chosen && 'outline outline-2 outline-offset-1 outline-ring')}
                      style={{
                        left: (one.x - one.width / 2) * scale,
                        top: (one.y - height / 2) * scale,
                        width: one.width * scale,
                        height: height * scale,
                        transform: one.flip ? 'scaleX(-1)' : undefined,
                        opacity: one.cut && !cutouts[one.id] ? 0.5 : 1,
                      }}
                    />
                  )
                })}
                {!pieces.length && (
                  <span className="absolute inset-0 flex items-center justify-center p-6 text-center text-xs text-muted-foreground">
                    {t('Press a picture on the left to lay it here; drag it to move it.')}</span>
                )}
              </div>
              <span className="text-[11px] text-muted-foreground">
                {size.width} × {size.height} · {pieces.length} {' '}{t('of')}{' '}{MOST} {' '}{t('pictures')}</span>
            </div>
            <div className="flex w-[200px] shrink-0 flex-col gap-3">
              {piece ? (
                <>
                  <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                    <span className="flex justify-between">
                      {t('Size')}{' '}<span className="tabular-nums text-foreground">{Math.round(piece.width)} {' '}{t('px wide')}</span>
                    </span>
                    <input
                      type="range"
                      min={64}
                      max={Math.max(size.width, size.height) * 2}
                      step={8}
                      value={piece.width}
                      onChange={(event) => change(piece.key, { width: Number(event.target.value) })}
                      className="accent-primary"
                    />
                  </label>
                  {cutModel && (
                    <label className="flex items-center justify-between gap-2 text-xs">
                      {t('Background taken away')}<Switch
                        checked={piece.cut}
                        onCheckedChange={(on) => {
                          change(piece.key, { cut: on })
                          if (on) void wantCutout(piece.id)
                        }}
                        aria-label={t('Background taken away')}
                      />
                    </label>
                  )}
                  <div className="flex flex-wrap gap-x-3 gap-y-1.5">
                    <button type="button" className={QUIET} onClick={() => change(piece.key, { flip: !piece.flip })}>
                      {t('Mirror')}</button>
                    <button type="button" className={QUIET} onClick={() => restack(piece.key, 1)}>
                      {t('Forward')}</button>
                    <button type="button" className={QUIET} onClick={() => restack(piece.key, -1)}>
                      {t('Back')}</button>
                    <button
                      type="button"
                      className={QUIET}
                      onClick={() => {
                        setPieces((list) => list.filter((one) => one.key !== piece.key))
                        setChosen(null)
                      }}
                    >
                      {t('Take off')}</button>
                  </div>
                </>
              ) : (
                <p className="text-xs leading-snug text-muted-foreground">{t('Press a picture on the canvas to size it, mirror it or move it forward.')}</p>
              )}
              <p className="mt-auto text-xs leading-snug text-muted-foreground">
                {cutModel
                  ? t('Backgrounds are taken away by {0}. ', cutModel)
                  : t('Pictures go on whole: a background removal model (BiRefNet) takes their backgrounds away. ')}
                {t('The collage becomes a picture in work and opens in Redraw: a strength of 0.3 to 0.5 makes the pieces one picture.')}</p>
              <Button className={cn('h-9', DISABLED)} disabled={!pieces.length || busy} onClick={() => void make()}>
                {busy ? t('Making it…') : t('Make it and redraw')}
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
