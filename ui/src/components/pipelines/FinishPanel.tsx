import { useEffect, useMemo, useState } from 'react'
import { Check, CircleAlert, FolderOpen, Loader2, RotateCcw, Workflow, X } from 'lucide-react'

import { api, type PipelineRun, type RunItem, type RunPlan } from '@/api'
import { PipelineRow } from '@/components/pipelines/Saved'
import { Steps } from '@/components/pipelines/Steps'
import { Button, FOCUS, ICON_GHOST, QUIET_LINK, SMALL_OUTLINE } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { ownSeed } from '@/lib/captions'
import { escapeTaken } from '@/lib/closing'
import { storedLanguage, t } from '@/lib/i18n'
import { acceptTrial, atWork, closeFinishPanel, counts as countsOf, doing, itemOf, openFinishPanel, pickedOf, runDo, runOf, sameCore, sameFile, sameSteps, startRun, stepsNow, summary, usePipelines, usePlan, viewTrial } from '@/lib/pipelines'
import { noFolders, openFolder } from '@/lib/saving'
import { percent } from '@/lib/stage'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Picture, Sheet } from '@/types'

const megabytes = (bytes: number) => (bytes / 1048576).toLocaleString(storedLanguage(), { maximumFractionDigits: bytes < 10485760 ? 1 : 0 })
const seedOf = (picture: Picture | undefined) => String((picture && ownSeed(picture.params)) ?? '')
/** When the batch was made, as its line in Results says it. */
const timeOf = (sheet: Sheet | undefined) => (sheet ? new Date(sheet.created * 1000).toLocaleTimeString(storedLanguage(), { hour: '2-digit', minute: '2-digit' }) : '')

/** The button of a batch: opens the steps for its picked pictures, or how its run stands. */
export function FinishButton({ sheet }: { sheet: Sheet }) {
  const run = usePipelines((state) => runOf(state.told, sheet.id))
  const open = usePipelines((state) => state.panel?.sheet === sheet.id)
  const { rest, failed } = pickedOf(sheet, run)
  const fresh = rest.length - failed.length
  const offer = !run || (run.state === 'ended' && fresh > 0)
  const n = run && countsOf(run)
  const words = offer ? (rest.length ? t('Finish {0}…', rest.length) : t('Finish…')) : run.state === 'look' ? t('Look at the trial') : t('{0} of {1} ready', n!.ready, n!.total)
  const warns = !offer && (run.state === 'cut' || run.state === 'stopped' || n!.failed > 0)
  return (
    <button
      type="button"
      data-finish={sheet.id}
      aria-expanded={open}
      title={offer ? t('Hires fix, an Adjust preset and export for the picked pictures of this batch. First the settings, nothing starts yet.') : t('Open: what is ready and what waits')}
      onClick={() => (open ? closeFinishPanel() : openFinishPanel(sheet.id, offer))}
      className={cn(SMALL_OUTLINE, open && 'bg-accent', warns && 'text-warning')}
    >
      {atWork(run) ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : warns ? <CircleAlert className="size-3.5" aria-hidden /> : <Workflow className="size-3.5" aria-hidden />}
      <span className="tabular-nums">{words}</span>
    </button>
  )
}

/** Which pictures, and why they are fewer than the picked ones. */
function Chosen({ sheet, run, all, trial, choose }: { sheet: Sheet; run: PipelineRun | undefined; /** Those the steps are for. */ all: Picture[]; /** The one a trial is made on. */ trial: string; choose?: (id: string) => void }) {
  const others = useStore((state) => state.tray.filter((picture) => picture.sheet !== sheet.id).length)
  const { picked, ready: made, working, rest } = pickedOf(sheet, run)
  const ready = made.filter((picture) => !all.includes(picture))
  const apart = picked.length - made.length - working.length - rest.length
  return (
    <div className="flex flex-col gap-1.5" data-chosen>
      <p className="text-xs text-muted-foreground">
        <span className="tabular-nums text-foreground">{timeOf(sheet)}</span> · {t('{0} picked {0|picture|pictures} of this batch', picked.length)}
      </p>
      {all.length > 0 && (
        <div className="flex flex-wrap items-end gap-1.5">
          {all.map((picture) => {
            const chosen = all.length > 1 && picture.id === trial
            return (
              <button
                key={picture.id}
                type="button"
                disabled={!choose || all.length < 2}
                aria-pressed={chosen}
                aria-label={t('Seed {0}', seedOf(picture))}
                title={choose && all.length > 1 ? t('Seed {0}. Press to take it for the trial.', seedOf(picture)) : t('Seed {0}', seedOf(picture))}
                onClick={() => choose?.(picture.id)}
                className={cn('relative h-[58px] w-10 overflow-hidden rounded-md', FOCUS, chosen && 'ring-2 ring-chosen')}
              >
                <img src={api.imageUrl(picture.id, 'thumb')} alt="" className="h-full w-full object-cover" />
                {chosen && <span className="absolute inset-x-0 bottom-0 bg-overlay/80 text-center text-2xs leading-[15px] text-on-overlay">{t('trial')}</span>}
              </button>
            )
          })}
        </div>
      )}
      {(ready.length > 0 || working.length > 0 || apart > 0) && (
        <p data-fewer className="text-xs leading-snug">
          {[
            ready.length > 0 && t('{0} {0|is|are} finished already and {0|is|are} not taken again.', ready.length),
            working.length > 0 && t('{0} {0|is|are} being finished.', working.length),
            apart > 0 && t('{0} cannot be taken: not complete yet, or a comic page.', apart),
          ]
            .filter(Boolean)
            .join(' ')}
        </p>
      )}
      {others > 0 && <p className="text-xs leading-snug text-muted-foreground">{t('{0} {0|picture|pictures} of other batches in the tray {0|stays|stay} as {0|it is|they are}.', others)}</p>}
    </div>
  )
}

/** What the start would make: passes, files, room on the disk. Worked out by the server. */
function Plan({ plan, hires, details, out, trial }: { plan: RunPlan | null; hires: boolean; details: boolean; out: boolean; /** What becomes of a trial that was made. */ trial: string }) {
  const [names, setNames] = useState(false)
  const pace = usePipelines((state) => state.told?.pace)
  if (!plan) return null
  if (!plan.pictures && trial) return <p data-plan className="text-xs leading-snug text-muted-foreground">{trial}</p>
  if (!plan.pictures) return <p className="text-xs leading-snug text-muted-foreground">{t('Pick pictures in the batch: a press on a picture. Picking starts nothing.')}</p>
  const files = plan.files
  return (
    <div data-plan className="flex flex-col gap-1 text-xs leading-snug">
      <h3 className="font-semibold">{t('What will be done')}</h3>
      <p>
        {hires ? (
          <>
            <b className="font-semibold tabular-nums">{t('{0} {0|pass|passes} of Hires fix', plan.pictures)}</b>
            {details && t(', details where a face or a hand is found')}
          </>
        ) : (
          t('No model pass: it takes seconds.')
        )}
      </p>
      {out ? (
        <>
          <p className="tabular-nums">
            <b className="font-semibold">{t('{0} {0|file|files}', files.length)}</b> · {plan.width} × {plan.height} · {t('about {0} MB', megabytes(plan.bytes))}
            {plan.free !== null && <> · {t('{0} GB free', (plan.free / 1073741824).toLocaleString(storedLanguage(), { maximumFractionDigits: 1 }))}</>}
          </p>
          <p className="[overflow-wrap:anywhere]">
            {(names ? files : files.slice(0, 2)).join(', ')}
            {!names && files.length > 2 && (
              <>
                {' '}
                <button type="button" className={cn(QUIET_LINK, 'rounded')} onClick={() => setNames(true)}>{t('and {0} more', files.length - 2)}</button>
              </>
            )}
            <span className="text-muted-foreground"> → {plan.folder}</span>
          </p>
        </>
      ) : (
        <p>{t('No files: new versions stay in the library.')}</p>
      )}
      {hires && <p className="text-muted-foreground">{pace ? t('About {0} s for each, by the last one.', Math.round(pace)) : t('The time is known after the first one.')}</p>}
      {trial && <p className="text-muted-foreground">{trial}</p>}
    </div>
  )
}

function Setup({ sheet, run }: { sheet: Sheet; run: PipelineRun | undefined }) {
  const steps = usePipelines((state) => state.steps) ?? stepsNow()
  const saved = usePipelines((state) => state.saved.length > 0)
  const name = usePipelines((state) => state.saved.find((one) => one.id === state.chosen && sameSteps(one.steps, steps))?.name ?? '')
  const [starting, setStarting] = useState(false)
  const [trialOn, setTrialOn] = useState('')
  const { rest } = pickedOf(sheet, run)
  // A trial that waits for its word counts as long as Hires fix and the preset are the same: the server says how the steps come out.
  const tried = run?.state === 'look' ? sheet.pictures.find((picture) => picture.id === run.trial) : undefined
  const was = tried && run!.sets[itemOf(run, tried.id)?.set ?? 0]
  const [same, setSame] = useState(true)
  const all = tried ? [tried, ...rest] : rest
  const trial = all.find((picture) => picture.id === trialOn)?.id ?? all[0]?.id ?? ''
  const counts = !!was && same
  const ids = (counts ? rest : all).map((picture) => picture.id)
  const { plan, fresh, again } = usePlan({ sheet: sheet.id, ids, steps })
  const now = plan?.steps
  useEffect(() => {
    if (was && now) setSame(sameCore(was, now))
  }, [was, now])
  const why = plan?.stop && !(counts && plan.stop === 'none') ? plan.why : null
  const said = !was ? '' : !counts ? t('The trial had other settings: it is made again, its version stays.') : now && now.export.on && !sameFile(was, now) ? t('The trial counts: only its file is written anew.') : t('The trial counts: it is not made again.')
  const go = async (asTrial: boolean) => {
    if (!plan || !fresh || why || starting) return
    setStarting(true)
    const begun = async () => {
      if (counts) return acceptTrial(run!, ids, steps)
      // The whole batch without a trial: the one that waited is given up, its version stays.
      if (tried && !asTrial && !(await runDo('cancel', run!.id))) return false
      return !!(await startRun({ sheet: sheet.id, ids: asTrial ? [trial] : ids, steps, name, trial: asTrial }))
    }
    const done = await begun()
    setStarting(false)
    if (done) usePipelines.setState({ panel: { sheet: sheet.id, setup: false } })
  }
  return (
    <>
      <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-3 pt-1">
        <Chosen sheet={sheet} run={run} all={all} trial={trial} choose={tried ? undefined : setTrialOn} />
        {saved && <PipelineRow />}
        <Steps plan={plan} onCheck={again} />
        <Plan plan={plan} hires={steps.hires.on} details={steps.hires.how.detail} out={steps.export.on} trial={said} />
        {!saved && <PipelineRow />}
      </div>
      <div className="flex shrink-0 flex-col gap-1.5 border-t px-4 py-3">
        {why && <p id="pipeline-why" data-why className="text-xs leading-snug text-warning">{why}</p>}
        <div className="flex gap-2">
          {all.length > 1 && !counts && (
            <Button data-trial variant="outline" className="h-9" aria-disabled={!!why || !fresh || undefined} title={t('All the steps on one picture. Look at it, then the rest is done; this one is not made again.')} onClick={() => void go(true)}>
              {t('Try on one')}
            </Button>
          )}
          <Button data-go className="h-9 min-w-0 flex-1" busy={starting} aria-disabled={!!why || !fresh || undefined} aria-describedby={why ? 'pipeline-why' : undefined} onClick={() => void go(false)}>
            <span className="truncate">{counts ? (rest.length ? t('Finish the other {0}', rest.length) : t('Keep it')) : all.length ? t('Finish {0}', all.length) : t('Finish')}</span>
          </Button>
        </div>
      </div>
    </>
  )
}

/** A picture of a run: what it became, what is done with it now, or why it was not made. */
function RunRow({ picture, item, trial }: { picture: Picture | undefined; item: RunItem; trial: boolean }) {
  const now = doing(item)
  const file = item.file
  return (
    <li data-row={item.id} data-state={item.state} className="flex items-start gap-2.5 py-1.5">
      <img src={api.imageUrl(item.version || item.id, 'thumb')} alt="" className={cn('h-[50px] w-9 shrink-0 rounded-md object-cover', item.state === 'waits' && 'opacity-60')} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 pt-0.5">
        <span className="flex min-w-0 items-center gap-1.5 text-sm">
          {item.state === 'ready' && <Check className="size-3.5 shrink-0 text-success" aria-hidden />}
          {item.state === 'failed' && <CircleAlert className="size-3.5 shrink-0 text-destructive" aria-hidden />}
          <span className="min-w-0 truncate" title={file ? `${file.folder}\n${file.name}` : undefined}>{item.state === 'ready' ? (file?.name ?? t('New version in the library')) : t('Seed {0}', seedOf(picture))}</span>
          {trial && <span className="shrink-0 text-xs text-muted-foreground">{t('trial')}</span>}
        </span>
        {item.state === 'runs' && (
          <>
            <span className="text-xs tabular-nums text-muted-foreground">{[now.doing, percent(now.share)].filter(Boolean).join(' · ')}</span>
            <Progress label={now.doing} share={now.share} className="mt-0.5" />
          </>
        )}
        {item.state === 'waits' && <span className="text-xs tabular-nums text-muted-foreground">{item.hold > 0 ? t('Starts in {0} s', Math.ceil(item.hold)) : t('Waits')}</span>}
        {item.state === 'skipped' && <span className="text-xs text-muted-foreground">{t('Stays a draft')}</span>}
        {item.state === 'ready' && <span className="truncate text-xs tabular-nums text-muted-foreground">{[file && `${file.width} × ${file.height}`, file && t('{0} MB', megabytes(file.size)), item.took >= 1 && t('{0} s', Math.round(item.took))].filter(Boolean).join(' · ')}</span>}
        {item.state === 'failed' && <span className="text-xs leading-snug text-destructive [overflow-wrap:anywhere]">{item.why || t('It could not be made.')}</span>}
      </span>
    </li>
  )
}

/** Why a run stands still, in a sentence; '' while it goes or is whole. */
function standsSaid(run: PipelineRun, engine: boolean): string {
  const n = countsOf(run)
  if (run.state === 'cut') return t('NyxDiffusion was closed in the middle of this. What was ready is kept, nothing goes on by itself.')
  if (run.state === 'stopped' && run.why === 'disk') return t('The disk is nearly full. Free some space, then go on.')
  if (run.state === 'stopped' && run.why === 'cancelled') return t('The picture was stopped half-way. It is waiting again.')
  if (run.state === 'stopped' && run.why === 'ledger') return t('What is done could not be written down, so nothing more is started.')
  if (run.state === 'stopped') return t('Stopped after the present one. {0} {0|picture waits|pictures wait}.', n.waits)
  if (atWork(run) && run.stop) return t('It stops after this one.')
  if (atWork(run) && !engine && run.items.some((item) => item.stage === 'hires' || (item.state === 'waits' && run.sets[item.set]?.hires.on))) return t('Waiting for the engine.')
  if (run.state === 'ended' && n.failed + n.skipped > 0)
    return [n.failed > 0 && t('{0} {0|picture was|pictures were} not made.', n.failed), n.skipped > 0 && t('{0} {0|was|were} left as {0|a draft|drafts}.', n.skipped), n.ready > 0 && t('The others are whole.')].filter(Boolean).join(' ')
  return ''
}

function RunView({ sheet, run }: { sheet: Sheet | undefined; run: PipelineRun }) {
  const engine = usePipelines((state) => state.told?.engine ?? true)
  const [busy, setBusy] = useState('')
  const { rest } = pickedOf(sheet, run)
  const n = countsOf(run)
  const live = run.items.find((item) => item.state === 'runs')
  // Full only when all is ready: one that failed leaves its share empty.
  const share = (n.ready + (live ? (doing(live).share ?? 0) : 0)) / Math.max(1, n.total)
  const said = standsSaid(run, engine)
  const set = run.sets[run.items[run.items.length - 1]?.set ?? 0]
  const folder = run.items.find((item) => item.file)?.file?.folder
  const act = async (what: Parameters<typeof runDo>[0]) => {
    setBusy(what)
    await runDo(what, run.id)
    setBusy('')
  }
  const accept = async () => {
    setBusy('accept')
    await acceptTrial(run, rest.map((picture) => picture.id), set)
    setBusy('')
  }
  const waits = run.state === 'cut' || run.state === 'stopped'
  return (
    <>
      <div data-run={run.state} className="scroll-thin flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 pb-3 pt-1">
        <div className="flex flex-col gap-1.5">
          <p role="status" className="text-md font-semibold tabular-nums">{run.state === 'trial' ? t('Trial on one picture') : run.state === 'look' ? t('The trial is ready') : t('{0} of {1} ready', n.ready, n.total)}</p>
          {run.state !== 'look' && <Progress label={t('Done')} share={share} />}
          <p className="text-xs leading-snug text-muted-foreground [overflow-wrap:anywhere]">{[timeOf(sheet), run.name, set && summary(set)].filter(Boolean).join(' · ')}</p>
          {said && <p data-stands className="text-sm leading-snug">{said}</p>}
        </div>
        {run.state === 'look' && (
          <button type="button" data-look onClick={() => viewTrial(run)} title={t('Open both large')} className={cn('grid shrink-0 grid-cols-2 gap-1.5 rounded-md', FOCUS)}>
            {[run.trial, itemOf(run, run.trial)?.version || run.trial].map((id, at) => (
              <span key={at} className="relative block overflow-hidden rounded-md">
                <img src={api.imageUrl(id, 'full')} alt="" className="w-full object-cover" />
                <span className="absolute left-1.5 top-1.5 rounded bg-overlay/70 px-1.5 py-1 text-2xs font-medium leading-none text-on-overlay">{at ? t('Trial') : t('Draft')}</span>
              </span>
            ))}
          </button>
        )}
        <ul className="flex flex-col">
          {run.items.map((item) => (
            <RunRow key={item.id} item={item} picture={sheet?.pictures.find((one) => one.id === item.id)} trial={item.id === run.trial} />
          ))}
        </ul>
        {run.state === 'ended' && (
          <div className="flex flex-wrap gap-1.5">
            {folder && (
              <Button variant="outline" size="sm" disabled={!!noFolders()} title={noFolders() || folder} onClick={() => openFolder(folder)}>
                <FolderOpen aria-hidden className="!size-3.5" />
                {t('Open the folder')}
              </Button>
            )}
            {sheet && n.ready > 0 && <Button variant="outline" size="sm" data-again onClick={() => usePipelines.setState({ window: { kind: 'again', sheet: sheet.id } })}>{t('Again on these files…')}</Button>}
            {sheet && rest.length > 0 && <Button variant="outline" size="sm" data-more onClick={() => openFinishPanel(sheet.id, true)}>{t('Finish {0}…', rest.length)}</Button>}
          </div>
        )}
      </div>
      <div className="flex shrink-0 gap-2 border-t px-4 py-3 empty:hidden">
        {waits && <Button data-leave variant="outline" className="h-9" busy={busy === 'leave'} title={t('What is ready stays. The rest remain picked drafts.')} onClick={() => void act('leave')}>{t('Leave it so')}</Button>}
        {waits && <Button data-goon className="h-9 min-w-0 flex-1" busy={busy === 'go'} onClick={() => void act('go')}><span className="truncate">{t('Go on: {0} left', n.waits)}</span></Button>}
        {run.state === 'look' && sheet && <Button variant="outline" data-change className="h-9" onClick={() => openFinishPanel(sheet.id, true)}>{t('Change…')}</Button>}
        {run.state === 'look' && set && (
          <Button data-accept className="h-9 min-w-0 flex-1" busy={busy === 'accept'} onClick={() => void accept()}>
            <span className="truncate">{rest.length ? t('Keep it, finish the other {0}', rest.length) : t('Keep it')}</span>
          </Button>
        )}
        {run.state === 'trial' && <Button data-cancel variant="outline" className="h-9 w-full" busy={busy === 'cancel'} onClick={() => void act('cancel').then(() => sheet && openFinishPanel(sheet.id, true))}>{t('Cancel')}</Button>}
        {run.state === 'run' && <Button data-stop variant="outline" className="h-9 w-full" disabled={run.stop || n.waits === 0} title={n.waits ? undefined : t('This is the last one.')} onClick={() => void act('stop')}>{t('Stop after this one')}</Button>}
        {run.state === 'ended' && n.failed > 0 && (
          <Button data-retry className="h-9 w-full" busy={busy === 'retry'} onClick={() => void act('retry')}>
            <RotateCcw aria-hidden />
            {t('Try the failed again: {0}', n.failed)}
          </Button>
        )}
      </div>
    </>
  )
}

/** In the place of the prompt, as the generation settings open there: the steps, or how their run stands. */
export function FinishPanel() {
  const panel = usePipelines((state) => state.panel)
  const run = usePipelines((state) => (state.panel ? runOf(state.told, state.panel.sheet) : undefined))
  const sheets = useStore((state) => state.sheets)
  const sheet = useMemo(() => sheets.find((one) => one.id === panel?.sheet), [sheets, panel?.sheet])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || escapeTaken(event) || useStore.getState().viewing || document.querySelector('[role="listbox"], [role="dialog"], [role="menu"]')) return
      event.preventDefault()
      closeFinishPanel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  if (!panel) return null
  const setup = !run || (panel.setup && (run.state === 'ended' || run.state === 'look'))
  return (
    <section aria-label={t('Finish the picked')} data-finish-panel className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-4 pb-1 pt-2.5">
        <h2 className="min-w-0 truncate text-base font-semibold">{t('Finish the picked')}</h2>
        <button type="button" aria-label={t('Close')} title={t('Close (Esc)')} onClick={closeFinishPanel} className={cn(ICON_GHOST, 'ml-auto shrink-0', FOCUS)}>
          <X aria-hidden />
        </button>
      </div>
      {setup ? sheet ? <Setup sheet={sheet} run={run} /> : <p className="px-4 text-sm text-muted-foreground">{t('This batch is not in Results any more.')}</p> : <RunView sheet={sheet} run={run} />}
    </section>
  )
}

/** Over the results after a restart: a run was cut, and it goes on by a press alone. */
export function CutRuns() {
  const told = usePipelines((state) => state.told)
  const [later, setLater] = useState<string[]>([])
  const run = told?.runs.find((one) => one.state === 'cut' && !later.includes(one.id))
  const open = usePipelines((state) => !!run && state.panel?.sheet === run.sheet)
  if (!run || open) return null
  const n = countsOf(run)
  return (
    <div role="status" data-cut className="mx-4 mt-2 flex shrink-0 flex-wrap items-center gap-2 rounded-panel border bg-card px-3 py-2 text-sm">
      <span className="min-w-0 flex-1">{t('NyxDiffusion was closed in the middle: {0} of {1} ready, {2} {2|waits|wait}.', n.ready, n.total, n.waits)}</span>
      <Button variant="outline" size="sm" onClick={() => openFinishPanel(run.sheet, false)}>{t('Show')}</Button>
      <Button size="sm" variant="ghost" onClick={() => setLater([...later, run.id])}>{t('Later')}</Button>
    </div>
  )
}
