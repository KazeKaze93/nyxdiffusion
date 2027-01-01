import type { LiveWork } from '@/lib/liveFrames'
import { translateAnswer, type Language } from '@/lib/i18n'
import { inTurn } from '@/lib/inTurn'
import { keptPost } from '@/lib/keptSoon'
import { readJson, writeJson, type Seed } from '@/lib/seeds'
import type { SaidLine } from '@/lib/subtitles'
import type { Theme } from '@/lib/theme'
import type { SavedFrom } from '@/types'
import type { Box, Outfit } from '@/types'
import type {
  EngineAbout,
  ModelFolders,
  ModelFoldersLook,
  TransferLook,
  TransferPart,
  StoragePart,
  StorageState,
  Kit,
  KitId,
  KitPlan,
  LoopSettings,
  FilmEdit,
  CatalogFont,
  FontCut,
  OpenversePicture,
  Place,
  HdriItem,
  PoseFigure,
  Finds,
  MergeAbout, MergeRecipe,
  ColourStats,
  MockupTemplate,
  Addon,
  TurboState,
  AxisForm,
  CivitaiDownload,
  HubItem,
  HubModel,
  HubFilter,
  HubKind,
  SiteAccount,
  CivitaiInstalled,
  CivitaiItem,
  CivitaiKey,
  ProxyMode,
  ProxyState,
  CivitaiModel,
  DraftPreview,
  Card,
  CardGroup,
  CardPictureKind,
  CardMarkInfo,
  CardPictureModel,
  CardPictureSettings,
  CardRef,
  Composed,
  FinishHow,
  Guide,
  Job,
  VideoAsked,
  AudioAsked,
  MeshAsked,
  Look,
  FileRead,
  Lut,
  MadeWith,
  ModelEntry,
  ModelKind,
  ModelNote,
  Options,
  Pack,
  Picture,
  Handout, HandoutExample, Recipe, RecipeFile, RecipeFound, RecipeRead,
  RecipePart,
  SavedSetup,
  Setup,
  ReferenceCard,
  RefWay,
  Sheet,
  SheetRequest,
  Stats,
  LibraryFound,
  Rereading, Restored,
  LibraryQuery,
  MusicSeen,
  Stroke,
  Version,
} from './types'

/** What a card shows after a change to its picture. */
export type CardShows = CardRef & { picture: CardPictureKind; pv: number; pictureAt: string; stylegrid: boolean; hidden?: boolean; pictureModel?: string; pictureSeed?: Seed }

/** An export as it goes (export.rs, Run::describe). */
export interface ExportRun {
  id: string
  total: number
  done: number
  state: 'running' | 'done' | 'failed' | 'cancelled'
  why: string
  file: boolean
  file_name: string
  folder: string | null
  names: string[]
  words_left_out: number
  /** Pictures that could not be read, and so are not among the files. */
  unread?: number
}

/** A preset of Adjust as the watched folder takes it. */
export type WatchLook = { name: string; stack: unknown }

/** How the watched folder stands (watching.rs, Watching::told). Of `off` nothing else is said. */
export interface WatchTold {
  state: 'off' | 'on' | 'pausing' | 'paused' | 'stopped'
  /** Why it stopped or paused by itself: restart, cancelled, folder, own, disk, model, errors. */
  why?: string
  folder?: string
  kind?: 'finish' | 'adjust'
  look?: string
  how?: FinishHow | null
  model?: string
  waiting?: number
  done?: number
  failed?: number
  /** Those left out, the last ones first: `why` is a word of ours or what the engine said. */
  left?: { name: string; why: string; failed: boolean }[]
  leftAll?: number
  /** Those done otherwise than asked, the last ones first: the checkpoint that is not here, why not in
   * tiles, and what the job said when it failed after Hires fix. */
  noted?: { name: string; notes: { gone?: string; why?: string[]; said?: string } | null }[]
  notedAll?: number
  now?: { name: string; job: string; progress: number; stage?: string; share?: number } | null
  /** The user's own jobs go first, or there is no engine. */
  held?: boolean
  engine?: boolean
}

/** The steps of a pipeline (runs.rs, Steps), in the order they are done. */
export interface PipelineSteps {
  hires: { on: boolean; how: FinishHow }
  /** `stack`: the preset as it was, where a run is made again; else it is looked up by its name. */
  adjust: { on: boolean; look: string; stack?: unknown }
  export: { on: boolean; settings: PipelineExport; folder: string }
}

export interface PipelineExport {
  format: 'png' | 'jpeg' | 'webp'
  quality: number
  lossless: boolean
  long_side: number | null
  words: boolean
  names: string
}

export interface RunFile {
  name: string
  folder: string
  sha: string
  size: number
  width: number
  height: number
}

/** A picture of a run. */
export interface RunItem {
  id: string
  /** Which of the run's `sets` it goes by. */
  set: number
  state: 'waits' | 'runs' | 'ready' | 'failed' | 'skipped'
  stage: '' | 'hires' | 'adjust' | 'export'
  /** Seconds in which it can still be taken back. */
  hold: number
  why: string
  /** The newest version the run made of it, '' for none. */
  version: string
  file: RunFile | null
  took: number
  job: string
  /** Other jobs go before it. */
  queued?: boolean
  progress?: number
  share?: number
  /** What the engine does now (lib/stage.ts). */
  doing?: string
}

/** The pipelines at work on one batch (runs.rs, Run::told). */
export interface PipelineRun {
  id: string
  sheet: string
  name: string
  state: 'trial' | 'look' | 'run' | 'stopped' | 'cut' | 'ended'
  /** Why it stopped by itself: disk, cancelled, ledger. */
  why: string
  trial: string
  stop: boolean
  again: number
  sets: PipelineSteps[]
  items: RunItem[]
}

export interface RunsTold {
  runs: PipelineRun[]
  /** Seconds the last picture with Hires fix took; null before the first. */
  pace: number | null
  engine: boolean
  /** The run an order began. */
  run?: string
}

/** What a run would do (runs_web.rs, plan). */
export interface RunPlan {
  pictures: number
  files: string[]
  folder: string
  width: number
  height: number
  bytes: number
  free: number | null
  missing: { name: string; count: number }[]
  /** The steps as they will be done: cleaned, the preset and the folder found. */
  steps: PipelineSteps
  stop: 'nothing' | 'engine' | 'model' | 'preset' | 'settings' | 'folder' | 'disk' | 'library' | 'none' | null
  why: string | null
}

export interface RunAsk {
  sheet: string
  ids: string[]
  steps: PipelineSteps
  name?: string
  hold?: number
  trial?: boolean
  again?: boolean
}

export interface SavedPipeline {
  id: string
  name: string
  steps: PipelineSteps
  pinned: boolean
}

export interface PipelinesTold {
  pipelines: SavedPipeline[]
  last: { name: string; steps: PipelineSteps } | null
  saved?: string
  deleted?: SavedPipeline
  at?: number
}

type FixTool = 'anatomy' | 'text' | 'repaint' | 'extend' | 'redraw' | 'letter'

const BASE = '/nyxdiffusion'

/** An error the server answered with, and what else it said (an add-on asking for trust: `trust`). */
export class Answered extends Error {
  constructor(
    message: string,
    readonly body: Record<string, unknown>,
    /** The message as the server said it, in English whatever the language: to tell one from another. */
    readonly said: string,
  ) {
    super(message)
  }
}

/** Whether the server answered with a sentence that holds these words of its own. */
export const says = (error: unknown, words: RegExp) => error instanceof Answered && words.test(error.said)

async function unwrap<T>(response: Response): Promise<T> {
  let body: unknown = null
  try {
    body = readJson(await response.text()) as typeof body
  } catch {
    // not JSON: the status text has to do
  }
  const errorOf = (one: unknown) => (one && typeof one === 'object' && 'error' in one ? String((one as { error: unknown }).error) : '')
  const said = errorOf(body)
  body = translateAnswer(body)
  if (!response.ok) {
    const message = errorOf(body)
    throw new Answered(message || `${response.status} ${response.statusText}`, body && typeof body === 'object' ? (body as Record<string, unknown>) : {}, said)
  }
  return body as T
}

/** Danbooru's tags fetched again (GET /tags/refresh). `updated`: when danbooru.csv was written, in seconds. */
/** A list the tags offered come from: the tagger's own, or a .csv of the tags folder. */
export type TagSource = { name: string; path: string; tagger: boolean; tags: number | null; changed: number | null; on: boolean; first?: boolean }

export type TagRefresh = {
  state: 'idle' | 'running' | 'done' | 'failed' | 'cancelled'
  phase: '' | 'tags' | 'aliases' | 'writing'
  pages: number
  of: number
  tags: number
  aliases: number
  error: string
  updated: number | null
  file: string
}

/** A preset of cards (GET /cards/presets): its cards as the packs know them now; `missing`, one no pack holds. */
export type CardPreset = {
  name: string
  note: string
  cards: (CardRef & { title: string; category: string; missing: boolean; picture?: string; pv?: number })[]
  /** A picture made with all its styles, '' for none. */
  picture?: string
  created: string
  used: string
}

const get = <T,>(path: string) => fetch(BASE + path).then((response) => unwrap<T>(response))

const post = <T,>(path: string, body: unknown, more: RequestInit = {}) =>
  fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: writeJson(body), ...more }).then(
    (response) => unwrap<T>(response),
  )
const postKept = <T,>(path: string, body: unknown) => post<T>(path, body, keptPost(JSON.stringify(body)))

/** What is asked before something of the library is deleted: how many pictures, their versions, the videos
 * and 3D models made from them, the picked, those in use, which stay; whether it is for good. */
export interface ToDelete {
  pictures: number
  versions: number
  used: number
  /** How many other sounds are said in the voice of it. */
  voiced: number
  picked: number
  busy: number
  forever: boolean
  /** No copy for Undo can be laid aside either. */
  lost: boolean
  /** The version that can go alone. */
  version: string | null
  /** The file it was brought in from, '' for one made here, and its seed. */
  name: string
  seed: string
}
export interface Deleted {
  ask?: ToDelete
  /** The library the question is about: sent back with the answer to it. `changed`: something was written since. */
  rev?: number
  changed?: boolean
  /** The ids that went, versions too, and how many pictures that is. */
  deleted?: string[]
  pictures?: number
  failed?: { id: string; why: 'busy' | 'held'; name: string; seed: string }[]
  binned?: boolean
  undo?: string
  newest?: string | null
  name?: string
  seed?: string
}

export const api = {
  options: () => get<Options>('/options'),
  library: () => get<{ sheets: Sheet[]; tray: Picture[]; keep?: number; pinned?: string }>('/library'),
  /** The batch that stays in sight in Results, and is never thrown away by the limit; '' for none. */
  pinSheet: (sheet: string) => inTurn('pin', () => post<{ pinned: string; sheets: Sheet[] }>('/library/pin', { sheet })),
  watching: () => get<WatchTold>('/watching'),
  /** How many pictures are in a folder; refused when it may not be watched. */
  watchLook: (folder: string) => post<{ pictures: number }>('/watching/look', { folder }),
  watchBegin: (asked: { folder: string; old: boolean; how?: FinishHow | null; prompt?: string; model?: string; look?: WatchLook }) => post<WatchTold>('/watching/begin', asked),
  watchDo: (what: 'pause' | 'resume' | 'retry' | 'end') => post<WatchTold>(`/watching/${what}`, {}),
  runs: () => get<RunsTold>('/runs'),
  runPlan: (ask: RunAsk) => post<RunPlan>('/runs/plan', ask),
  /** The same `key` is the same order, however often it is sent. */
  runStart: (key: string, ask: RunAsk) => post<RunsTold>('/runs/start', { key, ...ask }),
  runAccept: (run: string, ids: string[], steps: PipelineSteps) => post<RunsTold>('/runs/accept', { run, ids, steps }),
  runDo: (what: 'stop' | 'go' | 'leave' | 'retry' | 'back' | 'cancel', run: string, ids: string[] = []) => post<RunsTold>(`/runs/${what}`, { run, ids }),
  pipelines: () => get<PipelinesTold>('/pipelines'),
  pipelineDo: (what: 'save' | 'rename' | 'pin' | 'delete' | 'restore', asked: object) => post<PipelinesTold>(`/pipelines/${what}`, asked),
  jobs: () => get<{ jobs: Job[]; model?: string }>('/jobs'),
  /** How the picture being made looks; only {seq} when nothing changed since `seen`. */
  live: (seen: number) => get<LiveWork | { seq: number }>(`/live?seen=${seen}`),
  liveSkip: (unit: number, place: number) => post<{ skipped: boolean }>('/live/skip', { unit, place }),
  /** early: shown at half of its steps, where the host can (options.early). */
  sheet: (request: SheetRequest, early = false, turbo = false) => post<{ job: Job; sheet: string }>('/sheet', { request, early, turbo }),
  /** A sheet varied along one to three axes, every picture with the same seed; with `sheet` and
   * `places` ([x, y, z] each), only those pictures, into that sheet. */
  matrix: (asked: { request: SheetRequest; x: unknown; y: unknown; z: unknown; sheet?: string; places?: number[][] }) =>
    post<{ job: Job; sheet: string; seed: Seed }>('/matrix', asked),
  /** One picture of each model or merge on one seed, as one batch. */
  beside: (request: SheetRequest, of: { label: string; model: string; merge?: MergeRecipe }[]) => post<{ job: Job; sheet: string; seed: Seed }>('/matrix/beside', { request, of }),
  /** A sheet of pictures like one that is there. */
  like: (id: string, strength: number, count: number, early = false, turbo = false, batch = 1) =>
    post<{ job: Job; sheet: string }>('/sheet', { like: { id, strength, count, batch }, early, turbo }),
  /** Turbo (TensorRT): whether the engine has it, and what it does for a sheet of `request`. */
  turbo: (request: SheetRequest | null) => post<TurboState>('/turbo/for', request ? { request } : {}),
  turboInstall: () => post<{ job?: Job; installed?: boolean }>('/turbo/install', {}),
  ggufInstall: () => post<{ job?: Job; installed?: boolean }>('/gguf/install', {}),
  /** `again`: one finished or fixed already, from the version before its first Hires fix. */
  finish: (ids: string[], how: FinishHow, turbo = false, again = false) => post<{ job: Job }>('/finish', { ids, how, turbo, ...(again && { again }) }),
  /** Keep how pictures are finished with no finish: a reload and a new start bring it back. */
  finishSettings: (how: FinishHow) => postKept<{ finish: FinishHow }>('/finish/settings', { how }),
  /** Every picture of a folder on the host's machine, taken in as one sheet and finished. A
   * refusal throws an error whose `skipped` holds the files it named. */
  finishFolder: async (folder: string, how: FinishHow, prompt: string) => {
    const response = await fetch(`${BASE}/finish/folder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder, how, prompt }),
    })
    let body: { error?: string; skipped?: string[]; job?: Job; sheet?: string; pictures?: number } = {}
    try {
      body = readJson(await response.text()) as typeof body
    } catch {
      // not JSON: the status text has to do
    }
    if (!response.ok) throw Object.assign(new Error(body.error || `${response.status} ${response.statusText}`), { skipped: body.skipped ?? [] })
    return body as { job: Job; sheet: string; pictures: number; skipped: string[] }
  },
  /** Booru tags read off a dropped file, or off a picture of the library. */
  tagsOf: (from: Blob | { id: string }) =>
    fetch(from instanceof Blob ? `${BASE}/tags` : `${BASE}/tags?id=${encodeURIComponent(from.id)}`, {
      method: 'POST',
      body: from instanceof Blob ? from : '',
    }).then((response) => unwrap<{ rating: string; words: string }>(response)),
  /** The booru tags offered while the words are typed: the tagger's list and the data folder's tags/*.csv. */
  tagList: () => get<{ tags: [string, number, number, string][]; sources: string[]; folder: string }>('/tags/list'),
  fontCatalog: (query: Record<string, string>, signal?: AbortSignal) =>
    fetch(`${BASE}/fonts/catalog?${new URLSearchParams(query)}`, { signal }).then((response) => unwrap<{ fonts: CatalogFont[]; total: number; licences: string[] }>(response)),
  /** `unlicensed`: also when the text of its licence cannot be fetched. */
  fetchFont: (id: string, unlicensed = false) => post<{ family: string; folder: string; jobs: CivitaiDownload[] }>('/fonts/download', { id, ...(unlicensed ? { unlicensed } : {}) }),
  hdriCatalog: (query: { q: string; category: string }, signal?: AbortSignal) =>
    fetch(`${BASE}/hdri/catalog?${new URLSearchParams(query)}`, { signal }).then((response) => unwrap<{ hdris: HdriItem[]; total: number }>(response)),
  fetchHdri: (id: string, resolution: string) => post<CivitaiDownload>('/hdri/download', { id, resolution }),
  hdriList: () => get<{ hdris: { id: string; resolution: string; file: string }[] }>('/hdri/list'),
  hdriUrl: (file: string) => `${BASE}/hdri/file?name=${encodeURIComponent(file)}`,
  openverseSearch: (query: { q: string; page: string; licence: string }, signal?: AbortSignal) =>
    fetch(`${BASE}/openverse/search?${new URLSearchParams(query)}`, { signal }).then((response) =>
      unwrap<{ pictures: OpenversePicture[]; page: number; pages: number; count: number }>(response),
    ),
  /** A found picture's thumbnail; `attempt` above 0 asks anew. */
  openverseThumb: (id: string, attempt = 0) => `${BASE}/openverse/thumb?id=${id}${attempt ? `&again=${attempt}` : ''}`,
  openverseTake: (id: string) => post<{ card: ReferenceCard; cards: ReferenceCard[] }>('/openverse/take', { id }),
  tagRefresh: () => get<TagRefresh>('/tags/refresh'),
  startTagRefresh: (most: number) => post<TagRefresh>('/tags/refresh', { most }),
  cancelTagRefresh: () => post<{ cancelled: boolean }>('/tags/refresh/cancel', {}),
  /** The editors on this machine, when the page is on it; from another machine none. */
  editors: () => post<{ local: boolean; editors: { id: string; name: string }[]; chosen: string; folder: string }>('/edits/editors', {}),
  /** A version opened in another program; what is saved there comes back as a new version. */
  editOpen: (id: string, editor: string) => post<{ file: string; editor: string; draft: string }>('/edits/open', { id, editor }),
  /** How many edits came back, and the newest version of a picture made elsewhere. */
  editsState: (draft: string) => get<{ changes: number; newest: string }>(`/edits/state?id=${encodeURIComponent(draft)}`),
  /** A file edited elsewhere, dropped on a version: kept as the picture's newest version. */
  editTake: (id: string, file: Blob) =>
    fetch(`${BASE}/edits/take?id=${encodeURIComponent(id)}`, { method: 'POST', body: file }).then((response) =>
      unwrap<{ picture: Picture; tray: Picture[] }>(response),
    ),
  /** Short words written out by TIPO: more tags after tags, sentences carried on. */
  writeOut: (body: { words: string; negative: string; width: number; height: number; seed: Seed; model?: string }) =>
    post<{ text: string; added: string; model: string; seed: Seed }>('/words/write-out', body),
  /** A dropped file, or a picture of the library, described in sentences by a captioner. */
  describe: (from: Blob | { id: string }, captioner?: string) => {
    const query = new URLSearchParams()
    if (!(from instanceof Blob)) query.set('id', from.id)
    if (captioner) query.set('captioner', captioner)
    return fetch(`${BASE}/describe${query.size ? `?${query}` : ''}`, { method: 'POST', body: from instanceof Blob ? from : '' }).then((response) =>
      unwrap<{ text: string; captioner: string; device: string }>(response),
    )
  },
  /** The whole picture drawn again with new words, as variants. */
  /** `size` "model": worked on at about the model's own size and brought back to the picture's. */
  redraw: (body: { id: string; prompt: string; strength: number; count: number; seed: Seed; size?: 'model' | 'full' }) => post<{ job: Job }>('/fix/redraw', body),
  /** A tool of Fix an add-on brings, on the picked picture `id`: its variants come as Repaint's. */
  fixAddon: (body: { id: string; tool: string; settings: Record<string, unknown>; words: string; strokes: Stroke[]; count: number; seed: Seed }) =>
    post<{ job: Job }>('/fix/addon', body),
  /** The picture changed as the words say, by an edit model (FLUX.2 Klein, Qwen-Image-Edit, FLUX.1 Kontext): variants, as Redraw's. */
  instruct: (body: { id: string; words: string; model: string; count: number; seed: Seed; references?: string[]; each?: string[]; outfit?: Outfit; tool?: 'colour' | 'light' }) =>
    post<{ job: Job }>('/fix/instruct', body),
  /** The views of a character sheet, each with the words Change tells an edit model for it. */
  characterViews: () => get<{ views: { key: string; label: string; words: string }[] }>('/character/views'),
  /** These views (Change's variants) laid side by side as a character sheet (with `palette` its colours under them), a picture of its own, picked; the tray as it is then. */
  characterSheet: (ids: string[], palette: boolean) => post<{ picture: Picture; tray: Picture[] }>('/character/sheet', { ids, palette }),
  /** Mark a card a favourite, or take the mark off. */
  presets: () => get<{ presets: CardPreset[] }>('/cards/presets'),
  /** `back`: Undo, as it was, with the styles whose pack is away. */
  savePreset: (body: { name: string; note: string; cards: CardRef[]; replace: boolean; back?: boolean }) => post<{ name: string; count: number }>('/cards/presets/save', body),
  renamePreset: (name: string, to: string) => post<{ name: string }>('/cards/presets/rename', { name, to }),
  deletePreset: (name: string) => post<{ name: string; note: string; cards: CardRef[] }>('/cards/presets/delete', { name }),
  usePreset: (name: string) => post<{ name: string }>('/cards/presets/used', { name }),
  importPresets: (presets: unknown) => post<{ added: number; leftOut: number }>('/cards/presets/import', { presets }),
  favouriteCard: (source: string, name: string, favourite: boolean) =>
    post<{ source: string; name: string; favourite: boolean }>('/cards/favourite', { source, name, favourite }),
  cancel: (job: string) => post<{ job: Job }>('/jobs/cancel', { job }),
  /** Those of them that still wait are taken out; the answer names them. */
  dropWaiting: (waiting: string[]) => post<{ jobs: Job[] }>('/jobs/cancel', { waiting }),
  /** The same mark for many at once: `marked` are those still here. */
  markAll: (ids: string[], changes: Partial<Pick<Picture, 'picked' | 'rejected'>>) => post<{ marked: string[]; sheets: Sheet[]; tray: Picture[] }>('/mark', { ids, ...changes }),
  mark: (id: string, changes: Partial<Pick<Picture, 'picked' | 'rejected' | 'station'>>) =>
    post<{ picture?: Picture; cleared?: boolean; sheets?: Sheet[]; tray: Picture[] }>('/mark', { id, ...changes }),
  /** What a picture file says of how it was made; nothing is written. */
  readPicture: (file: Blob, name: string) =>
    fetch(`${BASE}/picture/read?name=${encodeURIComponent(name)}`, { method: 'POST', body: file }).then((response) => unwrap<FileRead>(response)),
  /** A picture from outside into the library without touching the form: a sheet of one, or into `sheet`. */
  addToLibrary: (file: Blob, name: string, sheet = '') =>
    fetch(`${BASE}/import?name=${encodeURIComponent(name)}${sheet ? `&sheet=${encodeURIComponent(sheet)}` : ''}`, { method: 'POST', body: file }).then((response) =>
      // `unknown`: the names of a sampler and a schedule that are not here, kept as the file has them.
      unwrap<{ picture: Picture; request: SheetRequest; read: boolean; unknown?: string[] }>(response),
    ),
  /** Keep what the Fix station made of a picked picture. */
  /** `from`: the version the tool was opened on. `model`: another checkpoint than the picture's own it was made with. */
  keep: (session: string, id: string, tool: FixTool, from: string, model = '') =>
    post<{ picture: Picture; tray: Picture[] }>('/fix/keep', { session, id, tool, from, ...(model ? { model } : {}) }),
  versions: (id: string) => get<{ draft: string; versions: Version[] }>(`/picture/versions?id=${encodeURIComponent(id)}`),
  /** What the QR code in a picture says; null where none can be read.
   * `drawn` false: its QR guide was a shape, not a code. */
  pictureQr: (id: string) => get<{ text: string | null; drawn: boolean }>(`/picture/qr?id=${encodeURIComponent(id)}`),
  /** Keep a lettered comic page of the Letter station: a new picture in the tray. */
  keepPage: (session: string, name: string, page?: { project: string; number: number }) =>
    post<{ picture: Picture; tray: Picture[] }>('/letter/page/keep', { session, name, page }),
  /** Variants of a picked picture with a painted spot repainted by a description. */
  repaint: (body: {
    id: string
    strokes: Stroke[]
    colours?: Stroke[]
    prompt: string
    strength: number
    count: number
    soft?: boolean
    /** How wide the soft edge is, in pixels. */
    blur?: number
    inpaint?: boolean
    /** The spot is a hand: more of the picture is shown around it. */
    hand?: boolean
    turbo?: boolean
    take?: boolean
    /** The LoRAs the picture was made with go on in the spot. */
    loras?: boolean
    /** A reference card whose face is put on in the spot. */
    face?: string
    /** Which part of the card is the face; not given: the one found on it. */
    face_box?: Box
    /** A mask from /fix/mask, as it came. */
    mask?: string
    /** Another checkpoint than the picture's own, for this repair alone. */
    model?: string
  }) => post<{ job: Job }>('/fix/repaint', body),
  /** A mask of a thing on a picked picture: by clicks on it (SAM) or by what the host's detectors find. */
  mask: (body: { id: string; points?: { x: number; y: number; on: boolean }[]; find?: Finds }) =>
    post<{ mask: string; score?: number; found?: number; model: string }>('/fix/mask', body),
  /** The hands and faces of a picture, each by itself. `session`: as Anatomy has it open. */
  places: (body: { id: string; session?: string }) => post<{ places: Place[] }>('/fix/places', body),
  /** A picked picture with its background taken away, as a PNG with alpha. */
  cutout: async (id: string): Promise<Blob> => {
    const response = await fetch(BASE + '/fix/cutout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) })
    if (!response.ok) await unwrap(response)
    return response.blob()
  },
  /** Pictures laid on a canvas made into a picture of its own, picked; the tray as it is then. */
  collage: (body: {
    width: number
    height: number
    background: { colour: string } | { id: string }
    pieces: { id: string; x: number; y: number; width: number; cut: boolean; flip: boolean }[]
  }) => post<{ picture: Picture; tray: Picture[]; cut: boolean }>('/collage', body),
  /** The templates of mock-ups, the app's own and those of the add-ons that are on. */
  /** The Merge station: the blocks of a checkpoint, a merge saved, a LoRA taken out (jobs). */
  mergeBlocks: (model: string) => get<{ blocks: string[] }>(`/merge/blocks?model=${encodeURIComponent(model)}`),
  /** What is known before a merge or an extraction is written: files, room, the name. */
  mergeAbout: (models: string[], kind: 'checkpoints' | 'loras', name: string, folder: string, loras: string[] = []) => post<MergeAbout>('/merge/about', { models, kind, name, folder, loras }),
  mergeSave: (merge: MergeRecipe, name: string, folder: string, precision: string) => post<{ job: Job; file: string }>('/merge/save', { merge, name, folder, precision }),
  mergeExtract: (tuned: string, base: string, rank: number, name: string, folder: string) =>
    post<{ job: Job; file: string }>('/merge/extract', { tuned, base, rank, name, folder }),
  mockups: () => get<{ templates: MockupTemplate[] }>('/mockups'),
  mockupThumbUrl: (template: string) => `${BASE}/mockups/thumb?id=${encodeURIComponent(template)}`,
  /** A picture put on a template, as a PNG as large as the template. */
  /** `lacking`: the letters of `text` a font has none for, by its name. */
  exportFonts: (text = '') => get<{ fonts: string[]; lacking?: Record<string, string> }>(`/export/fonts${text ? `?${new URLSearchParams({ text })}` : ''}`),
  exportMarks: () => get<{ marks: string[] }>('/export/marks'),
  exportMarkAdd: async (name: string, file: Blob) => {
    const response = await fetch(`${BASE}/export/marks?${new URLSearchParams({ name })}`, { method: 'POST', body: file })
    return unwrap<{ name: string; marks: string[] }>(response)
  },
  exportMarkDelete: (name: string) => post<{ marks: string[] }>('/export/marks/delete', { name }),
  /** The picture as it would be exported, small, and the size it would have. */
  exportPreview: async (id: string, settings: unknown, signal?: AbortSignal): Promise<{ blob: Blob; size: string }> => {
    const response = await fetch(BASE + '/export/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, settings }), signal })
    if (!response.ok) await unwrap(response)
    return { blob: await response.blob(), size: response.headers.get('x-nyxd-size') ?? '' }
  },
  exportNames: (body: { ids: string[]; settings: unknown; to: 'download' | 'folder'; folder?: string }) => post<{ names: string[]; numbered: number }>('/export/names', body),
  exportStart: (body: { ids: string[]; settings: unknown; to: 'download' | 'folder'; folder?: string }) => post<{ run: ExportRun }>('/export/start', body),
  exportRun: (id: string) => get<{ run: ExportRun }>(`/export/run/${id}`),
  exportCancel: (id: string) => post<object>(`/export/run/${id}/cancel`, {}),
  exportShow: (id: string) => post<object>(`/export/run/${id}/show`, {}),
  exportFileUrl: (id: string) => `${BASE}/export/run/${id}/file`,
  mockup: async (id: string, template: string): Promise<Blob> => {
    const response = await fetch(BASE + '/mockup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, template }) })
    if (!response.ok) await unwrap(response)
    return response.blob()
  },
  /** Variants of a picked picture on a larger canvas, the new margins drawn by the model. */
  extend: (body: {
    id: string
    sides: { left: number; right: number; top: number; bottom: number }
    prompt: string
    strength: number
    count: number
    inpaint?: boolean
    turbo?: boolean
    loras?: boolean
  }) => post<{ job: Job }>('/fix/extend', body),
  /** What the model is shown of a card by a guide's preprocessor, as a picture; `signal` drops a request no longer wanted. */
  guidePreview: (guide: Pick<Guide, 'ref' | 'type' | 'preprocessor' | 'resolution' | 'settings'>, signal?: AbortSignal) => {
    const query = new URLSearchParams({
      ref: guide.ref,
      type: guide.type,
      preprocessor: guide.preprocessor,
      resolution: String(guide.resolution),
      settings: JSON.stringify(guide.settings ?? {}),
    })
    return fetch(`${BASE}/controls/preview?${query}`, { signal }).then(async (response) => {
      if (!response.ok) await unwrap(response)
      return response.blob()
    })
  },
  /** A variant chosen: it takes the place of the picked picture in the tray. */
  /** An older version put on top as the newest one, as a copy; `made` is false when it is the newest already. */
  makeCurrent: (id: string) => post<{ picture: Picture; made: boolean; tray: Picture[] }>('/picture/current', { id }),
  promote: (id: string, variant: string) => post<{ picture: Picture; tray: Picture[] }>('/fix/promote', { id, variant }),
  /** Adjust: the version `source` with the stack on it at `long` on its longer side, as a JPEG. */
  adjustPreview: async (source: string, stack: unknown, long: number, signal?: AbortSignal) => {
    const response = await fetch(`${BASE}/adjust/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source, stack, long }),
      signal,
    })
    if (!response.ok) await unwrap(response)
    return response.blob()
  },
  /** A small looping film of Motion's move (video/mp4), as an object URL the caller revokes. */
  motionPreview: async (id: string, source: string, motion: unknown) => {
    const response = await fetch(BASE + '/motion/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, source, motion }) })
    if (!response.ok) return unwrap<string>(response) // throws with the server's reason
    return URL.createObjectURL(await response.blob())
  },
  /** Warp's picture with the pins where they are dragged, small (image/png), as an object URL the caller revokes. */
  warpPreview: async (id: string, source: string, warp: unknown, signal?: AbortSignal) => {
    const response = await fetch(BASE + '/warp/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, source, warp }), signal })
    if (!response.ok) return unwrap<string>(response) // throws with the server's reason
    return URL.createObjectURL(await response.blob())
  },
  /** The version lit by Light, small (image/png), as an object URL the caller revokes. */
  relightPreview: async (id: string, source: string, light: unknown, signal?: AbortSignal) => {
    const response = await fetch(BASE + '/relight/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, source, light }), signal })
    if (!response.ok) return unwrap<string>(response) // throws with the server's reason
    return URL.createObjectURL(await response.blob())
  },
  /** The version lit at full size, kept as a new version of the tray picture. */
  relightKeep: (id: string, source: string, light: unknown) => post<{ picture: Picture; tray: Picture[] }>('/relight/keep', { id, source, light }),
  /** The words that tell an edit model to finish a light. */
  relightWords: (light: unknown) => post<{ words: string; short: string }>('/relight/words', { light }),
  /** Warp at full size, kept as a new version of the tray picture. */
  warpKeep: (id: string, source: string, warp: unknown) => post<{ picture: Picture; tray: Picture[] }>('/warp/keep', { id, source, warp }),
  /** A small looping film through Warp's poses and back (video/mp4), as an object URL the caller revokes. */
  warpFilm: async (id: string, source: string, warp: unknown) => {
    const response = await fetch(BASE + '/warp/film', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, source, warp }) })
    if (!response.ok) return unwrap<string>(response) // throws with the server's reason
    return URL.createObjectURL(await response.blob())
  },
  /** Warp's film at its size, kept as a film of its own (the Video station shows it). */
  warpFilmKeep: (id: string, source: string, warp: unknown) => post<{ picture: Picture }>('/warp/film/keep', { id, source, warp }),
  /** Motion's film at its size, kept as a film of its own (the Video station shows it). */
  motionKeep: (id: string, source: string, motion: unknown) => post<{ picture: Picture }>('/motion/keep', { id, source, motion }),
  /** A variant Repaint made of the version (the eyes closed or looking aside) kept as its eyes' frame for Motion. */
  motionEyes: (id: string, source: string, variant: string, which: 'closed' | 'aside') =>
    post<{ which: string; source: string }>('/motion/eyes', { id, source, variant, which }),
  /** Which eyes' frames the version has. */
  motionEyesMade: (id: string, source: string) => post<{ closed: boolean; aside: boolean }>('/motion/eyes/made', { id, source }),
  /** Pixel art of the version `source`, a PNG at its small size (one pixel a block). */
  pixelPreview: async (id: string, source: string, pixel: unknown, signal?: AbortSignal) => {
    const response = await fetch(`${BASE}/pixel/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, source, pixel }), signal })
    if (!response.ok) await unwrap(response)
    return response.blob()
  },
  pixelKeep: (id: string, source: string, pixel: unknown) => post<{ picture: Picture; tray: Picture[] }>('/pixel/keep', { id, source, pixel }),
  /** The version `source` retouched by the strokes, a PNG. */
  retouchPreview: async (id: string, source: string, retouch: unknown, signal?: AbortSignal) => {
    const response = await fetch(`${BASE}/retouch/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, source, retouch }), signal })
    if (!response.ok) await unwrap(response)
    return response.blob()
  },
  retouchKeep: (id: string, source: string, retouch: unknown) => post<{ picture: Picture; tray: Picture[] }>('/retouch/keep', { id, source, retouch }),
  /** The version `source` coloured by a model and mixed by the strength, a PNG. */
  colourPreview: async (id: string, source: string, colour: unknown, signal?: AbortSignal) => {
    const response = await fetch(`${BASE}/colour/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, source, colour }), signal })
    if (!response.ok) await unwrap(response)
    return response.blob()
  },
  colourKeep: (id: string, source: string, colour: unknown) => post<{ picture: Picture; tray: Picture[] }>('/colour/keep', { id, source, colour }),
  frameKeep: (id: string, source: string, frame: unknown) => post<{ picture: Picture; tray: Picture[] }>('/frame/keep', { id, source, frame }),
  /** A crop of the ratio (width / height as [w, h]) on the subject, in shares of the straightened picture. */
  frameFit: (source: string, frame: unknown, ratio: [number, number]) =>
    post<{ crop: [number, number, number, number]; by: 'body' | 'figure' | 'face' | 'saliency' }>('/frame/fit', { source, frame, ratio }),
  adjustKeep: (id: string, source: string, stack: unknown, look = '') =>
    post<{ picture: Picture; tray: Picture[] }>('/adjust/keep', { id, source, stack, look }),
  /** The depth of the version `source`, worked out once and kept: a grey PNG in base64, near bright. */
  adjustDepth: (source: string) => post<{ map: string }>('/adjust/depth', { source }),
  /** Where depth of field should focus at first: on the subject the engine finds, or what stands out. */
  adjustFocus: (source: string) => post<{ focus: [number, number]; by: string }>('/adjust/focus', { source }),
  adjustAutoLevels: (source: string) => post<{ channels: Record<string, Record<string, number>> }>('/adjust/auto-levels', { source }),
  adjustNeutral: (source: string, stack: unknown, x: number, y: number) => post<{ temperature: number; tint: number }>('/adjust/neutral', { source, stack, x, y }),
  looks: () => get<{ looks: Look[] }>('/adjust/looks'),
  lookSave: (name: string, stack: unknown) => post<{ looks: Look[] }>('/adjust/looks/save', { name, stack }),
  lookRename: (name: string, to: string) => post<{ looks: Look[] }>('/adjust/looks/rename', { name, to }),
  lookDelete: (name: string) => post<{ looks: Look[]; deleted: Look }>('/adjust/looks/delete', { name }),
  lookRestore: (look: Look) => post<{ looks: Look[] }>('/adjust/looks/restore', { look }),
  adjustEvery: (look: { name: string; stack: unknown }) => post<{ job: Job }>('/adjust/every', { look }),
  /** A look on every picture of a folder on the host's machine: one new sheet. */
  adjustFolder: async (folder: string, look: { name: string; stack: unknown }) => {
    const response = await fetch(`${BASE}/adjust/folder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder, look }),
    })
    let body: { error?: string; skipped?: string[]; job?: Job; sheet?: string; pictures?: number } = {}
    try {
      body = readJson(await response.text()) as typeof body
    } catch {
      // not JSON: the status text has to do
    }
    if (!response.ok) throw Object.assign(new Error(body.error || `${response.status} ${response.statusText}`), { skipped: body.skipped ?? [] })
    return body as { job: Job; sheet: string; pictures: number; skipped: string[] }
  },
  /** What of a version's Adjust can be copied to others: steps of its colour and its grain. */
  adjustHolds: (from: string) => post<{ holds: { colour: string[]; grain: string[]; left: number } }>('/adjust/copy', { from }),
  /** The stack another version would get, and what it is put on. */
  adjustCopyLook: (from: string, to: string, parts: string[]) => post<{ source: string; stack: unknown }>('/adjust/copy', { from, to, parts, look: true }),
  /** Copies them: a new version of the other picture, '' when it has them already. */
  adjustCopy: (from: string, to: string, parts: string[]) => post<{ version: string }>('/adjust/copy', { from, to, parts }),
  adjustCopyUndo: (versions: string[]) => post<{ taken: number; left: number }>('/adjust/copy/undo', { versions }),
  adjustTakeBack: (job: string) => post<{ taken: number; left: number; tray: Picture[] }>('/adjust/take-back', { job }),
  /** The LUTs taken in; one taken in from a .cube file; deleted, and put back. */
  luts: () => get<{ luts: Lut[] }>('/adjust/luts'),
  lutAdd: (file: Blob, name: string) =>
    fetch(`${BASE}/adjust/luts/add?name=${encodeURIComponent(name)}`, { method: 'POST', body: file }).then((response) =>
      unwrap<{ lut: Lut; already: boolean; luts: Lut[] }>(response),
    ),
  /** The colours of a picture as Adjust's colour_match step takes them: of one in the library, or of a file. */
  colours: (id: string) => post<ColourStats>('/adjust/colours', { id }),
  coloursOfFile: (file: Blob, name: string) =>
    fetch(`${BASE}/adjust/colours/file?name=${encodeURIComponent(name)}`, { method: 'POST', body: file }).then((response) => unwrap<ColourStats>(response)),
  lutDelete: (id: string) => post<{ deleted: Lut; luts: Lut[] }>('/adjust/luts/delete', { id }),
  lutRestore: (id: string) => post<{ lut: Lut; luts: Lut[] }>('/adjust/luts/restore', { id }),
  /** The reference cards, and the ways this host can follow one. */
  /** The themes made by others, and the folder a theme of one's own goes into. */
  themes: () => get<{ themes: Theme[]; folder: string }>('/themes'),
  /** The languages the page can be in besides English, and the folder a translation of one's own goes into. */
  languages: () => get<{ languages: Language[]; folder: string }>('/locales'),
  references: (model = '') => inTurn('references', () => get<{ cards: ReferenceCard[]; ways: RefWay[] }>(`/references${model ? `?model=${encodeURIComponent(model)}` : ''}`)),
  addReference: (file: Blob, name: string) =>
    inTurn('references', () => fetch(`${BASE}/references/add?name=${encodeURIComponent(name)}`, { method: 'POST', body: file }).then((response) =>
      unwrap<{ card: ReferenceCard; cards: ReferenceCard[] }>(response),
    )),
  /** A QR code of the text kept as a reference card, for a QR guide. */
  referenceQr: (text: string) => inTurn('references', () => post<{ card: ReferenceCard; cards: ReferenceCard[] }>('/references/qr', { text })),
  /** A picture of the library kept as a reference card. */
  referenceFrom: (id: string) => inTurn('references', () => post<{ card: ReferenceCard; cards: ReferenceCard[] }>('/references/from', { id })),
  deleteReference: (id: string) => inTurn('references', () => post<{ cards: ReferenceCard[] }>('/references/delete', { id })),
  /** The faces on a reference card, the largest first. */
  referenceFaces: (id: string) => get<{ faces: Box[]; detector: boolean }>(`/references/faces?ref=${encodeURIComponent(id)}`),
  referenceUrl: (id: string, size: 'thumb' | 'full') => `${BASE}/reference/${id}/${size}`,
  /** Regions made from the figures of a Pose reference: the map at a quarter
   * of the frame, how many parts, the bones at half the frame (PNG, base64) and maybe a note. */
  regionsFromPose: (ref: string, width: number, height: number) =>
    post<{ map: string; figures: number; skeleton: string; note?: string }>('/regions/from-pose', { ref, width, height }),
  /** The figures of a Pose reference in a frame of this size, to set its pose by hand. */
  poseRead: (ref: string, width: number, height: number) =>
    post<{ figures: PoseFigure[]; width: number; height: number; note?: string }>('/pose/read', { ref, width, height }),
  /** Keep a pose set by hand as a reference card of its own. */
  poseSave: (figures: PoseFigure[], width: number, height: number, name: string) =>
    post<{ card: ReferenceCard; cards: ReferenceCard[] }>('/pose/save', { figures, width, height, name }),
  recipes: () => inTurn('recipes', () => get<{ recipes: Recipe[] }>('/recipes')),
  /** Keep the way of working the page has now as a recipe. */
  saveRecipe: (body: { name: string; note: string; request: SheetRequest; finish: FinishHow | null; axes: { x: AxisForm; y: AxisForm; z: AxisForm } | null; parts?: RecipePart[]; id?: string }) =>
    inTurn('recipes', () => post<{ recipe: Recipe; recipes: Recipe[] }>('/recipes/save', body)),
  /** `accept`: files that are taken by their name from now on, whatever their contents. */
  recipeModel: (id: string, from: string, to: string, accept?: { kind: string; name: string }[]) => inTurn('recipes', () => post<{ recipes: Recipe[] }>('/recipes/model', { id, from, to, accept })),
  copyRecipe: (id: string, name: string) => inTurn('recipes', () => post<{ recipe: Recipe; recipes: Recipe[] }>('/recipes/copy', { id, name })),
  /** What a recipe file holds; nothing is kept. */
  readRecipe: (file: Blob) => fetch(`${BASE}/recipes/read`, { method: 'POST', body: file }).then((response) => unwrap<RecipeRead>(response)),
  /** Where the files of a recipe stand; `read` compares those that may be the ones it names, `stop` lets go. */
  recipeFiles: (body: { recipe: Recipe; read?: true | { kind: string; name: string }[]; stop?: true | { kind: string; name: string }[]; again?: true }) =>
    post<{ files: RecipeFile[] }>('/recipes/files', body),
  /** Sends Civitai the sha256 of a recipe's files: only on the user's press. */
  findRecipeFiles: (hashes: string[]) => post<{ found: Record<string, RecipeFound> }>('/recipes/find', { hashes }),
  recipeExampleUrl: (id: string) => `${BASE}/recipes/${id}/example`,
  /** What the file of a recipe would hold; with `save` it is made and waits under `token`. */
  handout: (body: { id: string; parts?: RecipePart[]; note?: string; example?: (HandoutExample & { adult?: boolean }) | null; inputs?: { for: string; at: number }[]; pages?: unknown[]; read?: boolean; stop?: boolean; save?: boolean }) =>
    post<Handout>('/recipes/handout', body),
  handoutExample: (file: Blob) => fetch(`${BASE}/recipes/example`, { method: 'POST', body: file }).then((response) => unwrap<{ token: string; width: number; height: number; size: number }>(response)),
  handoutUrl: (token: string) => `${BASE}/recipes/handout/${token}`,
  /** A recipe of how a picture was made. */
  recipeFrom: (id: string, note?: string) => inTurn('recipes', () => post<{ recipe: Recipe; recipes: Recipe[] }>('/recipes/from', { id, note })),
  /** A recipe made ready for this host; `notes` say what of it this host does not have. */
  useRecipe: (id: string, parts?: RecipePart[]) =>
    post<{ recipe: Recipe; request: SheetRequest; finish: FinishHow | null; axes: Recipe['axes'] | null; notes: string[] }>('/recipes/use', { id, parts }),
  renameRecipe: (id: string, name: string, note: string) => inTurn('recipes', () => post<{ recipes: Recipe[] }>('/recipes/rename', { id, name, note })),
  deleteRecipe: (id: string) => inTurn('recipes', () => post<{ recipes: Recipe[] }>('/recipes/delete', { id })),
  importRecipe: (file: Blob) =>
    inTurn('recipes', () => fetch(`${BASE}/recipes/import`, { method: 'POST', body: file }).then((response) => unwrap<{ recipe: Recipe; recipes: Recipe[] }>(response))),
  setSetup: (setup: Setup | null) => inTurn('setups', () => postKept<{ setup: Setup | null }>('/setup', { setup })),
  setups: () => inTurn('setups', () => get<{ setups: SavedSetup[] }>('/setups')),
  saveSetup: (setup: Setup) => inTurn('setups', () => post<{ saved: SavedSetup; setups: SavedSetup[] }>('/setups/save', { setup })),
  useSetup: (id: string) => inTurn('setups', () => post<{ setup: Setup }>('/setups/use', { id })),
  renameSetup: (id: string, name: string, note: string) => inTurn('setups', () => post<{ setups: SavedSetup[] }>('/setups/rename', { id, name, note })),
  deleteSetup: (id: string) => inTurn('setups', () => post<{ setups: SavedSetup[] }>('/setups/delete', { id })),
  importSetup: (file: Blob) =>
    inTurn('setups', () => fetch(`${BASE}/setups/import`, { method: 'POST', body: file }).then((response) => unwrap<{ saved: SavedSetup; setups: SavedSetup[] }>(response))),
  setupFileUrl: (id: string) => `${BASE}/setups/${id}/file`,
  stats: (query: { since?: number | null; until?: number | null; model?: string; models?: string[]; source?: string } = {}) => {
    const asked = new URLSearchParams(Object.entries(query).filter(([, value]) => value).map(([key, value]) => [key, Array.isArray(value) ? value.join('\n') : String(value)]))
    return get<Stats>(`/stats${asked.size ? `?${asked}` : ''}`)
  },
  searchLibrary: (query: LibraryQuery) => post<LibraryFound>('/library/search', query),
  /** The ids of all a search finds, the newest version of each picked one. */
  libraryIds: (query: LibraryQuery) => post<{ ids: string[]; total: number; /** The pictures themselves, in the same order. */ drafts: string[]; /** Places of the imported. */ imported: number[] }>('/library/search', { ...query, ids: true }),
  /** One video, sound or 3D model deleted. `ask`: what the user should know before; asked again with `sure`. */
  deleteMade: (id: string, sure: boolean, forever: boolean, lost: boolean, since?: number) => post<Deleted>('/library/delete', { id, sure, forever, lost, since }),
  /** Pictures deleted, each with its versions, or `alone` the version named. `look`: only asked about. `forever`: for
   * good, where the bin does not take them. `since`: the `rev` of the question answered. `undo`: of the part before, so that all have one Undo. */
  deletePictures: (what: { ids: string[]; alone?: boolean; look?: boolean; sure?: boolean; forever?: boolean; lost?: boolean; since?: number; undo?: string }) => post<Deleted>('/library/delete', what),
  restoreMade: (undo: string) => post<{ restored: string[] }>('/library/restore', { undo }),
  /** The data of imported pictures read anew: a look at these, or at all; then what it found written. */
  reread: (ids?: string[]) => post<Rereading>('/library/reread', ids ? { ids } : {}),
  rereading: () => get<Rereading>('/library/reread'),
  rereadWrite: (run: string) => post<Rereading>('/library/reread/write', { run }),
  rereadStop: () => post<Rereading>('/library/reread/stop', {}),
  rereadBack: (run: string) => post<{ back: number }>('/library/reread/back', { run }),
  /** The library put back from a copy, and the pictures it does not have since. */
  restored: () => get<Restored>('/library/restored'),
  restoredSeen: () => post<Record<string, never>>('/library/restored/seen', {}),
  restoredStop: () => post<Restored>('/library/restored/stop', {}),
  restoredReturn: () => post<Restored>('/library/restored/return', {}),
  /** Open the data folder on the host's machine: only from that machine, and only where the host allows it. */
  openFolder: () => post<Record<string, never>>('/folder/open', {}),
  /** One of the data folder's own: made first when there is none. */
  openNamedFolder: (which: 'themes' | 'tags' | 'fonts' | 'locales') => post<Record<string, never>>(`/folder/open/${which}`, {}),
  importTheme: (file: File) =>
    fetch(`${BASE}/themes/import?${new URLSearchParams({ name: file.name })}`, { method: 'POST', body: file }).then((response) => unwrap<{ theme: Theme | null }>(response)),
  tagSources: () => get<{ sources: TagSource[]; folder: string }>('/tags/sources'),
  switchTagSource: (source: TagSource, on: boolean) => post<{ ok: true }>('/tags/sources/switch', { name: source.name, tagger: source.tagger, on }),
  /** The list whose tags are offered before the others', or none. */
  firstTagSource: (source: TagSource | null) => post<{ ok: true }>('/tags/sources/first', { name: source?.name ?? null, tagger: source?.tagger ?? false }),
  addTagSource: (file: File) =>
    fetch(`${BASE}/tags/sources/add?${new URLSearchParams({ name: file.name })}`, { method: 'POST', body: file }).then((response) => unwrap<{ name: string; tags: number }>(response)),
  /** A small cut of a font, of one script, to show its name in. */
  fontSampleUrl: (id: string, subset: string, cut?: FontCut) => `${BASE}/fonts/sample?${new URLSearchParams({ id, subset, ...(cut ? { weight: String(cut[0]), style: cut[1] } : {}) })}`,
  /** The weights and styles a family really has. */
  fontCuts: (id: string) => get<{ cuts: FontCut[] }>(`/fonts/cuts?${new URLSearchParams({ id })}`),
  /** Add-ons: the folders of data here, which are on, and what is in each. */
  addons: () => get<{ addons: Addon[] }>('/addons'),
  /** A .zip of an add-on, unpacked and checked; nothing is in until confirmAddon(token). */
  stageAddon: (file: Blob) =>
    fetch(`${BASE}/addons/stage`, { method: 'POST', body: file }).then((response) =>
      unwrap<{ token: string; addon: Addon; replaces: string | null }>(response),
    ),
  confirmAddon: (token: string, trust = false) => post<{ addon: Addon; addons: Addon[] }>('/addons/confirm', { token, trust }),
  cancelAddon: (token: string) => post<{ addons: Addon[] }>('/addons/cancel', { token }),
  switchAddon: (id: string, on: boolean, trust = false) => post<{ addons: Addon[] }>('/addons/switch', { id, on, trust }),
  removeAddon: (id: string) => post<{ gone: boolean; addons: Addon[] }>('/addons/remove', { id }),
  openAddonsFolder: () => post<Record<string, never>>('/addons/folder', {}),
  /** A file of a station's page, served only while its add-on is on and trusted. */
  addonPageUrl: (id: string, name: string, path: string) =>
    `${BASE}/addons/${encodeURIComponent(id)}/station/${encodeURIComponent(name)}/${path.split('/').map(encodeURIComponent).join('/')}`,
  addonCoverUrl: (id: string, version: string) => `${BASE}/addons/${encodeURIComponent(id)}/cover?v=${encodeURIComponent(version)}`,
  /** The packs of cards with their categories. */
  /** `together`: the different styles of all packs, a style several packs have counted once. */
  cards: () => get<{ packs: Pack[]; total: number; together: { total: number; categories: Pack['categories'] } }>('/cards'),
  /** `within`: among all packs, the pack a category is narrowed to, by its name. */
  findCards: (source: string, category: string, query: string, offset: number, favourites = false, within: Record<string, string> = {}, named = false, shut: string[] = []) =>
    get<{ total: number; offset: number; cards: Card[]; groups: CardGroup[] }>(
      `/cards/find?view=1&source=${encodeURIComponent(source)}&category=${encodeURIComponent(category)}&q=${encodeURIComponent(query)}&offset=${offset}${favourites ? '&favourites=1' : ''}${named ? '&named=1' : ''}${Object.keys(within).length ? `&within=${encodeURIComponent(JSON.stringify(within))}` : ''}${shut.length ? `&shut=${encodeURIComponent(JSON.stringify(shut))}` : ''}`,
    ),
  /** The picture a card's tile shows; `pv` changes the address when the picture changes. */
  cardPictureUrl: (card: CardRef & { pictureFrom?: string }, pv?: number) =>
    `${BASE}/cards/picture?source=${encodeURIComponent(card.pictureFrom ?? card.source)}&name=${encodeURIComponent(card.name)}&v=${pv ?? 0}`,
  madeWith: (card: CardRef) =>
    get<{ pictures: MadeWith[] }>(`/cards/made-with?source=${encodeURIComponent(card.source)}&name=${encodeURIComponent(card.name)}`),
  choosePicture: (card: CardRef, picture: string) => post<{ card: CardShows }>('/cards/picture/choose', { ...card, picture }),
  /** A picture file as a card's own picture. */
  setPictureFile: (card: CardRef, file: Blob) =>
    fetch(`${BASE}/cards/picture/file?source=${encodeURIComponent(card.source)}&name=${encodeURIComponent(card.name)}`, { method: 'POST', body: file }).then((response) => unwrap<{ card: CardShows }>(response)),
  useStyleGridPicture: (card: CardRef) => post<{ removed: string[]; card: CardShows }>('/cards/picture/use-style-grid', card),
  removePicture: (card: CardRef) => post<{ removed: string; card: CardShows }>('/cards/picture/remove', card),
  undoPicture: () => post<{ put: string[]; card: CardShows }>('/cards/picture/undo', {}),
  pictureSettings: (model: string) => get<CardPictureSettings>(`/cards/pictures/settings?model=${encodeURIComponent(model)}`),
  makePictures: (body: {
    cards: CardRef[]
    base: string
    negative: string
    seed: Seed
    /** The run's label: a category, a pack, `Favourites` or `“<words>”`. */
    label: string
    model: CardPictureModel | null
    request: SheetRequest
  }) => post<{ job: Job }>('/cards/pictures/make', body),
  aboutPictures: (cards: CardRef[]) => post<{ cards: CardMarkInfo[] }>('/cards/pictures/about', { cards }),
  hidePicture: (card: CardRef) => post<{ card: CardShows }>('/cards/picture/hide', card),
  showPicture: (card: CardRef) => post<{ card: CardShows }>('/cards/picture/show', card),
  /** What a text and cards give together, to show before a sheet is asked for. */
  compose: (prompt: string, negative: string, cards: CardRef[]) => post<Composed>('/cards/compose', { prompt, negative, cards, conflicts: true }),
  /** The words of styles, to be written into the fields; those no pack has are left out. */
  cardWords: (cards: CardRef[]) => post<{ used: (CardRef & { prompt: string; negative: string })[] }>('/cards/compose', { cards: cards.map(({ source, name }) => ({ source, name })), words: true }).then((answer) => answer.used),
  /** A style of the user's own: a new one, or with `name` the one changed. */
  saveOwnStyle: (style: { name?: string; title: string; category: string; prompt: string; negative: string; description: string }) => post<{ card: Card }>('/cards/own/save', style),
  /** Deleted; the answer puts it back. */
  deleteOwnStyle: (name: string) => post<{ cells: string[]; at: number }>('/cards/own/delete', { name }),
  restoreOwnStyle: (gone: { cells: string[]; at: number }) => post<{ card: Card }>('/cards/own/save', gone),
  /** A CSV copied into the styles folder; `already` when a pack of the same content is there. */
  addPack: (file: File) =>
    fetch(`${BASE}/cards/packs/add?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file }).then((response) => unwrap<{ source: string; count: number; already: boolean }>(response)),
  /** Put aside into styles/removed, not deleted. */
  removePack: (source: string) => post<{ source: string }>('/cards/packs/remove', { source }),
  /** A picture shown half-way (early) has an address of its own, so the whole one is loaded anew once it is there. */
  imageUrl: (id: string, size: 'thumb' | 'full', early = false) => `${BASE}/image/${id}/${size}${early ? '?early=1' : ''}`,
  /** The same address, asked for to be saved as `name`: the server keeps what the file is of. */
  toSave: (url: string, name: string) => `${url}?save=${encodeURIComponent(name)}`,
  savedMaybe: (size: number, name: string) => get<{ maybe: boolean }>(`/saved/find?size=${size}&name=${encodeURIComponent(name)}`),
  savedFind: (file: Blob, name: string) =>
    fetch(`${BASE}/saved/find?name=${encodeURIComponent(name)}`, { method: 'POST', body: file }).then((response) => unwrap<{ saved: SavedFrom | null }>(response)),
  savedKeep: (body: { sha: string; size: number; id: string; name: string; how: string }) => post<{ kept: boolean }>('/saved/keep', body),
  videoUrl: (id: string) => `${BASE}/library/${id}/video`,
  wallpaperUrl: (id: string) => `${BASE}/library/${id}/wallpaper`,
  /** The picture `id` as a Wallpaper Engine scene cut into layers by its depth (a zip); the depth
   *  is worked out first when it is not kept yet. */
  sceneWallpaper: async (id: string) => {
    const response = await fetch(`${BASE}/library/${id}/scene-wallpaper`)
    if (!response.ok) await unwrap(response)
    return response.blob()
  },
  gifUrl: (id: string) => `${BASE}/library/${id}/gif`,
  /** A seamless loop of a film, kept beside it on its sheet. */
  videoLoop: (id: string, settings: LoopSettings) => post<{ film: Picture }>('/video/loop', { id, loop: settings }),
  videos: () => get<{ sheets: Sheet[]; keep: number }>('/videos'),
  webmUrl: (id: string) => `${BASE}/library/${id}/webm`,
  /** The film editor's edit as a small film to look at: an object URL of the MP4. */
  editPreview: async (edit: FilmEdit) => {
    const response = await fetch(BASE + '/video/edit/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ edit }) })
    if (!response.ok) return unwrap<string>(response) // throws with the server's reason
    return URL.createObjectURL(await response.blob())
  },
  /** The edit's music over the time of its film: how loud it is and what its effect does, in equal steps. */
  editMusic: (edit: FilmEdit) => post<MusicSeen>('/video/edit/music', { edit }),
  /** The film written as a GIF or a WebM, to be fetched at `madeFilmUrl`; `take`: a token, as with `addFilm`. */
  makeFilmFile: (body: { id: string; as: 'gif' | 'webm'; take: string; save: string }, signal: AbortSignal) => post<Record<string, never>>('/videos/made', body, { signal }),
  madeFilmUrl: (take: string) => `${BASE}/videos/made/${take}`,
  /** The edit at its size, kept as a new film of the library. */
  editFilm: (edit: FilmEdit) => post<{ film: Picture }>('/video/edit', { edit }),
  makeVideo: (body: VideoAsked) => post<{ job: Job; sheet: string }>('/video', body),
  finishVideo: (id: string) => post<{ job: Job }>('/video/finish', { id }),
  videoFrame: (id: string, at: number) => post<{ picture: Picture }>('/video/frame', { id, at }),
  videoSound: (id: string, sound: string) => post<{ film: Picture }>('/video/sound', { id, sound }),
  enlargeVideo: (id: string, scale: number, model: string) => post<{ job: Job; sheet: string }>('/video/upscale', { id, scale, model }),
  smoothVideo: (id: string, times: number, slow: boolean) => post<{ job: Job; sheet: string }>('/video/smooth', { id, times, slow }),
  /** Fix's Face: what it still needs here ("" when it can run), a film of a face from outside, a run. */
  portraitState: () => get<{ missing: string }>('/portrait'),
  /** A video of one's own kept as a film of the library, its first `seconds` when given; `take`: a token
   *  to ask how far it is and to stop it by. `short`: the seconds that could be read of a damaged one. */
  addFilm: (file: Blob, name: string, { take = '', seconds, signal }: { take?: string; seconds?: number; signal?: AbortSignal } = {}) =>
    fetch(`${BASE}/videos/import?name=${encodeURIComponent(name)}&take=${take}${seconds ? `&seconds=${seconds}` : ''}`, { method: 'POST', body: file, signal })
      .then((response) => unwrap<{ film: Picture; short: number | null }>(response)),
  filmComing: (take: string) => get<{ copied: number; written: number }>(`/videos/import?take=${take}`),
  /** `late`: it is among the videos already. */
  stopFilm: (take: string) => post<{ late?: boolean }>('/videos/import/stop', { take }),
  makePortrait: (body: { id: string; source: string; film: string; strength: number; sound: boolean }) =>
    post<{ job: Job; sheet: string }>('/portrait', body),
  soundUrl: (id: string) => `${BASE}/library/${id}/sound`,
  /** A sound file of one's own (or a film's sound) kept as a sound of the library, on a sheet of its own. */
  addSound: (file: Blob, name: string) =>
    fetch(`${BASE}/sounds/import?name=${encodeURIComponent(name)}`, { method: 'POST', body: file }).then((response) => unwrap<{ sound: Picture }>(response)),
  sounds: () => get<{ sheets: Sheet[]; keep: number }>('/sounds'),
  /** What is said in a sound or a film of the library, as lines with their times. */
  wordsIn: (id: string) => post<{ text: string; language: string; lines: SaidLine[]; upTo?: number }>('/audio/words', { id }),
  makeAudio: (body: AudioAsked) => post<{ job: Job; sheet: string }>('/audio', body),
  meshUrl: (id: string) => `${BASE}/library/${id}/mesh`,
  meshes: () => get<{ sheets: Sheet[]; keep: number }>('/meshes'),
  makeMesh: (body: MeshAsked) => post<{ job: Job; sheet: string }>('/mesh', body),
  /** The host's models of a kind, with what their files say and NyxDiffusion's own note. */
  /** Changes whenever a file of any kind of model came, went or was written. */
  modelsRev: () => get<{ rev: string }>('/models/rev'),
  /** One or several models into the Recycle Bin. `ask`: what has to be known before; `sure` answers the first, `forever` the second. */
  deleteModels: (kind: ModelKind, entries: ModelEntry[], sure: boolean, forever: boolean) =>
    post<{ ask?: { loaded?: string[]; folders?: string[]; forever?: string[]; bytes?: number }; deleted?: string[]; left?: string[]; binned?: boolean; undo?: string }>('/models/delete', {
      kind, files: entries.map((entry) => entry.file), paths: Object.fromEntries(entries.map((entry) => [entry.file, entry.path])), sure, forever,
    }),
  restoreModels: (undo: string) => post<Record<string, never>>('/models/restore', { undo }),
  modelFolders: () => get<ModelFolders>('/models/folders'),
  lookModelFolder: (folder: string) => post<ModelFoldersLook>('/models/folders/look', { folder }),
  addModelFolder: (folder: string, kind: string) => post<{ folder: string; models: number }>('/models/folders/add', { folder, kind }),
  revealModel: ({ kind, file, path }: ModelEntry) => post<Record<string, never>>('/models/reveal', { kind, file, path }),
  models: (kind: ModelKind, query: { q?: string; favourites?: boolean; sort?: string } = {}) => {
    const params = new URLSearchParams({ kind })
    if (query.q) params.set('q', query.q)
    if (query.favourites) params.set('favourites', '1')
    if (query.sort) params.set('sort', query.sort)
    return get<{ kind: ModelKind; models: ModelEntry[] }>(`/models?${params}`)
  },
  modelPictureUrl: (kind: ModelKind, file: string) => `${BASE}/models/${kind}/picture?file=${encodeURIComponent(file)}`,
  /** Keep a picture as the preview of a model that has none. */
  setModelPreview: (kind: ModelKind, file: string, picture: Blob) =>
    fetch(`${BASE}/models/${kind}/preview?file=${encodeURIComponent(file)}`, { method: 'POST', body: picture }).then((response) => unwrap<{ picture: true }>(response)),
  /** Change NyxDiffusion's own note on a model; null takes a field away. */
  modelNote: (kind: ModelKind, file: string, changes: { [key in keyof ModelNote]?: ModelNote[key] | null }) =>
    post<{ kind: ModelKind; file: string; mine: ModelNote }>('/models/note', { kind, file, ...changes }),
  /** Civitai's models by the station's filters; a pasted link answers with that model and `link`. */
  civitaiSearch: (query: Record<string, string>, signal?: AbortSignal) =>
    fetch(`${BASE}/civitai/search?${new URLSearchParams(query)}`, { signal }).then((response) =>
      unwrap<{ items: CivitaiItem[]; next: string | null; link?: { model: number; version?: number } }>(response),
    ),
  civitaiModel: (id: number, signal?: AbortSignal) =>
    fetch(`${BASE}/civitai/model?id=${id}`, { signal }).then((response) => unwrap<CivitaiModel>(response)),
  /** `replace`: the model here whose place it takes; that one goes to the bin once the new one is whole, or stays where no bin takes it. */
  /** With `sha256` it is the version's file of that hash and no other. */
  civitaiDownload: (version: number, file: number, folder: string, replace?: { kind: ModelKind; file: string }, sha256?: string) =>
    post<CivitaiDownload>('/civitai/download', { version, file, folder, ...(replace && { replace }), ...(sha256 && { sha256 }) }),
  civitaiEnums: () => get<{ types: string[]; bases: string[] }>('/civitai/enums'),
  civitaiAccount: () => get<SiteAccount>('/civitai/account'),
  /** Put what Civitai knows beside up to 20 models, only where it is missing. */
  civitaiFill: (kind: ModelKind, files: string[]) =>
    post<{ filled: string[]; failed: { file: string; error: string }[]; unknown: number; reading?: number }>('/civitai/fill', { kind, files }),
  civitaiDownloads: () => get<{ jobs: CivitaiDownload[]; wanted?: KitId[] }>('/civitai/downloads'),
  civitaiCancel: (id: string) => post<{ cancelled: boolean }>('/civitai/downloads/cancel', { id }),
  civitaiKey: () => get<CivitaiKey>('/civitai/key'),
  setCivitaiKey: (key: string) => post<CivitaiKey>('/civitai/key', { key }),
  /** Sends the sha256 of the installed models of a kind to Civitai: only on the user's press. */
  civitaiInstalled: (kind: ModelKind) => post<{ kind: ModelKind; models: CivitaiInstalled[]; reading?: number; bin?: boolean }>('/civitai/installed', { kind }),
  /** Hugging Face's repositories by words, a filter and an order; `next` asks for the next page. */
  hfSearch: (query: Record<string, string>, signal?: AbortSignal) =>
    fetch(`${BASE}/hf/search?${new URLSearchParams(query)}`, { signal }).then((response) => unwrap<{ models: HubItem[]; next: string | null }>(response)),
  hfModel: (id: string, signal?: AbortSignal) =>
    fetch(`${BASE}/hf/model?id=${encodeURIComponent(id)}`, { signal }).then((response) => unwrap<HubModel>(response)),
  hfDownload: (id: string, path: string, kind: HubKind, folder = '') => post<CivitaiDownload>('/hf/download', { id, path, kind, folder }),
  /** What the engine runs on. */
  about: () => get<EngineAbout>('/about'),
  storage: () => get<StorageState>('/storage'),
  keepBatches: (batches: number) => post<{ keep: number }>('/storage/keep', { batches }),
  /** `files`: how many were shown before the user said yes. */
  /** `kept`: small copies left, for the picture they are of is damaged. */
  deleteStorage: ({ id, files, stamp }: StoragePart) => post<{ freed: number; left: number; first: string | null; kept: number }>('/storage/delete', { id, files, stamp }),
  /** Parts that can be made again, together, each with the files that were shown; `changed`: left as they are, for another number is there now. */
  clearStorage: (parts: Partial<Record<StoragePart['id'], number>>) => post<{ freed: number; left: number; first: string | null; kept: number; changed: string[] }>('/storage/clear', { parts }),
  openStorage: (id: StoragePart['id'] | 'diffusion_models') => post<Record<string, never>>('/storage/open', { id }),
  transfer: () => get<{ found: string[]; connected: string[] }>('/transfer'),
  transferLook: (folder: string) => post<TransferLook>('/transfer/look', { folder }),
  transferTake: (folder: string, parts: TransferPart[]) => post<Partial<Record<TransferPart, number>> & { leftOut: number }>('/transfer/take', { folder, parts }),
  transferDisconnect: (folder: string) => post<Record<string, never>>('/transfer/disconnect', { folder }),
  kits: () => get<{ kits: Kit[]; free: number | null; memory?: number; ram?: number }>('/kits'),
  installKit: (id: KitId, from?: 'modelscope') => post<{ jobs: CivitaiDownload[] }>('/kits/install', { id, from }),
  /** Several sets together: counted, fetched, stopped with what came kept, given up. */
  planKits: (ids: KitId[]) => post<KitPlan>('/kits/plan', { ids }),
  installKits: (ids: KitId[]) => post<{ jobs: CivitaiDownload[]; refused: { id: KitId; error: string }[] }>('/kits/install', { ids }),
  stopKits: (ids: KitId[]) => post<{ stopped: number }>('/kits/stop', { ids }),
  forgetKits: (ids: KitId[]) => post<{ stopped: number }>('/kits/forget', { ids }),
  checkKit: (id: KitId) => post<{ files: { name: string; state: 'whole' | 'broken' | 'own' }[] }>('/kits/check', { id }),
  mendKit: (id: KitId) => post<{ deleted: number; bytes: number }>('/kits/mend', { id }),
  /** `ask`: the bin does not take them; `forever` answers it. `undo`: for `restoreModels`. */
  removeKit: (id: KitId, paths: string[], forever: boolean) =>
    post<{ ask?: { forever: string[]; bytes: number }; deleted?: number; bytes?: number; binned?: boolean; left?: string[]; undo?: string }>('/kits/remove', { id, paths, forever }),
  openKitFolder: (id: KitId) => post<Record<string, never>>('/kits/folder', { id }),
  hfFilters: () => get<{ purposes: HubFilter[]; libraries: HubFilter[]; licenses: HubFilter[] }>('/hf/filters'),
  hfAccount: () => get<SiteAccount>('/hf/account'),
  hfKey: () => get<CivitaiKey>('/hf/key'),
  setHfKey: (key: string) => post<CivitaiKey>('/hf/key', { key }),
  /** The kept keys that cannot be read here. */
  lostKeys: () => get<{ lost: ('civitai' | 'huggingface' | 'proxy')[] }>('/keys/lost'),
  proxy: () => get<ProxyState>('/proxy'),
  /** Without `password` the one kept stays, for the same proxy and name. */
  setProxy: (body: { mode: ProxyMode; address?: string; name?: string; password?: string }) => post<ProxyState>('/proxy', body),
  checkProxy: () => post<{ ok: boolean; error?: string }>('/proxy/check', {}),
  draftPreview: (body: { ids: string[]; title: string; detail: string; tags: string[]; words: boolean }) =>
    post<DraftPreview>('/civitai/post/preview', body),
  draftPost: (body: { ids: string[]; title: string; detail: string; tags: string[]; words: boolean; token: string }) =>
    post<{ id: number | string; url: string; pictures: number; published: boolean }>('/civitai/post', body),
}
