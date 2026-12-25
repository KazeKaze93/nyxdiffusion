import { useEffect, useState, type RefObject } from 'react'
import { Popover } from 'radix-ui'
import { Check, Download, KeyRound, RefreshCw } from 'lucide-react'

import { api } from '@/api'
import { KIND_OF, KIND_WORDS, shortSize } from '@/lib/civitai'
import { EmptyState } from '@/components/ui/empty'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { CivitaiDownload, CivitaiInstalled, CivitaiKey, ModelEntry, ModelKind } from '@/types'

import { BORDERED, CHIP, QUIET_LINK, chipLook } from './CivitaiStation'
import { HUB_KIND_WORDS } from './HubStation'
import { t } from '@/lib/i18n'

/* The Catalog's downloads and updates, and the API key's row (handoff 15d §3.5–3.7). */

/** Take jobs off the list; the engine keeps its own. */
const clear = (ids: string[]) => useStore.setState((state) => ({ downloadsCleared: [...state.downloadsCleared, ...ids] }))

const LISTED = ['checkpoints', 'loras', 'embeddings']

const folderOf = (job: CivitaiDownload) => {
  if (job.kind === 'fonts') return `${t('Fonts')}/${job.name}/`
  if (job.kind === 'hdris') return 'HDRI/'
  if (job.kind === 'kit') return `${job.folder.replace(/\\/g, '/').split('/').at(-1)}/`
  if (!LISTED.includes(job.kind)) return `${HUB_KIND_WORDS[job.kind]}/`
  const parts = job.folder.replace(/\\/g, '/').split('/')
  // The kind's folder and what is under it, as the shelf calls them.
  const at = parts.findIndex((part) => /^(lora|loras|stable-diffusion|checkpoints|embeddings)$/i.test(part))
  const kind = KIND_OF[job.kind as ModelKind]
  return `${(at >= 0 ? [kind, ...parts.slice(at + 1)] : [kind]).join('/')}/`
}

/** Every download, two at a time, in order: on the Catalog's tab and in the top bar's list. */
export function DownloadsPart() {
  const all = useStore((state) => state.downloads)
  const cleared = useStore((state) => state.downloadsCleared)
  const speeds = useStore((state) => state.downloadSpeeds)
  const jobs = all.filter((job) => !cleared.includes(job.id))
  const finished = jobs.filter((job) => job.state === 'done' || job.state === 'failed' || job.state === 'cancelled')
  const again = async (job: CivitaiDownload) => {
    try {
      clear([job.id])
      if (job.kind === 'kit') await api.installKit(job.kit!)
      else if (job.kind === 'fonts') await api.fetchFont(String(job.model))
      else if (job.kind === 'hdris') await api.fetchHdri(String(job.model), job.remote ?? '1k')
      else if (job.source === 'huggingface') await api.hfDownload(String(job.model), job.remote ?? '', job.kind)
      else await api.civitaiDownload(job.version ?? 0, 0, '')
    } catch (error) {
      useStore.setState({ error: (error as Error).message })
    }
    await useStore.getState().readDownloads()
  }
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="text-xs text-muted-foreground">
          {t('Downloads')}{' '}<span className="tabular-nums">{jobs.length}</span>
        </span>
        {finished.length > 0 && (
          <button
            type="button"
            className={QUIET_LINK}
            onClick={() => clear(finished.map((job) => job.id))}
          >
            {t('Clear finished')}</button>
        )}
      </div>
      {jobs.length === 0 ? (
        <span className="text-xs text-muted-foreground">{t('Nothing downloading.')}</span>
      ) : (
        <ul aria-label={t('Downloads')} className="flex flex-col">
          {jobs.map((job) => (
            <li key={job.id} className="flex flex-col gap-1 py-1.5">
              <div className="flex items-center gap-2">
                <span className={cn('min-w-0 flex-1 truncate text-xs font-semibold', job.state === 'failed' && 'text-destructive')} title={job.file}>
                  {job.name}
                </span>
                {job.state === 'waiting' && <span className="shrink-0 text-2xs text-muted-foreground">{t('waiting')}</span>}
                {(job.state === 'running' || job.state === 'waiting') && (
                  <button type="button" className={QUIET_LINK} onClick={() => void api.civitaiCancel(job.id).then(() => useStore.getState().readDownloads())}>
                    {t('Cancel')}</button>
                )}
                {job.state === 'done' && <Check aria-label={t('done')} className="size-3.5 shrink-0" />}
                {job.state === 'failed' && <span className="shrink-0 text-2xs text-destructive">{t('failed')}</span>}
                {job.state === 'cancelled' && <span className="shrink-0 text-2xs text-muted-foreground">{t('cancelled')}</span>}
              </div>
              {job.state === 'waiting' && <span className="text-2xs text-muted-foreground">{t('after the one running ·')}{' '}{shortSize(job.size ?? 0)}</span>}
              {job.state === 'running' && (
                <>
                  <div
                    role="progressbar"
                    aria-label={t('Downloading {0}', job.name)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={job.size ? Math.round((job.done / job.size) * 100) : 0}
                    className="h-0.5 overflow-hidden rounded bg-secondary"
                  >
                    <div className="nx-fill h-full bg-foreground" style={{ transform: `scaleX(${job.size ? Math.min(1, job.done / job.size) : 0})` }} />
                  </div>
                  <span className="text-2xs tabular-nums text-muted-foreground">
                    {Math.round(job.done / 1024 ** 2)} {' '}{t('of')}{' '}{shortSize(job.size ?? 0)}
                    {job.size ? ` · ${Math.round((job.done / job.size) * 100)}%` : ''}
                    {speeds[job.id] ? ` · ${t('{0}/s', shortSize(speeds[job.id]))}` : ''}
                    {' '}{t('· into')}{' '}{folderOf(job)}
                  </span>
                </>
              )}
              {job.state === 'done' && (
                <>
                  <span className="break-all text-2xs text-muted-foreground">{job.path}</span>
                  {LISTED.includes(job.kind) && <button
                    type="button"
                    className={cn(QUIET_LINK, 'self-start')}
                    onClick={async () => {
                      const { readModels, showOnShelf } = useStore.getState()
                      const kind = job.kind as ModelKind
                      const models = await readModels(kind, true).catch(() => [] as ModelEntry[])
                      const entry = models.find((one) => one.file.replace(/\\/g, '/').toLowerCase().endsWith(job.file.toLowerCase()))
                      showOnShelf(kind, entry?.file ?? '')
                    }}
                  >
                    {t('Show on the shelf')}</button>}
                </>
              )}
              {job.state === 'failed' && (
                <>
                  <span className="text-2xs text-destructive">{job.error}</span>
                  <button type="button" className={cn(QUIET_LINK, 'self-start')} onClick={() => void again(job)}>
                    {t('Try again')}</button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <span className="text-2xs text-muted-foreground">{t('Two at a time, in order. The list stays until the engine restarts.')}</span>
    </div>
  )
}

/** The share of what is being downloaded that has arrived, in percent; null when nothing is. */
export function arrived(jobs: CivitaiDownload[]): number | null {
  const live = jobs.filter((job) => job.state === 'running' || job.state === 'waiting')
  if (!live.length) return null
  const size = live.reduce((sum, job) => sum + (job.size ?? 0), 0)
  return size ? Math.min(100, Math.round((live.reduce((sum, job) => sum + job.done, 0) / size) * 100)) : 0
}

/** The downloads in the top bar of every station, while there are any on the list. */
export function DownloadsPill() {
  const all = useStore((state) => state.downloads)
  const cleared = useStore((state) => state.downloadsCleared)
  const jobs = all.filter((job) => !cleared.includes(job.id))
  if (!jobs.length) return null
  const share = arrived(jobs)
  const failed = jobs.some((job) => job.state === 'failed')
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={share === null ? t('Downloads') : t('Downloads: {0}%', share)}
          title={t('Downloads')}
          className={cn(
            'flex h-7 items-center gap-1.5 rounded-full border bg-raised px-2.5 text-xs tabular-nums shadow-elevation-1 outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
            failed && 'border-destructive text-destructive',
          )}
        >
          <Download className="size-3.5" aria-hidden />
          {share === null ? jobs.length : `${share}%`}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          data-keeps-panels
          aria-label={t('Downloads')}
          align="end"
          sideOffset={6}
          className="scroll-thin z-50 max-h-[min(480px,var(--radix-popover-content-available-height))] w-[360px] overflow-y-auto rounded-panel border bg-popover p-3 shadow-elevation-3 outline-none"
        >
          <DownloadsPart />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

const ALL_KINDS: ModelKind[] = ['checkpoints', 'loras', 'embeddings']

/** The Updates tab: the models here that Civitai knows, and which have a newer version. The hashes
 * of the model files go to Civitai on the press only. */
export function UpdatesView({
  index,
  updates,
  onAnswer,
  open,
}: {
  index: ModelEntry[]
  updates: CivitaiInstalled[] | null
  onAnswer: (answer: CivitaiInstalled[]) => void
  open: (id: number, version: number | null) => void
}) {
  const [kinds, setKinds] = useState<ModelKind[]>(ALL_KINDS)
  const [asking, setAsking] = useState('')
  const [problem, setProblem] = useState('')
  const [known, setKnown] = useState(false)
  const downloads = useStore((state) => state.downloads)
  // Model files with no hash beside them, still being read by the app: found on a later press.
  const [reading, setReading] = useState(0)
  const ask = async () => {
    setProblem('')
    const found: CivitaiInstalled[] = []
    let unread = 0
    try {
      for (const kind of kinds) {
        setAsking(KIND_WORDS[KIND_OF[kind]])
        const answer = await api.civitaiInstalled(kind)
        found.push(...answer.models.map((one) => ({ ...one, kind })))
        unread += answer.reading ?? 0
      }
      setReading(unread)
      onAnswer(found)
    } catch (error) {
      setProblem((error as Error).message)
    } finally {
      setAsking('')
    }
  }
  const download = async (one: CivitaiInstalled) => {
    if (!one.latest) return
    // Beside the version that is here; that one stays.
    const folder = index.find((entry) => entry.kind === one.kind && entry.file === one.file)?.folder ?? ''
    setProblem('')
    try {
      await api.civitaiDownload(one.latest, 0, folder)
    } catch (error) {
      setProblem((error as Error).message)
    }
    await useStore.getState().readDownloads()
  }
  const all = (updates ?? []).filter((one) => kinds.includes(one.kind))
  const newer = all.filter((one) => one.update)
  const rows = known ? all : newer
  const unknown = index.filter((entry) => kinds.includes(entry.kind) && !all.some((one) => one.kind === entry.kind && one.file === entry.file)).length
  return (
    <section aria-label={t('Updates')} className="scroll-thin flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label={t('Kind')} className="flex gap-1.5">
          {ALL_KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              aria-pressed={kinds.includes(kind)}
              onClick={() => setKinds(kinds.includes(kind) ? kinds.filter((one) => one !== kind) : [...kinds, kind])}
              className={cn(CHIP, chipLook(kinds.includes(kind)))}
            >
              {KIND_WORDS[KIND_OF[kind]]}
            </button>
          ))}
        </div>
        <button type="button" disabled={!!asking || !kinds.length} className={cn(BORDERED, 'w-auto px-3')} onClick={() => void ask()}>
          <RefreshCw className="size-3" aria-hidden />
          {asking ? t('Asking… {0}', asking) : t('Look for newer versions')}
        </button>
        <span className="text-2xs text-muted-foreground">{t('Sends the hashes of your model files to Civitai. Only when you press it.')}</span>
      </div>
      {asking && (
        <div className="h-0.5 overflow-hidden rounded bg-secondary">
          <div className="nx-moving h-full w-1/3 bg-foreground" />
        </div>
      )}
      {reading > 0 && !asking && (
        <span className="text-xs text-muted-foreground">
          {t('{0} model files are still being checked for hashes. Try again shortly to include them.', reading)}
        </span>
      )}
      {problem && <span className="text-xs text-destructive">{problem}</span>}
      {!updates && !asking && !problem && (
        <EmptyState icon={RefreshCw} title={t('Not checked yet')}>
          {t('Newer versions of your models will be listed here.')}
        </EmptyState>
      )}
      {updates && (
        <>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span className="text-muted-foreground">
              {t('{0} {0|has|have} a newer version · {1} {1|is|are} the newest · {2} not known to Civitai', newer.length, all.length - newer.length, unknown)}</span>
            {all.length > newer.length && (
              <button type="button" className={QUIET_LINK} onClick={() => setKnown(!known)}>
                {known ? t('Only with a newer version') : t('Show all of them')}</button>
            )}
          </div>
          {rows.length > 0 && (
            <ul aria-label={t('Your models on Civitai')} className="flex max-w-4xl flex-col divide-y">
              {rows.map((one) => {
                const busy = downloads.some((job) => job.version === one.latest && job.state !== 'failed' && job.state !== 'cancelled')
                return (
                  <li key={`${one.kind}-${one.file}`} className="flex items-center gap-3 py-2">
                    <span className="min-w-0 flex-1 truncate text-xs font-semibold" title={one.file}>
                      {one.file.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '')}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {[KIND_WORDS[KIND_OF[one.kind]], one.name ?? one.version, one.update ? t('a newer one is out') : t('newest')].filter(Boolean).join(' · ')}</span>
                    <button
                      type="button"
                      disabled={one.model === null}
                      className={cn(BORDERED, 'h-[26px] w-auto')}
                      onClick={() => one.model !== null && open(one.model, one.latest)}
                    >
                      {t('Open')}</button>
                    {one.update && (
                      <button type="button" disabled={busy} className={cn(BORDERED, 'h-[26px] w-auto')} title={t('Goes beside the version that is here, which stays')} onClick={() => void download(one)}>
                        {busy ? t('In the downloads') : t('Download')}</button>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )}
    </section>
  )
}

/** The number of times the key was asked for that this page has answered. */
let answered = 0

/** The API key's row and its popover. The key is never shown whole nor kept in the page. */
export function KeyRow({ trigger }: { trigger: RefObject<HTMLButtonElement | null> }) {
  const asked = useStore((state) => state.keyAsked)
  const [key, setKey] = useState<CivitaiKey | null>(null)
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [problem, setProblem] = useState('')
  useEffect(() => {
    api
      .civitaiKey()
      .then(setKey)
      .catch(() => setKey({ set: false, from: '', end: '' }))
  }, [])
  // `Set the key` from elsewhere (a draft refused for its key) opens the popover, also when it
  // brought the page here.
  useEffect(() => {
    if (asked <= answered) return
    answered = asked
    setOpen(true)
  }, [asked])
  const keep = async (value: string) => {
    setProblem('')
    try {
      setKey(await api.setCivitaiKey(value))
      setText('')
      setOpen(false)
    } catch (error) {
      setProblem((error as Error).message)
    }
  }
  const from = key?.from ?? ''
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          setText('')
          setProblem('')
        }
      }}
    >
      <Popover.Trigger asChild>
        <button ref={trigger} type="button" className="flex items-center gap-2 text-left text-xs outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
          <KeyRound className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate">
            {from ? t('API key set') : t('No API key')}
          </span>
          <span className="shrink-0 text-muted-foreground underline-offset-2 hover:underline">{from === 'environment' ? t('Details') : from ? t('Change') : t('Set')}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          data-keeps-panels
          side="top"
          align="start"
          sideOffset={8}
          className="z-50 flex w-[300px] flex-col gap-2 rounded-lg border bg-card p-3 text-xs shadow-lg outline-none"
        >
          {from === 'environment' ? (
            <p className="leading-snug text-muted-foreground">{t('The key ends in {0}.', key?.end)}{' '}{t('CIVITAI_API_KEY is set in the engine\'s environment and overrides a saved key. Change it there.')}</p>
          ) : (
            <>
              <p className="leading-snug text-muted-foreground">{from === 'file' && `${t('The key ends in {0}.', key?.end)} `}{t('Search works without one. Some downloads and every draft post need it.')}</p>
              <input
                autoFocus
                type="password"
                autoComplete="off"
                aria-label={t('Paste an API key')}
                placeholder={t('Paste an API key')}
                value={text}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => event.key === 'Enter' && text.trim() && void keep(text)}
                className="h-[30px] rounded-md border border-input bg-transparent px-2 text-xs outline-none placeholder:text-faint focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
              />
              {problem && <p className="text-destructive">{problem}</p>}
              <div className="flex items-center gap-3">
                <button type="button" disabled={!text.trim()} className={cn(BORDERED, 'w-auto')} onClick={() => void keep(text)}>
                  {t('Keep')}</button>
                {from === 'file' && (
                  <button type="button" className={QUIET_LINK} onClick={() => void keep('')}>
                    {t('Forget it')}</button>
                )}
                <a href="https://civitai.com/user/account" target="_blank" rel="noreferrer" className={cn(QUIET_LINK, 'ml-auto')}>
                  {t('Where to get one')}</a>
              </div>
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
