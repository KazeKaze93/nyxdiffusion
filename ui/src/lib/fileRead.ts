import { shortModel } from '@/components/CardMark'
import { unwritten } from '@/lib/pieces'
import { joinWords } from '@/lib/words'
import { holds, type Pin } from '@/lib/pins'
import { finishingSentence } from '@/lib/loras'
import type { FileRead, FinishHow, Options, SamplingRequest, SheetRequest } from '@/types'
import { t } from '@/lib/i18n'

/** The lines of a reading, in the order the window shows them. */
export type ReadKey = 'words' | 'negative' | 'cards' | 'size' | 'steps' | 'sampler' | 'cfg' | 'guidance' | 'clipSkip' | 'vae' | 'seed' | 'model' | 'loras' | 'sampling' | 'hires' | 'denoise'

export interface ReadLine {
  key: ReadKey
  label: string
  /** The line's name in a notice and in what Use its settings takes. */
  said: string
  /** The file's value as shown; null when the file says none. */
  value: string | null
  /** The request's value, shown under a line that differs. */
  now: string
  differs: boolean
  /** What taking the line changes in the request; null when it cannot be taken here. */
  take: Partial<SheetRequest> | null
  /** What it changes in Hires fix. */
  finish?: Partial<FinishHow>
}

const same = (a: string, b: string) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim()
const cardKey = (card: { source: string; name: string }) => `${card.source}\n${card.name}`

/** The weights of a LoRA: the text encoder's before the model's where it has one of its own. */
export const loraWeights = (lora: FileRead['loras'][number]) => (lora.te === undefined ? `${lora.weight}` : `${lora.te}:${lora.weight}`)

/** The LoRAs a file names beside its words, as tags written in words. */
export const loraTags = (read: FileRead) => read.loras.map((lora) => `<lora:${lora.name.replace(/\.(safetensors|sft|ckpt|gguf|pt|pth|bin)$/i, '')}:${loraWeights(lora)}>`)

/** Whether its LoRAs stand in the words themselves, as the A1111 family writes them. */
export const lorasInWords = (read: FileRead) => read.format === 'a1111' || read.format === 'nyxdiffusion'

/** The sampling options that a picture's settings turn on by themselves: taken from another picture, they go again. */
const OF_PICTURES = ['a1111noise', 'discardsigma', 'skipcfg']

/** The sampling options of a request in a line: "A1111 noise: GPU · Skip early CFG: 0.1". */
function samplingWords(sampling: SamplingRequest | undefined, options: Options | null) {
  const on = Object.entries(sampling ?? {}).filter(([name]) => OF_PICTURES.includes(name))
  return on.map(([name, settings]) => {
    const values = settings === true ? [] : name === 'a1111noise' ? [settings.source, settings.ensd ? `ENSD ${settings.ensd}` : ''] : Object.values(settings)
    const label = options?.sampling?.find((option) => option.name === name)?.label ?? name
    return [label, values.filter((value) => value !== '').join(', ')].filter(Boolean).join(': ')
  }).join(' · ')
}

/** Every line the file has something for, against the request as it is now. */
export function readLines(read: FileRead, request: SheetRequest, options: Options | null, finish: FinishHow | null = null): ReadLine[] {
  const take = read.take
  const lines: ReadLine[] = []
  const line = (key: ReadKey, label: string, said: string, value: string | null, now: string, change: Partial<SheetRequest> | null, differs: boolean) =>
    lines.push({ key, label, said, value, now, differs, take: differs ? change : null })

  const nowWords = request.prompt
  const words = read.format === 'nyxdiffusion' ? (read.own_words ?? read.words) : read.words
  if (words !== null || read.format === 'comfyui') {
    const taken = take.prompt
    line('words', t('Prompt'), t('words'), words, nowWords, taken !== undefined ? { prompt: taken } : null, taken !== undefined && !same(taken, nowWords))
  }
  const negative = read.format === 'nyxdiffusion' ? (read.own_negative ?? read.negative) : read.negative
  if (negative !== null || read.format === 'comfyui') {
    const taken = take.negative
    line('negative', t('Negative prompt'), t('negative'), negative, request.negative, taken !== undefined ? { negative: taken } : null, taken !== undefined && !same(taken, request.negative))
  }
  if (read.format === 'nyxdiffusion') {
    const chosen = take.cards ?? []
    const differs = chosen.map(cardKey).join('\t') !== request.cards.map(cardKey).join('\t')
    line('cards', t('Styles'), t('styles'), read.cards.map((card) => card.title).join(', ') || null, request.cards.map((card) => card.name).join(', '), { cards: chosen }, differs)
  }
  const s = read.settings
  if (s.width && s.height) {
    const differs = take.width !== undefined && take.height !== undefined && (take.width !== request.width || take.height !== request.height)
    line('size', t('Size'), t('size'), `${s.width} × ${s.height}`, `${request.width} × ${request.height}`, { width: take.width, height: take.height }, differs)
  }
  if (s.steps != null) line('steps', t('Steps'), t('steps'), String(s.steps), String(request.steps), { steps: take.steps }, take.steps !== undefined && take.steps !== request.steps)
  if (s.sampler || s.scheduler) {
    const change: Partial<SheetRequest> = {}
    if (take.sampler !== undefined && take.sampler !== request.sampler) change.sampler = take.sampler
    if (take.scheduler !== undefined && take.scheduler !== request.scheduler) change.scheduler = take.scheduler
    const value = [s.sampler, s.scheduler].filter(Boolean).join(' · ')
    line('sampler', t('Sampler'), t('sampler'), value, [request.sampler, request.scheduler].filter(Boolean).join(' · '), change, Object.keys(change).length > 0)
  }
  if (s.cfg != null) line('cfg', 'CFG', 'CFG', String(s.cfg), String(request.cfg), { cfg: take.cfg }, take.cfg !== undefined && take.cfg !== request.cfg)
  // What a file of these two leaves out was the model's own: nothing of the file before stays.
  const whole = s.seed != null && (read.format === 'a1111' || read.format === 'nyxdiffusion')
  if (whole && !s.guidance && request.guidance) line('guidance', 'Distilled CFG', 'Distilled CFG', t('the model’s'), String(request.guidance), { guidance: undefined }, true)
  if (whole && s.clipSkip == null && request.clipSkip) line('clipSkip', t('Clip skip'), t('clip skip'), t('the model’s'), String(request.clipSkip), { clipSkip: 0 }, true)
  if (whole && !s.vae && request.vae) line('vae', 'VAE', 'VAE', t('the model’s own'), request.vae, { vae: '' }, true)
  if (s.guidance) line('guidance', 'Distilled CFG', 'Distilled CFG', String(s.guidance), request.guidance ? String(request.guidance) : t('the model’s'), { guidance: take.guidance }, take.guidance !== undefined && take.guidance !== request.guidance)
  if (s.clipSkip != null) {
    const now = request.clipSkip ?? 0
    line('clipSkip', t('Clip skip'), t('clip skip'), String(s.clipSkip), now ? String(now) : t('the model’s'), { clipSkip: take.clipSkip }, take.clipSkip !== undefined && take.clipSkip !== now)
  }
  if (s.vae) {
    const now = request.vae ?? ''
    line('vae', 'VAE', 'VAE', s.vae, now || t('the model’s own'), { vae: take.vae }, take.vae !== undefined && take.vae !== now)
  }
  if (s.seed != null) {
    const said = (seed: unknown, share?: number, second?: unknown) =>
      [seed === -1 ? t('random') : String(seed), share ? t('variation seed {0}, strength {1}', second === -1 ? t('random') : String(second), share) : ''].filter(Boolean).join(' · ')
    const [share, second] = take.variation ? [take.variation, take.subseed] : [undefined, undefined]
    const differs = take.seed !== undefined && (take.seed !== request.seed || share !== request.variation || second !== request.subseed)
    line('seed', t('Seed'), t('seed'), said(s.seed, s.variation, s.subseed), said(request.seed, request.variation, request.subseed), { seed: take.seed, variation: share, subseed: second }, differs)
    // Of a file that tells its seed: the options that make its picture again, and none left from another file.
    const kept = Object.fromEntries(Object.entries(request.sampling ?? {}).filter(([name]) => !OF_PICTURES.includes(name)))
    const [mine, now] = [samplingWords(take.sampling, options), samplingWords(request.sampling, options)]
    const all = { ...kept, ...take.sampling }
    if (mine || (now && read.format !== 'nyxdiffusion')) line('sampling', t('Sampling options'), t('sampling options'), mine || t('off'), now, { sampling: Object.keys(all).length ? all : undefined }, mine !== now)
  }
  if (s.model || read.host.model.here) {
    const loaded = request.model || options?.model || ''
    const differs = take.model !== undefined && shortModel(take.model) !== shortModel(loaded)
    line('model', t('Model'), t('model'), read.host.model.name || shortModel(s.model ?? ''), shortModel(loaded), { model: take.model }, differs)
  }
  if (s.hires) {
    const mine = read.take_finish
    const words = (how: Partial<FinishHow>) => finishingSentence({ upscaler: how.upscaler, scale: how.scale, denoise: how.denoise, steps: how.hires_steps })
    const differs = !!mine && !!finish && (['scale', 'denoise', 'upscaler', 'hires_steps'] as const).some((key) => mine[key] !== undefined && mine[key] !== (finish[key] ?? 0))
    line('hires', t('Hires fix'), t('Hires fix'), words({ upscaler: s.hires.upscaler, scale: s.hires.scale, denoise: s.hires.denoise, hires_steps: s.hires.steps }), finish ? words(finish) : '', {}, differs)
    if (differs) lines[lines.length - 1].finish = mine
  }
  if (s.denoise != null) line('denoise', t('From a picture'), '', t('denoising strength {0}', s.denoise), '', null, false)
  if (!lorasInWords(read) && read.loras.length) {
    const tags = loraTags(read)
    const missing = tags.some((tag) => !nowWords.toLowerCase().includes(tag.toLowerCase()))
    line('loras', 'LoRAs', 'LoRAs', read.loras.map((lora) => `${shortModel(lora.name)} ${loraWeights(lora)}`).join(', '), '', {}, missing)
  }
  return lines
}

/** The lines that are taken though the fields `left` are pinned. */
export const freeLines = (lines: ReadLine[], left: Pin[]) => lines.filter((line) => line.key === 'loras' || line.finish || Object.keys(line.take ?? {}).some((field) => !holds(left, field)))

/** The request with the given lines taken; a NyxDiffusion picture's cards and regions come whole
 * with all of them, another file's words hold its cards, so the chosen ones are cleared then.
 * The LoRA tags go at the end of the words as they then are. */
export function takeLines(read: FileRead, request: SheetRequest, lines: ReadLine[], all: boolean): SheetRequest {
  // Styles taken, or all of it: those of the form go with their words first.
  const words = lines.some((line) => line.key === 'words' && line.take)
  const cards = all || lines.some((line) => line.key === 'cards' && line.take)
  let next: SheetRequest = cards ? { ...unwritten(request), cards: [], pieces: undefined } : { ...request }
  for (const line of lines) {
    if (!line.take || line.key === 'loras') continue
    next = { ...next, ...line.take }
  }
  if (all) {
    if (read.format === 'nyxdiffusion') next = { ...next, cards: read.take.cards ?? [], regions: read.take.regions }
    else next = { ...next, cards: [], regions: undefined }
  }
  if (lines.some((line) => line.key === 'loras' && line.take)) {
    const tags = loraTags(read).filter((tag) => !next.prompt.toLowerCase().includes(tag.toLowerCase()))
    next = { ...next, prompt: joinWords([next.prompt, tags.join(', ')]) }
  }
  // The file's words have those of its styles in them; without its words the styles write their own.
  if (cards && !words) next.cards = next.cards.map(({ source, name }) => ({ source, name }))
  if (cards) next.loras = undefined
  return next
}
