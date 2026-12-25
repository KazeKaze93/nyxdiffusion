import { useEffect, useRef, useState, type ReactNode } from 'react'

import { api as works } from '@/api'
import { t } from '@/lib/i18n'
import { pageable, PICTURE_DRAG } from '@/lib/pages'
import { useStore as useWorks } from '@/store'
import type { LibraryFound } from '@/types'

import { api } from '../api'
import { layoutRects, readingOrder } from '../pageLayout'
import { useStore } from '../store'
import { Button, Segmented } from './controls'
import { TRAY_DRAG } from './PagePanels'

/* The pictures for the panels, in one place: those in work, the whole library, and files. A click
 * puts one into the picked panel (or the first empty one), a drag into the panel it is dropped on. */

const THUMB = 'relative block aspect-square w-full overflow-hidden rounded border bg-cl-raised outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
const PAGE = 48

/** The numbers of the panels the library's pictures are in. */
function usePlaces() {
  const page = useStore((state) => state.page)
  const places = new Map<string, number>()
  readingOrder(layoutRects(page).rects, page.gutter).forEach((id, index) => {
    const picture = page.panels[id]?.picture
    if (picture && !places.has(picture)) places.set(picture, index + 1)
  })
  return places
}

function PictureTile({ id, name, place }: { id: string; name: string; place?: number }) {
  return (
    <button
      type="button"
      draggable
      aria-label={name}
      title={t('{0}. Click: into the picked panel. Drag: onto a panel.', name)}
      onDragStart={(event) => {
        event.dataTransfer.setData(PICTURE_DRAG, id)
        event.dataTransfer.effectAllowed = 'copy'
      }}
      onClick={() => void useStore.getState().putPicture(id)}
      className={`${THUMB} ${place ? 'border-cl-accent' : 'border-cl-border hover:border-cl-muted'}`}
    >
      <img src={works.imageUrl(id, 'thumb')} alt="" loading="lazy" draggable={false} className="h-full w-full object-cover" />
      {place !== undefined && (
        <span className="pointer-events-none absolute left-0.5 top-0.5 rounded bg-cl-bg/85 px-1 text-2xs leading-4 text-cl-text" aria-label={t('In panel {0}', place)}>
          {place}
        </span>
      )}
    </button>
  )
}

/** The scroll is around the grid, not on it: a grid of a set height squeezes its rows. */
function Grid({ children }: { children: ReactNode }) {
  return (
    <div className="scroll-thin max-h-72 overflow-y-auto p-0.5">
      <div className="grid grid-cols-4 gap-1.5">{children}</div>
    </div>
  )
}

function InWork() {
  const tray = useWorks((state) => state.tray)
  const places = usePlaces()
  const pictures = tray.filter(pageable)
  if (!pictures.length) return <p className="text-2xs leading-snug text-cl-muted">{t('Nothing in work yet. Pick pictures in the results, or take them from the library.')}</p>
  return (
    <Grid>
      {pictures.map((picture) => {
        const id = picture.clean || picture.id
        return <PictureTile key={picture.id} id={id} name={t('seed {0}', String(picture.params.seed ?? ''))} place={places.get(id)} />
      })}
    </Grid>
  )
}

function FromLibrary() {
  const places = usePlaces()
  const [words, setWords] = useState('')
  const [found, setFound] = useState<LibraryFound | null>(null)
  const [failed, setFailed] = useState('')
  const [loading, setLoading] = useState(false)
  const asking = useRef(0)
  const ask = (offset: number, before: LibraryFound['pictures']) => {
    const mine = ++asking.current
    setLoading(true)
    setFailed('')
    works
      .searchLibrary({ words, offset, limit: PAGE })
      .then((answer) => mine === asking.current && setFound({ ...answer, pictures: [...before, ...answer.pictures] }))
      .catch((error: Error) => mine === asking.current && setFailed(error.message))
      .finally(() => mine === asking.current && setLoading(false))
  }
  useEffect(() => {
    const timer = setTimeout(() => ask(0, []), words ? 250 : 0)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [words])
  const pictures = found?.pictures ?? []
  return (
    <div className="flex flex-col gap-1.5">
      <input
        type="search"
        value={words}
        aria-label={t('Search the library')}
        placeholder={t('Words of the prompt')}
        spellCheck={false}
        onChange={(event) => setWords(event.target.value)}
        className="h-7 w-full rounded border border-cl-border bg-cl-raised px-2 text-xs text-cl-text placeholder:text-faint"
      />
      {failed && <p className="text-2xs text-cl-danger">{failed}</p>}
      {found && !pictures.length && <p className="text-2xs text-cl-muted">{words ? t('Nothing in the library has these words.') : t('The library is empty.')}</p>}
      <div className="scroll-thin flex max-h-72 flex-col gap-1.5 overflow-y-auto">
        <div className="grid grid-cols-4 gap-1.5">
          {pictures.map((picture) => {
            const id = picture.final || picture.id
            return <PictureTile key={picture.id} id={id} name={t('seed {0}', String(picture.params.seed ?? ''))} place={places.get(id)} />
          })}
        </div>
        {found && pictures.length < found.total && (
          <div>
            <Button disabled={loading} onClick={() => ask(pictures.length, pictures)}>
              {t('Show more')}</Button>
          </div>
        )}
      </div>
    </div>
  )
}

function FromFiles() {
  const images = useStore((state) => state.page.tray)
  const panels = useStore((state) => state.page.panels)
  const input = useRef<HTMLInputElement>(null)
  const { addFiles, putImage, removeFromTray } = useStore.getState()
  const used = new Set(Object.values(panels).map((fill) => fill.session))
  const files = images.filter((image) => !image.picture)
  return (
    <div className="flex flex-col gap-1.5">
      <div>
        <Button onClick={() => input.current?.click()} title={t('Add image files; the first goes into the picked panel, the next ones into the empty panels')}>
          {t('Add files…')}</Button>
        <input
          ref={input}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(event) => {
            const chosen = Array.from(event.target.files ?? [])
            if (chosen.length) void addFiles(chosen)
            event.target.value = ''
          }}
        />
      </div>
      {files.length === 0 ? (
        <p className="text-2xs leading-snug text-cl-muted">{t('You can also drop files right onto a panel.')}</p>
      ) : (
        <Grid>
          {files.map((image) => (
            <div key={image.session} className="group relative">
              <button
                type="button"
                draggable
                aria-label={image.name}
                title={t('{0}, {1} × {2}. Click: into the picked panel. Drag: onto a panel.', image.name, image.width, image.height)}
                onDragStart={(event) => {
                  event.dataTransfer.setData(TRAY_DRAG, JSON.stringify(image))
                  event.dataTransfer.effectAllowed = 'copy'
                }}
                onClick={() => putImage(image)}
                className={`${THUMB} ${used.has(image.session) ? 'border-cl-accent' : 'border-cl-border hover:border-cl-muted'}`}
              >
                <img src={api.thumbUrl(image)} alt="" draggable={false} className="h-full w-full object-cover" />
              </button>
              <button
                type="button"
                aria-label={t('Remove {0} from Images', image.name)}
                title={t('Remove from here (panels keep it)')}
                onClick={() => removeFromTray(image.session)}
                className="absolute right-0.5 top-0.5 flex size-5 items-center justify-center rounded-full bg-cl-bg/85 text-xs leading-none text-cl-text opacity-0 outline-none focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring group-hover:opacity-100"
              >
                ×
              </button>
            </div>
          ))}
        </Grid>
      )}
    </div>
  )
}

export function PagePictures() {
  const from = useStore((state) => state.picturesFrom)
  return (
    <>
      <Segmented
        value={from}
        options={[
          { value: 'tray', label: t('Tray') },
          { value: 'library', label: t('Library') },
          { value: 'files', label: t('Files') },
        ]}
        onChange={(value) => useStore.setState({ picturesFrom: value })}
      />
      {from === 'tray' ? <InWork /> : from === 'library' ? <FromLibrary /> : <FromFiles />}
    </>
  )
}
