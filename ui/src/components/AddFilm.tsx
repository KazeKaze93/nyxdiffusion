import { useEffect, useRef } from 'react'
import { Upload } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { stopSaving, useSaveFilms } from '@/lib/saveFilms'
import { FILM_FILES, stopFilm, takeFilms, useTakeFilms } from '@/lib/takeFilms'
import type { Picture } from '@/types'

/** Fields whose window for files is open. Held here: the button moves to each new batch and its field with it, and what
 * was chosen in the window still comes to the field it was opened from. */
const asking = new Set<HTMLInputElement>()

/** Videos of one's own from the disk, put among the videos; `onAdded` gets each as it comes. */
export function AddFilm({ onAdded, variant = 'ghost', className }: { onAdded?: (film: Picture) => void; variant?: 'ghost' | 'outline'; className?: string }) {
  const file = useRef<HTMLInputElement>(null)
  const added = useRef(onAdded)
  useEffect(() => { added.current = onAdded })
  useEffect(() => {
    // Heard by the field itself: React hears nothing of one that is off the page. Hence no undoing of it either.
    const field = file.current!
    field.onchange = () => {
      asking.delete(field)
      takeFilms(Array.from(field.files ?? []), (film) => added.current?.(film))
      field.value = ''
    }
    field.oncancel = () => asking.delete(field)
  }, [])
  const ask = () => {
    if (!file.current) return
    asking.add(file.current)
    file.current.click()
  }
  return (
    <>
      <input ref={file} type="file" accept={FILM_FILES} multiple hidden aria-label={t('A video file')} />
      <Button size="sm" variant={variant} className={className} onClick={ask} title={t('From a phone, a camera or the screen, of any length. A file dropped on the page is added too.')}>
        <Upload aria-hidden />
        {t('Add a video…')}
      </Button>
    </>
  )
}

/** The GIFs and WebMs being made to be saved: how far each is, and a way to stop it. */
export function FilmsSaving() {
  const saving = useSaveFilms((state) => state.saving)
  if (!saving.length) return null
  return (
    <ul aria-label={t('Files being made')} className="flex w-full flex-col gap-1 py-1">
      {saving.map((one) => {
        const share = Math.round(one.done * 100)
        return (
          <li key={one.token} className="flex items-center gap-2 text-xs tabular-nums">
            <span className="min-w-0 flex-1">
              <span className="flex gap-2"><span className="min-w-0 truncate" title={one.name}>{one.name}</span><span className="shrink-0 text-muted-foreground">{share}%</span></span>
              <span className="mt-0.5 block h-1 overflow-hidden rounded-full bg-border" aria-hidden>
                <span className="block h-full bg-progress" style={{ width: `${share}%` }} />
              </span>
            </span>
            <Button variant="outline" size="sm" aria-label={t('Cancel: {0}', one.name)} onClick={() => stopSaving(one.token)}>{t('Cancel')}</Button>
          </li>
        )
      })}
    </ul>
  )
}

/** The videos on their way: how far each is, and a way to stop it. */
export function FilmsComing() {
  const coming = useTakeFilms((state) => state.coming)
  if (!coming.length) return null
  return (
    <ul aria-label={t('Videos being added')} className="mb-3 flex flex-col gap-1.5">
      {coming.map((one) => {
        const copying = one.copied < 1
        const share = Math.round((copying ? one.copied : one.written) * 100)
        return (
          <li key={one.token} className="flex items-center gap-2 text-xs tabular-nums">
            <span className="min-w-0 truncate" title={one.name}>{one.name}</span>
            <span className="shrink-0 text-muted-foreground">{one.state === 'waiting' ? t('waiting') : copying ? t('copying, {0}%', share) : t('preparing, {0}%', share)}</span>
            {one.state === 'running' && (
              <span className="h-1 min-w-0 max-w-60 flex-1 overflow-hidden rounded-full bg-border" aria-hidden>
                <span className="block h-full bg-progress" style={{ width: `${share}%` }} />
              </span>
            )}
            <span className="flex-1" />
            <Button variant="outline" size="sm" aria-label={t('Cancel: {0}', one.name)} onClick={() => stopFilm(one.token)}>{t('Cancel')}</Button>
          </li>
        )
      })}
    </ul>
  )
}
