import { useEffect, useState } from 'react'
import { FolderOpen, FolderPen, Undo2 } from 'lucide-react'

import { ICON_GHOST } from '@/components/ui/button'
import { askFolder, noFolders, openFolder, saveFolders, type SaveKind } from '@/lib/saving'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { fail } from '@/store'

const KINDS: [SaveKind, string, string][] = [
  ['pictures', t('Pictures'), 'PNG, JPEG, WebP'],
  ['films', t('Videos'), 'MP4, WebM, GIF, SRT'],
  ['sounds', t('Sounds'), 'FLAC, WAV, MP3'],
  ['meshes', t('3D models'), 'GLB'],
  ['recipes', t('Recipes'), 'JSON'],
  ['exports', t('Export'), t('all that the Export window writes')],
  ['other', t('Everything else'), t('comic pages, layouts, tables, archives')],
]

/** One line: what is saved, where it goes, and the buttons that change it. */
function Row({ id, label, about, folder, said, usual, onChoose, onReset }: {
  id: string
  label: string
  about: string
  /** '' : the usual one. */
  folder: string
  /** In place of the folder's path. */
  said?: string
  usual: string
  onChoose: (folder: string) => void
  onReset?: () => void
}) {
  const why = noFolders()
  const shown = said ?? (folder || t('Downloads folder'))
  const choose = () => void askFolder(folder || usual).then((chosen) => chosen && onChoose(chosen), fail)
  return (
    <li data-save-folder={id} className="flex min-h-10 items-center gap-2 px-3 py-1 text-sm">
      <span className="w-44 shrink-0">
        <span className="block">{label}</span>
        <span className="block truncate text-2xs text-muted-foreground" title={about}>{about}</span>
      </span>
      <span data-folder={folder} title={folder || usual || undefined} className={cn('min-w-0 flex-1 truncate', folder ? '[direction:rtl] text-left' : 'text-muted-foreground')}>
        <bdi>{shown}</bdi>
      </span>
      {onReset && !why && (
        <button type="button" className={ICON_GHOST} aria-label={t('{0}: back to the Downloads folder', label)} title={t('Back to the Downloads folder')} onClick={onReset}>
          <Undo2 aria-hidden />
        </button>
      )}
      <button type="button" className={ICON_GHOST} disabled={!!why} aria-label={t('{0}: choose a folder', label)} title={why || t('Choose folder…')} onClick={choose}>
        <FolderPen aria-hidden />
      </button>
      <button type="button" className={ICON_GHOST} disabled={!!why || said !== undefined || !(folder || usual)} aria-label={t('{0}: open the folder', label)} title={why || t('Open the folder')} onClick={() => openFolder(folder || usual)}>
        <FolderOpen aria-hidden />
      </button>
    </li>
  )
}

/** Where each kind of file the user saves goes, and one folder for all of them. */
export function SaveFolders() {
  const [state, setState] = useState<Awaited<ReturnType<typeof saveFolders>>>(null)
  useEffect(() => void saveFolders().then(setState, fail), [])
  const why = noFolders()
  const of = (kind: SaveKind) => state?.folders[kind] ?? ''
  const usual = state?.usual ?? ''
  const put = (kinds: SaveKind[], folder: string) => void saveFolders(Object.fromEntries(kinds.map((kind) => [kind, folder]))).then(setState, fail)
  const every = KINDS.map(([kind]) => kind)
  const one = every.every((kind) => of(kind) === of('pictures'))
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{t('Where files are saved')}</h3>
      <p className="text-xs leading-snug text-muted-foreground">
        {why ? t('The browser itself decides where files go. Folders are chosen in the NyxDiffusion window.') : t('What you save or export goes here. If a folder cannot be used, the file goes to the Downloads folder.')}
      </p>
      <ul aria-label={t('Where files are saved')} className="divide-y rounded-[6px] border bg-card">
        <Row id="all" label={t('One folder for everything')} about={t('sets all the lines below')} folder={one ? of('pictures') : ''} said={one ? undefined : t('Different folders')} usual={usual}
          onChoose={(folder) => put(every, folder)} onReset={every.some(of) ? () => put(every, '') : undefined} />
        {KINDS.map(([kind, label, about]) => (
          <Row key={kind} id={kind} label={label} about={about} folder={of(kind)} usual={usual} onChoose={(folder) => put([kind], folder)} onReset={of(kind) ? () => put([kind], '') : undefined} />
        ))}
      </ul>
    </section>
  )
}
