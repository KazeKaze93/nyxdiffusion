import { api } from '@/api'
import type { HubFile, HubKind, HubModel } from '@/types'

/* The Hugging Face tab's own reckoning: which files of a repository are one model in several
 * precisions, which of them the video card holds, and what of it a tile says. */

/** How a file goes with the video card: held whole, in part, or not at all; '' when neither is known. */
export type Held = 'whole' | 'part' | 'no' | ''

/** By the size of the file alone, with a tenth of the card left for the picture itself. A card says
 * a little less than its number, so 12 GB of files on 12 GB of card is `part`. */
export function held(size: number | null, memory: number | undefined): Held {
  if (!size || !memory) return ''
  return size <= memory * 0.9 ? 'whole' : size <= memory * 1.7 ? 'part' : 'no'
}

const PRECISION = /(?:^|[._-])((?:iq|q)\d(?:_[a-z0-9]{1,2}){0,2}|fp8(?:_e4m3fn)?(?:_(?:scaled|mixed|fast))*|(?:nv)?fp4|int8(?:_(?:scaled|convrot|mixed))*|int4|nf4|bf16|fp16|fp32|f16|f32)(?=$|[._-])/i
/** Names that say nothing without their folder. */
const NAMELESS = /^(?:diffusion_pytorch_model|model|pytorch_model|pytorch_lora_weights)$/i

export const baseName = (path: string) => path.replace(/^.*\//, '')
const stem = (path: string) => baseName(path).replace(/\.[^.]+$/, '')

/** The precision a file's name says, as people write it: fp8, bf16, Q4_K_M; '' when it says none. */
export function precision(path: string): string {
  const found = PRECISION.exec(stem(path))?.[1] ?? ''
  return /^i?q\d/i.test(found) ? found.toUpperCase() : found.toLowerCase()
}

/** The model a file is, whatever its precision. */
export function modelOf(path: string): string {
  const bare = stem(path).replace(PRECISION, '').replace(/[._-](?:mixed|scaled)$/i, '').replace(/^[._-]+|[._-]+$/g, '')
  const folder = path.includes('/') ? path.replace(/\/[^/]*$/, '').replace(/^.*\//, '') : ''
  return !bare || NAMELESS.test(bare) ? folder || stem(path) : bare
}

export interface FileGroup {
  name: string
  kind: HubKind | ''
  /** The smallest first. */
  files: HubFile[]
}

/** The files that can be taken, one group for each model in them. */
function grouped(files: HubFile[]): FileGroup[] {
  const groups = new Map<string, FileGroup>()
  for (const file of files) {
    const name = modelOf(file.path)
    const key = `${file.kind}\n${name.toLowerCase()}`
    const there = groups.get(key)
    if (there) there.files.push(file)
    else groups.set(key, { name, kind: file.kind, files: [file] })
  }
  for (const group of groups.values()) group.files.sort((a, b) => (a.size ?? 0) - (b.size ?? 0))
  return [...groups.values()]
}

const BESIDE: (HubKind | '')[] = ['text_encoders', 'vae']

/** A repository's files: `main` to choose from, `beside` what a diffusion model needs besides (its
 * text encoder and VAE), `split` those in parts, which are not taken. */
export function sorted(model: HubModel): { main: FileGroup[]; beside: FileGroup[]; split: number } {
  const whole = model.files.filter((file) => !file.split)
  const all = grouped(whole)
  const diffusion = all.some((group) => group.kind === 'diffusion_models')
  const beside = diffusion ? all.filter((group) => BESIDE.includes(group.kind)) : []
  // What makes the picture first, then by size: a repository often holds a small helper beside the model.
  const weight = (group: FileGroup) => (heavy(group.kind) ? 2 ** 50 : 0) + (group.files.at(-1)?.size ?? 0)
  const main = all.filter((group) => !beside.includes(group)).sort((a, b) => weight(b) - weight(a))
  return { main, beside, split: model.files.length - whole.length }
}

/** The file of a group to advise: the finest the card holds whole, else the smallest. */
export function advised(group: FileGroup, memory: number | undefined): HubFile {
  const fits = group.files.filter((file) => held(file.size, memory) === 'whole')
  return fits.at(-1) ?? group.files[0]
}

/** The same file is in the group of a fuller name too (`seedvr2_ema_vae` beside `ema_vae`): that one is
 * the one to take, a part being found by the family in its name. */
const twin = (group: FileGroup, others: FileGroup[]) => {
  const fuller = others.filter((one) => one.kind === group.kind && one.name.length > group.name.length).flatMap((one) => one.files)
  return group.files.every((file) => !!file.sha256 && fuller.some((one) => one.sha256 === file.sha256))
}

/** Whether what lies beside a model is needed by it: a writer of prompts or captions is not, nor a second copy of a file. */
export const needed = (group: FileGroup, others: FileGroup[] = []) => !twin(group, others) && !/(?:^|[._-])(?:pe|enhancer|captioner|caption)(?=$|[._-])/i.test(group.name)

/** Whether a kind is one whose size decides how a picture is made. */
export const heavy = (kind: HubKind | '') => kind === 'checkpoints' || kind === 'diffusion_models'

// ------------------------------------------------------------------ what the tiles say of their files

const known = new Map<string, Promise<HubModel | null>>()
const waiting: (() => void)[] = []
let going = 0
/** Refused in a row: the Hub wants fewer requests, and the tiles stop asking until the next search. */
let refused = 0
const AT_ONCE = 4

function next() {
  while (going < AT_ONCE && waiting.length) {
    going += 1
    waiting.shift()!()
  }
}

/** A repository's files for its tile, a few at a time; null when they could not be read. */
export function readAbout(id: string): Promise<HubModel | null> {
  const there = known.get(id)
  if (there) return there
  const made = new Promise<HubModel | null>((done) => {
    waiting.push(() => {
      const finish = (found: HubModel | null) => {
        going -= 1
        if (!found) known.delete(id)
        done(found)
        next()
      }
      if (refused >= 3) return finish(null)
      api.hfModel(id).then(
        (found) => {
          refused = 0
          finish(found)
        },
        () => {
          refused += 1
          finish(null)
        },
      )
    })
    next()
  })
  known.set(id, made)
  return made
}

/** A new search: the refusals of the last one are forgotten. */
export function forgetRefusals() {
  refused = 0
}
/** A file came or a token was given: what was known of the repositories is asked anew. */
export function forgetAbout() {
  known.clear()
  refused = 0
}
