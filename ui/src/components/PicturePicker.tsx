import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { Popover } from 'radix-ui'
import { ImagePlus } from 'lucide-react'

import { DeleteReference } from '@/components/DeleteReference'
import { api } from '@/api'
import { MoreOnScroll } from '@/components/ui/more'
import { Button, FOCUS } from '@/components/ui/button'
import { ToggleGroup } from '@/components/ui/controls'
import { SearchField } from '@/components/ui/search'
import { t } from '@/lib/i18n'
import { windowOpen } from '@/lib/openPictures'
import { PICTURE_DRAG } from '@/lib/pages'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { LibraryFound, Picture } from '@/types'

/* A picture chosen, the same way at every station: from those in work, the recent results, the
 * whole library, the reference images, a file, or pasted. What comes out is what the station
 * works with: the id of a picture of the library, or of a reference card. */

const PAGE = 48

/** `picture`: the id of a picture of the library. `card`: the id of a reference card, made of the picture. */
export type Takes = 'picture' | 'card'
type From = 'tray' | 'recent' | 'library' | 'references'

/** The version of a picture in work that is used further on: the last one made of it. */
export const latest = (picture: Picture) => picture.final || picture.id

const fail = (error: unknown) => useStore.setState({ error: error instanceof Error ? error.message : String(error) })
const isPicture = (file: File) => file.type.startsWith('image/')

/** Whoever takes pasted pictures now: the one opened last, so that one press fills one place. */
const pasting: ((files: File[]) => void)[] = []
/** Who takes them when no place on the page does. */
let elsewhere: ((files: File[]) => void) | null = null
const onPaste = (event: ClipboardEvent) => {
  const files = Array.from(event.clipboardData?.files ?? []).filter(isPicture)
  if (!files.length || event.defaultPrevented) return
  // Words copied with a picture of them (Word, Excel) belong to the field they are pasted in.
  const field = event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.matches('input, textarea'))
  if (field && event.clipboardData?.getData('text')) return
  let taker = pasting[pasting.length - 1]
  if (!taker) {
    if (!elsewhere || windowOpen()) return
    taker = elsewhere
  }
  event.preventDefault()
  taker(files)
}

/** Ctrl+V anywhere on the page gives its pictures to `take`, as long as the place is shown. */
export function usePastedPictures(take: (files: File[]) => void) {
  const now = useRef(take)
  useEffect(() => { now.current = take })
  useEffect(() => {
    const mine = (files: File[]) => now.current(files)
    window.addEventListener('paste', onPaste)
    pasting.push(mine)
    return () => {
      pasting.splice(pasting.indexOf(mine), 1)
      if (!pasting.length && !elsewhere) window.removeEventListener('paste', onPaste)
    }
  }, [])
}

/** The whole page: pictures pasted where no place of a station takes them. */
export function pastedElsewhere(take: (files: File[]) => void) {
  elsewhere = take
  window.addEventListener('paste', onPaste)
  return () => {
    elsewhere = null
    if (!pasting.length) window.removeEventListener('paste', onPaste)
  }
}

/** Pictures dropped on a place: files from outside, or a picture dragged from the tray. */
export function useDroppedPictures({ onFiles, onPicture }: { onFiles: (files: File[]) => void; onPicture?: (id: string) => void }) {
  const [over, setOver] = useState(false)
  const props = {
    onDragOver: (event: DragEvent) => {
      const ours = event.dataTransfer.types.includes(PICTURE_DRAG)
      if (ours && !onPicture) return
      // Anything but a picture (a recipe) is left to the whole page.
      if (!ours && !Array.from(event.dataTransfer.items).some((item) => item.kind === 'file' && item.type.startsWith('image/'))) return
      event.preventDefault()
      event.stopPropagation()
      if (useStore.getState().dragging) useStore.setState({ dragging: false })
      setOver(true)
    },
    onDragLeave: (event: DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false)
    },
    onDrop: (event: DragEvent) => {
      setOver(false)
      const id = event.dataTransfer.getData(PICTURE_DRAG)
      const files = Array.from(event.dataTransfer.files).filter(isPicture)
      if (id ? !onPicture : !files.length) return
      event.preventDefault()
      event.stopPropagation()
      if (id) onPicture?.(id)
      else onFiles(files)
    },
  }
  return [over, props] as const
}

/** The cards made of pictures of the library since the page was opened: the same picture chosen
 * again is the same card, not a copy of it. */
const cardOf = new Map<string, string>()

/** What is brought in, made into what the station takes. Of several files the first is the one picked. */
export function usePictureIntake(takes: Takes, onPick: (id: string) => void) {
  const [busy, setBusy] = useState(false)
  const working = useRef(false)
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => { here.current = false }
  }, [])
  const during = async (work: () => Promise<string>) => {
    if (working.current) return void useStore.setState({ notice: t('Wait until the pictures before are added.'), noticeUndo: null })
    working.current = true
    setBusy(true)
    try {
      const id = await work()
      // Left meanwhile: the picture is kept, and nothing is changed behind one's back.
      if (id && here.current) onPick(id)
    } catch (error) {
      fail(error)
    } finally {
      working.current = false
      if (here.current) setBusy(false)
    }
  }
  const takeFiles = (files: File[]) => during(async () => {
    if (takes === 'card') {
      const ids: string[] = []
      for (const file of files) ids.push(await useStore.getState().addReference(file))
      return ids.find(Boolean) ?? ''
    }
    let first = ''
    let sheet = ''
    const bad: string[] = []
    for (const file of files) {
      try {
        const { picture } = await api.addToLibrary(file, file.name, sheet)
        sheet = picture.sheet
        first ||= picture.id
      } catch (error) {
        // One that cannot be read does not stop those after it.
        if (files.length === 1) throw error
        bad.push(file.name)
      }
    }
    if (bad.length) useStore.setState({ error: t('Not added: {0}', bad.join(', ')) })
    return first
  })
  const takePicture = (id: string) => {
    if (takes === 'picture') return onPick(id)
    const made = cardOf.get(id)
    if (made && useStore.getState().refCards.some((card) => card.id === made)) return onPick(made)
    void during(async () => {
      const { card, cards } = await api.referenceFrom(id)
      useStore.setState({ refCards: cards, error: '' })
      cardOf.set(id, card.id)
      return card.id
    })
  }
  return { busy, takeFiles, takePicture }
}

/** The pictures shown with the next part: one made meanwhile moves the parts, and none comes twice. */
export function withMore<T extends { id: string }>(before: T[], next: T[]): T[] {
  const there = new Set(before.map((one) => one.id))
  return [...before, ...next.filter((one) => !there.has(one.id))]
}

/** The library by the words of the prompt, a page at a time. */
export function useLibrarySearch() {
  const [typed, setWords] = useState('')
  const words = typed.trim()
  const [found, setFound] = useState<LibraryFound | null>(null)
  const [failed, setFailed] = useState('')
  const [loading, setLoading] = useState(false)
  const asking = useRef(0)
  const ask = (offset: number, before: LibraryFound['pictures']) => {
    const mine = ++asking.current
    setLoading(true)
    setFailed('')
    api
      .searchLibrary({ words, offset, limit: PAGE })
      .then((answer) => mine === asking.current && setFound({ ...answer, pictures: withMore(before, answer.pictures) }))
      .catch((error: Error) => mine === asking.current && setFailed(error.message))
      .finally(() => mine === asking.current && setLoading(false))
  }
  useEffect(() => {
    const timer = setTimeout(() => ask(0, []), words ? 250 : 0)
    return () => {
      clearTimeout(timer)
      // An answer to the words before is thrown away.
      asking.current += 1
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [words])
  const pictures = found?.pictures ?? []
  return { again: () => ask(0, []), words, typed, setWords, pictures, read: !!found, failed, loading, more: !!found && pictures.length < found.total ? () => ask(pictures.length, pictures) : null }
}

/** The pictures of the batches made last, newest first. */
export function useRecentPictures() {
  const sheets = useStore((state) => state.sheets)
  return sheets.flatMap((sheet) => sheet.pictures).slice(0, PAGE)
}

/** What is left out in a low window, so that the pictures are in sight; said in a tooltip there. */
export const LOW_HIDDEN = '[@media(max-height:640px)]:hidden'

const TILE = cn('block w-full overflow-hidden rounded-md bg-muted hover:ring-2 hover:ring-input disabled:cursor-progress disabled:opacity-60', FOCUS)

function Tiles({ wide, children }: { wide?: boolean; children: ReactNode }) {
  return (
    <div className={cn('scroll-thin overflow-y-auto p-0.5', wide ? 'min-h-[150px] flex-1' : 'max-h-72 min-h-24')}>
      <div className={cn('grid', wide ? 'grid-cols-[repeat(auto-fill,minmax(110px,1fr))] gap-2' : 'grid-cols-5 gap-1.5')}>{children}</div>
    </div>
  )
}

function PictureTiles({ pictures, wide, disabled, onPick, more, loading, failed }: { pictures: Picture[]; wide?: boolean; disabled: boolean; onPick: (id: string) => void; more?: (() => void) | null; loading?: boolean; failed?: boolean }) {
  return (
    <Tiles wide={wide}>
      {pictures.map((picture) => (
        <button key={picture.id} type="button" disabled={disabled} onClick={() => onPick(latest(picture))} aria-label={t('Seed {0}', String(picture.params.seed ?? ''))} title={picture.params.prompt || undefined} className={cn(TILE, 'aspect-square')}>
          <img src={api.imageUrl(latest(picture), 'thumb')} alt="" loading="lazy" decoding="async" draggable={false} className="size-full object-cover" />
        </button>
      ))}
      {more && <MoreOnScroll onMore={more} loading={!!loading} failed={failed} shown={pictures.length} />}
    </Tiles>
  )
}

const Nothing = ({ children }: { children: ReactNode }) => <p className="text-xs text-muted-foreground">{children}</p>

function FromLibrary({ wide, disabled, onPick }: { wide?: boolean; disabled: boolean; onPick: (id: string) => void }) {
  const { again, words, typed, setWords, pictures, read, failed, loading, more } = useLibrarySearch()
  return (
    <>
      <SearchField aria-label={t('Search the library')} placeholder={t('Words of the prompt')} value={typed} onChange={setWords} wrapClass={wide ? 'w-full max-w-sm shrink-0' : undefined} />
      {/* A next part that did not come leaves those shown, with the way to ask again. */}
      {failed && <p role="alert" className="text-xs text-destructive">{failed}</p>}
      {failed && !pictures.length ? <Button size="sm" variant="outline" className="self-start" disabled={loading} onClick={again}>{t('Try again')}</Button>
        : read && !pictures.length ? <Nothing>{words ? t('Nothing in the library has these words.') : t('The library is empty.')}</Nothing>
        : <PictureTiles pictures={pictures} wide={wide} disabled={disabled} onPick={onPick} more={more} loading={loading} failed={!!failed} />}
    </>
  )
}

function FromReferences({ wide, disabled, onPick }: { wide?: boolean; disabled: boolean; onPick: (id: string) => void }) {
  const cards = useStore((state) => state.refCards)
  useEffect(() => void useStore.getState().loadReferences(), [])
  if (!cards.length) return <Nothing>{t('No reference images yet.')}</Nothing>
  return (
    <Tiles wide={wide}>
      {cards.map((card) => (
        <div key={card.id} className="relative">
        <button type="button" disabled={disabled} onClick={() => onPick(card.id)} aria-label={t('{0}: press to choose it', card.name || t('Reference picture'))} title={card.name || undefined} className={cn(TILE, wide ? 'aspect-[3/4]' : 'aspect-square')}>
          <img src={api.referenceUrl(card.id, 'thumb')} alt="" loading="lazy" decoding="async" draggable={false} className="size-full object-cover" />
        </button>
        <DeleteReference id={card.id} name={card.name} />
        </div>
      ))}
    </Tiles>
  )
}

/** The choice itself, in a panel at a button or (`wide`) over the middle of a station.
 * `references`: false where the reference cards themselves are being added to. `beside`: what
 * else the station can make a picture of, next to the file. */
export function PictureSources({ takes, onPick, wide, references = takes === 'card', beside }: { takes: Takes; onPick: (id: string) => void; wide?: boolean; references?: boolean; beside?: ReactNode }) {
  const tray = useStore((state) => state.tray)
  const recent = useRecentPictures()
  const cards = useStore((state) => state.refCards.length)
  // It opens where there is something to choose.
  const [from, setFrom] = useState<From>(() => (tray.length ? 'tray' : references && cards ? 'references' : recent.length ? 'recent' : 'library'))
  const { busy, takeFiles, takePicture } = usePictureIntake(takes, onPick)
  const file = useRef<HTMLInputElement>(null)
  usePastedPictures((files) => void takeFiles(files))
  const [over, drop] = useDroppedPictures({ onFiles: (files) => void takeFiles(files), onPicture: takePicture })
  return (
    <div {...drop} aria-busy={busy || undefined} data-picture-sources className={cn('flex min-h-0 flex-col gap-2 rounded-md', wide && 'flex-1 gap-3', over && 'ring-2 ring-chosen ring-offset-4 ring-offset-background')}>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Button variant="outline" size={wide ? 'default' : 'sm'} busy={busy} title={t('or drop it here, or press Ctrl+V')} onClick={() => file.current?.click()}>
          <ImagePlus aria-hidden />
          {t('Choose a file')}</Button>
        {beside}
        <span className={cn('text-xs text-muted-foreground', wide && LOW_HIDDEN)}>{t('or drop it here, or press Ctrl+V')}</span>
        <input ref={file} type="file" accept="image/*" multiple hidden aria-label={t('A picture file')}
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []).filter(isPicture)
            event.target.value = ''
            if (files.length) void takeFiles(files)
          }} />
      </div>
      <ToggleGroup<From> label={t('Pictures from')} columns={wide ? undefined : references ? 2 : 3} className={wide ? 'max-w-full shrink-0 flex-wrap self-start [&>button]:whitespace-nowrap' : undefined} value={from} onValueChange={setFrom}
        items={[
          { value: 'tray', label: t('Tray') },
          { value: 'recent', label: t('Recent') },
          { value: 'library', label: t('Library') },
          ...(references ? [{ value: 'references' as const, label: t('Reference images') }] : []),
        ]} />
      {from === 'library' ? <FromLibrary wide={wide} disabled={busy} onPick={takePicture} />
        : from === 'references' ? <FromReferences wide={wide} disabled={busy} onPick={onPick} />
        : from === 'recent' ? (recent.length ? <PictureTiles pictures={recent} wide={wide} disabled={busy} onPick={takePicture} /> : <Nothing>{t('No results yet.')}</Nothing>)
        : tray.length ? <PictureTiles pictures={tray} wide={wide} disabled={busy} onPick={takePicture} />
        : <Nothing>{t('Pick pictures in the results: they stay here, also after a restart.')}</Nothing>}
    </div>
  )
}

/** The same choice in a panel at the button given. */
export function PicturePicker({ label, children, takes = 'picture', references, onPick }: { label: string; children: ReactNode; takes?: Takes; references?: boolean; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content aria-label={label} side="bottom" align="center" sideOffset={6} collisionPadding={8}
          className="scroll-thin z-50 flex max-h-[var(--radix-popover-content-available-height)] w-80 flex-col overflow-y-auto rounded-panel border bg-popover p-3 shadow-elevation-3 outline-none">
          <PictureSources takes={takes} references={references} onPick={(id) => { setOpen(false); onPick(id) }} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
