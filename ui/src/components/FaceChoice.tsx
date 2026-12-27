import { useEffect, useState } from 'react'

import { api } from '@/api'
import { KitOffer } from '@/components/KitInstall'
import { FOCUS, SMALL_OUTLINE } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Box } from '@/types'

/** The whole of a picture, taken for the face by the user's own word. */
export const WHOLE: Box = [0, 0, 1, 1]
const same = (one: Box | undefined, other: Box | undefined) => !!one && !!other && one.every((value, place) => Math.abs(value - other[place]) < 0.001)

/** A part of a reference picture, as large as its place. */
export function BoxOf({ id, box, className }: { id: string; box: Box; className?: string }) {
  const [x0, y0, x1, y1] = box
  const [wide, tall] = [Math.max(0.001, x1 - x0), Math.max(0.001, y1 - y0)]
  return (
    <span className={cn('relative block overflow-hidden', className)}>
      <img
        src={api.referenceUrl(id, 'full')}
        alt=""
        draggable={false}
        className="absolute max-w-none"
        style={{ width: `${100 / wide}%`, height: `${100 / tall}%`, left: `${(-100 * x0) / wide}%`, top: `${(-100 * y0) / tall}%` }}
      />
    </span>
  )
}

/** Which face of a reference picture is followed: found as the picture is chosen, the largest of
 * several first; where there is none, only the user's word takes the whole picture for it. */
export function FaceChoice({ id, name, box, onBox }: { id: string; name: string; box?: Box; onBox: (box: Box | undefined) => void }) {
  const [found, setFound] = useState<{ id: string; faces: Box[]; detector: boolean } | null>(null)
  const [failed, setFailed] = useState('')
  // Asked again when the detector has come.
  const ready = useStore((state) => state.kits?.find((kit) => kit.id === 'faces')?.ready)
  useEffect(() => {
    let live = true
    setFailed('')
    api.referenceFaces(id).then(
      (answer) => {
        if (!live) return
        setFound({ id, ...answer })
        if (!box && answer.faces.length) onBox(answer.faces[0])
      },
      (error: Error) => live && setFailed(error.message),
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, ready])
  const whole = same(box, WHOLE)
  const quiet = 'text-2xs leading-snug text-muted-foreground'
  if (failed) return <p role="alert" className="text-2xs leading-snug text-destructive">{failed}</p>
  if (!found || found.id !== id) return <p role="status" className={quiet}>{t('Looking for the face…')}</p>
  const { faces, detector } = found
  return (
    <div className="flex flex-col gap-1.5" data-faces={faces.length}>
      {faces.length > 1 && (
        <>
          <p className={quiet}>{t('{0} faces found. Followed:', faces.length)}</p>
          <div role="radiogroup" aria-label={t('Which face of {0}', name || t('the picture'))} className="flex flex-wrap gap-1.5">
            {faces.map((face, place) => (
              <button
                key={face.join()}
                type="button"
                role="radio"
                aria-checked={same(box, face)}
                aria-label={t('Face {0}', place + 1)}
                onClick={() => onBox(face)}
                className={cn('size-10 overflow-hidden rounded-[5px]', FOCUS, same(box, face) && 'ring-2 ring-chosen ring-offset-2 ring-offset-card')}
              >
                <BoxOf id={id} box={face} className="size-full" />
              </button>
            ))}
          </div>
        </>
      )}
      {!faces.length && (
        <>
          <p role="status" className={cn(quiet, !whole && 'text-warning')}>
            {whole ? t('The whole picture is taken for the face.') : detector ? t('No face was found on this picture.') : t('There is nothing here to find a face with.')}
          </p>
          <button type="button" aria-pressed={whole} onClick={() => onBox(whole ? undefined : WHOLE)} className={cn(SMALL_OUTLINE, 'self-start', whole && 'border-chosen bg-chosen-soft')}>
            {t('Use the whole picture')}
          </button>
          {!detector && <KitOffer id="faces" />}
        </>
      )}
    </div>
  )
}
