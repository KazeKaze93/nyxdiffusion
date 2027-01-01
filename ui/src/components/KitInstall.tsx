import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronRight, Copy, Download, ExternalLink, FolderOpen, RotateCw, ShieldCheck, Trash2 } from 'lucide-react'

import { api } from '@/api'
import { KitFacts } from '@/components/KitFacts'
import { Button, FOCUS } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/controls'
import { shortSize } from '@/lib/civitai'
import { t } from '@/lib/i18n'
import { KIT_WORDS, STARTER_WORDS, kitMemory, kitMissing, kitRam, kitSizes, kitState } from '@/lib/kits'
import { useToolBar, useVersionSize } from '@/lib/toolbar'
import { cn } from '@/lib/utils'
import { fail, useStore } from '@/store'
import { KeyButton } from '@/stations/civitai/KeyButton'
import type { Kit, KitId, Picture } from '@/types'

/* The one way a model that is missing is installed: what it is for, its size, one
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

function ByHand({ kit, children }: { kit: Kit; children?: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cn('flex items-center gap-1 self-start rounded text-xs text-muted-foreground hover:text-foreground', FOCUS)}
      >
        <ChevronRight className={cn('size-3.5 transition-transform duration-instant', open && 'rotate-90')} aria-hidden />
        {t('Install by hand')}
      </button>
      {open && <KitFiles kit={kit} />}
      {open && children}
    </div>
  )
}

/** The second source of a set, offered once the first gave no answer and among the files by hand.
 * The press is the consent, each time: what that site is and what it sees stands under the button. */
function FromModelScope({ kit, failed = false, busy, onPress, className }: { kit: Kit; failed?: boolean; busy: boolean; onPress: () => void; className?: string }) {
  const packages = kit.files.some((file) => !file.here && !file.page.startsWith('https://huggingface.co/'))
  return (
    <div className={cn('flex flex-col items-start gap-1.5 text-xs leading-snug text-muted-foreground', className)}>
      <Button variant="outline" size="sm" disabled={busy} onClick={onPress}><Download aria-hidden /> {t('Download from ModelScope')}</Button>
      <p>
        {failed && <>{t('Hugging Face did not answer.')} </>}
        {t('The same files are on ModelScope, a site of Alibaba in China. It will see your internet address, the name of this program, which files you take and when. Using the site counts as accepting its terms; they say that it is meant for mainland China, and that anywhere else it is at your own risk. Each file is checked against the published checksum; your tokens are not sent.')}
        {packages && <> {t('Its Python packages still come from PyPI and GitHub.')}</>}{' '}
        <a href="https://modelscope.cn/protocol/%E7%94%A8%E6%88%B7%E5%8D%8F%E8%AE%AE" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">{t('Terms of ModelScope (in Chinese)')}</a>{' · '}
        <a href="https://modelscope.cn/protocol/%E9%9A%90%E7%A7%81%E6%94%BF%E7%AD%96" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">{t('Privacy policy (in Chinese)')}</a>
      </p>
    </div>
  )
}

/** The folders of a set and its files with their pages, for whoever puts them there by hand.
 * `children`: one more button beside the new look. */
function KitFiles({ kit, children }: { kit: Kit; children?: ReactNode }) {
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
      <div className="flex flex-wrap gap-2">
        {children}
        <Button variant="outline" size="sm" disabled={looking} onClick={() => void look()}>
          <RotateCw aria-hidden /> {t('Check again')}
        </Button>
      </div>
    </div>
  )
}

/** What can be done with a set that is here: its files compared with the published ones, broken ones
 * fetched anew, the set deleted. */
function KitCare({ kit }: { kit: Kit }) {
  const [busy, setBusy] = useState<'' | 'check' | 'mend' | 'remove'>('')
  const [said, setSaid] = useState<{ text: string; wrong?: boolean } | null>(null)
  const [broken, setBroken] = useState<string[]>([])
  const [asking, setAsking] = useState<'' | 'bin' | 'forever'>('')
  const going = kit.files.filter((file) => file.here && !file.own && !file.theirs && !file.users?.length)
  const staying = kit.files.filter((file) => file.here && !going.includes(file))
  const run = async (what: 'check' | 'mend' | 'remove', work: () => Promise<void>) => {
    setBusy(what)
    setSaid(null)
    try {
      await work()
    } catch (error) {
      setSaid({ text: (error as Error).message, wrong: true })
    }
    setBusy('')
  }
  const again = async () => {
    await useStore.getState().readKits()
    await useStore.getState().reloadOptions()
  }
  const check = () =>
    run('check', async () => {
      const { files } = await api.checkKit(kit.id)
      const bad = files.filter((file) => file.state === 'broken').map((file) => file.name)
      const own = files.filter((file) => file.state === 'own').map((file) => file.name)
      setBroken(bad)
      setSaid(
        bad.length ? { text: t('Broken: {0}. Download again to repair.', bad.join(', ')), wrong: true }
          : own.length ? { text: t('In place of {0} there is a file of your own: it cannot be compared.', own.join(', ')) }
          : { text: t('All files are whole.') },
      )
    })
  const mend = () =>
    run('mend', async () => {
      await api.mendKit(kit.id)
      setBroken([])
      await api.installKit(kit.id)
      await useStore.getState().readDownloads()
      await again()
    })
  const remove = () =>
    run('remove', async () => {
      try {
        const answer = await api.removeKit(kit.id, going.map((file) => file.path), asking === 'forever')
        if (answer.ask) {
          setAsking('forever')
          return
        }
        const notice = [
          answer.binned ? t('Deleted: {0}. It is in the Recycle Bin.', kit.name) : t('{0} deleted, {1} freed.', kit.name, shortSize(answer.bytes ?? 0)),
          answer.left?.length ? t('Another program holds these, they stay: {0}.', answer.left.join(', ')) : '',
        ].filter(Boolean).join(' ')
        const back = () => void api.restoreModels(answer.undo!).then(async () => {
          useStore.setState({ notice: '', noticeUndo: null })
          await again()
        }).catch(fail)
        useStore.setState({ error: '', notice, noticeUndo: answer.undo ? { notice, run: back } : null })
      } catch (error) {
        setAsking('')
        await again()
        throw error
      }
      setAsking('')
      await again()
    })
  return (
    <div className="flex flex-col gap-2 border-t pt-3 text-xs">
      {asking ? (
        <div role="group" aria-label={t('Delete the files of {0}?', kit.name)} className="flex flex-col gap-2">
          <p className="font-medium">
            {asking === 'forever' ? t('Permanently delete these files ({0})?', shortSize(going.reduce((sum, file) => sum + file.size, 0))) : t('Move these files to the Recycle Bin ({0})?', shortSize(going.reduce((sum, file) => sum + file.size, 0)))}
          </p>
          <ul className="flex flex-col gap-0.5">{going.map((file) => <li key={file.path} className="break-all">{file.path}</li>)}</ul>
          {asking === 'forever' && <p>{t('{0|This file|These files} cannot go to the Recycle Bin. What is deleted now cannot be brought back.', going.length)}</p>}
          {going.some((file) => file.shared) && <p className="text-warning">{t('Some files are outside the NyxDiffusion folder. Deleting them also removes them from any other program that uses them.')}</p>}
          {staying.length > 0 && (
            <>
              <p className="text-muted-foreground">{t('Stays:')}</p>
              <ul className="flex flex-col gap-0.5 text-muted-foreground">
                {staying.map((file) => (
                  <li key={file.path} className="break-all">
                    {file.path} · {file.users?.length ? t('also used by: {0}', file.users.map((id) => KIT_WORDS[id]?.title ?? id).join(', ')) : file.theirs ? t('in a folder of another program') : t('a file of your own')}
                  </li>
                ))}
              </ul>
            </>
          )}
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => setAsking('')}>{t('Cancel')}</Button>
            <Button variant="destructive" size="sm" busy={busy === 'remove'} onClick={() => void remove()}>{asking === 'forever' ? t('Delete permanently') : t('Delete')}</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {broken.length > 0 ? (
            <Button variant="outline" size="sm" busy={busy === 'mend'} onClick={() => void mend()}><Download aria-hidden /> {t('Download again')}</Button>
          ) : (
            <Button variant="outline" size="sm" busy={busy === 'check'} title={t('Compares each file with the published one. Large files take a while.')} onClick={() => void check()}>
              <ShieldCheck aria-hidden /> {t('Check the files')}
            </Button>
          )}
          <Button variant="destructive" size="sm" className="ml-auto" disabled={!going.length || !!busy}
            title={going.length ? undefined : t('Nothing to delete: these files are your own, serve other tools or lie in a folder of another program.')}
            onClick={() => { setSaid(null); setAsking('bin') }}>
            <Trash2 aria-hidden /> {t('Delete…')}
          </Button>
        </div>
      )}
      {said && <p role={said.wrong ? 'alert' : 'status'} className={cn('break-words', said.wrong && 'text-destructive')}>{said.text}</p>}
    </div>
  )
}

/** A set Hugging Face gives only to an account that accepted its licence: where that is done, and the token. */
function Gated({ kit }: { kit: Kit }) {
  const token = useRef<HTMLButtonElement>(null)
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-snug text-muted-foreground">
      <p>
        {t('Its author gives the files to those who accepted the licence on the model’s page. Accept it there, then set your Hugging Face token here.')}{' '}
        <a href={kit.files[0].page.replace(/\/blob\/.*$/, '')} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">{t('The model’s page')}</a>
      </p>
      <span className="-ml-2"><KeyButton site="huggingface" trigger={token} /></span>
    </div>
  )
}

/** The installer of one set. `bare`: without its heading, inside a section that has one. `starter`:
 * offered to one who has no model yet: the one button, without the folders and the files by hand.
 * `row`: one of a list, its button at the right and never the main one. `under`: below another set,
 * which has the main button and the folder. `title` and `choice`: of a card that offers several models,
 * what the card is for and the list to choose from, which names the model in place of the line under it. */
export function KitInstall({ id, bare = false, starter = false, row = false, under = false, title, choice, className }: { id: KitId; bare?: boolean; starter?: boolean; row?: boolean; under?: boolean; title?: string; choice?: ReactNode; className?: string }) {
  const kit = useKit(id)
  const failed = useStore((state) => state.kitsError)
  const downloads = useStore((state) => state.downloads)
  const card = useStore((state) => state.cardMemory)
  const systemMemory = useStore((state) => state.systemMemory)
  const [problem, setProblem] = useState('')
  const [asking, setAsking] = useState(false)
  const [byHand, setByHand] = useState(false)
  // Another model chosen in the same card: what was said of the one before goes, the list keeps the focus.
  const [of, setOf] = useState(id)
  if (of !== id) {
    setOf(id)
    setProblem('')
    setAsking(false)
  }
  const picked = useStore((state) => state.kitsPicked)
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
  const install = async (from?: 'modelscope') => {
    setProblem('')
    setAsking(true)
    try {
      await api.installKit(id, from)
    } catch (error) {
      setProblem((error as Error).message)
    }
    await useStore.getState().readDownloads()
    setAsking(false)
  }
  const stop = async () => {
    // The server lets go of the files of this set alone: one that another set waits for goes on.
    await api.forgetKits([id]).catch((error: Error) => setProblem(error.message))
    await useStore.getState().readDownloads()
  }
  const wrong = problem || now.error
  const memory = kitMemory(kit, card)
  const ram = kitRam(kit, systemMemory)
  const needs = [memory, ram].some((one) => one.line) && [memory, ram].map((one, index) => one.line && <p key={index} className={one.short ? 'text-warning' : undefined}>{one.line}</p>)
  const gate = kit.gated && now.state !== 'ready' && <Gated kit={kit} />
  const licence =
    kit.licenseUrl || kit.license === 'other' ? (
      <a href={kit.licenseUrl || kit.files[0].page} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
        {kit.license === 'other' ? t('licence on its page') : t('licence {0}', kit.license)}
      </a>
    ) : t('licence {0}', kit.license)
  const openFolder = () => void api.openKitFolder(id).catch((error: Error) => setProblem(error.message))
  const bar = (
    <div role="progressbar" aria-label={words.title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(share * 100)} className={cn('h-1.5 overflow-hidden rounded bg-muted', row && 'min-w-0 flex-1')}>
      <div className="nx-fill h-full bg-progress" style={{ transform: `scaleX(${share})` }} />
    </div>
  )
  // Beside `Try again` when the Hub was not reached, or it is ModelScope that failed; else among the files by hand.
  const beside = (now.unreached || now.mirrored) && !problem
  const second = (shown: boolean) => kit.mirror && !busy && now.state !== 'ready' && shown === beside
    ? <FromModelScope kit={kit} failed={shown && now.unreached} busy={asking} onPress={() => void install('modelscope')} /> : null
  const come = now.state === 'waiting' ? t('Waiting for other downloads') : t('{0} of {1}', shortSize(now.done), shortSize(kit.size))
  if (row) {
    const handName = now.state === 'ready' ? t('Files and folder') : t('Install by hand')
    return (
      <section aria-label={words.title} data-kit={id} className={cn('flex flex-col gap-2 text-xs leading-snug text-muted-foreground', className)}>
        <h4 className="text-sm font-medium text-foreground">{words.title}</h4>
        <p>{words.about}</p>
        {needs}
        <KitFacts kit={kit} />
        {gate}
        <span className="flex-1" aria-hidden />
        <div className="flex flex-col gap-0.5">
          <p className="tabular-nums text-foreground">{kit.name} · {kitSizes(kit)}</p>
          <div className="flex flex-wrap items-center justify-between gap-x-3">
            <span>{licence}</span>
            <button type="button" aria-expanded={byHand} onClick={() => setByHand(!byHand)} className={cn('-mr-1 flex min-h-6 items-center gap-1 rounded px-1 hover:text-foreground', FOCUS)}>
              <ChevronRight className={cn('size-3.5 transition-transform duration-instant', byHand && 'rotate-90')} aria-hidden />
              {handName}
            </button>
          </div>
        </div>
        {/* The progress takes the place of the button, so that nothing moves when a download starts. */}
        <div className="flex h-8 shrink-0 items-center gap-3">
          {now.state === 'ready' ? (
            <span className="flex items-center gap-1.5 font-medium text-foreground"><Check className="size-3.5 text-chosen" aria-hidden /> {t('Installed')}</span>
          ) : busy ? (
            <>
              <div className="flex min-w-0 flex-1 flex-col gap-1.5 tabular-nums"><div className="flex">{bar}</div><span className="truncate">{come}</span></div>
              <Button variant="ghost" size="sm" onClick={() => void stop()}>{t('Cancel')}</Button>
            </>
          ) : (
            <Button variant="outline" size="sm" busy={asking} onClick={() => void install()}>
              <Download aria-hidden /> {wrong ? t('Try again') : t('Download · {0}', kitMissing(kit))}
            </Button>
          )}
        </div>
        {wrong && !busy && <p role="alert" className="text-destructive">{wrong}</p>}
        {second(true)}
        {byHand && (
          <KitFiles kit={kit}>
            <Button variant="outline" size="sm" onClick={openFolder}><FolderOpen aria-hidden /> {t('Open folder')}</Button>
          </KitFiles>
        )}
        {byHand && second(false)}
        {byHand && !busy && kit.files.some((file) => file.here) && (
          <KitCare kit={kit} />
        )}
      </section>
    )
  }
  return (
    <section aria-label={words.title} data-kit={id} className={cn('flex flex-col gap-2.5', className)}>
      {!bare && (
        <div className="flex flex-col gap-1">
          {starter && now.state !== 'ready' && !busy ? (
            <label className="flex cursor-pointer items-center gap-2">
              <Checkbox checked={picked.includes(id)} onCheckedChange={(on) => useStore.getState().pickKits(on === true ? [...picked, id] : picked.filter((one) => one !== id))} />
              <h3 className="text-sm font-semibold">{title ?? words.title}</h3>
            </label>
          ) : <h3 className="text-sm font-semibold">{title ?? words.title}</h3>}
          <p className="text-xs leading-relaxed text-muted-foreground">{words.about}</p>
        </div>
      )}
      {choice}
      <p className="text-xs text-muted-foreground">
        {!choice && <><span className="text-foreground">{kit.name}</span> · </>}{t('{0} {0|file|files}', kit.files.length)} · <span className="tabular-nums">{kitSizes(kit)}</span> · {licence}
      </p>
      {needs && <div className="text-xs text-muted-foreground">{needs}</div>}
      <KitFacts kit={kit} />
      {gate}
      {/* Of cards in a row the buttons stand on one line. */}
      {starter && <span className="flex-1" aria-hidden />}
      {now.state === 'ready' ? (
        <p className="flex items-center gap-1.5 text-xs font-medium"><Check className="size-3.5" aria-hidden /> {t('Installed')}</p>
      ) : busy ? (
        <div className="flex flex-col gap-1.5">
          {bar}
          <div className="flex items-center justify-between gap-2 text-xs tabular-nums text-muted-foreground">
            <span>{come}</span>
            <Button variant="ghost" size="sm" onClick={() => void stop()}>{t('Cancel')}</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {/* While several are ticked the one button of them all is the main one. */}
          <Button variant={under || (starter && picked.length) ? 'outline' : undefined} className="h-auto min-h-8 max-w-full whitespace-normal py-1 text-left" disabled={asking} onClick={() => void install()}>
            <Download aria-hidden /> {wrong ? t('Try again') : t('Download and install · {0}', kitMissing(kit))}
          </Button>
          {!starter && !under && (
            <Button variant="outline" onClick={openFolder}>
              <FolderOpen aria-hidden /> {t('Open folder')}
            </Button>
          )}
        </div>
      )}
      {wrong && !busy && <p role="alert" className="text-xs text-destructive">{wrong}</p>}
      {second(true)}
      {now.state !== 'ready' && !starter && <ByHand kit={kit}>{second(false)}</ByHand>}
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
