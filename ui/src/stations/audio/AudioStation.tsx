import { useCallback, useEffect, useRef, useState } from 'react'
import { AudioLines, FileAudio, Music } from 'lucide-react'
import { api } from '@/api'
import { NoModel } from '@/components/NoModel'
import { jobLine } from '@/components/Shell'
import { EmptyState } from '@/components/ui/empty'
import { Button } from '@/components/ui/button'
import { SeedField } from '@/components/ui/number'
import { lastSeedOf } from '@/lib/numbers'
import { Field, Select, SliderField, Textarea } from '@/components/ui/controls'
import { useVariants, VariantsField } from '@/components/Variants'
import { t } from '@/lib/i18n'
import { useStore } from '@/store'
import type { AudioOptions, Picture, Sheet } from '@/types'

const FORM_KEY = 'nyxdiffusion.audio.form'

interface Form {
  model: string
  prompt: string
  lyrics: string
  seconds: number
  seed: number
  bpm: number
  key: string
  language: string
  meter: string
}

function startForm(sound: AudioOptions): Form {
  const model = sound.models[0]
  const defaults = sound.families[model.family].defaults
  const usual: Form = {
    model: model.name, prompt: '', lyrics: '', seconds: defaults.seconds, seed: -1,
    bpm: defaults.bpm ?? 120, key: defaults.key ?? 'C major', language: defaults.language ?? 'en', meter: defaults.meter ?? '4',
  }
  try {
    const kept = JSON.parse(localStorage.getItem(FORM_KEY) || 'null') as Partial<Form> | null
    if (!kept) return usual
    const merged = { ...usual, ...kept }
    if (!sound.models.some((one) => one.name === merged.model)) merged.model = usual.model
    return merged
  } catch {
    return usual
  }
}

/** The file types a sound is taken from: any sound, and films for their sound. */
export const SOUND_FILES = 'audio/*,video/*,.flac,.ogg,.opus,.m4a,.wav,.mp3,.mkv,.webm'

/** The name a sound goes by: the file it came from, or its seed. */
export function soundName(sound: Picture) {
  const imported = sound.params.imported
  return imported ? String(imported) : `${t('seed')} ${sound.params.seed ?? ''}`
}

/** One sound of a sheet: its waveform, the browser's own player, and the file. */
function SoundRow({ sound }: { sound: Picture }) {
  const about = sound.audio
  const imported = sound.params.imported ? String(sound.params.imported) : ''
  return (
    <div data-sound={sound.id} className="flex flex-col gap-1.5 rounded-md border bg-card p-2">
      <img src={api.imageUrl(sound.id, 'thumb')} alt="" className="h-16 w-full rounded-[4px] object-fill" />
      <div className="flex items-center gap-2">
        <audio controls preload="none" src={api.soundUrl(sound.id)} aria-label={imported ? t('Sound {0}', imported) : t('Sound of seed {0}', String(sound.params.seed ?? ''))}
          className="h-8 min-w-0 flex-1" />
        <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">
          <span className="inline-block max-w-40 truncate align-bottom">{soundName(sound)}</span> · {about ? t('{0} s', about.seconds.toFixed(1)) : ''}
        </span>
        <a
          href={api.soundUrl(sound.id)}
          download={imported ? `${imported.replace(/\.[^.]*$/, '')}.flac` : `sound-${sound.params.seed ?? ''}.flac`}
          className="inline-flex h-7 shrink-0 items-center rounded-md px-2.5 text-xs font-medium outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
        >
          {t('Save the file')}
        </a>
      </div>
    </div>
  )
}

export function AudioStation() {
  const sound = useStore((state) => state.options?.audio)
  const jobs = useStore((state) => state.jobs)
  const { watchJobs, cancel, setStationModel } = useStore.getState()
  const [count, setCount] = useVariants('audio', sound?.most)

  const [form, setFormState] = useState<Form | null>(() => (sound?.models.length ? startForm(sound) : null))
  const [sheets, setSheets] = useState<Sheet[]>([])
  const [error, setError] = useState('')
  const [taking, setTaking] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const modelName = form?.model ?? ''
  useEffect(() => {
    if (modelName) setStationModel('audio', modelName)
  }, [modelName, setStationModel])
  // Opened with no model here, the form is filled once the first one comes.
  useEffect(() => {
    if (sound?.models.length) setFormState((was) => was ?? startForm(sound))
  }, [sound])
  const setForm = (changes: Partial<Form>) =>
    setFormState((was) => {
      if (!was) return was
      const next = { ...was, ...changes }
      localStorage.setItem(FORM_KEY, JSON.stringify(next))
      return next
    })
  const load = useCallback(() => {
    api.sounds().then(({ sheets }) => setSheets(sheets), (failed: Error) => setError(failed.message))
  }, [])
  // The sounds are read again whenever a job of sounds makes one more or ends.
  const soundsMade = jobs.filter((job) => job.kind === 'audio').map((job) => `${job.id}:${job.done}:${job.state}`).join(',')
  useEffect(() => {
    load()
  }, [load, soundsMade])

  if (!sound || !form || sound.models.length === 0) {
    return (
      <main className="flex flex-1 items-center justify-center p-8 text-center text-sm text-muted-foreground">
        <div className="max-w-md space-y-2">
          <Music className="mx-auto size-6" aria-hidden />
          <p>{t('There is no audio model here. Put one in the diffusion models or checkpoints folder, with its text encoder beside it.')}</p>
          <NoModel purpose="text-to-audio" folder="diffusion_models" className="justify-center py-1" />
          <p>{t('Made here: Stable Audio Open for sounds and ambience, ACE-Step 1.5 for songs.')}</p>
        </div>
      </main>
    )
  }
  const model = sound.models.find((one) => one.name === form.model) ?? sound.models[0]
  const family = sound.families[model.family]
  const [shortest, longest] = family.seconds
  const seconds = Math.min(longest, Math.max(shortest, form.seconds))
  const takeIn = async (chosen: File | undefined) => {
    if (!chosen) return
    setError('')
    setTaking(true)
    try {
      await api.addSound(chosen, chosen.name)
      load()
    } catch (failed) {
      setError((failed as Error).message)
    } finally {
      setTaking(false)
      if (file.current) file.current.value = ''
    }
  }
  const soundJobs = jobs.filter((job) => job.kind === 'audio' && (job.state === 'waiting' || job.state === 'running'))
  const now = soundJobs.find((job) => job.state === 'running') ?? soundJobs[0]
  const make = async () => {
    setError('')
    try {
      await api.makeAudio({
        model: model.name, prompt: form.prompt, seconds, count, seed: form.seed,
        ...(family.lyrics ? { lyrics: form.lyrics } : {}),
        ...(family.tune ? { bpm: form.bpm, key: form.key, language: form.language, meter: form.meter } : {}),
      })
      watchJobs()
    } catch (failed) {
      setError((failed as Error).message)
    }
  }
  return (
    <div className="flex min-h-0 flex-1">
      <aside aria-label={t('The sound to make')} className="scroll-thin flex w-80 shrink-0 flex-col gap-3 overflow-y-auto border-r bg-background p-3">
        <Field label={t('Model')}>
          <Select label={t('Model')} value={model.name} options={sound.models.map((one) => one.name)} onValueChange={(name) => setForm({ model: name })} />
        </Field>
        <Field
          label={family.lyrics ? t('Style') : t('What it sounds like')}
          hint={!family.lyrics ? t('The sound, where it is, what makes it.')
            : family.tune ? t('The kind of music, the instruments, the voice and the mood.')
            : t('The kind of music, the instruments, the voice and the mood; the tempo, key and language too. The song may end before its length.')}
        >
          <Textarea
            aria-label={family.lyrics ? t('Style') : t('What it sounds like')}
            value={form.prompt}
            onChange={(event) => setForm({ prompt: event.target.value })}
            rows={4}
            placeholder={family.lyrics ? t('e.g. {0}', t('Warm acoustic folk, fingerpicked guitar, soft vocals, hopeful.')) : t('e.g. {0}', t('Heavy rain on a tin roof, distant thunder.'))}
          />
        </Field>
        {family.lyrics && (
          <Field label={t('Words of the song')} hint={t('Parts in brackets: [verse], [chorus], [bridge]. Empty: an instrumental.')}>
            <Textarea
              aria-label={t('Words of the song')}
              value={form.lyrics}
              onChange={(event) => setForm({ lyrics: event.target.value })}
              rows={7}
              placeholder={t('e.g. {0}', t('[verse]\nMorning light across the river\n\n[chorus]\nLet the day go easy now'))}
            />
          </Field>
        )}
        <SliderField label={t('Duration')} value={seconds} min={shortest} max={longest} step={shortest >= 10 ? 5 : 1}
          format={(value) => t('{0} s', value.toFixed(0))} onChange={(value) => setForm({ seconds: value })} />
        {family.tune && (
          <>
            <SliderField label={t('Beats per minute')} value={form.bpm} min={40} max={240} step={1} format={(value) => String(value)}
              onChange={(bpm) => setForm({ bpm })} />
            <div className="grid grid-cols-[1.5fr_1fr_1fr] gap-2">
              <Field label={t('Key')}>
                <Select label={t('Key')} value={form.key} options={sound.keys} onValueChange={(key) => setForm({ key })} />
              </Field>
              <Field label={t('Beats per bar')}>
                <Select label={t('Beats per bar')} value={form.meter} options={sound.meters} onValueChange={(meter) => setForm({ meter })} />
              </Field>
              <Field label={t('Language')}>
                <Select label={t('Language')} value={form.language} options={sound.languages} onValueChange={(language) => setForm({ language })} />
              </Field>
            </div>
          </>
        )}
        <Field label={t('Seed')} hint={t('Empty: a new one each time. Each sound of a batch takes the next one.')}>
          <SeedField value={form.seed} last={lastSeedOf(sheets)} onChange={(seed) => setForm({ seed })} />
        </Field>
        <div className="sticky -bottom-3 -mx-3 -mb-3 mt-auto flex flex-col gap-2 border-t bg-background p-3">
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        <VariantsField value={count} onChange={setCount} most={sound.most} className="justify-between" />
        <Button onClick={() => void make()} disabled={!form.prompt.trim()}>
          {t('Generate {0} {0|sound|sounds}', count)}
        </Button>
        </div>
      </aside>
      <main aria-label={t('Sounds')} className="scroll-thin min-w-0 flex-1 overflow-y-auto p-4">
        <div className="mb-3 flex justify-end">
          <input ref={file} type="file" accept={SOUND_FILES} hidden aria-label={t('A sound file')} onChange={(event) => void takeIn(event.target.files?.[0])} />
          <Button variant="outline" size="sm" disabled={taking} onClick={() => file.current?.click()}>
            <FileAudio aria-hidden />
            {taking ? t('Adding the sound…') : t('Add a sound file')}
          </Button>
        </div>
        {now && (
          <div role="status" className="mb-3 flex items-center gap-2 text-xs tabular-nums">
            <span className="flex-1">{jobLine(now, jobs)}</span>
            <Button variant="outline" size="sm" onClick={() => void cancel(now.id)}>{t('Cancel')}</Button>
          </div>
        )}
        {sheets.length === 0 ? (
          <EmptyState icon={AudioLines} title={t('No sounds yet')}>{t('The sounds you make come here, newest first.')}</EmptyState>
        ) : (
          <div className="flex flex-col gap-6">
            {sheets.map((sheet) => (
              <section key={sheet.id} aria-label={t('Batch of sounds')} className="flex flex-col gap-2">
                <p className="line-clamp-1 text-xs text-muted-foreground">{sheet.pictures[0]?.params.prompt}</p>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(360px,1fr))] gap-3">
                  {sheet.pictures.map((one) => (
                    <SoundRow key={one.id} sound={one} />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </main>
    </div>
  )
}
