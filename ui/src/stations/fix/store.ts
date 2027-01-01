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
  Paint,
  Point,
  Prompts,
  RunState,
  SessionInfo,
  Showing,
  ToolId,
  ToolSettings,
} from './types'
import { t } from '@/lib/i18n'
import type { Seed } from '@/lib/seeds'
import { keptSoon } from '@/lib/keptSoon'
import { leftWork } from '@/lib/leftWork'
import { isGone } from '@/lib/refused'
import { anatomyLoras } from '@/stations/fix/checkpoint'
import { handStandIn, madeWhole, onlyPainted, PLACE_WORDS, standInOf, type Under } from '@/lib/places'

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
const LEVELS: Levels = { drawn: 0.5, erased: 0.3, behind: 0.6, mended: 0.75, split: 0.45, copy: 0.35, edge: 0.45, eye: 0.5, teeth: 0.45 }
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
  /** The marks and the prompt of the pictures gone on from, the last one last: they come back with theirs. */
  behind: (Pick<State, 'marks' | 'past' | 'future' | 'gaze' | 'paint' | 'drawnWith'> & { prompt: string })[]
  /** The picture of the tray, and how its checkpoint, or the one taken for the repair, is sampled. */
  picture: string
  checkpoint: string
  made: Partial<Pick<Model, 'steps' | 'cfg' | 'sampler'>>
  /** The checkpoint the variants on show were made with; '' for the picture's own. */
  drawnWith: string
  /** How the open picture was opened: again so when the server has let go of it. */
  from: HostMessage | null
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
  paint: Paint
  /** What the painted place lies on: a hand or a face; null for neither. */
  under: Under | null
  /** The tags left out of the place of a hand were put back. */
  tagsBack: boolean
  /** More of the picture is shown around a hand. */
  handRoom: boolean
  /** The spot of a painted hand is made to fit what is around it (Anima alone: the engine passes it over elsewhere). */
  handFit: boolean
  /** Fix was pressed while it is still being looked for. */
  looking: boolean
  guide: GuideSettings

  draft: DraftInfo | null
  showing: Showing
  run: RunState | null
  seed: Seed | null
  resultVersion: number
}

let uid = 0
export const newId = () => `m${Date.now().toString(36)}${(uid++).toString(36)}`

export const useStore = create<State>(() => ({
  options: null,
  session: null,
  behind: [],
  picture: '',
  checkpoint: '',
  made: {},
  drawnWith: '',
  from: null,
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
  paint: 'mend',
  under: null,
  tagsBack: false,
  handRoom: true,
  handFit: true,
  looking: false,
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

// ---------------------------------------------------------------- whose answer it is

const lefts = leftWork<{ shown: string; state: Partial<State> }>()

/** Sessions opened anew because the server had let go of them: the former name to the present one. */
const renamed = new Map<string, string>()
const nameOf = (session: string): string => (renamed.has(session) ? nameOf(renamed.get(session)!) : session)
const isOpen = (session: string) => get().session?.session === nameOf(session)

/** An answer goes to the picture it was asked for: the open one, or the work left on another. */
function give(session: string, change: Partial<State> | ((state: State) => Partial<State>)) {
  const next = (state: State) => (typeof change === 'function' ? change(state) : change)
  if (isOpen(session)) set(next(get()))
  else {
    lefts.change(
      (work) => work.state.session?.session === nameOf(session),
      (work) => ({ ...work, state: { ...work.state, ...next({ ...get(), ...work.state }) } }),
    )
  }
}
/** An error is said over the picture it is of; of a picture left, nothing is said over another. */
const failOn = (session: string, error: unknown) => {
  if (isOpen(session)) fail(error)
}

/** The server has let go of the open picture (it was started again, or others took the room): the
 * picture is opened there anew, with the marks on it. Variants and what was gone on from are gone. */
let coming: { session: string; done: Promise<boolean> } | null = null
function openAnew(session: string) {
  const lost = nameOf(session)
  if (coming?.session !== lost) coming = { session: lost, done: putAgain(lost).finally(() => { coming = null }) }
  return coming.done
}
async function putAgain(lost: string) {
  const { session: before, from } = get()
  if (!before || before.session !== lost || !from?.image) return false
  const response = await fetch(from.image.url)
  if (!response.ok) throw new Error(t('Could not read the gallery image ({0}).', response.status))
  const session = await api.upload(await response.blob(), from.image.name)
  if (get().session?.session !== lost) return false
  renamed.set(lost, session.session)
  window.clearTimeout(pollTimer)
  set({
    session,
    behind: [],
    busy: false,
    error: '',
    draft: null,
    showing: 'image',
    run: null,
    seed: null,
    resultVersion: 0,
    status: before.history > 0
      ? t('The engine no longer had this picture, so it was reopened from the tray with your marks. The variant you were working from is lost.')
      : t('The engine no longer had this picture, so it was reopened with your marks.'),
  })
  schedulePreview()
  return true
}

/** Ask for a picture. One the server has let go of is opened anew, and asked for again; what stands
 * on a result is gone with it (`again` is false): null. */
async function ask<T>(session: string, call: (session: string) => Promise<T>, again: false): Promise<T | null>
async function ask<T>(session: string, call: (session: string) => Promise<T>, again?: true): Promise<T>
async function ask<T>(session: string, call: (session: string) => Promise<T>, again = true): Promise<T | null> {
  try {
    return await call(nameOf(session))
  } catch (error) {
    if (!isGone(error) || !isOpen(session) || !(await openAnew(session))) throw error
    return again ? call(nameOf(session)) : null
  }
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
  paint: Paint = 'mend',
): Job {
  const model = guide && guide.kind !== 'none' ? modelFor(guide.kind, guide.model, models) : ''
  return {
    mask: marks.mask,
    paint,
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
  const { marks, look, levels, gaze, guide, options, paint } = get()
  return jobOf(marks, look, levels, gaze, guide, options?.controlnets ?? [], paint)
}

export function isEmpty(marks: Marks) {
  return !marks.mask.length && !marks.bones.length && !marks.creases.length && !marks.donors.length && !marks.eyes.length && !marks.mouths.length && !marks.models.length
}

/** Change the marks, keeping the old ones for Undo. */
export function edit(change: (marks: Marks) => Marks) {
  const { marks, past } = get()
  const next = change(marks)
  if (next === marks) return
  sliding = ''
  set({ marks: next, past: [...past, marks].slice(-80), future: [] })
  schedulePreview()
}

/** Change the marks while a drag goes on: no Undo step for every move. */
export function editLive(change: (marks: Marks) => Marks) {
  set({ marks: change(get().marks) })
}

/** The point a drag started from goes into Undo once, when it starts. */
export function beginEdit() {
  sliding = ''
  const { marks, past } = get()
  set({ past: [...past, marks].slice(-80), future: [] })
}

export function endEdit() {
  schedulePreview()
}

/** The slider being moved over a mark: all its ticks are one step of Undo. */
let sliding = ''
function slide(id: string, change: object, marks: (marks: Marks) => Marks) {
  const name = `${id}:${Object.keys(change).join()}`
  if (sliding !== name) beginEdit()
  sliding = name
  editLive(marks)
  schedulePreview()
}
export function endSlide() {
  sliding = ''
}

export function undoMarks() {
  sliding = ''
  const { past, marks, future } = get()
  if (!past.length) return
  set({ marks: past[past.length - 1], past: past.slice(0, -1), future: [marks, ...future] })
  schedulePreview()
}

export function redoMarks() {
  sliding = ''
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

/** The strengths as they are for everybody, and whether one of them was changed. */
const usualLevels = (options: Options | null): Levels => ({ ...LEVELS, ...options?.defaults.levels })
export const levelsChanged = ({ levels, options }: State) => Object.entries(usualLevels(options)).some(([key, value]) => Math.abs(levels[key as keyof Levels] - value) > 0.001)
export const resetLevels = () => setLevels(usualLevels(get().options))

export function setGuide(change: Partial<GuideSettings>) {
  set({ guide: { ...get().guide, ...change } })
  schedulePreview()
}

export function setPaint(paint: Paint) {
  set({ paint })
  schedulePreview()
}

const alone = ({ marks }: State) => !marks.bones.length && !marks.models.length && !marks.donors.length && !marks.eyes.length && !marks.mouths.length
/** What is mended is a hand: one drawn there, or the one under the paint. */
const onHand = (state: State) =>
  state.marks.bones.some((bone) => bone.preset === 'finger') || state.marks.models.some((model) => model.kind === 'hand') || (alone(state) && state.under?.what === 'hand')

/** The tags of the picture left out of the place of a hand, as one string (a new list at each look would never settle). */
export const leftOut = (state: State): string => (onHand(state) ? handStandIn(state.session?.prompt ?? '', false).left.join(', ') : '')

export function setTagsBack(tagsBack: boolean) {
  set({ tagsBack })
}

export function setHandRoom(handRoom: boolean) {
  set({ handRoom })
}

/** Whether a painted hand alone is mended. Under a 3D hand or bones the fit was tried too: it changed nothing for the better. */
export const mendsHand = (state: State) => alone(state) && state.under?.what === 'hand' && state.paint !== 'erase'

/** A 3D hand or the bones of fingers over the place of a hand painted whole: with more of the picture shown, too, no second one comes at the cuff. */
const overHand = (job: Job) => (!!job.models?.length || job.bones.some((bone) => bone.preset === 'finger')) && job.mask.some((stroke) => stroke.found)

export function setHandFit(handFit: boolean) {
  set({ handFit })
}

/** What the model is told where the prompt is empty: of the hand or foot drawn there, of what the painted place
 * lies on, else what the whole picture was made with. */
export function standIn(state: State): string {
  const { marks, under, session } = state
  const made = session?.prompt ?? ''
  if (onHand(state)) return handStandIn(made, state.tagsBack).words
  if (marks.bones.some((bone) => bone.preset === 'toe') || marks.models.some((model) => model.kind === 'foot')) return standInOf('foot, five toes, detailed foot', made)
  return standInOf(alone(state) && under ? PLACE_WORDS[under.what] : '', made)
}

export function setUnder(under: Under | null) {
  set({ under })
  const state = get()
  if (!state.session || state.paint !== 'mend' || !(alone(state) || (under && paintedFirst))) return
  const mask = madeWhole(`anatomy:${state.session.session}`, state.marks.mask, under)
  const before = new Set<object>(state.marks.mask)
  if (mask) edit((m) => ({ ...m, mask: mask.map((stroke) => ({ ...stroke, erase: !!stroke.erase, ...(before.has(stroke) ? {} : { found: true as const }) })) }))
}

let underComing: Promise<Under | null> | null = null
/** The hand was painted, and looked for, before anything was placed on it. The first look takes seconds (the
 * detector is loaded): a 3D hand taken meanwhile is no reason to leave the rest of the old one. */
let paintedFirst = false
let answered = true
/** What the painted place lies on is being looked for: the answer to come, null when it is known already. */
export function setUnderComing(coming: Promise<Under | null> | null) {
  underComing = coming
  paintedFirst = !!coming && (alone(get()) || (paintedFirst && !answered))
  answered = false
  // The next stroke ends the look before with null: that was no answer.
  void coming?.then((found) => (answered ||= !!found || coming === underComing))
}

/** The longest that Fix waits for it: loading the detector takes seconds, and another job may be on the card. */
const LONGEST_LOOK = 30_000

/** Fix pressed right after painting went with the words of the whole picture, and drew a person in the place of the hand. */
async function untilUnder() {
  const end = Date.now() + LONGEST_LOOK
  for (let asked = null as typeof underComing; asked !== underComing; ) {
    asked = underComing
    let late = 0
    const found = await Promise.race([asked, new Promise<null>((done) => (late = window.setTimeout(done, Math.max(0, end - Date.now()), null)))])
    window.clearTimeout(late)
    if (asked === underComing && asked) setUnder(found)
  }
}

/** The rest of the hand painted over too. */
export function paintWhole() {
  const { under } = get()
  if (under) edit((m) => ({ ...m, mask: [...m.mask, { points: under.stroke.points, width: under.stroke.width, erase: false, found: true }] }))
}

/** Only what the user painted of the hand. */
export function paintPart() {
  const mask = onlyPainted(get().marks.mask, get().under)
  if (mask) edit((m) => ({ ...m, mask: mask.map((stroke) => ({ ...stroke, erase: !!stroke.erase })) }))
}

export function setGaze(gaze: [number, number]) {
  set({ gaze })
  schedulePreview()
}

/** Change one eye: whether it is redrawn, how far its lids cover the iris, its size. */
export function setEye(id: string, change: Partial<EyeItem>, bySlider = false) {
  const put = bySlider ? slide.bind(null, id, change) : edit
  put((m) => ({ ...m, eyes: m.eyes.map((e) => (e.id === id ? { ...e, ...change } : e)) }))
}

export function setModelItem(id: string, change: Partial<ModelItem>, bySlider = false) {
  const put = bySlider ? slide.bind(null, id, change) : edit
  put((m) => ({ ...m, models: m.models.map((e) => (e.id === id ? { ...e, ...change } : e)) }))
}

/** A pose: its curls and spread, as the preset gives them. */
export function setPose(id: string, pose: string) {
  const item = get().marks.models.find((e) => e.id === id)
  if (!item) return
  const preset = POSES[item.kind][pose]
  if (!preset) return
  setModelItem(id, { pose, curl: [...preset[0]], spread: preset[1] })
}

export function setMouth(id: string, change: Partial<MouthItem>, bySlider = false) {
  const put = bySlider ? slide.bind(null, id, change) : edit
  put((m) => ({ ...m, mouths: m.mouths.map((e) => (e.id === id ? { ...e, ...change } : e)) }))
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
  const { tools, session: opened } = get()
  if (!opened) return
  const session = opened.session
  try {
    const answer = await api.fan(line, tools.fanKind, tools.thumb, tools.spread, 0)
    const bones = answer.bones.map((b) => ({ ...b, id: newId() }))
    if (isOpen(session)) edit((m) => ({ ...m, bones: [...m.bones, ...bones] }))
    else give(session, ({ marks, past }) => ({ marks: { ...marks, bones: [...marks.bones, ...bones] }, past: [...past, marks].slice(-80), future: [] }))
  } catch (error) {
    failOn(session, error)
  }
}

// ---------------------------------------------------------------- the preview

let previewTimer = 0
let previewAsked = 0
/** The marks the draft on the page is of. */
let drawnFor: Marks | null = null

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
    drawnFor = marks
    set({ draft, error: '', showing: showing === 'image' ? 'draft' : showing })
  } catch (error) {
    if (asked !== previewAsked || get().session !== session) return
    // Opened anew, it is drawn there.
    if (isGone(error)) await openAnew(session.session).catch((other) => failOn(session.session, other))
    else fail(error)
  }
}

// ---------------------------------------------------------------- settings

const persisting = keptSoon(() => {
  const { look, levels, model, prompts } = get()
  api.saveSettings({ look, levels, model: { ...model, background: prompts.background } }).catch(() => {
    // keeping the settings is a convenience: the editor works without it
  })
}, 400)
const persist = persisting.soon

// ---------------------------------------------------------------- opening an image

export async function start(embedded: boolean) {
  set({ embedded })
  try {
    const options = await api.options()
    const saved = options.settings
    set({
      options,
      // A colour belongs to the open picture, which may be here already: it is no setting.
      look: { ...LOOK, ...options.defaults.look, ...saved.look, color: get().look.color },
      levels: { ...usualLevels(options), ...saved.levels },
      // How many variants: 1 the first time, then the last choice.
      model: { ...MODEL, ...options.defaults.model, ...saved.model, ...known(get().made, options), count: readVariants('anatomy') },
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

/** How a checkpoint is sampled. A sampler that is not here: the usual one, not that of the picture before. */
function known(made: State['made'], options: Options | null): State['made'] {
  const { sampler, ...rest } = made
  if (!sampler || !options || options.samplers.includes(sampler)) return made
  const usual = [options.defaults.model.sampler, options.samplers[0]].find((one) => options.samplers.includes(one))
  return usual ? { ...rest, sampler: usual } : rest
}

/** The picture worked on, the checkpoint of the repair ('' for its own) and how that one is sampled. What was
 * changed by hand stays until another picture or another checkpoint comes. */
export function madeWith(picture: string, checkpoint: string, made: State['made']) {
  const now = get()
  if (now.picture === picture && now.checkpoint === checkpoint) return
  set({ picture, checkpoint, made, model: { ...now.model, ...known(made, now.options) } })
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
  set({ session: null, from: message, look: { ...get().look, color: null }, draft: null, showing: 'image', gaze: [0, 0], paint: 'mend', seed: null, run: null, drawnWith: '', resultVersion: 0, marks: EMPTY, past: [], future: [], busy: true, status: t('Opening the image…'), error: '' })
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

/** The editor is left on a version of a picture of the tray. */
export function leaveOn(picture: string, shown: string) {
  const { session, behind, from, look, marks, past, future, selected, draft, showing, run, seed, resultVersion, gaze, paint, prompts, status, drawnWith } = get()
  opened += 1 // a picture still on its way is not opened over the next one
  previewAsked += 1
  sliding = ''
  window.clearTimeout(pollTimer)
  window.clearTimeout(previewTimer)
  if (session) lefts.leave(picture, { shown, state: { session, behind, from, look, marks, past, future, selected, draft: drawnFor === marks ? draft : null, showing, run, seed, resultVersion, gaze, paint, prompts, status, drawnWith } })
  set({ session: null }) // an answer that comes from now on goes to the work left
}

/** The editor is opened on a version of a picture: as it was left, if it was. */
export async function comeBack(picture: string, shown: string, message: HostMessage) {
  const work = lefts.back(picture, shown)
  if (!work) return hostOpened(message)
  const mine = ++opened
  // Of the look only the colour is the picture's own.
  set({ ...work.state, look: { ...get().look, color: work.state.look?.color ?? null }, busy: false, error: '' })
  const session = work.state.session!.session
  try {
    // The marks are held by the page: when the server has let go of the picture they are put on it anew.
    const run = await ask(session, (id) => api.runState(id), false)
    if (mine !== opened || !run) return
    if (get().run) set({ run })
  } catch (error) {
    if (mine !== opened) return
    failOn(session, error)
  }
  const { run } = get()
  if (run && !run.done) poll()
  // Left before the draft of the last mark came.
  if (!get().draft) schedulePreview()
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
  set(fresh(get(), session))
}
/** The image of a session with nothing on it yet. */
function fresh(state: State, session: SessionInfo): Partial<State> {
  sliding = ''
  return {
    session,
    behind: [],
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
    paint: 'mend',
    tagsBack: false,
    handRoom: true,
    handFit: true,
    // The words are of the spot, not of the whole picture: with those a person came out in the place of a hand.
    prompts: { ...state.prompts, prompt: '', negative: session.negative },
  }
}

// ---------------------------------------------------------------- the run

let pollTimer = 0

export async function runVariants() {
  const { session: before, model, prompts, picture, checkpoint } = get()
  if (!before) return
  const session = before.session
  if (get().looking) return
  window.clearTimeout(pollTimer)
  set({ error: '', seed: null })
  try {
    let job = currentJob()
    if (!prompts.prompt.trim() && job.paint !== 'erase' && underComing) {
      set({ looking: true })
      await untilUnder().finally(() => set({ looking: false }))
      if (!isOpen(session)) return
      job = currentJob() // the whole hand may have been painted meanwhile
    }
    const run = await ask(session, (id) => api.run(id, job, { ...model, ...prompts, prompt: prompts.prompt.trim() ? prompts.prompt : standIn(get()), picture, checkpoint, loras: anatomyLoras(), ...(get().handRoom && (overHand(job) || (job.paint !== 'erase' && alone(get()) && get().under?.what === 'hand')) ? { hand: true } : {}), ...(mendsHand(get()) && get().handFit ? { fit: true } : {}) }))
    give(session, { run, drawnWith: checkpoint })
    if (isOpen(session)) poll()
  } catch (error) {
    failOn(session, error)
  }
}

/** How often in a row the server may not answer before it is said. */
const MOST_UNANSWERED = 8

function poll(unanswered = 0) {
  const { session } = get()
  if (!session) return
  window.clearTimeout(pollTimer)
  pollTimer = window.setTimeout(async () => {
    try {
      const run = await ask(session.session, (id) => api.runState(id), false)
      if (!run || get().session !== session) return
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
  const session = get().session?.session
  if (!session) return
  try {
    const run = await ask(session, (id) => api.stop(id), false)
    if (run) give(session, { run })
  } catch (error) {
    failOn(session, error)
  }
}

export function showVariant(seed: Seed) {
  set({ seed, showing: 'variant' })
}

export function setShowing(showing: Showing) {
  set({ showing })
}

/** The variant on show becomes the result: what "To gallery" and "Save" take. */
export async function useVariant() {
  const { session: before, seed } = get()
  if (!before || seed === null) return false
  const session = before.session
  try {
    const answer = await ask(session, (id) => api.pick(id, seed), false)
    if (!answer) return false
    give(session, { resultVersion: answer.version, status: t('Variant {0} is the result.', seed) })
    return true
  } catch (error) {
    failOn(session, error)
    return false
  }
}

/** Go on fixing from the chosen variant: it becomes the image, the marks are cleared. */
export async function goOn() {
  const session = get().session?.session
  if (!session || !(await useVariant())) return
  try {
    const answer = await ask(session, (id) => api.apply(id), false)
    if (answer) give(session, (state) => ({ ...fresh(state, answer), behind: [...state.behind, { marks: state.marks, past: state.past, future: state.future, gaze: state.gaze, paint: state.paint, drawnWith: state.drawnWith, prompt: state.prompts.prompt }], drawnWith: '', status: t('Going on from the chosen variant. Undo image brings the old one back.') }))
  } catch (error) {
    failOn(session, error)
  }
}

export async function undoImage() {
  const session = get().session?.session
  if (!session) return
  try {
    const answer = await ask(session, (id) => api.undo(id), false)
    if (!answer) return
    give(session, (state) => {
      const { prompt = '', ...last } = state.behind[state.behind.length - 1] ?? {}
      return { ...fresh(state, answer), ...last, prompts: { ...state.prompts, prompt, negative: answer.negative }, drawnWith: '', behind: state.behind.slice(0, -1) }
    })
    if (isOpen(session)) schedulePreview()
  } catch (error) {
    failOn(session, error)
  }
}

/** The checkpoint other than the picture's own that was drawn with last, in what was gone on from too. */
const repairedWith = ({ behind, drawnWith }: State) => [...behind.map((one) => one.drawnWith), drawnWith].filter(Boolean).pop() ?? ''

export async function toGallery() {
  const { session: before, seed } = get()
  if (!before) return
  const session = before.session
  if (seed !== null) {
    if (!(await useVariant())) return
  } else {
    try {
      // Opened anew instead: what was to be kept is gone, and the page has said so.
      if (!(await ask(session, (id) => api.runState(id), false))) return
    } catch {
      // Keeping says itself what is wrong.
    }
  }
  if (isOpen(session) && nameOf(session) === session) tellHost({ type: 'AF_TO_GALLERY', session, checkpoint: repairedWith(get()) })
}

export async function save() {
  const { session, seed, tab } = get()
  if (!session) return
  if (seed !== null && !(await useVariant())) return
  try {
    const answer = await api.save(session.session, tab)
    set({ status: t('Saved: {0}', answer.path) })
  } catch (error) {
    fail(error)
  }
}

export function close() {
  tellHost({ type: 'AF_CLOSE' })
}

export type { Point }
