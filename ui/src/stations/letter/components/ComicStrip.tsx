import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Popover } from 'radix-ui'
import { ArrowLeft, ArrowRight, ChevronDown, Copy, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react'

import { InsertLine, useOrdering, type Ordering } from '@/lib/ordering'
import { NO_BIN } from '@/lib/deleteMade'
import { t } from '@/lib/i18n'
import { Ask } from '@/stations/settings/Ask'
import { useStore as useWorks } from '@/store'

import { api, type SliceSettings } from '../api'
import { PRINT_DPI } from '../pageLayout'
import { comicNamed, comicPages, folderName, pageChanged, useStore } from '../store'
import type { ComicPageEntry } from '../types'
import { Button } from './controls'
import { SlicesDialog } from './SlicesDialog'

/* The pages of the open comic in a row under the page: what a comic is made of, in its order.
 * Going to another page saves the open one first (store.ts), so nothing asks before a click. */

const MENU = 'z-50 flex min-w-44 flex-col rounded-panel border bg-popover p-1 text-foreground shadow-elevation-3 outline-none'
const TILE = 'h-[72px] shrink-0 overflow-hidden rounded border outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

export function MenuItem({ icon, children, onClick, disabled, danger, title }: { icon?: ReactNode; children: ReactNode; onClick: () => void; disabled?: boolean; danger?: boolean; title?: string }) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      title={title}
      onClick={onClick}
      className={`flex h-8 items-center gap-2 rounded-md px-2 text-left text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:text-disabled-foreground ${danger ? 'text-cl-danger' : ''}`}
    >
      {icon}
      {children}
    </button>
  )
}

/** A saved page: a click opens it, a drag moves it, its menu does the rest. */
function PageTile({ entry, index, count, open, changed, ordering }: { entry: ComicPageEntry; index: number; count: number; open: boolean; changed: boolean; ordering: Ordering }) {
  const [menu, setOpen] = useState(false)
  // The page the menu was opened on: the strip may be read anew under it, and another page have the number.
  const seen = useRef(entry.stands)
  const setMenu = (open: boolean) => {
    if (open) seen.current = entry.stands
    setOpen(open)
  }
  const size = useStore((state) => state.page.size)
  const { openComicPage, duplicatePage, movePage, deletePage } = useStore.getState()
  const act = (work: () => void) => () => {
    setMenu(false)
    work()
  }
  return (
    <div
      {...ordering.item(index)}
      className={`group relative shrink-0 ${ordering.dragged === index ? 'opacity-40' : ''}`}
    >
      <InsertLine side={ordering.side(index)} axis="x" gap={6} />
      <button
        type="button"
        {...ordering.handle(index, t('Page {0}', index + 1))}
        onKeyDown={ordering.keys(index, count)}
        aria-current={open ? 'page' : undefined}
        aria-label={open && changed ? t('Page {0}, changed since it was saved', index + 1) : t('Page {0}', index + 1)}
        onClick={() => !open && void openComicPage(entry.number)}
        onContextMenu={(event) => {
          event.preventDefault()
          setMenu(true)
        }}
        className={`${TILE} block bg-cl-raised ${open ? 'border-cl-accent ring-1 ring-cl-accent' : 'border-cl-border hover:border-cl-muted'}`}
        style={{ minWidth: Math.min(96, (72 * size[0]) / size[1]) }}
      >
        <img src={api.comicThumbUrl(entry)} alt="" loading="lazy" decoding="async" draggable={false} className="h-full w-auto" />
      </button>
      <span className={`mt-0.5 flex items-center justify-center gap-1 text-2xs leading-4 tabular-nums ${open ? 'font-semibold text-cl-text' : 'text-cl-muted'}`}>
        {index + 1}
        {open && changed && <span className="size-1.5 rounded-full bg-cl-warning" />}
      </span>
      <Popover.Root open={menu} onOpenChange={setMenu}>
        <Popover.Trigger asChild>
          <button
            type="button"
            aria-label={t('What to do with page {0}', index + 1)}
            aria-haspopup="menu"
            className={`absolute right-0.5 top-0.5 flex size-5 items-center justify-center rounded bg-cl-bg/85 text-cl-text outline-none hover:bg-cl-bg focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring group-hover:opacity-100 ${menu ? '' : 'opacity-0'}`}
          >
            <MoreHorizontal className="size-3.5" aria-hidden />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content role="menu" aria-label={t('Page {0}', index + 1)} side="top" align="start" sideOffset={6} collisionPadding={8} className={MENU}>
            <MenuItem icon={<Copy className="size-3.5" aria-hidden />} onClick={act(() => void duplicatePage(entry.number))}>
              {t('Duplicate')}</MenuItem>
            <MenuItem icon={<ArrowLeft className="size-3.5" aria-hidden />} disabled={index === 0} onClick={act(() => void movePage(entry.number, index - 1))}>
              {t('Move left')}</MenuItem>
            <MenuItem icon={<ArrowRight className="size-3.5" aria-hidden />} disabled={index === count - 1} onClick={act(() => void movePage(entry.number, index + 1))}>
              {t('Move right')}</MenuItem>
            <MenuItem danger icon={<Trash2 className="size-3.5" aria-hidden />} onClick={act(() => void deletePage(entry.number, seen.current))}>
              {t('Delete')}</MenuItem>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  )
}

const FIELD = 'h-7 min-w-0 flex-1 rounded border border-cl-border bg-cl-raised px-2 text-xs text-cl-text placeholder:text-placeholder'

/** A saved comic in the list: a click opens it, its menu names it otherwise, copies and deletes it. */
function ComicRow({ project, count, open, onOpen, onDone }: { project: string; count: number; open: boolean; onOpen: () => void; onDone: () => void }) {
  const [menu, setMenu] = useState(false)
  const [name, setName] = useState<string | null>(null)
  const [why, setWhy] = useState('')
  const [busy, setBusy] = useState(false)
  const row = useRef<HTMLButtonElement>(null)
  const { renameComic, copyComic, deleteComic } = useStore.getState()
  const act = (work: () => void) => () => {
    setMenu(false)
    onDone()
    work()
  }
  const back = () => {
    setName(null)
    setWhy('')
    setTimeout(() => row.current?.focus(), 0)
  }
  if (name !== null)
    return (
      <form
        className="flex flex-col gap-1 p-1"
        onSubmit={async (event) => {
          event.preventDefault()
          if (!name.trim() || busy) return
          setBusy(true)
          const refused = await renameComic(project, name)
          setBusy(false)
          if (refused) setWhy(refused)
          else back()
        }}
      >
        <span className="flex items-center gap-1.5">
          <input
            autoFocus
            data-rename
            value={name}
            maxLength={60}
            aria-label={t('New name of {0}', project)}
            aria-invalid={!!why}
            spellCheck={false}
            onFocus={(event) => event.target.select()}
            onChange={(event) => {
              setName(event.target.value)
              setWhy('')
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return
              // Only the field is left; the list stays.
              event.preventDefault()
              event.stopPropagation()
              back()
            }}
            className={FIELD}
          />
          <button type="submit" disabled={!name.trim() || busy} className="h-7 shrink-0 rounded border border-cl-border bg-cl-raised px-2 text-xs hover:border-cl-muted disabled:text-disabled-foreground">
            {t('Rename')}</button>
        </span>
        {why && <span role="alert" className="text-2xs text-cl-danger">{why}</span>}
      </form>
    )
  return (
    <div
      className="group flex items-center"
      onContextMenu={(event) => {
        event.preventDefault()
        setMenu(true)
      }}
    >
      <button
        ref={row}
        type="button"
        role="menuitem"
        onClick={onOpen}
        className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
      >
        <span title={project} className={`min-w-0 flex-1 truncate ${open ? 'font-semibold' : ''}`}>{project}</span>
        <span className="text-2xs tabular-nums text-muted-foreground">{count}</span>
      </button>
      <Popover.Root open={menu} onOpenChange={setMenu}>
        <Popover.Trigger asChild>
          <button
            type="button"
            aria-label={t('What to do with the comic {0}', project)}
            aria-haspopup="menu"
            className={`flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring ${menu ? 'bg-accent' : ''}`}
          >
            <MoreHorizontal className="size-3.5" aria-hidden />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content role="menu" aria-label={project} side="right" align="start" sideOffset={6} collisionPadding={8} className={MENU} onCloseAutoFocus={(event) => name !== null && event.preventDefault()}>
            <MenuItem
              icon={<Pencil className="size-3.5" aria-hidden />}
              onClick={() => {
                setMenu(false)
                setName(project)
              }}
            >
              {t('Rename')}</MenuItem>
            <MenuItem icon={<Copy className="size-3.5" aria-hidden />} onClick={act(() => void copyComic(project))}>
              {t('Duplicate')}</MenuItem>
            <MenuItem danger icon={<Trash2 className="size-3.5" aria-hidden />} onClick={act(() => void deleteComic(project))}>
              {t('Delete')}</MenuItem>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  )
}

/** Which comic it is: the saved ones to open, and a field to start another. */
function ComicName() {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const project = useStore((state) => folderName(state.page.project))
  const comics = useStore((state) => state.comics)
  const names = [...new Set((comics ?? []).map((entry) => entry.project))]
  const choose = (chosen: string) => {
    setOpen(false)
    setName('')
    if (chosen !== project) void useStore.getState().chooseComic(chosen)
  }
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-haspopup="menu"
          aria-label={t('Comic: {0}', project)}
          title={t('Open another comic, or start a new one')}
          className="flex h-7 w-full items-center gap-1 rounded border border-cl-border bg-cl-raised px-2 text-xs text-cl-text outline-none hover:border-cl-muted focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
        >
          <span className="min-w-0 flex-1 truncate text-left">{project}</span>
          <ChevronDown className="size-3.5 shrink-0 text-cl-muted" aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content role="menu" aria-label={t('Comics')} side="top" align="start" sideOffset={6} collisionPadding={8} className={`${MENU} w-60`}
          // Escape in the field of another name leaves the field alone.
          onEscapeKeyDown={(event) => event.target instanceof Element && event.target.closest('[data-rename]') && event.preventDefault()}
        >
          <div className="scroll-thin flex max-h-60 flex-col overflow-y-auto">
            {names.map((entry) => (
              <ComicRow key={entry} project={entry} open={entry === project} count={(comics ?? []).filter((page) => page.project === entry).length} onOpen={() => choose(entry)} onDone={() => setOpen(false)} />
            ))}
          </div>
          <form
            className={`flex items-center gap-1.5 p-1 ${names.length ? 'mt-1 border-t border-border pt-2' : ''}`}
            onSubmit={(event) => {
              event.preventDefault()
              if (name.trim()) choose(comicNamed(comics ?? [], name))
            }}
          >
            <input
              value={name}
              maxLength={60}
              aria-label={t('Name of a new comic')}
              placeholder={t('Name of a new comic')}
              spellCheck={false}
              onChange={(event) => setName(event.target.value)}
              className={FIELD}
            />
            <button type="submit" disabled={!name.trim()} className="h-7 shrink-0 rounded border border-cl-border bg-cl-raised px-2 text-xs hover:border-cl-muted disabled:text-disabled-foreground">
              {t('New')}</button>
          </form>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

export function ComicStrip() {
  const page = useStore((state) => state.page)
  const comics = useStore((state) => state.comics)
  const failed = useStore((state) => state.comicsFailed)
  const savedAs = useStore((state) => state.savedAs)
  const changed = useStore(pageChanged)
  const deletedFrom = useStore((state) => state.deletedFrom)
  const askedForever = useStore((state) => state.askedForever)
  const built = useStore((state) => state.slots.page !== null)
  const { loadComics, newPage, savePage, restorePage, movePage, deleteComic } = useStore.getState()
  const ordering = useOrdering({
    axis: 'x',
    onMove: (from, to) => {
      const page = comicPages(useStore.getState())[from]
      if (page) void movePage(page.number, to)
    },
  })
  useEffect(() => {
    void useStore.getState().loadComics()
    // A page moved or deleted: the pictures of pages in the tray name them by number.
    const follow = () => void useWorks.getState().loadLibraryAgain()
    window.addEventListener('nyx:comic-pages', follow)
    return () => window.removeEventListener('nyx:comic-pages', follow)
  }, [loadComics])
  if (comics === null) {
    if (!failed) return null
    return (
      <section aria-label={t('Pages of the comic')} className="flex shrink-0 items-center gap-3 border-t border-cl-border bg-cl-surface px-3 py-2 text-xs text-cl-muted">
        {t('The pages of the comic could not be read.')}
        <Button onClick={() => void loadComics()}>{t('Try again')}</Button>
      </section>
    )
  }
  const pages = comicPages({ comics, page })
  const saved = savedAs !== null && pages.some((entry) => entry.number === savedAs.number)
  return (
    <section aria-label={t('Pages of the comic')} className="flex shrink-0 items-center gap-3 border-t border-cl-border bg-cl-surface px-3 py-2">
      {askedForever && (
        <Ask title={t('Permanently delete “{0}”?', askedForever)} yes={t('Delete permanently')} destructive busy={false}
          onClose={() => useStore.setState({ askedForever: null })} onYes={() => void deleteComic(askedForever, true)}>
          <p>{NO_BIN()}</p>
        </Ask>
      )}
      <div className="flex w-36 shrink-0 flex-col gap-1">
        <ComicName />
        <span className="flex h-6 items-center text-2xs text-cl-muted">
          {deletedFrom === folderName(page.project) ? (
            <Button variant="quiet" onClick={() => void restorePage()} title={t('Put the page deleted last back in its place')}>
              {t('Bring the page back')}</Button>
          ) : (
            t('{0} {0|page|pages}', pages.length)
          )}
        </span>
      </div>
      <div {...ordering.list} className="scroll-thin flex min-w-0 flex-1 items-start gap-2 overflow-x-auto p-1">
        {pages.map((entry, index) => (
          <PageTile key={entry.number} entry={entry} index={index} count={pages.length} open={saved && savedAs?.number === entry.number} changed={changed} ordering={ordering} />
        ))}
        {/* The open page while it is not in the comic: here it would go. */}
        {!saved && built && (
          <button
            type="button"
            onClick={() => void savePage()}
            title={t('Save the open page as the last page of this comic')}
            className={`${TILE} flex w-28 flex-col items-center justify-center gap-1 border-dashed border-cl-accent px-1 text-center text-2xs text-cl-text hover:bg-cl-accent/10`}
          >
            <Plus className="size-4" aria-hidden />
            {t('Add this page to the comic')}</button>
        )}
        {saved && (
          <button
            type="button"
            aria-label={t('New page')}
            title={t('A new empty page after the last one')}
            onClick={() => void newPage()}
            className={`${TILE} flex w-[54px] items-center justify-center border-dashed border-cl-border text-cl-muted hover:border-cl-muted hover:text-cl-text`}
          >
            <Plus className="size-5" aria-hidden />
          </button>
        )}
      </div>
      <ExportMenu />
    </section>
  )
}

/** Save a file the page holds under this name. */
function download(blob: Blob, name: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
}

/** The page as a finished picture, or the whole comic as one file. */
function ExportMenu() {
  const [open, setOpen] = useState(false)
  const [slicing, setSlicing] = useState(false)
  const busy = useStore((state) => state.busy)
  const built = useStore((state) => state.slots.page !== null)
  const count = useStore((state) => comicPages(state).length)
  const say = (error: unknown) => useStore.setState({ error: error instanceof Error ? error.message : String(error) })
  /** The file is saved: what is said of it, with the pages whose picture is without some letters. */
  const done = (told: string[], leftOut: string, warning = false) =>
    useStore.setState({ status: [...told, leftOut && t('Letters no font has are left out on pages: {0}', leftOut.replaceAll(',', ', '))].filter(Boolean).join(' · '), warning: warning || !!leftOut, error: null })
  const run = (work: () => Promise<void>) => () => {
    setOpen(false)
    void work().catch(say)
  }
  const toTray = run(async () => {
    // Saved first, so that the picture in the tray opens as a page again.
    if (!(await useStore.getState().savePage())) return
    const { page, slots } = useStore.getState()
    if (!slots.page) return
    const name = t('{0} page {1}', page.project, String(page.number).padStart(2, '0'))
    await useWorks.getState().keepPage(slots.page.session, name, { project: page.project, number: page.number })
  })
  const toFile = run(async () => {
    if (!(await useStore.getState().savePage())) return
    const { page, slots } = useStore.getState()
    if (!slots.page) return
    const answer = await fetch(api.imageUrl(slots.page.session, 'result', slots.page.version))
    if (!answer.ok) throw new Error(t('The page could not be read.'))
    download(await answer.blob(), `${folderName(page.project)}_${String(page.number).padStart(2, '0')}.png`)
  })
  const whole = (as: 'pdf' | 'cbz' | 'zip') =>
    run(async () => {
      if (!(await useStore.getState().keepOpen())) return
      const project = folderName(useStore.getState().page.project)
      const { blob, leftOut } = await api.exportComic(project, as)
      download(blob, `${project}.${as}`)
      done([t('The comic was exported: {0}', `${project}.${as}`)], leftOut)
    })
  const print = run(async () => {
    if (!(await useStore.getState().keepOpen())) return
    const project = folderName(useStore.getState().page.project)
    const { blob, small, leftOut } = await api.exportPrint(project)
    const name = `${project}_print.pdf`
    download(blob, name)
    const made = t('The comic was exported: {0}', name)
    const low = small.map(([page, dpi]) => t('page {0} ({1} dpi)', page, dpi)).join(', ')
    done([made, low && t('Pictures under {0} dpi: {1}', PRINT_DPI, low)], leftOut, small.length > 0)
  })
  const slices = (settings: SliceSettings) =>
    run(async () => {
      if (!(await useStore.getState().keepOpen())) return
      const project = folderName(useStore.getState().page.project)
      const { blob, count, through, leftOut } = await api.exportSlices(project, settings)
      download(blob, `${project}_slices.zip`)
      const made = t('The comic was exported: {0} {0|slice|slices}.', count)
      done([through ? `${made} ${t('{0} {0|cut goes|cuts go} through a drawing: there was no space between panels.', through)}` : made], leftOut)
    })()
  const head = 'px-2 pb-0.5 pt-1.5 text-2xs text-muted-foreground'
  return (
    <>
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-haspopup="menu"
          disabled={!built || busy}
          className="flex h-7 shrink-0 items-center gap-1 rounded border border-cl-border bg-cl-raised px-2 text-xs outline-none hover:border-cl-muted focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:text-disabled-foreground"
        >
          {t('Export')}
          <ChevronDown className="size-3.5 text-cl-muted" aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content role="menu" aria-label={t('Export')} align="end" sideOffset={6} collisionPadding={8} className={`${MENU} w-60`}>
          <span className={head}>{t('This page as a picture')}</span>
          <MenuItem onClick={toTray}>{t('Add to tray')}</MenuItem>
          <MenuItem onClick={toFile}>{t('PNG file')}</MenuItem>
          <span className={`${head} mt-1 border-t border-border`}>{t('The whole comic, {0} {0|page|pages}', count)}</span>
          <MenuItem disabled={!count} onClick={whole('pdf')}>{t('PDF')}</MenuItem>
          <MenuItem disabled={!count} onClick={print} title={t('Pages at the size they are cut to, with their bleed, in RGB. Choose the size in Page.')}>{t('PDF for print')}</MenuItem>
          <MenuItem disabled={!count} onClick={whole('cbz')}>{t('CBZ, for comic readers')}</MenuItem>
          <MenuItem disabled={!count} onClick={whole('zip')}>{t('PNG pages in a ZIP')}</MenuItem>
          <MenuItem disabled={!count} onClick={() => { setOpen(false); setSlicing(true) }}>{t('Webtoon slices…')}</MenuItem>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
    {slicing && <SlicesDialog onClose={() => setSlicing(false)} onExport={slices} />}
    </>
  )
}
