import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Captions, GripVertical, Plus, X } from 'lucide-react'
import { api } from '@/api'
import { KitInstall } from '@/components/KitInstall'
import { AddFilm, FilmsComing, FilmsSaving } from '@/components/AddFilm'
import { Button } from '@/components/ui/button'
import { SectionName, Select, SliderField, SwitchField, Textarea, ToggleGroup } from '@/components/ui/controls'
import { FIELD } from '@/components/Sheet'
import { saveFilm } from '@/lib/saveFilms'
import { cn } from '@/lib/utils'
import { reordered } from '@/lib/order'
import { InsertLine, useOrdering, type Ordering } from '@/lib/ordering'
import { t } from '@/lib/i18n'
import { askLibrary } from '@/lib/made'
import { clipStarts, titlesOf, withClips, withKeys, type SaidLine } from '@/lib/subtitles'
import { useStore } from '@/store'
import { MusicEffectFields, MusicLane, useMusicSeen } from './MusicEffect'
import type { EditClip, EditTitle, FilmEdit, Picture } from '@/types'

const EDIT_KEY = 'nyxdiffusion.video.edit'
const NO_MUSIC = 'none'
const MOST_CLIPS = 50
const MOST_TITLES = 300
/** More titles than this are listed in rows, and one is opened to be set. */
const FEW_TITLES = 10

const tenths = (value: number) => Math.round(value * 10) / 10

/** How long a clip plays on the line. */
export const clipLength = (clip: EditClip) => (clip.to - clip.from) / clip.speed

/** How long the clips play together, their crossfades taken off. */
export const editLength = (clips: EditClip[]) => clips.reduce((sum, clip, i) => sum + clipLength(clip) - (i ? clip.fade : 0), 0)

/** The longest crossfade into clip i: 2 s, and half of each clip it joins (in tenths). */
export const fadeMost = (clips: EditClip[], i: number) =>
  i === 0 ? 0 : Math.floor(Math.min(2, clipLength(clips[i - 1]) / 2, clipLength(clips[i]) / 2) * 10) / 10

/** The titles that begin when the film is over: its clips were shortened or taken out since. */
export const pastEnd = (edit: FilmEdit) => {
  const total = Math.floor(editLength(edit.clips) * 1e6) / 1e6
  return edit.titles.filter((title) => !title.out && title.from >= total)
}

/** The clips as they are joined: no crossfade longer than they allow. */
const joined = (clips: EditClip[]) => clips.map((clip, i) => ({ ...clip, fade: i === 0 ? 0 : Math.min(clip.fade, fadeMost(clips, i)) }))

/** The edit with other clips on its line; its titles go where their clips go. */
const reclipped = (was: FilmEdit, clips: EditClip[]): FilmEdit => (clips === was.clips ? was : { ...was, clips, titles: withClips(was, joined(was.clips), joined(clips)) })

/** The edit as it is sent: crossfades and titles kept inside what the clips allow now, those past the end left out. */
export function fitted(edit: FilmEdit): FilmEdit {
  const clips = joined(edit.clips)
  const total = Math.floor(editLength(clips) * 1e6) / 1e6
  const titles = edit.titles.filter((title) => !title.out && title.from < total).map((title) => {
    const to = Math.min(title.to, total)
    return { ...title, to, from: Math.max(0, Math.min(title.from, to - 0.1)) }
  })
  return { ...edit, clips, titles }
}

/** What the film is made of, to tell whether the edit was changed since. */
const madeOf = (edit: FilmEdit) => {
  const { clips, titles, ...rest } = fitted(edit)
  return JSON.stringify({ ...rest, clips: clips.map(({ key: _key, ...clip }) => clip),
    titles: titles.filter((title) => title.text.trim()).map(({ text, from, to, place, size }) => ({ text, from, to, place, size })) })
}

const usualEdit = (): FilmEdit => ({ clips: [], music: null, sound: true, titles: [], shape: 'film', fit: 'crop' })

function storedEdit(): FilmEdit {
  try {
    const kept = JSON.parse(localStorage.getItem(EDIT_KEY) || 'null') as Partial<FilmEdit> | null
    if (!kept || !Array.isArray(kept.clips)) return usualEdit()
    return { ...usualEdit(), ...kept, clips: withKeys(kept.clips), titles: Array.isArray(kept.titles) ? kept.titles : [] }
  } catch {
    return usualEdit()
  }
}

const putIn = <T,>(all: T[], at: number, one: T) => [...all.slice(0, at), one, ...all.slice(at)]

/** Puts an edit into the editor that is open now. */
let show: ((edit: FilmEdit) => void) | null = null

/** The film a clip can be made of: a film of the library (its finished version where there is one). */
interface Source {
  id: string
  seconds: number
  width: number
  height: number
  fps: number
}

/** The picture of a clip: the film's own, and the frame at its start or end once a slider of it was moved. */
function ClipFrame({ id, at }: { id: string; at: number | null }) {
  const player = useRef<HTMLVideoElement>(null)
  const wanted = useRef<number | null>(null)
  // One frame is looked for at a time: the last one asked for meanwhile comes after it.
  const go = () => {
    const film = player.current
    if (!film || film.seeking || film.readyState < 1 || wanted.current === null) return
    const to = wanted.current
    wanted.current = null
    if (Math.abs(film.currentTime - to) > 0.001) film.currentTime = to
  }
  useEffect(() => {
    if (at === null) return
    wanted.current = at
    const film = player.current
    if (film && film.networkState !== HTMLMediaElement.NETWORK_LOADING && film.readyState < 1) film.load()
    go()
  }, [at])
  return (
    <video ref={player} src={api.videoUrl(id)} poster={api.imageUrl(id, 'thumb')} preload={at === null ? 'none' : 'auto'} muted playsInline draggable={false}
      onLoadedMetadata={go} onSeeked={go} aria-hidden tabIndex={-1} className="aspect-video w-full rounded-[5px] bg-muted object-contain" />
  )
}

function ClipCard({ clip, index, count, source, onChange, onMove, onRemove, ordering }: {
  clip: EditClip
  index: number
  count: number
  source: Source | undefined
  onChange: (changes: Partial<EditClip>) => void
  onMove: (to: number) => void
  onRemove: () => void
  ordering: Ordering
}) {
  // A film that is not in the list is at least as long as the clip has been.
  const longest = useRef(clip.to)
  longest.current = Math.max(longest.current, clip.to)
  const seconds = source?.seconds ?? longest.current
  // Which end was moved last: its frame is shown. The last one of a clip is a frame before its end.
  const [moved, setMoved] = useState<{ id: string; side: 'from' | 'to' }>()
  const side = moved?.id === clip.id ? moved.side : ''
  const shown = side === 'from' ? clip.from : side === 'to' ? Math.max(clip.from, clip.to - 0.5 / (source?.fps || 24)) : null
  return (
    <li
      {...ordering.item(index)}
      data-clip={index}
      aria-label={t('Clip {0}', index + 1)}
      className={cn('relative flex w-60 shrink-0 flex-col gap-2 rounded-md border bg-card p-2', ordering.dragged === index && 'opacity-40')}
    >
      <InsertLine side={ordering.side(index)} axis="x" gap={4} />
      {/* Taken by its head: the sliders below are dragged for themselves. */}
      <div {...ordering.handle(index, t('Clip {0}', index + 1), 'li')} className="flex cursor-grab items-center gap-1 text-xs">
        <GripVertical className="size-3.5 text-muted-foreground" aria-hidden />
        <span className="flex-1 font-medium">{t('Clip {0}', index + 1)}</span>
        <span className="tabular-nums text-muted-foreground">{t('{0} s', clipLength(clip).toFixed(1))}</span>
        <Button size="icon-sm" variant="ghost" disabled={index === 0} onClick={() => onMove(index - 1)} aria-label={t('Move earlier')} title={t('Move earlier')}>
          <ArrowLeft />
        </Button>
        <Button size="icon-sm" variant="ghost" disabled={index === count - 1} onClick={() => onMove(index + 1)} aria-label={t('Move later')} title={t('Move later')}>
          <ArrowRight />
        </Button>
        <Button size="icon-sm" variant="ghost" onClick={onRemove} aria-label={t('Remove clip')} title={t('Remove clip')}>
          <X />
        </Button>
      </div>
      <div className="relative">
        <ClipFrame key={clip.id} id={clip.id} at={shown} />
        {side && (
          <span className="absolute bottom-0 left-0 rounded-tr-[5px] bg-[hsl(var(--canvas)/0.7)] px-1.5 py-0.5 text-2xs tabular-nums text-foreground" data-shown={side}>
            {side === 'from' ? t('Start') : t('End')} · {t('{0} s', clip[side].toFixed(1))}
          </span>
        )}
      </div>
      <SliderField label={t('Start')} value={clip.from} min={0} max={seconds} step={0.1} format={(value) => t('{0} s', value.toFixed(1))}
        onChange={(from) => { setMoved({ id: clip.id, side: 'from' }); onChange({ from: Math.min(tenths(from), tenths(clip.to - 0.1)) }) }} />
      <SliderField label={t('End')} value={clip.to} min={0} max={seconds} step={0.1} format={(value) => t('{0} s', value.toFixed(1))}
        onChange={(to) => { setMoved({ id: clip.id, side: 'to' }); onChange({ to: Math.max(Math.min(seconds, tenths(to)), tenths(clip.from + 0.1)) }) }} />
      <SliderField label={t('Playback speed')} hint={t('Below 1 slows the clip down, above 1 speeds it up. Its sound follows the speed.')}
        value={clip.speed} min={0.25} max={4} step={0.25} format={(value) => `${value}×`} onChange={(speed) => onChange({ speed })} />
    </li>
  )
}

function Join({ clips, index, onChange }: { clips: EditClip[]; index: number; onChange: (fade: number) => void }) {
  const most = fadeMost(clips, index)
  const fade = Math.min(clips[index].fade, most)
  return (
    <li aria-label={t('Between clips {0} and {1}', index, index + 1)} className="flex w-36 shrink-0 flex-col justify-center gap-2 px-1">
      <ToggleGroup value={fade > 0 ? 'fade' : 'cut'} onValueChange={(how) => onChange(how === 'fade' ? Math.min(0.5, most) : 0)}
        items={[{ value: 'cut', label: t('Cut'), hint: t('The next clip starts at once') },
          { value: 'fade', label: t('Crossfade'), hint: t('The clips blend into each other, and so do their sounds') }]} />
      {fade > 0 && (
        <SliderField label={t('Length')} value={fade} min={0.1} max={Math.max(0.1, most)} step={0.1} format={(value) => t('{0} s', value.toFixed(1))}
          onChange={(value) => onChange(tenths(value))} />
      )}
      {most < 0.1 && <p className="text-2xs text-muted-foreground">{t('Too short to crossfade.')}</p>}
    </li>
  )
}

function TitleCard({ title, index, total, onChange, onRemove }: {
  title: EditTitle
  index: number
  total: number
  onChange: (changes: Partial<EditTitle>) => void
  onRemove: () => void
}) {
  const most = Math.max(0.1, tenths(total))
  return (
    <li aria-label={t('Title {0}', index + 1)} className="flex flex-col gap-2 rounded-md border bg-card p-2">
      <div className="flex items-center gap-2">
        <span className="flex-1 text-xs font-medium">{t('Title {0}', index + 1)}</span>
        <Button size="icon-sm" variant="ghost" onClick={onRemove} aria-label={t('Remove the title')} title={t('Remove the title')}>
          <X />
        </Button>
      </div>
      <Textarea aria-label={t('Words of title {0}', index + 1)} value={title.text} maxLength={200} rows={2}
        placeholder={t('Up to 3 lines')} onChange={(event) => onChange({ text: event.target.value })} />
      <div className="grid grid-cols-2 gap-3">
        <SliderField label={t('From')} value={Math.min(title.from, most)} min={0} max={most} step={0.1} format={(value) => t('{0} s', value.toFixed(1))}
          onChange={(from) => onChange({ from: Math.min(tenths(from), tenths(title.to - 0.1)) })} />
        <SliderField label={t('Until')} value={Math.min(title.to, most)} min={0} max={most} step={0.1} format={(value) => t('{0} s', value.toFixed(1))}
          onChange={(to) => onChange({ to: Math.max(tenths(to), tenths(title.from + 0.1)) })} />
      </div>
      <div className="flex flex-wrap gap-2">
        <ToggleGroup value={title.place} onValueChange={(place) => onChange({ place })}
          items={[{ value: 'top', label: t('Top') }, { value: 'middle', label: t('Middle') }, { value: 'bottom', label: t('Bottom') }]} />
        <ToggleGroup value={title.size} onValueChange={(size) => onChange({ size })}
          items={[{ value: 'small', label: t('Small') }, { value: 'medium', label: t('Medium') }, { value: 'large', label: t('Big') }]} />
      </div>
    </li>
  )
}

/** A title as a row: when, what, away. Its time opens the card with the rest. */
function TitleRow({ title, index, onChange, onOpen, onRemove }: { title: EditTitle; index: number; onChange: (changes: Partial<EditTitle>) => void; onOpen: () => void; onRemove: () => void }) {
  return (
    <li aria-label={t('Title {0}', index + 1)} className="flex items-center gap-2">
      <Button size="sm" variant="ghost" className="w-28 shrink-0 justify-start tabular-nums" onClick={onOpen} title={t('Set its time, place and size')}>
        {title.from.toFixed(1)} – {t('{0} s', title.to.toFixed(1))}
      </Button>
      <input aria-label={t('Words of title {0}', index + 1)} value={title.text.replace(/\n/g, ' ')} maxLength={200} onChange={(event) => onChange({ text: event.target.value })} className={cn(FIELD, 'h-8 min-w-0 flex-1')} />
      <Button size="icon-sm" variant="ghost" onClick={onRemove} aria-label={t('Remove the title')} title={t('Remove the title')}><X /></Button>
    </li>
  )
}

/** What the film of an edit will be, asked of the server that makes it a moment after a change; null until it says. */
function useFilmToBe(edit: FilmEdit) {
  const [known, setKnown] = useState<{ asked: string; width: number; height: number; fps: number } | null>(null)
  // Only what changes it: which videos, each once, the first first, and the shape.
  const asked = edit.clips.length ? JSON.stringify({ clips: [...new Set(edit.clips.map((clip) => clip.id))].map((id) => ({ id, from: 0, to: 1 })), shape: edit.shape }) : ''
  useEffect(() => {
    if (!asked) return setKnown(null)
    let gone = false
    const timer = window.setTimeout(() => {
      api.editSize(JSON.parse(asked) as FilmEdit).then((answer) => !gone && setKnown({ ...answer, asked }), () => !gone && setKnown(null))
    }, 150)
    return () => {
      gone = true
      window.clearTimeout(timer)
    }
  }, [asked])
  return known
}

/** The film editor, a tool of the Video station: films of the library on a line, trimmed,
 * reordered, sped up or slowed, joined by cuts or crossfades, with music, titles and a shape. */
export function FilmEditor({ films, onMade, onClose }: { films: Picture[]; onMade: () => void; onClose: () => void }) {
  const [edit, setEditState] = useState(storedEdit)
  const [sounds, setSounds] = useState<Picture[]>([])
  const [preview, setPreview] = useState('')
  /** What the preview and the film on the page were made of. */
  const [previewOf, setPreviewOf] = useState('')
  const [madeWith, setMadeWith] = useState('')
  const [made, setMade] = useState<Picture | null>(null)
  const [busy, setBusy] = useState<'' | 'preview' | 'make' | 'listen'>('')
  const hearing = useStore((state) => state.options?.audio?.hearing)
  const [wanted, setWanted] = useState(false)
  const [opened, setOpened] = useState(-1)
  const [error, setError] = useState('')
  const sources = new Map<string, Source>()
  for (const film of films) {
    const id = film.finished || film.id
    sources.set(id, { id, seconds: film.video?.seconds ?? 0, width: film.width, height: film.height, fps: film.video?.fps ?? 24 })
  }
  const setEdit = (change: (was: FilmEdit) => FilmEdit) =>
    setEditState((was) => {
      const next = change(was)
      localStorage.setItem(EDIT_KEY, JSON.stringify(next))
      return next
    })
  useEffect(() => {
    show = setEditState
    return () => {
      show = null
    }
  }, [])
  /** Something is taken off the line: `Undo` puts that back among what is there by then, also when the editor was left since. */
  const takeOff = (change: (was: FilmEdit) => FilmEdit, putBack: (now: FilmEdit) => FilmEdit, notice: string) => {
    setEdit(change)
    const run = () => {
      const back = putBack(storedEdit())
      localStorage.setItem(EDIT_KEY, JSON.stringify(back))
      show?.(back)
      useStore.setState({ notice: '', noticeUndo: null })
    }
    useStore.setState({ error: '', notice, noticeUndo: { notice, run } })
  }
  const removeTitle = (i: number) => {
    const title = edit.titles[i]
    takeOff((was) => ({ ...was, titles: was.titles.filter((_, at) => at !== i) }), (now) => ({ ...now, titles: putIn(now.titles, i, title) }), t('Title {0} is removed.', i + 1))
  }
  useEffect(() => {
    api.sounds().then(({ sheets }) => setSounds(sheets.flatMap((sheet) => sheet.pictures)), () => setSounds([]))
  }, [])
  // A film made in full since takes its draft's place on the line. One the list does not have is asked
  // for: a film gone from the library leaves the line, an earlier version of one stays.
  const known = films.map((film) => `${film.id}:${film.finished || film.id}`).join(',')
  const asked = useRef(new Set<string>())
  useEffect(() => {
    if (!known) return
    const now = new Map(known.split(',').map((pair) => pair.split(':') as [string, string]))
    const there = new Set(now.values())
    setEditState((was) => (was.clips.some((clip) => now.has(clip.id) && now.get(clip.id) !== clip.id)
      ? { ...was, clips: was.clips.map((clip) => ({ ...clip, id: now.get(clip.id) ?? clip.id })) } : was))
    for (const { id } of storedEdit().clips) {
      if (there.has(id) || now.has(id) || asked.current.has(id)) continue
      asked.current.add(id)
      askLibrary(id).then(
        (answer) => answer.status === 404 && setEditState((was) => reclipped(was, was.clips.filter((clip) => clip.id !== id))),
        () => asked.current.delete(id),
      )
    }
  }, [known])
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview)
  }, [preview])

  const total = editLength(edit.clips)
  const setClip = (i: number, changes: Partial<EditClip>) =>
    setEdit((was) => reclipped(was, was.clips.map((clip, at) => (at === i ? { ...clip, ...changes } : clip))))
  const move = (from: number, to: number) =>
    setEdit((was) => {
      const clips = reordered(was.clips, from, to)
      return clips === was.clips ? was : reclipped(was, [...clips])
    })
  const ordering = useOrdering({ axis: 'x', onMove: move, ready: edit.clips.length > 1 })
  const add = (source: Source) =>
    setEdit((was) => (was.clips.length >= MOST_CLIPS ? was : {
      ...was,
      clips: withKeys([...was.clips, { id: source.id, from: 0, to: tenths(Math.floor(source.seconds * 10) / 10) || source.seconds, speed: 1, fade: 0 }]),
    }))
  const setTitle = (i: number, changes: Partial<EditTitle>) =>
    setEdit((was) => ({ ...was, titles: was.titles.map((title, at) => (at === i ? { ...title, ...changes, ...('from' in changes || 'to' in changes ? { on: undefined } : {}), ...(title.said ? { said: false, mended: true } : {}) } : title)) }))
  const soundName = (id: string) => {
    if (id === NO_MUSIC) return t('No music')
    const found = sounds.find((one) => one.id === id)
    if (!found) return id
    const words = String(found.params.prompt ?? '')
    return `${words.length > 40 ? `${words.slice(0, 40)}…` : words} · ${t('{0} s', (found.audio?.seconds ?? 0).toFixed(0))}`
  }

  /** What is said in the clips, as titles at the bottom; those made so before give way, the others stay. */
  const listen = async () => {
    if (!hearing) return setWanted(true)
    setBusy('listen')
    setError('')
    const said = new Map<string, SaidLine[]>()
    let failure = ''
    let short = ''
    for (const id of new Set(edit.clips.map((clip) => clip.id))) {
      try {
        const { lines, upTo } = await api.wordsIn(id)
        said.set(id, lines)
        if (upTo && edit.clips.some((clip) => clip.id === id && clip.to > upTo)) short = t('Only the first {0} minutes of a video are listened to: there are no subtitles after them.', Math.round(upTo / 60))
      } catch (failed) {
        failure = (failed as Error).message
      }
    }
    setBusy('')
    // Said also when the other videos were heard: the line is not subtitled whole.
    setError(failure || short)
    if (!said.size) return
    if (!failure && !titlesOf(fitted(edit).clips, said).length) return setError(t('Nothing is said in the parts of the videos that are kept.'))
    setOpened(-1)
    setEdit((was) => {
      // The clips as they will be joined; the subtitles of a video that could not be heard now stay.
      const clips = fitted(was).clips
      const starts = clipStarts(clips)
      const unheard = clips.flatMap((clip, i) => (said.has(clip.id) ? [] : [[starts[i], starts[i] + clipLength(clip)]]))
      const own = was.titles.filter((title) => !title.said && !(title.mended && title.on && !clips.some((clip) => clip.key === title.on?.clip)) || unheard.some(([from, to]) => title.from >= from && title.from < to))
      // A line put right by hand is not written over: the new one of the same moment is left out.
      const mended = own.filter((title) => title.mended)
      const fresh = titlesOf(clips, said).filter((line) => !mended.some((title) => Math.min(line.to, title.to) - Math.max(line.from, title.from) > (line.to - line.from) / 2))
      return { ...was, titles: [...own, ...fresh.slice(0, MOST_TITLES - own.length).map((title) => ({ ...title, said: true }))] }
    })
  }
  const saveSrt = async () => {
    setError('')
    const asked = fitted(edit)
    let file: Blob
    try {
      file = await api.editSrt({ ...asked, titles: asked.titles.filter((title) => title.text.trim()) })
    } catch (failed) {
      return setError((failed as Error).message)
    }
    const link = document.createElement('a')
    link.href = URL.createObjectURL(file)
    link.download = 'subtitles.srt'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  const look = async () => {
    setBusy('preview')
    setError('')
    try {
      setPreview(await api.editPreview(fitted(edit)))
      setPreviewOf(madeOf(edit))
    } catch (failed) {
      setError((failed as Error).message)
    } finally {
      setBusy('')
    }
  }
  const make = async () => {
    setBusy('make')
    setError('')
    try {
      const { film } = await api.editFilm(fitted(edit))
      setMade(film)
      setMadeWith(madeOf(edit))
      onMade()
    } catch (failed) {
      setError((failed as Error).message)
    } finally {
      setBusy('')
    }
  }

  const picker = [...sources.values()]
  const late = pastEnd(edit).length
  const live = edit.titles.filter((title) => !title.out)
  /** Titles of a part that is cut off; those of a clip taken out are not spoken of. */
  const cutOff = edit.titles.filter((title) => title.out && edit.clips.some((clip) => clip.key === title.on?.clip)).length
  const now = madeOf(edit)
  const seen = useMusicSeen(fitted(edit))
  const toBe = useFilmToBe(edit)
  return (
    <main aria-label={t('Video editor')} className="scroll-thin flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
      <div className="flex items-center gap-2">
        <h2 className="flex-1 text-md font-bold">{t('Edit video')}</h2>
        <Button size="sm" variant="outline" onClick={onClose}>{t('Back to videos')}</Button>
      </div>

      <section aria-label={t('Videos to add')} className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <p className="flex-1 text-xs text-muted-foreground">{t('Click a video to add it to the end of the timeline.')}</p>
          <AddFilm />
        </div>
        <FilmsComing />
        {picker.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('There are no videos yet.')}</p>
        ) : (
          <div className="scroll-thin flex gap-2 overflow-x-auto pb-1">
            {picker.map((source) => (
              <button key={source.id} type="button" data-add={source.id} onClick={() => add(source)} disabled={edit.clips.length >= MOST_CLIPS}
                aria-label={t('Add to timeline')} title={t('Add to timeline')}
                className="relative h-16 shrink-0 overflow-hidden rounded-[5px] border outline-none hover:ring-2 hover:ring-ring/60 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:opacity-50"
                style={{ aspectRatio: `${source.width || 16} / ${source.height || 9}` }}>
                <img src={api.imageUrl(source.id, 'thumb')} alt="" className="size-full object-cover" />
                <span className="absolute bottom-0 right-0 bg-[hsl(var(--canvas)/0.7)] px-1 text-2xs tabular-nums text-foreground">{t('{0} s', source.seconds.toFixed(1))}</span>
              </button>
            ))}
          </div>
        )}
      </section>

      <section aria-label={t('Timeline')} className="flex flex-col gap-2">
        <div className="flex items-center gap-2 text-xs">
          <span className="flex-1 text-muted-foreground">
            {edit.clips.length === 0 ? t('The timeline is empty.') : t('{0} {0|clip|clips} · {1} s', edit.clips.length, total.toFixed(1))}
          </span>
          {edit.clips.length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => takeOff((was) => ({ ...was, clips: [], titles: [] }), (now) => ({ ...now, clips: [...edit.clips, ...now.clips], titles: [...edit.titles, ...now.titles] }), t('The timeline is cleared.'))}>{t('Clear timeline')}</Button>
          )}
        </div>
        {edit.clips.length > 0 && (
          <ol {...ordering.list} className="scroll-thin flex items-stretch gap-1 overflow-x-auto pb-2">
            {edit.clips.flatMap((clip, i) => {
              const card = (
                <ClipCard key={`clip-${i}`} clip={clip} index={i} count={edit.clips.length} source={sources.get(clip.id)}
                  onChange={(changes) => setClip(i, changes)} onMove={(to) => move(i, to)}
                  onRemove={() => takeOff((was) => reclipped(was, was.clips.filter((_, at) => at !== i)), (now) => reclipped(now, putIn(now.clips, i, clip)), t('Clip {0} is removed.', i + 1))} ordering={ordering} />
              )
              return i === 0 ? [card] : [<Join key={`join-${i}`} clips={edit.clips} index={i} onChange={(fade) => setClip(i, { fade })} />, card]
            })}
          </ol>
        )}
        {seen && <MusicLane edit={fitted(edit)} seen={seen} total={total} />}
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section aria-label={t('Sound')} className="flex flex-col gap-3 rounded-md border p-3">
          <SectionName>{t('Sound')}</SectionName>
          <SwitchField label={t("Keep original video sound")} checked={edit.sound} onChange={(sound) => setEdit((was) => ({ ...was, sound }))} />
          <Select label={t('Music')} value={edit.music?.id ?? NO_MUSIC} options={[NO_MUSIC, ...sounds.map((one) => one.id)]} renderOption={soundName}
            onValueChange={(id) => setEdit((was) => ({ ...was, music: id === NO_MUSIC ? null : { volume: 1, fade: 2, ...was.music, id } }))} />
          {sounds.length === 0 && <p className="text-2xs text-muted-foreground">{t('Music comes from the sounds of the Audio station.')}</p>}
          {edit.music && (
            <>
              <SliderField label={t('Music volume')} value={edit.music.volume} min={0} max={2} step={0.05} format={(value) => `${Math.round(value * 100)}%`}
                onChange={(volume) => setEdit((was) => ({ ...was, music: was.music && { ...was.music, volume } }))} />
              <SliderField label={t('Fade out at the end')} value={edit.music.fade} min={0} max={10} step={0.5} format={(value) => t('{0} s', value.toFixed(1))}
                onChange={(fade) => setEdit((was) => ({ ...was, music: was.music && { ...was.music, fade } }))} />
              <MusicEffectFields effect={edit.music.effect} seen={seen} onChange={(effect) => setEdit((was) => ({ ...was, music: was.music && { ...was.music, effect } }))} />
            </>
          )}
        </section>

        <section aria-label={t('Shape')} className="flex flex-col gap-3 rounded-md border p-3">
          <SectionName>{t('Shape')}</SectionName>
          <ToggleGroup value={edit.shape} onValueChange={(shape) => setEdit((was) => ({ ...was, shape }))}
            items={[{ value: 'film', label: t('As the first film') }, { value: '16:9', label: t('16:9 wide') },
              { value: '9:16', label: t('9:16 Shorts, Reels'), hint: t('Tall, for Shorts, Reels and stories') }, { value: '1:1', label: t('1:1 square') }]} />
          <ToggleGroup value={edit.fit} onValueChange={(fit) => setEdit((was) => ({ ...was, fit }))}
            items={[{ value: 'crop', label: t('Crop to fill'), hint: t('The picture fills the frame; its edges are cut off') },
              { value: 'bars', label: t('Fit with bars'), hint: t('All the picture shows, with black bars where it does not fill the frame') }]} />
          {edit.clips.length > 0 && (
            <p className="min-h-4 text-xs text-muted-foreground" title={t('The largest size and frame rate among the clips, so that none loses quality')}>
              {toBe && t('The video will be {0} × {1}, {2} fps', toBe.width, toBe.height, toBe.fps)}
            </p>
          )}
        </section>
      </div>

      <section aria-label={t('Titles')} className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <SectionName className="flex-1">{t('Titles and subtitles')}</SectionName>
          <Button size="sm" variant="outline" disabled={edit.clips.length === 0 || live.length >= MOST_TITLES}
            onClick={() => setEdit((was) => ({ ...was, titles: [...was.titles, { text: '', from: 0, to: tenths(Math.min(3, editLength(was.clips))), place: 'bottom', size: 'medium' }] }))}>
            <Plus />
            {t('Add a title')}
          </Button>
          <Button size="sm" variant="outline" disabled={edit.clips.length === 0 || busy !== ''} onClick={() => void listen()}
            title={t('What is said in the videos, written at the bottom at its time. The titles you wrote stay.')}>
            <Captions />
            {busy === 'listen' ? t('Listening…') : t('Subtitles from speech')}
          </Button>
          {fitted(edit).titles.some((title) => title.text.trim()) && <Button size="sm" variant="ghost" onClick={() => void saveSrt()}>{t('Save as .srt')}</Button>}
        </div>
        {wanted && !hearing && <KitInstall id="speech-words" className="max-w-md rounded-md border bg-card p-3" />}
        {edit.clips.length > 0 && late > 0 && (
          <p className="text-xs text-muted-foreground">{t('{0} {0|title begins|titles begin} after the end of the video and {0|is|are} left out.', late)}</p>
        )}
        {cutOff > 0 && (
          <p className="text-xs text-muted-foreground">{t('{0} {0|title lies|titles lie} over what is cut off and {0|is|are} left out. {0|It comes|They come} back when that part does.', cutOff)}</p>
        )}
        {live.length > 0 && (
          <ol className={live.length > FEW_TITLES ? 'flex flex-col gap-1' : 'grid gap-2 md:grid-cols-2'}>
            {edit.titles.map((title, i) => (title.out ? null : live.length > FEW_TITLES && i !== opened ? (
              <TitleRow key={i} title={title} index={i} onChange={(changes) => setTitle(i, changes)} onOpen={() => setOpened(i)}
                onRemove={() => { setOpened(-1); removeTitle(i) }} />
            ) : (
              <TitleCard key={i} title={title} index={i} total={total} onChange={(changes) => setTitle(i, changes)}
                onRemove={() => removeTitle(i)} />
            )))}
          </ol>
        )}
      </section>

      <div className="flex flex-wrap items-center gap-2 border-t pt-3">
        <Button variant="outline" disabled={edit.clips.length === 0 || busy !== ''} onClick={() => void look()}>
          {busy === 'preview' ? t('Making the preview…') : t('Preview')}
        </Button>
        <Button disabled={edit.clips.length === 0 || busy !== ''} onClick={() => void make()}
          title={t('The full-size video, saved as a new video in the Video station')}>
          {busy === 'make' ? t('Making the video…') : t('Make video')}
        </Button>
        {error && <p role="alert" className="w-full text-xs text-destructive">{error}</p>}
      </div>

      {(preview || made) && (
        <div className="grid gap-4 lg:grid-cols-2">
          {preview && (
            <section aria-label={t('Preview')} className="flex flex-col gap-1.5">
              <span className="text-xs text-muted-foreground">{t('Preview, small')}</span>
              {previewOf !== now && <p role="status" className="text-xs text-foreground">{t('Made before the last change of the edit.')}</p>}
              <video src={preview} controls autoPlay loop playsInline className="max-h-[50vh] w-full rounded-md bg-black object-contain" />
            </section>
          )}
          {made && (
            <section aria-label={t('Output video')} className="flex flex-col gap-1.5">
              <span className="text-xs text-muted-foreground">{t('Kept with the videos')}</span>
              {madeWith !== now && <p role="status" className="text-xs text-foreground">{t('This video was made before the last change of the edit: what you save here is without it. Make the video again to have it in.')}</p>}
              <video src={api.videoUrl(made.id)} controls playsInline className="max-h-[50vh] w-full rounded-md bg-black object-contain" />
              <div className="flex flex-wrap gap-1">
                {[
                  [api.videoUrl(made.id), 'mp4', t('Save as MP4'), t('H.264 with AAC sound: plays everywhere')],
                  [api.webmUrl(made.id), 'webm', t('Save as WebM'), t('VP9 with Opus audio: smaller files for the web')],
                  [api.gifUrl(made.id), 'gif', t('Save as GIF'), t('A looping GIF without sound, 480 pixels at most on its long side')],
                ].map(([href, ending, label, hint]) => (
                  <a key={ending} href={api.toSave(href, `film-edit.${ending}`)} download={`film-edit.${ending}`} title={hint}
                    onClick={(event) => {
                      if (ending !== 'gif' && ending !== 'webm') return
                      event.preventDefault()
                      void saveFilm(made.id, ending, `film-edit.${ending}`)
                    }}
                    className="inline-flex h-7 items-center rounded-md border px-2.5 text-xs font-medium outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
                    {label}
                  </a>
                ))}
              </div>
              <FilmsSaving />
            </section>
          )}
        </div>
      )}
    </main>
  )
}
