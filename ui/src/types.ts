import type { Needs } from '@/lib/keyAsk'
import type { Seed } from './lib/seeds'

/** What a sheet of pictures is asked with. */
/** How a seamless loop is made from a film (POST /video/loop). */
/** A film of the film editor (server cutting.rs): films of the library trimmed, sped up or slowed, joined by cuts or crossfades. */
export interface EditClip {
  id: string
  /** The trim, in seconds of the film. */
  from: number
  to: number
  /** 0.25 to 4. */
  speed: number
  /** Seconds of the crossfade from the clip before; 0 is a cut. */
  fade: number
  /** Its name on the line, by which its titles know it: one film may be there twice. */
  key?: string
}

export interface EditTitle {
  text: string
  /** Seconds of the edited film. */
  from: number
  to: number
  place: 'top' | 'middle' | 'bottom'
  size: 'small' | 'medium' | 'large'
  /** Written down from the speech of the clips, and written anew with it. */
  said?: boolean
  /** One of those changed by hand: it stays, and nothing is written over it anew. */
  mended?: boolean
  /** The clip it lies over, and where: `at` in seconds of the clip's own film, `lasts` too for a line of speech,
   * else in seconds of the edited film. `from` and `to` are worked out from it when the clips change. */
  on?: { clip: string; at: number; lasts: number }
  /** What it lay over is cut off now: it is not in the film, and comes back with that part. */
  out?: boolean
}

/** What the picture does to the music: comes nearer, gets lighter, parts its red and blue. */
export interface MusicEffect {
  kind: 'zoom' | 'flash' | 'split'
  follows: 'beat' | 'loudness'
  /** 0 to 1. */
  strength: number
}

/** The music over the time of the film, in equal steps (server sound_drive.rs, `Seen`). */
export interface MusicSeen {
  wave: number[]
  /** Empty without an effect, or when it is to follow a beat and none is clear. */
  drive: number[]
  tempo: number | null
}

export interface FilmEdit {
  clips: EditClip[]
  /** A sound of the Audio station: volume 0 to 2, fade-out in seconds. */
  music: { id: string; volume: number; fade: number; effect?: MusicEffect } | null
  /** Whether the films' own sound is kept. */
  sound: boolean
  titles: EditTitle[]
  shape: 'film' | '16:9' | '9:16' | '1:1'
  fit: 'crop' | 'bars'
}

export interface LoopSettings {
  how: 'blend' | 'bounce'
  blend: number
  trim: boolean
}

export interface SheetRequest {
  /** The recipe the form was set from: the pictures it makes are shown on the recipe's card. */
  recipe?: string
  prompt: string
  negative: string
  width: number
  height: number
  steps: number
  cfg: number
  sampler: string
  scheduler: string
  /** -1: a new one each time. */
  seed: Seed
  /** A second noise mixed into the seed's, by its share (0 to 1) and with its seed (A1111's Variation seed); both or neither. */
  variation?: number
  subseed?: Seed
  /** Of a picture made "more like" one with variations: those, [strength, seed] each, mixed in before its own. */
  starts?: [number, Seed][]
  count: number
  /** Pictures made together in one pass, where `options.batch.can`; absent: one at a time. */
  batch?: number
  /** The text encoder's layer, counted from the last (A1111's Clip skip); 0: the model's own. */
  clipSkip?: number
  /** The VAE file used in place of the checkpoint's own; '' or absent: its own. */
  vae?: string
  /** The shift of a flow model of `options.sampledAs.shifts`; absent: the model's own. */
  shift?: number
  /** The guidance of a model of `options.sampledAs.guided` (FLUX.1 dev); absent: the model's own. */
  guidance?: number
  /** How an SD 1.x or SDXL checkpoint is sampled (v with zero terminal SNR: 'vz'); absent: as its file says. */
  prediction?: 'eps' | 'v' | 'vz'
  /** The pictures with a transparent background (LayerDiffuse, SDXL): only where options.transparent. */
  transparent?: boolean
  /** The prompt goes to the model as it is, with no caption written of it (options.sampledAs.captioned). */
  asWritten?: boolean
  /** A picture that tiles: its edges wrap round, or with 'across' its left and right only (a 360°
   * panorama). SD 1.5 and SDXL checkpoints. */
  seamless?: boolean | 'across'
  /** '': the checkpoint the host has loaded. */
  model: string
  /** The cards the request is put together from, beside the text; in their order. */
  cards: CardRef[]
  /** The reference cards the pictures follow: three at most, each card once. */
  refs: RefPick[]
  /** The guides (ControlNet units): a reference card followed closely in one way each; up to `controls.max`. */
  controls?: Guide[]
  /** Parts of the frame with words of their own (nyxdiffusion/regions.py `clean()`); none when the frame is one. */
  regions?: Regions
  /** The LoRA tags of the prompt, as chips: the page's own, read from the prompt and written into it. */
  loras?: LoraChip[]
  /** Which pieces of the texts the chips wrote: the page's own (lib/pieces.ts). */
  pieces?: import('@/lib/pieces').Pieces
  /** A second checkpoint the pass goes on with from a share of its steps (0.1 to 0.9). */
  switch?: { model: string; at: number }
  /** A second checkpoint mixed in for this pass only: its share (0.05 to 0.95). */
  mix?: { model: string; ratio: number }
  /** Checkpoints merged for this pass, nothing saved (the Merge station's trial sheet). */
  merge?: MergeRecipe
  /** Sampling options that are on: `true` with every setting its default, else only the changed settings. */
  sampling?: SamplingRequest
}

/** The sampling options of a request, by name (nyxdiffusion/sampling.py `clean()`). */
export type SamplingRequest = Record<string, true | Record<string, number | boolean | string>>

/** One setting of a sampling option, with the limits the server holds it to. */
export interface SamplingSetting {
  key: string
  label: string
  kind: 'number' | 'bool' | 'choice'
  default: number | boolean | string
  min?: number
  max?: number
  whole?: boolean
  choices?: string[]
}

/** A sampling option as `GET /options` lists it. */
export interface SamplingOption {
  name: string
  label: string
  /** What models it works on: UNet ones, diffusion transformers, or any. */
  models: 'unet' | 'dit' | 'any'
  /** What it cannot go with: bounded regions, or any regions. */
  clash?: 'bound' | 'regions'
  /** It cannot go with a LoRA in a part's words. */
  regionLora?: boolean
  settings: SamplingSetting[]
  /** The name of the add-on it comes from. */
  addon?: string
  /** The model families it works on alone (FAMILIES' keys); absent: as `models` says. */
  families?: string[]
}

/** What a setting or a value means (nyxdiffusion/describe.py). */
export interface Description {
  summary: string
  use?: string
  measured?: string
  /** addon: written by the add-on that brings it, not by NyxDiffusion. */
  source: 'named' | 'parts' | 'unknown' | 'addon'
}

export interface Descriptions {
  fields: Record<string, Description>
  references: Record<string, Description>
  sampling: Record<string, Description>
  axes: Record<string, Description>
  samplers: Record<string, Description>
  schedulers: Record<string, Description>
  upscalers: Record<string, Description>
  detectors: Record<string, Description>
  measuredOn?: string
  tools: Record<string, Record<string, Record<string, Description>>>
}

/** A LoRA of the own words, as a chip. */
export interface LoraChip {
  name: string
  /** The weight; null when the tag has another form, kept in `text` as written. */
  weight: number | null
  /** What stands after the name in a tag of another form: a weight over the steps (`0@0,1@0.5`)
   * or the A1111 text-encoder form (`1:0`). '' for a plain weight. */
  text: string
  /** The trigger words ticked: they go into the words after the tag. */
  triggers: string[]
  /** On some blocks of the model only (`lbw=` of the tag): a preset's name or a list of weights. */
  blocks?: string
  /** Every change of the chip is written to the LoRA's note. */
  keep?: boolean
}

/** What a model file is, as the index of the host's folders says (`GET /models`). */
export interface ModelEntry {
  kind: ModelKind
  name: string
  /** The file inside its folder of the host, as `models/note` takes it. */
  file: string
  /** Where it lies: of two folders with a file of that name, the one that is used. */
  path?: string
  folder: string
  size: number
  modified: number
  picture: boolean
  description: string
  /** The trigger words its sidecar names, at commas. */
  triggers: string
  weight: number | null
  notes: string
  sha256: string
  /** The Civitai model and version its sidecar names, where it says them. */
  civitai?: { model: number | null; version: number } | null
  base: string
  line: string
  /** Of a LoRA for Anima: for how many blocks it was made, 28 (2B) or 40 (2.9B); 0 when its file does not say. */
  blocks?: number | null
  tags: string[]
  title: string
  /** NyxDiffusion's own note on it. */
  mine: ModelNote
  use?: { used: number; picked: number; last: number }
}

export type ModelKind = 'checkpoints' | 'loras' | 'embeddings'

/** What the user keeps on a model (nyxdiffusion/model_notes.py). */
export interface ModelNote {
  favourite?: boolean
  weight?: number
  triggers?: string[]
  note?: string
  defaults?: CheckpointDefaults
}

/** A checkpoint's own settings. */
/** A model no family here is of and ComfyUI's core knows: `what` says what it is where it draws no
 * picture from words; for one that does, the parts found or chosen for it and those in its file. */
export interface OtherModel {
  called: string
  what: string
  encoders?: string[]
  vae?: string
  inside?: string[]
}

export interface CheckpointDefaults {
  steps?: number
  cfg?: number
  guidance?: number
  sampler?: string
  scheduler?: string
  width?: number
  height?: number
  scale?: number
  denoise?: number
  upscaler?: string
  /** The text encoders and the VAE chosen for a model only ComfyUI's core knows. */
  encoders?: string[]
  vae?: string
  /** The line of models it belongs to: NoobAI, Illustrious, Pony, Animagine. */
  line?: string
}

/** The kinds of regions: bands, a 2 × 2 grid, or parts painted by hand. */
export type RegionLayout = 'bands' | 'grid' | 'paint'

/** A frame split into two to four parts, each with words of its own: bands side by side or one
 * above the other, a 2 × 2 grid, or painted parts. */
export interface Regions {
  /** Bands when left out. */
  layout?: RegionLayout
  /** Bands: side by side (true) or one above the other. */
  across: boolean
  /** Bands: one share for each part, in their order: any positive numbers, the page keeps whole
   * percents. A grid: [the left column's share, the top row's share], 0.1 to 0.9. Paint: unused. */
  ratios: number[]
  /** Paint: the map, a grayscale PNG in base64 at a quarter of the request's size (lib/paintmap.ts). */
  map?: string
  /** Each part's cards, by position; left out when no part has any. */
  cards?: CardRef[][]
  /** A picture's parts' words as written, before their cards were put in. */
  own?: { prompts: string[]; negatives: string[] }
  prompts: string[]
  negatives: string[]
  /** 0..2: how firmly each part holds against the whole frame's words inside it. */
  strength: number
  /** 0..10: how strongly the parts are kept apart in the early steps. Not sent for a diffusion transformer. */
  bound?: number
  /** 0..1: for how much of the steps they are kept apart. */
  until?: number
}

/** What the check after a sheet with regions found (nyxdiffusion/region_check.py). */
export interface RegionCheck {
  holds?: boolean
  /** Where each part was read: below the faces found, or its part of the frame. */
  by?: 'faces' | 'regions'
  regions?: {
    /** The part's own words the tagger knows, that no other part and not the whole frame's words have. */
    own: string[]
    /** Those of them seen in the part. */
    found: string[]
    /** Other parts' own words seen in this part. */
    others: string[]
    /** found of own, or null when the part has no words the tagger knows. */
    share: number | null
    /** The faces read in this part. */
    figures: number
    holds: boolean
  }[]
  /** The check could not run. */
  error?: string
}

/** A guide as the server takes it (nyxdiffusion/controls.py): a card followed in one way. */
export interface Guide {
  /** The reference card followed. */
  ref: string
  /** A key of `options.controls.types`. */
  type: string
  /** One of the type's preprocessors, or 'none': the card is the guide as it is. */
  preprocessor: string
  model: string
  weight: number
  start: number
  end: number
  mode: GuideMode
  /** 0: the card's own size. */
  resolution: number
  /** The preprocessor's own settings set by hand; the rest stay its defaults. */
  settings?: Record<string, number>
  /** A card whose white is where the guide acts. */
  mask?: string
}

export type GuideMode = 'balanced' | 'prompt' | 'picture'

/** One of a preprocessor's own settings, as the host gives it. */
export interface GuideSetting {
  name: string
  label: string
  min: number
  max: number
  default: number
  integer?: boolean
}

/** What one kind of guide has on this host. */
export interface GuideKind {
  preprocessors: string[]
  models: string[]
  modes: GuideMode[]
  settings: Record<string, GuideSetting[]>
}

/** A part of a picture: x0, y0, x1, y1 as shares of its sides. */
export type Box = [number, number, number, number]

export type RefKind = 'pose' | 'character' | 'face' | 'style'

/** A reference card in a request: which picture, what of it is followed, and how strongly. */
export interface RefPick {
  id: string
  kind: RefKind
  weight: number
  /** Of a face: which part of the picture it is. */
  box?: Box
  /** Of a character: one of several that take turns, each picture of the batch following one. */
  turn?: true
  /** Of a character: the share of the steps it is followed from; before it the frame is laid out without it. */
  start?: number
}

/** A picture kept to be followed. */
/** A merge of checkpoints (nyxdiffusion/merging.py): A·(1 − r) + B·r, or A + (B − C)·r; a share for
 * each block of the UNet in place of r where given; the text encoder's share; LoRAs baked in. */
/** What the engine says of checkpoints before a merge (web.py answer_merge_about). */
export interface MergeAbout {
  files: Record<string, { size: number; precision: string; v?: boolean | null; loraSizes: Record<string, number> }>
  folder: string
  /** The folders of the models folder it can go to, '' the folder itself. */
  folders?: string[]
  free: number | null
  taken: boolean
  /** The LoRAs whose layers of the text encoder are left out of the file. */
  words?: string[]
}

export interface MergeRecipe {
  a: string
  b: string
  c: string
  method: 'sum' | 'difference'
  ratio: number
  blocks: Record<string, number>
  clip: number
  loras: BakedLora[]
}

/** A LoRA baked into a checkpoint; `made`: which Anima the user says it was made for ('2B' or '2.9B'). */
export interface BakedLora {
  name: string
  weight: number
  made?: string
}

/** The colours of a picture in Lab, as Adjust's colour_match step keeps them. */
export interface ColourStats {
  name: string
  mean: [number, number, number]
  spread: [number, number, number]
}

/** A template of mock-ups: `from` is the add-on it comes from, '' for the app's own. */
export interface MockupTemplate {
  id: string
  name: string
  width: number
  height: number
  from: string
}

export interface ReferenceCard {
  id: string
  name: string
  width: number
  height: number
  created: number
  /** The picture of the library it was kept from. */
  from?: string
  /** A pose set by hand, whose skeleton the card's picture is. */
  pose?: { figures: PoseFigure[]; width: number; height: number }
  /** A picture found on Openverse: where it came from, who made it, its licence. */
  source?: OpenverseSource
}

/** Who made a picture found on Openverse, under which licence, and where it is. */
export interface OpenverseSource {
  site?: 'Openverse'
  id: string
  title: string
  creator: string
  creatorUrl: string
  /** cc0, pdm, by, by-sa, by-nc, by-nc-sa, by-nd, by-nc-nd, sampling+ or nc-sampling+. */
  license: string
  licenseVersion: string
  licenseUrl: string
  /** The picture's page on its own site. */
  landing: string
  attribution: string
  provider: string
  url: string
  width: number | null
  height: number | null
}

/** A result of GET /openverse/search. */
export interface OpenversePicture extends OpenverseSource {
  thumbnail: string
}

/** A point of a pose in shares of the frame, or a hidden one. */
export type PosePoint = [number, number] | null

/** A figure of a pose (nyxdiffusion/pose_edit.py): OpenPose's 18 points of the body, its hands'
 * 21 points each (or none), the points of its face. */
export interface PoseFigure {
  body: PosePoint[]
  left: PosePoint[]
  right: PosePoint[]
  face: [number, number][]
}

/** A way this host can follow a reference, and what does it there. */
export interface RefWay {
  kind: RefKind
  with: string
  /** false where a reference is read whole: there is nothing to weigh. */
  weight?: boolean
  /** What the model is told of it, after the prompt. */
  words?: string
}

/** A card is known by its pack and its name together: the same name can be in several packs. */
export interface CardRef {
  source: string
  name: string
  /** Its words stand in the texts already: the page wrote them there (lib/pieces.ts). */
  written?: boolean
}

/** One row of a pack of styles. */
export interface Card extends CardRef {
  title: string
  category: string
  description: string
  prompt: string
  negative: string
  /** All packs together: the packs that have this very style (it stands once for all of them),
   *  and those of them it is a favourite in. Absent for a style of one pack. */
  copies?: string[]
  likedIn?: string[]
  /** Its picture is that of the same style in this other pack: it has none of its own. */
  pictureFrom?: string
  /** Marked a favourite (the card lists of /cards/find say it). */
  favourite?: boolean
  /** The picture its tile shows, the first it has: chosen by hand, made for it, Style Grid's; '' none. */
  picture?: CardPictureKind
  /** A version of that picture for its address: it changes when the picture does. */
  pv?: number
  /** The day that picture was made (of the picture chosen, or made for it), ISO. */
  pictureAt?: string
  /** A made picture's model and seed. */
  pictureModel?: string
  pictureSeed?: number
  /** Style Grid has a picture of it too. */
  stylegrid?: boolean
  /** It has a picture made for it, on show or under a chosen one. */
  made?: boolean
  /** Style Grid's picture of it is hidden: it is a name tile unless it has one of its own. */
  hidden?: boolean
}

export type CardPictureKind = '' | 'chosen' | 'made' | 'stylegrid'

/** A picture of the library made with a card (GET /cards/made-with). */
export interface MadeWith {
  id: string
  picked: boolean
  cards: CardRef[]
  /** When it was made, seconds. */
  at: number
}

/** How card pictures are made (GET /cards/pictures/settings). */
export interface CardPictureSettings {
  base: string
  negative: string
  /** The base words were set by a run once. */
  kept: boolean
  seconds: Record<string, number>
  width: number
  height: number
  /** Seconds one picture of that size took last; 0: not measured yet. */
  each: number
  /** The model card pictures are made with, kept apart from the request; null until a run keeps one. */
  model: CardPictureModel | null
  /** The kept checkpoint is not on the host any more. */
  missing: boolean
}

export interface CardPictureModel {
  checkpoint: string
  sampler: string
  scheduler: string
  steps: number
  cfg: number
}

/** What the places that know a card by its pack and name show of it (`/cards/pictures/about`). */
export interface CardMarkInfo extends CardRef {
  pictureFrom?: string
  title: string
  category: string
  picture: CardPictureKind
  pv: number
}

/** A section of a list of styles: a category, with the packs its styles are in. */
export interface CardGroup {
  source: string
  category: string
  count: number
  /** How many have no picture to show. */
  without: number
  packs: { source: string; count: number }[]
}

export interface Pack {
  source: string
  count: number
  categories: { name: string; count: number }[]
}

/** What a text and cards give together. */
export interface Composed {
  prompt: string
  negative: string
  /** Negative tags left out because the prompt has them too. */
  dropped: string[]
  used: Pick<Card, 'source' | 'name' | 'title' | 'category'>[]
  /** The pairs of the styles that a pack says do not go together. */
  conflicts?: [CardRef, CardRef][]
}

/** How a picked picture is finished: enlarged, then gone over by the model. */
export interface FinishHow {
  scale: number
  denoise: number
  upscaler: string
  /** After that, go over the faces, the hands and the like, where the host has detectors. */
  detail: boolean
  /** What was set by hand for the steps of that, by the step's name. */
  steps: Record<string, Partial<DetailStep>>
  /** Which of upscaler, scale and denoise were set by hand; the rest follow the host's own
   * settings (the hires fix of the A1111 family). */
  own?: ('upscaler' | 'scale' | 'denoise')[]
  /** So many steps are run, all of them, as A1111's Hires steps; 0 or absent: a share of the picture's own by the strength. */
  hires_steps?: number
  /** What the model's pass takes from the host besides: steps, CFG, sampler, schedule. */
  /** A picture made with a Pose reference is gone over with that pose followed again. */
  pose?: boolean
  /** The upscaler alone, no pass of the model; details, when on, still run. */
  enlarge_only?: boolean
  /** Go over it in 1024 px tiles (NyxDiffusion's own MultiDiffusion), for a card short of memory. */
  tiles?: boolean
  /** In a finished picture's record: why it was finished the plain way though tiles were asked. */
  tiles_not?: string
  /** In a finished picture's record: the character reference it was made with was followed again, or why not. */
  look?: boolean
  look_not?: string
}

/** One step of going over the details: whether it is done, how sure its detector must be, and how strongly a place is repainted. */
export interface DetailStep {
  on: boolean
  confidence: number
  strength: number
}

/** How the page is laid out (nyxdiffusion/setups.py, lib/layout.ts). */
export interface Setup {
  kind: 'nyxdiffusion-setup'
  version: number
  name: string
  note: string
  created?: number
  /** Every part the page had when the setup was made. */
  known: string[]
  places: Partial<Record<string, { order: string[]; hidden: string[]; columns?: 1 | 2 }>>
  /** The station the page opens on; none: the one it was left on. */
  start?: string
  /** The stations of add-ons pinned to the rail beside their folder, in their order. */
  addonPins?: AddonPin[]
}
/** A station of an add-on pinned to the rail: its add-on's id, its name, and the words it had. */
export interface AddonPin {
  addon: string
  name: string
  label: string
  from: string
}
/** A setup kept by name; "addon": the add-on it comes with. */
export interface SavedSetup extends Setup {
  id: string
  addon?: string
}

/** A step of Adjust an add-on brings, with its settings, as the engine says of it. */
export interface AdjustAddonStep {
  /** `addon:<add-on id>:<name>`, the op of its step in a stack. */
  op: string
  label: string
  description: string
  /** The add-on's name. */
  addon: string
  fields: AddonField[]
}

/** A setting of a step or a tool an add-on brings. */
export type AddonField = { key: string; label: string; kind: 'number' | 'bool' | 'choice'; default: number | boolean | string; min?: number; max?: number; whole?: boolean; choices?: string[] }

/** A tool of Fix an add-on brings (add-ons, stage 4), as the engine says of it. */
export interface FixAddonTool {
  /** `addon:<add-on id>:<name>`: its place in Fix, and what POST /fix/addon is told. */
  tool: `addon:${string}`
  label: string
  description: string
  /** The add-on's name. */
  addon: string
  /** One of a few signs (brush, wand, sparkles, palette, scissors, layers, sun, droplet, grid,
   * shapes), or '' for the sign of an add-on. */
  icon: string
  /** It takes a spot painted with the brush. */
  mask: boolean
  /** It takes words. */
  words: boolean
  /** It runs a pass of the model. */
  model: boolean
  fields: AddonField[]
}

export interface Options {
  host: string
  /** The models run on the processor, with no graphics card. */
  processor?: boolean
  /** How the page is laid out; null: as it always is. */
  setup: Setup | null
  /** Which names ComfyUI has for a sampler or a schedule the A1111 family calls otherwise:
   * {ComfyUI's name: the A1111 name}. Empty until a host of the A1111 family has run on the data folder. */
  names?: { sampler?: Record<string, string>; scheduler?: Record<string, string> }
  /** The checkpoint the host has loaded. */
  model: string
  models: string[]
  /** For the models not made for the usual values of a request: what each of them is made for. */
  modelDefaults: Record<string, { family: string; steps: number; cfg: number; sampler: string; scheduler: string; width: number; height: number; guidance?: number; blocks?: number }>
  /** What differs from the usual values for a checkpoint of no family: the size of one made for a smaller
   * picture than SDXL's, the steps, sampler and schedule its author advises. */
  usualSizes?: Record<string, Partial<Pick<SheetRequest, 'steps' | 'cfg' | 'sampler' | 'scheduler' | 'width' | 'height'>>>
  /** The families whose shift a request can set, with the model's own, those with a guidance of their own, and whether a checkpoint's prediction can be set. */
  sampledAs?: { shifts: Record<string, number>; prediction: boolean; guided?: string[]; captioned?: string[]; /** Families with no use for Schedule type, for a negative prompt, for (word:1.3). */ ownSchedule?: string[]; noNegative?: string[]; noWeights?: string[] }
  /** A checkpoint's own settings from its note, under the host's name for it. */
  checkpointDefaults?: Record<string, CheckpointDefaults>
  /** The models only ComfyUI's core knows, by name, and the text encoder files there are. */
  otherModels?: Record<string, OtherModel>
  textEncoders?: string[]
  /** The line of models each checkpoint belongs to, where its note or its files say it. */
  checkpointLines?: Record<string, string>
  loras: string[]
  /** Other names the host takes for a LoRA in a prompt (the A1111 family's aliases), each to its name in `loras`. */
  loraAliases?: Record<string, string>
  /** Of `loras`, those whose file's name several files have, each to its file from its folder: `style/ink`. */
  loraFiles?: Record<string, string>
  /** What the A1111 family calls this host's samplers and schedules, each to the name here (web.py `_other_names`). */
  otherNames?: { sampler: Record<string, string>; scheduler: Record<string, string> }
  samplers: string[]
  schedulers: string[]
  upscalers: string[]
  /** The VAE files a request can use in place of the checkpoint's own. */
  vaes?: string[]
  /** Whether a sheet can be made with a transparent background: LayerDiffuse's files are on disk. */
  transparent?: boolean
  /** Several pictures in one pass: whether this host can, how many at most, the samplers that may. */
  batch?: { can: boolean; most: number; samplers: string[]; /** Families that make one picture at a time. */ alone?: string[] }
  /** GGUF models: whether this host loads them, and the ones found that wait for the loader. */
  gguf?: { can: boolean; installed?: boolean; download?: string; waiting?: string[]; waiting_video?: string[] }
  /** A LoRA on some blocks only: whether this host can, and the presets with their words. */
  loraBlocks?: { can: boolean; presets: { value: string; label: string }[] }
  /** The Merge station: whether this host merges, the ranks of a LoRA taken out, the folder written to. */
  merge?: { can: boolean; ranks: [number, number]; rank: number; loraWeights: [number, number]; mostLoras: number; folder: string }
  /** The Video station: the video models here and what each family makes (nyxdiffusion/video.py). */
  video?: VideoOptions
  /** The Audio station: the audio models here and what each family takes (nyxdiffusion/audio.py). */
  audio?: AudioOptions
  /** 3D: the 3D models here and what each family takes (nyxdiffusion/mesh.py). */
  mesh?: MeshOptions
  defaults: SheetRequest
  /** The request of the last sheet. */
  settings: SheetRequest
  /** The tagger that reads booru tags off a picture, '' where none is on disk. */
  tagger?: string
  /** The captioners that describe a picture in sentences, the first used; [] where none is on disk. */
  captioners?: string[]
  /** The DDColor files Fix's Colour colours a photo with, the general one first; [] where none is on disk. */
  colour_models?: string[]
  /** The TIPO models that write short words out, the first used; [] where none is on disk. */
  tipo?: string[]
  finish: FinishHow
  /** How pictures are finished with nothing set by hand: the host's own settings, else NyxDiffusion's own. */
  finishBase?: FinishHow
  /** What is gone over after finishing, in this order, and the detector file of each. Empty: this host has none. */
  detail: { name: string; model: string; confidence: number; strength: number; /** So many places of a picture at most. */ most?: number; limits: { confidence: [number, number]; strength: [number, number] } }[]
  limits: Record<string, [number, number]>
  variation: { min: number; max: number; default: number }
  /** The samplers a sheet can be shown at half of its steps with; empty where the host cannot. */
  early?: string[]
  /** Repainting a spot: the strength and the number of variants it starts with, and their limits. */
  repaint: {
    strength: number
    count: number
    limits: { strength: [number, number]; count: [number, number] }
    inpaintModel?: string
    /** How a spot can be made to fit what is around it with each checkpoint (Host.fit_way): by the
     * inpainting ControlNet, by turns of its own at each step, with a ControlNet that is missing, or not at all. */
    fits?: Record<string, FitWay>
    /** Masks without a brush: the SAM model a click uses ('' when none is on disk), and what the host's detectors find. */
    /** cutout: the background removal model ('' when none), for figure and background masks and cut-outs. */
    mask?: { sam: string; finds: Finds[]; cutout?: string }
    /** Taking a thing away: its own strength (0 is the fill alone) and LaMa's file, '' when OpenCV fills. */
    take?: { strength: number; limits: { strength: [number, number] }; lama: string }
    /** A face put on from a reference card: whether the host can, and the strength it starts with. */
    face?: { can: boolean; strength: number }
  }
  /** Redrawing a whole picture with new words: the strength and the number of variants it starts with, and their limits. */
  redraw?: { strength: number; count: number; limits: { strength: [number, number]; count: [number, number] } }
  /** Editing with words: the edit models on disk (FLUX.2 Klein, Qwen-Image-Edit, FLUX.1 Kontext), none when there is none. */
  /** relights: IC-Light files Light can finish with too (an SD 1.5 checkpoint to put them on is there). */
  /** backgrounds: those of relights that light the picture by another picture, its background. */
  instruct?: { count: number; limits: { count: [number, number] }; models: string[]; relights?: string[]; backgrounds?: string[]; references?: number }
  /** Extending the canvas: strength and variants it starts with and their limits; `most` a side in one go, `side` the largest result. */
  extend?: { strength: number; count: number; limits: { strength: [number, number]; count: [number, number] }; most: number; side: number }
  /** The guides this host can follow: the kinds it has a model for, and the limits of a guide. */
  controls?: {
    types: Record<string, GuideKind>
    /** The base each model is made for (`SD 1.5`, `SDXL`, `FLUX.1`), where its file tells. */
    bases?: Record<string, string>
    /** The families that have ControlNets of their own, each with the base of its files. */
    families?: Record<string, string>
    /** What of a unit's settings a model cannot do. */
    without?: Record<string, ('mask' | 'steps')[]>
    /** Where a new unit starts for the models of a base, when not at `defaults`. */
    starts?: Record<string, { weight?: number; end?: number }>
    max: number
    defaults: { weight: number; start: number; end: number; resolution: number; mode: GuideMode }
    limits: Record<'weight' | 'start' | 'end' | 'resolution', [number, number]>
  }
  /** A sheet with axes: how many values an axis may have, and how many pictures the sheet. */
  /** `emotions`: the names the emotions axis knows, in its order. */
  axes: { values: number; cells: number; emotions?: string[] }
  /** The sampling options, in the order they go on the model. */
  sampling?: SamplingOption[]
  /** The steps of Adjust the add-ons that are on bring (add-ons, stage 3). */
  adjustAddons?: AdjustAddonStep[]
  /** The tools of Fix the add-ons that are on bring (add-ons, stage 4). */
  fixAddons?: FixAddonTool[]
  /** The add-ons this start left out and switched off: the last one ended while loading them. */
  stoppedAddons?: string[]
  /** The start of the engine this is of: another after each. */
  startedAs?: string
  /** The wildcard lists for __name__ in the words: their number of entries by name, and the
   * folder the user's own .txt lists go in. Not read: the lists over `mostMB` (`large`), and `more` files
   * past the first `mostFiles`. */
  wildcards?: { folder: string; lists: Record<string, number>; large?: string[]; more?: number; mostFiles?: number; mostMB?: number }
  /** What every setting and every value of the lists means. */
  descriptions?: Descriptions
}

/** What one axis changed for a picture (axes.py `cells`, matrix["set"]). */
export interface AxisChange {
  text?: string
  replace?: [string, string]
  card?: CardRef
  without?: CardRef
  seed?: Seed
  cfg?: number
  guidance?: number
  steps?: number
  sampler?: string
  scheduler?: string
  model?: string
  lora?: [string, number]
  blocks?: [string, string]
  sampling?: { option: string; on: boolean; settings?: Record<string, number> } | null
}

/** Where a picture of a sheet with axes stands, and what the axes are called. */
export interface Matrix {
  x: number
  y: number
  xname: string
  xs: string[]
  /** '' and []: the sheet has one axis. */
  yname: string
  ys: string[]
  /** A card axis's cards, value by value (null: the value that adds nothing). Older sheets have none. */
  xcards?: (CardRef | null)[]
  ycards?: (CardRef | null)[]
  /** The third axis: only on a plot that has one. */
  z?: number
  zname?: string
  zs?: string[]
  zcards?: (CardRef | null)[]
  /** What each axis changed for this picture, in their order. Older sheets have none. */
  set?: AxisChange[]
}

/** An axis as the form holds it. kind: 'none', 'text', 'replace', 'cfg', 'steps', 'sampler'…, or
 * 'cards:CATEGORY' for the chosen cards of a category, one at a time. values: one on each line. */
export interface AxisForm {
  kind: string
  values: string
  /** For 'lora': which LoRA's weight changes. */
  lora?: string
  /** For 'sampling': one option ('one') or several side by side ('several'). */
  which?: 'one' | 'several'
  /** For 'sampling', one option: which option, and which of its number settings. */
  option?: string
  setting?: string
}

/** A way of working kept as one file: the request with its cards whole, how pictures are
 * finished, and the axes of a sheet to compare. */
export interface Recipe {
  id: string
  name: string
  note: string
  created: number
  /** The name of the add-on it comes with: then it is not deleted here. */
  addon?: string
  /** Up to four pictures made from it, picked first, then the newest (ids). */
  pictures?: string[]
  request: Partial<Omit<SheetRequest, 'cards'>> & { cards: Card[] }
  finish?: Partial<FinishHow>
  axes?: { x?: AxisForm; y?: AxisForm; z?: AxisForm }
  /** What it holds; absent: everything (recipes made before there was a choice). */
  parts?: RecipePart[]
  /** The author's example, beside the recipe (`/recipes/{id}/example`). */
  example?: { width: number; height: number; adult?: boolean }
  /** The sha256 of the file it was taken in from. */
  from_file?: string
  /** The files it works with and which of them are here; absent while the engine is away. */
  needs?: RecipeFile[]
}

/** A model file of a recipe, and where it stands on this computer. */
export interface RecipeFile {
  /** `addon`: no file, an add-on whose options it uses, by its ID. */
  kind: 'checkpoint' | 'lora' | 'vae' | 'controlnet' | 'upscaler' | 'addon'
  name: string
  size: number | null
  sha256: string
  page: { site: 'civitai'; model: number; version: number } | { site: 'huggingface'; repo: string; file: string } | null
  /** `unread`: files of its size were not compared; `other`: another file has its name. */
  state: 'here' | 'unread' | 'other' | 'missing' | 'reading'
  /** With `unread`: one has its name too, and it is used. */
  local?: boolean
  /** The file here, where its name is another. */
  as?: string
  byName: boolean
  /** How many files that may be it were not compared. */
  unread: number
  done?: number
  total?: number
  at?: number
  of?: number
}

/** What is taken in place of a file that is missing: another checkpoint, or (without `to`) the
 * one of the same name that is here. */
export interface RecipeChange {
  to?: string
}

/** A recipe file as it was read; nothing of it is kept. */
export interface RecipeRead {
  recipe: Recipe
  /** What of a file of a newer version is not understood; null for one that is known whole. */
  newer: string[] | null
  broken: boolean
  lost: number
  example: { width: number; height: number; size: number; adult?: boolean; picture: string } | null
  inputs: { for: string; at: number; picture: string }[]
}

/** The very file on Civitai, by its sha256. */
export interface RecipeFound {
  model: number
  version: number
  name: string
  file: number | null
  size: number | null
  safe: boolean
}

export type HandoutExample = { own?: true; picture?: string; token?: string }

/** What a recipe's file would hold now. */
export interface Handout {
  name: string
  size: number
  tooLarge: boolean
  reading: boolean
  files: (Pick<RecipeFile, 'kind' | 'name' | 'page' | 'done' | 'total'> & { size?: number; sha256?: string; state: 'ready' | 'reading' | 'unknown' })[]
  inputs: { for: string; at: number; what: string; size: number; picture: string; chosen: boolean }[]
  example: { width: number; height: number; size: number } | null
  /** The categories its words draw styles from at random: they stay in the packs here. */
  random?: string[]
  /** Its wildcard lists, as they are written: their files stay here too. */
  lists?: string[]
  token?: string
}
export type RecipePart = 'prompt' | 'styles' | 'model' | 'settings' | 'seed' | 'finish' | 'axes'

/** How often something was made and how often it was then picked or rejected. */
export interface Tally {
  made: number
  picked: number
  rejected: number
}

/** A search over the library (POST /library/search): what is asked. */
export interface LibraryQuery {
  words?: string
  card?: { source: string; name: string } | null
  model?: string
  /** A family of checkpoints, and the names of its files here: any of them. */
  base?: string
  models?: string[]
  lora?: string
  /** Seconds since 1970: made at or after `since`, before `until`. */
  since?: number | null
  until?: number | null
  mark?: '' | 'picked' | 'rejected' | 'unmarked'
  shape?: string
  /** What it was made by: 'sheet' | 'plot' | 'similar' | 'imported' | 'watched'; 'here': all but the last two. */
  source?: string
  /** 'draft' (nothing made of it) | 'finished' (hires fix) | 'fixed'. */
  stage?: string
  seed?: string
  /** Settings as Statistics shows them. */
  size?: string
  sampler?: string
  scheduler?: string
  steps?: string
  cfg?: string
  /** The time of day it was made at: 'morning' | 'day' | 'evening' | 'night'. */
  time?: string
  sort?: string
  offset?: number
  limit?: number
}

/** How reading the data of imported pictures anew stands (app/server/src/rereading.rs). */
export interface Rereading {
  run: string
  state: '' | 'looking' | 'ready' | 'writing' | 'done' | 'stopped' | 'failed'
  done: number
  total: number
  /** How many would change, and how many of them get each value. */
  change: number
  values: Record<string, number>
  same: number
  /** Those that could not be read, by the reason, and the names of a few. */
  unread: Record<string, number>
  names: string[]
  changed: number
  error: string
  /** How many pictures have former values to go back to. */
  former: number
}

/** The library put back from a daily copy, and the bringing back of what it lost (app/server/src/restored.rs). */
export interface Restored {
  /** The day of the copy, '' when there was none, null when the library was never put back. */
  day: string | null
  seen: boolean
  /** Those on the disk without a record, and how many of them are no pictures. */
  found: number
  others: number
  state: '' | 'returning' | 'done' | 'failed'
  done: number
  total: number
  back: number
  unread: number
  error: string
}

/** What a search over the library found: a page of pictures, the newest first. */
export interface LibraryFound {
  /** Each the picture of its sheet; `final` the newest version made of a picked one, or ''. */
  pictures: (Picture & { final: string; /** The versions made of it, in order. */ made?: string[] })[]
  total: number
  /** How many matched but were thrown away with their old sheets. */
  gone: number
  offset: number
  choices: {
    models: { name: string; count: number }[]
    loras: { name: string; count: number }[]
    cards: { source: string; name: string; title: string; category: string; count: number }[]
    first: number | null
    last: number | null
    sources?: { name: string; count: number }[]
    sizes?: { name: string; count: number }[]
    samplers?: { name: string; count: number }[]
  }
}

export interface Stats {
  pictures: number
  picked: number
  rejected: number
  cards: (Tally & { source: string; name: string; title: string; category: string })[]
  /** By setting; `lora` and `time` ('morning' | 'day' | 'evening' | 'night') among them. */
  settings: Record<string, (Tally & { value: string | number })[]>
  /** The days with pictures, 'YYYY-MM-DD', the oldest first. */
  days?: (Tally & { day: string })[]
  /** The newest picked pictures still there; `final` the newest version of each, or ''. */
  last?: { id: string; final: string; prompt: string }[]
  /** What the whole library has, whatever is counted now. */
  all?: { pictures: number; models: { name: string; count: number }[]; sources: string[] }
  disk?: Disk
}

export type Station = 'pick' | 'fix' | 'letter' | 'done'

export interface Picture {
  id: string
  sheet: string
  created: number
  width: number
  height: number
  /** `prompt` is the whole prompt the picture was made with, the cards' parts included. */
  params: Partial<SheetRequest> & {
    /** The caption the text encoder wrote of the prompt, which the model read (Ideogram 4). */
    caption?: string
    /** What of the prompt was left out or not read, in the server's sentences. */
    unread?: string[]
    /** The model has a schedule of its own: `scheduler` is what the form said, not what was used. */
    ownSchedule?: boolean
    /** A character sheet: the colours laid under its views, `#rrggbb`. */
    palette?: string[]
    /** Speech: the voice in words, the sound it was taken from, and the phrases that did not end by themselves. */
    voice?: string
    sample?: string
    unended?: number
    imported?: string
    matrix?: Matrix
    /** A picture of a row of Merge: its place in it, and what each of the row was made with. */
    compare?: { at: number; labels: string[] }
    /** The words as written, apart from what the cards added; there when the sheet was asked with the form. */
    own?: { prompt: string; negative: string }
    /** The cards its {sg:...} tokens drew for this picture, in the order of the tokens. */
    drawn?: { category: string; name: string; source: string; region?: number }[]
    /** A comic page kept from Letter: where it is saved, to open it again as a page. */
    /** number: null once that page was deleted from its comic. */
    page?: { project: string; number: number | null }
    /** The tool that made this version ('letter' for the Letter station). */
    fixed?: string
    /** A version Adjust made: the version it was graded from and the grade. */
    adjust?: { from: string; stack: unknown }
    /** For a picture made with regions: what the check after the sheet found; none where no tagger was on disk. */
    region_check?: RegionCheck
    /** A finished picture: how it was finished. */
    finish?: Partial<FinishHow>
    /** A film made as a draft with the fast LoRA (its name in lora). */
    fast?: boolean
    /** A film with a sound of the Audio station put on it: that sound. */
    sound_of?: string
    /** A song of the Audio station: its words. */
    lyrics?: string
    /** A 3D model: the picture it was made from. */
    image?: string
    /** A picture taken out of a film: the film and the second. */
    /** A film Motion made from a still: its settings (stations/motion). */
    loop?: LoopSettings
    /** A film made in the film editor: the edit. */
    edit?: FilmEdit
    motion?: { paint?: { how: string; width: number; points: number[][] }[]; move: string; strength: number; focus: number; seconds: number; fps: number; size: number; overlay?: string; amount?: number; place?: string; light?: string; glow?: number; part?: string; swing?: number }
    frame_of?: { id: string; at: number }
    /** A version Warp made: the version it was made from and the warp (stations/warp). */
    warp?: { from: string; warp: unknown }
    /** A film Warp made from poses of the pins (stations/warp). */
    warp_loop?: { seconds: number; fps: number; size: number; poses: number[][][] }
    /** A stretch of a film through keyframes: which film of its sheet, which stretch of how many. */
    keys?: { film: number; part: number; of: number }
    /** A film: its length asked for, and the seconds it took to make. */
    seconds?: number
    took?: number
    /** The steps EasyCache skipped in a film. */
    skipped?: number
    /** The user's own LoRAs of a film as they were put on: the half one went on alone, and how many of its layers fit where not all did. */
    loras_on?: { name: string; weight: number; files: string[]; half?: 'high' | 'low'; missing?: string; layers?: [number, number] }[]
    /** What of another film it follows (Wan VACE), and in how many frames of that one nobody was seen. */
    follow?: FollowWay
    unseen?: number
    /** SCAIL-2: put into the film in place of somebody (true), or moved as they move (false); who that is. */
    replace?: boolean
    who?: string
    /** The film this one carries on from its end (a draft or its finished version). */
    after?: string
    /** A film enlarged by a video upscaler: from which film, how many times, with which model. */
    enlarged?: { from: string; scale: number; model: string }
    /** A film with frames put between its frames: from which film, how many times, slowed or not, with which model. */
    smoothed?: { from: string; times: number; slow: boolean; model: string }
    /** A film made by Fix's Face: the picture (and its version) whose face moves as the film's does. */
    portrait?: { picture: string; source: string; film: string; strength: number }
  }
  /** Brought back from the disk after the library was put back from a copy. */
  found?: boolean
  picked: boolean
  rejected: boolean
  station: Station
  kind: 'draft' | 'final' | 'variant'
  /** A film of the Video station: the picture is its first frame, the film is beside it. */
  video?: { frames: number; fps: number; seconds: number; sound: boolean }
  /** A sound of the Audio station: the picture is its waveform, the sound is beside it. */
  audio?: { seconds: number; rate: number; channels: number }
  /** A 3D model: the picture is a view of it, the .glb is beside it. */
  mesh?: { vertices: number; faces: number }
  /** For a film on a sheet of films: its newest finished version, or ''. */
  finished?: string
  /** The steps of that version. */
  finishedSteps?: number
  /** The seconds it took to make, loading the model included; none for one taken in or made before this was kept. */
  took?: number
  /** Shown as it looked at half of its steps; carried on to the end in the background. */
  early?: boolean
  /** The picture this one was made from, or ''. */
  parent: string
  /** In the tray: the picture finished from this one last, or ''. */
  final?: string
  /** On a sheet and in the tray: what was done to make that one, or '' for nothing yet. */
  last?: '' | 'draft' | 'finished' | 'fixed' | 'lettered'
  /** In the tray: the newest version with no lettering on it, the picture itself when there is none. */
  clean?: string
  /** In the tray: what was done to make that version, 'draft' for the picture itself. */
  reached?: 'draft' | 'finished' | 'fixed'
  /** In the tray: a lettered version is older than the newest, which is not lettered. */
  relettering?: boolean
  /** In the tray: when Adjust made the clean version, what it was graded from ('' when gone) and the grade. */
  adjusted?: { from: string; stack: unknown }
  /** In the tray: the newest version's prompt, when it was drawn with other words than the picture's. */
  words?: string
}

/** What of another film is followed: poses, depth, outlines, or the film as it is, being a control film already. */
export type FollowWay = 'pose' | 'depth' | 'lines' | 'film'

export interface VideoFamily {
  fps: number
  /** [step, plus]: a film of it has step * k + plus frames (video.py, frames_for). */
  grid?: [number, number]
  sound: boolean
  firstFrame: boolean
  lastFrame: boolean
  /** The family moves a picture as the people of a film move (Wan Animate). */
  motion: boolean
  /** It can also put the character into that film, in the place of somebody there (SCAIL-2). */
  replaces?: boolean
  /** The ways its films can follow another film here (Wan VACE), empty for none. */
  follow?: FollowWay[]
  /** It takes a picture of what is to be seen in the film (Wan VACE). */
  reference?: boolean
  /** The model takes a reference but hardly follows it (Wan VACE 1.3B). */
  referenceWeak?: boolean
  /** The family can make a picture speak a voice here (InfiniteTalk on disk). */
  talk: boolean
  /** Two people can speak, a voice each (InfiniteTalk multi). */
  talkTwo?: boolean
  /** The family makes nothing without a voice (Wan S2V). */
  voiceNeeded?: boolean
  /** Frames a second of a film that speaks. */
  talkFps?: number
  /** Its films can be made with EasyCache, which skips steps. */
  cache?: boolean
  /** It makes nothing from words alone (Wan 2.2 14B, image to video). */
  pictureNeeded?: boolean
  /** The model is two files, for the noisy steps and for the rest (Wan 2.2 14B). */
  pair?: boolean
  /** `last_steps`: the steps of a film with a last frame, where they are others. */
  defaults: { steps: number; fast_steps: number; seconds: number; width: number; height: number; last_steps?: number }
  /** The sizes it is made for, where they are not those of all. */
  sizes?: { label: string; width: number; height: number }[]
  /** The LoRA that makes drafts in few steps, '' for none on disk. */
  fast: string
}

export type FitWay = 'control' | 'turns' | 'missing' | ''

/** A video model on the disk no video is made with: what it is, and for half of a pair the file missing beside it. */
export interface LaterModel {
  name: string
  is: string
  missing?: string
}

export interface VideoOptions {
  /** `line`: what the LoRAs for it are made for, as the index says it of them; '' where it is not known. */
  models: { name: string; family: string; line?: string }[]
  /** Of the LoRAs that are one of two files for Wan 2.2 14B: which half, the name of the other, or the file missing. */
  loraHalves?: Record<string, { half: 'high' | 'low'; other?: string; missing?: string }>
  /** The video models here that cannot be used yet, and what each is (video.not_yet()). */
  later?: LaterModel[]
  families: Record<string, VideoFamily>
  sizes: { label: string; width: number; height: number }[]
  seconds: [number, number]
  most: number
  /** EasyCache's threshold: the lowest and the highest offered, and the one to start with. */
  cache?: [number, number, number]
  /** Pictures a film may pass through between its first and its last. */
  between: number
  /** The models that enlarge films (SeedVR2, RelayVSR), and the times larger one can ask for. */
  upscalers: string[]
  enlarge: number[]
  /** The only scales of a model that does not take any (RelayVSR: ×2 or ×4 by its file). */
  enlarge_own?: Record<string, number[]>
  /** The models that put frames between frames (RIFE, FILM), and the times as many one can ask for. */
  smoothers?: string[]
  smooth?: number[]
}

export interface AudioFamily {
  /** Says a text aloud: in the voice of a sound (`hears`), one told in words (`told`; 'alone': but not with a sample), one of its `voices`. */
  speech: boolean
  hears: boolean
  told: boolean | 'alone'
  voices: string[]
  /** The languages a song's words are best in, where its authors name few. */
  sings: string[]
  /** Whether it sings without words too, some of its own: no instrumental can be had of it. */
  alwaysSings: boolean
  /** Whether what is said in a sample is of use to it, or needed; '' where it is not asked. */
  words: '' | 'may' | 'must'
  /** What a voice in words is made of, one of each list at most; empty where any words do. */
  traits: string[][]
  /** Says nothing without a sample. */
  needs: boolean
  /** The languages it speaks, by code, where they are few enough to be listed; whether one can be named to it (`named`),
   *  and the one of each ready voice, where a voice speaks one only. */
  speaks: string[]
  named: boolean
  tongues: Record<string, string>
  lyrics: boolean
  /** Told the beats a minute, key, language and meter; else the model plans them from the style. */
  tune: boolean
  seconds: [number, number]
  defaults: { steps: number; seconds: number; bpm?: number; key?: string; language?: string; meter?: string }
}

export interface AudioOptions {
  models: { name: string; family: string }[]
  families: Record<string, AudioFamily>
  keys: string[]
  meters: string[]
  languages: string[]
  /** Whether what is said in a sound can be written down here. */
  hearing: boolean
  most: number
  /** The most characters said in one go. */
  mostSpeech: number
  /** Characters of a description, and of the words of a song, at most. */
  mostText: number
  /** The longest voice sample whose words are of use, in seconds. */
  wordsSeconds: number
}

export interface MeshOptions {
  models: { name: string; family: string }[]
  families: Record<string, { defaults: { steps: number; detail: number; faces: number }; details: number[]; texture: boolean; views: ('left' | 'back' | 'right')[] }>
  mostFaces: number
  most: number
  /** The background of a picture can be cut away first (a background removal model is here). */
  cut: boolean
  /** The stages Direct3D-V3 can make a mesh finer to (512, 1024, 1536); [] without it. */
  refines: number[]
}

export interface MeshAsked {
  model: string
  image: string
  /** The other sides of the object, for a model that takes them (Pixal3D's multi-view file). */
  left?: string
  back?: string
  right?: string
  detail: number
  faces: number
  cut: boolean
  /** The Direct3D-V3 stage the shape is made finer to; 0: not. */
  refine: number
  texture: boolean
  count: number
  seed: Seed
}

export interface AudioAsked {
  model: string
  prompt: string
  seconds?: number
  count: number
  seed: Seed
  /** Speech: how the voice sounds or speaks, and the sound of the library it is taken from. */
  voice?: string
  sample?: string
  lyrics?: string
  bpm?: number
  key?: string
  language?: string
  meter?: string
}

export interface VideoAsked {
  model: string
  prompt: string
  width: number
  height: number
  seconds: number
  count: number
  seed: Seed
  fast: boolean
  first: string
  last: string
  /** Keyframes: pictures passed through in order between the first and the last. */
  between: string[]
  /** A film carried on: the new one starts on its last frame. */
  after: string
  /** The film whose motion the picture takes (Wan Animate). */
  motion_from: string
  /** SCAIL-2: the character goes into that film in place of somebody, and who that is, in words. */
  replace?: boolean
  who?: string
  /** What of that film is followed (Wan VACE). */
  follow?: FollowWay
  /** A picture of what is to be seen (Wan VACE). */
  reference?: string
  /** The voice the picture speaks (InfiniteTalk): a sound, or a film with its sound. */
  voice: string
  /** A second voice, spoken after the first by the person on the other half (InfiniteTalk multi). */
  voice2?: string
  /** The half the first speaker is on. */
  first_side?: 'left' | 'right'
  /** Which part of a picture of another shape is kept, [x, y], 0 to 1. */
  first_crop?: [number, number]
  last_crop?: [number, number]
  /** For a model that makes its sound: false leaves it out; what is heard, and what is said. */
  sound?: boolean
  sound_words?: string
  speech?: string
  /** A step cache (nyxdiffusion/video.py caching()). */
  sampling?: { easycache: { reuse_threshold: number } }
}

export interface Sheet {
  id: string
  created: number
  pictures: Picture[]
  /** How many of its pictures are deleted once the sheet is no longer among the newest kept
   * ones: those that are not picked and nothing was made from. Counted by the server with the
   * rule the deleting itself follows. */
  deletable?: number
  /** Which pictures those are. */
  deletes?: string[]
  /** All of it was brought in from outside: it takes no place among the kept ones. */
  taken?: boolean
  /** An X/Y/Z plot or a comparison of Merge: kept apart from the batches of Generate, as many of them. */
  trial?: boolean
  /** The places ([x, y, z]) of its pictures that were deleted. */
  gone?: number[][]
}

/** What the data folder holds, counted when Statistics is opened. */
export interface EngineAbout {
  python: string
  torch: string
  /** '' without CUDA. */
  cuda: string
  /** '' on the processor. */
  card: string
  memory: number
  free: number
}

/** One kind of thing on the disk, with the folder its button opens. */
export interface StoragePart {
  id: 'pictures' | 'films' | 'sounds' | 'meshes' | 'references' | 'previews' | 'fonts' | 'backups' | 'cache' | 'small' | 'temporary' | 'checkpoints' | 'loras' | 'embeddings' | 'tools'
  files: number
  /** What the files are, given back with the yes to delete them. */
  stamp: string
  bytes: number
  folder: string
  /** The folders that hold files of it. */
  folders: string[]
  /** Some lie outside the program's own folder. */
  shared: boolean
  /** The program makes it again when it is wanted. */
  again: boolean
}

export interface StorageState {
  /** Whether deleted files go to the Recycle Bin. */
  bin: boolean
  parts: StoragePart[]
  /** Whether the models are among the parts: not while the engine is away. */
  models: boolean
  /** Bytes left on the disk of the pictures; null where that cannot be told. */
  free: number | null
  /** How many batches keep all their drafts; 0: every one. */
  keep: number
  /** What each choice leaves outside now: drafts nobody picked, and their size. */
  choices: { batches: number; drafts: number; bytes: number }[]
}

export interface Disk {
  /** Picture files; thumbnails are not counted here but are in `bytes`. */
  files: number
  bytes: number
  folder: string
  /** Drafts deleted so far. */
  gone: number
  /** How many sheets are kept. */
  keep: number
  /** The folder is inside the extension's own folder. */
  inside: boolean
  /** `Open folder` may be offered to this page. */
  open: boolean
}

export interface Job {
  id: string
  kind: 'sheet' | 'like' | 'finish' | 'repaint' | 'extend' | 'redraw' | 'instruct' | 'matrix' | 'adjust' | 'card_pictures' | 'go_on' | 'prepare' | 'turbo' | 'turbo_install' | 'gguf_install' | 'merge_save' | 'lora_extract' | 'video' | 'video_upscale' | 'video_smooth' | 'portrait' | 'audio' | 'mesh' | 'addon_tool'
  /** What the job does, in words, when it says so itself. */
  label?: string
  /** paused: a run of card pictures letting a sheet asked meanwhile go first. */
  state: 'waiting' | 'running' | 'paused' | 'done' | 'failed' | 'cancelled'
  total: number
  done: number
  /** 0 to 1, the picture being made included. */
  progress: number
  /** The step the picture being made is on, and of how many; only while the engine counts them. */
  step?: number
  steps?: number
  /** What it is doing (lib/stage.ts), and the share of that done where it is counted. */
  stage?: string
  share?: number
  error: string
  pictures: string[]
  sheet: string
  /** A card-pictures run: the title of the card being made, and its cards in order. */
  current?: string
  /** The category of that card. */
  currentCategory?: string
  /** A card-pictures run's mean seconds per picture so far; 0 before the first. */
  each?: number
  cards?: CardRef[]
  /** What a done job has to say besides its pictures: a finish in tiles, how many went the plain way and why; `gone`: the checkpoint that was asked for and is not here; `lost`: a reference deleted meanwhile; `without`: a VAE or a second checkpoint of the picture that is not here; `skipped`: its pictures left out while they were made. */
  notes?: { plain?: number; /** Of a picture cut out: how many came with a background, as something was drawn outside its outline. */ opaque?: number; gone?: string; /** [the name asked for, the one used]: several here have it, or the one here is another file. */ alike?: [string, string]; other?: [string, string]; lost?: boolean; without?: string[]; /** A sampler or a schedule type that is not here: which, the name asked for, the one used. */ instead?: ['sampler' | 'scheduler', string, string][]; moved?: boolean; loras_gone?: string[]; /** LoRAs of the picture a repair with a checkpoint of another kind went without. */ loras_other?: string[]; /** What of the prompt was left out, in the server's sentences. */ unread?: string[]; /** LoRAs whose file gives a scale that could not be read. */ loras_unscaled?: string[]; why?: string[]; skipped?: number; failed?: number; file?: string; kind?: 'checkpoints' | 'loras' }
  /** A finish that goes over its pictures in tiles. */
  tiles?: boolean
  /** The words it was asked for with, as written; '' when it has none. */
  words?: string
  /** The size its pictures were asked for in. */
  width?: number
  height?: number
  /** It failed, and something else was asked for since. */
  passed?: boolean
  /** It is the Merge station's: a batch on a merge not saved, or a comparison (`matrix`). */
  tries?: boolean
}

/** The big view: the pictures it steps through, where it is, and the one held beside it. */
/** What a file was saved from here of (GET, POST /saved/find). */
export interface SavedFrom {
  id: string
  /** The name it was saved under. */
  name: string
  how: { kind: string; format?: 'png' | 'jpg' | 'webp'; quality?: number | null; long_side?: number | null; words?: boolean; mark?: { text?: string; picture?: string } | null }
  /** Seconds since 1970; null for a copy of the library's own file. */
  at: number | null
  /** The version, or null when it is not in the library any more. */
  record: (Picture & { video?: unknown }) | null
}

export interface Viewing {
  ids: string[]
  index: number
  /** A picture kept on the left to compare with, or null. */
  beside: string | null
  /** A version of the picture on show put beside it as "before", or null; '' while
   * the one it was made from is being looked up. B and C exclude each other. */
  before?: string | null
}

/** One version of a picture, as GET /picture/versions lists them. */
export interface Version {
  id: string
  kind: 'draft' | 'final'
  made: 'draft' | 'finished' | 'fixed' | 'adjusted' | 'lettered'
  /** The tool of Fix, or 'enlarge' for a picture only enlarged; '' for none. */
  tool: string
  /** The look an adjusted version was given, '' for none. */
  look: string
  width: number
  height: number
  /** The version it was made from; '' for the draft. */
  from: string
  /** A finished version: how it was finished. */
  finish?: Partial<FinishHow>
  /** The seconds it took to make, when it was kept. */
  took?: number
  /** An older version put on top again. */
  again?: boolean
}

/** One stroke of the brush over a picture, in its pixels. With `colour` (#rrggbb) it paints
 * that colour on the picture (Repaint's colour hints); without, it marks the spot. */
export interface Stroke {
  points: [number, number][]
  width: number
  colour?: string
  /** Inpaint's eraser: takes away from the mask painted before it. */
  erase?: boolean
}

/** A hand or a face found on a picture: its box in pixels, and one stroke of a brush over all of it. */
export interface Place {
  what: 'hand' | 'face'
  box: [number, number, number, number]
  stroke: { points: [number, number][]; width: number }
}

// ------------------------------------------------------------------ Civitai (nyxdiffusion/civitai.py)

/** A model in Civitai's search, as `civitai.summary` gives it. */
export interface CivitaiItem {
  id: number
  name: string
  type: string
  /** The host's folder kind it downloads into; `other` for one nothing here reads: it goes to the user's Downloads. */
  kind: FileKind | null
  nsfw: boolean
  creator: string
  tags: string[]
  baseModel: string | null
  picture: string
  /** Civitai's level of that picture: over 2 it is for adults. */
  level?: number | null
  stats: { downloadCount?: number; thumbsUpCount?: number; favoriteCount?: number; rating?: number }
  /** The newest version's id. */
  latest: number | null
}

export interface CivitaiFile {
  id: number
  name: string
  size: number
  type: string
  /** Where it goes: a VAE beside a checkpoint is a VAE. */
  kind?: FileKind | null
  format: string | null
  sha256: string
  primary: boolean
  url: string
  safe: boolean
  /** Where it lies already, of a kind the shelf has no list of. */
  here?: string
}

/** A picture of a version: how it was made, as a request takes it. */
export interface CivitaiPicture {
  url: string
  width: number | null
  height: number | null
  nsfwLevel: number | null
  settings: Partial<Pick<SheetRequest, 'prompt' | 'steps' | 'cfg' | 'seed' | 'sampler' | 'scheduler' | 'width' | 'height' | 'clipSkip' | 'vae' | 'guidance'>> & { negative?: string }
}

export interface CivitaiVersion {
  id: number
  model: number
  name: string
  baseModel: string | null
  triggers: string[]
  description: string
  files: CivitaiFile[]
  pictures: CivitaiPicture[]
  kind: FileKind | null
  modelName: string
  modelDescription: string
}

export interface CivitaiModel extends CivitaiItem {
  description: string
  versions: CivitaiVersion[]
  /** The version a pasted link named. */
  chosen?: number | null
}

export interface CivitaiDownload {
  id: string
  state: 'waiting' | 'running' | 'done' | 'failed' | 'cancelled'
  error: string
  /** A Civitai version; null for another source's file. */
  version: number | null
  /** Civitai's model id, or a Hugging Face repository's name. */
  model: number | string
  name: string
  file: string
  /** The host's folder kind; a font family's file: fonts. */
  kind: FileKind | 'fonts' | 'hdris' | 'kit'
  /** The model here it takes the place of. */
  replaces?: { kind: ModelKind; file: string }
  /** The sha256 it was asked for by (a file of a recipe). */
  sha256?: string
  /** What was asked for of a Civitai version: its file and the folder inside that of the kind. */
  again?: { file: number; folder: string }
  /** The kind it was taken for: its header showed another, and it lies in the folder of that one. */
  takenFor?: FileKind
  /** A finished one whose file is still where it was put. */
  here?: boolean
  /** The family of a model that does not run here, as its header tells. */
  unfit?: string
  /** The old version it took the place of, which no bin takes: it is still here. */
  stayed?: string
  /** The set of models this file is fetched for (kind 'kit'). */
  kit?: KitId
  folder: string
  size: number | null
  done: number
  path: string
  /** Set for a file not from Civitai. */
  source?: 'huggingface' | 'modelscope' | 'pypi' | 'github' | 'fonts' | 'polyhaven'
  /** The second source the set was asked of; `Try again` asks the same. */
  from?: 'modelscope'
  /** What its site wants before it gives the file: a key, or the terms accepted. */
  needs?: Needs
  /** Its site gave no answer: another source may help. */
  unreached?: boolean
  /** Stopped to be gone on with: what came of it is on the disk. */
  kept?: boolean
  /** The file's path in its Hugging Face repository, or a font family's file name. */
  remote?: string
}

/** The sets of models of the optional tools (app/server/src/kits.json). */
/** The person of a picture put into the clothes of one picture and the pose of another, or of a reference card. */
export interface Outfit {
  clothes?: string
  pose?: string
  pose_ref?: string
}

export type KitId = 'mesh-pixal' | 'sound-stable' | 'song-minimax' | 'song-yue' | 'video-control' | 'flux1' | 'flux1-schnell' | 'qwen-image' | 'flux3-klein' | 'chroma' | 'ernie' | 'ideogram' | 'ideogram46' | 'h3-image' | 'colour' | 'face' | 'faces' | 'text-light' | 'text-full' | 'edit' | 'control' | 'control-flux1' | 'control-zimage' | 'control-qwen' | 'control-qwen21' | 'control-anima' | 'control-moss' | 'cutout' | 'masks' | 'erase' | 'tags' | 'transparent' | 'speech' | 'speech-supertonic' | 'speech-omnivoice' | 'speech-qwen' | 'speech-qwen-sample' | 'speech-kitten' | 'speech-gigaedge' | 'speech-kokoro' | 'speech-pocket' | 'speech-ming' | 'speech-zonos' | 'speech-cosyvoice' | 'speech-chatterbox' | 'speech-vibevoice' | 'speech-dots' | 'speech-indextts' | 'speech-higgs' | 'speech-fish' | 'speech-kitten-full' | 'speech-voxtral' | 'speech-breeze' | 'speech-moss' | 'speech-words' | 'sound-effects' | 'video-words' | 'video-picture' | 'video-ltx' | 'video-ltx23' | 'video-hunyuan' | 'video-hunyuan-picture' | 'video-scail' | 'video-larger' | 'video-larger-4' | 'mesh-picture' | 'anime' | 'anima' | 'noobai' | 'illustrious' | 'pony' | 'photo' | 'realvis' | 'light' | 'krea' | 'krea-raw' | 'moss' | 'krea-look' | 'krea-pose'

/** A set of models as GET /kits lists it: `missing` the bytes still to fetch. */
export type TransferPart = 'packs' | 'previews' | 'presets' | 'oldPresets' | 'favourites' | 'models'

/** What a WebUI has and how much of it is not here yet (POST /transfer/look). */
/** The folder of models of the set-up, and those added in Settings. */
export interface ModelFolders {
  folder: string
  /** `hidden`: models that are not listed, as a folder before has the same name. */
  added: { folder: string; there: boolean; kinds: { kind: string; models: number }[]; hidden?: number }[]
}
/** What a folder has that may be added: `layout` '' has no program's names, `kind` is what its own name says. */
export interface ModelFoldersLook {
  folder: string
  layout: '' | 'webui' | 'comfyui' | 'stability-matrix'
  kind: string
  models: number
  kinds: { kind: string; folder: string; models: number; read: boolean }[]
}
export interface TransferLook {
  folder: string
  /** `other`: packs whose name is taken here by a different one. */
  packs: { all: number; new: number; other: string[] }
  previews: { all: number; new: number }
  presets: { all: number; new: number }
  /** Those only the backups of Style Grid still hold. */
  oldPresets: { all: number; new: number; names: string[] }
  favourites: { all: number; new: number }
  models: { all: number; new: number; folders: string[] }
  settings: Partial<Pick<SheetRequest, 'sampler' | 'scheduler' | 'steps' | 'cfg' | 'width' | 'height' | 'clipSkip'>>
}

export interface KitFile {
  name: string
  size: number
  here: boolean
  folder: string
  path: string
  page: string
  /** Under a name of the person's own; the other whole sets that use it. Neither is deleted with the set. */
  own?: boolean
  users?: KitId[]
  /** In a folder of another program: used, never deleted with the set. */
  theirs?: boolean
  /** Outside the program's own folder, where others may read it too. */
  shared?: boolean
}

/** What is said of a generative model before it is fetched, from its own page or from what was measured here. */
export interface KitFacts {
  architecture: string
  /** The sizes it works at, the usual one first. */
  sizes?: string[]
  /** What the LoRAs that fit it are made for. */
  loras?: string
  /** A prompt written the way its page asks. */
  example?: string
  /** The page of the model, by whoever made it. */
  card: string
}

/** Several sets counted as one (POST /kits/plan): `shared` was not counted a second time, `coming` is
 * on its way already, `missing` is what a press fetches; `rooms` the disks it goes to. */
export interface KitPlan {
  size: number
  here: number
  shared: number
  coming: number
  missing: number
  rooms: { folder: string; need: number; free: number | null; short: boolean }[]
}

export interface Kit {
  id: KitId
  name: string
  license: string
  /** The text of the licence, '' where its name says enough. */
  licenseUrl?: string
  size: number
  missing: number
  ready: boolean
  /** `folder` is where a download goes, `path` where the file is; `page` its page on Hugging Face. */
  files: KitFile[]
  /** Gigabytes of video memory it asks for; 0: not known. */
  memory?: number
  /** Gigabytes of the computer's own memory it asks for; 0: nothing special. */
  ram?: number
  /** Hugging Face gives its files only to an account that accepted the licence on the model's page. */
  gated?: boolean
  /** Its files are on ModelScope too. */
  mirror?: boolean
  facts?: KitFacts | null
}

/** An HDRI of Poly Haven, as GET /hdri/catalog lists it; `fetched`: its sizes in the data folder. */
export interface HdriItem {
  id: string
  name: string
  categories: string[]
  tags: string[]
  fetched: string[]
}

/** A font of Fontsource's catalogue, as GET /fonts/catalog lists it. */
/** One face of a family: its weight, and `normal` or `italic`. */
export type FontCut = [number, string]

export interface CatalogFont {
  id: string
  family: string
  category: string
  subsets: string[]
  weights: (number | string)[]
  styles: string[]
  variable: boolean
  license: string
  /** Its files are in the data folder's fonts. */
  fetched: boolean
  /** Its licence's text lies beside them. */
  licenceHere: boolean
}

/** Where a file from Hugging Face can go: the host's folder of each kind. */
export type HubKind = ModelKind | 'diffusion_models' | 'text_encoders' | 'clip_vision' | 'vae' | 'controlnet' | 'upscale_models'
/** Where any downloaded file can go. */
/** What the deletion of a model needs to know of it. Of a kind without a list on the shelf `file` is its path. */
export type Deletable = Pick<ModelEntry, 'name' | 'file' | 'path'>

export type FileKind = HubKind | 'ultralytics_bbox' | 'other'

/** A repository on Hugging Face, as the search lists it. */
export interface HubItem {
  id: string
  downloads: number
  likes: number
  pipeline: string
  tags: string[]
  gated: boolean
  updated: string
  /** The first example of its page, '' when it has none; `adult`: the page is not for everyone. */
  picture?: string
  adult?: boolean
  /** The model it was made from, '' when it does not say. */
  baseModel?: string
}

/** One value of a filter of the Hub's own page. */
export interface HubFilter {
  id: string
  label: string
  group: string
}

/** A model file of a repository, and where it most likely goes ('' when nothing tells). */
export interface HubFile {
  path: string
  size: number | null
  sha256: string
  kind: HubKind | ''
  /** One part of a model split in several: not taken. */
  split: boolean
  /** Where it is already, '' when it is not here. */
  here?: string
}

export interface HubModel {
  id: string
  rev: string
  gated: boolean
  pipeline: string
  /** It writes text (an LLM), which nothing here runs. */
  language: boolean
  tags: string[]
  license: string
  downloads: number
  likes: number
  files: HubFile[]
  /** Whether a token is kept. */
  token: boolean
  updated?: string
  /** A picture among its files, for one whose page shows none. */
  picture?: string
  /** The address of a picture its page names on another site: only a link, never loaded by itself. */
  elsewhere?: string
  /** The model it was made from, '' when it does not say. */
  baseModel?: string
  /** Bytes of the video card's memory; 0: not known. */
  memory?: number
}

/** Whose the key in use is; `known` false: the site refuses it. */
export interface SiteAccount {
  known: boolean
  name: string
}

export type ProxyMode = 'system' | 'own' | 'off'

/** The proxy chosen: whether a password is kept, never which; and what the system has. */
export interface ProxyState {
  mode: ProxyMode
  address: string
  name: string
  password: boolean
  /** The password lies in the data folder as plain text: the system has no store for it, or did not take it. */
  plain?: boolean
  /** What was kept cannot be read here. */
  lost?: boolean
  system: { address: string; from: '' | 'windows' | 'environment'; script: boolean }
}

export interface CivitaiKey {
  set: boolean
  from: '' | 'file' | 'environment'
  end: string
  /** As of the proxy's password. */
  plain?: boolean
  lost?: boolean
}

/** An installed model Civitai knows by its sha256. */
export interface CivitaiInstalled {
  file: string
  kind: ModelKind
  model: number | null
  version: number | null
  name: string | null
  latest: number | null
  update: boolean
  /** The base model of the version that is here, as Civitai names it. */
  baseModel?: string | null
  about?: { name: string; type: string; versions: CivitaiRelease[] } | null
}

/** A version of a model in the updates, the newest first. */
export interface CivitaiRelease {
  id: number
  name: string
  baseModel: string
  published: string
  size: number | null
  file: string
  picture: string
  level: number | null
  /** Not open to everyone yet. */
  early: boolean
}

/** What a draft post would be, as the server shows it before sending. */
export interface DraftPreview {
  pictures: { id: string; width: number; height: number; bytes: number; words: string }[]
  title: string
  detail: string
  tags: string[]
  words: boolean
  token: string
}

/** A look of Adjust: a grade saved under a name, with no brush parts. */
export interface Look {
  name: string
  stack: unknown
  created: number
  /** The name of the add-on it comes with: then it is not renamed or deleted here. */
  addon?: string
}

/** A look kept here that cannot be used now, and why: it stays until it can be used again. */
export interface UnusableLook {
  name: string
  problem: string
}

/** A LUT taken in from a .cube file; a LUT step names it by id. */
export interface Lut {
  id: string
  name: string
  /** The name of the add-on it comes with: then it is not deleted here. */
  addon?: string
  kind: '3d' | '1d'
  size: number
  created: number
}

/** What a picture file from outside says of how it was made (POST /picture/read). Nothing is written by reading it. */
export interface FileRead {
  name: string
  format: 'a1111' | 'comfyui' | 'nyxdiffusion' | 'swarmui' | 'fooocus' | 'invokeai' | 'novelai' | 'none'
  container: 'png' | 'jpeg' | 'webp' | string
  width: number
  height: number
  words: string | null
  negative: string | null
  settings: { width?: number | null; height?: number | null; steps?: number | null; sampler?: string | null; scheduler?: string | null; cfg?: number | null; guidance?: number | null; seed?: Seed | null; model?: string | null; clipSkip?: number | null; vae?: string | null
    variation?: number; subseed?: Seed; hires?: { scale: number; denoise: number; upscaler: string; steps: number }
    /** The strength of a picture made from another one. */
    denoise?: number }
  /** What the page says of the words beside them. */
  notes?: ('two_texts' | 'compel')[]
  /** NyxDiffusion pictures only: the cards it was made with, and whether each is in the packs here. */
  cards: (CardRef & { title: string; here: boolean })[]
  own_words: string | null
  own_negative?: string | null
  loras: { name: string; weight: number; te?: number; here: boolean }[]
  /** `alike`: how many files here have its name; `other`: its hash says the one here is another file. */
  host: { model: { here: boolean; name: string; alike?: number; other?: boolean }; sampler: boolean; scheduler: boolean; upscaler?: boolean }
  other: { key: string; value: string }[]
  raw: string | null
  comfy: { samplers: number; read_from: string | null; why: string | null } | null
  /** The file's values in this host's terms, only those that can be taken. */
  take: Partial<Pick<SheetRequest, 'prompt' | 'negative' | 'width' | 'height' | 'steps' | 'cfg' | 'seed' | 'sampler' | 'scheduler' | 'model' | 'cards' | 'regions' | 'clipSkip' | 'vae' | 'guidance' | 'variation' | 'subseed' | 'sampling'>>
  /** Its second pass, as Hires fix is set. */
  take_finish?: Partial<FinishHow>
}

/** Turbo (TensorRT) as the engine has it; `for`: what it does for a sheet of the request asked about. */
export interface TurboState {
  can: boolean
  why?: string
  installed?: boolean
  download?: string
  disk?: string
  engines?: { checkpoint: string; loras: [string, number][]; width: number; height: number; bytes: number }[]
  for?: { state: 'ready' | 'build' | 'building' | 'failed' | 'off' | 'install'; why: string }
}

/** An add-on: a folder of data (packs, LUTs, fonts, presets, recipes), and code once trusted
 * (sampling options, steps of Adjust). */
export interface Addon {
  id: string
  name: string
  version: string
  author: string
  url: string
  license: string
  description: string
  /** What is in it; empty when it cannot be read (problem says why). */
  contents: { packs?: number; cards?: number; luts?: number; fonts?: number; looks?: number; recipes?: number; sampling?: number; adjust?: number; fix?: number; stations?: number; mockups?: number; themes?: number; locales?: number; setups?: number }
  /** The stations it brings, each a page of its own in a frame. */
  stations?: AddonStationAbout[]
  /** It runs code of its own in the engine (its sampling options, its steps of Adjust). */
  code: boolean
  /** Its code, as it is now, was trusted. */
  trusted: boolean
  /** Why what it brings could not be loaded although it is on, or why it was switched off by itself; empty for neither. */
  failed: string
  /** Why it cannot be switched on; empty when it can. */
  problem: string
  on: boolean
  cover: boolean
}

/** What a station's page may ask the app for (addons.py ASKS). */
export type StationAsk = 'pictures.picked' | 'picture.read' | 'picture.add' | 'notify'

/** A station as its add-on describes it (stations/<name>.json). */
export interface AddonStationAbout {
  name: string
  label: string
  description: string
  icon: string
  page: string
  asks: StationAsk[]
}

/** A station of an add-on that is on and trusted, as the rail shows it: `key` is `station:<add-on>:<name>`. */
export interface AddonStation extends AddonStationAbout {
  key: `station:${string}`
  addon: string
  addonName: string
}

/** What a mask can be found of: by the host's detectors, or by its background removal model. */
export type Finds = 'face' | 'hand' | 'body' | 'figure' | 'background'
