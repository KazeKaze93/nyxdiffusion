import { useEffect, useState } from 'react'
import { FolderOpen } from 'lucide-react'

import { Button, ICON_GHOST } from '@/components/ui/button'
import { active } from '@/components/Shell'
import { fileSize } from '@/lib/fileSize'
import { t } from '@/lib/i18n'
import { libraryPlace, lookAtPlace, moveLibrary, openLibrary, removeOldLibrary, type LibraryLook, type LibraryPlace } from '@/lib/libraryPlace'
import { askFolder, noFolders, openFolder } from '@/lib/saving'
import { fail, useStore } from '@/store'
import { Ask } from './Ask'

const FOLDER = 'min-w-0 flex-1 truncate [direction:rtl] text-left'

/** The folder of the whole library: moved to another one, another library opened in its place, and the
 * copies a move left behind. */
export function LibraryFolder() {
  const [place, setPlace] = useState<LibraryPlace | null>(null)
  const [look, setLook] = useState<LibraryLook | null>(null)
  const [removing, setRemoving] = useState(false)
  const [another, setAnother] = useState('')
  const [busy, setBusy] = useState(false)
  const working = useStore((state) => active(state.jobs).length > 0)
  const read = () => libraryPlace().then(setPlace, fail)
  useEffect(() => void read(), [])
  const why = noFolders()
  const old = place?.old
  const waits = why || (old ? t('Remove the old copy first.') : working ? t('Wait until the work in progress ends.') : undefined)
  const during = async (work: () => Promise<void>) => {
    setBusy(true)
    await work().catch(fail)
    setBusy(false)
  }
  const choose = () => during(async () => {
    const chosen = await askFolder(place?.folder ?? '')
    const found = chosen ? await lookAtPlace(chosen) : null
    // The question opens at rest: its first button takes the focus only when it can be pressed.
    setBusy(false)
    setLook(found)
  })
  const move = () => during(async () => {
    try {
      if (look) await moveLibrary(look.to)
    } finally {
      setLook(null)
    }
  })
  /** Asks about the library in a folder: the one given, or one chosen in the window of the system. */
  const askOpen = (folder?: string) => during(async () => {
    const chosen = folder ?? (await askFolder(place?.folder ?? ''))
    const found = chosen ? await openLibrary(chosen, false) : null
    setBusy(false)
    setAnother(found ?? '')
  })
  const openAnother = () => during(async () => {
    try {
      await openLibrary(another, true)
    } finally {
      setAnother('')
    }
  })
  const remove = () => during(async () => {
    try {
      const made = old && (await removeOldLibrary(old.files))
      if (!made) return
      const kept = made.changed ? ` ${t('{0} {0|file|files} changed since the move and stayed.', made.changed)}` : ''
      useStore.setState(made.left
        ? { notice: '', error: t('{0} {0|file|files} of the old copy could not be deleted: another program is using them or they are read-only.', made.left) + kept }
        : { error: '', notice: t('The old copy was removed, {0}.', fileSize(made.freed)) + kept, noticeUndo: null })
    } finally {
      setRemoving(false)
      await read()
    }
  })
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{t('Folder of the library')}</h3>
      <p className="text-xs leading-snug text-muted-foreground">
        {why ? t('The library is moved in the NyxDiffusion window.') : t('Pictures, videos, recipes, settings, backups and the database. It can be moved to another folder or disk with everything in it.')}
      </p>
      <ul aria-label={t('Folder of the library')} className="divide-y rounded-[6px] border bg-card">
        <li data-library="now" className="flex min-h-10 items-center gap-2 px-3 py-1 text-sm">
          <span title={place?.folder} className={FOLDER}><bdi>{place?.folder}</bdi></span>
          {place && (
            <button type="button" className={ICON_GHOST} aria-label={t('Open the folder of the library')} title={t('Open the folder')} onClick={() => openFolder(place.folder)}>
              <FolderOpen aria-hidden />
            </button>
          )}
          <Button variant="outline" size="sm" disabled={!!why || !place || working || !!old || busy} busy={busy && !look && !removing} onClick={() => void choose()}
            title={waits}>
            {t('Move to another folder…')}
          </Button>
        </li>
        {place?.earlier && (
          <li data-library="earlier" className="flex min-h-10 items-center gap-2 px-3 py-1 text-sm">
            <span className="shrink-0 text-muted-foreground">{t('Earlier library')}</span>
            <span title={place.earlier} className={FOLDER}><bdi>{place.earlier}</bdi></span>
            <button type="button" className={ICON_GHOST} aria-label={t('Open the folder of the earlier library')} title={t('Open the folder')} onClick={() => openFolder(place.earlier ?? '')}>
              <FolderOpen aria-hidden />
            </button>
            <Button variant="outline" size="sm" disabled={working || !!old || busy} title={waits} onClick={() => void askOpen(place.earlier ?? '')}>{t('Use this library…')}</Button>
          </li>
        )}
        {place?.unfinished && (
          <li data-library="unfinished" className="flex min-h-10 items-center gap-2 px-3 py-1 text-sm">
            <span className="shrink-0 text-muted-foreground">{t('Unfinished copy')}</span>
            <span title={place.unfinished} className={FOLDER}><bdi>{place.unfinished}</bdi></span>
            <button type="button" className={ICON_GHOST} aria-label={t('Open the folder of the unfinished copy')} title={t('Open the folder')} onClick={() => openFolder(place.unfinished ?? '')}>
              <FolderOpen aria-hidden />
            </button>
          </li>
        )}
        {old && (
          <li data-library="old" className="flex min-h-10 items-center gap-2 px-3 py-1 text-sm">
            <span className="shrink-0 text-muted-foreground">{t('Old copy')}</span>
            <span title={old.folder} className={FOLDER}><bdi>{old.folder}</bdi></span>
            <span className="shrink-0 text-right text-xs tabular-nums text-muted-foreground">{fileSize(old.bytes)}</span>
            <button type="button" className={ICON_GHOST} aria-label={t('Open the folder of the old copy')} title={t('Open the folder')} onClick={() => openFolder(old.folder)}>
              <FolderOpen aria-hidden />
            </button>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => setRemoving(true)}>{t('Remove the old copy…')}</Button>
          </li>
        )}
      </ul>
      {place?.unfinished && (
        <p className="text-xs leading-snug text-muted-foreground">{t('The unfinished copy was left by a move that was broken off. NyxDiffusion does not use it: delete the folder yourself if you do not need it.')}</p>
      )}
      <Button variant="outline" size="sm" className="self-start" disabled={!!why || !place || working || !!old || busy} title={waits} onClick={() => void askOpen()}>
        {t('Use another library…')}
      </Button>
      {another && place && (
        <Ask title={t('Use another library?')} yes={t('Use it and restart')} busy={busy} onYes={() => void openAnother()} onClose={() => setAnother('')}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md bg-secondary px-2 py-1.5 text-xs">
            <dt className="text-muted-foreground">{t('In use now')}</dt>
            <dd className="[overflow-wrap:anywhere]">{place.folder}</dd>
            <dt className="text-muted-foreground">{t('The other one')}</dt>
            <dd className="[overflow-wrap:anywhere]">{another}</dd>
          </dl>
          <p>{t('NyxDiffusion restarts with the pictures, recipes and settings of that library. The one in use now stays on the disk as it is, and you can go back to it here.')}</p>
          <p>{t('A comic page left open in Letter loses its pictures. Save it in its comic first.')}</p>
        </Ask>
      )}
      {look && place && (
        <Ask title={t('Move the library?')} yes={t('Move and restart')} busy={busy} onYes={() => void move()} onClose={() => setLook(null)}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md bg-secondary px-2 py-1.5 text-xs">
            <dt className="text-muted-foreground">{t('Old folder')}</dt>
            <dd className="[overflow-wrap:anywhere]">{place.folder}</dd>
            <dt className="text-muted-foreground">{t('New folder')}</dt>
            <dd className="[overflow-wrap:anywhere]">{look.to}</dd>
            <dt className="text-muted-foreground">{t('Size')}</dt>
            <dd className="tabular-nums">{t('{0} {0|file|files}', look.files)} · {fileSize(look.bytes)}</dd>
            {look.free !== null && (
              <>
                <dt className="text-muted-foreground">{t('Free there')}</dt>
                <dd className="tabular-nums">{fileSize(look.free)}</dd>
              </>
            )}
          </dl>
          <p>{t('NyxDiffusion restarts, copies the library and compares every file. Until all of it is there, the library stays where it is now, even if the copying is broken off.')}</p>
          <p>{t('The old copy stays on the disk until you remove it here.')}</p>
          {look.synced && <p className="text-warning">{t('This folder is synced by {0}. Syncing can damage the database of the library or bring back an old one, most of all with two computers. A folder that is not synced is safer.', look.synced)}</p>}
        </Ask>
      )}
      {removing && old && (
        <Ask title={t('Remove the old copy of the library?')} yes={t('Remove the old copy')} destructive busy={busy} onYes={() => void remove()} onClose={() => setRemoving(false)}>
          <p className="tabular-nums">{t('{0} {0|file|files}', old.files)} · {fileSize(old.bytes)}</p>
          <p className="rounded-md bg-secondary px-2 py-1.5 text-xs [overflow-wrap:anywhere]">{old.folder}</p>
          <p>{t('The library in use stays as it is. Only the files that were copied go; what was added or changed in the old folder since then stays.')}</p>
          <p>{t('The files go to the Recycle Bin. Any that do not fit are permanently deleted.')}</p>
        </Ask>
      )}
    </section>
  )
}
