import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Dialog } from 'radix-ui'
import { ArrowRight, Download, Expand, Film, Gauge, Link2, Maximize2, Pencil, Scissors, Trash2, Volume2, Waves, X } from 'lucide-react'
import { api } from '@/api'
import { KitInstall } from '@/components/KitInstall'
import { NoModel } from '@/components/NoModel'
import { EmptyState } from '@/components/ui/empty'
import { Button, QUIET_LINK, ReasonButton } from '@/components/ui/button'
import { SeedField } from '@/components/ui/number'
import { weightText } from '@/lib/loras'
import { lastSeedOf } from '@/lib/numbers'
import type { Seed } from '@/lib/seeds'
import { Field, Input, SectionName, Select, SliderField, SwitchField, Textarea, ToggleGroup, TEXTAREA } from '@/components/ui/controls'
import { useVariants, VariantsField } from '@/components/Variants'
import { percent, standing } from '@/lib/stage'
import { cn } from '@/lib/utils'
import { WordsField } from '@/components/WordsField'
import { useStationChoice } from '@/components/ModelPart'
import { useDeleteMade, useMade } from '@/lib/deleteMade'
import { t } from '@/lib/i18n'
import { VIDEO_KITS } from '@/lib/kits'
import { shortModel } from '@/components/CardMark'
import { GgufNote, JobBar } from '@/components/Sheet'
import { jobLine, roughly } from '@/components/Shell'
import { AddFilm, FilmsComing, FilmsSaving } from '@/components/AddFilm'
import { saveFilm } from '@/lib/saveFilms'
import { useTakeFilms } from '@/lib/takeFilms'
import { MadeActions, MadeWords } from '@/components/MadeWith'
import { filmFile, filmLabel, filmParameters, filmTitle, goneOf, madeByModel, paramsOf, saidTaken } from '@/lib/made'
import { LoraPlaceContext, lorasGone, useFilmLoras } from '@/lib/loraPlace'
import { useStore } from '@/store'
import { FilmLoras } from '../compose/Chips'
import { Shelf } from '../compose/Shelf'
import { FilmEditor } from './FilmEditor'
import { FrameSlot, MIDDLE, Stage, type Crop } from './Stage'
import { SOUND_FILES } from '../audio/AudioStation'
import { soundTitle } from '../audio/SoundTable'
import type { FilmEdit, FollowWay, LaterModel, LoopSettings, Picture, Sheet, VideoFamily, VideoOptions } from '@/types'

const FORM_KEY = 'nyxdiffusion.video.form'

interface Form {
  model: string
  prompt: string
  size: string
  seconds: number
  seed: Seed
  fast: boolean
  /** Whether EasyCache skips steps, and its threshold; none chosen yet: the server's. */
  cache: boolean
  threshold?: number
  /** Off: a model that makes the sound with the video leaves it out. */
  sound: boolean
  soundWords: string
  speech: string
  /** Pictures to pass through between the first and the last, in order. */
  between: string[]
  /** The film whose motion the picture takes (Wan Animate). */
  motion: string
  /** Whether the character goes into that film in place of somebody (SCAIL-2), and who that is, in words. */
  replace: boolean
  who: string
  /** What of that film is followed (Wan VACE). */
  follow: FollowWay
  /** A picture of what is to be seen (Wan VACE), '' for none. */
  reference: string
  /** The voice the picture speaks (InfiniteTalk), '' for none. */
  voice: string
  /** A second voice, spoken after the first by the person on the other half, '' for none. */
  voice2: string
  /** The half of the picture the first speaker is on. */
  firstSide: 'left' | 'right'
  /** A size that came with a video's settings and is none of those offered: offered for that model alone. */
  own?: { model: string; size: string }
}

const sizeKey = (width: number, height: number) => `${width}x${height}`

/** The sizes offered for a model: its family's own, or those of all. */
const sizesFor = (video: VideoOptions, name: string, own?: Form['own']) => {
  const offered = video.families[video.models.find((one) => one.name === name)?.family ?? '']?.sizes ?? video.sizes
  const [width, height] = (own?.model === name ? own.size : '').split('x').map(Number)
  return width && height && !offered.some((one) => one.width === width && one.height === height) ? [...offered, { label: '', width, height }] : offered
}

/** The model to start with: one that makes a video from words alone, before those that need a picture, a voice or a film. */
function firstModel(video: VideoOptions) {
  const needs = ({ family }: { family: string }) => {
    const { motion, pictureNeeded, voiceNeeded } = video.families[family]
    return motion ? 2 : pictureNeeded || voiceNeeded ? 1 : 0
  }
  return [0, 1].map((most) => video.models.find((one) => needs(one) <= most)).find(Boolean) ?? video.models[0]
}

function startForm(video: VideoOptions): Form {
  const model = firstModel(video)
  const family = model ? video.families[model.family] : undefined
  const usual: Form = {
    model: model?.name ?? '',
    prompt: '',
    size: family ? sizeKey(family.defaults.width, family.defaults.height) : '',
    seconds: family?.defaults.seconds ?? 5,
    seed: -1,
    fast: !!family?.fast,
    cache: false,
    sound: true,
    soundWords: '',
    speech: '',
    between: [],
    motion: '',
    replace: false,
    who: '',
    follow: 'pose',
    reference: '',
    voice: '',
    voice2: '',
    firstSide: 'left',
  }
  try {
    const kept = JSON.parse(localStorage.getItem(FORM_KEY) || 'null') as Partial<Form> | null
    if (!kept) return usual
    // The pictures, films and voices chosen are there until the page is loaded anew.
    const merged = { ...usual, ...kept, between: [], motion: '', reference: '', voice: '', voice2: '', ...left.form }
    if (merged.firstSide !== 'right') merged.firstSide = 'left'
    if (!video.models.some((one) => one.name === merged.model)) merged.model = usual.model
    const sizes = sizesFor(video, merged.model, merged.own)
    if (!sizes.some((one) => sizeKey(one.width, one.height) === merged.size)) {
      const own = video.families[video.models.find((one) => one.name === merged.model)?.family ?? '']?.defaults
      merged.size = own ? sizeKey(own.width, own.height) : usual.size
    }
    return merged
  } catch {
    return usual
  }
}

/** The films through keyframes on a sheet: for each, its stretches in order, those of which all
 * are there (the finished version of a stretch in its place). */
export function stretchesOf(films: Picture[]): Picture[][] {
  const groups = new Map<number, Picture[]>()
  for (const film of films) {
    const keys = film.params.keys
    if (!keys || film.kind !== 'draft') continue
    groups.set(keys.film, [...(groups.get(keys.film) ?? []), film])
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, group]) => [...group].sort((a, b) => a.params.keys!.part - b.params.keys!.part))
    .filter((group) => group.length === group[0].params.keys!.of && group.every((film, part) => film.params.keys!.part === part))
}

/** The edit that joins films one after another, each starting where the one before ends: each
 * after the first starts a frame in, as that frame is the one the film before ended on. */
export function joinClips(films: { id: string; film: Picture }[]): FilmEdit {
  const clips = films.map(({ id, film }, part) => {
    const about = film.video ?? { frames: 1, fps: 24, seconds: 0, sound: false }
    return { id, from: part ? 1 / about.fps : 0, to: Math.floor((about.frames / about.fps) * 1000) / 1000, speed: 1, fade: 0 }
  })
  return { clips, music: null, sound: true, titles: [], shape: 'film', fit: 'crop' }
}

/** The stretches of a film through keyframes joined into one, each in its finished version if any. */
export function joinEdit(stretches: Picture[]): FilmEdit {
  return joinClips(stretches.map((film) => ({ id: film.finished || film.id, film })))
}

/** A film shown as `id` and the films it carries on, going back from one to the one it started
 * from the end of (params.after, a draft or its finished version), the first one first. */
export function chainOf(id: string, film: Picture, films: Picture[]): { id: string; film: Picture }[] {
  const byId = new Map(films.map((one) => [one.id, one]))
  const byFinished = new Map(films.filter((one) => one.finished).map((one) => [one.finished!, one]))
  const chain = [{ id, film }]
  const seen = new Set([film.id])
  for (let at = film; at.params.after; ) {
    const before = byId.get(at.params.after) ?? byFinished.get(at.params.after)
    if (!before || seen.has(before.id)) break
    seen.add(before.id)
    chain.unshift({ id: at.params.after, film: before })
    at = before
  }
  return chain
}

/** One film on a sheet: its first frame, playing without sound while the pointer is on it. */
function FilmTile({ film, chosen, onOpen, onLarge, onKeyDown }: { film: Picture; chosen: boolean; onOpen: () => void; onLarge: () => void; onKeyDown: (event: KeyboardEvent) => void }) {
  const player = useRef<HTMLVideoElement>(null)
  const about = film.video
  return (
    <button
      type="button"
      data-film={film.id}
      aria-pressed={chosen}
      title={t('Double-click to see it large')}
      onClick={onOpen}
      onDoubleClick={onLarge}
      onKeyDown={onKeyDown}
      onMouseEnter={() => void player.current?.play().catch(() => undefined)}
      onMouseLeave={() => {
        const element = player.current
        if (element) {
          element.pause()
          element.currentTime = 0
        }
      }}
      aria-label={filmTitle(film)}
      className={cn('group relative overflow-hidden rounded-md border bg-muted outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring',
        chosen ? 'border-chosen ring-2 ring-chosen' : 'hover:border-foreground/40')}
      style={{ aspectRatio: `${film.width} / ${film.height}`, maxWidth: Math.round((420 * (film.width || 1)) / (film.height || 1)) }}
    >
      <video
        ref={player}
        src={api.videoUrl(film.finished || film.id)}
        poster={api.imageUrl(film.finished || film.id, 'thumb')}
        preload="none"
        muted
        loop
        playsInline
        className="size-full object-cover"
      />
      <span className="absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-[hsl(var(--canvas)/0.7)] px-2 py-1 text-left text-2xs text-foreground">
        <span className="flex-1 truncate">
          {[filmLabel(film), about && t('{0} s', about.seconds.toFixed(1))].filter(Boolean).join(' · ')}
          {film.params.enlarged ? ` · ×${Number(film.params.enlarged.scale.toFixed(2))}` : ''}
          {film.params.smoothed ? ` · ${film.params.smoothed.slow ? t('slowed ×{0}', film.params.smoothed.times) : t('smoother ×{0}', film.params.smoothed.times)}` : ''}
          {film.finished ? t(' · finished') : film.params.fast ? t(' · draft') : ''}
        </span>
        {about?.sound && <Volume2 className="size-3" aria-label={t('with sound')} />}
      </span>
    </button>
  )
}

/** A film played with its sound: finish it, or take the frame shown out as a picture for Fix. */
const LOOP_KEY = 'nyxdiffusion.video.loop'

function storedLoop(): LoopSettings {
  const usual: LoopSettings = { how: 'blend', blend: 0.5, trim: true }
  try {
    const kept = JSON.parse(localStorage.getItem(LOOP_KEY) || 'null') as Partial<LoopSettings> | null
    if (!kept) return usual
    const blend = typeof kept.blend === 'number' && kept.blend >= 0.2 && kept.blend <= 2 ? kept.blend : usual.blend
    return { how: kept.how === 'bounce' ? 'bounce' : 'blend', blend, trim: kept.trim !== false }
  } catch {
    return usual
  }
}

/** A seamless loop made of the film shown: blended where it comes round best, or forward and back. */
function LoopMaker({ onLoop }: { onLoop: (settings: LoopSettings) => Promise<void> }) {
  const [settings, setSettingsState] = useState(storedLoop)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const setSettings = (changes: Partial<LoopSettings>) =>
    setSettingsState((was) => {
      const next = { ...was, ...changes }
      localStorage.setItem(LOOP_KEY, JSON.stringify(next))
      return next
    })
  const make = async () => {
    setBusy(true)
    setError('')
    try {
      await onLoop(settings)
    } catch (failed) {
      setError((failed as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section aria-label={t('Make a loop')} className="flex flex-col gap-2 border-t pt-3">
      <div className="flex flex-col gap-1.5">
        <SectionName>{t('Loop')}</SectionName>
        <ToggleGroup columns={2} value={settings.how} onValueChange={(how) => setSettings({ how })}
          items={[{ value: 'blend', label: t('Blend'), hint: t('The end blends into the start where the video loops best') },
            { value: 'bounce', label: t('Back and forth'), hint: t('Video played forward, then backward, without sound') }]} />
      </div>
      {settings.how === 'blend' && (
        <>
          <div>
            <SliderField label={t('Blend')} value={settings.blend} min={0.2} max={2} step={0.1} format={(value) => `${value.toFixed(1)} s`}
              onChange={(blend) => setSettings({ blend: Math.round(blend * 10) / 10 })} />
          </div>
          <SwitchField label={t('Find the best end')} hint={t('Trim the video where the end frames best match the start. Off keeps the original end.')}
            checked={settings.trim} onChange={(trim) => setSettings({ trim })} />
        </>
      )}
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void make()}
        title={t('A new video beside this one that loops seamlessly')}>
        {busy ? t('Making the loop…') : t('Make a loop')}
      </Button>
      {error && <p role="alert" className="w-full text-xs text-destructive">{error}</p>}
    </section>
  )
}

/** A row of the panel: what can be done with the film, or a file of it to save. */
const ROW = 'flex min-h-8 w-full items-center gap-2 rounded-md px-1 py-1 text-left text-sm outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:text-disabled-foreground [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground'

const ENLARGING = 'nyxd.enlarge-video'

/** The model and the scale a film was last enlarged with, kept in this browser. */
function keptEnlarging(): { upscaler: string; scale: number } {
  try {
    const kept = JSON.parse(localStorage.getItem(ENLARGING) ?? '{}')
    return { upscaler: String(kept.upscaler ?? ''), scale: Number(kept.scale) || 2 }
  } catch {
    return { upscaler: '', scale: 2 }
  }
}

function keepEnlarging(kept: { upscaler: string; scale: number }) {
  try {
    localStorage.setItem(ENLARGING, JSON.stringify(kept))
  } catch {
    // Nothing kept: the next film starts at ×2.
  }
}

/** The film chosen, at the right of the videos: played with its sound, and all that can be done with it. */
function ChosenFilm({ film, asked, plays, large, onLarge, onDelete, onClose, onFinish, onFrame, onSound, onLoop, onCarry, onUse, whyNotUse, chain, onChain, onEnlarge, onSmooth }: {
  film: Picture
  /** Chosen by a click: it plays at once, and in a small window the panel is there. The newest one only waits. */
  asked: boolean
  /** Whether it plays at once: not the one that took the place of a deleted one. */
  plays: boolean
  large: boolean
  onDelete: () => void
  onLarge: (large: boolean) => void
  onClose: () => void
  /** Enlarge the film shown by this video upscaler, `scale` times. */
  onEnlarge: (id: string, scale: number, upscaler: string) => void
  onSmooth: (id: string, times: number, slow: boolean) => void
  /** Carry the film shown on from its end; undefined when the model cannot start on a picture. */
  onCarry?: (id: string) => void
  /** Take its words and settings into the form; `whyNotUse` says what is in the way. */
  onUse: (film: Picture) => void
  whyNotUse: string
  /** How many films the film shown and those it carries on make; joined into one by onChain. */
  chain: number
  onChain: (id: string) => void
  onFinish: (id: string) => void
  onFrame: (id: string, at: number) => void
  onSound: (id: string, sound: string) => void
  onLoop: (id: string, settings: LoopSettings) => Promise<void>
}) {
  // The version chosen here; with none chosen the full one, also when it is made while this is open.
  const [picked, setShowing] = useState('')
  const showing = picked || film.finished || film.id
  const [sounds, setSounds] = useState<Picture[]>([])
  const [sound, setSound] = useState('')
  const upscalers = useStore((state) => state.options?.video?.upscalers ?? [])
  const anyScale = useStore((state) => state.options?.video?.enlarge ?? [])
  const ownScale = useStore((state) => state.options?.video?.enlarge_own)
  const [enlarging, setEnlarging] = useState(keptEnlarging)
  const upscaler = upscalers.includes(enlarging.upscaler) ? enlarging.upscaler : upscalers[0]
  const steps = ownScale?.[upscaler] ?? anyScale
  const scale = steps.includes(enlarging.scale) ? enlarging.scale : steps.includes(2) ? 2 : steps[0]
  const enlargeBy = (change: Partial<typeof enlarging>) => {
    const next = { ...enlarging, ...change }
    setEnlarging(next)
    keepEnlarging(next)
  }
  const smoothers = useStore((state) => state.options?.video?.smoothers ?? [])
  const smoothSteps = useStore((state) => state.options?.video?.smooth ?? [])
  const [times, setTimes] = useState(2)
  useEffect(() => {
    api.sounds().then(({ sheets }) => {
      const all = sheets.flatMap((sheet) => sheet.pictures)
      setSounds(all)
      setSound((was) => was || all[0]?.id || '')
    }, () => setSounds([]))
  }, [])
  const soundName = (id: string) => {
    const found = sounds.find((one) => one.id === id)
    return found ? soundTitle(found) : id
  }
  const player = useRef<HTMLVideoElement>(null)
  const fps = film.video?.fps || 24
  const step = (frames: number) => {
    const element = player.current
    if (!element) return
    element.pause()
    element.currentTime = Math.max(0, Math.min(element.duration || 0, element.currentTime + frames / fps))
  }
  const title = filmTitle(film)
  const about = film.video
  const file = filmFile(film)
  // The version made in full has the steps of its own and no fast LoRA or EasyCache.
  const made = showing === film.finished ? { ...film, params: { ...film.params, steps: film.finishedSteps, fast: false, sampling: undefined, skipped: undefined } } : film
  const { model, steps: stepsMade, fast, seed, lora } = paramsOf(made)
  const saves: { label: string; href: string; name: string; hint?: string; as?: 'gif' | 'webm' }[] = [
    { label: t('Save the file'), href: api.toSave(api.videoUrl(showing), `${file}.mp4`), name: `${file}.mp4` },
    { label: t('Save as GIF'), href: api.toSave(api.gifUrl(showing), `${file}.gif`), name: `${file}.gif`, as: 'gif', hint: t('A looping GIF, 480 pixels at most on its long side, for an avatar or a preview') },
    { label: t('Save as WebM'), href: api.toSave(api.webmUrl(showing), `${file}.webm`), name: `${file}.webm`, as: 'webm', hint: t('VP9 with Opus audio: smaller files for the web') },
    { label: t('Save as a wallpaper'), href: api.wallpaperUrl(showing), name: `${file.replace(/^film/, 'wallpaper')}.zip`, hint: t('A zip with the video folder, project file and preview. Unpack it into the Wallpaper Engine projects\\myprojects folder. The wallpaper appears with its title and preview.') },
  ]
  return (
    <aside aria-label={t('Chosen video')}
      className={cn('scroll-thin w-72 shrink-0 flex-col gap-3 overflow-y-auto border-l bg-background p-3 max-xl:absolute max-xl:inset-y-0 max-xl:right-0 max-xl:z-20 max-xl:shadow-elevation-3 min-[1500px]:w-80',
        asked ? 'flex' : 'hidden xl:flex')}>
      <div className="flex items-center gap-1">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</h2>
        <button type="button" aria-label={t('Close')} title={t('Close')} onClick={onClose}
          className="rounded p-1 text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring xl:hidden">
          <X className="size-4" aria-hidden />
        </button>
      </div>
      <video
        key={showing}
        ref={player}
        src={api.videoUrl(showing)}
        poster={api.imageUrl(showing, 'full')}
        controls
        autoPlay={plays}
        preload="metadata"
        loop
        playsInline
        className="max-h-[42vh] w-full shrink-0 rounded-md bg-black object-contain"
        style={{ aspectRatio: `${film.width || 16} / ${film.height || 9}` }}
      />
      <div className="flex gap-1.5">
        <Button size="sm" variant="outline" className="flex-1" onClick={() => step(-1)} title={t('One frame back')}>
          {t('◀ Frame')}
        </Button>
        <Button size="sm" variant="outline" className="flex-1" onClick={() => step(1)} title={t('One frame on')}>
          {t('Frame ▶')}
        </Button>
        <Button size="sm" variant="outline" aria-label={t('See it large')} title={t('See it large')} onClick={() => { player.current?.pause(); onLarge(true) }}>
          <Maximize2 />
        </Button>
      </div>
      {film.finished && (
        <ToggleGroup label={t('Which version')} columns={2} value={showing === film.finished ? film.finished : film.id} onValueChange={setShowing}
          items={[{ value: film.id, label: t('Draft') }, { value: film.finished, label: t('Full steps') }]} />
      )}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs [&>dd]:select-text [&>dd]:break-words [&>dd]:text-right [&>dd]:tabular-nums [&>dt]:text-muted-foreground">
        {about && <><dt>{t('Duration')}</dt><dd>{t('{0} s', about.seconds.toFixed(1))}</dd></>}
        <dt>{t('Resolution')}</dt><dd>{film.width} × {film.height}</dd>
        {about && <><dt>{t('Frames')}</dt><dd>{t('{0} at {1} FPS', about.frames, Math.round(about.fps * 100) / 100)}</dd></>}
        {model && <><dt>{t('Model')}</dt><dd>{model}</dd></>}
        {!!stepsMade && <><dt>{t('Steps')}</dt><dd>{stepsMade}</dd></>}
        {film.params.follow && (
          <>
            <dt>{t('Follows')}</dt>
            <dd>
              {FOLLOW_NAMES[film.params.follow]}
              {!!film.params.unseen && <span className="block text-2xs text-warning">{t('Nobody was detected in {0} of its frames', film.params.unseen)}</span>}
            </dd>
          </>
        )}
        {film.params.replace !== undefined && <><dt>{t('What to make')}</dt><dd>{film.params.replace ? t('Replace the person') : t('Move the picture')}</dd></>}
        {film.params.who && <><dt>{t('Who in the video')}</dt><dd>{film.params.who}</dd></>}
        {fast && lora && <><dt>{t('Fast LoRA')}</dt><dd>{lora}</dd></>}
        {(film.params.loras_on ?? []).map((one) => (
          <Fragment key={one.name}>
            <dt>LoRA</dt>
            <dd title={one.files.join('\n')}>
              {one.name} {weightText(one.weight)}
              {[!one.weight && t('not put on'), one.half && t('{0} half only', `${one.half} noise`), one.layers && t('{0} of its {1} layers fit', one.layers[0], one.layers[1])].filter(Boolean).map((said) => (
                <span key={String(said)} className={cn('block text-2xs', one.layers ? 'text-warning' : 'text-muted-foreground')}>{said}</span>
              ))}
            </dd>
          </Fragment>
        ))}
        {seed !== undefined && <><dt>{t('Seed')}</dt><dd>{String(seed)}</dd></>}
        {showing === film.id && film.params.skipped !== undefined && <><dt>EasyCache</dt><dd>{t('{0} of {1} steps skipped', film.params.skipped, film.params.steps)}</dd></>}
        {about && <><dt>{t('Sound')}</dt><dd>{about.sound ? t('yes') : t('no')}</dd></>}
      </dl>
      {film.params.prompt && !film.params.imported && <MadeWords words={film.params.prompt} />}
      {/* A film made with all the steps already would only come out the same. */}
      {!film.finished && (film.params.fast || film.params.sampling) && !film.params.motion && !film.params.edit && !film.params.warp_loop && (
        <Button size="sm" variant="outline" className="w-full" onClick={() => onFinish(film.id)}
          title={t('Made again with the same seed and the full steps of the model, without the fast LoRA or EasyCache')}>
          {t('Regenerate with all steps')}
        </Button>
      )}
      <div className="flex flex-col border-t pt-2">
        <button type="button" className={ROW} onClick={() => onFrame(showing, player.current?.currentTime ?? 0)}
          title={t('The frame shown, as a picture of its own, picked and opened in Fix')}>
          <Pencil aria-hidden />{t('Send this frame to Fix')}
        </button>
        {madeByModel(film) && <MadeActions row={ROW} text={() => filmParameters(made)} onUse={() => onUse(film)} why={whyNotUse} />}
        {onCarry && (
          <button type="button" className={ROW} onClick={() => onCarry(showing)}
            title={t('A new video starting from this one\'s last frame, so the two play continuously')}>
            <ArrowRight aria-hidden />{t('Continue from the last frame')}
          </button>
        )}
        {chain > 1 && (
          <button type="button" className={ROW} onClick={() => onChain(showing)}
            title={t('This video and the {0} it continues, joined into one video', chain - 1)}>
            <Link2 aria-hidden />{t('Join with preceding videos')}
          </button>
        )}
        {upscalers.length > 0 && steps.length > 0 && (
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-1">
              <button type="button" className={ROW} onClick={() => onEnlarge(showing, scale, upscaler)}
                title={t('A new film beside this one, larger and sharper: {0} adds the detail frame by frame and keeps it steady from one frame to the next', upscaler)}>
                <Expand aria-hidden />{t('Enlarge video')}
              </button>
              {steps.length > 1
                ? <Select label={t('How many times larger')} value={String(scale)} options={steps.map(String)}
                    renderOption={(value) => `×${value}`} className="h-7 w-16 shrink-0 text-xs" onValueChange={(value) => enlargeBy({ scale: Number(value) })} />
                : <span title={t('The only scale this model knows')} className="w-16 shrink-0 px-2 text-xs tabular-nums text-muted-foreground">×{scale}</span>}
            </div>
            {upscalers.length > 1 && (
              <Select label={t('Model that enlarges the video')} value={upscaler} options={upscalers} renderOption={shortModel}
                className="mb-1 h-7 text-xs" onValueChange={(value) => enlargeBy({ upscaler: value })} />
            )}
          </div>
        )}
        {smoothers.length > 0 && smoothSteps.length > 0 && (
          <>
            <div className="flex items-center gap-1">
              <button type="button" className={ROW} onClick={() => onSmooth(showing, times, false)}
                title={t('A new video, the same length but smoother: {0} adds frames between the original frames', smoothers[0])}>
                <Waves aria-hidden />{t('Make it smoother')}
              </button>
              <Select label={t('How many times as many frames')} value={String(times)} options={smoothSteps.map(String)}
                renderOption={(value) => `×${value}`} className="h-7 w-16 shrink-0 text-xs" onValueChange={(value) => setTimes(Number(value))} />
            </div>
            <button type="button" className={ROW} onClick={() => onSmooth(showing, times, true)}
              title={t('A new slow-motion video without sound: {0} adds frames to keep it smooth at the selected speed', smoothers[0])}>
              <Gauge aria-hidden />{t('Slow motion')} ×{times}
            </button>
          </>
        )}
      </div>
      {sounds.length > 0 && (
        <div className="flex flex-col gap-1.5 border-t pt-3">
          <span className="text-xs text-muted-foreground">{t('Video sound')}</span>
          <div className="flex gap-1.5">
            <Select label={t('Video sound')} value={sound} options={sounds.map((one) => one.id)} renderOption={soundName}
              className="h-7 min-w-0 flex-1 text-xs" onValueChange={setSound} />
          </div>
          <Button size="sm" variant="outline" disabled={!sound} onClick={() => onSound(showing, sound)}
            title={t('A new video beside this one with the same frames and sound from Audio')}>
            {t('Use this sound')}
          </Button>
        </div>
      )}
      {!film.params.motion && !film.params.loop && !film.params.warp_loop && <LoopMaker onLoop={(settings) => onLoop(showing, settings)} />}
      <div className="flex flex-col border-t pt-2">
        {saves.map(({ label, href, name, hint, as }) => (
          <a key={label} href={href} download={name} title={hint} className={ROW} onClick={(event) => {
            if (!as) return
            event.preventDefault()
            void saveFilm(showing, as, name)
          }}>
            <Download aria-hidden />{label}
          </a>
        ))}
        <FilmsSaving />
        <SceneWallpaper id={showing} file={file.replace(/^film-?/, '')} />
      </div>
      <div className="border-t pt-2">
        <button type="button" className={cn(ROW, 'text-destructive [&>svg]:text-destructive')} title={t('Delete key on a video in the list does the same')}
          onClick={() => { player.current?.pause(); onDelete() }}>
          <Trash2 aria-hidden />{t('Delete the video')}
        </button>
      </div>
      <Dialog.Root open={large} onOpenChange={onLarge}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.85)]" />
          <Dialog.Content aria-describedby={undefined} className="fixed inset-4 z-50 flex flex-col gap-2 outline-none">
            <div className="flex items-center gap-2">
              <Dialog.Title className="flex-1 text-md font-bold">{title}</Dialog.Title>
              <Dialog.Close aria-label={t('Close')} className="rounded p-1 text-muted-foreground outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
                <X className="size-5" aria-hidden />
              </Dialog.Close>
            </div>
            <video src={api.videoUrl(showing)} poster={api.imageUrl(showing, 'full')} controls autoPlay loop playsInline className="min-h-0 flex-1 rounded-md bg-black object-contain" />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </aside>
  )
}

/** Save the film's first frame as a Wallpaper Engine scene: the picture cut into layers by its
 *  depth, which move with the mouse. The depth is worked out first, so it can take a while. */
function SceneWallpaper({ id, file }: { id: string; file: string }) {
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      const made = await api.sceneWallpaper(id)
      const link = document.createElement('a')
      link.href = URL.createObjectURL(made)
      link.download = `${['scene-wallpaper', file].filter(Boolean).join('-')}.zip`
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 10000)
    } catch (error) {
      useStore.setState({ error: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => void save()}
      title={t('The first frame is cut into depth layers that move with the mouse. Unpack the zip into Wallpaper Engine\'s projects\\myprojects folder; it appears among your wallpapers.')}
      className={ROW}
    >
      <Download aria-hidden />
      {busy ? t('Making the scene…') : t('Save as a scene wallpaper')}
    </button>
  )
}

/** The offered size of the same shape as a film (landscape, portrait or square), the nearest
 * to `now` in area: a character moved as a film moves is made in the film's shape, or the
 * film's people are cut off. `now` when no size has that shape. */
export function sizeLike(sizes: { width: number; height: number }[], width: number, height: number, now: { width: number; height: number }) {
  const shape = (w: number, h: number) => Math.sign(Math.round((w / h) * 100) - 100)
  const alike = sizes.filter((one) => shape(one.width, one.height) === shape(width, height))
  if (!alike.length) return now
  const area = now.width * now.height
  return alike.reduce((best, one) => (Math.abs(one.width * one.height - area) < Math.abs(best.width * best.height - area) ? one : best))
}

/** How many of the newest are shown before the rest is asked for. */
const FILMS_FIRST = 24

/** A film of the station chosen by its first frame: the film whose motion a picture takes. */
function FilmPicker({ label, value, films, empty, onChange }: { label: string; value: string; films: Picture[]; empty?: string; onChange: (id: string, film?: Picture) => void }) {
  const [all, setAll] = useState(false)
  // The one chosen is always seen, wherever it stands.
  const shown = all ? films : films.filter((film, index) => index < FILMS_FIRST || film.id === value)
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      {films.length === 0 ? (
        <p className="text-xs text-muted-foreground">{empty ?? t('Make or edit a video first. The picture\'s character will follow its motion.')}</p>
      ) : (
        <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
          {shown.map((film) => (
            <button
              key={film.id}
              type="button"
              aria-pressed={value === film.id}
              aria-label={filmTitle(film)}
              onClick={() => onChange(value === film.id ? '' : film.id)}
              className={cn('size-12 overflow-hidden rounded-[5px] outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
                value === film.id ? 'ring-2 ring-chosen' : 'opacity-80 hover:opacity-100')}
            >
              <img src={api.imageUrl(film.id, 'thumb')} alt="" loading="lazy" className="size-full object-cover" />
            </button>
          ))}
        </div>
      )}
      {films.length > shown.length && (
        <button type="button" className={cn(QUIET_LINK, 'self-start')} onClick={() => setAll(true)}>
          {t('Show all ({0})', films.length)}</button>
      )}
      <AddFilm variant="outline" className="w-full" onAdded={(film) => onChange(film.id, film)} />
    </div>
  )
}

const FOLLOW_NAMES: Record<FollowWay, string> = { pose: t('Pose'), depth: t('Depth'), lines: t('Outlines'), film: t('The video as it is') }
const FOLLOW_HINTS: Record<FollowWay, string> = {
  pose: t('The people move the same way. Their looks and the place come from the prompt.'),
  depth: t('The place and the movement stay. The surfaces come from the prompt.'),
  lines: t('The drawing stays. The colours and the light come from the prompt.'),
  film: t('For a video that shows poses, depth or outlines already.'),
}

/** The Select's value for "no voice" (a Select has no empty value). */
const NO_VOICE = 'none'

/** The model a form names, or the first there is. */
function chosenModelOf(video: VideoOptions | undefined, name: string | undefined) {
  return video?.models.length ? video.models.find((one) => one.name === name) ?? firstModel(video) : undefined
}

/** What was chosen in the station, kept while another one is open (not over a reload: its pictures may be gone by then). */
const left: {
  form: Partial<Pick<Form, 'between' | 'motion' | 'reference' | 'voice' | 'voice2'>>
  crops: Record<string, Crop>
  after: string
  /** The batches of films through keyframes asked for here: their stretches are joined once all are made. */
  toJoin: { sheet: string; films: number }[]
} = { form: {}, crops: {}, after: '', toJoin: [] }

/** The video models on the disk that cannot be used yet, by name, so that none is looked for in vain. */
function LaterModels({ later }: { later?: LaterModel[] }) {
  if (!later?.length) return null
  const halves = later.filter((one) => one.missing)
  const unnamed = later.filter((one) => !one.missing && one.is === 'Wan 2.2 14B')
  const others = later.filter((one) => !halves.includes(one) && !unnamed.includes(one))
  const lines = [
    ...halves.map((one) => t('{0} is one of the two files of Wan 2.2 14B. The other one is missing: {1}', one.name, one.missing!)),
    ...unnamed.map((one) => t('{0} is one of the two files of Wan 2.2 14B, but its name does not say which: it needs high_noise or low_noise in it.', one.name)),
    ...(others.length ? [t('Not supported yet: {0}', others.map((one) => `${one.name} (${one.is})`).join(', '))] : []),
  ]
  return (
    <div className="flex flex-col gap-1 break-words text-xs leading-snug text-muted-foreground" data-later>
      {lines.map((line) => <p key={line}>{line}</p>)}
    </div>
  )
}

/** The length a film of so many seconds really has: the model takes set numbers of frames (video.py, frames_for). */
function madeSeconds(family: VideoFamily, seconds: number) {
  const [step, plus] = family.grid ?? [1, 0]
  let frames = Math.max(2, Math.round(seconds * family.fps))
  while (frames % step !== plus % step) frames++
  return frames / family.fps
}

export function VideoStation() {
  const video = useStore((state) => state.options?.video)
  const first = useStore((state) => state.videoFirst)
  const jobs = useStore((state) => state.jobs)
  const last = useStore((state) => state.videoLast) ?? ''
  const { setVideoFirst, setVideoLast, takeFrame, watchJobs, cancel, setStationModel } = useStore.getState()
  const [count, setCount] = useVariants('video', video?.most)
  // Which part of each picture is kept, by the picture: chosen again, it is as it was left.
  const [crops, setCrops] = useState(left.crops)
  const [form, setFormState] = useState<Form | null>(() => (video?.models.length ? startForm(video) : null))
  const [sheets, setSheets] = useState<Sheet[]>([])
  /** The film chosen by a click; none: the newest one is in the panel. */
  const [open, setOpen] = useState<Picture | null>(null)
  const [large, setLarge] = useState(false)
  const [editing, setEditing] = useState(false)
  /** The LoRAs stand in place of the videos, to choose from. */
  const [choosing, setChoosing] = useState(false)
  const [error, setError] = useState('')
  // A film to carry on from its end: the new film starts on its last frame.
  const [after, setAfter] = useState(left.after)
  useEffect(() => void Object.assign(left, { crops, after }), [crops, after])
  const [joining, setJoining] = useState(false)
  // Opened with no model here, the form is filled once the first one comes.
  useEffect(() => {
    if (video?.models.length) setFormState((was) => was ?? startForm(video))
  }, [video])
  const setForm = (changes: Partial<Form>) =>
    setFormState((was) => {
      if (!was) return was
      const next = { ...was, ...changes }
      left.form = { between: next.between, motion: next.motion, reference: next.reference, voice: next.voice, voice2: next.voice2 }
      localStorage.setItem(FORM_KEY, JSON.stringify({ ...next, prompt: next.prompt }))
      return next
    })
  const madeChanged = useMade((state) => state.changed)
  const load = useCallback(() => {
    api.videos().then(({ sheets }) => setSheets(sheets), (failed: Error) => setError(failed.message))
  }, [])
  // The films are read again whenever a job of films makes one more or ends.
  const filmsMade = jobs.filter((job) => job.kind === 'video' || job.kind === 'video_upscale' || job.kind === 'video_smooth' || job.kind === 'portrait').map((job) => `${job.id}:${job.done}:${job.state}`).join(',')
  useEffect(() => {
    load()
  }, [load, filmsMade, madeChanged])

  const join = useCallback(async (groups: Picture[][]) => {
    setJoining(true)
    try {
      for (const group of groups) await api.editFilm(joinEdit(group))
      load()
    } catch (failed) {
      setError((failed as Error).message)
    } finally {
      setJoining(false)
    }
  }, [load])
  // The films through keyframes asked for here, joined as soon as every stretch of them is made.
  useEffect(() => {
    for (const waiting of left.toJoin) {
      const sheet = sheets.find((one) => one.id === waiting.sheet)
      const groups = sheet ? stretchesOf(sheet.pictures) : []
      if (groups.length < waiting.films) continue
      left.toJoin = left.toJoin.filter((one) => one !== waiting)
      void join(groups)
    }
  }, [sheets, join])

  const allFilms = useMemo(() => sheets.flatMap((sheet) => sheet.pictures), [sheets])
  // A video just brought in is the one in the panel.
  const added = useTakeFilms((state) => state.added)
  useEffect(() => {
    if (!added) return
    setMoved(added.id)
    setOpen(added)
    useTakeFilms.setState({ added: null })
  }, [added])
  const [moved, setMoved] = useState('') // the film that took the place of a deleted one
  const deleting = useDeleteMade('data-film', allFilms, (ids, next) => {
    const without = (id: string) => (ids.includes(id) ? '' : id)
    if (form) setForm({ motion: without(form.motion), reference: without(form.reference), voice: without(form.voice), voice2: without(form.voice2) })
    setAfter(without)
    setLarge(false)
    if (open) {
      setMoved(next?.id ?? '')
      setOpen(next)
    }
  })
  // The film as it is now, not as it was when it was chosen: its full version may come meanwhile.
  const inPanel = open ? allFilms.find((film) => film.id === open.id) ?? open : allFilms[0]
  const filmJobs = jobs.filter((job) => (job.kind === 'video' || job.kind === 'video_upscale' || job.kind === 'video_smooth' || job.kind === 'portrait') && (job.state === 'waiting' || job.state === 'running'))
  const now = filmJobs.find((job) => job.state === 'running') ?? filmJobs[0]
  const films = (stage?: React.ReactNode) => (
    <div className="scroll-thin flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
      {stage}
    <main aria-label={t('Videos')} className="min-w-0 p-4">
      {now && (
        <div role="status" className="mb-3 flex items-center gap-2 text-xs tabular-nums">
          <span>{jobLine(now, jobs)}</span>
          {now.state === 'running' && (
            <>
              <span aria-hidden className="text-muted-foreground">{[standing(now).doing, percent(standing(now).share)].filter(Boolean).join(' · ')}</span>
              <JobBar job={now} className="min-w-0 max-w-60 flex-1" />
            </>
          )}
          <span className="flex-1" />
          <Button variant="outline" size="sm" onClick={() => void cancel(now.id)}>{t('Cancel')}</Button>
        </div>
      )}
      <FilmsComing />
      {sheets.length === 0 ? (
        <EmptyState icon={Film} title={t('No videos yet')} action={<AddFilm variant="outline" />}>{t('The videos you make appear here, newest first.')}</EmptyState>
      ) : (
        <div className="flex flex-col gap-6">
          {sheets.map((sheet, index) => (
            <section key={sheet.id} aria-label={t('Batch of videos')} className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <p className="line-clamp-1 min-w-0 flex-1 text-xs text-muted-foreground">
                  {sheet.pictures[0]?.params.imported ? t('Added from a file: {0}', sheet.pictures[0].params.imported)
                    : sheet.pictures[0]?.params.motion ? t('Made from a still by Motion, a tool of Fix')
                    : sheet.pictures[0]?.params.warp_loop ? t('Made from a still by Puppet warp, a tool of Fix')
                    : sheet.pictures[0]?.params.portrait ? t('Made from a still by Face, a tool of Fix')
                    : sheet.pictures[0]?.params.edit ? t('Made in the video editor') : sheet.pictures[0]?.params.prompt}</p>
                {stretchesOf(sheet.pictures).length > 0 && (
                  <Button size="sm" variant="outline" disabled={joining} onClick={() => void join(stretchesOf(sheet.pictures))}
                    title={t('Videos through keyframes are made as clips between pictures. Join the clips into one video.')}>
                    {t('Join the clips')}
                  </Button>
                )}
                {index === 0 && <AddFilm />}
                {index === 0 && (
                  <Button size="sm" variant="ghost" onClick={() => setEditing(true)}
                    title={t('Put videos on a timeline: trim them, change speed, join them, add music and titles, and make one video')}>
                    <Scissors />
                    {t('Edit video')}
                  </Button>
                )}
              </div>
              {/* The newest batch stands large, two in a row; the older ones are smaller. */}
              <div className={cn('grid gap-3', index ? 'grid-cols-[repeat(auto-fill,minmax(180px,1fr))]' : sheet.pictures.length > 1 ? 'grid-cols-[repeat(auto-fit,minmax(max(240px,calc(50%_-_6px)),1fr))]' : 'grid-cols-[minmax(0,640px)]')}>
                {sheet.pictures.map((film) => (
                  <FilmTile key={film.id} film={film} chosen={film.id === inPanel?.id} onOpen={() => { setMoved(''); setOpen(film) }} onLarge={() => { setMoved(''); setOpen(film); setLarge(true) }}
                    onKeyDown={(event) => deleting.onKey(event, film, filmTitle(film))} />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </main>
    </div>
  )
  const shown = (stage?: React.ReactNode) => choosing && form ? (
    <main aria-label={t('Choose LoRAs')} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-4 pt-3">
        <h2 className="flex-1 text-md font-bold">{t('LoRAs')}</h2>
        <Button size="sm" variant="outline" onClick={() => setChoosing(false)}>{t('Back to videos')}</Button>
      </div>
      <Shelf kind="loras" />
    </main>
  ) : editing ? (
    <FilmEditor films={sheets.flatMap((sheet) => sheet.pictures)} onMade={load} onClose={() => setEditing(false)} />
  ) : films(stage)
  const finish = async (id: string) => {
    try {
      await api.finishVideo(id)
      watchJobs()
    } catch (failed) {
      setError((failed as Error).message)
    }
  }
  // Asked for again while it is being made: one new film, not two.
  const sounding = useRef(false)
  const putSound = async (id: string, sound: string) => {
    if (sounding.current) return
    sounding.current = true
    try {
      const { film } = await api.videoSound(id, sound)
      load()
      setOpen(film)
    } catch (failed) {
      setError((failed as Error).message)
    } finally {
      sounding.current = false
    }
  }
  const makeLoop = async (id: string, settings: LoopSettings) => {
    const { film } = await api.videoLoop(id, settings)
    load()
    setOpen(film)
  }
  const frame = async (id: string, at: number) => {
    try {
      await takeFrame(id, at)
    } catch (failed) {
      setError((failed as Error).message)
    }
  }
  // The voices a picture may speak: the Audio station's sounds and the films with their sound.
  const [heard, setHeard] = useState<Picture[]>([])
  const talks = !!(chosenModelOf(video, form?.model) && video?.families[chosenModelOf(video, form?.model)!.family]?.talk)
  useEffect(() => {
    if (!talks) return
    api.sounds().then(({ sheets: found }) => setHeard(found.flatMap((sheet) => sheet.pictures)), () => setHeard([]))
  }, [talks])
  const voices = [...heard, ...allFilms.filter((one) => one.video?.sound)]
  const voiceNeeded = !!(chosenModelOf(video, form?.model) && video?.families[chosenModelOf(video, form?.model)!.family]?.voiceNeeded)
  const voiceName = (id: string) => {
    if (id === NO_VOICE) return voiceNeeded ? t('Choose a voice') : t('None: the picture just moves')
    const found = voices.find((one) => one.id === id)
    return found ? soundTitle(found) : id
  }
  const voiceFile = useRef<HTMLInputElement>(null)
  const [takingVoice, setTakingVoice] = useState(false)
  // A voice of one's own: the file kept as a sound of the library (the Audio station shows it
  // too) and chosen at once.
  const takeVoice = async (chosen: File | undefined) => {
    if (!chosen) return
    setError('')
    setTakingVoice(true)
    try {
      const { sound } = await api.addSound(chosen, chosen.name)
      setHeard((was) => [sound, ...was])
      setForm({ voice: sound.id })
    } catch (failed) {
      setError((failed as Error).message)
    } finally {
      setTakingVoice(false)
      if (voiceFile.current) voiceFile.current.value = ''
    }
  }
  const modelName = chosenModelOf(video, form?.model)?.name ?? ''
  const loras = useFilmLoras(form?.prompt ?? '', (prompt) => setForm({ prompt }), video, modelName)
  useEffect(() => {
    if (modelName) setStationModel('video', modelName)
  }, [modelName, setStationModel])
  useStationChoice('video', (video?.models ?? []).map((one) => one.name), (name) => setForm({ model: name }))
  const chosenModel = form && video?.models.length ? video.models.find((one) => one.name === form.model) ?? firstModel(video) : undefined
  const canCarry = !!(chosenModel && video?.families[chosenModel.family]?.firstFrame)
  const enlarge = async (id: string, scale: number, upscaler: string) => {
    try {
      await api.enlargeVideo(id, scale, upscaler)
      watchJobs()
    } catch (failed) {
      setError((failed as Error).message)
    }
  }
  const smooth = async (id: string, times: number, slow: boolean) => {
    try {
      await api.smoothVideo(id, times, slow)
      watchJobs()
    } catch (failed) {
      setError((failed as Error).message)
    }
  }
  const joinChain = async (id: string) => {
    if (!inPanel) return
    try {
      await api.editFilm(joinClips(chainOf(id, inPanel, allFilms)))
      load()
    } catch (failed) {
      setError((failed as Error).message)
    }
  }
  /** The words and settings of a video in the form, with what stood in it before kept for Undo. */
  const use = async (film: Picture) => {
    if (!video || !form) return
    const made = film.params as Partial<Parameters<typeof api.makeVideo>[0]> & Picture['params']
    const kept = { form, first, last, crops, after }
    const gone = await goneOf([made.first, made.last, made.after, made.motion_from, made.reference, made.voice, made.voice2])
    const here = (id?: string) => (id && !gone.has(id) ? id : '')
    const known = video.models.some((one) => one.name === made.model)
    const missing = [
      !known && String(made.model),
      ...([[made.first, t('First frame')], [made.last, t('Last frame')], [made.after, t('the video it continues')], [made.motion_from, made.follow ? t('Video to follow') : t('Motion from')], [made.reference, t('Reference')], [made.voice, t('Voice')], [made.voice2, t('Second voice')]] as const)
        .map(([id, name]) => !!id && gone.has(id) && name),
      ...lorasGone(made.prompt ?? '').map((name) => t('LoRA {0}', name)),
    ].filter((one): one is string => !!one)
    const threshold = made.sampling?.easycache?.reuse_threshold
    const size = sizeKey(film.params.width ?? film.width, film.params.height ?? film.height)
    setForm({
      ...(known ? { model: made.model } : {}), prompt: made.prompt ?? '', size, own: known ? { model: String(made.model), size } : undefined,
      seconds: made.seconds ?? form.seconds, seed: made.seed ?? -1, fast: !!made.fast, cache: threshold !== undefined, ...(threshold !== undefined ? { threshold } : {}),
      sound: made.sound !== false, soundWords: made.sound_words ?? '', speech: made.speech ?? '', between: [],
      motion: here(made.motion_from), ...(made.replace !== undefined ? { replace: made.replace, who: made.who ?? '' } : {}), ...(made.follow ? { follow: made.follow } : {}), reference: here(made.reference), voice: here(made.voice), voice2: here(made.voice2), firstSide: made.first_side === 'right' ? 'right' : 'left',
    })
    setVideoFirst(here(made.first) || null)
    setVideoLast(here(made.last) || null)
    setAfter(here(made.after))
    setCrops((was) => ({ ...was, ...(made.first && made.first_crop ? { [made.first]: made.first_crop } : {}), ...(made.last && made.last_crop ? { [made.last]: made.last_crop } : {}) }))
    saidTaken(missing, () => {
      // Also when the station was left since: then it is opened with them.
      Object.assign(left, { form: { between: kept.form.between, motion: kept.form.motion, reference: kept.form.reference, voice: kept.form.voice, voice2: kept.form.voice2 }, crops: kept.crops, after: kept.after })
      localStorage.setItem(FORM_KEY, JSON.stringify(kept.form))
      setFormState(kept.form)
      setVideoFirst(kept.first)
      setVideoLast(kept.last || null)
      setCrops(kept.crops)
      setAfter(kept.after)
    })
  }
  const player = inPanel && !editing && !choosing && (
    <ChosenFilm key={inPanel.id} film={inPanel} asked={!!open} plays={!!open && moved !== inPanel.id} onDelete={() => deleting.remove(inPanel, filmTitle(inPanel))} large={large} onLarge={setLarge} onClose={() => setOpen(null)} onFinish={(id) => void finish(id)} onFrame={(id, at) => void frame(id, at)}
      onSound={(id, sound) => void putSound(id, sound)} onLoop={makeLoop}
      onCarry={canCarry ? setAfter : undefined} onUse={(film) => void use(film)} whyNotUse={form ? '' : t('There is no video model here to use them with.')}
      chain={chainOf(inPanel.id, inPanel, allFilms).length} onChain={(id) => void joinChain(id)} onEnlarge={(id, scale, upscaler) => void enlarge(id, scale, upscaler)}
      onSmooth={(id, times, slow) => void smooth(id, times, slow)} />
  )

  if (!video || !form || video.models.length === 0) {
    // No model to make films with: the films kept (those Motion made from a still) are still here.
    return (
      <div className="relative flex min-h-0 min-w-0 flex-1">
        <aside aria-label={t('Video to make')} className="scroll-thin flex w-80 shrink-0 flex-col gap-2 overflow-y-auto border-r bg-background p-4 text-sm text-muted-foreground">
          <Film className="size-6" aria-hidden />
          <p>{t('There is no video model here. Put one in the diffusion models folder, with its text encoder and VAE beside it.')}</p>
          <NoModel purpose="text-to-video" className="py-1" />
          <LaterModels later={video?.later} />
          <GgufNote video />
          {VIDEO_KITS.map((id, index) => <KitInstall key={id} id={id} under={index > 0} className="border-t pt-3" />)}
          <p>{t('Made here: MiniMax H3 with its sound, Wan 2.1, Wan 2.2, HunyuanVideo 1.5, LTX-Video, and LTX-2.3 and LTX-2.5 with their sound.')}</p>
          <p>{t('Without a model, Motion in Fix makes a looping video from a still picture. Its videos appear here.')}</p>
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        </aside>
        {shown()}
        {player}
        {deleting.dialog}
      </div>
    )
  }
  const model = video.models.find((one) => one.name === form.model) ?? firstModel(video)
  const family = video.families[model.family]
  // A size of another model's becomes the nearest of the same shape here, and is back with that model.
  const sizes = sizesFor(video, model.name, form.own)
  const [askedWidth, askedHeight] = form.size.split('x').map(Number)
  const size = sizes.find((one) => sizeKey(one.width, one.height) === form.size) ?? sizeLike(sizes, askedWidth, askedHeight, { width: askedWidth, height: askedHeight })
  // Keyframes: only between a first and a last picture, on a model that ends on one.
  const carried = family.firstFrame && after ? allFilms.find((one) => one.id === after || one.finished === after) : undefined
  const wantsPicture = !!family.pictureNeeded && !first && !last && !carried
  const talking = family.talk && !!form.voice
  // Why nothing can be made yet, the first of it.
  const why = wantsPicture ? t('This model makes a video from a picture: choose a first or a last frame.')
    : family.motion && !form.motion ? t('Choose a video to copy the motion from.')
    : family.motion && !first && !carried ? t('Choose a picture to animate. Its character follows the video\'s motion.')
    : family.voiceNeeded && !talking ? t('Choose a voice: the picture moves to it.')
    : talking && !first && !carried ? t('Choose the picture that speaks.')
    : !form.prompt.trim() ? t('Write what the video should show.') : ''
  const twoTalking = talking && !!family.talkTwo && !!form.voice2
  // A film that follows another one (Wan VACE), in a way there is here.
  const ways = family.follow ?? []
  const follow = ways.includes(form.follow) ? form.follow : ways[0]
  const following = ways.length > 0 && !!form.motion
  const keyed = !following && family.lastFrame && (!!first || !!carried) && !!last
  const between = keyed ? form.between.filter(Boolean) : []
  const fast = form.fast && !!family.fast
  // EasyCache has nothing to skip in the few steps of a fast LoRA, and is not tried with a voice.
  const canCache = !!family.cache && !!video.cache && !fast && !talking
  const [leastCache, mostCache, usualCache] = video.cache ?? [0, 0, 0]
  const threshold = Math.max(leastCache, Math.min(mostCache, form.threshold ?? usualCache))
  const cache = canCache && form.cache
  const make = async () => {
    setError('')
    setChoosing(false)
    try {
      const { sheet } = await api.makeVideo({
        model: model.name, prompt: form.prompt, width: size.width, height: size.height, seconds: form.seconds,
        count, seed: form.seed, fast: form.fast && !!family.fast, first: family.firstFrame && !carried ? first ?? '' : '', last: family.lastFrame ? last : '',
        ...(family.firstFrame && !carried && first && crops[first] ? { first_crop: crops[first] } : {}), ...(family.lastFrame && last && crops[last] ? { last_crop: crops[last] } : {}),
        ...(family.sound ? { sound: form.sound, sound_words: form.soundWords, speech: form.speech } : {}),
        ...(cache ? { sampling: { easycache: { reuse_threshold: threshold } } } : {}),
        between, after: carried ? after : '', motion_from: family.motion || following ? form.motion : '', ...(family.replaces ? { replace: form.replace, who: form.who } : {}), ...(following ? { follow } : {}), ...(family.reference && form.reference ? { reference: form.reference } : {}), voice: talking ? form.voice : '',
        ...(twoTalking ? { voice2: form.voice2, first_side: form.firstSide } : {}),
      })
      if (between.length) left.toJoin = [...left.toJoin, { sheet, films: count }]
      watchJobs()
    } catch (failed) {
      setError((failed as Error).message)
    }
  }
  const sizeLabel = (key: string) => {
    const found = sizes.find((one) => sizeKey(one.width, one.height) === key)
    if (!found) return key
    const shape = found.width > found.height ? t('landscape') : found.width < found.height ? t('portrait') : t('square')
    return `${found.width}×${found.height} · ${shape}`
  }
  const shape = { width: size.width, height: size.height, tall: sheets.length ? 200 : 380 }
  const cropped = (id: string) => ({ crop: crops[id] ?? MIDDLE, onCrop: (crop: Crop) => setCrops((was) => ({ ...was, [id]: crop })) })
  const steps = fast ? family.defaults.fast_steps : last && family.lastFrame && family.defaults.last_steps ? family.defaults.last_steps : family.defaults.steps
  // How long the last one like it took: the same model, size, length and quality.
  const like = allFilms.find((one) => one.params.took && one.params.model === model.name && one.params.width === size.width && one.params.height === size.height
    && one.params.seconds === form.seconds && !!one.params.fast === fast && (one.params.skipped !== undefined) === cache)
  const mode = family.replaces && form.replace ? t('A character put into a video') : family.motion ? t('Motion of a video to a picture') : following ? t('Following a video') : talking ? t('Picture that speaks') : carried ? (last ? t('Continues a video to a last frame') : t('Continues a video'))
    : first && family.firstFrame ? (between.length ? t('Through keyframes') : last && family.lastFrame ? t('First and last frame to video') : t('Image to video'))
    : last && family.lastFrame ? t('Video ending on a picture') : t('Text to video')
  const stage = (
    <Stage
      shape={shape}
      mode={mode}
      words={!family.firstFrame}
      line={[`${size.width} × ${size.height}`, talking ? t('as long as the voice') : t('{0} s', (madeSeconds(family, form.seconds) * (between.length + 1)).toFixed(1)), t('{0} FPS', talking ? family.talkFps ?? family.fps : family.fps), family.sound && (form.sound ? t('with sound') : t('no sound'))].filter(Boolean).join(' · ')}
      slots={[
        carried ? (
          <div key="first" role="group" aria-label={t('Continues a video')} className="relative min-w-[96px] flex-1 overflow-hidden rounded-lg border bg-card"
            style={{ aspectRatio: `${shape.width} / ${shape.height}`, maxWidth: Math.round((shape.tall * shape.width) / shape.height) }}>
            <img src={api.imageUrl(after, 'thumb')} alt="" className="size-full object-cover" />
            <p className="absolute inset-x-0 bottom-0 bg-[hsl(var(--canvas)/0.8)] px-2 py-1 text-2xs text-foreground">{t('The last frame of a video: the new one continues from it')}</p>
            <button type="button" aria-label={t('Start on a picture instead')} title={t('Start on a picture instead')} onClick={() => setAfter('')}
              className="absolute right-1.5 top-1.5 rounded bg-[hsl(var(--canvas)/0.8)] p-1.5 text-foreground outline-none hover:bg-[hsl(var(--canvas))] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
              <X className="size-3" aria-hidden />
            </button>
          </div>
        ) : (
          <FrameSlot key="first" shape={shape} label={family.motion ? t('The picture to move') : talking ? t('The picture that speaks') : t('First frame')} value={first ?? ''}
            onChange={(id) => setVideoFirst(id || null)} {...cropped(first ?? '')} />
        ),
        family.lastFrame && !talking && (
          <FrameSlot key="last" shape={shape} label={t('Last frame')} value={last} onChange={(id) => setVideoLast(id || null)} {...cropped(last)} />
        ),
        family.reference && (
          <FrameSlot key="reference" shape={shape} label={t('Reference')} note={family.referenceWeak ? t('This small model hardly follows it, the 14B does') : t('Who or what is in the video')} value={form.reference} whole onChange={(id) => setForm({ reference: id })} />
        ),
      ]}
      between={keyed ? form.between.map((id, place) => (
        <FrameSlot key={`between-${place}`} shape={shape} label={t('Keyframe {0}', place + 1)} value={id}
          onChange={(chosen) => setForm({ between: form.between.map((one, at) => (at === place ? chosen : one)) })}
          onRemove={() => setForm({ between: form.between.filter((_, at) => at !== place) })} />
      )) : []}
      onAdd={keyed && form.between.length < video.between ? () => setForm({ between: [...form.between, ''] }) : undefined}
      onSwap={!carried && (first || last) ? () => { setVideoFirst(last || null); setVideoLast(first || null) } : undefined}
    />
  )
  return (
    <LoraPlaceContext.Provider value={loras}>
    <div className="relative flex min-h-0 min-w-0 flex-1">
      <aside aria-label={t('Video to make')} className="scroll-thin flex w-80 shrink-0 flex-col gap-3 overflow-y-auto border-r bg-background p-3">
        <Field label={t('Prompt')} hint={t('The scene, what moves and how, and the camera.')}>
          <WordsField model={null} className={TEXTAREA}
            aria-label={t('Prompt')}
            value={form.prompt}
            onChange={(text) => setForm({ prompt: text })}
            onBlur={loras.left}
            rows={6}
            placeholder={t('e.g. {0}', t('A sailboat drifts across a calm lake at sunrise, the camera slowly moves closer.'))}
          />
        </Field>
        <FilmLoras choosing={choosing} onChoose={() => setChoosing(!choosing)} />
        {family.motion && (
          <FilmPicker label={t('Motion from')} value={form.motion} films={allFilms} onChange={(id, added) => {
            const film = added ?? allFilms.find((one) => one.id === id)
            const like = film ? sizeLike(sizes, film.width, film.height, size) : size
            setForm({ motion: id, size: sizeKey(like.width, like.height) })
          }} />
        )}
        {family.replaces && (
          <>
            <Field label={t('What to make')} hint={form.replace ? t('The place, the light and the camera of the video stay.') : t('The place comes from the picture.')}>
              <ToggleGroup label={t('What to make')} columns={2} value={form.replace ? 'replace' : 'move'} onValueChange={(way) => setForm({ replace: way === 'replace' })}
                items={[{ value: 'move', label: t('Move the picture') }, { value: 'replace', label: t('Replace the person') }]} />
            </Field>
            <Field label={t('Who in the video')} hint={t('Only needed with several people or an animal. In English: woman in a red coat, dog.')}>
              <Input aria-label={t('Who in the video')} value={form.who} maxLength={200} onChange={(event) => setForm({ who: event.target.value })} />
            </Field>
          </>
        )}
        {ways.length > 0 && (
          <>
            <FilmPicker label={t('Video to follow')} value={form.motion} films={allFilms} empty={t('No videos here yet. Add one, and the new video repeats its movement.')} onChange={(id, added) => {
              const film = added ?? allFilms.find((one) => one.id === id)
              const like = film ? sizeLike(sizes, film.width, film.height, size) : size
              setForm({ motion: id, size: sizeKey(like.width, like.height) })
            }} />
            {following && (
              <Field label={t('What to follow')} hint={FOLLOW_HINTS[follow]}>
                <Select label={t('What to follow')} value={follow} options={ways} renderOption={(way) => FOLLOW_NAMES[way as FollowWay]} onValueChange={(way) => setForm({ follow: way as FollowWay })} />
                {(!ways.includes('pose') || !ways.includes('depth')) && (
                  <p className="mt-1 text-xs text-muted-foreground">{t('Pose and depth need the files of their ControlNet preprocessors.')}</p>
                )}
              </Field>
            )}
          </>
        )}
        {family.talk && (
          <Field label={t('Voice')} hint={t('A sound from Audio or a video with sound: the person in the picture speaks or sings along.')}>
            <Select label={t('Voice')} value={form.voice || NO_VOICE} options={[NO_VOICE, ...voices.map((one) => one.id)]} renderOption={voiceName}
              onValueChange={(id) => setForm({ voice: id === NO_VOICE ? '' : id })} />
            <input ref={voiceFile} type="file" accept={SOUND_FILES} hidden aria-label={t('A voice file')} onChange={(event) => void takeVoice(event.target.files?.[0])} />
            <Button variant="outline" size="sm" className="mt-1.5 w-full" disabled={takingVoice} onClick={() => voiceFile.current?.click()}>
              {takingVoice ? t('Adding the sound…') : t('A voice from a file…')}
            </Button>
          </Field>
        )}
        {talking && family.talkTwo && (
          <Field label={t('Second voice')} hint={t('Two people in the picture: the second speaks after the first, from the other half of the picture.')}>
            <Select label={t('Second voice')} value={form.voice2 || NO_VOICE} options={[NO_VOICE, ...voices.map((one) => one.id)]} renderOption={voiceName}
              onValueChange={(id) => setForm({ voice2: id === NO_VOICE ? '' : id })} />
            {form.voice2 && (
              <Select label={t('Who speaks first')} value={form.firstSide} options={['left', 'right']} className="mt-1.5"
                renderOption={(side) => (side === 'left' ? t('The person on the left speaks first') : t('The person on the right speaks first'))}
                onValueChange={(side) => setForm({ firstSide: side === 'right' ? 'right' : 'left' })} />
            )}
          </Field>
        )}
        {family.sound && (
          <>
            <SwitchField label={t('Sound')} hint={t('This model makes the sound together with the video')} checked={form.sound} onChange={(sound) => setForm({ sound })} />
            {form.sound && (
              <>
                <Field label={t('What is heard')}>
                  <Input aria-label={t('What is heard')} value={form.soundWords} placeholder={t('e.g. {0}', t('water lapping, birds far away'))} onChange={(event) => setForm({ soundWords: event.target.value })} />
                </Field>
                <Field label={t('Spoken words')}>
                  <Textarea aria-label={t('Spoken words')} rows={2} value={form.speech} placeholder={t('What someone in the video says')} onChange={(event) => setForm({ speech: event.target.value })} />
                </Field>
              </>
            )}
          </>
        )}
        <Field label={t('Model')}>
          <Select label={t('Model')} value={model.name} options={video.models.map((one) => one.name)} onValueChange={(name) => setForm({ model: name })} />
          <LaterModels later={video.later} />
          <GgufNote video />
        </Field>
        <Field label={t('Resolution')}>
          <Select label={t('Resolution')} value={sizeKey(size.width, size.height)} options={sizes.map((one) => sizeKey(one.width, one.height))}
            renderOption={sizeLabel} onValueChange={(key) => setForm({ size: key })} />
        </Field>
        {!talking && (
          <SliderField label={between.length ? t('Duration of each stretch') : t('Duration')} value={form.seconds} min={video.seconds[0]} max={video.seconds[1]} step={0.5}
            format={(value) => t('{0} s', madeSeconds(family, value).toFixed(1))} onChange={(seconds) => setForm({ seconds })} />
        )}
        <Field label={t('Seed')} hint={t('Empty: a new one each time. Each video of a batch takes the next one.')}>
          <SeedField value={form.seed} last={lastSeedOf(sheets)} onChange={(seed) => setForm({ seed })} />
        </Field>
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">{t('Quality')}</span>
          {family.fast && (
            <ToggleGroup label={t('Quality')} columns={2} value={fast ? 'draft' : 'full'} onValueChange={(value) => setForm({ fast: value === 'draft' })}
              items={[{ value: 'draft', label: t('Draft') }, { value: 'full', label: t('Full') }]} />
          )}
          <p className="text-2xs leading-snug text-muted-foreground" title={fast ? family.fast : undefined}>
            {fast ? t('{0} steps with a fast LoRA. “Regenerate with all steps” later repeats the video you like with all {1}.', steps, family.defaults.steps) : t('{0} steps.', steps)}
            {like?.params.took ? ` ${t('The last one like this took {0}.', roughly(like.params.took))}` : ''}
          </p>
        </div>
        {canCache && (
          <>
            <SwitchField label="EasyCache" hint={t('Faster: steps that would change little are skipped. Motion and details may differ from the full video.')} checked={form.cache} onChange={(on) => setForm({ cache: on })} />
            {form.cache && (
              <SliderField label={t('EasyCache threshold')} hint={t('Higher skips more steps: faster, and further from the full video.')} value={threshold} usual={usualCache}
                min={leastCache} max={mostCache} step={0.05} format={(value) => value.toFixed(2)} onChange={(value) => setForm({ threshold: value })} />
            )}
          </>
        )}
        {family.motion && !(family.replaces && form.replace) && (
          <p className="text-xs text-muted-foreground">{t('The character in the picture follows the people in the video, including face and hands. The result keeps the video\'s sound and is no longer than the source.')}</p>
        )}
        {talking && (
          <p className="text-xs text-muted-foreground">{t('The picture speaks or sings in the voice: lips, face and body move with it, {1} frames a second. The video lasts as long as the voice, up to {0} s, and keeps its sound.', video.seconds[1], family.talkFps ?? 25)}</p>
        )}
        <div className="sticky -bottom-3 -mx-3 -mb-3 mt-auto flex flex-col gap-2 border-t bg-background p-3">
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        <VariantsField value={count} onChange={setCount} most={video.most} className="justify-between" />
        <ReasonButton onClick={() => void make()} reason={why}>
          {t('Generate {0} {0|video|videos}', count)}
        </ReasonButton>
        </div>
      </aside>
      {shown(stage)}
      {player}
      {deleting.dialog}
    </div>
    </LoraPlaceContext.Provider>
  )
}
