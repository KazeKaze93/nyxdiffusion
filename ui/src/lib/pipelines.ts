import { useEffect, useState } from 'react'
import { create } from 'zustand'

import { api, type PipelineRun, type PipelinesTold, type PipelineSteps, type RunAsk, type RunItem, type RunPlan, type RunsTold, type SavedPipeline } from '@/api'
import { t } from '@/lib/i18n'
import { standing } from '@/lib/stage'
import { unfinished, useStore } from '@/store'
import type { FinishHow, Picture, Sheet } from '@/types'

/* Pipelines: the picked drafts of a batch put through Hires fix, a preset of Adjust and export.
 * The server does it and keeps it (runs.rs); here is what the page shows of it and what is being set up. */

export const FORMATS = { png: 'PNG', jpeg: 'JPEG', webp: 'WebP' }

/** A window over the page: the finished ones made again, or edits copied from one picture. */
export type PipelineWindow = { kind: 'again'; sheet: string } | { kind: 'copy'; id: string }

interface PipelineState {
  told: RunsTold | null
  saved: SavedPipeline[]
  last: PipelinesTold['last']
  /** Of which batch the steps stand in the place of the prompt; `setup`: to be set, else how the run stands. */
  panel: { sheet: string; setup: boolean } | null
  /** The steps being set; null until they are first opened. */
  steps: PipelineSteps | null
  /** The saved pipeline they were taken from. */
  chosen: string
  window: PipelineWindow | null
}

export const usePipelines = create<PipelineState>(() => ({ told: null, saved: [], last: null, panel: null, steps: null, chosen: '', window: null }))

const fail = (error: unknown) => useStore.setState({ error: error instanceof Error ? error.message : String(error), notice: '' })

// ---------------------------------------------------------------- the steps

const KEY = 'nyxdiffusion.pipelineSteps'
const USUAL: FinishHow = { scale: 1.5, denoise: 0.35, upscaler: '', detail: true, steps: {} }

/** Steps read from somewhere, whole: what is not said is as it usually is. */
function whole(given: Partial<PipelineSteps> | null | undefined): PipelineSteps {
  let kept: Partial<PipelineSteps['export']['settings']> = {}
  try {
    // The first time as Export was last set.
    kept = JSON.parse(window.localStorage.getItem('nyxdiffusion.export') ?? '{}') ?? {}
  } catch {
    // A broken setting is forgotten.
  }
  const settings = { format: kept.format ?? 'jpeg', quality: kept.quality ?? 92, lossless: kept.lossless ?? false, long_side: kept.long_side ?? null, words: kept.words ?? false, names: kept.names || '{seed}' }
  // All of it is as the panel shows it, whatever the engine's own settings become (`own`).
  const how: FinishHow = { ...USUAL, ...useStore.getState().finish, ...given?.hires?.how }
  delete how.own
  return {
    hires: { on: given?.hires?.on ?? true, how },
    adjust: { on: given?.adjust?.on ?? false, look: given?.adjust?.look ?? '' },
    export: { on: given?.export?.on ?? true, settings: { ...settings, ...given?.export?.settings }, folder: given?.export?.folder ?? '' },
  }
}

const storedSteps = (): Partial<PipelineSteps> | null => {
  try {
    const kept = JSON.parse(window.localStorage.getItem(KEY) ?? 'null')
    return kept && typeof kept === 'object' ? kept : null
  } catch {
    return null
  }
}

/** The steps as they stand in the panel; the first time as they were left, else as the last run had them. */
export const stepsNow = () => usePipelines.getState().steps ?? whole(storedSteps() ?? usePipelines.getState().last?.steps)

export function setSteps(steps: PipelineSteps, chosen?: string) {
  usePipelines.setState({ steps, ...(chosen !== undefined && { chosen }) })
  try {
    window.localStorage.setItem(KEY, JSON.stringify(steps))
  } catch {
    // For this page only.
  }
}
export const wholeSteps = whole

export function setHires(changes: Partial<FinishHow>) {
  const steps = stepsNow()
  setSteps({ ...steps, hires: { ...steps.hires, how: { ...steps.hires.how, ...changes } } })
}

/** `Hires fix ×1.5 → Evening → JPEG 1600 px` */
export const summary = ({ hires, adjust, export: out }: PipelineSteps) =>
  [hires.on && `${t('Hires fix')} ×${hires.how.scale}`, adjust.on && adjust.look, out.on && `${FORMATS[out.settings.format]}${out.settings.long_side ? ` ${out.settings.long_side} px` : ''}`].filter(Boolean).join(' → ')

/** A value written the same way whatever the order of its keys. */
const plain = (value: unknown): string =>
  JSON.stringify(value, (_key, one: unknown) => (one && typeof one === 'object' && !Array.isArray(one) ? Object.fromEntries(Object.entries(one).sort(([a], [b]) => (a < b ? -1 : 1))) : one))

/** What makes the picture, apart from its export: a trial counts as long as this is the same. */
const core = ({ hires, adjust }: PipelineSteps) => plain([hires.on && hires.how, adjust.on && [adjust.look, adjust.stack ?? null]])
const file = ({ export: out }: PipelineSteps) => plain(out.on && [out.settings, out.folder])
/** Both as the server cleaned them: of a run, or of a plan. */
export const sameCore = (a: PipelineSteps, b: PipelineSteps) => core(a) === core(b)
export const sameFile = (a: PipelineSteps, b: PipelineSteps) => file(a) === file(b)
/** Both as the page has them, whatever was left unsaid. */
export const sameSteps = (a: PipelineSteps, b: PipelineSteps) => sameCore(whole(a), whole(b)) && sameFile(whole(a), whole(b))

// ---------------------------------------------------------------- which pictures

export const runOf = (told: RunsTold | null, sheet: string) => told?.runs.find((run) => run.sheet === sheet)
export const atWork = (run: PipelineRun | undefined) => !!run && (run.state === 'run' || run.state === 'trial')
export const itemOf = (run: PipelineRun | undefined, id: string) => run?.items.find((item) => item.id === id)

/** What a run may take: a whole draft, no page of a comic. */
const takable = (picture: Picture) => picture.kind === 'draft' && !picture.early && !picture.params.page

/** The picked pictures of a batch by what is still to be done with them. */
export function pickedOf(sheet: Sheet | undefined, run: PipelineRun | undefined) {
  const picked = (sheet?.pictures ?? []).filter((picture) => picture.picked)
  const busy = (picture: Picture) => ['waits', 'runs'].includes(itemOf(run, picture.id)?.state ?? '')
  const made = (picture: Picture) => itemOf(run, picture.id)?.state === 'ready' || !unfinished(picture)
  const working = picked.filter(busy)
  const ready = picked.filter((picture) => !busy(picture) && made(picture))
  const rest = picked.filter((picture) => !busy(picture) && !made(picture) && takable(picture))
  return { picked, working, ready, rest, failed: rest.filter((picture) => itemOf(run, picture.id)?.state === 'failed') }
}

export function counts(run: PipelineRun) {
  const of = (state: RunItem['state']) => run.items.filter((item) => item.state === state).length
  return { total: run.items.length, ready: of('ready'), waits: of('waits'), runs: of('runs'), failed: of('failed'), skipped: of('skipped') }
}

const STAGES = { '': '', hires: t('Hires fix'), adjust: t('Adjust'), export: t('Export') }

/** What is done with a picture now, and how far, 0 to 1; null while it cannot be counted. */
export function doing(item: RunItem): { doing: string; share: number | null } {
  if (item.stage !== 'hires') return { doing: STAGES[item.stage], share: null }
  if (item.queued) return { doing: t('Waits for another job'), share: null }
  const now = standing({ progress: item.progress ?? 0, stage: item.doing, share: item.share })
  return { doing: now.doing || STAGES.hires, share: now.share }
}

// ---------------------------------------------------------------- how the runs stand

let timer: number | null = null
const marks = (told: RunsTold | null) => JSON.stringify(told?.runs.map((run) => [run.id, run.items.map((item) => [item.id, item.version, item.state === 'ready'])]) ?? [])

/** Takes in what the server said, and asks again in a moment while something goes on. */
export function takeRuns(told: RunsTold) {
  const was = usePipelines.getState().told
  usePipelines.setState({ told })
  // A new version: the sheets and the tray show it.
  if (was && marks(was) !== marks(told)) void useStore.getState().readAgain().catch(() => undefined)
  const jobs = useStore.getState().jobs
  if (told.runs.some((run) => run.items.some((item) => item.job && !jobs.some((job) => job.id === item.job)))) useStore.getState().watchJobs()
  if (timer !== null) window.clearTimeout(timer)
  timer = told.runs.some(atWork) ? window.setTimeout(readRuns, 800) : null
}

/** Asks how the runs stand. The page says nothing when it cannot: the next answer will. */
export function readRuns() {
  timer = null
  api
    .runs()
    .then(takeRuns)
    .catch(() => {
      if (timer === null) timer = window.setTimeout(readRuns, 5000)
    })
}

export const takeSaved = ({ pipelines, last }: PipelinesTold) => usePipelines.setState({ saved: pipelines, last })

/** What is kept, read as the page opens: a run a restart cut is said at once. */
export function startPipelines() {
  readRuns()
  api.pipelines().then(takeSaved, () => undefined)
}

// ---------------------------------------------------------------- what the user asks for

/** The order that was sent and not answered yet: sent again it is the same one. */
let sent: { words: string; key: string } | null = null

/** Begins a run. Answers with its id, '' when it did not begin (the page says why). */
export async function startRun(ask: RunAsk): Promise<string> {
  const words = JSON.stringify(ask)
  if (sent?.words !== words) sent = { words, key: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}` }
  try {
    // A mark made a moment ago is in the library before the run reads it.
    const told = await api.runStart(sent.key, ask)
    sent = null
    takeRuns(told)
    usePipelines.setState((state) => ({ last: { name: ask.name ?? '', steps: { ...ask.steps, adjust: { on: ask.steps.adjust.on, look: ask.steps.adjust.look } } }, panel: state.panel }))
    void useStore.getState().readAgain().catch(() => undefined)
    return told.run ?? ''
  } catch (error) {
    // Refused by the server: the next press is another order. Without an answer it may have begun.
    if (!(error instanceof TypeError)) sent = null
    fail(error)
    return ''
  }
}

const HOLD = 5

/** Begins at once and can be taken back for 5 seconds: a pinned pipeline, or a picture taken and finished.
 * What cannot begin opens its steps, with the reason under them. */
export async function finishHeld(sheet: string, ids: string[], steps: PipelineSteps, name: string) {
  const id = await startRun({ sheet, ids, steps: whole(steps), name, hold: HOLD })
  if (!id) {
    setSteps(whole(steps), usePipelines.getState().saved.find((one) => one.name === name)?.id)
    openFinishPanel(sheet, true)
    return
  }
  const notice = t('{0} {0|picture goes|pictures go} through “{1}” in 5 seconds.', ids.length, name || t('the last settings'))
  useStore.setState({
    error: '',
    notice,
    noticeUndo: {
      notice,
      label: t('Take back'),
      run: () => void runDo('back', id, ids).then((done) => done && useStore.setState({ notice: '', noticeUndo: null })),
    },
  })
  window.setTimeout(() => {
    // Too late to take it back: the button goes, unless something else is said by now.
    if (useStore.getState().notice === notice) useStore.setState({ notice: '', noticeUndo: null })
  }, HOLD * 1000)
}

export async function runDo(what: Parameters<typeof api.runDo>[0], run: string, ids: string[] = []) {
  try {
    takeRuns(await api.runDo(what, run, ids))
    if (what === 'back') await useStore.getState().readAgain()
    return true
  } catch (error) {
    fail(error)
    return false
  }
}

/** The trial counts, and the others go the same way. */
export async function acceptTrial(run: PipelineRun, ids: string[], steps: PipelineSteps) {
  try {
    takeRuns(await api.runAccept(run.id, ids, steps))
    await useStore.getState().readAgain()
    return true
  } catch (error) {
    fail(error)
    return false
  }
}

/** The trial large, beside the draft it was made from. */
export const viewTrial = (run: PipelineRun) => {
  const item = itemOf(run, run.trial)
  if (item?.version) useStore.getState().view({ ids: [item.version], index: 0, beside: null, before: item.id })
}

/** Opens the steps of a batch, or how its run stands, in the place of the prompt. */
export function openFinishPanel(sheet: string, setup: boolean) {
  const store = useStore.getState()
  if (store.openPanel === 'form') store.setOpenPanel('form', false)
  usePipelines.setState({ panel: { sheet, setup }, steps: stepsNow() })
}
export const closeFinishPanel = () => usePipelines.setState({ panel: null })

/** The pinned pipeline a picture is taken and finished by, else the last settings. */
export const takesBy = ({ saved, last }: Pick<PipelineState, 'saved' | 'last'>) => saved.find((one) => one.pinned) ?? last

let taking = false
/** Take and finish: the draft is picked and put through the first pinned pipeline, else the last settings,
 * else its steps are opened. Pressed again while it can still be taken back, it is. */
export async function takeAndFinish(picture: Picture, sheet: string) {
  if (taking) return
  const run = runOf(usePipelines.getState().told, sheet)
  const item = itemOf(run, picture.id)
  const say = (notice: string) => useStore.setState({ error: '', notice, noticeUndo: null })
  taking = true
  try {
    if (run && item?.state === 'waits') {
      if (await runDo('back', run.id, [picture.id])) say('')
      return
    }
    if (!canTake(picture, run)) return say(t('This picture is finished already or being made.'))
    const by = takesBy(usePipelines.getState())
    if (by) return await finishHeld(sheet, [picture.id], by.steps, by.name)
    if (!picture.picked) await useStore.getState().mark(picture.id, { picked: true })
    openFinishPanel(sheet, true)
  } finally {
    taking = false
  }
}
/** Whether a picture is a draft a run may still take. */
export function canTake(picture: Picture, run: PipelineRun | undefined) {
  const state = itemOf(run, picture.id)?.state
  return takable(picture) && unfinished(picture) && state !== 'ready' && state !== 'waits' && state !== 'runs'
}

/** Whether edits may be copied onto a picture: whole, no page of a comic, and no run has it in hand. */
export const canCopyTo = (picture: Picture, run: PipelineRun | undefined) => takable(picture) && !['waits', 'runs'].includes(itemOf(run, picture.id)?.state ?? '')

/** What these steps would do with these pictures, asked of the server a moment after the last change. */
export function usePlan(ask: RunAsk | null): { plan: RunPlan | null; fresh: boolean; again: () => void } {
  const words = ask ? JSON.stringify(ask) : ''
  const [got, setGot] = useState<{ words: string; plan: RunPlan } | null>(null)
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    if (!words) return
    let live = true
    const wait = window.setTimeout(() => {
      api.runPlan(JSON.parse(words) as RunAsk).then((plan) => live && setGot({ words, plan }), () => undefined)
    }, 200)
    return () => {
      live = false
      window.clearTimeout(wait)
    }
  }, [words, turn])
  return { plan: words ? (got?.plan ?? null) : null, fresh: got?.words === words, again: () => setTurn((now) => now + 1) }
}
