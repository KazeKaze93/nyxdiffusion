import { useEffect, useRef, useState } from 'react'
import { Copy, FolderOpen, Trash2 } from 'lucide-react'

import { Button, ICON_GHOST, SMALL_OUTLINE } from '@/components/ui/button'
import { Choices } from '@/components/ui/controls'
import { BringBack } from '@/components/RestoredMessage'
import { api } from '@/api'
import { fileSize } from '@/lib/fileSize'
import { t } from '@/lib/i18n'
import { HOW_BACK, useRestored } from '@/lib/restored'
import { cn } from '@/lib/utils'
import { fail, useStore } from '@/store'
import type { Disk, StoragePart, StorageState } from '@/types'
import { active } from '@/components/Shell'
import { Ask } from './Ask'
import { LibraryFolder } from './LibraryFolder'
import { SaveFolders } from './SaveFolders'

const PART_WORDS: Record<StoragePart['id'], string> = {
  pictures: t('Pictures and drafts'),
  films: t('Videos'),
  sounds: t('Sounds'),
  meshes: t('3D models'),
  references: t('Reference images'),
  previews: t('Previews of styles'),
  fonts: t('Fonts'),
  backups: t('Backups of the library'),
  cache: t('Samples of fonts'),
  small: t('Small copies of pictures'),
  temporary: t('Temporary files'),
  checkpoints: t('Checkpoints'),
  loras: t('LoRAs'),
  embeddings: t('Embeddings'),
  tools: t('Optional models'),
}
const MODELS: StoragePart['id'][] = ['checkpoints', 'loras', 'embeddings', 'tools']

/** What goes with each kind when it is deleted, beyond its files. */
const LOSES: Partial<Record<StoragePart['id'], string>> = {
  pictures: t('Every picture in Results and in the library goes: drafts, those you picked and those you finished. The statistics keep counting them.'),
  films: t('Every video in the library goes. The statistics keep counting them.'),
  sounds: t('Every sound in the library goes. The statistics keep counting them.'),
  meshes: t('Every 3D model in the library goes. The statistics keep counting them.'),
  references: t('Every reference image goes, with the poses set on them.'),
  previews: t('The styles stay and show no picture until a new one is made.'),
  fonts: t('Comics and watermarks that use these fonts will show another one.'),
  backups: t('Without them an earlier state of the library cannot be brought back.'),
  cache: t('They are fetched again when they are wanted.'),
  small: t('The pictures stay. Their small copies are made again as you look through the library, which is slower the first time. Every picture is read through before, which takes minutes in a large library.'),
  temporary: t('Unfinished files of work that was broken off, and archives already handed out.'),
  checkpoints: t('Without a checkpoint no picture can be generated.'),
  tools: t('The tools that need these models stop working until they are downloaded again.'),
}

/** Small copies that stayed, for they are all that is left to see of a damaged picture. */
const unread = (kept: number) => (kept ? ` ${t('{0} small {0|copy|copies} stayed: the {0|picture|pictures} behind {0|it|them} {0|is|are} damaged.', kept)}` : '')

/** The question before a part of the storage is deleted: what, where, how much, and whether it can
 * be had back. Enter and Escape both keep everything. */
function DeletePart({ part, bin, onClose, onDeleted }: { part: StoragePart; bin: boolean; onClose: () => void; onDeleted: () => void }) {
  const [busy, setBusy] = useState(false)
  const recycled = bin && !part.again
  const go = async () => {
    setBusy(true)
    try {
      const { freed, left, first, kept } = await api.deleteStorage(part)
      useStore.setState(
        left
          ? { notice: '', error: t('{0} {0|file|files} could not be deleted: another program is using them or they are read-only. For example, {1}', left, first ?? '') }
          : { error: '', notice: recycled ? t('{0} moved to the Recycle Bin.', fileSize(freed)) : t('Freed {0}.', fileSize(freed)) + unread(kept), noticeUndo: null },
      )
    } catch (error) {
      fail(error)
    }
    onClose()
    onDeleted()
  }
  return (
    <Ask title={t('Delete everything in “{0}”?', PART_WORDS[part.id])} yes={t('Delete')} destructive busy={busy} onYes={() => void go()} onClose={onClose}>
      <p className="tabular-nums">{t('{0} {0|file|files}', part.files)} · {fileSize(part.bytes)}</p>
      <ul className="flex flex-col gap-1 rounded-md bg-secondary px-2 py-1.5 text-xs">
        {(part.folders.length ? part.folders : [part.folder]).map((folder) => <li key={folder} className="[overflow-wrap:anywhere]">{folder}</li>)}
      </ul>
      {LOSES[part.id] && <p>{LOSES[part.id]}</p>}
      {part.shared && <p className="text-warning">{t('Some files are outside the NyxDiffusion folder. Deleting them also removes them from any other program that uses them.')}</p>}
      <p>{recycled ? t('The files go to the Recycle Bin. Any that do not fit are permanently deleted.') : t('The files will be permanently deleted.')}</p>
    </Ask>
  )
}

/** The question before all that can be made again is cleared at once. */
function ClearAgain({ parts, onClose, onCleared }: { parts: StoragePart[]; onClose: () => void; onCleared: () => void }) {
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true)
    try {
      const { freed, left, first, kept: damaged, changed } = await api.clearStorage(Object.fromEntries(parts.map((part) => [part.id, part.files])))
      const kept = changed.length ? ` ${t('Some of it changed meanwhile and stayed: look at the sizes and clear it again.')}` : ''
      useStore.setState(
        left
          ? { notice: '', error: t('{0} {0|file|files} could not be deleted: another program is using them or they are read-only. For example, {1}', left, first ?? '') }
          : { error: '', notice: t('Freed {0}.', fileSize(freed)) + unread(damaged) + kept, noticeUndo: null },
      )
    } catch (error) {
      fail(error)
    }
    onClose()
    onCleared()
  }
  return (
    <Ask title={t('Clear cache and temporary files?')} yes={t('Clear')} destructive busy={busy} onYes={() => void go()} onClose={onClose}>
      <ul className="flex flex-col gap-2">
        {parts.map((part) => (
          <li key={part.id}>
            <p className="flex justify-between gap-3 font-semibold"><span>{PART_WORDS[part.id]}</span><span className="font-normal tabular-nums">{fileSize(part.bytes)}</span></p>
            <p className="text-xs text-muted-foreground">{LOSES[part.id]}</p>
          </li>
        ))}
      </ul>
      <p>{t('These files will be permanently deleted. Your pictures, models, recipes, settings and backups are not touched.')}</p>
    </Ask>
  )
}

/** What takes the room, each kind with its size, its folder and its bin. */
function Parts({ title, about, parts, onDelete, onClear }: { title: string; about?: string; parts: StoragePart[]; onDelete: (part: StoragePart) => void; onClear?: () => void }) {
  const working = useStore((state) => active(state.jobs).length > 0)
  const whole = parts.reduce((sum, part) => sum + part.bytes, 0)
  const open = (id: StoragePart['id']) => void api.openStorage(id).catch(() => useStore.setState({ notice: '', error: t('The folder could not be opened.') }))
  return (
    <section className="flex flex-col gap-2">
      <h3 className="flex items-baseline gap-2 text-sm font-semibold">
        {title}
        <span className="text-xs font-normal tabular-nums text-muted-foreground">{fileSize(whole)}</span>
      </h3>
      {about && <p className="text-xs leading-snug text-muted-foreground">{about}</p>}
      <ul aria-label={title} className="divide-y rounded-[6px] border bg-card">
        {parts.map((part) => (
          <li key={part.id} data-storage={part.id} className="flex min-h-10 items-center gap-3 px-3 py-1 text-sm">
            <span className="min-w-0 flex-1">{PART_WORDS[part.id]}</span>
            <span className="w-28 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{t('{0} {0|file|files}', part.files)}</span>
            <span className="w-20 shrink-0 text-right tabular-nums">{fileSize(part.bytes)}</span>
            <button type="button" className={ICON_GHOST} disabled={!part.folder} aria-label={t('Open the folder: {0}', PART_WORDS[part.id])} title={part.folder} onClick={() => open(part.id)}>
              <FolderOpen aria-hidden />
            </button>
            <button
              type="button"
              className={cn(ICON_GHOST, 'enabled:hover:text-destructive')}
              disabled={!part.bytes || working}
              aria-label={t('Delete: {0}', PART_WORDS[part.id])}
              title={!part.bytes ? t('There is nothing to delete.') : working ? t('Wait until the work in progress ends.') : t('Delete…')}
              onClick={() => onDelete(part)}
            >
              <Trash2 aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      {onClear && (
        <Button variant="outline" size="sm" className="self-start" disabled={!whole || working} onClick={onClear}
          title={!whole ? t('There is nothing to delete.') : working ? t('Wait until the work in progress ends.') : undefined}>
          {t('Clear cache and temporary files…')}
        </Button>
      )}
    </section>
  )
}

/** How many batches keep all their drafts. A choice that would delete some asks first. */
function Keeping({ state, onKept }: { state: StorageState; onKept: () => void }) {
  const [asked, setAsked] = useState<number | null>(null)
  const drafts = (batches: number) => state.choices.find((one) => one.batches === batches) ?? { batches, drafts: 0, bytes: 0 }
  const label = (batches: number) => (batches ? t('The {0} newest batches', batches) : t('Every batch'))
  const keep = async (batches: number) => {
    setAsked(null)
    try {
      const { keep } = await api.keepBatches(batches)
      useStore.setState({ keep, error: '' })
      onKept()
    } catch (error) {
      fail(error)
    }
  }
  const choose = (batches: number) => (batches !== state.keep && drafts(batches).drafts ? setAsked(batches) : void keep(batches))
  const choices = state.choices.some((one) => one.batches === state.keep) ? state.choices : [...state.choices.slice(0, -1), { batches: state.keep, drafts: 0, bytes: 0 }, ...state.choices.slice(-1)]
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{t('Keep the drafts of')}</h3>
      <p className="text-xs leading-snug text-muted-foreground">
        {t('Drafts of older batches are deleted from the disk when a new batch starts. Pictures you picked, finished or fixed stay whatever is chosen here.')}{' '}{t('X/Y/Z plots and comparisons of Merge are counted apart, as many of them.')}{' '}{t('Pictures you added, videos, sounds and 3D models are never deleted by themselves: delete them below.')}</p>
      <div className="max-w-md">
        <Choices
          label={t('Keep the drafts of')}
          value={String(state.keep)}
          onValueChange={(value) => choose(Number(value))}
          items={choices.map((one) => ({
            value: String(one.batches),
            label: label(one.batches),
            aside: one.batches === 0 ? t('nothing is deleted') : one.drafts ? t('{0} {0|draft|drafts} outside, {1}', one.drafts, fileSize(one.bytes)) : t('nothing to delete now'),
          }))}
        />
      </div>
      {asked !== null && (
        <div role="alertdialog" aria-label={t('Delete older drafts?')} className="flex max-w-md flex-col gap-2 rounded-md border border-destructive p-3 text-xs">
          <p>{t('The next batch will permanently delete {0} {0|draft|drafts} ({1}) from the disk.', drafts(asked).drafts, fileSize(drafts(asked).bytes))}</p>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" autoFocus onClick={() => setAsked(null)}>{t('Cancel')}</Button>
            <Button variant="destructive" size="sm" onClick={() => void keep(asked)}>{t('Delete older drafts')}</Button>
          </div>
        </div>
      )}
    </section>
  )
}

/** Storage: where the pictures are, what takes the room, and what is deleted by itself. */
export function StorageSection() {
  const [disk, setDisk] = useState<Disk | null>(null)
  const [state, setState] = useState<StorageState | null>(null)
  const [failed, setFailed] = useState('')
  const [asked, setAsked] = useState<StoragePart | null>(null)
  const [clearing, setClearing] = useState(false)
  const path = useRef<HTMLSpanElement>(null)
  const lost = useRestored((state) => state.told)
  const read = () => {
    setFailed('')
    api.storage().then(setState, (error: Error) => setFailed(error.message))
    api
      .stats()
      .then((stats) => (stats.disk ? setDisk(stats.disk) : setFailed(t('The folder could not be read.'))))
      .catch((error: Error) => setFailed(error.message))
  }
  // Brought back, they count again.
  useEffect(read, [lost?.found])
  if (failed) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p role="alert" className="text-sm text-destructive">{failed}</p>
        <Button variant="outline" size="sm" onClick={read}>{t('Try again')}</Button>
      </div>
    )
  }
  if (!disk || !state) return <p className="text-sm text-muted-foreground">{t('Counting…')}</p>
  const select = () => {
    const range = document.createRange()
    if (path.current) range.selectNodeContents(path.current)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    useStore.setState({ error: '', notice: t('Press Ctrl+C to copy.') })
  }
  const copy = () => {
    // Over plain http from another machine the page is not a secure context and has no
    // clipboard: the path is selected instead, for Ctrl+C.
    if (window.isSecureContext && navigator.clipboard) void navigator.clipboard.writeText(disk.folder).catch(select)
    else select()
  }
  const open = () => {
    api.openFolder().catch(() => useStore.setState({ notice: '', error: t('The folder could not be opened.') }))
  }
  const again = state.parts.filter((part) => part.again)
  /** The rest of the page lets go of what is no longer there. */
  const deleted = (id: StoragePart['id']) => {
    read()
    const now = useStore.getState()
    if (MODELS.includes(id)) {
      void now.reloadOptions()
      if (id !== 'tools') void now.readModels(id as 'checkpoints' | 'loras' | 'embeddings', true).catch(() => undefined)
    } else if (id === 'references') void now.loadReferences()
    else if (id === 'pictures' || id === 'films' || id === 'sounds' || id === 'meshes') void now.loadLibraryAgain()
  }
  return (
    <section className="flex flex-col gap-6">
      <h2 className="sr-only">{t('Storage')}</h2>
      <dl className="grid grid-cols-[120px_1fr] items-start gap-x-3 gap-y-2 text-sm">
        <dt className="text-muted-foreground">{t('Pictures')}</dt>
        <dd className="tabular-nums">
          {t('{0} {0|file|files}', disk.files)} · {fileSize(disk.bytes)}
        </dd>
        {state.free !== null && (
          <>
            <dt className="text-muted-foreground">{t('Free on the disk')}</dt>
            <dd className="tabular-nums">{fileSize(state.free)}</dd>
          </>
        )}
        <dt className="text-muted-foreground">{t('Folder')}</dt>
        <dd className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span ref={path} className="min-w-0 break-all">
            {disk.folder}
          </span>
          <button type="button" aria-label={t('Copy the folder path')} title={t('Copy the folder path')} onClick={copy} className={cn(ICON_GHOST, 'size-6')}>
            <Copy className="size-3.5" aria-hidden />
          </button>
          {disk.open && (
            <button type="button" onClick={open} className={SMALL_OUTLINE}>
              {t('Open folder')}</button>
          )}
        </dd>
        {lost && (lost.found > 0 || lost.state === 'returning') && (
          <>
            <dt className="text-muted-foreground">{t('Not in the library')}</dt>
            <dd className="flex flex-col items-start gap-1">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1 tabular-nums">
                {lost.found > 0 && (lost.others ? t('{0} {0|picture, video, sound or 3D model|pictures, videos, sounds and 3D models}', lost.found) : t('{0} {0|picture|pictures}', lost.found))}
                <BringBack />
              </span>
              <span className="text-xs leading-snug text-muted-foreground">{t('Found on the disk after the library was put back from a copy.')} {HOW_BACK}</span>
            </dd>
          </>
        )}
        {disk.gone > 0 && (
          <>
            <dt className="text-muted-foreground">{t('Deleted so far')}</dt>
            <dd className="tabular-nums">{t('{0} {0|draft|drafts}', disk.gone)}</dd>
          </>
        )}
      </dl>
      <LibraryFolder />
      <SaveFolders />
      <Keeping state={state} onKept={read} />
      <Parts title={t('In the library')} parts={state.parts.filter((part) => !MODELS.includes(part.id) && !part.again)} onDelete={setAsked} />
      <Parts title={t('Can be made again')} about={t('The small copies are counted among the pictures and videos above too.')} parts={again} onDelete={setAsked} onClear={() => setClearing(true)} />
      {state.models ? (
        <Parts title={t('Models')} parts={state.parts.filter((part) => MODELS.includes(part.id))} onDelete={setAsked} />
      ) : (
        <p className="text-xs text-muted-foreground">{t('The models are counted once the engine is running.')}</p>
      )}
      {clearing && <ClearAgain parts={again.filter((part) => part.files)} onClose={() => setClearing(false)} onCleared={read} />}
      {asked && <DeletePart part={asked} bin={state.bin} onClose={() => setAsked(null)} onDeleted={() => deleted(asked.id)} />}
    </section>
  )
}
