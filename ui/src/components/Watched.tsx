import { useEffect, useRef, useState } from 'react'
import { FolderClock, FolderOpen, Library, Pause, Play } from 'lucide-react'
import { Popover } from 'radix-ui'

import { api, type WatchTold } from '@/api'
import { Progress } from '@/components/ui/progress'
import { Button, ICON_GHOST, QUIET_LINK, SMALL_OUTLINE } from '@/components/ui/button'
import { Select } from '@/components/ui/controls'
import { FolderField } from '@/components/ui/folder'
import { t } from '@/lib/i18n'
import { checkpointSaid, plainWhy, shortName } from '@/lib/loras'
import { noFolders, openFolder } from '@/lib/saving'
import { percent, standing } from '@/lib/stage'
import { cn } from '@/lib/utils'
import { doWatching, stopWatched, takeWatching, useWatching, type WatchSetup } from '@/lib/watching'
import { Segmented } from '@/stations/adjust/controls'
import { useStore } from '@/store'
import type { FinishHow } from '@/types'

/** Shared with Hires fix for a folder and the presets of Adjust: usually the same folder. */
const LAST_FOLDER = 'nyxdiffusion.finishFolder'
const FIELD = 'h-8 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

/** `×1.5 · Denoising strength 0.35`, or that only the upscaler runs. */
const howSaid = (how?: Partial<FinishHow> | null) =>
  !how ? '' : [`×${how.scale}`, how.enlarge_only ? t('enlarge only') : `${t('Denoising strength')} ${how.denoise}`].join(' · ')

const REASONS: Record<string, string> = {
  large: t('Larger than 64 MB'),
  unread: t('Cannot be opened as a picture'),
  same: t('The same picture has been done already'),
  deleted: t('Its copy was deleted from the library'),
  old: t('A copy of a picture that was in the folder before'),
}

/** What was done otherwise than asked for a picture: the checkpoint in place of its own, no tiles, no details. */
const notedSaid = (notes: { gone?: string; alike?: [string, string]; other?: [string, string]; why?: string[]; said?: string } | null, model?: string) =>
  [
    notes?.gone && (model ? t('The checkpoint {0} is not here: {1} was used.', notes.gone, shortName(model)) : t('The checkpoint {0} is not here: the one that is loaded was used.', notes.gone)),
    checkpointSaid(notes),
    notes?.why?.length && t('Not in tiles: {0}.', [...new Set(notes.why.map(plainWhy))].join(', ')),
    notes?.said && t('Hires fix is done, what follows it is not: {0}', notes.said),
  ]
    .filter(Boolean)
    .join(' ')

/** What stands in the way or what is going on, in a title and a sentence; none while all goes well. */
function message(told: WatchTold): { title?: string; text: string; bad?: boolean } | null {
  if (told.state === 'stopped') {
    const again = t('Then press Resume.')
    if (told.why === 'folder') return { bad: true, title: t('The folder is not available'), text: `${t('Connect its disk or the network drive again, or give NyxDiffusion access to it.')} ${again}` }
    if (told.why === 'own') return { bad: true, title: t('NyxDiffusion saves files into this folder'), text: `${t('It would take them for new pictures. Choose another folder for saving in Settings › Storage, or turn the watch off.')} ${again}` }
    if (told.why === 'disk') return { bad: true, title: t('Not enough disk space'), text: `${t('Free some space on the disk of the library.')} ${again}` }
    if (told.why === 'model')
      return { bad: true, title: t('Hires fix has no model'), text: `${told.model ? t('{0} is not here any more. Put it back, or turn the watch off and on with another one.', told.model) : t('Install one from the Catalog.')} ${again}` }
    return { bad: true, title: t('Three pictures failed in a row'), text: t('The reasons are below. Resume goes on with the next picture.') }
  }
  if (told.state === 'pausing') return { text: t('This picture will be finished. The next one will not be started.') }
  if (told.state === 'paused')
    return { text: told.why === 'restart' ? t('NyxDiffusion was started again. Go on with the folder?') : told.why === 'cancelled' ? t('The picture was stopped half-way. It is waiting again.') : t('No new pictures are started.') }
  if (told.held) return { text: told.engine ? t('Your own job is running. The folder resumes when it ends.') : t('Waiting for the engine.') }
  if (!told.now && !told.waiting) return { text: t('Waiting for new pictures.') }
  return null
}

const SIGNS: Record<string, string> = { on: t('Watching'), pausing: t('Pausing'), paused: t('Paused'), stopped: t('Stopped') }

/** The sign of the watched folder in the top bar of every station, while there is one: the block
 * opens from it, and the pause is one press beside it. */
export function WatchedSign() {
  const told = useWatching((state) => state.told)
  const setup = useWatching((state) => state.setup)
  const open = useWatching((state) => state.open)
  const { setOpen } = useWatching.getState()
  const there = !!told && told.state !== 'off'
  if (!there && !setup) return null
  const state = there ? told.state : 'off'
  const word = there ? SIGNS[state] : t('Watched folder')
  return (
    <span data-watched={state} className="flex shrink-0 items-center gap-1">
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button
            type="button"
            aria-label={there ? t('Watched folder: {0}', word) : word}
            title={there ? `${t('Watched folder')}\n${told.folder}` : word}
            className={cn(
              'flex h-7 items-center gap-1.5 rounded-full border bg-raised px-2.5 text-xs shadow-elevation-1 outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
              state === 'on' && 'border-chosen bg-chosen-soft',
              state === 'stopped' && 'border-destructive text-destructive',
            )}
          >
            <FolderClock className="size-3.5" aria-hidden />
            {/* In a narrow window the word goes while all is well; that it stopped is not told by colour alone. */}
            <span className={cn(state === 'on' && 'max-[1100px]:sr-only')}>{word}</span>
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            data-keeps-panels
            aria-label={t('Watched folder')}
            align="end"
            sideOffset={6}
            collisionPadding={8}
            onKeyDown={(event) => event.stopPropagation()}
            className="scroll-thin z-50 flex max-h-[min(560px,var(--radix-popover-content-available-height))] w-[440px] max-w-[calc(100vw-32px)] flex-col gap-3 overflow-y-auto rounded-panel border bg-popover p-4 text-sm text-popover-foreground shadow-elevation-3 outline-none"
          >
            {there ? <Standing told={told} /> : setup && <SetUp setup={setup} />}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {state === 'on' && (
        <button type="button" aria-label={t('Pause the watched folder')} title={t('Pause the watched folder')} onClick={() => void doWatching('pause')} className={cn(ICON_GHOST, 'size-7')}>
          <Pause className="size-3.5" aria-hidden />
        </button>
      )}
    </span>
  )
}

/** The files something is to be said of, each with it. */
function Files({ label, files, all }: { label: string; files: { name: string; said: string; bad?: boolean }[]; all: number }) {
  return (
    <ul className="scroll-thin max-h-36 overflow-y-auto rounded-md border border-divider text-xs" tabIndex={0} aria-label={label}>
      {files.map((one) => (
        <li key={one.name} className="flex flex-col border-b border-divider px-2.5 py-1.5 last:border-b-0">
          <span className="truncate" title={one.name}>{one.name}</span>
          <span className={cn('break-words leading-snug', one.bad ? 'text-destructive' : 'text-muted-foreground')}>{one.said}</span>
        </li>
      ))}
      {all > files.length && <li className="px-2.5 py-1.5 text-muted-foreground">{t('and {0} more', all - files.length)}</li>}
    </ul>
  )
}

/** How the watch stands: the folder, its work, the counts, the picture at work and those left out. */
function Standing({ told }: { told: WatchTold }) {
  const said = message(told)
  const left = told.left ?? []
  const noted = told.noted ?? []
  const [asked, setAsked] = useState(false)
  // The button pressed may go with the state it belonged to: the focus stays in the block.
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (document.activeElement === document.body) box.current?.focus()
  }, [told.state])
  const now = standing({ progress: 0, ...told.now })
  const act = (what: 'pause' | 'resume' | 'retry') => {
    setAsked(true)
    void doWatching(what).finally(() => setAsked(false))
  }
  return (
    <div ref={box} tabIndex={-1} className="flex flex-col gap-3 outline-none">
      <div className="flex flex-col gap-1">
        <h2 className="text-md font-bold">{t('Watched folder')}</h2>
        <div className="flex min-w-0 items-center gap-2">
          <span title={told.folder} data-folder={told.folder} className="min-w-0 flex-1 truncate text-left [direction:rtl]"><bdi>{told.folder}</bdi></span>
          {!noFolders() && (
            <button type="button" className={ICON_GHOST} aria-label={t('Open the folder')} title={t('Open the folder')} onClick={() => openFolder(told.folder ?? '')}>
              <FolderOpen aria-hidden />
            </button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">{told.kind === 'adjust' ? t('Preset “{0}” of Adjust', told.look ?? '') : `${t('Hires fix')} ${howSaid(told.how)}`}</p>
      </div>
      <dl aria-label={t('Pictures')} className="flex gap-5 border-y border-divider py-2 tabular-nums">
        {([['waiting', t('Waiting')], ['done', t('Done')], ['failed', t('Failed')]] as const).map(([key, label]) => (
          <div key={key} data-count={key} className={cn('flex gap-1.5', key === 'failed' && 'ml-auto', key === 'failed' && !!told.failed && 'text-destructive')}>
            <dt className={cn(!(key === 'failed' && told.failed) && 'text-muted-foreground')}>{label}</dt>
            <dd className="font-semibold">{told[key]}</dd>
          </div>
        ))}
      </dl>
      {told.now && (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-3">
            <span className="mr-auto truncate" title={told.now.name}>{told.now.name}</span>
            <span className="tabular-nums text-chosen-text">{percent(now.share)}</span>
            <Button variant="outline" size="sm" className="shrink-0" disabled={!told.now.job} title={t('Stops this picture half-way. It will wait again, and the folder is paused.')} onClick={() => void stopWatched(told.now!.job)}>{t('Stop')}</Button>
          </div>
          <Progress label={told.now.name} share={now.share} />
          {/* The line keeps its place when nothing is said in it. */}
          <p data-doing className="min-h-4 text-xs text-muted-foreground first-letter:uppercase">{now.doing}</p>
        </div>
      )}
      {said && (
        <div role={said.bad ? 'alert' : 'status'} className={cn('text-xs leading-snug', said.bad ? 'border-l-2 border-destructive pl-2.5' : 'text-muted-foreground')}>
          {said.title && <p className="text-sm font-semibold text-destructive">{said.title}</p>}
          <p>{said.text}</p>
        </div>
      )}
      {left.length > 0 && (
        <section aria-label={t('Left out')} className="flex flex-col gap-1">
          <div className="flex items-baseline justify-between gap-3">
            <h3 className="text-xs font-semibold">{t('Left out')} <span className="font-normal tabular-nums text-muted-foreground">{told.leftAll}</span></h3>
            {!!told.failed && <button type="button" className={QUIET_LINK} disabled={asked} onClick={() => act('retry')}>{t('Try the failed ones again')}</button>}
          </div>
          <Files label={t('Left out')} files={left.map((one) => ({ name: one.name, said: REASONS[one.why] ?? one.why, bad: one.failed }))} all={told.leftAll ?? 0} />
        </section>
      )}
      {noted.length > 0 && (
        <section aria-label={t('Done otherwise')} className="flex flex-col gap-1">
          <h3 className="text-xs font-semibold">{t('Done otherwise')} <span className="font-normal tabular-nums text-muted-foreground">{told.notedAll}</span></h3>
          <Files label={t('Done otherwise')} files={noted.map((one) => ({ name: one.name, said: notedSaid(one.notes, told.model) }))} all={told.notedAll ?? 0} />
        </section>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={cn(SMALL_OUTLINE, 'mr-auto')}
          onClick={() => {
            useWatching.getState().setOpen(false)
            useStore.getState().showInLibrary({ source: 'watched' })
          }}
        >
          <Library aria-hidden />
          {t('View in Library')}
        </button>
        <Button variant="ghost" size="sm" title={t('What is done stays in the library.')} onClick={() => void doWatching('end').then(() => useWatching.getState().setOpen(false))}>{t('Turn off')}</Button>
        {told.state === 'on' ? (
          <Button variant="outline" size="sm" disabled={asked} onClick={() => act('pause')}><Pause aria-hidden />{t('Pause')}</Button>
        ) : (
          <Button variant="outline" size="sm" disabled={asked} onClick={() => act('resume')}><Play aria-hidden />{t('Resume')}</Button>
        )}
      </div>
    </div>
  )
}

/** Switching a watch on: the folder, one kind of work, and what is to become of the pictures there. */
function SetUp({ setup }: { setup: WatchSetup }) {
  const finish = useStore((state) => state.finish)
  // As `Model` shows it: the one chosen, also when nothing was made with it yet.
  const model = useStore((state) => state.request?.model || state.options?.model || '')
  const [folder, setFolder] = useState(() => {
    try {
      return setup.folder ?? window.localStorage.getItem(LAST_FOLDER) ?? ''
    } catch {
      return setup.folder ?? ''
    }
  })
  const [kind, setKind] = useState(setup.kind)
  const [prompt, setPrompt] = useState(setup.prompt ?? '')
  const [looks, setLooks] = useState(setup.look ? [setup.look] : [])
  const [look, setLook] = useState(setup.look?.name ?? '')
  const [there, setThere] = useState<number | null>(null)
  const [old, setOld] = useState<'new' | 'all'>('new')
  const [refused, setRefused] = useState('')
  const [wrong, setWrong] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let mine = true
    api.looks().then(({ looks: found }) => mine && setLooks((was) => [...found, ...was.filter((one) => !found.some((other) => other.name === one.name))]), () => undefined)
    return () => void (mine = false)
  }, [])
  useEffect(() => {
    let mine = true
    setThere(null)
    setRefused('')
    setOld('new')
    if (folder) api.watchLook(folder).then(({ pictures }) => mine && setThere(pictures), (error: Error) => mine && setRefused(error.message))
    return () => void (mine = false)
  }, [folder])
  // Kept while the settings are looked at: the block comes back as it was left.
  const keep = () => useWatching.setState({ setup: { kind, folder, prompt, look: looks.find((one) => one.name === look) } })
  const settings = () => {
    keep()
    useWatching.setState({ open: false })
    // The panel of its settings stands over the tray, where pictures are made and chosen.
    if (['fix', 'letter', 'video', 'audio', 'mesh'].includes(useStore.getState().station)) useStore.getState().goTo('compose')
    window.setTimeout(() => useStore.getState().setOpenPanel('finish', true), 0)
  }
  const chosen = looks.find((one) => one.name === look)
  const why = !folder ? t('Choose a folder first.') : refused ? refused : there === null ? t('Looking at the folder…') : kind === 'adjust' && !chosen ? t('Choose a preset first.') : ''
  const begin = async () => {
    if (why || busy) return
    setBusy(true)
    setWrong('')
    try {
      window.localStorage.setItem(LAST_FOLDER, folder)
    } catch {
      // no storage: the folder is chosen again next time
    }
    try {
      takeWatching(await api.watchBegin({ folder, old: old === 'all', ...(kind === 'adjust' && chosen ? { look: { name: chosen.name, stack: chosen.stack } } : { how: finish, prompt, model }) }))
      useWatching.setState({ setup: null })
    } catch (error) {
      setWrong((error as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div>
        <h2 className="text-md font-bold">{t('Watched folder')}</h2>
        <p className="mt-0.5 text-xs leading-snug text-muted-foreground">{t('New pictures in the folder are processed one after another. The originals are only read, the results are in the Library.')}</p>
      </div>
      <FolderField label={t('Folder')} value={folder} onChange={setFolder} hint={t('Its subfolders are not looked into.')} />
      {refused && <p role="alert" className="text-xs text-destructive">{refused}</p>}
      <div className="flex flex-col gap-2 border-t border-divider pt-3">
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-muted-foreground">{t('What is done with each')}</span>
          <Segmented label={t('What is done with each')} value={kind} onChange={setKind} options={[['finish', t('Hires fix')], ['adjust', t('Preset of Adjust')]]} />
        </div>
        {kind === 'finish' ? (
          <>
            <div className="flex items-center justify-between gap-3">
              <span className="min-w-0 tabular-nums">{howSaid(finish)}</span>
              <button type="button" className={cn(SMALL_OUTLINE, 'shrink-0')} onClick={settings}>{t('Hires fix settings')}</button>
            </div>
            {model && (
              <p data-model={model} title={model} className="break-words text-xs leading-snug text-muted-foreground">
                {t('Pictures whose checkpoint is not here or not named are done with {0}.', shortName(model))}
              </p>
            )}
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              {t('Prompt for pictures with no prompt')}
              <input className={FIELD} placeholder={t('optional')} value={prompt} onChange={(event) => setPrompt(event.target.value)} />
            </label>
          </>
        ) : looks.length ? (
          <Select label={t('Preset')} value={look} placeholder={t('Choose…')} className="h-8" onValueChange={setLook} items={looks.map((one) => ({ value: one.name, label: one.name }))} />
        ) : (
          <p className="text-xs text-muted-foreground">{t('There are no presets yet. Save one in Adjust first.')}</p>
        )}
        <p className="text-xs text-muted-foreground">{t('The settings stay as they are now until the watch is turned off.')}</p>
      </div>
      {!!there && (
        <div className="flex flex-col gap-1.5 border-t border-divider pt-3">
          <span>{t('There {0|is|are} {0} {0|picture|pictures} in it already.', there)}</span>
          <Segmented label={t('Pictures already there')} value={old} onChange={setOld} options={[['new', t('Only new ones')], ['all', t('These {0} too', there)]]} />
        </div>
      )}
      {wrong && <p role="alert" className="text-xs text-destructive">{wrong}</p>}
      <div className="flex items-center justify-end gap-2">
        <span id="watch-why" className="mr-auto text-xs text-muted-foreground">{why && !refused ? why : t('Your own jobs go first.')}</span>
        <Button variant="ghost" size="sm" onClick={() => useWatching.getState().setOpen(false)}>{t('Cancel')}</Button>
        <Button size="sm" disabled={!!why || busy} busy={busy} aria-describedby="watch-why" title={why || undefined} onClick={() => void begin()}>{t('Turn on')}</Button>
      </div>
    </>
  )
}
