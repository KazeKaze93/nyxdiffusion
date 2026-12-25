import { useEffect, useRef, useState } from 'react'
import { Copy } from 'lucide-react'

import { api } from '@/api'
import { fileSize } from '@/lib/fileSize'
import { t } from '@/lib/i18n'
import { useStore } from '@/store'
import type { Disk } from '@/types'

/** Storage: where the pictures are, how much room they take, and what is deleted by itself. */
export function StorageSection() {
  const [disk, setDisk] = useState<Disk | null>(null)
  const [failed, setFailed] = useState('')
  const path = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    api
      .stats()
      .then((stats) => (stats.disk ? setDisk(stats.disk) : setFailed(t('The folder could not be read.'))))
      .catch((error: Error) => setFailed(error.message))
  }, [])
  if (failed) return <p className="text-sm text-destructive">{failed}</p>
  if (!disk) return <p className="text-sm text-muted-foreground">{t('Counting…')}</p>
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
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-md font-semibold">{t('Storage')}</h3>
      <dl className="grid grid-cols-[120px_1fr] items-start gap-x-3 gap-y-2 text-sm">
        <dt className="text-muted-foreground">{t('Pictures')}</dt>
        <dd className="tabular-nums">
          {t('{0} {0|file|files}', disk.files)} · {fileSize(disk.bytes)}
        </dd>
        <dt className="text-muted-foreground">{t('Folder')}</dt>
        <dd className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span ref={path} className="min-w-0 break-all">
            {disk.folder}
          </span>
          <button
            type="button"
            aria-label={t('Copy the folder path')}
            title={t('Copy the folder path')}
            onClick={copy}
            className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
          >
            <Copy className="size-3.5" aria-hidden />
          </button>
          {disk.open && (
            <button type="button" onClick={open} className="h-7 shrink-0 rounded-md border border-input px-2 text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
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
      <p className="text-xs leading-snug text-muted-foreground">
        {t('The {0} newest batches are kept whole. Of older ones only the pictures you picked stay; the other drafts are deleted by themselves.', disk.keep)}</p>
    </section>
  )
}
