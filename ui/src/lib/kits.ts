import { t } from '@/lib/i18n'
import { shortSize } from '@/lib/civitai'
import type { CivitaiDownload, Kit, KitId } from '@/types'

/** What each set of models is for, in one line; the server's list has its name, licence and files. */
export const KIT_WORDS: Record<KitId, { title: string; about: string }> = {
  colour: { title: t('Colour a black-and-white photo'), about: t('Fix › Colorize guesses the colours of skin, sky, leaves and more with it.') },
  face: { title: t('Animate a face'), about: t('Fix › LivePortrait makes a video in which the face of the picture follows a video of yours.') },
  faces: { title: t('Find faces'), about: t('Finds the face on a reference image, for Another face in Inpaint and for ADetailer.') },
  'text-light': { title: t('Find text: fast'), about: t('Finds and reads the letters in a picture. Small and quick.') },
  'text-full': { title: t('Find text: precise'), about: t('Also finds large, faint and handwritten letters. Slower.') },
  edit: { title: t('Edit with words'), about: t('For Fix › Change and Relight: say what to change, and the model redraws the picture.') },
  control: { title: t('ControlNet for Anatomy and Inpaint'), about: t('Depth, skeleton and outline for SDXL checkpoints, and cleaner repainting of a spot.') },
  'control-flux1': { title: t('ControlNet for {0}', 'FLUX.1 dev'), about: t('Follows the edges, soft edges, depth, pose or light and dark of a picture.') },
  'control-zimage': { title: t('ControlNet for {0}', 'Z-Image Turbo'), about: t('Follows the edges, strokes, depth, pose or light and dark of a picture.') },
  'control-qwen': { title: t('ControlNet for {0}', 'Qwen-Image'), about: t('Follows the edges, strokes, depth, pose or light and dark of a picture.') },
  'control-qwen21': { title: t('ControlNet for {0}', 'Qwen-Image 2.1'), about: t('Follows the lines, strokes, depth, pose or light and dark of a picture. Not for commercial use.') },
  'control-anima': { title: t('ControlNet for {0}', 'Anima'), about: t('Five small models: lines, strokes, depth, pose, and one for any drawing.') },
  'control-moss': { title: t('ControlNet for {0}', 'MOSS-Image'), about: t('Three LoRAs that follow the edges, depth or pose of a picture.') },
  cutout: { title: t('Remove the background'), about: t('Cut-outs with a transparent background, and masks of the figure.') },
  masks: { title: t('Masks by a click'), about: t('Click an object in Inpaint to select it.') },
  erase: { title: t('Remove objects cleanly'), about: t('Fills the spot from its surroundings before the model’s pass. Without it a large object leaves smudges at a low strength.') },
  tags: { title: t('Read tags off a picture'), about: t('Booru tags of a picture for the prompt, and the check of regions.') },
  transparent: { title: t('Generate on a transparent background'), about: t('For SDXL checkpoints: pictures without a background from the start.') },
  speech: { title: t('Say a text aloud'), about: t('Audio › Speech reads a text in 30 languages, in a voice you describe or in the voice of a recording.') },
  'speech-supertonic': { title: t('Say a text aloud: fast'), about: t('Ten ready voices, 31 languages, no Chinese. Runs on the CPU and leaves the graphics card free.') },
  'speech-omnivoice': { title: t('Say a text aloud: over 600 languages'), about: t('Over 600 languages, very fast. The voice of a recording, or one picked by age, sex and pitch. Not for commercial use.') },
  'speech-qwen': { title: t('Say a text aloud: directed voices'), about: t('Nine ready voices, 10 languages. Told in words how to speak: in a whisper, slowly, angrily.') },
  'speech-qwen-sample': { title: t('Say a text aloud: voice of a recording'), about: t('10 languages, in the voice of a recording of a few seconds.') },
  'speech-kitten': { title: t('Say a text aloud: 68 ready voices'), about: t('15 languages, English and Russian among them, each with voices of its own. A second for a paragraph on a video card.') },
  'speech-gigaedge': { title: t('Say a text aloud: Russian'), about: t('Two voices, a woman’s and a man’s. The smallest one for Russian: reads numbers and dates itself.') },
  'speech-kokoro': { title: t('Say a text aloud: audiobooks in English'), about: t('27 English voices and a few in Spanish, French, Hindi, Italian, Portuguese and Chinese. No Russian.') },
  'speech-pocket': { title: t('Say a text aloud: English, very small'), about: t('17 ready voices, or the voice of a recording. English only.') },
  'speech-ming': { title: t('Say a text aloud: a voice you describe'), about: t('A voice described in words, or that of a recording: English, Chinese, Japanese, Korean, German, French, Spanish. No Russian.') },
  'speech-zonos': { title: t('Say a text aloud: a voice at once'), about: t('The voice of a recording in 9 languages, a sentence in a third of a second. No Russian.') },
  'speech-cosyvoice': { title: t('Say a text aloud: a voice across languages'), about: t('The voice of a recording speaks 9 languages, Russian among them, whatever language it was recorded in.') },
  'speech-chatterbox': { title: t('Say a text aloud: 21 languages, one voice'), about: t('The voice of a recording speaks European and Asian languages. Not for Russian or Japanese.') },
  'speech-vibevoice': { title: t('Say a text aloud: English and Chinese'), about: t('The voice of a recording in English and Chinese.') },
  'speech-dots': { title: t('Say a text aloud: 48 kHz'), about: t('Sound at 48 kHz, in the voice of a recording or one the model picks. For cards with 12 GB and more.') },
  'speech-indextts': { title: t('Say a text aloud: 5 languages, one voice'), about: t('The voice of a recording in English, Chinese, Japanese, Spanish and Arabic. Large companies need a licence of their own from bilibili.') },
  'speech-higgs': { title: t('Say a text aloud: 17 languages, one voice'), about: t('The voice of a recording speaks 17 languages, Russian among them, cleanly and with the right stress. Not for commercial use.') },
  'speech-fish': { title: t('Say a text aloud: 44.1 kHz, 13 languages'), about: t('The voice of a recording at 44.1 kHz. For cards with 12 GB and more. Not for commercial use.') },
  'speech-kitten-full': { title: t('Say a text aloud: 92 characters or your voice'), about: t('Announcers, storytellers, children, grandmothers in 8 languages, 7 of them Russian, or the voice of a recording. Companies earning over a million dollars a year need a licence of their own.') },
  'speech-voxtral': { title: t('Say a text aloud: 20 ready voices'), about: t('English, German, Spanish, French, Italian, Portuguese, Dutch, Hindi and Arabic. Reads numbers and dates well. Not for commercial use.') },
  'speech-moss': { title: t('Say a text aloud: 17 languages, a free licence'), about: t('The voice of a recording speaks 17 languages at 48 kHz, Russian among them; without a recording the model picks a voice. For cards with 16 GB and more.') },
  'speech-breeze': { title: t('Say a text aloud: a described or recorded voice'), about: t('English and Chinese, in a voice described in words or that of a recording. Not for commercial use.') },
  'speech-words': { title: t('Subtitles from speech'), about: t('Writes down what is said in a video or a sound, with the time of each word. 30 languages. For Video › Edit video and for voice samples.') },
  'sound-stable': { title: t('Sounds and music by words'), about: t('Stable Audio 3, two small models: sounds, and music without a voice, up to 2 minutes, in a second or two. Companies earning over a million dollars a year need a licence of their own.') },
  'song-minimax': { title: t('Songs: MiniMax Music 3'), about: t('Songs of up to 5 minutes from a description and their words. Companies earning over 20 million dollars a year need a licence of their own.') },
  'song-yue': { title: t('Songs: YuE2'), about: t('Songs of up to 6 minutes, composed as a score first. Made for English and Chinese; other languages work too: a song in Russian was tried and sounded clean. It always sings, music without a voice is not for it. Not for commercial use.') },
  'sound-effects': { title: t('Sounds by words'), about: t('Audio › Sounds and music: rain, steps, a door, up to 30 seconds. Told in English or Chinese.') },
  'video-words': { title: t('Video from words'), about: t('Wan 2.2 14B: 5-second videos without sound, with fast LoRAs for drafts.') },
  'video-picture': { title: t('Video from a picture'), about: t('Wan 2.2 14B: starts on your picture, ends on it, or goes from one to another. With fast LoRAs for drafts.') },
  'video-ltx': { title: t('Video with sound'), about: t('LTX-2.5: videos of up to 15 seconds with sound and speech, from words or from a picture.') },
  'video-ltx23': { title: t('Video with sound: LTX-2.3'), about: t('LTX-2.3: videos of up to 15 seconds with sound and speech, from words or from a picture. Open to download without an account.') },
  'video-hunyuan': { title: t('Video from words: HunyuanVideo 1.5'), about: t('Videos of 5 seconds without sound; one model file in place of the two of Wan 2.2. The licence does not cover the EU, the UK and South Korea.') },
  'video-hunyuan-picture': { title: t('Video from a picture: HunyuanVideo 1.5'), about: t('A picture comes to life in 8 steps, without sound. The licence does not cover the EU, the UK and South Korea.') },
  'video-scail': { title: t('A character put into a video'), about: t('SCAIL-2: the character of a picture moves as somebody in a video moves, or takes their place in it.') },
  'video-control': { title: t('Video that follows a video'), about: t('Wan VACE 2.1, the small one: repeats the poses, depth or outlines of another video, or starts and ends on your pictures. To put a person from a picture into a video, take the 14B model.') },
  'video-larger': { title: t('Enlarge a video ×2'), about: t('For Video › Enlarge video: every frame twice as large and sharper, without flicker between frames.') },
  'video-larger-4': { title: t('Enlarge a video ×4'), about: t('For Video › Enlarge video: small videos four times as large.') },
  'mesh-pixal': { title: t('3D model with colours'), about: t('Pixal3D: the shape and its colours, close to the picture, and the cut of its background.') },
  'mesh-picture': { title: t('3D model from a picture'), about: t('Hunyuan 3D 2.1: the shape of an object from one picture of it, without colours, and the cut of its background. The licence does not cover the EU, the UK and South Korea.') },
  anima: { title: t('Anima: drawn pictures'), about: t('Takes plain words, tags, or both. Uses LoRAs made for Anima. The model is not for commercial use, its pictures may be.') },
  noobai: { title: t('NoobAI XL: drawn pictures'), about: t('Takes booru tags. Uses LoRAs made for NoobAI and Illustrious. Not for commercial use, its pictures included.') },
  illustrious: { title: t('Illustrious XL: drawn pictures'), about: t('Takes booru tags. Uses LoRAs made for Illustrious and NoobAI.') },
  pony: { title: t('Pony Diffusion V6: cartoons and anime'), about: t('Takes tags and plain words, and wants a row of score tags first. Uses LoRAs made for Pony.') },
  anime: { title: t('Animagine XL: drawn pictures'), about: t('Takes booru tags. Uses LoRAs made for SDXL.') },
  photo: { title: t('Photos and any scene'), about: t('Lifelike pictures from a description in plain words. Uses LoRAs made for Z-Image.') },
  realvis: { title: t('RealVisXL: lifelike pictures'), about: t('Lifelike pictures from short descriptions, and takes a negative prompt. Uses LoRAs made for SDXL.') },
  krea: { title: t('Large, for detail and style'), about: t('Pictures from a detailed description, photographed or drawn, with readable lettering in them.') },
  moss: { title: t('MOSS-Image: pictures from words'), about: t('Photographed or drawn, with English and Chinese lettering. Takes a negative prompt.') },
  flux1: { title: t('FLUX.1 dev: pictures from words'), about: t('Lifelike or drawn, with English lettering. Most FLUX LoRAs are made for it. Not for commercial use.') },
  'flux1-schnell': { title: t('FLUX.1 schnell: pictures in 4 steps'), about: t('The fast FLUX.1 with a free licence: a picture in a few seconds.') },
  'flux3-klein': { title: t('FLUX.3 klein: pictures from words, and changes to them'), about: t('Draws and also edits: give it a picture and say what to change. Lifelike or drawn, with English lettering. The licence limits commercial use.') },
  chroma: { title: t('Chroma: pictures from words'), about: t('Photographed, painted or drawn, by a model with a free licence. Takes a negative prompt, and draws better with one.') },
  ernie: { title: t('ERNIE-Image Turbo: pictures from words'), about: t('A picture in 8 steps, photographed or drawn, strong at posters and long lettering in English and Chinese. Free licence.') },
  ideogram: { title: t('Ideogram 4: pictures from words'), about: t('Lettering, posters and photographs, laid out exactly. Its own filter refuses some prompts, harmless ones too, with a grey picture. Not for commercial use.') },
  ideogram46: { title: t('Ideogram 4.6: pictures from words, and changes to them'), about: t('Draws and also edits: give it a picture and say what to change. Strong at lettering and layout. Commercial use only by those who make less than a million US dollars a year.') },
  'qwen-image': { title: t('Qwen-Image 2512: pictures from words'), about: t('Follows long descriptions closely, lifelike or drawn, with English and Chinese lettering. Slow: 50 steps, or 4 to 8 with a Lightning LoRA.') },
  'h3-image': { title: t('MiniMax H3 Image: large pictures'), about: t('Pictures of 2048 × 2048 in 6 steps, also from up to three reference images. The licence does not cover the EU, the UK, South Korea and the USA.') },
  'krea-raw': { title: t('Krea 2 Raw: the model before Turbo'), about: t('Takes a CFG and a negative prompt, and LoRAs trained on it. Slower: 28 to 52 steps, or 8 with the Turbo LoRA.') },
  'krea-look': { title: t('Krea 2: follow a person'), about: t('The person or the face of a reference image, for Krea 2. Not for commercial use.') },
  'krea-pose': { title: t('Krea 2: follow a pose'), about: t('The pose of a reference image, for Krea 2.') },
  light: { title: t('For weaker video cards'), about: t('The smallest download. Draws and paints in many styles, at a smaller size.') },
}

/** The speech engines, in the order they are offered. */
export const SPEECH_KITS = ['speech', 'speech-supertonic', 'speech-omnivoice', 'speech-qwen', 'speech-qwen-sample',
  'speech-kitten', 'speech-gigaedge', 'speech-kokoro', 'speech-pocket', 'speech-ming', 'speech-zonos',
  'speech-cosyvoice', 'speech-chatterbox', 'speech-vibevoice', 'speech-dots', 'speech-indextts',
  'speech-moss', 'speech-higgs', 'speech-kitten-full', 'speech-voxtral', 'speech-fish', 'speech-breeze'] as const satisfies readonly KitId[]

/** The video models offered in the Video station while there is none. */
export const VIDEO_KITS = ['video-words', 'video-picture', 'video-ltx'] as const satisfies readonly KitId[]

/** The model offered in the 3D station while there is none. */
export const MESH_KITS = ['mesh-picture', 'mesh-pixal'] as const satisfies readonly KitId[]

/** The models offered while there is none, in this order (Compose, Starters). */
export const STARTERS = ['anime', 'photo', 'krea', 'edit', 'light'] as const satisfies readonly KitId[]
export type StarterId = (typeof STARTERS)[number]
/** The cards with a choice of model: the recommended one first. The card keeps the name of its first set of old. */
const CHOICES: Partial<Record<StarterId, readonly KitId[]>> = {
  anime: ['anima', 'noobai', 'illustrious', 'pony', 'anime'],
  photo: ['photo', 'realvis'],
}
const CARD_TITLES: Partial<Record<StarterId, string>> = { anime: t('Anime'), photo: t('Photos and any scene') }
/** The sets a card offers, those alone the server has. */
export const choicesOf = (card: StarterId, kits: Kit[] | null): readonly KitId[] => {
  const all = CHOICES[card] ?? [card]
  const here = kits ? all.filter((id) => kits.some((kit) => kit.id === id)) : all
  return here.length ? here : [card]
}
/** What a card is for, whichever of its models is shown. */
export const cardTitle = (card: StarterId) => CARD_TITLES[card]
/** Every set the cards offer, in the order of the page. */
export const STARTER_KITS: readonly KitId[] = STARTERS.flatMap((card) => [...(CHOICES[card] ?? [card])])
/** What a set is for as a model to start with, where a tool names it otherwise. */
export const STARTER_WORDS: Partial<Record<KitId, { title: string; about: string }>> = {
  edit: { title: t('Fast, and edits pictures'), about: t('Makes a picture in a few steps from plain words, and changes finished ones the same way.') },
}

/** How to write a prompt for a generative model, as its own page says it. */
export const KIT_PROMPTS: Partial<Record<KitId, string>> = {
  anima: t('Plain sentences, booru tags or both: tags first, then a sentence or two saying the same. Write safe among the tags to keep the picture decent. A negative prompt does nothing.'),
  noobai: t('Booru tags: masterpiece, best quality, newest, absurdres, highres, safe, then who (1girl, 1boy), the character, the series, the artist and the rest. In the negative prompt: nsfw, worst quality, old, early, low quality, lowres, signature, username, logo, bad hands.'),
  illustrious: t('Booru tags: masterpiece, best quality, then who (1girl, 1boy), the character, the series and the rest. In the negative prompt: nsfw, worst quality, low quality, lowres, signature, username, bad hands.'),
  pony: t('Always first: score_9, score_8_up, score_7_up, score_6_up, score_5_up, score_4_up. Then source_anime or source_cartoon, rating_safe, and the picture in plain words or tags. It needs no negative prompt.'),
  realvis: t('Short descriptions in English, separated by commas: who or what, the surroundings, the light, the lens. In the negative prompt: bad hands, bad anatomy, ugly, deformed. Its author advises the sampler DPM++ SDE, the schedule type Karras and 30 steps or more.'),
  anime: t('Booru tags in this order: who (1girl, 1boy), the character, the series, the rating, then the rest. At the end masterpiece, high score, great score, absurdres.'),
  photo: t('Describe the picture in plain words, in detail. Writes English and Chinese lettering in it. A negative prompt does nothing.'),
  krea: t('Describe the picture in plain words, in detail: who or what, the surroundings, the light, the style last. A negative prompt does nothing.'),
  'krea-raw': t('Describe the picture in plain words, in detail. Lettering goes in quotation marks. A negative prompt works.'),
  moss: t('Describe the picture in plain words or by tags, best in English. Lettering goes in quotation marks, in English or Chinese. A negative prompt works.'),
  flux1: t('Describe the picture in plain English, in detail. Lettering goes in quotation marks. A negative prompt does nothing; Distilled CFG says how closely it follows the words.'),
  'flux1-schnell': t('Describe the picture in plain English, in detail. Lettering goes in quotation marks. A negative prompt does nothing.'),
  'flux3-klein': t('Describe the picture in plain English and in detail: a few words give a plain picture. Lettering goes in quotation marks. A negative prompt does nothing.'),
  chroma: t('Describe the picture in plain English, in detail, and say whether it is a photograph, a painting or a drawing. Lettering goes in quotation marks. A negative prompt works and helps: low quality, blurry, deformed.'),
  ernie: t('Describe the picture in plain words, in detail, in English or Chinese: a few words give a plain picture. Lettering goes in quotation marks. A negative prompt does nothing.'),
  ideogram: t('Describe the picture in plain words: the text encoder writes them out as the detailed caption the model reads. Lettering goes in quotation marks. A caption in JSON goes in as it is. A negative prompt does nothing.'),
  ideogram46: t('Describe the picture in plain words: the text encoder writes them out as the detailed caption the model reads. Lettering goes in quotation marks. A caption in JSON goes in as it is. A negative prompt does nothing.'),
  'qwen-image': t('Describe the picture in plain words, in detail, in English or Chinese. Lettering goes in quotation marks. A negative prompt works.'),
  'h3-image': t('Describe the picture in plain words, in detail. Lettering goes in quotation marks. A negative prompt does nothing.'),
  edit: t('Say in plain words what to draw, or what to change in a picture. Lettering may come out wrong. A negative prompt does nothing.'),
  light: t('Short descriptions separated by commas: who or what, the surroundings, the light, the style.'),
  'video-words': t('Describe the scene and the movement in plain words. The more detail there is, the richer the video.'),
  'video-picture': t('Describe in plain words how the picture comes to life: who moves and how. The more detail there is, the richer the video.'),
  'video-hunyuan': t('Describe the scene, the movement and the camera in full sentences.'),
  'video-hunyuan-picture': t('Say what moves and how: the picture itself is seen already.'),
  'video-scail': t('Describe the character and what they do, then the place.'),
  'video-ltx23': t('Describe the scene, the movement and the camera in plain words, then what is heard. What someone says goes into Spoken words, or into the prompt in quotation marks.'),
  'video-control': t('Describe the whole scene in plain words, also what stays as it is in the video it follows.'),
  'video-ltx': t('Describe the scene, the movement and the camera in plain words, then what is heard. What someone says goes into Spoken words, or into the prompt in quotation marks.'),
}

export interface KitState {
  state: 'missing' | 'waiting' | 'running' | 'failed' | 'ready'
  /** Bytes here or come so far, of kit.size. */
  done: number
  error: string
  /** The site of a file that failed gave no answer. */
  unreached: boolean
  /** A file that failed was asked of ModelScope. */
  mirrored: boolean
  jobs: CivitaiDownload[]
}

/** The set a card shows: the one chosen there; else the one ticked, on its way, left unfinished or
 * installed, so that nobody loses sight of what they have; else the recommended one. */
export function shownOf(card: StarterId, state: { kits: Kit[] | null; downloads: CivitaiDownload[]; kitsWanted: KitId[]; kitsPicked: KitId[]; kitsChosen: Record<string, string> }): KitId {
  const ids = choicesOf(card, state.kits)
  const chosen = ids.find((id) => id === state.kitsChosen[card])
  if (chosen || ids.length === 1) return chosen ?? ids[0]
  const states = new Map((state.kits ?? []).map((kit) => [kit.id, kitState(kit, state.downloads).state]))
  const one = (...wanted: KitState['state'][]) => ids.find((id) => wanted.includes(states.get(id) ?? 'missing'))
  return ids.find((id) => state.kitsPicked.includes(id)) ?? one('running', 'waiting') ?? one('failed')
    ?? ids.find((id) => state.kitsWanted.includes(id)) ?? one('ready') ?? ids[0]
}

const live = (job: CivitaiDownload | undefined) => job?.state === 'waiting' || job?.state === 'running'

/** How far a set is: its files on disk, and the latest download of each that is not. */
export function kitState(kit: Kit, downloads: CivitaiDownload[]): KitState {
  let done = 0
  const jobs: CivitaiDownload[] = []
  for (const file of kit.files) {
    if (file.here) {
      done += file.size
      continue
    }
    // The last one asked for: an earlier one may have failed. A file two sets share is one download.
    const job = downloads.filter((one) => one.kind === 'kit' && one.file === file.name && one.folder === file.folder).at(-1)
    if (!job) continue
    jobs.push(job)
    if (job.state === 'done') done += file.size
    else if (live(job)) done += Math.min(job.done, file.size)
  }
  // A file shared with another set may be on its way for that one alone: this set still waits to be asked for.
  const missing = kit.files.filter((file) => !file.here).length
  const asked = jobs.some((job) => live(job) && job.kit === kit.id) || jobs.filter((job) => live(job) || job.state === 'done').length === missing
  const running = asked ? jobs.filter(live) : []
  const failed = jobs.find((job) => job.state === 'failed')
  const state = kit.ready ? 'ready' : running.some((job) => job.state === 'running') ? 'running' : running.length ? 'waiting' : failed ? 'failed' : 'missing'
  const unreached = state === 'failed' && jobs.some((job) => job.state === 'failed' && !!job.unreached)
  const mirrored = state === 'failed' && jobs.some((job) => job.state === 'failed' && job.from === 'modelscope')
  return { state, done, error: state === 'failed' ? (failed?.error ?? '') : '', unreached, mirrored, jobs: running }
}

/** Several sets counted as one, a file that two of them share once: how much of them there is. */
export function together(kits: Kit[], downloads: CivitaiDownload[]): { size: number; done: number } {
  const files = new Map(kits.flatMap((kit) => kit.files).map((file) => [`${file.folder}\n${file.name}`.toLowerCase(), file]))
  const all = { ...kits[0], files: [...files.values()] }
  return { size: all.files.reduce((sum, file) => sum + file.size, 0), done: kits.length ? kitState(all, downloads).done : 0 }
}

/** The sets that were asked for and neither came whole nor are on their way: stopped, failed, or
 * left by a program that was closed. */
export const unfinished = (kits: Kit[] | null, downloads: CivitaiDownload[], wanted: KitId[]) =>
  (kits ?? []).filter((kit) => wanted.includes(kit.id) && ['missing', 'failed'].includes(kitState(kit, downloads).state))

/** What a set asks of the video card, and whether the one here has less; '' when that is not known. */
export function kitMemory(kit: Kit, card: number): { line: string; short: boolean } {
  if (!kit.memory) return { line: '', short: false }
  const gb = card / 1024 ** 3
  // A card of 12 GB says a little less than 12.
  return card && gb < kit.memory - 0.6
    ? { line: t('Needs about {0} GB of video memory, this card has {1}: it may be slow or fail.', kit.memory, Math.round(gb)), short: true }
    : { line: t('Needs about {0} GB of video memory.', kit.memory), short: false }
}

/** What a set asks of the computer's own memory, and whether the one here has less; '' when it asks nothing special. */
export function kitRam(kit: Kit, memory: number): { line: string; short: boolean } {
  if (!kit.ram) return { line: '', short: false }
  const gb = memory / 1024 ** 3
  // 48 GB in the shop is a little less to the system.
  return memory && gb < kit.ram * 0.95
    ? { line: t('Needs about {0} GB of RAM, this computer has {1}: it may be very slow or fail.', kit.ram, Math.round(gb)), short: true }
    : { line: t('Needs about {0} GB of RAM.', kit.ram), short: false }
}

/** What is still to come, as its button says it. */
export const kitMissing = (kit: Kit) => shortSize(kit.missing)

/** The size of a set; where a part of it is here already, that part and what is still to come. */
export const kitSizes = (kit: Kit) =>
  kit.missing > 0 && kit.missing < kit.size
    ? t('{0}, {1} already here, {2} to download', shortSize(kit.size), shortSize(kit.size - kit.missing), shortSize(kit.missing))
    : shortSize(kit.size)
