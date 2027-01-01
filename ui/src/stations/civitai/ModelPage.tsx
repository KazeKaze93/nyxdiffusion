import { useEffect, useState } from 'react'
import { ChevronRight, Download, ExternalLink } from 'lucide-react'

import { api } from '@/api'
import { DeleteFile, DeleteModel } from '@/components/DeleteModel'
import { Select } from '@/components/ui/controls'
import { EXAMPLE_WIDTH, FOLDER_WORDS, RUNS, outside, settingsRows, sized, shortCount, shortSize, typeWord } from '@/lib/civitai'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { CivitaiFile, CivitaiModel, CivitaiVersion, FileKind, ModelEntry } from '@/types'

import { BORDERED, QUIET_LINK } from './CivitaiStation'
import { useHoverClip } from './HoverClip'
import { familyOfBase, partWords, unfit, unfitWhy } from '@/lib/runs'
import { t } from '@/lib/i18n'

/* The right column of the Civitai station: a model's page, its
 * versions, examples with how they were made, trigger words and files to download. */

export function ModelPage({ id, version, name, adult, index }: { id: number; version: number | null; name: string; adult: boolean; index: ModelEntry[] }) {
  const [model, setModel] = useState<CivitaiModel | null>(null)
  const [problem, setProblem] = useState('')
  const [chosen, setChosen] = useState<number | null>(version)
  const [example, setExample] = useState(0)
  const [long, setLong] = useState(false)
  const [again, setAgain] = useState(0)
  // One deleted, brought back or downloaded: what is here is asked anew.
  const seen = useStore((state) => state.modelsSeen)
  const arrived = useStore((state) => state.downloads.filter((job) => job.source !== 'huggingface' && job.state === 'done').length)

  useEffect(() => {
    const control = new AbortController()
    setProblem('')
    api
      .civitaiModel(id, control.signal)
      .then((found) => {
        setModel(found)
        setChosen((was) => was ?? found.chosen ?? found.versions[0]?.id ?? null)
      })
      .catch((error: Error) => !control.signal.aborted && setProblem(error.message))
    return () => control.abort()
  }, [id, again, seen, arrived])

  if (problem) {
    return (
      <div className="flex flex-col items-start gap-1.5">
        <h2 className="text-base font-bold">{name}</h2>
        <p className="text-xs text-destructive">{problem}</p>
        <button type="button" className={QUIET_LINK} onClick={() => setAgain((count) => count + 1)}>
          {t('Try again')}</button>
      </div>
    )
  }
  if (!model) {
    return (
      <>
        <h2 className="text-base font-bold">{name}</h2>
        <p className="text-xs text-muted-foreground">{t('Reading the model from Civitai… a model with many versions takes a few seconds.')}</p>
      </>
    )
  }
  const current = model.versions.find((one) => one.id === chosen) ?? model.versions[0]
  const installed = (one: CivitaiVersion) => index.some((entry) => entry.civitai?.version === one.id)
  const pictures = (current?.pictures ?? []).filter((picture) => adult || (picture.nsfwLevel ?? 0) <= 2)
  const shown = pictures[Math.min(example, pictures.length - 1)]
  const rows = shown ? settingsRows(shown.settings) : []
  const stats = [
    typeWord(model.type),
    model.creator && t('by {0}', model.creator),
    model.stats.downloadCount !== undefined && `↓ ${shortCount(model.stats.downloadCount)}`,
    model.stats.thumbsUpCount !== undefined && t('liked {0}', shortCount(model.stats.thumbsUpCount)),
  ].filter(Boolean)
  const files = [...(current?.files ?? [])].sort((a, b) => Number(b.primary) - Number(a.primary))
  const description = current?.description || model.description
  const family = RUNS.includes(model.type) ? familyOfBase(current?.baseModel) : null
  const how = unfit(family)
  const parts = current?.kind === 'checkpoints' || current?.kind === 'diffusion_models' ? partWords(family) : ''

  return (
    <>
      <div className="flex items-start gap-2">
        <h2 className="min-w-0 flex-1 text-base font-bold leading-snug">{model.name}</h2>
        <a
          href={`https://civitai.com/models/${model.id}${current ? `?modelVersionId=${current.id}` : ''}`}
          target="_blank"
          rel="noreferrer"
          className={cn(QUIET_LINK, 'flex shrink-0 items-center gap-1 pt-1')}
        >
          {t('On Civitai')}<ExternalLink className="size-3" aria-hidden />
        </a>
      </div>
      <p className="text-xs text-muted-foreground">{stats.join(' · ')}</p>
      {model.tags.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {model.tags.slice(0, 8).map((tag) => (
            <span key={tag} className="flex h-6 items-center rounded-md bg-secondary px-2 text-2xs text-muted-foreground">
              {tag}
            </span>
          ))}
        </div>
      )}
      {model.versions.length > 0 && current && (
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{t('Version')}</span>
          <Select
            label={t('Version')}
            className="h-[30px] text-xs"
            value={String(current.id)}
            onValueChange={(value) => {
              setChosen(Number(value))
              setExample(0)
            }}
            options={model.versions.map((one) => String(one.id))}
            renderOption={(value) => {
              const one = model.versions.find((entry) => String(entry.id) === value)
              if (!one) return value
              const marks = [one === model.versions[0] && t('newest'), installed(one) && t('installed')].filter(Boolean)
              return [one.name, one.baseModel, ...marks].filter(Boolean).join(' · ')
            }}
          />
        </label>
      )}

      {pictures.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">{t('Examples')}</span>
          <div className="scroll-thin flex gap-2 overflow-x-auto pb-1">
            {pictures.map((picture, at) => (
              <Example key={`${picture.url}-${at}`} url={picture.url} at={at} chosen={at === example} onChoose={() => setExample(at)} />
            ))}
          </div>
          <div className="rounded-lg border bg-background p-2.5">
            {rows.length ? (
              <dl className="grid grid-cols-[72px_1fr] gap-x-2 gap-y-1 text-xs">
                {rows.map((row) => (
                  <div key={row.label} className="contents">
                    <dt className="text-muted-foreground">{row.label}</dt>
                    <dd className={cn('min-w-0', row.long && 'truncate')} title={row.long ? row.value : undefined}>
                      {row.value}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="text-xs text-muted-foreground">{t('This example has no generation settings.')}</p>
            )}
            <div className="mt-2 flex items-center gap-2">
              <button
                type="button"
                disabled={!rows.length}
                onClick={() => shown && useStore.getState().useExample(shown.settings)}
                className={cn(BORDERED, 'w-auto shrink-0 whitespace-nowrap')}
              >
                {t('Use these settings')}</button>
              <span className="text-2xs text-muted-foreground">{t('opens Generate with the prompt and settings filled in')}</span>
            </div>
          </div>
        </div>
      )}

      {current && current.triggers.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">{t('Trigger words')}</span>
          <div className="flex flex-wrap gap-1">
            {current.triggers.map((word) => (
              <button
                key={word}
                type="button"
                title={t('Copy')}
                onClick={() => {
                  void navigator.clipboard?.writeText(word).catch(() => undefined)
                  useStore.setState({ error: '', notice: t('Copied.'), noticeUndo: null })
                }}
                className="flex h-6 max-w-full items-center truncate rounded-md border border-input px-2 text-2xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
              >
                {word}
              </button>
            ))}
          </div>
        </div>
      )}

      {family && how && <p role="note" className="text-xs leading-snug text-warning">{unfitWhy(family, how)}</p>}
      {parts && <p className="text-xs leading-snug text-muted-foreground">{t('It is made of parts and needs these too, if you do not have them yet: {0}.', parts)}</p>}
      {current && <Files version={current} files={files} index={index} />}

      {description && (
        <div className="flex flex-col items-start gap-1">
          <p className={cn('whitespace-pre-line text-xs text-muted-foreground', !long && 'line-clamp-6')}>{description}</p>
          <button type="button" className={QUIET_LINK} onClick={() => setLong(!long)}>
            {long ? t('Show less') : t('More')}
          </button>
        </div>
      )}
    </>
  )
}

/** The files of a version: the primary first, the others folded. */
function Files({ version, files, index }: { version: CivitaiVersion; files: CivitaiFile[]; index: ModelEntry[] }) {
  const [others, setOthers] = useState(false)
  if (!files.length) {
    return (
      <div className="flex flex-col gap-1.5">
        <span className="text-xs text-muted-foreground">{t('Files')}</span>
        <div className="rounded-lg border px-2.5 py-2 text-xs text-muted-foreground">{t('This version has no file to download.')}</div>
      </div>
    )
  }
  const [first, ...rest] = files
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs text-muted-foreground">{t('Files')}</span>
      <FileCard version={version} file={first} index={index} />
      {rest.length > 0 && (
        <>
          <button type="button" aria-expanded={others} onClick={() => setOthers(!others)} className={cn(QUIET_LINK, 'flex items-center gap-1 self-start')}>
            <ChevronRight className={cn('size-3 transition-transform', others && 'rotate-90')} aria-hidden />
            {t('Other files')}{' '}{rest.length}
          </button>
          {others && rest.map((file) => <FileCard key={file.id} version={version} file={file} index={index} />)}
        </>
      )}
    </div>
  )
}

const FOLDERS_KEY = 'nyxdiffusion.civitai.folders'
const storedFolder = (kind: FileKind | null) => {
  try {
    return kind ? String((JSON.parse(window.localStorage.getItem(FOLDERS_KEY) ?? '{}') as Record<string, string>)[kind] ?? '') : ''
  } catch {
    return ''
  }
}
const keepFolder = (kind: FileKind, folder: string) => {
  try {
    const kept = JSON.parse(window.localStorage.getItem(FOLDERS_KEY) ?? '{}') as Record<string, string>
    window.localStorage.setItem(FOLDERS_KEY, JSON.stringify({ ...kept, [kind]: folder }))
  } catch {
    // The subfolder starts empty next time.
  }
}

const NEW_FOLDER = '\0new'
/** Which of the folders of its kind a file goes to: one that is there, or a new one by its name. */
function Subfolder({ value, onChange, folders }: { value: string; onChange: (folder: string) => void; folders: string[] }) {
  const [naming, setNaming] = useState<string | null>(null)
  const there = [...new Set([...folders, value].filter(Boolean))].sort((a, b) => a.localeCompare(b))
  const done = () => {
    const name = (naming ?? '').replace(/[\\/:*?"<>|]/g, ' ').trim()
    if (name) onChange(name)
    setNaming(null)
  }
  if (naming !== null)
    return (
      <input
        autoFocus
        aria-label={t('Name of the new folder')}
        placeholder={t('Name of the new folder')}
        maxLength={80}
        value={naming}
        onChange={(event) => setNaming(event.target.value)}
        onBlur={done}
        onKeyDown={(event) => {
          if (event.key === 'Enter') done()
          else if (event.key === 'Escape') {
            event.stopPropagation()
            setNaming(null)
          }
        }}
        className="h-[26px] w-36 rounded-md border border-input bg-transparent px-1.5 text-2xs outline-none placeholder:text-placeholder focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
      />
    )
  return (
    <Select
      label={t('Subfolder')}
      value={value}
      onValueChange={(to) => (to === NEW_FOLDER ? setNaming('') : onChange(to))}
      items={[{ value: '', label: t('Main folder') }, ...there.map((folder) => ({ value: folder, label: folder })), { value: NEW_FOLDER, label: t('New folder…') }]}
      className="h-[26px] w-36 px-1.5 text-2xs"
    />
  )
}

/** One file: its name and size, its format and scan, where it goes and `Download`. */
function FileCard({ version, file, index }: { version: CivitaiVersion; file: CivitaiFile; index: ModelEntry[] }) {
  const kind = file.kind === undefined ? version.kind : file.kind
  const [folder, setFolder] = useState(() => storedFolder(kind))
  const [problem, setProblem] = useState('')
  const there = file.sha256 ? index.find((entry) => entry.sha256 && entry.sha256 === file.sha256) : undefined
  const busy = useStore((state) =>
    state.downloads.some(
      (job) => job.version === version.id && job.file.toLowerCase() === file.name.toLowerCase() && (job.state === 'waiting' || job.state === 'running'),
    ),
  )
  const download = async () => {
    if (!kind) return
    setProblem('')
    keepFolder(kind, folder.trim())
    try {
      await api.civitaiDownload(version.id, file.id, folder.trim())
      await useStore.getState().readDownloads()
    } catch (error) {
      setProblem((error as Error).message)
    }
  }
  const scan = file.safe ? t('Scan passed') : ''
  return (
    <div className="flex flex-col gap-1.5 rounded-lg border px-2.5 py-2">
      <div className="flex items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate text-xs font-semibold" title={file.name}>
          {file.name}
        </span>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{shortSize(file.size)}</span>
      </div>
      {!kind ? (
        <span className="text-2xs text-muted-foreground">{t('Civitai does not say what kind of model this is, so where it goes is not known.')}</span>
      ) : there ? (
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-2xs text-muted-foreground">
            {t('In your folders')}: {FOLDER_WORDS[there.kind]}/{there.folder ? `${there.folder}/` : ''}
          </span>
          <DeleteModel kind={there.kind} entry={there} />
        </div>
      ) : file.here ? (
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-2xs text-muted-foreground" title={file.here}>{t('In your folders')}: {FOLDER_WORDS[kind]}</span>
          <DeleteFile kind={kind} path={file.here} />
        </div>
      ) : !file.safe ? (
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 text-2xs text-destructive">{t('Civitai’s scan did not pass')}</span>
          <button type="button" disabled className={cn(BORDERED, 'h-[26px] w-auto')}>
            {t('Not offered')}</button>
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-2xs text-muted-foreground">{[file.format, scan].filter(Boolean).join(' · ')}</span>
          {kind === 'other' ? (
            <span className="shrink-0 text-2xs text-muted-foreground">{t('to your Downloads folder')}</span>
          ) : <Subfolder value={folder} onChange={setFolder} folders={index.filter((entry) => entry.kind === kind).map((entry) => entry.folder)} />}
          <button type="button" disabled={busy} onClick={() => void download()} className={cn(BORDERED, 'h-[26px] w-auto')}>
            {busy ? (
              t('In the downloads')
            ) : (
              <>
                <Download className="size-3" aria-hidden />
                {t('Download')}</>
            )}
          </button>
        </div>
      )}
      {problem && <p className="text-xs text-destructive">{problem}</p>}
    </div>
  )
}

/** One of the examples: its small copy; a video plays under the mouse. */
function Example({ url, at, chosen, onChoose }: { url: string; at: number; chosen: boolean; onChoose: () => void }) {
  const motion = useHoverClip(url, EXAMPLE_WIDTH)
  return (
    <button
      type="button"
      aria-label={t('Example {0}', at + 1)}
      aria-pressed={chosen}
      onClick={onChoose}
      {...motion.handlers}
      className="relative h-[164px] w-32 shrink-0 overflow-hidden rounded-md bg-secondary outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
    >
      <img src={outside(sized(url, EXAMPLE_WIDTH))} alt="" width={128} height={164} loading="lazy" decoding="async" className="h-full w-full object-cover" />
      {motion.video}
      {chosen && <span aria-hidden className="pointer-events-none absolute inset-0 rounded-md ring-2 ring-inset ring-foreground" />}
    </button>
  )
}
