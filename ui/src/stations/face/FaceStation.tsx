import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Clapperboard, Upload } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Field, Select, SliderField, SwitchField } from '@/components/ui/controls'
import { SizeChip } from '@/components/ui/size-chip'
import { jobLine } from '@/components/Shell'
import { crisp, fitScale } from '@/lib/fit'
import { t } from '@/lib/i18n'
import { useToolBar, useVersionSize } from '@/lib/toolbar'
import { useStore } from '@/store'
import type { Picture } from '@/types'

/* Face, a tool of Fix: a film of the picture whose face moves as the face in another film moves
 * (LivePortrait, nyxdiffusion/portrait.py). The film that leads is one of the library's films
 * (the Video station's) or one of the user's own, taken in at once. The film made is kept on a
 * sheet of its own in the Video station; the picture itself is left as it was. */

export interface FaceSettings {
  film: string
  strength: number
  sound: boolean
}
const NO_FILM = ''
const COMIC_PAGE = t('A comic page has many faces: open one of its pictures instead.')
const said = (error: unknown) => (error instanceof Error ? error.message : String(error))

function Refusal({ picture, words }: { picture: Picture | undefined; words: string }) {
  useToolBar({ seed: String(picture?.params.seed ?? ''), size: useVersionSize(picture, picture?.final), keep: () => undefined, canKeep: false, close: () => useStore.getState().closeFix() })
  return <p className="m-auto max-w-md text-center text-sm text-muted-foreground">{words}</p>
}

export function FaceStation() {
  const fixing = useStore((state) => state.fixing)
  const picture = useStore((state) => state.tray.find((entry) => entry.id === state.fixing))
  const [missing, setMissing] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    api.portraitState().then((state) => live && setMissing(state.missing), (error) => live && setMissing(said(error)))
    return () => {
      live = false
    }
  }, [])
  if (!fixing || !picture) return <Refusal picture={picture} words={t('Pick a picture and send it here from the tray.')} />
  if (picture.params.page) return <Refusal picture={picture} words={COMIC_PAGE} />
  if (missing === null) return <Refusal picture={picture} words={t('Opening the picture…')} />
  if (missing) return <Refusal picture={picture} words={missing} />
  return <Moving key={`${picture.id}|${picture.final || picture.id}`} picture={picture} />
}

/** A film's name in the list: its words, or the name of the file it came from. */
function filmName(film: Picture) {
  const words = String(film.params.imported ? film.params.prompt || film.params.imported : film.params.prompt ?? '')
  const short = words.length > 40 ? `${words.slice(0, 40)}…` : words
  const length = film.video?.seconds ? t('{0} s', film.video.seconds.toFixed(1)) : ''
  return [short || t('Film'), length].filter(Boolean).join(' · ')
}

function Moving({ picture }: { picture: Picture }) {
  const source = picture.final || picture.id
  const [films, setFilms] = useState<Picture[]>([])
  const [settings, setSettings] = useState<FaceSettings>({ film: NO_FILM, strength: 1, sound: true })
  const [taking, setTaking] = useState(false)
  const [asked, setAsked] = useState('')
  const [made, setMade] = useState('')
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const jobs = useStore((state) => state.jobs)
  const file = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let live = true
    api.videos().then(({ sheets }) => live && setFilms(sheets.flatMap((sheet) => sheet.pictures).filter((film) => !film.params.portrait)), () => undefined)
    return () => {
      live = false
    }
  }, [])
  useEffect(() => {
    const loading = new Image()
    loading.onload = () => setSize({ width: loading.naturalWidth, height: loading.naturalHeight })
    loading.src = api.imageUrl(source, 'full')
    return () => {
      loading.onload = null
    }
  }, [source])

  const job = jobs.find((one) => one.id === asked)
  const running = !!job && (job.state === 'waiting' || job.state === 'running')
  useEffect(() => {
    if (!job || job.state === 'waiting' || job.state === 'running') return
    if (job.state === 'done' && job.pictures[0]) setMade(job.pictures[0])
    if (job.state === 'failed') useStore.setState({ error: job.error })
    setAsked('')
  }, [job])

  const chosen = films.find((film) => film.id === settings.film)
  const change = (next: Partial<FaceSettings>) => setSettings((now) => ({ ...now, ...next }))
  const takeFilm = async (given: File | undefined) => {
    if (!given) return
    setTaking(true)
    try {
      const { film } = await api.addPortraitFilm(given, given.name)
      setFilms((was) => [film, ...was])
      change({ film: film.id })
    } catch (error) {
      useStore.setState({ error: said(error) })
    } finally {
      setTaking(false)
      if (file.current) file.current.value = ''
    }
  }
  const make = async () => {
    if (!chosen) return
    try {
      setMade('')
      const { job: started } = await api.makePortrait({ id: picture.id, source, film: chosen.id, strength: settings.strength,
        sound: settings.sound && !!chosen.video?.sound })
      setAsked(started.id)
      useStore.getState().watchJobs()
    } catch (error) {
      useStore.setState({ error: said(error) })
    }
  }

  const area = useRef<HTMLDivElement | null>(null)
  const [room, setRoom] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const element = area.current
    if (!element) return
    const observer = new ResizeObserver(() => setRoom({ width: element.clientWidth - 32, height: element.clientHeight - 32 }))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const scale = size ? fitScale(room.width, room.height, size.width, size.height) : 0
  const shown = size ? { width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) } : { width: 0, height: 0 }

  useToolBar({ seed: String(picture.params.seed ?? ''), size: useVersionSize(picture, picture.final), keep: () => undefined, canKeep: false,
    close: () => useStore.getState().closeFix() })

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div ref={area} className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center bg-canvas p-4">
        {size && shown.width > 0 ? (
          <div className="relative shrink-0 overflow-hidden" style={{ width: shown.width, height: shown.height }} data-face-shown>
            {made ? (
              <video key={made} src={api.videoUrl(made)} aria-label={t('The film made')} className="absolute inset-0 h-full w-full"
                autoPlay loop controls playsInline data-face-made={made} />
            ) : (
              <img src={api.imageUrl(source, 'full')} alt={t('The picture')} className="absolute inset-0 h-full w-full" style={{ imageRendering: crisp(scale) }} />
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t('Opening the picture…')}</p>
        )}
        {size && <SizeChip width={size.width} height={size.height} scale={scale} className="absolute bottom-3 right-3" />}
      </div>
      <aside className="scroll-thin flex w-[320px] shrink-0 flex-col gap-4 overflow-y-auto border-l bg-card px-3.5 py-3">
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t('The face of the picture moves as the face in a film does: its expressions, eyes, mouth and the turns of the head. Film yourself or anyone looking at the camera; one face, well lit, works best.')}</p>
        <Field label={t('Film of a face')}>
          <Select label={t('Film of a face')} value={settings.film} options={[NO_FILM, ...films.map((film) => film.id)]}
            renderOption={(id) => {
              const found = films.find((film) => film.id === id)
              return found ? filmName(found) : t('Choose a film')
            }}
            onValueChange={(film) => change({ film })} />
        </Field>
        <input ref={file} type="file" accept="video/*" className="hidden" data-face-file onChange={(event) => void takeFilm(event.target.files?.[0])} />
        <Button size="sm" variant="outline" className="self-start" disabled={taking} onClick={() => file.current?.click()}
          title={t('A film from your phone or camera: its first minute is taken')}>
          <Upload />
          {taking ? t('Taking it in…') : t('A film of your own…')}
        </Button>
        {chosen && (
          <video key={chosen.id} src={api.videoUrl(chosen.id)} aria-label={t('The film that leads')} className="w-full rounded-md border bg-canvas"
            autoPlay loop muted playsInline />
        )}
        <SliderField label={t('Expressions')} hint={t('How strongly the film\'s expressions are taken: 100% as the film has them.')}
          value={Math.round(settings.strength * 100)} min={25} max={200} step={5} format={(value) => `${value}%`}
          onChange={(value) => change({ strength: value / 100 })} />
        {chosen?.video?.sound && (
          <SwitchField label={t('The film\'s sound')} hint={t('The film made has the sound of the film that leads: a voice to go with the mouth.')}
            checked={settings.sound} onChange={(sound) => change({ sound })} />
        )}
        <Button onClick={() => void make()} disabled={!chosen || running} data-face-make>
          <Clapperboard />
          {t('Make the film')}
        </Button>
        {job && running && <p role="status" className="text-xs tabular-nums text-muted-foreground">{jobLine(job, jobs)}</p>}
        {made && (
          <div className="flex flex-col gap-2">
            <p className="text-xs text-muted-foreground">{t('Kept in the Video station, on a sheet of its own.')}</p>
            <Button size="sm" variant="outline" className="self-start" onClick={() => useStore.getState().goTo('video')}>
              {t('Open the Video station')}</Button>
          </div>
        )}
      </aside>
    </div>
  )
}
