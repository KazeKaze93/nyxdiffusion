import { useEffect } from 'react'
import { Popover } from 'radix-ui'
import { Check, Download } from 'lucide-react'

import { api } from '@/api'
import { DeleteFile, LISTED } from '@/components/DeleteModel'
import { Button } from '@/components/ui/button'
import { KitsLeft } from '@/components/KitsTogether'
import { FOLDER_WORDS, shortSize } from '@/lib/civitai'
import { baseName } from '@/lib/hub'
import { unfinished } from '@/lib/kits'
import { closingSaid, isHere, useUpdate, type UpdateView } from '@/lib/update'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { CivitaiDownload, FileKind, HubKind, ModelEntry, ModelKind } from '@/types'

import { QUIET_LINK } from './CivitaiStation'
import { t } from '@/lib/i18n'
import { downloaded, troubleSaid } from '@/stations/settings/UpdatesSection'

/* The Catalog's downloads. */

/** Take jobs off the list; the engine keeps its own. */
const clear = (ids: string[]) => useStore.setState((state) => ({ downloadsCleared: [...state.downloadsCleared, ...ids] }))


const folderOf = (job: CivitaiDownload) => {
  if (job.kind === 'fonts') return `${t('Fonts')}/${job.name}/`
  if (job.kind === 'hdris') return 'HDRI/'
  if (job.kind === 'kit') return `${job.folder.replace(/\\/g, '/').split('/').at(-1)}/`
  if (!LISTED.includes(job.kind)) return `${FOLDER_WORDS[job.kind]}/`
  const parts = job.folder.replace(/\\/g, '/').split('/')
  // The kind's folder and what is under it, as the shelf calls them.
  const at = parts.findIndex((part) => /^(lora|loras|stable-diffusion|checkpoints|embeddings)$/i.test(part))
  const kind = FOLDER_WORDS[job.kind]
  return `${(at >= 0 ? [kind, ...parts.slice(at + 1)] : [kind]).join('/')}/`
}

/** What a download brings, the same for one asked for again from anywhere. */
const brings = (job: CivitaiDownload) => [job.kind === 'kit' ? 'kit' : `${job.source ?? ''} ${job.model} ${job.version ?? ''} ${job.remote ?? ''}`, job.folder, job.file].join('\n').toLowerCase()

/** Those to be shown: not cleared, and of one that failed or was stopped and was asked for again since, the last alone. */
export function standing(jobs: CivitaiDownload[], cleared: string[]) {
  const last = new Map(jobs.map((job) => [brings(job), job]))
  return jobs.filter((job) => !cleared.includes(job.id) && !((job.state === 'failed' || job.state === 'cancelled') && last.get(brings(job)) !== job))
}

/** The program's own update among the downloads: looked for, on its way, or failed and not cleared. */
const useOwnUpdate = () => useUpdate(({ view, cleared }) => (view && (view.checking || view.installing || (view.installFailed && !cleared)) ? view : null))

function OwnUpdate({ view }: { view: UpdateView }) {
  const share = view.total ? Math.min(1, view.done / view.total) : 0
  const name = view.checking ? 'NyxDiffusion' : t('NyxDiffusion {0}', view.found?.version ?? '')
  return (
    <div role="group" aria-label={t('Update of the program')} className="flex flex-col gap-1 py-1.5">
      <div className="flex items-center gap-2">
        <span className={cn('min-w-0 flex-1 truncate text-xs font-semibold', view.installFailed && 'text-destructive')}>{name}</span>
        {view.installFailed && <span className="shrink-0 text-2xs text-destructive">{t('failed')}</span>}
      </div>
      {view.checking ? (
        <span className="text-2xs text-muted-foreground">{t('Looking for a new version…')}</span>
      ) : view.installing ? (
        <>
          <div
            role="progressbar"
            aria-label={t('Downloading {0}', name)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(share * 100)}
            className="h-0.5 overflow-hidden rounded bg-secondary"
          >
            <div className="nx-fill h-full bg-foreground" style={{ transform: `scaleX(${share})` }} />
          </div>
          <span className="text-2xs tabular-nums text-muted-foreground">
            {isHere(view) ? closingSaid(view) : t('{0}, then the program closes and opens again by itself.', downloaded(view.done, view.total))}
          </span>
        </>
      ) : (
        <>
          <span className="text-2xs text-destructive">{troubleSaid(view.trouble, true)}</span>
          <button type="button" className={cn(QUIET_LINK, 'self-start')} onClick={() => useStore.getState().showSettings('updates')}>
            {t('Show in Settings')}</button>
        </>
      )}
    </div>
  )
}

/** Every download, two at a time, in order: on the Catalog's tab and in the top bar's list. */
export function DownloadsPart() {
  const all = useStore((state) => state.downloads)
  const cleared = useStore((state) => state.downloadsCleared)
  const speeds = useStore((state) => state.downloadSpeeds)
  const jobs = standing(all, cleared)
  const seen = useStore((state) => state.modelsSeen)
  // One deleted or brought back: its row says so.
  useEffect(() => {
    if (seen) void useStore.getState().readDownloads().catch(() => undefined)
  }, [seen])
  const finished = jobs.filter((job) => job.state === 'done' || job.state === 'failed' || job.state === 'cancelled')
  const own = useOwnUpdate()
  const count = jobs.length + (own ? 1 : 0)
  const again = async (job: CivitaiDownload) => {
    try {
      if (job.kind === 'kit') await api.installKit(job.kit!, job.from)
      else if (job.kind === 'fonts') await api.fetchFont(String(job.model))
      else if (job.kind === 'hdris') await api.fetchHdri(String(job.model), job.remote ?? '1k')
      else if (job.source === 'huggingface') await api.hfDownload(String(job.model), job.remote ?? '', job.kind as HubKind)
      else await api.civitaiDownload(job.version ?? 0, job.again?.file ?? 0, job.again?.folder ?? '', job.replaces, job.sha256)
      // Only now: one that could not be asked for again stays, with its button.
      clear([job.id])
    } catch (error) {
      useStore.setState({ error: (error as Error).message })
    }
    await useStore.getState().readDownloads()
  }
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="text-xs text-muted-foreground">
          {t('Downloads')}{' '}<span className="tabular-nums">{count}</span>
        </span>
        {(finished.length > 0 || (own?.installFailed && !own.installing)) && (
          <button
            type="button"
            className={QUIET_LINK}
            onClick={() => {
              clear(finished.map((job) => job.id))
              useUpdate.setState({ cleared: true })
            }}
          >
            {t('Clear finished')}</button>
        )}
      </div>
      <KitsLeft className="rounded-md border p-2.5" />
      {own && <OwnUpdate view={own} />}
      {jobs.length === 0 ? (
        !own && <span className="text-xs text-muted-foreground">{t('Nothing downloading.')}</span>
      ) : (
        <ul aria-label={t('Downloads')} className="flex flex-col">
          {jobs.map((job) => (
            <li key={job.id} className="flex flex-col gap-1 py-1.5">
              <div className="flex items-center gap-2">
                <span className={cn('min-w-0 flex-1 truncate text-xs font-semibold', job.state === 'failed' && 'text-destructive')} title={job.file}>
                  {job.name}
                  {/* Several files of one repository come at once: each is told by its own name. */}
                  {!!job.source && jobs.some((one) => one.id !== job.id && one.name === job.name) && <span className="font-normal text-muted-foreground"> · {baseName(job.file)}</span>}
                </span>
                {job.source === 'modelscope' && <span className="shrink-0 text-2xs text-muted-foreground">ModelScope</span>}
                {job.state === 'waiting' && <span className="shrink-0 text-2xs text-muted-foreground">{t('waiting')}</span>}
                {(job.state === 'running' || job.state === 'waiting') && (
                  <button type="button" className={QUIET_LINK} onClick={() => void api.civitaiCancel(job.id).then(() => useStore.getState().readDownloads())}>
                    {t('Cancel')}</button>
                )}
                {job.state === 'done' && <Check aria-label={t('done')} className="size-3.5 shrink-0" />}
                {job.state === 'failed' && <span className="shrink-0 text-2xs text-destructive">{t('failed')}</span>}
                {job.state === 'cancelled' && <span className="shrink-0 text-2xs text-muted-foreground">{job.kept ? t('stopped') : t('cancelled')}</span>}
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
                  {job.takenFor && <span className="text-2xs">{t('Its file shows it is of another kind, so it went to: {0}.', FOLDER_WORDS[job.kind as FileKind])}</span>}
                  {job.unfit && <span className="text-2xs text-warning">{t('It does not run here: {0} models are not supported yet.', job.unfit)}</span>}
                  {job.stayed && <span className="break-all text-2xs text-muted-foreground">{t('The old version stays, no bin takes it here: {0}', job.stayed)}</span>}
                  {job.here !== false && <DeleteFile kind={job.kind} path={job.path} />}
                  {LISTED.includes(job.kind) && job.here !== false && <button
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
                  {!job.needs ? <button type="button" className={cn(QUIET_LINK, 'self-start')} onClick={() => void again(job)}>{t('Try again')}</button> : <Button variant="outline" size="sm" className="self-start" onClick={() => void again(job)}>
                    {job.needs.why === 'access' ? t('Get access and go on') : job.needs.site === 'civitai' ? t('Set the key and go on') : t('Set the token and go on')}</Button>}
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

/** The share of what is being downloaded that has arrived, in percent, the program's update with it; null when nothing is. */
export function arrived(jobs: CivitaiDownload[], own: UpdateView | null = null): number | null {
  const live: { size?: number | null; done: number }[] = jobs.filter((job) => job.state === 'running' || job.state === 'waiting')
  if (own?.installing) live.push({ size: own.total, done: own.done })
  if (!live.length) return null
  const size = live.reduce((sum, job) => sum + (job.size ?? 0), 0)
  return size ? Math.min(100, Math.round((live.reduce((sum, job) => sum + job.done, 0) / size) * 100)) : 0
}

/** The downloads in the top bar of every station, while there are any on the list. */
export function DownloadsPill() {
  const all = useStore((state) => state.downloads)
  const cleared = useStore((state) => state.downloadsCleared)
  const jobs = standing(all, cleared)
  const left = useStore((state) => unfinished(state.kits, state.downloads, state.kitsWanted).length)
  const own = useOwnUpdate()
  const station = useStore((state) => state.station)
  const count = jobs.length + (own ? 1 : 0)
  if (!count && !left) return null
  const share = arrived(jobs, own)
  const failed = jobs.some((job) => job.state === 'failed') || (!!own?.installFailed && !own.installing)
  return (
    // Closed where a line of it leads to another station.
    <Popover.Root key={station}>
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
          {share === null ? count || left : `${share}%`}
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
