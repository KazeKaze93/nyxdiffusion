import { readVariants } from '@/components/Variants'
import { create } from 'zustand'

import { api } from './api'
import { tellHost, type HostMessage, type NodeState } from './bridge'
import type {
  BoneItem,
  CreaseItem,
  DonorItem,
  DraftInfo,
  EyeItem,
  GuideKind,
  GuideSettings,
  ModelItem,
  MouthItem,
  Job,
  Levels,
  Line,
  Look,
  MaskStroke,
  Model,
  Options,
  Point,
  Prompts,
  RunState,
  SessionInfo,
  Showing,
  ToolId,
  ToolSettings,
} from './types'
import { t } from '@/lib/i18n'
import { leftWork } from '@/lib/leftWork'

/** The marks the user placed: what Undo steps through. */
export interface Marks {
  mask: MaskStroke[]
  bones: BoneItem[]
  creases: CreaseItem[]
  donors: DonorItem[]
  eyes: EyeItem[]
  mouths: MouthItem[]
  models: ModelItem[]
}

const EMPTY: Marks = { mask: [], bones: [], creases: [], donors: [], eyes: [], mouths: [], models: [] }

/** The poses of anatomy_fix/model3d.py: curl (thumb first) and spread. */
export const POSES: Record<'hand' | 'foot', Record<string, [number[], number]>> = {
  hand: {
    open: [[0, 0, 0, 0, 0], 1],
    relaxed: [[0.2, 0.25, 0.3, 0.35, 0.4], 0.6],
    fist: [[0.8, 1, 1, 1, 1], 0.2],
    point: [[0.7, 0, 1, 1, 1], 0.4],
    peace: [[0.7, 0, 0, 1, 1], 1.5],
    thumbs_up: [[0, 1, 1, 1, 1], 0.2],
    grip: [[0.5, 0.6, 0.6, 0.6, 0.6], 0.5],
  },
  foot: {
    flat: [[0, 0, 0, 0, 0], 1],
    curled: [[0.8, 0.8, 0.8, 0.8, 0.8], 0.8],
    spread: [[0, 0, 0, 0, 0], 1.8],
  },
}

const LOOK: Look = { outline: 0, shading: 0.6, surface: 0.5, depth: 0.5, lash: 0.3, color: null }
const LEVELS: Levels = { drawn: 0.5, erased: 0.9, split: 0.45, copy: 0.35, edge: 0.45, eye: 0.5, teeth: 0.45 }
const MODEL: Model = { steps: 28, cfg: 5, sampler: t('Euler a'), resolution: 1024, padding: 48, blur: 6, count: 1, seed: -1, soft: false }
const TOOLS: ToolSettings = {
  brush: 40,
  erase: false,
  width: 22,
  preset: 'finger',
  fanKind: 'hand',
  thumb: 'left',
  spread: 1,
  mirror: false,
}

interface State {
  options: Options | null
  session: SessionInfo | null
  tab: string
  embedded: boolean
  /** ComfyUI: the node the editor is open for; its widget keeps the job. */
  node: string | null
  status: string
  error: string
  busy: boolean

  marks: Marks
  past: Marks[]
  future: Marks[]
  selected: string | null
  tool: ToolId
  tools: ToolSettings
  look: Look
  levels: Levels
  model: Model
  prompts: Prompts
  /** Where the redrawn irises look, in iris radii. */
  gaze: [number, number]
  guide: GuideSettings

  draft: DraftInfo | null
  showing: Showing
  run: RunState | null
  seed: number | null
  resultVersion: number
}

let uid = 0
export const newId = () => `m${Date.now().toString(36)}${(uid++).toString(36)}`

export const useStore = create<State>(() => ({
  options: null,
  session: null,
  tab: 'txt2img',
  embedded: false,
  node: null,
  status: '',
  error: '',
  busy: false,

  marks: EMPTY,
  past: [],
  future: [],
  selected: null,
  tool: 'bones',
  tools: TOOLS,
  look: LOOK,
  levels: LEVELS,
  model: MODEL,
  prompts: { prompt: '', background: '', negative: '' },
  gaze: [0, 0],
  guide: { kind: 'none', weight: 0.6, end: 0.6, model: '' },

  draft: null,
  showing: 'image',
  run: null,
  seed: null,
  resultVersion: 0,
}))

const set = useStore.setState
const get = useStore.getState

function fail(error: unknown) {
  set({ error: error instanceof Error ? error.message : String(error), busy: false })
}

// ---------------------------------------------------------------- the job

/** The ControlNet model for a kind of guide: the one the user chose, or the first whose
 * name says what it is for, or a union model, which follows any kind. */
export function modelFor(kind: GuideKind, chosen: string, models: string[]): string {
  if (chosen && models.includes(chosen)) return chosen
  const named: Record<GuideKind, RegExp> = { depth: /depth/i, skeleton: /openpose|pose/i, outline: /lineart|canny|edge/i }
  return models.find((m) => named[kind].test(m)) ?? models.find((m) => /union|promax/i.test(m)) ?? ''
}

export function jobOf(
  marks: Marks,
  look: Look,
  levels: Levels,
  gaze: [number, number] = [0, 0],
  guide: GuideSettings | null = null,
  models: string[] = [],
): Job {
  const model = guide && guide.kind !== 'none' ? modelFor(guide.kind, guide.model, models) : ''
  return {
    mask: marks.mask,
    bones: marks.bones.map(({ points, width, preset }) => ({ points, width, preset })),
    creases: marks.creases.map(({ points, width }) => ({ points, width })),
    donors: marks.donors
      .filter((d) => d.source.length >= 3 && d.from && d.to)
      .map((d) => ({ source: d.source, from: d.from as Line, to: d.to as Line, mirror: d.mirror })),
    eyes: marks.eyes.map(({ id: _id, ...eye }) => eye),
    gaze,
    mouths: marks.mouths.map(({ id: _id, ...mouth }) => mouth),
    models: marks.models.map(({ id: _id, ...model }) => model),
    guide: guide && guide.kind !== 'none' && model ? { kind: guide.kind, weight: guide.weight, end: guide.end, model } : null,
    look,
    levels,
  }
}

export function currentJob(): Job {
  const { marks, look, levels, gaze, guide, options } = get()
  return jobOf(marks, look, levels, gaze, guide, options?.controlnets ?? [])
}

export function isEmpty(marks: Marks) {
  return !marks.mask.length && !marks.bones.length && !marks.creases.length && !marks.donors.length && !marks.eyes.length && !marks.mouths.length && !marks.models.length
}

/** Change the marks, keeping the old ones for Undo. */
export function edit(change: (marks: Marks) => Marks) {
  const { marks, past } = get()
  const next = change(marks)
  if (next === marks) return
  set({ marks: next, past: [...past, marks].slice(-80), future: [] })
  schedulePreview()
}

/** Change the marks while a drag goes on: no Undo step for every move. */
export function editLive(change: (marks: Marks) => Marks) {
  set({ marks: change(get().marks) })
}

/** The point a drag started from goes into Undo once, when it starts. */
export function beginEdit() {
  const { marks, past } = get()
  set({ past: [...past, marks].slice(-80), future: [] })
}

export function endEdit() {
  schedulePreview()
}

export function undoMarks() {
  const { past, marks, future } = get()
  if (!past.length) return
  set({ marks: past[past.length - 1], past: past.slice(0, -1), future: [marks, ...future] })
  schedulePreview()
}

export function redoMarks() {
  const { past, marks, future } = get()
  if (!future.length) return
  set({ marks: future[0], future: future.slice(1), past: [...past, marks] })
  schedulePreview()
}

export function clearMarks() {
  edit((marks) => (isEmpty(marks) ? marks : EMPTY))
  set({ selected: null })
}

export function removeSelected() {
  const id = get().selected
  if (!id) return
  edit((m) => ({
    ...m,
    bones: m.bones.filter((b) => b.id !== id),
    creases: m.creases.filter((c) => c.id !== id),
    donors: m.donors.filter((d) => d.id !== id),
    eyes: m.eyes.filter((e) => e.id !== id),
    mouths: m.mouths.filter((e) => e.id !== id),
    models: m.models.filter((e) => e.id !== id),
  }))
  set({ selected: null })
}

export function setTool(tool: ToolId) {
  // Taking a tool up means drawing: a variant on show gives way to the picture with its marks.
  set({ tool, selected: tool === 'move' ? get().selected : null, ...(get().showing === 'variant' ? { showing: 'image' as const } : {}) })
}

export function setTools(change: Partial<ToolSettings>) {
  set({ tools: { ...get().tools, ...change } })
}

export function setLook(change: Partial<Look>) {
  set({ look: { ...get().look, ...change } })
  schedulePreview()
  persist()
}

export function setLevels(change: Partial<Levels>) {
  set({ levels: { ...get().levels, ...change } })
  schedulePreview()
  persist()
}

export function setGuide(change: Partial<GuideSettings>) {
  set({ guide: { ...get().guide, ...change } })
  schedulePreview()
}

export function setGaze(gaze: [number, number]) {
  set({ gaze })
  schedulePreview()
}

/** Change one eye: whether it is redrawn, how far its lids cover the iris, its size. */
export function setEye(id: string, change: Partial<EyeItem>) {
  edit((m) => ({ ...m, eyes: m.eyes.map((e) => (e.id === id ? { ...e, ...change } : e)) }))
}

export function setModelItem(id: string, change: Partial<ModelItem>) {
  edit((m) => ({ ...m, models: m.models.map((e) => (e.id === id ? { ...e, ...change } : e)) }))
}

/** A pose: its curls and spread, as the preset gives them. */
export function setPose(id: string, pose: string) {
  const item = get().marks.models.find((e) => e.id === id)
  if (!item) return
  const preset = POSES[item.kind][pose]
  if (!preset) return
  setModelItem(id, { pose, curl: [...preset[0]], spread: preset[1] })
}

export function setMouth(id: string, change: Partial<MouthItem>) {
  edit((m) => ({ ...m, mouths: m.mouths.map((e) => (e.id === id ? { ...e, ...change } : e)) }))
}

/** Another copy of a donor's fragment: the same outline and line, a new place to drag. */
export function copyAgain(id: string) {
  const donor = get().marks.donors.find((d) => d.id === id)
  if (!donor || !donor.from) return
  const copy = { ...donor, id: newId(), to: null }
  edit((m) => ({ ...m, donors: [...m.donors, copy] }))
  set({ selected: copy.id, tool: 'donor' })
}

export function setModel(change: Partial<Model>) {
  set({ model: { ...get().model, ...change } })
  persist()
}

export function setPrompts(change: Partial<Prompts>) {
  set({ prompts: { ...get().prompts, ...change } })
  if ('background' in change) persist()
}

/** A whole hand or foot of bones from one line, laid out by the server. */
export async function addFan(line: Line) {
  const { tools } = get()
  try {
    const answer = await api.fan(line, tools.fanKind, tools.thumb, tools.spread, 0)
    edit((m) => ({ ...m, bones: [...m.bones, ...answer.bones.map((b) => ({ ...b, id: newId() }))] }))
  } catch (error) {
    fail(error)
  }
}

// ---------------------------------------------------------------- the preview

let previewTimer = 0
let previewAsked = 0

export function schedulePreview() {
  window.clearTimeout(previewTimer)
  previewTimer = window.setTimeout(preview, 300)
}

async function preview() {
  const { session, marks } = get()
  if (!session) return
  if (isEmpty(marks)) {
    previewAsked += 1 // one asked for before the marks went is not shown
    set({ draft: null, showing: get().showing === 'draft' || get().showing === 'levels' ? 'image' : get().showing })
    return
  }
  const asked = ++previewAsked
  try {
    const draft = await api.draft(session.session, currentJob())
    if (asked !== previewAsked || get().session !== session) return // a newer one is on its way
    const showing = get().showing
    set({ draft, error: '', showing: showing === 'image' ? 'draft' : showing })
  } catch (error) {
    if (asked === previewAsked) fail(error)
  }
}

// ---------------------------------------------------------------- settings

let persistTimer = 0

function persist() {
  window.clearTimeout(persistTimer)
  persistTimer = window.setTimeout(() => {
    const { look, levels, model, prompts } = get()
    api.saveSettings({ look, levels, model: { ...model, background: prompts.background } }).catch(() => {
      // keeping the settings is a convenience: the editor works without it
    })
  }, 400)
}

// ---------------------------------------------------------------- opening an image

export async function start(embedded: boolean) {
  set({ embedded })
  try {
    const options = await api.options()
    const saved = options.settings
    set({
      options,
      look: { ...LOOK, ...options.defaults.look, ...saved.look },
      levels: { ...LEVELS, ...options.defaults.levels, ...saved.levels },
      // How many variants: 1 the first time, then the last choice.
      model: { ...MODEL, ...options.defaults.model, ...saved.model, count: readVariants('anatomy') },
      prompts: { ...get().prompts, background: saved.model.background || '' },
    })
    const { model } = get()
    if (options.samplers.length && !options.samplers.includes(model.sampler)) {
      set({ model: { ...model, sampler: options.samplers[0] } })
    }
  } catch (error) {
    fail(error)
  }
}

let opened = 0

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/** ComfyUI: what the node kept, back into the editor. Anything malformed is left out. */
function restore(state: NodeState) {
  const marks = isObject(state.marks) ? state.marks : {}
  const list = (key: keyof Marks) => (Array.isArray(marks[key]) ? (marks[key] as never[]) : [])
  set({
    marks: { mask: list('mask'), bones: list('bones'), creases: list('creases'), donors: list('donors'), eyes: list('eyes'), mouths: list('mouths'), models: list('models') },
    past: [],
    future: [],
  })
  if (isObject(state.look)) set({ look: { ...get().look, ...(state.look as Partial<Look>) } })
  if (isObject(state.levels)) set({ levels: { ...get().levels, ...(state.levels as Partial<Levels>) } })
  if (Array.isArray(state.gaze) && state.gaze.length === 2) set({ gaze: state.gaze as [number, number] })
  if (isObject(state.guide)) set({ guide: { ...get().guide, ...(state.guide as Partial<GuideSettings>) } })
  schedulePreview()
}

let stateTimer = 0

/** ComfyUI: write the editor's state into the node, a moment after the last change. */
function scheduleState() {
  if (!get().node) return
  window.clearTimeout(stateTimer)
  stateTimer = window.setTimeout(() => {
    const { marks, look, levels, gaze, guide } = get()
    tellHost({ type: 'AF_STATE', state: { marks, look, levels, gaze, guide, job: currentJob() } })
  }, 300)
}

useStore.subscribe((now, before) => {
  if (
    now.node &&
    (now.marks !== before.marks || now.look !== before.look || now.levels !== before.levels || now.gaze !== before.gaze || now.guide !== before.guide)
  ) {
    scheduleState()
  }
})

export async function hostOpened(message: HostMessage) {
  const mine = ++opened
  set({ tab: message.tab || 'txt2img' })
  document.documentElement.classList.toggle('dark', message.theme !== 'light')
  if (message.node) {
    set({ busy: true, status: t('Opening the image…'), error: '', node: message.node.id })
    try {
      const session = await api.node(message.node.id)
      if (mine !== opened) return
      opened_(session)
      restore(message.node.state || {})
    } catch (error) {
      fail(error)
    }
    return
  }
  if (!message.image) {
    set({ status: t('Generate an image first, or open one from the gallery.') })
    return
  }
  // The picture before is no longer here: nothing of it can be kept as the one being opened.
  window.clearTimeout(pollTimer)
  set({ session: null, seed: null, run: null, resultVersion: 0, marks: EMPTY, past: [], future: [], busy: true, status: t('Opening the image…'), error: '' })
  try {
    const blob = await fetch(message.image.url).then((response) => {
      if (!response.ok) throw new Error(t('Could not read the gallery image ({0}).', response.status))
      return response.blob()
    })
    const session = await api.upload(blob, message.image.name)
    if (mine !== opened) return
    opened_(session)
  } catch (error) {
    if (mine === opened) fail(error)
  }
}

const lefts = leftWork<{ shown: string; state: Partial<State> }>()

/** The editor is left on a version of a picture of the tray. */
export function leaveOn(picture: string, shown: string) {
  const { session, busy, marks, past, future, selected, draft, showing, run, seed, resultVersion, gaze, prompts, status } = get()
  opened += 1 // a picture still on its way is not opened over the next one
  window.clearTimeout(pollTimer)
  if (session && !busy) lefts.leave(picture, { shown, state: { session, marks, past, future, selected, draft, showing, run, seed, resultVersion, gaze, prompts, status } })
}

/** The editor is opened on a version of a picture: as it was left, if it was. */
export async function comeBack(picture: string, shown: string, message: HostMessage) {
  const work = lefts.back(picture, shown)
  if (!work) return hostOpened(message)
  const mine = ++opened
  set({ ...work.state, busy: false, error: '' })
  try {
    const run = await api.runState(work.state.session!.session)
    if (mine !== opened) return
    if (get().run) set({ run })
    if (get().run && !run.done) poll()
  } catch {
    // The server no longer has it (it was started again): opened anew.
    if (mine === opened) await hostOpened(message)
  }
}

export async function openFile(file: File) {
  set({ busy: true, status: t('Opening the image…'), error: '' })
  try {
    opened_(await api.upload(file, file.name))
  } catch (error) {
    fail(error)
  }
}

function opened_(session: SessionInfo) {
  set({
    session,
    busy: false,
    status: '',
    marks: EMPTY,
    past: [],
    future: [],
    selected: null,
    draft: null,
    run: null,
    seed: null,
    resultVersion: 0,
    showing: 'image',
    gaze: [0, 0],
    prompts: { ...get().prompts, prompt: session.prompt, negative: session.negative },
  })
}

// ---------------------------------------------------------------- the run

let pollTimer = 0

export async function runVariants() {
  const { session, model, prompts } = get()
  if (!session) return
  window.clearTimeout(pollTimer)
  set({ error: '', seed: null })
  try {
    const run = await api.run(session.session, currentJob(), { ...model, ...prompts })
    if (get().session !== session) return // another picture is here by now
    set({ run })
    poll()
  } catch (error) {
    if (get().session === session) fail(error)
  }
}

/** How often in a row the server may not answer before it is said. */
const MOST_UNANSWERED = 8

function poll(unanswered = 0) {
  const { session } = get()
  if (!session) return
  pollTimer = window.setTimeout(async () => {
    try {
      const run = await api.runState(session.session)
      if (get().session !== session) return
      const first = !get().run?.variants?.length && run.variants?.length
      set({ run, error: run.error || '' })
      if (first && run.variants) showVariant(run.variants[0].seed)
      if (!run.done) poll()
    } catch (error) {
      if (get().session !== session) return
      if (unanswered + 1 < MOST_UNANSWERED) poll(unanswered + 1)
      else fail(error)
    }
  }, 700)
}

export async function stopRun() {
  const { session } = get()
  if (!session) return
  try {
    set({ run: await api.stop(session.session) })
  } catch (error) {
    fail(error)
  }
}

export function showVariant(seed: number) {
  set({ seed, showing: 'variant' })
}

export function setShowing(showing: Showing) {
  set({ showing })
}

/** The variant on show becomes the result: what "To gallery" and "Save" take. */
export async function useVariant() {
  const { session, seed } = get()
  if (!session || seed === null) return
  try {
    const answer = await api.pick(session.session, seed)
    set({ resultVersion: answer.version, status: `Variant ${seed} is the result.` })
    return true
  } catch (error) {
    fail(error)
    return false
  }
}

/** Go on fixing from the chosen variant: it becomes the image, the marks are cleared. */
export async function goOn() {
  const { session } = get()
  if (!session || !(await useVariant())) return
  try {
    opened_(await api.apply(session.session))
    set({ status: t('Going on from the chosen variant. Undo image brings the old one back.') })
  } catch (error) {
    fail(error)
  }
}

export async function undoImage() {
  const { session } = get()
  if (!session) return
  try {
    opened_(await api.undo(session.session))
  } catch (error) {
    fail(error)
  }
}

export async function toGallery() {
  const { session, seed } = get()
  if (!session) return
  if (seed !== null && !(await useVariant())) return
  tellHost({ type: 'AF_TO_GALLERY', session: session.session })
}

export async function save() {
  const { session, seed, tab } = get()
  if (!session) return
  if (seed !== null && !(await useVariant())) return
  try {
    const answer = await api.save(session.session, tab)
    set({ status: `Saved: ${answer.path}` })
  } catch (error) {
    fail(error)
  }
}

export function close() {
  tellHost({ type: 'AF_CLOSE' })
}

export type { Point }
