import { useEffect, useState, type RefObject } from 'react'
import { Popover } from 'radix-ui'
import { Check, KeyRound, RefreshCw } from 'lucide-react'

import { api } from '@/api'
import { KIND_OF, shortSize } from '@/lib/civitai'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { CivitaiDownload, CivitaiInstalled, CivitaiKey, ModelEntry, ModelKind } from '@/types'

import { BORDERED, QUIET_LINK } from './CivitaiStation'
import { HUB_KIND_WORDS } from './HubStation'
import { t } from '@/lib/i18n'

/* The left column's lower parts on the Civitai station (handoff 15d §3.5–3.7). */

/** Finished jobs hidden by `Clear finished`: in the page only, until it is reloaded. */
const cleared = new Set<string>()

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

/** Civitai's downloads, one at a time, in order. */
export function DownloadsPart() {
  const all = useStore((state) => state.downloads)
  const [, setTick] = useState(0)
  const jobs = all.filter((job) => !cleared.has(job.id))
  const finished = jobs.filter((job) => job.state === 'done' || job.state === 'failed' || job.state === 'cancelled')
  const again = async (job: CivitaiDownload) => {
    try {
      cleared.add(job.id)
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
            onClick={() => {
              for (const job of finished) cleared.add(job.id)
              setTick((count) => count + 1)
            }}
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
                {job.state === 'running' && (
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
                    {Math.round(job.done / 1024 ** 2)} {' '}{t('of')}{' '}{shortSize(job.size ?? 0)} {' '}{t('· into')}{' '}{folderOf(job)}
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

/** `Look for newer versions…`: the hashes of the installed models go to Civitai on the press only. */
export function UpdatesPart({
  kinds,
  updates,
  onAnswer,
  onShow,
}: {
  kinds: ModelKind[]
  updates: CivitaiInstalled[] | null
  onAnswer: (answer: CivitaiInstalled[]) => void
  onShow: () => void
}) {
  const [asking, setAsking] = useState('')
  const [problem, setProblem] = useState('')
  // Model files with no hash beside them, still being read by the app: found on a later press.
  const [reading, setReading] = useState(0)
  const newer = updates?.filter((one) => one.update).length ?? 0
  const ask = async () => {
    setProblem('')
    const found: CivitaiInstalled[] = []
    let unread = 0
    try {
      for (const kind of kinds.length ? kinds : (['checkpoints', 'loras', 'embeddings'] as ModelKind[])) {
        setAsking(KIND_OF[kind])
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
  return (
    <div className="flex flex-col gap-1.5">
      {updates ? (
        <button type="button" className={cn(QUIET_LINK, 'self-start')} onClick={onShow}>
          {t('Your models on Civitai ·')}{' '}{newer} {' '}{t('newer')}</button>
      ) : (
        <span className="text-xs text-muted-foreground">{t('Your models on Civitai')}</span>
      )}
      <button type="button" disabled={!!asking} className={BORDERED} onClick={() => void ask()}>
        <RefreshCw className="size-3" aria-hidden />
        {asking ? t('Asking… {0}', asking) : t('Look for newer versions…')}
      </button>
      {asking && (
        <div className="h-0.5 overflow-hidden rounded bg-secondary">
          <div className="h-full w-1/3 nx-moving bg-foreground" />
        </div>
      )}
      <span className="text-2xs text-muted-foreground">{t('Sends the hashes of your model files to Civitai. Only when you press it.')}</span>
      {reading > 0 && !asking && (
        <span className="text-2xs text-muted-foreground">
          {t('{0} model files are still being checked for hashes. Try again shortly to include them.', reading)}
        </span>
      )}
      {problem && <span className="text-xs text-destructive">{problem}</span>}
    </div>
  )
}

/** The answer about newer versions, in the middle column. */
export function UpdatesList({
  updates,
  index,
  kinds,
  back,
  open,
}: {
  updates: CivitaiInstalled[]
  index: ModelEntry[]
  kinds: ModelKind[]
  back: () => void
  open: (id: number, version: number | null) => void
}) {
  const asked = kinds.length ? kinds : (['checkpoints', 'loras', 'embeddings'] as ModelKind[])
  const newer = updates.filter((one) => one.update)
  const newest = updates.length - newer.length
  const unknown = index.filter((entry) => asked.includes(entry.kind) && !updates.some((one) => one.kind === entry.kind && one.file === entry.file)).length
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={cn(BORDERED, 'w-auto')} onClick={back}>
          {t('Back to the search')}</button>
        <span className="text-xs text-muted-foreground">
          {t('{0} {0|has|have} a newer version · {1} {1|is|are} the newest · {2} not known to Civitai', newer.length, newest, unknown)}</span>
      </div>
      {newer.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t('All')}{' '}{updates.length} {' '}{t('that Civitai knows are the newest.')}</p>
      ) : (
        <ul className="flex flex-col divide-y">
          {newer.map((one) => (
            <li key={`${one.kind}-${one.file}`} className="flex items-center gap-3 py-2">
              <span className="min-w-0 flex-1 truncate text-xs font-semibold" title={one.file}>
                {one.file.replace(/^.*\//, '').replace(/\.[^.]+$/, '')}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {one.name ?? one.version} {' '}{t('→ newest')}</span>
              <button
                type="button"
                disabled={one.model === null}
                className={cn(BORDERED, 'h-[26px] w-auto')}
                onClick={() => one.model !== null && open(one.model, one.latest)}
              >
                {t('Open')}</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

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
  // `Set the key` from elsewhere (a draft refused for its key) opens the popover.
  const [seen] = useState(asked)
  useEffect(() => {
    if (asked !== seen) setOpen(true)
  }, [asked, seen])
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
        <button ref={trigger} type="button" className="flex items-center gap-2 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
          <KeyRound className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate">
            {from === 'environment' ? t('API key from the environment …{0}', key?.end) : from === 'file' ? t('API key …{0}', key?.end) : t('No API key')}
          </span>
          {from !== 'environment' && <span className="shrink-0 text-muted-foreground underline-offset-2 hover:underline">{from === 'file' ? t('Change') : t('Set')}</span>}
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
            <p className="leading-snug text-muted-foreground">{t('CIVITAI_API_KEY is set in the engine\'s environment and overrides a saved key. Change it there.')}</p>
          ) : (
            <>
              <p className="leading-snug text-muted-foreground">{t('Search works without one. Some downloads and every draft post need it.')}</p>
              <input
                autoFocus
                type="password"
                autoComplete="off"
                aria-label={t('Paste an API key')}
                placeholder={t('Paste an API key')}
                value={text}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => event.key === 'Enter' && text.trim() && void keep(text)}
                className="h-[30px] rounded-md border border-input bg-transparent px-2 text-xs outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60"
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
