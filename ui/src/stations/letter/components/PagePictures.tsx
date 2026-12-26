import { useRef, type ReactNode } from 'react'

import { api as works } from '@/api'
import { latest, useLibrarySearch, usePastedPictures, useRecentPictures } from '@/components/PicturePicker'
import { MoreOnScroll } from '@/components/ui/more'
import { SearchField } from '@/components/ui/search'
import { t } from '@/lib/i18n'
import { pageable, PICTURE_DRAG } from '@/lib/pages'
import { useStore as useWorks } from '@/store'
import type { Picture } from '@/types'

import { api } from '../api'
import { layoutRects, readingOrder } from '../pageLayout'
import { useStore } from '../store'
import { Button, Segmented } from './controls'
import { TRAY_DRAG } from './PagePanels'

/* The pictures for the panels, in one place: those in work, the whole library, and files. A click
 * puts one into the picked panel (or the first empty one), a drag into the panel it is dropped on. */

const THUMB = 'relative block aspect-square w-full overflow-hidden rounded border bg-cl-raised outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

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

/** Pictures of the program as tiles; a page kept from Letter is not put into a page. */
function Pictures({ pictures, idOf, nothing }: { pictures: Picture[]; idOf: (picture: Picture) => string; nothing: string }) {
  const places = usePlaces()
  const there = pictures.filter(pageable)
  if (!there.length) return <p className="text-2xs leading-snug text-cl-muted">{nothing}</p>
  return (
    <Grid>
      {there.map((picture) => (
        <PictureTile key={picture.id} id={idOf(picture)} name={t('seed {0}', String(picture.params.seed ?? ''))} place={places.get(idOf(picture))} />
      ))}
    </Grid>
  )
}

function InWork() {
  const tray = useWorks((state) => state.tray)
  return <Pictures pictures={tray} idOf={(picture) => picture.clean || picture.id} nothing={t('Nothing in work yet. Pick pictures in the results, or take them from the library.')} />
}

function Recent() {
  return <Pictures pictures={useRecentPictures()} idOf={latest} nothing={t('No results yet.')} />
}

function FromLibrary() {
  const places = usePlaces()
  const { again, words, typed, setWords, pictures, read, failed, loading, more } = useLibrarySearch()
  return (
    <div className="flex flex-col gap-1.5">
      <SearchField aria-label={t('Search the library')} placeholder={t('Words of the prompt')} value={typed} onChange={setWords} className="h-7 rounded border-cl-border bg-cl-raised text-xs text-cl-text" />
      {failed && <p className="text-2xs text-cl-danger">{failed}</p>}
      {failed && !pictures.length && <span><Button disabled={loading} onClick={again}>{t('Try again')}</Button></span>}
      {read && !failed && !pictures.length && <p className="text-2xs text-cl-muted">{words ? t('Nothing in the library has these words.') : t('The library is empty.')}</p>}
      <div className="scroll-thin flex max-h-72 flex-col gap-1.5 overflow-y-auto">
        <div className="grid grid-cols-4 gap-1.5">
          {pictures.map((picture) => (
            <PictureTile key={picture.id} id={latest(picture)} name={t('seed {0}', String(picture.params.seed ?? ''))} place={places.get(latest(picture))} />
          ))}
        </div>
        {more && (
          <MoreOnScroll onMore={more} loading={loading} failed={!!failed} shown={pictures.length} />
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
        <p className="text-2xs leading-snug text-cl-muted">{t('You can also drop files right onto a panel, or press Ctrl+V.')}</p>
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
  usePastedPictures((files) => void useStore.getState().addFiles(files))
  return (
    <>
      <Segmented
        value={from}
        options={[
          { value: 'tray', label: t('Tray') },
          { value: 'recent', label: t('Recent') },
          { value: 'library', label: t('Library') },
          { value: 'files', label: t('Files') },
        ]}
        onChange={(value) => useStore.setState({ picturesFrom: value })}
      />
      {from === 'tray' ? <InWork /> : from === 'recent' ? <Recent /> : from === 'library' ? <FromLibrary /> : <FromFiles />}
    </>
  )
}
