import { useEffect, useState, type ReactNode } from 'react'
import { Check, ChevronRight, Copy, Download, ExternalLink, FolderOpen, RotateCw } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { shortSize } from '@/lib/civitai'
import { t } from '@/lib/i18n'
import { KIT_WORDS, STARTER_WORDS, kitMissing, kitState } from '@/lib/kits'
import { useToolBar, useVersionSize } from '@/lib/toolbar'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Kit, KitId, Picture } from '@/types'

/* The one way a model that is missing is installed (remark 21e): what it is for, its size, one
 * button with its progress, and the files by hand for whoever wants that. The server fetches
 * them (kits.rs); the tool that waits for them opens by itself, with no restart. */

/** A set of models by its id, read from the server when first shown; null until then. */
export function useKit(id: KitId): Kit | null {
  const kit = useStore((state) => state.kits?.find((one) => one.id === id) ?? null)
  useEffect(() => {
    if (!useStore.getState().kits) void useStore.getState().readKits()
  }, [])
  return kit
}

/** Why Face cannot run: '' when it can, null until the engine has said. Asked again when the files
 * of its set have come. */
export function useFaceMissing(): string | null {
  const ready = useStore((state) => state.kits?.find((kit) => kit.id === 'face')?.ready)
  const [missing, setMissing] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    api.portraitState().then(
      (state) => live && setMissing(state.missing),
      (error: Error) => live && setMissing(error.message),
    )
    return () => {
      live = false
    }
  }, [ready])
  return missing
}

function ByHand({ kit }: { kit: Kit }) {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState('')
  const [looking, setLooking] = useState(false)
  const folders = [...new Set(kit.files.map((file) => file.folder))]
  const look = async () => {
    setLooking(true)
    await useStore.getState().readKits()
    await useStore.getState().reloadOptions()
    setLooking(false)
  }
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1 self-start rounded text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
      >
        <ChevronRight className={cn('size-3.5 transition-transform duration-instant', open && 'rotate-90')} aria-hidden />
        {t('Install by hand')}
      </button>
      {open && (
        <div className="flex flex-col gap-3 text-xs">
          {folders.map((folder) => (
            <div key={folder} className="flex flex-col gap-1">
              <div className="flex items-start gap-1.5">
                <code className="min-w-0 flex-1 break-all rounded bg-sunken px-1.5 py-1 text-2xs">{folder}</code>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('Copy the folder’s path')}
                  title={copied === folder ? t('Copied') : t('Copy the folder’s path')}
                  onClick={() => void navigator.clipboard?.writeText(folder).then(() => setCopied(folder), () => undefined)}
                >
                  {copied === folder ? <Check aria-hidden /> : <Copy aria-hidden />}
                </Button>
              </div>
              <ul className="flex flex-col gap-0.5">
                {kit.files.filter((file) => file.folder === folder).map((file) => (
                  <li key={file.name} className="flex items-center gap-1.5">
                    {file.here ? <Check aria-label={t('is there')} className="size-3.5 shrink-0" /> : <span aria-hidden className="mx-1 size-1.5 shrink-0 rounded-full border border-muted-foreground" />}
                    <a href={file.page} target="_blank" rel="noreferrer" className="inline-flex min-w-0 items-center gap-1 underline-offset-2 hover:underline">
                      <span className="min-w-0 break-all">{file.name}</span>
                      <ExternalLink className="size-3 shrink-0 text-muted-foreground" aria-hidden />
                    </a>
                    <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">{shortSize(file.size)}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <Button variant="outline" size="sm" className="self-start" disabled={looking} onClick={() => void look()}>
            <RotateCw aria-hidden /> {t('Check again')}
          </Button>
        </div>
      )}
    </div>
  )
}

/** The installer of one set. `bare`: without its heading, inside a section that has one. `starter`:
 * offered to one who has no model yet: the one button, without the folders and the files by hand. */
export function KitInstall({ id, bare = false, starter = false, className }: { id: KitId; bare?: boolean; starter?: boolean; className?: string }) {
  const kit = useKit(id)
  const failed = useStore((state) => state.kitsError)
  const downloads = useStore((state) => state.downloads)
  const [problem, setProblem] = useState('')
  const [asking, setAsking] = useState(false)
  if (!kit) {
    return failed ? (
      <div role="alert" className={cn('flex flex-col items-start gap-2 text-xs', className)}>
        <span>{failed}</span>
        <Button variant="outline" size="sm" onClick={() => void useStore.getState().readKits()}>{t('Try again')}</Button>
      </div>
    ) : null
  }
  const words = (starter && STARTER_WORDS[id]) || KIT_WORDS[id]
  const now = kitState(kit, downloads)
  const busy = now.state === 'running' || now.state === 'waiting'
  const share = Math.min(1, now.done / kit.size)
  const install = async () => {
    setProblem('')
    setAsking(true)
    try {
      await api.installKit(id)
    } catch (error) {
      setProblem((error as Error).message)
    }
    await useStore.getState().readDownloads()
    setAsking(false)
  }
  const stop = async () => {
    await Promise.all(now.jobs.map((job) => api.civitaiCancel(job.id).catch(() => undefined)))
    await useStore.getState().readDownloads()
  }
  const wrong = problem || now.error
  return (
    <section aria-label={words.title} data-kit={id} className={cn('flex flex-col gap-2.5', className)}>
      {!bare && (
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-semibold">{words.title}</h3>
          <p className="text-xs leading-relaxed text-muted-foreground">{words.about}</p>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        <span className="text-foreground">{kit.name}</span> · {t('{0} {0|file|files}', kit.files.length)} · <span className="tabular-nums">{shortSize(kit.size)}</span> ·{' '}
        {kit.license === 'other' ? (
          <a href={kit.files[0].page} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">{t('licence on its page')}</a>
        ) : t('licence {0}', kit.license)}
      </p>
      {now.state === 'ready' ? (
        <p className="flex items-center gap-1.5 text-xs font-medium"><Check className="size-3.5" aria-hidden /> {t('Installed')}</p>
      ) : busy ? (
        <div className="flex flex-col gap-1.5">
          <div role="progressbar" aria-label={words.title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(share * 100)} className="h-1.5 overflow-hidden rounded bg-muted">
            <div className="nx-fill h-full bg-progress" style={{ transform: `scaleX(${share})` }} />
          </div>
          <div className="flex items-center justify-between gap-2 text-xs tabular-nums text-muted-foreground">
            <span>{now.state === 'waiting' ? t('Waiting for other downloads') : t('{0} of {1}', shortSize(now.done), shortSize(kit.size))}</span>
            <Button variant="ghost" size="sm" onClick={() => void stop()}>{t('Cancel')}</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button disabled={asking} onClick={() => void install()}>
            <Download aria-hidden /> {wrong ? t('Try again') : t('Download and install · {0}', kitMissing(kit))}
          </Button>
          {!starter && (
            <Button variant="outline" onClick={() => void api.openKitFolder(id).catch((error: Error) => setProblem(error.message))}>
              <FolderOpen aria-hidden /> {t('Open folder')}
            </Button>
          )}
        </div>
      )}
      {wrong && !busy && <p role="alert" className="text-xs text-destructive">{wrong}</p>}
      {now.state !== 'ready' && !starter && <ByHand kit={kit} />}
    </section>
  )
}

/** A tool works without this set, better with it: one line that opens its installer; nothing once it is here. */
export function KitOffer({ id, className }: { id: KitId; className?: string }) {
  const kit = useKit(id)
  const downloads = useStore((state) => state.downloads)
  const [open, setOpen] = useState(false)
  if (!kit || kit.ready) return null
  const shown = open || kitState(kit, downloads).state !== 'missing'
  return (
    <div className={cn('flex flex-col gap-2 rounded-md border border-dashed p-2.5', className)}>
      {shown ? (
        <KitInstall id={id} />
      ) : (
        <button type="button" aria-expanded={false} title={KIT_WORDS[id].about} onClick={() => setOpen(true)} className="flex items-center gap-2 rounded text-left text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
          <Download className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">{KIT_WORDS[id].title}</span>
          <span className="shrink-0 tabular-nums">{kitMissing(kit)}</span>
        </button>
      )}
    </div>
  )
}

/** A tool of Fix whose model is not here: the picture stays, its panel is the installer. */
export function KitStation({ id, picture, children }: { id: KitId; picture: Picture; children?: ReactNode }) {
  useToolBar({ seed: String(picture.params.seed ?? ''), size: useVersionSize(picture, picture.final), keep: () => undefined, canKeep: false, close: () => useStore.getState().closeFix() })
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center bg-canvas p-4">
        <img src={api.imageUrl(picture.final || picture.id, 'full')} alt={t('The picture as it was')} className="max-h-full max-w-full object-contain" />
      </div>
      <aside className="scroll-thin flex w-[340px] shrink-0 flex-col gap-4 overflow-y-auto border-l bg-card px-3.5 py-3">
        <KitInstall id={id} />
        {children}
      </aside>
    </div>
  )
}
