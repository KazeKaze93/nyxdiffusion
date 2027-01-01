import { Check, ChevronDown, Trash2 } from 'lucide-react'
import { Dialog, Popover } from 'radix-ui'
import { useEffect, useRef, useState } from 'react'

import { api } from '@/api'
import { DISABLED } from '@/components/Shell'
import { Button } from '@/components/ui/button'
import { FolderField } from '@/components/ui/folder'
import { stoppedHalfWay, wholeFolder } from '@/lib/folderParts'
import { openWatching } from '@/lib/watching'
import { cn } from '@/lib/utils'
import { fail, namedFew, useStore } from '@/store'
import type { Look } from '@/types'

import { LINK } from './controls'
import { changes, empty, fromWire, MAX_PARTS, same, wire, type Stack } from './stack'
import { useAdjust } from './store'
import { t } from '@/lib/i18n'

/* Looks: a grade saved under a name, put on another picture, on every
 * picture in work or on a folder. Brush parts are never in a look: their mask is of one picture. */

const MENU_ITEM =
  'flex h-7 w-full items-center gap-2 rounded px-2.5 text-left text-xs outline-none hover:bg-accent focus-visible:bg-accent disabled:pointer-events-none disabled:text-disabled-foreground'
const ICON = 'flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:bg-accent'
const FIELD = 'h-8 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

const said = (error: unknown) => (error instanceof Error ? error.message : String(error))
const brushesOf = (stack: Stack) => stack.parts.filter((part) => part.mask.kind === 'brush')

/** Put a look on the picture open: every section and the parts but brush ones; one undo step. */
function choose(look: Look | null) {
  const state = useAdjust.getState()
  const brushes = brushesOf(state.stack)
  const given = look ? fromWire(look.stack) : empty()
  const parts = [...brushes, ...given.parts.filter((part) => part.mask.kind !== 'brush')]
  const next: Stack = { ...given, parts: parts.slice(0, MAX_PARTS) }
  state.apply(next)
  state.setLook(look ? { name: look.name, stack: next } : null)
  const over = parts.length - MAX_PARTS
  if (over > 0) useStore.setState({ notice: t('{0} {0|part|parts} of the preset {0|was|were} left out: up to {1} on a picture.', over, MAX_PARTS), noticeUndo: null })
}

const countOf = (count: number) => t('{0} {0|picture|pictures}', count)

/** Watch a job of putting a look on many pictures; when it ends, say so (`done`, by how many
 * got it) with Undo, whose sentence ends with `after`. */
function watchEvery(jobId: string, done: (count: number) => string, after = '') {
  const stop = useStore.subscribe((state) => {
    const job = state.jobs.find((entry) => entry.id === jobId)
    if (!job || job.state === 'waiting' || job.state === 'running') return
    stop()
    // Stopped or failed half-way, the pictures done have their new version all the same.
    if (job.state !== 'done' && !job.pictures.length) return
    const notice = done(job.pictures.length)
    const run = async () => {
      try {
        const { taken, left, tray } = await api.adjustTakeBack(jobId)
        const back = t('Taken back from {0}.{1}{2}', countOf(taken), after, left ? t(' {0} {0|was|were} changed later and {0|stays as it is|stay as they are}.', left) : '')
        useStore.setState({ tray, error: '', notice: back, noticeUndo: null })
      } catch (error) {
        useStore.setState({ error: said(error) })
      }
    }
    useStore.setState({ ...(job.state === 'done' && { error: '' }), notice, noticeUndo: { notice, run: () => void run() } })
  })
}

function SaveDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const looks = useAdjust((state) => state.looks)
  const look = useAdjust((state) => state.look)
  const stack = useAdjust((state) => state.stack)
  const [name, setName] = useState('')
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState('')
  useEffect(() => {
    if (!open) return
    setName(look?.name ?? '')
    setAsking(false)
    setRefused('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  const clean = name.trim()
  const taken = looks.find((entry) => entry.name.toLowerCase() === clean.toLowerCase())
  const brushes = brushesOf(stack)
  const save = async () => {
    if (!clean) return
    if (taken && !asking) return setAsking(true)
    setBusy(true)
    try {
      const answer = await api.lookSave(clean, wire(stack))
      const kept = answer.looks
      const state = useAdjust.getState()
      state.setLooks(answer)
      state.setLook({ name: kept.find((entry) => entry.name.toLowerCase() === clean.toLowerCase())?.name ?? clean, stack: state.stack })
      useStore.setState({ error: '', notice: t('Saved the preset “{0}”.', clean), noticeUndo: null })
      onClose()
    } catch (error) {
      setRefused(said(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.6)]" />
        <Dialog.Content
          aria-describedby={undefined}
          onKeyDown={(event) => event.stopPropagation()}
          className="fixed left-1/2 top-1/2 z-50 flex w-[360px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-[10px] border bg-card p-4 shadow-lg outline-none"
        >
          <Dialog.Title className="text-md font-bold">{t('Save as a preset')}</Dialog.Title>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            {t('Name')}<input
              autoFocus
              className={cn(FIELD, 'text-foreground')}
              maxLength={40}
              value={name}
              onChange={(event) => {
                setName(event.target.value)
                setAsking(false)
              }}
              onKeyDown={(event) => event.key === 'Enter' && void save()}
            />
          </label>
          {brushes.length > 0 && (
            <p className="text-2xs leading-snug text-muted-foreground">
              {t('Left out:')}{' '}{brushes.map((part) => part.name).join(', ')}{t('. A painted part works only on this picture.')}</p>
          )}
          {asking && taken && <p className="text-xs">{t('Replace the preset “')}{taken.name}”?</p>}
          {refused && <p className="text-xs text-destructive">{refused}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={onClose}>
              {t('Cancel')}</Button>
            <Button size="sm" className={DISABLED} disabled={!clean || busy} onClick={() => void save()}>
              {asking ? t('Replace') : t('Save')}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function RenameDialog({ name, onClose }: { name: string | null; onClose: () => void }) {
  const [to, setTo] = useState('')
  const [refused, setRefused] = useState('')
  useEffect(() => {
    setTo(name ?? '')
    setRefused('')
  }, [name])
  const rename = async () => {
    if (!name || !to.trim() || to.trim() === name) return onClose()
    try {
      const answer = await api.lookRename(name, to.trim())
      const state = useAdjust.getState()
      state.setLooks(answer)
      if (state.look?.name === name) state.setLook({ ...state.look, name: to.trim() })
      onClose()
    } catch (error) {
      setRefused(said(error))
    }
  }
  return (
    <Dialog.Root open={name !== null} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.6)]" />
        <Dialog.Content
          aria-describedby={undefined}
          onKeyDown={(event) => event.stopPropagation()}
          className="fixed left-1/2 top-1/2 z-50 flex w-[360px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-[10px] border bg-card p-4 shadow-lg outline-none"
        >
          <Dialog.Title className="text-md font-bold">{t('Rename the preset “')}{name}”</Dialog.Title>
          <input autoFocus aria-label={t('New name')} className={FIELD} maxLength={40} value={to} onChange={(event) => setTo(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && void rename()} />
          {refused && <p className="text-xs text-destructive">{refused}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={onClose}>
              {t('Cancel')}</Button>
            <Button size="sm" className={DISABLED} disabled={!to.trim()} onClick={() => void rename()}>
              {t('Rename')}</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function EveryDialog({ look, onClose }: { look: Look | null; onClose: () => void }) {
  const tray = useStore((state) => state.tray)
  const [busy, setBusy] = useState(false)
  const pictures = tray.filter((picture) => !picture.params.page)
  const lettered = pictures.filter((picture) => picture.last === 'lettered').length
  const count = pictures.length
  const go = async () => {
    if (!look) return
    setBusy(true)
    try {
      const { job } = await api.adjustEvery({ name: look.name, stack: look.stack })
      useStore.getState().track(job)
      watchEvery(job.id, (count) => t('The preset {0} is on {1}.', look.name, countOf(count)))
      onClose()
    } catch (error) {
      useStore.setState({ error: said(error) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog.Root open={look !== null} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.6)]" />
        <Dialog.Content
          aria-describedby={undefined}
          onKeyDown={(event) => event.stopPropagation()}
          className="fixed left-1/2 top-1/2 z-50 flex w-[520px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-[10px] border bg-card p-4 shadow-lg outline-none"
        >
          <Dialog.Title className="text-md font-bold">{t('Put “')}{look?.name}{t('” on every picture in the tray')}</Dialog.Title>
          <div className="scroll-thin flex max-h-[40vh] flex-wrap gap-2 overflow-y-auto">
            {pictures.map((picture) => (
              <img key={picture.id} src={api.imageUrl(picture.clean || picture.id, 'thumb')} alt="" className="h-[72px] w-14 rounded object-cover" />
            ))}
          </div>
          <p className="text-xs leading-snug text-muted-foreground">
            {t('{0} {0|picture gets|pictures get} a new version with this preset. A picture adjusted before is adjusted again from what it was before, not on top.', count)}{lettered > 0 && t(' Lettered pictures are adjusted without their lettering ({0} of these).', lettered)}
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={onClose}>
              {t('Cancel')}</Button>
            <Button size="sm" className={DISABLED} disabled={!count || busy} onClick={() => void go()}>
              {t('Put it on {0} {0|picture|pictures}', count)}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** Shared with Finish a folder (Shell.tsx): usually the same output folder. */
const LAST_FOLDER = 'nyxdiffusion.finishFolder'

/** A look on every picture of a folder on the host's machine: taken in as one
 * new sheet on Pick, each with a new version. The path is typed: a browser cannot hand a
 * folder over. */
function FolderDialog({ look, onClose }: { look: Look | null; onClose: () => void }) {
  const [folder, setFolder] = useState('')
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState('')
  const [taken, setTaken] = useState<[number, number] | null>(null)
  const there = useRef(false)
  useEffect(() => {
    there.current = !!look
    return () => {
      there.current = false
    }
  }, [look])
  useEffect(() => {
    if (!look) return
    setRefused('')
    try {
      setFolder(window.localStorage.getItem(LAST_FOLDER) ?? '')
    } catch {
      setFolder('')
    }
  }, [look])
  const go = async () => {
    const path = folder.trim()
    if (!look || !path || busy) return
    setBusy(true)
    setRefused('')
    // Closed meanwhile: it is said on the page.
    const refuse = (why: string) => (there.current ? setRefused(why) : fail(why))
    try {
      const taken = await wholeFolder(`look ${look.name}`, path, (from) => api.adjustFolder(path, { name: look.name, stack: look.stack }, from), (part, done, all) => {
        setTaken([done, all])
        // The new sheet is on Pick at once, before its first picture is graded.
        void api
          .library()
          .then(({ sheets, tray }) => useStore.setState({ sheets, tray }))
          .catch((error) => useStore.setState({ error: said(error) }))
        if (!part.job) return
        useStore.getState().track(part.job)
        const left = part.skipped.length ? t(' · {0} skipped: {1}.', part.skipped.length, namedFew(part.skipped)) : ''
        watchEvery(
          part.job.id,
          (count) => t('The preset {0} is on {1} of the folder: a new batch in Results. A picture picked from it goes into the tray with the preset.{2}', look.name, countOf(count), left),
          t(' The batch stays in Results.'),
        )
      }, () => there.current)
      try {
        window.localStorage.setItem(LAST_FOLDER, path)
      } catch {
        // no storage: the folder is chosen again next time
      }
      if (taken.error) {
        refuse(stoppedHalfWay(taken.pictures, taken.left, said(taken.error)))
        return
      }
      if (!taken.pictures) {
        refuse(`${t('None of that folder\'s pictures could be read.')} ${namedFew(taken.skipped)}.`)
        return
      }
      const left = taken.skipped.length ? t(' · {0} skipped: {1}.', taken.skipped.length, namedFew(taken.skipped)) : ''
      useStore.setState({
        error: '',
        notice: taken.left ? stoppedHalfWay(taken.pictures, taken.left) : taken.batches > 1 ? t('{0} went into Results in {1} batches; the preset goes on each.{2}', countOf(taken.pictures), taken.batches, left) : t('{0} went into Results as one batch; the preset goes on each.{1}', countOf(taken.pictures), left),
        noticeUndo: null,
      })
      onClose()
    } catch (error) {
      const skipped: string[] = (error as { skipped?: string[] }).skipped ?? []
      refuse(skipped.length ? `${said(error)} ${namedFew(skipped)}.` : said(error))
    } finally {
      setBusy(false)
      setTaken(null)
    }
  }
  return (
    <Dialog.Root open={look !== null} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.6)]" />
        <Dialog.Content
          aria-describedby={undefined}
          onKeyDown={(event) => event.stopPropagation()}
          className="fixed left-1/2 top-1/2 z-50 flex w-[520px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-[10px] border bg-card p-4 shadow-lg outline-none"
        >
          <Dialog.Title className="text-md font-bold">{t('Put “')}{look?.name}{t('” on a folder')}</Dialog.Title>
          <p className="text-xs leading-snug text-muted-foreground">
            {t('All pictures in a folder on the engine\'s computer are added to Results, 64 to a batch. Each gets a version with this preset. Original files are only read.')}</p>
          <FolderField label={t('Folder')} value={folder} onChange={setFolder} />
          {refused && <p className="text-xs text-destructive">{refused}</p>}
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              className={cn(LINK, 'mr-auto')}
              title={t('New pictures in the folder get this preset as they arrive.')}
              onClick={() => {
                onClose()
                // The window gives the focus back first: the block takes it after that.
                window.setTimeout(() => openWatching({ kind: 'adjust', folder: folder.trim() || undefined, look: look ? { name: look.name, stack: look.stack } : undefined }), 0)
              }}
            >
              {t('Watch the folder for new pictures…')}</button>
            <Button variant="ghost" size="sm" onClick={onClose}>
              {t('Cancel')}</Button>
            <Button size="sm" className={DISABLED} disabled={!folder.trim() || busy} onClick={() => void go()}>
              {taken ? t('Taking {0} of {1}', ...taken) : busy ? t('Reading…') : t('Put it on the folder')}</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** The Look row at the top of the panel. */
export function LookRow() {
  const looks = useAdjust((state) => state.looks)
  const unusable = useAdjust((state) => state.unusable)
  const damaged = useAdjust((state) => state.damagedLooks)
  const look = useAdjust((state) => state.look)
  const stack = useAdjust((state) => state.stack)
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [every, setEvery] = useState<Look | null>(null)
  const [folderLook, setFolderLook] = useState<Look | null>(null)

  useEffect(() => {
    api
      .looks()
      .then((answer) => useAdjust.getState().setLooks(answer))
      .catch((error) => useStore.setState({ error: said(error) }))
  }, [])

  const inUse = look ? looks.find((entry) => entry.name === look.name) : undefined
  const changed = !!look && !same(look.stack, stack)
  const shown = look ? (changed ? t('{0} · changed', look.name) : look.name) : t('None')

  const remove = async (name: string) => {
    try {
      const answer = await api.lookDelete(name)
      const { deleted } = answer
      const state = useAdjust.getState()
      state.setLooks(answer)
      if (state.look?.name === name) state.setLook(null)
      const notice = t('The preset {0} is deleted.', name)
      const run = async () => {
        try {
          useAdjust.getState().setLooks(await api.lookRestore(deleted))
          useStore.setState({ notice: '', noticeUndo: null })
        } catch (error) {
          useStore.setState({ error: said(error) })
        }
      }
      useStore.setState({ error: '', notice, noticeUndo: { notice, run: () => void run() } })
    } catch (error) {
      useStore.setState({ error: said(error) })
    }
  }
  // The menu closes first; a dialog opened from it comes a moment later, so that the menu's
  // closing does not take the focus back from the dialog's field.
  const act = (what: () => void) => () => {
    setOpen(false)
    window.setTimeout(what, 0)
  }

  return (
    <div className="flex items-center gap-2">
      <span className="shrink-0 text-xs text-muted-foreground">{t('Preset')}</span>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button
            type="button"
            className="flex h-[30px] min-w-0 flex-1 items-center justify-between gap-1 rounded-md border border-input bg-background pl-2.5 pr-2 text-xs outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
          >
            <span className={cn('truncate', !look && 'text-muted-foreground')}>{shown}</span>
            <ChevronDown className="size-3.5 shrink-0" aria-hidden />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            align="start"
            sideOffset={4}
            collisionPadding={8}
            onKeyDown={(event) => event.stopPropagation()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            className="scroll-thin z-50 flex max-h-[60vh] w-[300px] flex-col gap-0.5 overflow-y-auto rounded-lg border bg-card p-1.5 shadow-lg outline-none"
          >
            <button type="button" className={MENU_ITEM} onClick={act(() => choose(null))}>
              <span className="w-3.5">{!look && <Check className="size-3.5" aria-hidden />}</span>
              {t('None')}</button>
            {looks.map((entry) => (
              <button key={entry.name} type="button" className={MENU_ITEM} onClick={act(() => choose(entry))}>
                <span className="w-3.5">{look?.name === entry.name && <Check className="size-3.5" aria-hidden />}</span>
                <span className="truncate">{entry.name}</span>
              </button>
            ))}
            {damaged && (
              <p className="mt-1 break-words border-t px-2.5 py-1.5 text-xs leading-snug text-destructive">
                {t('The file with your presets is damaged. It is kept as {0} in the program’s data folder.', damaged)}
              </p>
            )}
            {unusable.length > 0 && (
              <div role="group" aria-label={t('Cannot be used now')} className="mt-1 flex flex-col border-t pt-1">
                <p className="px-2.5 py-1 text-xs text-muted-foreground">{t('Cannot be used now')}</p>
                {unusable.map((entry, at) => (
                  <div key={at} className="flex items-start gap-2 py-1 pl-2.5 pr-1">
                    <div className="min-w-0 flex-1 text-xs leading-snug">
                      <p className="truncate" title={entry.name}>{entry.name}</p>
                      <p className="break-words text-muted-foreground">{entry.problem}</p>
                    </div>
                    <button type="button" aria-label={t('Delete “{0}”', entry.name)} title={t('Delete “{0}”', entry.name)} className={ICON} onClick={act(() => void remove(entry.name))}>
                      <Trash2 className="size-3.5" aria-hidden />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {inUse && (
              <>
                <div className="my-1 h-px bg-border" />
                {inUse.addon ? (
                  // A look of an add-on is changed by saving it under a name of one's own.
                  <p className="px-2 py-1 text-xs text-muted-foreground">{t('From the add-on “')}{inUse.addon}”</p>
                ) : (
                  <>
                    <button type="button" className={MENU_ITEM} onClick={act(() => setRenaming(inUse.name))}>
                      <span className="truncate">{t('Rename “')}{inUse.name}”…</span>
                    </button>
                    <button type="button" className={MENU_ITEM} onClick={act(() => void remove(inUse.name))}>
                      <span className="truncate">{t('Delete “')}{inUse.name}”</span>
                    </button>
                  </>
                )}
                <button type="button" className={MENU_ITEM} onClick={act(() => setEvery(inUse))}>
                  <span className="truncate">{t('Put “')}{inUse.name}{t('” on every picture in the tray…')}</span>
                </button>
                <button type="button" className={MENU_ITEM} onClick={act(() => setFolderLook(inUse))}>
                  <span className="truncate">{t('Put “')}{inUse.name}{t('” on a folder…')}</span>
                </button>
              </>
            )}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <button type="button" className={cn(LINK, 'shrink-0')} disabled={!changes(stack)} onClick={() => setSaving(true)}>
        {t('Save as a preset…')}</button>
      <SaveDialog open={saving} onClose={() => setSaving(false)} />
      <RenameDialog name={renaming} onClose={() => setRenaming(null)} />
      <EveryDialog look={every} onClose={() => setEvery(null)} />
      <FolderDialog look={folderLook} onClose={() => setFolderLook(null)} />
    </div>
  )
}
