import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { SwitchField } from '@/components/ui/controls'
import { Mark } from '@/components/Mark'
import { ReleaseNotes } from '@/components/ReleaseNotes'
import { desktopInvoke } from '@/lib/desktop'
import { t } from '@/lib/i18n'
import { useStore } from '@/store'

/* The app updating itself (app/src-tauri/src/update.rs): only in the desktop app's window, whose
 * shell looks for a signed new version on GitHub and installs it when asked. */

export type UpdateView = {
  current: string
  /** What is new in it, in English; empty in a build made without it. */
  notes?: string
  can: boolean
  auto: boolean
  checking: boolean
  checked: boolean
  /** When a check last succeeded, in milliseconds; absent until one has since the app started. */
  checkedAt?: number | null
  /** `packages`: whether it may bring other Python packages, downloaded at its first start. */
  found: { version: string; notes: string; date: string; packages?: boolean } | null
  error: string
  /** What kind of failure `error` is: offline, refused, unreadable, package, denied, signature, other; empty when none. */
  trouble: string
  /** Whether the install failed, not a look for a new version: then trying again installs. */
  installFailed?: boolean
  /** Whether the last install did not get to its end: the same version is then offered again. */
  unfinished?: boolean
  /** Whether installing asks for the administrator's password (a .deb). */
  password?: boolean
  installing: boolean
  /** Whether a file is being downloaded, which an install stops. */
  downloading?: boolean
  done: number
  total: number | null
}

const PROJECT = 'https://github.com/KazeKaze93/nyxdiffusion'

/** Downloaded so far, as "12.3 of 26.0 MB" or "12.3 MB". */
export function downloaded(done: number, total: number | null) {
  const mb = (bytes: number) => (bytes / 1048576).toFixed(1)
  return total ? t('{0} of {1} MB', mb(done), mb(total)) : t('{0} MB', mb(done))
}

/** A failure in plain words; the updater's own words go under Details. */
export function troubleSaid(trouble: string, installing: boolean) {
  if (trouble === 'offline') return t('Could not reach GitHub. Check the connection and try again.')
  if (trouble === 'refused') return t('GitHub answered with an error. Try again later.')
  if (trouble === 'unreadable') return t('The new version’s description could not be read. Try again later.')
  if (trouble === 'package') return t('This release has no package for your system.')
  if (trouble === 'denied') return t('The package was not installed: Linux did not get the administrator’s password or refused the package.')
  if (trouble === 'signature') return t('The download is not signed by the author, so nothing was installed.')
  return installing ? t('Could not install the new version.') : t('Could not check for a new version.')
}

/** What went wrong, with the updater's words folded under Details and a way to copy them. */
function Trouble({ view, again }: { view: UpdateView; again: () => void }) {
  const [copied, setCopied] = useState(false)
  return (
    <div role="alert" className="flex flex-col gap-1.5">
      <p className="text-xs text-destructive">{troubleSaid(view.trouble, !!view.installFailed)}</p>
      <div className="flex items-center gap-3">
        <Button variant="outline" className="h-8 w-fit" onClick={again}>{t('Try again')}</Button>
      </div>
      <details className="text-xs text-muted-foreground">
        <summary className="w-fit cursor-pointer select-none">{t('Details of the error')}</summary>
        <div className="mt-1 flex items-start gap-2">
          <code className="min-w-0 flex-1 break-words rounded bg-sunken px-2 py-1">{view.error}</code>
          <Button
            variant="outline"
            className="h-7 w-fit shrink-0 px-2 text-xs"
            onClick={() => void navigator.clipboard?.writeText(view.error).then(() => setCopied(true), () => undefined)}
          >
            {copied ? t('Copied') : t('Copy')}</Button>
        </div>
      </details>
    </div>
  )
}

export function UpdatesSection() {
  const invoke = desktopInvoke()
  const [view, setView] = useState<UpdateView | null>(null)
  const [asking, setAsking] = useState(false)
  const [problem, setProblem] = useState('')
  // A look or an install asked for here: the shell answers it only at its end.
  const [going, setGoing] = useState(false)
  // Work not kept in a tool cannot reach here: leaving the tool asks first. A running job can.
  const busy = useStore((state) => state.jobs.some((job) => job.state === 'waiting' || job.state === 'running' || job.state === 'paused'))

  const call = (command: string, args?: Record<string, unknown>) => {
    if (!invoke) return Promise.resolve()
    setProblem('')
    return invoke(command, args)
      .then((answer) => setView(answer as UpdateView))
      .catch((error) => setProblem(String(error)))
  }

  const start = (command: 'update_check' | 'update_install') => {
    setGoing(true)
    void call(command).finally(() => setGoing(false))
  }

  useEffect(() => {
    void call('update_state')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // While it looks or downloads, its state twice a second.
  const moving = !!view && (going || view.checking || view.installing)
  useEffect(() => {
    if (!moving || !invoke) return
    const look = () => void invoke('update_state').then((answer) => setView(answer as UpdateView)).catch(() => undefined)
    look()
    const timer = window.setInterval(look, 500)
    return () => window.clearInterval(timer)
  }, [moving, invoke])

  if (!invoke) {
    return (
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t('Updates')}</h3>
        <p className="text-xs text-muted-foreground">{t('The app updates itself; in a browser tab there is nothing to update here.')}</p>
      </section>
    )
  }
  if (!view) return null

  return (
    <div className="flex flex-col gap-5">
      <section className="flex max-w-md flex-col gap-2">
        <div className="flex items-center gap-3">
          <Mark className="size-10 shrink-0" />
          <div className="flex flex-col gap-0.5">
            <h3 className="text-sm font-medium">{t('NyxDiffusion')}</h3>
            <p className="text-xs">{t('Current version: {0}', view.current)}</p>
            <a href={PROJECT} target="_blank" rel="noreferrer" className="w-fit text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground">
              {t('The project on GitHub')}</a>
          </div>
        </div>
        {!view.can ? (
          <p className="text-xs text-muted-foreground">{t('This build cannot update itself: it was made without the key that new versions are checked by.')}</p>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              {t('Your models, pictures and settings stay as they are. Only versions signed by the author of NyxDiffusion are installed.')}</p>
            <SwitchField label={t('Look for a new version when the app starts')} checked={view.auto} onChange={(on) => void call('update_auto', { on })} />
            <div className="flex items-center gap-3">
              <Button variant="outline" className="h-8 w-fit" disabled={moving} onClick={() => start('update_check')}>
                {t('Look now')}</Button>
              <span role="status" className="text-xs text-muted-foreground">
                {view.checking
                  ? t('Looking…')
                  : view.installing
                    ? t('Downloading: {0}', downloaded(view.done, view.total))
                    : view.found
                      ? t('NyxDiffusion {0} is available.', view.found.version)
                      : view.checked && !view.error && !view.unfinished
                        ? t('This is the newest version.')
                        : ''}
              </span>
            </div>
            {view.unfinished && <p className="text-xs text-destructive">{t('The last installation stopped halfway, so files of two versions are mixed. Install again: your pictures, settings and models are not affected.')}</p>}
            {!!view.checkedAt && <p className="text-2xs text-muted-foreground">{t('Last checked: {0}', new Date(view.checkedAt).toLocaleString())}</p>}
            {view.error && !moving && <Trouble view={view} again={() => start(view.installFailed ? 'update_install' : 'update_check')} />}
            {problem && <p className="text-xs text-destructive">{problem}</p>}
          </>
        )}
      </section>
      {view.can && view.found && (
        <section className="flex flex-col gap-2" aria-label={t('The new version')}>
          <h3 className="text-sm font-medium">
            {view.found.date ? t('NyxDiffusion {0}, {1}', view.found.version, view.found.date) : t('NyxDiffusion {0}', view.found.version)}
          </h3>
          {asking ? (
            <div className="flex max-w-md flex-col gap-2 rounded-md border p-3">
              <p className="text-xs">{t('The app closes, the new version is installed, and the app restarts.')}</p>
              {view.password && <p className="text-xs">{t('Linux will ask for the administrator’s password.')}</p>}
              {view.found.packages && <p className="text-xs">{t('Its first start may also download new Python packages, about 3 GB. If they do not arrive, NyxDiffusion goes on with the ones it has.')}</p>}
              {view.downloading && <p className="text-xs text-destructive">{t('A file is still downloading. Installing stops it; started again later, it usually goes on from where it stopped.')}</p>}
              {busy && <p className="text-xs text-destructive">{t('A job is still running. Installing stops it, and what it has not made yet is lost.')}</p>}
              <div className="flex gap-2">
                <Button className="h-8 w-fit" onClick={() => { setAsking(false); start('update_install') }}>
                  {t('Install and restart')}</Button>
                <Button variant="outline" className="h-8 w-fit" onClick={() => setAsking(false)}>
                  {t('Later')}</Button>
              </div>
            </div>
          ) : (
            <Button className="h-8 w-fit" disabled={moving} onClick={() => void call('update_state').then(() => setAsking(true))}>
              {t('Install NyxDiffusion {0}…', view.found.version)}</Button>
          )}
          {view.found.notes && <ReleaseNotes notes={view.found.notes} />}
        </section>
      )}
      <section data-setting="news" className="flex flex-col gap-2 rounded-md" aria-label={t('What is new in {0}', view.current)}>
        <h3 className="text-sm font-medium">{t('What is new in {0}', view.current)}</h3>
        {view.notes ? (
          <ReleaseNotes notes={view.notes} />
        ) : (
          <p className="text-xs text-muted-foreground">{t('This copy was made without the notes of its version. The notes of every release are on GitHub.')}</p>
        )}
        <a href={`${PROJECT}/releases`} target="_blank" rel="noreferrer" className="w-fit text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground">
          {t('All versions on GitHub')}</a>
      </section>
    </div>
  )
}
