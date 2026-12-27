import { Shapes } from 'lucide-react'
import { useEffect, useState } from 'react'

import { api } from '@/api'
import { SMALL_OUTLINE } from '@/components/ui/button'
import { kindName } from '@/lib/controls'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import type { Picture } from '@/types'

/** The ControlNets a picture was made with, by their kinds: `Pose, Depth`; '' for none. */
export const controlWords = (picture: Picture) => (picture.params.controls ?? []).map((guide) => kindName(guide.type)).join(', ')

/** What the QR code in a picture says, by the picture's id. */
type Qr = { text: string | null; drawn: boolean }
const read = new Map<string, Qr>()

/** The QR code of a picture made with one as a guide, read here: `id` the version looked at.
 * undefined while it is read, or for a picture made without one. */
function useQr(picture: Picture, id: string) {
  const guided = !!picture.params.controls?.some((guide) => guide.type === 'qr') && !picture.early
  const [state, setState] = useState<{ id: string; qr?: Qr }>()
  const ask = (again = false) => {
    if (!again && read.has(id)) return setState({ id, qr: read.get(id)! })
    setState(undefined)
    api
      .pictureQr(id)
      .then((qr) => {
        read.set(id, qr)
        setState({ id, qr })
      })
      .catch(() => setState({ id }))
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void (guided && ask()), [guided, id])
  const mine = state?.id === id ? state : undefined
  // Its guide was a shape: nothing to scan.
  const shape = !!mine?.qr && !mine.qr.drawn
  return { drawn: guided && !shape, text: mine?.qr?.drawn ? mine.qr.text : undefined, failed: !!mine && !mine.qr, again: () => ask(true) }
}

/** In `How it was made`: whether the QR code still reads, and what it says. */
function QrMade({ picture, id }: { picture: Picture; id: string }) {
  const qr = useQr(picture, id)
  if (!qr.drawn) return null
  return (
    <div data-qr className="flex items-start justify-between gap-2">
      <span className="min-w-0 break-words">
        {qr.failed ? t('The QR code could not be checked.') : qr.text === undefined ? t('Reading the QR code…') : qr.text === null ? t('The QR code does not read. A higher weight draws it more plainly.') : t('The QR code reads: {0}', qr.text)}
      </span>
      <button type="button" onClick={qr.again} className={cn(SMALL_OUTLINE, 'shrink-0')}>
        {t('Check again')}</button>
    </div>
  )
}

/** On a tile: the picture was made with ControlNet, and with which. */
export function ControlChip({ picture, className }: { picture: Picture; className?: string }) {
  const qr = useQr(picture, picture.final || picture.id)
  const words = controlWords(picture)
  if (!words) return null
  return (
    <span data-control className={cn('flex h-[22px] min-w-0 items-center gap-[5px] rounded-[11px] bg-[hsl(var(--canvas)/0.82)] px-2 text-xs text-foreground', className)}>
      <Shapes className="size-3 shrink-0" aria-hidden />
      <span className="truncate">{/* A small tile has no room for both the word ControlNet and what the code came to. */}
        {qr.text === undefined ? t('ControlNet: {0}', words) : `${words} · ${qr.text === null ? t('does not read') : t('reads')}`}</span>
    </span>
  )
}

/** In `How it was made`: each ControlNet with its picture, model and weight. */
export function ControlsMade({ picture, id }: { picture: Picture; id: string }) {
  const guides = picture.params.controls ?? []
  if (!guides.length) return null
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">{t('ControlNet')}</span>
      {guides.map((guide, index) => (
        <div key={index} className="flex items-center gap-2">
          {/* The picture may have been deleted since: then the words alone. */}
          <img src={api.referenceUrl(guide.ref, 'thumb')} alt="" onError={(event) => (event.currentTarget.hidden = true)} className="h-12 w-10 shrink-0 rounded object-cover" />
          <span className="flex min-w-0 flex-col">
            <span>{kindName(guide.type)}</span>
            <span className="break-words text-xs tabular-nums text-muted-foreground">
              {guide.model} · {t('weight {0}', guide.weight.toFixed(2))}
            </span>
          </span>
        </div>
      ))}
      <QrMade picture={picture} id={id} />
    </div>
  )
}
