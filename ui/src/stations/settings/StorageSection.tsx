import { useEffect, useRef, useState } from 'react'
import { Copy, FolderOpen } from 'lucide-react'

import { Button, ICON_GHOST, SMALL_OUTLINE } from '@/components/ui/button'
import { Choices } from '@/components/ui/controls'
import { api } from '@/api'
import { fileSize } from '@/lib/fileSize'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { fail, useStore } from '@/store'
import type { Disk, StoragePart, StorageState } from '@/types'

const PART_WORDS: Record<StoragePart['id'], string> = {
  pictures: t('Pictures and drafts'),
  films: t('Videos'),
  sounds: t('Sounds'),
  meshes: t('3D models'),
  references: t('Reference images'),
  previews: t('Previews of styles'),
  fonts: t('Fonts'),
  backups: t('Backups of the library'),
  cache: t('Cache'),
  checkpoints: t('Checkpoints'),
  loras: t('LoRAs'),
  embeddings: t('Embeddings'),
  tools: t('Optional models'),
}
const MODELS: StoragePart['id'][] = ['checkpoints', 'loras', 'embeddings', 'tools']

/** What takes the room, each kind with its size and its folder. */
function Parts({ title, parts, onClear }: { title: string; parts: StoragePart[]; onClear?: () => void }) {
  const whole = parts.reduce((sum, part) => sum + part.bytes, 0)
  const open = (id: StoragePart['id']) => void api.openStorage(id).catch(() => useStore.setState({ notice: '', error: t('The folder could not be opened.') }))
  return (
    <section className="flex flex-col gap-2">
      <h3 className="flex items-baseline gap-2 text-sm font-semibold">
        {title}
        <span className="text-xs font-normal tabular-nums text-muted-foreground">{fileSize(whole)}</span>
      </h3>
      <ul aria-label={title} className="divide-y rounded-[6px] border bg-card">
        {parts.map((part) => (
          <li key={part.id} data-storage={part.id} className="flex min-h-10 items-center gap-3 px-3 py-1 text-sm">
            <span className="min-w-0 flex-1">{PART_WORDS[part.id]}</span>
            {part.id === 'cache' && onClear && part.bytes > 0 && (
              <button type="button" className={SMALL_OUTLINE} title={t('Samples of fonts; they are fetched again when they are wanted')} onClick={onClear}>
                {t('Clear')}</button>
            )}
            <span className="w-28 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{t('{0} {0|file|files}', part.files)}</span>
            <span className="w-20 shrink-0 text-right tabular-nums">{fileSize(part.bytes)}</span>
            <button type="button" className={ICON_GHOST} disabled={!part.folder} aria-label={t('Open the folder: {0}', PART_WORDS[part.id])} title={part.folder} onClick={() => open(part.id)}>
              <FolderOpen aria-hidden />
            </button>
          </li>
        ))}
      </ul>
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
        {t('Drafts of older batches are deleted from the disk when a new batch starts. Pictures you picked, finished or fixed stay whatever is chosen here.')}</p>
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
          <p>{t('With the next generation {0} {0|draft|drafts} ({1}) will be deleted from the disk for good.', drafts(asked).drafts, fileSize(drafts(asked).bytes))}</p>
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
  const path = useRef<HTMLSpanElement>(null)
  const read = () => {
    api.storage().then(setState, (error: Error) => setFailed(error.message))
    api
      .stats()
      .then((stats) => (stats.disk ? setDisk(stats.disk) : setFailed(t('The folder could not be read.'))))
      .catch((error: Error) => setFailed(error.message))
  }
  useEffect(read, [])
  if (failed) return <p className="text-sm text-destructive">{failed}</p>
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
  const clear = () =>
    void api.clearCache().then(({ freed }) => {
      const kept = useStore.getState()
      if (!kept.error) useStore.setState({ notice: t('Freed {0}.', fileSize(freed)) })
      read()
    }, fail)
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
        {disk.gone > 0 && (
          <>
            <dt className="text-muted-foreground">{t('Deleted so far')}</dt>
            <dd className="tabular-nums">{t('{0} {0|draft|drafts}', disk.gone)}</dd>
          </>
        )}
      </dl>
      <Keeping state={state} onKept={read} />
      <Parts title={t('In the folder of the program')} parts={state.parts.filter((part) => !MODELS.includes(part.id))} onClear={clear} />
      {state.models ? (
        <Parts title={t('Models')} parts={state.parts.filter((part) => MODELS.includes(part.id))} />
      ) : (
        <p className="text-xs text-muted-foreground">{t('The models are counted once the engine is running.')}</p>
      )}
    </section>
  )
}
